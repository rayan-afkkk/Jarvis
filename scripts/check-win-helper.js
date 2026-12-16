'use strict';
// CI check (Windows only): the PowerShell helper compiles, answers, and UI Automation works.
const { spawn } = require('child_process');
const platform = require('../src/main/platform');

(async () => {
  if (process.platform !== 'win32') {
    console.log('Not Windows, skipping.');
    return;
  }
  const t0 = Date.now();
  const ping = await platform.winHelper.call('ping', {}, 60000);
  console.log(`helper ready in ${Date.now() - t0} ms`, ping);
  if (!ping || ping.uia !== true) throw new Error('UI Automation part of the helper failed to load');
  const cursor = await platform.input.cursor(1);
  console.log('cursor', cursor);
  const np = spawn('notepad.exe', [], { detached: true, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const t1 = Date.now();
  const el = await platform.uiElements({ max: 80, budget: 2000 });
  console.log(`elements in ${Date.now() - t1} ms: title="${el && el.title}" count=${el && el.items ? el.items.length : 'n/a'}`);
  if (el && el.items) console.log(el.items.slice(0, 10));
  if (!el || !Array.isArray(el.items)) throw new Error('elements call returned nothing');
  // The window the user is in (used for "what's this?" and the selection tools).
  const w = await platform.winHelper.call('window', {}, 5000);
  console.log('foreground window', w);
  if (!w || typeof w.title !== 'string' || typeof w.pid !== 'number') throw new Error('window call returned nothing');
  const aw = await platform.activeWindow();
  console.log('activeWindow()', aw);
  if (!aw) throw new Error('activeWindow() returned null');
  try {
    np.kill();
  } catch {}
  platform.stopAll();
})().catch((e) => {
  console.error('FAILED:', e.message);
  platform.stopAll();
  process.exit(1);
});
