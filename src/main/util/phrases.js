'use strict';

const NO = /\b(no|nope|nah|na|don'?t|do not|never ?mind|stop|cancel|abort|wait|hold on|not now|nahi|nahin|nai|nhi|mat|ruk|ruko|rehne do|band karo)\b/i;
const YES = /\b(yes|yeah|yea|yep|yup|ya|sure|ok|okay|alright|all right|of course|please do|go ahead|go for it|do it|send it|send|confirm|confirmed|proceed|continue|correct|right|go|haan|han|ha|haa|ji|jee|theek|thik|kar do|kardo|kar de|karde|bhej do|bhejo|bhej de|chalo|bilkul|zaroor|zarur)\b/i;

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
