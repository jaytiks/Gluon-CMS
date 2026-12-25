import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { withTimeLimit } from '../src/time-limit.js';

describe('withTimeLimit', () => {
  const unhandled = vi.fn();
  const output = vi.fn();
  beforeEach(() => {
    unhandled.mockClear();
    output.mockClear();
    process.on('unhandledRejection', unhandled);
    setLogOutput({ info: output, warn: output, error: output });
  });
  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    setLogOutput(null);
  });

  /** Longer than Node needs to report an unhandled rejection. */
  const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
  const timeout = () => new Error('too late');

  test('gives the result, or the error, that comes in time', async () => {
    expect(await withTimeLimit(async () => 5, 1000, timeout)).toBe(5);
    await expect(withTimeLimit(() => Promise.reject(new Error('refused')), 1000, timeout)).rejects.toThrow('refused');
  });

  test.each([
    ['rejection', (_, reject) => reject(new Error('mariam@example.com'))],
    ['result', (resolve) => resolve('mariam@example.com')]
  ])('a late %s is ignored, and nothing is written', async (_, end) => {
    let finish;
    const late = new Promise((resolve, reject) => (finish = () => end(resolve, reject)));
    await expect(withTimeLimit(() => late, 5, timeout)).rejects.toThrow('too late');
    finish();
    await wait();
    expect(unhandled).not.toHaveBeenCalled();
    expect(output).not.toHaveBeenCalled();
  });
});
