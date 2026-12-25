import { createHmac } from 'node:crypto';

/**
 * A stand-in for Stripe's API, in memory, to be given to `stripe()` as `fetch`. It refuses what
 * the documentation says Stripe refuses, as far as the adapter could get it wrong.
 */

const LOCALES =
  'ar auto bg cs da de el en en-GB es es-419 et fi fil fr fr-CA he hr hu id it ja ko lt lv ms mt nb nl pl pt pt-BR ro ru sk sl sv th tr vi zh zh-HK zh-TW'.split(' ');
const seconds = () => Math.floor(Date.now() / 1000);

/** `a[b][0][c]=1` as nested objects. @param {URLSearchParams} params */
function nested(params) {
  const out = {};
  for (const [name, value] of params) {
    const path = name.split(/[[\]]+/).filter(Boolean);
    let at = out;
    for (const key of path.slice(0, -1)) at = at[key] ??= {};
    at[path.at(-1)] = value;
  }
  return out;
}

export function fakeStripe({ key = 'sk_test_fake', secret = 'whsec_fake' } = {}) {
  const livemode = key.includes('_live_');
  /** @type {any[]} newest first, as Stripe lists them */
  const sessions = [];
  /** Answers by idempotency key. @type {Map<string, { body: string, answer: any }>} */
  const answers = new Map();
  /** @type {Array<{ method: string, url: URL, headers: Headers, form: Record<string, string> }>} */
  const requests = [];
  /** @type {Array<() => Response>} */
  const replies = [];

  const error = (status, type, code, message) => Response.json({ error: { type, code, message, param: 'x' } }, { status });
  const get = (id) => {
    const session = sessions.find((s) => s.id === id);
    if (!session) throw new Error(`The fake has no session "${id}".`);
    return session;
  };

  /** A session as it is sent: linked objects are ids unless `expand` names them. */
  const sent = (session, expand) => {
    const { payment_intent: intent, ...rest } = structuredClone(session);
    if (!intent) return { ...rest, payment_intent: null };
    if (!expand.some((path) => path.startsWith('payment_intent'))) return { ...rest, payment_intent: intent.id };
    if (!expand.includes('payment_intent.latest_charge')) intent.latest_charge = intent.latest_charge?.id ?? null;
    return { ...rest, payment_intent: intent };
  };

  function create(form, body, idempotencyKey) {
    const before = answers.get(idempotencyKey);
    if (before) return before.body === body ? Response.json(before.answer) : error(400, 'idempotency_error', undefined, `Not the same: ${body}`);
    const input = nested(new URLSearchParams(body));
    const [{ price_data: price }] = Object.values(input.line_items);
    const total = Number(price.unit_amount);
    const lasts = Number(form.expires_at) - seconds();
    if (lasts < 1800 || lasts > 86_400) return error(400, 'invalid_request_error', undefined, `Bad expires_at: ${form.expires_at}`);
    if (!LOCALES.includes(form.locale)) return error(400, 'invalid_request_error', undefined, `Bad locale: ${form.locale}`);
    if (price.currency !== price.currency.toLowerCase()) return error(400, 'invalid_request_error', undefined, 'Bad currency');
    if (price.currency === 'aed' && total < 200) return error(400, 'invalid_request_error', 'amount_too_small', `Too small for ${form.customer_email}`);
    if (['isk', 'ugx'].includes(price.currency) && total % 100) return error(400, 'invalid_request_error', undefined, 'No fractions');
    const session = {
      id: `cs_test_${sessions.length + 1}`, object: 'checkout.session', created: seconds(), livemode,
      amount_total: total, currency: price.currency, status: 'open', payment_status: 'unpaid', payment_intent: null,
      metadata: input.metadata ?? {}, url: `https://checkout.stripe.com/c/pay/${sessions.length + 1}`,
      intentMetadata: input.payment_intent_data?.metadata ?? {}
    };
    sessions.unshift(session);
    answers.set(idempotencyKey, { body, answer: sent(session, []) });
    return Response.json(sent(session, []));
  }

  function list({ searchParams: query }) {
    const expand = query.getAll('expand[]').map((path) => path.replace(/^data\./, ''));
    const bound = (name, fallback) => Number(query.get(`created[${name}]`) ?? fallback);
    const found = sessions.filter(
      ({ created: c }) => c >= bound('gte', 0) && c > bound('gt', -1) && c < bound('lt', Infinity) && c <= bound('lte', Infinity)
    );
    const after = query.get('starting_after');
    const from = after ? found.findIndex((s) => s.id === after) + 1 : 0;
    const to = from + Number(query.get('limit') ?? 10);
    return Response.json({ object: 'list', has_more: to < found.length, data: found.slice(from, to).map((s) => sent(s, expand)) });
  }

  /** @type {typeof globalThis.fetch} */
  const fetch = async (address, init = {}) => {
    const url = new URL(String(address));
    if (url.origin !== 'https://api.stripe.com') throw new Error(`The fake is not at ${url.origin}.`);
    const { method = 'GET' } = init;
    const headers = new Headers(init.headers);
    const body = init.body === undefined ? '' : String(init.body);
    const form = Object.fromEntries(new URLSearchParams(body));
    requests.push({ method, url, headers, form });
    const reply = replies.shift();
    if (reply) return reply();
    if (headers.get('authorization') !== `Bearer ${key}`) return error(401, 'invalid_request_error', undefined, `Invalid API Key provided: ${headers.get('authorization')}`);

    if (url.pathname === '/v1/checkout/sessions') return method === 'POST' ? create(form, body, headers.get('idempotency-key')) : list(url);
    const id = decodeURIComponent(url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/)?.[1] ?? '');
    const session = sessions.find((s) => s.id === id);
    if (!session) return error(404, 'invalid_request_error', 'resource_missing', `No such checkout.session: ${id}`);
    return Response.json(sent(session, url.searchParams.getAll('expand[]')));
  };

  const intent = (session, status, charge) => {
    session.payment_intent = {
      id: `pi_${session.id}`, object: 'payment_intent', status, metadata: session.intentMetadata,
      latest_charge: charge && { id: `ch_${session.id}`, object: 'charge', created: seconds(), amount_refunded: 0, disputed: false, ...charge }
    };
  };

  const control = {
    get,
    pay(id) {
      Object.assign(get(id), { status: 'complete', payment_status: 'paid' });
      intent(get(id), 'succeeded', { status: 'succeeded' });
    },
    /** A bank payment that takes days. */
    process(id) {
      get(id).status = 'complete';
      intent(get(id), 'processing', { status: 'pending' });
    },
    fail(id) {
      get(id).status = 'complete';
      intent(get(id), 'requires_payment_method', { status: 'failed' });
    },
    expire(id) {
      get(id).status = 'expired';
    },
    /** `amount` as Stripe counts it. */
    refund(id, amount) {
      get(id).payment_intent.latest_charge.amount_refunded = amount;
    },
    dispute(id) {
      get(id).payment_intent.latest_charge.disputed = true;
    },
    /** The next request gets this instead. */
    answerNext: (/** @type {() => Response} */ reply) => void replies.push(reply)
  };

  /** The webhook Stripe sends with this event: as text, or as an object with what matters of it. */
  const webhook = (event, { signedWith = secret, at = seconds() } = {}) => {
    const body = typeof event === 'string' ? event : JSON.stringify({ id: 'evt_1', object: 'event', livemode, ...event });
    const signature = createHmac('sha256', signedWith).update(`${at}.${body}`).digest('hex');
    return { headers: new Headers({ 'stripe-signature': `t=${at},v1=${signature},v0=${'0'.repeat(64)}` }), rawBody: new TextEncoder().encode(body) };
  };
  const sessionEvent = (id, type = 'checkout.session.completed') => ({ type, data: { object: sent(get(id), []) } });

  return { key, secret, fetch, requests, sessions, control, webhook, sessionEvent };
}
