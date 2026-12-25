import { existsSync } from 'node:fs';
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';

export default ({ command }) => {
  // The CMS reads its settings from the environment; `pnpm seed` and `gluon` load .env too.
  if (command === 'serve' && existsSync('.env')) process.loadEnvFile('.env');
  return { plugins: [sveltekit({ adapter: adapter() })] };
};
