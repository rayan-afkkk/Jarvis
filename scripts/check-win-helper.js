'use strict';
// CI check (Windows only): the PowerShell helper compiles, answers, UI Automation works, and windows/media calls run.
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
  // The ghost's own pointer: a tap borrows the real cursor and puts it straight back.
  await platform.winHelper.call('move', { x: 7, y: 9 });
  const doc = el.items.find((x) => x.type === 'Document' || x.type === 'Edit');
  if (!doc || !Number.isInteger(doc.i)) throw new Error('elements carry no index for UI Automation actions');
  await platform.winHelper.call('tap', { x: doc.l + Math.round(doc.w / 2), y: doc.t + Math.round(doc.h / 2), button: 'left', count: 1 });
  const restored = await platform.winHelper.call('cursor');
  console.log('cursor after tap', restored);
  if (restored[0] !== 7 || restored[1] !== 9) throw new Error('tap did not put the cursor back');
  // Focus the text area through UI Automation (no mouse), then type fast and read it back.
  const how = await platform.uiAct(doc.i, 'focus');
  console.log('uiAct focus ->', how);
  if (how !== 'focused') throw new Error('UI Automation focus failed');
  const sample = 'Hello from the ghost, typed fast: 12345 ABC xyz!';
  const tt = Date.now();
  await platform.input.type(sample);
  console.log(`typed ${sample.length} chars in ${Date.now() - tt} ms`);
  await platform.input.keys('ctrl+a');
  await platform.input.keys('ctrl+c');
  await new Promise((r) => setTimeout(r, 300));
  const copied = require('child_process').execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard']).toString().trim();
  console.log('notepad text:', JSON.stringify(copied));
  if (copied !== sample) throw new Error('typed text does not match');
  const btn = el.items.find((x) => x.type === 'Button' && /maximi/i.test(x.name));
  if (btn) {
    const r = await platform.uiAct(btn.i, 'click');
    console.log('uiAct on Maximize ->', r);
    if (!r) throw new Error('UI Automation invoke failed');
  }

  // Window switcher in the notch: list, minimize, bring back.
  if (ping.wins !== true) throw new Error('Window list part of the helper failed to load');
  const wins = await platform.listWindows();
  console.log(`windows (${wins.length}):`, wins.slice(0, 8));
  const pad = wins.find((x) => /notepad|untitled/i.test(`${x.app} ${x.title}`));
  if (!pad) throw new Error('Notepad is missing from the window list');
  await platform.windowAction(pad, 'minimize');
  await new Promise((r) => setTimeout(r, 700));
  const after = (await platform.listWindows()).find((x) => x.id === pad.id);
  console.log('after minimize', after);
  if (!after || !after.min) throw new Error('Minimize did not take');
  await platform.windowAction(pad, 'focus');
  await new Promise((r) => setTimeout(r, 700));
  const back = (await platform.listWindows()).find((x) => x.id === pad.id);
  console.log('after focus', back);
  if (!back || back.min) throw new Error('Focus did not restore the window');
  // Now playing: nothing plays on CI, so null is fine; it just must not break the helper.
  let media;
  try {
    media = await platform.winHelper.call('media', {}, 20000);
  } catch (e) {
    if (/unknown op|parse|unexpected token/i.test(e.message)) throw e;
    media = `error: ${e.message}`;
  }
  console.log('media', media);
  console.log('nowPlaying()', await platform.nowPlaying());
  await platform.windowAction(pad, 'close');
  await new Promise((r) => setTimeout(r, 800));
  await platform.input.keys('alt+n').catch(() => {}); // "Don't save" for the text typed above
  console.log('closed notepad:', !(await platform.listWindows()).some((x) => x.id === pad.id));
  try {
    np.kill();
  } catch {}
  platform.stopAll();
})().catch((e) => {
  console.error('FAILED:', e.message);
  platform.stopAll();
  process.exit(1);
});
