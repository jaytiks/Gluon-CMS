/**
 * Browser-safe helpers, for use in a site's components and in custom admin code. Nothing here
 * touches the database, secrets or Node built-ins.
 *
 * The built-in validators (the same functions the server runs), admin conditions, slugs, rich
 * text to plain text or HTML, `srcset` for images, and how search folds and marks text. Svelte components are in
 * `gluon-cms/components`. Live preview arrives in Phase 5.
 * @module
 */
export { validateValue, validators } from './validation/validators.js';
export { evaluateCondition } from './admin/shared/conditions.js';
export { labelText, slugify } from './admin/shared/labels.js';
export { richTextToPlainText, richTextToHTML, escapeHTML } from './richtext/render.js';
export { isSafeHref } from './richtext/schema.js';
export { srcset } from './uploads/srcset.js';
export { fold, highlight, searchWords } from './search/text.js';
