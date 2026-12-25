import { building } from '$app/env';
import { payments } from '../../../cms.config.js';
import { cms } from './cms.js';

// While SvelteKit builds, no keys are read and the background check does not start.
export const pay = payments.connect(cms, { building });

// adapter-node sends this once its server has closed. The payments come first: their background
// check still needs the database.
if (!building) {
  process.once('sveltekit:shutdown', async () => {
    await pay.close();
    await cms.close();
  });
}
