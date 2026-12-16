'use strict';
// Over-the-air updates from the repo's "latest" release.
// Windows and Linux (AppImage) download in the background and install on their own;
// macOS builds aren't signed, so there Jarvis only says a new version is out and opens the download.

const { EventEmitter } = require('events');

const FEED = process.env.JARVIS_UPDATE_FEED || 'https://github.com/rayan-afkkk/Jarvis/releases/download/latest';
const CHECK_EVERY = 4 * 60 * 60 * 1000;
const FIRST_CHECK = 40 * 1000;

/** -1 / 0 / 1 for dotted versions ("0.2.31" vs "0.2.9"); a pre-release tag sorts before the plain version. */
function compareVersions(a, b) {
  const split = (v) => {
    const [core, pre] = String(v || '0').replace(/^v/, '').split('-', 2);
    return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre: pre || '' };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

/** The version line of an electron-builder latest*.yml. */
function ymlVersion(text) {
  const m = String(text || '').match(/^version:\s*['"]?([^\s'"]+)/m);
  return m ? m[1] : null;
}

class Updater extends EventEmitter {
  /**
   * @param {object} d
   * @param {Electron.App} d.app
   * @param {(msg: string) => void} d.log
   * @param {() => boolean} d.enabled   the user's "update automatically" setting
   * @param {() => boolean} d.canRestart whether Jarvis is idle enough to restart into the update
   * @param {(url: string) => void} d.openExternal
   */
  constructor(d) {
    super();
    this.d = d;
    this.state = { status: 'idle', version: null, percent: 0, error: '', checkedAt: 0 };
    this.mode = this._mode();
    this.timer = null;
  }

  _mode() {
    const { app } = this.d;
    if (!app.isPackaged && !process.env.JARVIS_UPDATE_TEST) return 'dev';
    if (process.platform === 'darwin') return 'notify';
    if (process.platform === 'linux' && !process.env.APPIMAGE) return 'none'; // a .deb or a source checkout
    return 'auto';
  }

  _set(patch) {
    Object.assign(this.state, patch);
    this.emit('state', this.status());
  }

  status() {
    return { ...this.state, mode: this.mode, current: this.d.app.getVersion() };
  }

  start() {
    if (this.mode === 'dev' || this.mode === 'none') {
      this._set({ status: 'disabled' });
      return;
    }
    if (this.mode === 'auto') this._wire();
    setTimeout(() => this.d.enabled() && this.check(), FIRST_CHECK);
    this.timer = setInterval(() => this.d.enabled() && this.check(), CHECK_EVERY);
    // A downloaded update installs once Jarvis has been idle for a while (checked every few minutes).
    setInterval(() => this._maybeRestart(), 5 * 60 * 1000);
  }

  _wire() {
    const { autoUpdater } = require('electron-updater');
    this.au = autoUpdater;
    autoUpdater.setFeedURL({ provider: 'generic', url: FEED });
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = true;
    autoUpdater.logger = { info: () => {}, warn: (m) => this.d.log(`Update: ${m}`), error: () => {}, debug: () => {} };
    autoUpdater.on('checking-for-update', () => this._set({ status: 'checking', error: '' }));
    autoUpdater.on('update-not-available', () => this._set({ status: 'latest', checkedAt: Date.now() }));
    autoUpdater.on('update-available', (i) => {
      this._set({ status: 'downloading', version: i.version, percent: 0, checkedAt: Date.now() });
      this.d.log(`Downloading update ${i.version}`);
    });
    autoUpdater.on('download-progress', (p) => this._set({ status: 'downloading', percent: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', (i) => {
      this._set({ status: 'ready', version: i.version, percent: 100 });
      this.d.log(`Update ${i.version} is ready`);
      this.emit('ready', i.version);
    });
    autoUpdater.on('error', (e) => {
      this._set({ status: 'error', error: String((e && e.message) || e).split('\n')[0].slice(0, 140), checkedAt: Date.now() });
    });
  }

  async check() {
    if (this.mode === 'dev' || this.mode === 'none') return this.status();
    if (['checking', 'downloading'].includes(this.state.status)) return this.status();
    if (this.state.status === 'ready') return this.status();
    try {
      if (this.mode === 'auto') {
        await this.au.checkForUpdates();
      } else {
        this._set({ status: 'checking', error: '' });
        const res = await fetch(`${FEED}/latest-mac.yml?t=${Date.now()}`).then((r) => (r.ok ? r : fetch(`${FEED}/latest.yml?t=${Date.now()}`)));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const v = ymlVersion(await res.text());
        if (v && compareVersions(v, this.d.app.getVersion()) > 0) {
          const first = this.state.version !== v;
          this._set({ status: 'available', version: v, checkedAt: Date.now() });
          if (first) this.emit('available', v);
        } else this._set({ status: 'latest', checkedAt: Date.now() });
      }
    } catch (e) {
      this._set({ status: 'error', error: String((e && e.message) || e).split('\n')[0].slice(0, 140), checkedAt: Date.now() });
    }
    return this.status();
  }

  _maybeRestart() {
    if (this.state.status === 'ready' && this.d.canRestart()) {
      this.d.log(`Installing update ${this.state.version}`);
      this.install(true);
    }
  }

  /** Restart into the downloaded update (Windows/Linux) or open the download page (macOS). */
  install(silent = false) {
    if (this.mode === 'notify') {
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      this.d.openExternal(`${FEED}/Jarvis-Mac-${arch}.dmg`);
      return true;
    }
    if (this.state.status !== 'ready' || !this.au) return false;
    this.d.beforeRestart && this.d.beforeRestart();
    setImmediate(() => this.au.quitAndInstall(silent, true));
    return true;
  }
}

module.exports = { Updater, compareVersions, ymlVersion, FEED };
