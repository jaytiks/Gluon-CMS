import { building } from '$app/env';
import { createCMS } from 'gluon-cms';
import config from '../../../cms.config.js';

// While SvelteKit builds, route modules are imported for analysis: Gluon then opens the
// database only if something actually reads content (a prerendered page).
export const cms = await createCMS(config, { building });
