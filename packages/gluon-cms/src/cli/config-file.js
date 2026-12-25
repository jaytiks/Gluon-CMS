import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** What every command line of Gluon starts with: the environment file and cms.config.js. */

/**
 * @typedef {Object} CommandIO
 * @property {string} [cwd]
 * @property {(msg: string) => void} [log]
 * @property {Record<string, string | undefined>} [env]  given instead of the process's own; no file is read then
 */

/**
 * The environment of a command, with the file's variables if there is one.
 * @param {string | null} file  relative to the project; null for no file
 * @param {CommandIO} io
 * @returns {Record<string, string | undefined>}
 */
export function commandEnv(file, { env, cwd = process.cwd() }) {
  if (env) return env;
  const envFile = file === null ? null : path.resolve(cwd, file);
  if (envFile && existsSync(envFile) && typeof process.loadEnvFile === 'function') process.loadEnvFile(envFile);
  return process.env;
}

/**
 * Load the config file and run a command with it, in the project's folder: paths in the config
 * (database file, migration folder) are relative to it.
 * @param {{ config: string, envFile?: string }} files  envFile: default `.env`
 * @param {CommandIO} io
 * @param {(site: { module: Record<string, any>, env: Record<string, string | undefined>, cwd: string, log: (msg: string) => void }) => Promise<number>} command
 *   module: what the config file exports
 * @returns {Promise<number>} the command's exit code, or 1 without a config file
 */
export async function withConfigFile({ config, envFile = '.env' }, io, command) {
  const { cwd = process.cwd(), log = console.log } = io;
  const env = commandEnv(envFile, io);
  const configFile = path.resolve(cwd, config);
  if (!existsSync(configFile)) {
    log(`Config file not found: ${configFile}`);
    return 1;
  }
  const previousCwd = process.cwd();
  if (previousCwd !== cwd) process.chdir(cwd);
  try {
    return await command({ module: await import(pathToFileURL(configFile).href), env, cwd, log });
  } finally {
    if (process.cwd() !== previousCwd) process.chdir(previousCwd);
  }
}
