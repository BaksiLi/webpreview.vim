// A source line break between two CJK characters is not a word space.
// CommonMark keeps it as whitespace, which browsers render as a gap in Chinese
// and Japanese prose written one sentence per line.
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Bopomofo}\\u3000-\\u303f\\uff00-\\uffef';
const BREAK = new RegExp(`([${CJK}])\\n[ \\t]*(?=[${CJK}])`, 'gu');
const EDGE = new RegExp(`[${CJK}]`, 'u');

export const joinCjkBreaks = text => text.replace(BREAK, '$1');
export const isCjk = character => Boolean(character) && EDGE.test(character);
