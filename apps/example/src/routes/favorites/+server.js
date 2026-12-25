import { json } from '@sveltejs/kit';
import { Conflict } from 'gluon-cms';

/** @param {any} user */
const isCustomer = (user) => user?.collection === 'customers';

/** @param {App.Locals['cms']} cms @param {any} user @returns {Promise<string[]>} */
async function currentSlugs(cms, user) {
  const customer = await cms.findByID({ collection: 'customers', id: user.id, depth: 1 });
  return (customer.favorites ?? []).flatMap((/** @type {any} */ product) => product.slug ?? []);
}

/**
 * Changes the list as it is now. Two hearts pressed quickly, or on two devices, would otherwise both
 * start from the same list and the second would undo the first: `expectedUpdatedAt` refuses a save
 * that starts from an old copy, and then it starts again from the new one.
 * @param {App.Locals} locals @param {(ids: Set<string>) => void} change
 */
async function changeFavorites({ cms, user }, change) {
  for (let attempt = 1; ; attempt++) {
    const customer = await cms.findByID({ collection: 'customers', id: user.id, depth: 0 });
    const ids = new Set((customer.favorites ?? []).map(String));
    change(ids);
    try {
      await cms.update({ collection: 'customers', id: user.id, data: { favorites: [...ids] }, expectedUpdatedAt: customer.updatedAt });
      return;
    } catch (err) {
      if (!(err instanceof Conflict) || attempt === 10) throw err;
    }
  }
}

/** @param {unknown} value @returns {string[] | null} */
const slugList = (value = []) => (Array.isArray(value) && value.length <= 100 && value.every((slug) => typeof slug === 'string') ? value : null);

export async function GET({ locals }) {
  if (!isCustomer(locals.user)) return json({ slugs: [] }, { status: 401 });
  return json({ slugs: await currentSlugs(locals.cms, locals.user) });
}

/** Adds and removes products (by slug) in the signed-in customer's favorites. Unknown slugs are ignored. */
export async function POST({ locals, request }) {
  if (!isCustomer(locals.user)) return json({ error: 'Sign in first.' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const add = slugList(body?.add);
  const remove = slugList(body?.remove);
  if (!body || !add || !remove) return json({ error: 'Send { add, remove }: lists of up to 100 product slugs.' }, { status: 400 });
  if (add.length || remove.length) {
    const { docs } = await locals.cms.find({ collection: 'products', where: { slug: { in: [...add, ...remove] } }, limit: 200, depth: 0 });
    await changeFavorites(locals, (ids) => {
      for (const product of docs) {
        if (remove.includes(product.slug)) ids.delete(product.id);
        else ids.add(product.id);
      }
    });
  }
  return json({ slugs: await currentSlugs(locals.cms, locals.user) });
}
