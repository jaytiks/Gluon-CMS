import { describe, expect, test } from 'vitest';
import { toFils } from '../../../apps/example/src/lib/amount.js';

/** The example site's donation form has no test run of its own for this. */
describe('an amount as typed, in fils', () => {
  test.each([
    ['75', 7500],
    ['10.5', 1050],
    ['10.50', 1050],
    ['10.05', 1005],
    ['0.29', 29],
    ['1.1', 110],
    ['0', 0],
    ['007', 700],
    ['999999999.99', 99999999999],
    ['٧٥', 7500],
    ['١٠٫٥', 1050],
    ['١٠.٥٠', 1050],
    ['1٠', 1000]
  ])('%j is %i', (typed, fils) => expect(toFils(typed)).toBe(fils));

  test.each([
    ['nothing', ''],
    ['a space', ' '],
    ['a sign', '+75'],
    ['a minus', '-75'],
    ['another minus', '\u221275'],
    ['an inner space', '1 000'],
    ['a no-break space', '1\u00a0000'],
    ['a line break', '75\n'],
    ['a comma', '1,000'],
    ['a decimal comma', '10,5'],
    ['the Arabic thousands sign', '١٬٠٠٠'],
    ['an exponent', '1e3'],
    ['hexadecimal', '0x10'],
    ['three decimals', '10.555'],
    ['three Arabic decimals', '١٠٫٥٥٥'],
    ['two decimal signs', '1.2.3'],
    ['two Arabic decimal signs', '1٫2٫3'],
    ['no digit after the sign', '10.'],
    ['no digit before it', '.5'],
    ['a word', 'ten'],
    ['a currency', '75 AED'],
    ['ten digits', '1000000000'],
    ['a very long number', '9'.repeat(1_000_000)],
    ['many Arabic digits', '٩'.repeat(1_000_000)]
  ])('%s is refused', (_name, typed) => expect(toFils(typed)).toBe(null));
});
