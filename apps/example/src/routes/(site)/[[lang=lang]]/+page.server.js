import { loadPage } from '#lib/server/content.js';

export const load = ({ locals }) => loadPage(locals, 'home');
