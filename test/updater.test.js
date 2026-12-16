'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Updater, compareVersions, ymlVersion } = require('../src/main/updater');

test('versions compare numerically, with pre-releases first', () => {
  assert.strictEqual(compareVersions('0.2.10', '0.2.9'), 1);
  assert.strictEqual(compareVersions('0.2.31', '0.10.0'), -1);
  assert.strictEqual(compareVersions('v1.0.0', '1.0'), 0);
  assert.strictEqual(compareVersions('1.0.0', '1.0.0-beta.1'), 1);
  assert.strictEqual(compareVersions('0.2.1', '0.1.0'), 1);
});

test('reads the version from an update feed file', () => {
  assert.strictEqual(ymlVersion("version: 0.2.57\nfiles:\n  - url: Jarvis-Setup.exe\n"), '0.2.57');
  assert.strictEqual(ymlVersion("files: []\nversion: '1.2.3'\n"), '1.2.3');
  assert.strictEqual(ymlVersion('nothing here'), null);
});

test('a development copy never updates itself', async () => {
  const app = { isPackaged: false, getVersion: () => '0.1.0' };
  const u = new Updater({ app, log: () => {}, enabled: () => true, canRestart: () => true, openExternal: () => {} });
  u.start();
  assert.strictEqual(u.status().status, 'disabled');
  assert.strictEqual(u.status().mode, 'dev');
  assert.strictEqual((await u.check()).status, 'disabled');
  assert.strictEqual(u.install(), false);
});
