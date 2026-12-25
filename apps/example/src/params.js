/**
 * URL parameter matchers. In SvelteKit 3 they are Standard Schema validators, exported together
 * as `params`; a library such as Valibot or Zod can make them, or they can be written by hand.
 */

/** Site language prefix: /ar/… is Arabic, no prefix is English. */
const lang = {
  '~standard': {
    version: 1,
    vendor: 'gluon-example',
    validate: (/** @type {unknown} */ value) => (value === 'ar' ? { value } : { issues: [{ message: 'Not a site language.' }] })
  }
};

export const params = { lang };
