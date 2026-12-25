/**
 * How text is compared in search: the same folding for what is stored, what is typed and what is
 * marked in a result. Browser-safe.
 */

/** Letters typed in place of each other, and letters that have no accent to take off. */
const SAME = /** @type {Record<string, string>} */ ({
  ة: 'ه',
  ى: 'ي',
  ی: 'ي', // Persian
  ک: 'ك', // Persian
  ٱ: 'ا',
  ـ: '', // tatweel only stretches a word
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  đ: 'd',
  ı: 'i',
  ς: 'σ'
});

/** Accents, vowel signs, and invisible characters such as the soft hyphen and the zero-width non-joiner. */
const IGNORED = /[\p{M}\p{Cf}]/gu;
/** @type {Map<string, string>} */
const folded = new Map();

/** @param {string} char  one code point */
function foldChar(char) {
  if (char < '\x80') return char.toLowerCase();
  let out = folded.get(char);
  if (out !== undefined) return out;
  // Compatibility forms (full width, Arabic presentation forms, ligatures) of letters and digits
  // only: "™" must not turn into letters stuck to the word before it.
  const plain = char.normalize(/[\p{L}\p{N}]/u.test(char) ? 'NFKD' : 'NFD');
  out = '';
  for (const c of plain.toLowerCase().normalize('NFD').replace(IGNORED, '')) {
    const code = c.charCodeAt(0);
    if (code >= 0x660 && code <= 0x669) out += String(code - 0x660); // Arabic digits
    else if (code >= 0x6f0 && code <= 0x6f9) out += String(code - 0x6f0); // Persian digits
    else out += SAME[c] ?? c;
  }
  folded.set(char, out);
  return out;
}

/**
 * Text without the differences a search should not depend on. `map[i]` is where in the input the
 * character `i` of the result came from.
 * @param {string} text @returns {{ text: string, map: number[] }}
 */
export function fold(text) {
  let out = '';
  /** @type {number[]} */
  const map = [];
  let at = 0;
  for (const char of String(text ?? '')) {
    const plain = foldChar(char);
    out += plain;
    for (let i = 0; i < plain.length; i++) map.push(at);
    at += char.length;
  }
  return { text: out, map };
}

const WORDS = /[\p{L}\p{N}]+/gu;

/**
 * The form stored in the index: every word with a space on both sides, so `% word%` finds the
 * beginning of a word and `% word %` a whole one.
 * @param {string} text
 */
export function indexText(text) {
  const words = fold(text).text.match(WORDS);
  return words ? ` ${words.join(' ')} ` : '';
}

/** "and", "the", "with the" and "for the", which Arabic writes as part of the next word. */
const ARABIC_PREFIX = /^(?:[وف]?(?:ال|بال|كال)|لل)(?=.{3})/u;
const ARABIC = /\p{Script=Arabic}/u;
/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * The words of a search. `inside`: the word may also be found in the middle of another.
 * @param {string} query @returns {{ text: string, inside: boolean }[]}
 */
export function searchWords(query) {
  const words = new Set();
  for (let word of fold(String(query ?? '').slice(0, 200)).text.match(WORDS) ?? []) {
    if (ARABIC.test(word)) word = word.replace(ARABIC_PREFIX, '');
    // "minerals" also finds "mineral"; "glass" stays.
    else if (/^\p{Script=Latin}.{3,}$/u.test(word)) word = word.replace(/(?<!s)s$/, '');
    words.add(word);
    if (words.size === 8) break;
  }
  return [...words].map((text) => ({ text, inside: UNSPACED.test(text) || (ARABIC.test(text) && [...text].length >= 3) }));
}

/** Where a word is found in folded text, as the database's LIKE finds it. */
function* positions(text, { text: word, inside }) {
  if (!word) return;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (inside || at === 0 || !/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, at - 2), at))) yield at;
  }
}

/** Whether cutting before `at` would break a character: half a surrogate pair, or a letter from its marks. */
function splits(text, at) {
  const code = text.charCodeAt(at);
  if (code >= 0xdc00 && code <= 0xdfff) return true;
  const char = String.fromCodePoint(text.codePointAt(at) ?? 0);
  return foldChar(char) === '';
}

/**
 * The part of a text around the first word found, cut into plain and matching pieces. Without a
 * match, the beginning. Render the pieces as text, with `<mark>` around the hits.
 * @param {string} text
 * @param {{ text: string, inside: boolean }[]} words  from `searchWords`
 * @param {{ around?: number }} [options]  characters kept before the first match, about three times as many in all
 * @returns {{ text: string, hit: boolean }[]}
 */
export function highlight(text, words, { around = 70 } = {}) {
  const source = String(text ?? '');
  if (!source) return [];
  const { text: plain, map } = fold(source);

  /** The range of the input a match covers, with the marks that belong to its last letter. */
  const range = (at, length) => {
    let end = map[at + length - 1];
    end += String.fromCodePoint(source.codePointAt(end) ?? 0).length;
    while (end < source.length && splits(source, end)) end++;
    return [map[at], end];
  };

  let first = null;
  for (const word of words) {
    const at = positions(plain, word).next().value;
    if (at === undefined) continue;
    const found = range(at, word.text.length);
    if (!first || found[0] < first[0]) first = found;
  }

  let start = 0;
  let end = source.length;
  if (source.length > around * 3) {
    const from = first?.[0] ?? 0;
    if (from > around) {
      // After the first space in reach, else in the middle of the unbroken text.
      const space = source.slice(from - around - 1, from).search(/\s/);
      start = from - around + (space < 0 ? 0 : space);
      while (start > 0 && splits(source, start)) start--;
    }
    const limit = start + around * 3;
    if (limit < source.length) {
      const least = first?.[1] ?? start + 1;
      end = limit;
      while (end >= least && !/\s/.test(source[end])) end--;
      if (end < least) {
        end = Math.max(limit, least);
        while (end > least && splits(source, end)) end--;
      }
    }
    while (start < end && /\s/.test(source[start])) start++;
    if (end < source.length) while (end > start && /\s/.test(source[end - 1])) end--;
  }

  /** @type {number[][]} */
  const hits = [];
  for (const word of words) {
    for (const at of positions(plain, word)) {
      if (map[at] >= end) break;
      if (map[at + word.text.length - 1] < start) continue;
      const [from, to] = range(at, word.text.length);
      hits.push([Math.max(from, start), Math.min(to, end)]);
    }
  }
  hits.sort((a, b) => a[0] - b[0]);

  /** @type {{ text: string, hit: boolean }[]} */
  const pieces = start > 0 ? [{ text: '… ', hit: false }] : [];
  let done = start;
  for (let i = 0; i < hits.length; ) {
    let [from, to] = hits[i++];
    while (i < hits.length && hits[i][0] <= to) to = Math.max(to, hits[i++][1]);
    if (from > done) pieces.push({ text: source.slice(done, from), hit: false });
    pieces.push({ text: source.slice(from, to), hit: true });
    done = to;
  }
  if (done < end) pieces.push({ text: source.slice(done, end), hit: false });
  if (end < source.length) pieces.push({ text: ' …', hit: false });
  return pieces;
}
