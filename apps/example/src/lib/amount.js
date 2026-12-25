/**
 * An amount as typed, in fils: '10.5' is 1050. The digits are only moved, never calculated with,
 * because 0.1 + 0.2 is not 0.3 in floating point.
 * @param {string} text  also with Arabic digits and the Arabic decimal sign
 * @returns {number | null} null for anything that is not an amount, such as one with three decimals
 */
export function toFils(text) {
  const latin = text.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace('٫', '.');
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(latin);
  return match && Number(match[1] + (match[2] ?? '').padEnd(2, '0'));
}
