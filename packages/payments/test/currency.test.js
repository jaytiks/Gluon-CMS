import { describe, test, expect } from 'vitest';
import { ValidationError } from 'gluon-cms';
import { amountText, checkAmount, decimalsOf, formatAmount } from '../src/index.js';

const currencies = { AED: { min: 1000, max: 5_000_000 }, JPY: {}, BHD: {} };

describe('currencies', () => {
  test('decimals are 0, 2 or 3', () => {
    for (const c of 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'.split(' ')) expect(decimalsOf(c)).toBe(0);
    for (const c of 'BHD IQD JOD KWD LYD OMR TND'.split(' ')) expect(decimalsOf(c)).toBe(3);
    for (const c of ['AED', 'USD', 'EUR', 'HUF']) expect(decimalsOf(c)).toBe(2);
  });

  test('amountText writes the amount with the currency decimals', () => {
    expect(amountText(25000, 'AED')).toBe('250.00 AED');
    expect(amountText(500, 'JPY')).toBe('500 JPY');
    expect(amountText(10000, 'BHD')).toBe('10.000 BHD');
    expect(amountText(5, 'AED')).toBe('0.05 AED');
    expect(amountText(2147483647, 'USD')).toBe('21474836.47 USD');
  });

  test('formatAmount follows the locale and the currency decimals, with Latin digits in Arabic', () => {
    expect(formatAmount(123450, 'USD', 'en-US')).toBe('$1,234.50');
    expect(formatAmount(500, 'JPY', 'en-US')).toBe('¥500');
    // Intl itself would give IQD no decimals.
    expect(formatAmount(10000, 'IQD', 'en-US')).toContain('10.000');
    expect(formatAmount(25000, 'AED', 'ar')).toContain('250.00');
    expect(formatAmount(25000, 'AED', 'ar-AE')).toContain('250.00');
    expect(formatAmount(25000, 'AED')).toContain('250.00');
    expect(formatAmount(25000, 'AED', 'ar-AE-u-ca-gregory')).toContain('250.00');
  });

  test('a valid amount passes, including both limits', () => {
    for (const amount of [1000, 25000, 5_000_000]) expect(() => checkAmount(amount, 'AED', currencies)).not.toThrow();
    for (const amount of [1, 2147483647]) expect(() => checkAmount(amount, 'JPY', currencies)).not.toThrow();
  });

  test.each([0, -1, 1.5, NaN, Infinity, '100', null, undefined, 2147483648])('refuses the amount %s', (amount) => {
    expect(() => checkAmount(amount, 'JPY', currencies)).toThrow(ValidationError);
  });

  test('refuses a currency that is not configured', () => {
    for (const currency of ['USD', 'aed', 'toString', undefined]) {
      expect(() => checkAmount(1000, currency, currencies)).toThrow(ValidationError);
    }
  });

  test('refuses amounts outside min and max', () => {
    expect(() => checkAmount(999, 'AED', currencies)).toThrow(ValidationError);
    expect(() => checkAmount(5_000_001, 'AED', currencies)).toThrow(ValidationError);
    const err = (() => {
      try {
        checkAmount(999, 'AED', currencies);
      } catch (e) {
        return e;
      }
    })();
    expect(err.errors).toEqual([{ path: 'amount', message: 'Must be at least 10.00 AED.' }]);
  });
});
