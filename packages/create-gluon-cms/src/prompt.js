import { createInterface } from 'node:readline/promises';
import { InputError } from './create.js';

/** Ctrl+C or the end of the input, at a question. */
export class Cancelled extends Error {}

/**
 * Questions on the terminal. A wrong answer shows its message and asks again.
 * @param {{ input: NodeJS.ReadableStream, output: NodeJS.WritableStream }} io
 */
export function createPrompt({ input, output }) {
  const rl = createInterface({ input, output });
  rl.on('SIGINT', () => rl.close());
  const closed = new Promise((_, reject) => rl.once('close', () => reject(new Cancelled())));
  closed.catch(() => {});

  /**
   * @template T
   * @param {string} question
   * @param {(answer: string) => T} check  throws an InputError when the answer is no good
   * @returns {Promise<T>}
   */
  async function ask(question, check) {
    for (;;) {
      const answer = /** @type {string} */ (await Promise.race([closed, rl.question(question)]).catch(() => { throw new Cancelled(); }));
      try {
        return check(answer.trim());
      } catch (err) {
        if (!(err instanceof InputError)) throw err;
        output.write(`  ${err.message}\n`);
      }
    }
  }

  return {
    /**
     * @template T
     * @param {string} question
     * @param {string} fallback  used for an empty answer
     * @param {(answer: string) => T} check
     */
    text: (question, fallback, check) => ask(`${question} (${fallback}): `, (answer) => check(answer || fallback)),

    /**
     * A numbered list. The number or the value is an answer; an empty one takes the first choice.
     * @param {string} question
     * @param {{ value: string, label: string, hint: string }[]} choices
     * @returns {Promise<string>}
     */
    choose(question, choices) {
      const width = Math.max(...choices.map((c) => c.label.length));
      output.write(`${question}\n${choices.map((c, i) => `  ${i + 1}) ${c.label.padEnd(width)}  ${c.hint}\n`).join('')}`);
      return ask(`Choose 1-${choices.length} (1): `, (answer) => {
        const wanted = (answer || '1').toLowerCase();
        const choice = choices.find((c, i) => wanted === String(i + 1) || wanted === c.value || wanted === c.label.toLowerCase());
        if (!choice) throw new InputError(`Type a number from 1 to ${choices.length}.`);
        return choice.value;
      });
    },

    close: () => rl.close()
  };
}
