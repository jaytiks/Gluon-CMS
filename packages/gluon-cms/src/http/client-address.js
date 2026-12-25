/**
 * The visitor's IP address, worked out only from proxies you trust.
 *
 * Without `trustedProxies`, Gluon uses SvelteKit's `event.getClientAddress()` as it is (with
 * adapter-node that is the socket address, or the header named by ADDRESS_HEADER/XFF_DEPTH).
 *
 * With `trustedProxies`, Gluon reads `X-Forwarded-For` itself: it starts from the address that
 * opened the connection and walks the header from right to left while each hop is a trusted
 * proxy. The first untrusted address is the visitor. Entries to the left of it were written by
 * the visitor and are never used, so a made-up `X-Forwarded-For` cannot choose the address.
 *
 * Parsing is done here (no dependency): IPv4, IPv6 (with `::`, embedded IPv4, zone ids,
 * brackets and ports) and IPv4-mapped IPv6 (`::ffff:1.2.3.4`, treated as IPv4).
 */

/** Named ranges usable in `trustedProxies`. */
const NAMED_RANGES = {
  loopback: ['127.0.0.0/8', '::1/128'],
  private: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', 'fc00::/7'],
  linklocal: ['169.254.0.0/16', 'fe80::/10']
};

/**
 * @typedef {{ version: 4 | 6, bytes: Uint8Array }} IP
 * @typedef {IP & { bits: number }} Range
 * @typedef {{ hops: number } | { ranges: Range[] } | null} TrustedProxies
 */

/**
 * Parse an IP address. Accepts `[v6]:port`, `v4:port` and `%zone`. IPv4-mapped IPv6 becomes IPv4.
 * @param {unknown} input
 * @returns {IP | null}
 */
export function parseIP(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s || s.length > 64) return null;
  const bracket = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(s);
  if (bracket) s = bracket[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  const v4 = parseIPv4(s);
  if (v4) return { version: 4, bytes: v4 };
  const v6 = parseIPv6(s);
  if (!v6) return null;
  const mapped = v6.slice(0, 10).every((b) => b === 0) && v6[10] === 0xff && v6[11] === 0xff;
  return mapped ? { version: 4, bytes: v6.slice(12) } : { version: 6, bytes: v6 };
}

/** @param {string} s */
function parseIPv4(s) {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(parts[i]) || (parts[i].length > 1 && parts[i][0] === '0')) return null;
    const n = Number(parts[i]);
    if (n > 255) return null;
    out[i] = n;
  }
  return out;
}

/** @param {string} s */
function parseIPv6(s) {
  if (!/^[0-9a-fA-F:.]+$/.test(s)) return null;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  /** @param {string} part */
  const groups = (part) => {
    if (part === '') return [];
    const list = part.split(':');
    /** @type {number[]} */
    const out = [];
    for (const [i, g] of list.entries()) {
      if (i === list.length - 1 && g.includes('.')) {
        const v4 = parseIPv4(g);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
        out.push(parseInt(g, 16));
      }
    }
    return out;
  };
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1 ? head.length !== 8 : head.length + tail.length > 7) return null;
  const all = [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
  const out = new Uint8Array(16);
  all.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
}

/**
 * A stable text form of an address, for rate-limit keys and logs.
 * IPv6 is written as eight full groups without compression.
 * @param {IP} ip
 */
export function formatIP(ip) {
  if (ip.version === 4) return Array.from(ip.bytes).join('.');
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((ip.bytes[i] << 8) | ip.bytes[i + 1]).toString(16));
  return groups.join(':');
}

/** The address in its stable text form, or null when it is not an IP address. @param {unknown} input */
export function normalizeIP(input) {
  const ip = parseIP(input);
  return ip ? formatIP(ip) : null;
}

/**
 * The network an address belongs to for rate limiting: its /24 (IPv4) or /64 (IPv6). One
 * person usually controls a whole /64, and often many addresses in one /24.
 * @param {unknown} input
 */
export function networkOf(input) {
  const ip = parseIP(input);
  if (!ip) return null;
  if (ip.version === 4) return `${ip.bytes[0]}.${ip.bytes[1]}.${ip.bytes[2]}.0/24`;
  const bytes = new Uint8Array(16);
  bytes.set(ip.bytes.subarray(0, 8));
  return `${formatIP({ version: 6, bytes })}/64`;
}

/**
 * Parse `10.0.0.0/8`, `2001:db8::/32` or a single address (a /32 or /128).
 * @param {unknown} input
 * @returns {Range | null}
 */
