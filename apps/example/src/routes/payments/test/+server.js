import { error } from '@sveltejs/kit';
import { pay } from '#lib/server/payments.js';

/** The payment page of the test gateway. It does not exist when the site uses a real one. @param {import('@sveltejs/kit').RequestEvent} event */
function checkout({ request }) {
  const gateway = pay.gateways.get('test');
  if (!gateway) error(404);
  return gateway.handleCheckout(request);
}

export { checkout as GET, checkout as POST };
