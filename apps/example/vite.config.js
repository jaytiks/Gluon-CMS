import { existsSync } from 'node:fs';
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { loadEnv } from 'vite';

let warned = false;

export default ({ command, mode }) => {
  // The CMS reads its settings from the environment. `pnpm dev` takes them from .env, as `pnpm seed` and `gluon` do.
  if (command === 'serve' && existsSync('.env')) process.loadEnvFile('.env');
  // Built pages contain full addresses (canonical and hreflang links), so the build needs to know the site's.
  const origin = loadEnv(mode, process.cwd(), '').ORIGIN || undefined;
  return {
    plugins: [
      {
        name: 'check-origin',
        apply: 'build',
        buildStart() {
          if (!origin && !warned) console.warn('ORIGIN is not set: canonical links in the built pages will not have the right address.');
          warned = true;
        }
      },
      sveltekit({
        adapter: adapter(),
        paths: command === 'build' && origin ? { origin } : {},
        prerender: {
          // A link an editor mistyped must not stop the whole site from being built.
          handleHttpError: ({ status, path, referrer, message }) => {
            if (status !== 404 || !referrer) throw new Error(message);
            console.warn(`Broken link: ${path} (on ${referrer})`);
          }
        }
      })
    ]
  };
};
