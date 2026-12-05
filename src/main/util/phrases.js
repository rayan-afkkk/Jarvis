'use strict';

const NO = /\b(no|nope|nah|don'?t|do not|stop|cancel|abort|wait|nahi|nahin|nai|mat|ruk|ruko|rehne do)\b/i;
const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|send it|confirm|confirmed|proceed|go|haan|han|ha|ji|jee|theek|thik|kar do|kardo|chalo|bilkul|zaroor)\b/i;

/** Returns true for yes, false for no, null when unclear. "No" wins when both appear ("no, don't send"). */
function classifyYesNo(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (NO.test(t)) return false;
  if (YES.test(t)) return true;
  return null;
}

/** Short, natural greeting. `who` is the user's name or chosen title (may be empty). */
function greetingFor(date, who) {
  const h = date.getHours();
  const t = who ? `, ${who}` : '';
  if (h >= 5 && h < 12) return `Morning${t}.`;
  if (h >= 12 && h < 17) return `Hey${t}.`;
  if (h >= 17 && h < 22) return `Evening${t}.`;
  return `Still up${t}?`;
}

module.exports = { classifyYesNo, greetingFor };
