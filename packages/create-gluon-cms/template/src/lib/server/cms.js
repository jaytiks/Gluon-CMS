import { building } from '$app/env';
import { createCMS } from 'gluon-cms';
import config from '../../../cms.config.js';

// `vite build` imports this module to analyse the routes: with `building`, the database is opened
// only if something reads content.
export const cms = await createCMS(config, { building });
