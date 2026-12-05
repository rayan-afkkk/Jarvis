'use strict';
// Small fuzzy matcher for app and process names.

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function score(query, candidate) {
  const q = norm(query);
  const c = norm(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;
  const qc = q.replace(/ /g, '');
  const cc = c.replace(/ /g, '');
  if (qc === cc) return 95;
  if (c.startsWith(q)) return 85 - Math.min(20, c.length - q.length);
  const words = c.split(' ');
  if (words.includes(q)) return 80 - Math.min(20, words.length * 2);
  if (cc.includes(qc)) return 65 - Math.min(20, cc.length - qc.length);
  const qWords = q.split(' ');
  const hits = qWords.filter((w) => w.length > 1 && words.some((cw) => cw.startsWith(w))).length;
  if (hits) return Math.round((hits / qWords.length) * 55);
  return 0;
}

function bestMatch(query, items, getName, minScore = 40) {
  let best = null;
  for (const item of items) {
    const s = score(query, getName(item));
    if (s > (best ? best.score : 0)) best = { item, score: s };
  }
  return best && best.score >= minScore ? best : null;
}

module.exports = { norm, score, bestMatch };