export function parseRange(input) {
  if (typeof input !== 'string') return null;
  const [addr, bitsText, extra] = input.trim().split('/');
  if (extra !== undefined) return null;
  // A range is a bare address: no brackets, port or zone.
  if (/[[\]%]/.test(addr) || /^\d{1,3}(\.\d{1,3}){3}:/.test(addr.trim())) return null;
  const ip = parseIP(addr);
  if (!ip) return null;
  const max = ip.version === 4 ? 32 : 128;
  let bits = max;
  if (bitsText !== undefined) {
    if (!/^\d{1,3}$/.test(bitsText)) return null;
    bits = Number(bitsText);
    if (bits > max) return null;
    // `::ffff:10.0.0.0/104` style ranges: count the bits against the IPv4 part.
    if (ip.version === 4 && addr.includes(':')) {
      if (bits < 96) return null;
      bits -= 96;
    }
  }
  return { ...ip, bits };
}

/** @param {IP} ip @param {Range} range */
export function inRange(ip, range) {
  if (ip.version !== range.version) return false;
  const full = Math.floor(range.bits / 8);
  for (let i = 0; i < full; i++) if (ip.bytes[i] !== range.bytes[i]) return false;
  const rest = range.bits % 8;
  if (!rest) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return (ip.bytes[full] & mask) === (range.bytes[full] & mask);
}

/**
 * Check `trustedProxies`: a number of proxy hops in front of the app, or a list of addresses,
 * CIDR ranges and the names `loopback`, `private` and `linklocal`.
 * @param {unknown} input @param {(where: string, message: string) => void} problem
 * @returns {TrustedProxies}
 */
export function sanitizeTrustedProxies(input, problem) {
  if (input === undefined || input === null || input === false) return null;
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || input < 1 || input > 20) {
      problem('trustedProxies', 'as a number, must be the count of proxies in front of the app (a whole number from 1 to 20).');
      return null;
    }
    return { hops: input };
  }
  const list = typeof input === 'string' ? [input] : input;
  if (!Array.isArray(list) || list.length === 0) {
    problem('trustedProxies', 'must be a number of proxy hops, or a non-empty list of addresses and CIDR ranges such as ["10.0.0.0/8"].');
    return null;
  }
  /** @type {Range[]} */
  const ranges = [];
  for (const [i, entry] of list.entries()) {
    const named = typeof entry === 'string' ? NAMED_RANGES[/** @type {keyof typeof NAMED_RANGES} */ (entry.trim().toLowerCase())] : null;
    if (named) {
      for (const r of named) ranges.push(/** @type {Range} */ (parseRange(r)));
      continue;
    }
    const r = parseRange(entry);
    if (!r) {
      problem(`trustedProxies[${i}]`, `"${entry}" is not an IP address, a CIDR range (such as 10.0.0.0/8) or one of loopback, private, linklocal.`);
      continue;
    }
    ranges.push(r);
  }
  return { ranges };
}

/** @param {any} event */
function getClientAddress(event) {
  try {
    return event.getClientAddress();
  } catch {
    return null; // not available in every environment (e.g. prerendering)
  }
}

/**
 * The address that opened the connection. adapter-node exposes the Node request as
 * `event.platform.req`; elsewhere fall back to `getClientAddress()`.
 * @param {any} event
 */
function peerAddress(event) {
  const socket = event.platform?.req?.socket;
  return socket?.remoteAddress ?? getClientAddress(event);
}

/**
 * The client's address from a list of hops, nearest last (`[...X-Forwarded-For, peer]`).
 * @param {string[]} hops @param {NonNullable<TrustedProxies>} trusted
 * @returns {string | null}
 */
export function pickClientAddress(hops, trusted) {
  if ('hops' in trusted) {
    const i = hops.length - 1 - trusted.hops;
    return i >= 0 ? normalizeIP(hops[i]) : null;
  }
  for (let i = hops.length - 1; i >= 0; i--) {
    const ip = parseIP(hops[i]);
    if (!ip) return null; // a garbled hop: the address cannot be trusted
    if (i === 0 || !trusted.ranges.some((r) => inRange(ip, r))) return formatIP(ip);
  }
  return null;
}

/**
 * Make the function that gives a request's client address (normalized), or null when unknown.
 * @param {TrustedProxies} trusted
 * @returns {(event: any) => string | null}
 */
export function createAddressResolver(trusted) {
  if (!trusted) return (event) => normalizeIP(getClientAddress(event));
  return (event) => {
    const peer = peerAddress(event);
    if (!peer) return null;
    const header = event.request?.headers?.get?.('x-forwarded-for') ?? '';
    const forwarded = header
      .split(',')
      .map((/** @type {string} */ s) => s.trim())
      .filter(Boolean);
    return pickClientAddress([...forwarded, peer], trusted);
  };
}
