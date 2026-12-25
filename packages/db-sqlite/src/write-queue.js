import { LibsqlError } from '@libsql/client';

/**
 * SQLite allows one writer at a time. libSQL gives each transaction its own connection and waits
 * for the write lock synchronously, so a second writer in the same process stops the event loop,
 * and with it the transaction it is waiting for: it can only time out (`SQLITE_BUSY`). So writes
 * of one process take turns here, before they reach SQLite.
 *
 * A turn is first come, first served. A write gives up with `SQLITE_BUSY` when one transaction
 * keeps the turn for longer than its timeout while it waits, not because the queue is long. That
 * also ends a write that waits for the very transaction it was called from (a hook that does not
 * pass `req`), which would otherwise wait forever.
 */
export class WriteQueue {
  #busy = false;
  /** When the current turn began. */
  #since = 0;
  /** @type {Set<{ grant: () => void }>} in order of arrival */
  #waiting = new Set();

  /**
   * Wait for a turn. Resolves to a function that ends it (safe to call twice).
   * @param {number} timeout ms
   * @returns {Promise<() => void>}
   */
  acquire(timeout) {
    if (!this.#busy) return Promise.resolve(this.#begin());
    return new Promise((resolve, reject) => {
      const arrived = performance.now();
      /** @type {ReturnType<typeof setTimeout>} */
      let timer;
      const waiter = {
        grant: () => {
          clearTimeout(timer);
          resolve(this.#begin());
        }
      };
      const check = () => {
        const left = Math.max(arrived, this.#since) + timeout - performance.now();
        if (left > 0) {
          timer = setTimeout(check, Math.ceil(left));
          return;
        }
        this.#waiting.delete(waiter);
        reject(busyError(timeout));
      };
      this.#waiting.add(waiter);
      timer = setTimeout(check, timeout);
    });
  }

  #begin() {
    this.#busy = true;
    this.#since = performance.now();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#busy = false;
      const [next] = this.#waiting;
      if (!next) return;
      this.#waiting.delete(next);
      next.grant();
    };
  }
}

/** @param {number} timeout */
function busyError(timeout) {
  return new LibsqlError(
    `database is locked: another transaction in this process has been open for more than ${timeout} ms. ` +
      'If this write was made in a hook, pass `req` to it so that it joins the transaction.',
    'SQLITE_BUSY'
  );
}

/** @type {Map<string, WriteQueue>} */
const queues = new Map();

/**
 * The queue of a database file, shared by every adapter in this process that opens the file.
 * @param {string} file absolute path
 */
export function queueFor(file) {
  let queue = queues.get(file);
  if (!queue) queues.set(file, (queue = new WriteQueue()));
  return queue;
}

/** Whether a statement only reads. When in doubt it counts as a write, which at worst waits. */
export function isRead(/** @type {string} */ sql) {
  const s = sql.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/|\()+/, '');
  if (/^(select|values|explain)\b/i.test(s)) return true;
  if (/^pragma\b/i.test(s)) return !s.includes('=');
  return /^with\b/i.test(s) && !/\b(insert|update|delete|replace)\b/i.test(s);
}

/**
 * Make every write of a local libSQL client take its turn in `queue`: single statements, batches,
 * and transactions (until they commit, roll back or close). Reads, and statements inside a
 * transaction, do not wait.
 * @param {import('@libsql/client').Client} client
 * @param {WriteQueue} queue
 * @param {number} timeout ms
 */
export function queueWrites(client, queue, timeout) {
  /** @param {(...args: any[]) => Promise<any>} fn */
  const queued =
    (fn) =>
    async (/** @type {any[]} */ ...args) => {
      const end = await queue.acquire(timeout);
      try {
        return await fn(...args);
      } finally {
        end();
      }
    };

  const execute = /** @type {(...args: any[]) => Promise<any>} */ (client.execute.bind(client));
  const queuedExecute = queued(execute);
  client.execute = (/** @type {any} */ stmt, /** @type {any[]} */ ...rest) =>
    (isRead(typeof stmt === 'string' ? stmt : stmt.sql) ? execute : queuedExecute)(stmt, ...rest);
  client.batch = queued(client.batch.bind(client));
  client.migrate = queued(client.migrate.bind(client));
  client.executeMultiple = queued(client.executeMultiple.bind(client));

  const transaction = client.transaction.bind(client);
  client.transaction = async (mode = 'write') => {
    if (mode === 'read') return transaction(mode);
    const end = await queue.acquire(timeout);
    try {
      const tx = await transaction(mode);
      const { commit, rollback, close } = tx;
      tx.commit = () => commit.call(tx).finally(end);
      tx.rollback = () => rollback.call(tx).finally(end);
      tx.close = () => {
        try {
          close.call(tx);
        } finally {
          end();
        }
      };
      return tx;
    } catch (err) {
      end();
      throw err;
    }
  };
}
