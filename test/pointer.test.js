'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { elementsOnGrid, buildPrompt, parseReply, toOverlayRects, iou } = require('../src/main/pointer');

const shot = { bounds: { x: 0, y: 0, width: 1600, height: 900 }, scaleFactor: 1.5 };

test('parseReply reads boxes, clamps them and tolerates fences', () => {
  const r = parseReply(
    '```json\n{"found":true,"answer":"Top right, the Share button.","targets":[' +
      '{"label":"Share","explain":"Shares the doc with Emily","box_2d":[20,930,60,990]},' +
      '{"label":"Bad","box_2d":[1,2,3]},' +
      '{"label":"Flipped","box_2d":[500,600,400,-50]}]}\n```'
  );
  assert.strictEqual(r.found, true);
  assert.strictEqual(r.answer, 'Top right, the Share button.');
  assert.strictEqual(r.targets.length, 2);
  assert.deepStrictEqual(r.targets[0].box, [20, 930, 60, 990]);
  assert.deepStrictEqual(r.targets[1].box, [400, 0, 500, 600]);
  assert.deepStrictEqual(parseReply('no json here').targets, []);
  assert.strictEqual(parseReply('{"found":true,"targets":[]}').found, false);
  // At most four targets.
  const many = { targets: Array.from({ length: 7 }, () => ({ box_2d: [1, 1, 50, 50] })) };
  assert.strictEqual(parseReply(JSON.stringify(many)).targets.length, 4);
});

test('elements map from physical pixels onto the grid and back to screen rects', () => {
  const els = elementsOnGrid({ items: [{ type: 'button', name: 'Export', l: 2100, t: 75, w: 180, h: 60 }, { type: 'x', name: 'tiny', l: 0, t: 0, w: 1, h: 1 }] }, shot);
  assert.strictEqual(els.length, 1);
  assert.deepStrictEqual(els[0].rect, { x: 1400, y: 50, width: 120, height: 40 });
  assert.deepStrictEqual(els[0].box, [56, 875, 100, 950]);
  assert.match(buildPrompt('Where is export?', { elements: els }), /1\. button "Export" \[56, 875, 100, 950\]/);
  assert.ok(iou([0, 0, 10, 10], [0, 0, 10, 10]) === 1 && iou([0, 0, 10, 10], [20, 20, 30, 30]) === 0);

  // A rough model box that overlaps the real button snaps onto it (plus padding).
  const [snapped] = toOverlayRects([{ label: 'Export', box: [50, 870, 105, 955] }], shot, els);
  assert.deepStrictEqual(snapped, { n: 1, label: 'Export', explain: undefined, x: 1394, y: 44, width: 132, height: 52 });
  // element_id wins when it agrees with the box.
  const [byId] = toOverlayRects([{ label: 'E', elementId: 1, box: [60, 880, 90, 900] }], shot, els);
  assert.strictEqual(byId.x, 1394);
  // No element: the grid box is scaled to the screen; tiny boxes grow and stay on screen.
  const [free] = toOverlayRects([{ label: 'Dot', box: [999, 999, 1000, 1000] }], shot, []);
  assert.ok(free.width >= 28 && free.height >= 28);
  assert.ok(free.x + free.width <= 1600 && free.y + free.height <= 900);
  const [plain] = toOverlayRects([{ label: 'Panel', box: [100, 100, 500, 500] }], shot, []);
  assert.deepStrictEqual([plain.x, plain.y, plain.width, plain.height], [154, 84, 652, 372]);
});
