// The site's pictures, drawn as SVG and saved as PNG by the seed. Everything is computed from
// fixed numbers, so each run draws the same valley.
import sharp from 'sharp';

/** Repeatable random numbers. @param {number} seed */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const n = (/** @type {number} */ v) => v.toFixed(1);

/** The height of a ridge at x: a few waves of falling size. @returns {(x: number) => number} */
function ridge(seed, y, amp, wave) {
  const r = random(seed);
  const parts = [1, 2.1, 4.3, 9.1, 19, 41].map((f, i) => ({ f: f / wave, a: amp / 1.9 ** i, p: r() * 7 }));
  return (x) => y - parts.reduce((s, w, i) => s + (i < 3 ? 1 - Math.abs(Math.sin(x * w.f + w.p)) * 1.6 : Math.sin(x * w.f + w.p)) * w.a, 0);
}
function area(f, W, H) {
  let d = `M0 ${H}`;
  for (let x = 0; x <= W; x += 6) d += `L${x} ${n(f(x))}`;
  return `${d}L${W} ${H}Z`;
}

/** Contour lines of an invented terrain, as joined paths: one string per height. */
export function contours(seed, W, H, { step = 20, levels = 12, scale = 420 } = {}) {
  const r = random(seed);
  const table = Array.from({ length: 1024 }, r);
  const at = (i, j) => table[((i * 73856093) ^ (j * 19349663)) & 1023];
  const smooth = (t) => t * t * (3 - 2 * t);
  const noise = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
  };
  const height = (x, y) => noise(x / scale + 9, y / scale + 9) * 0.7 + noise(x / scale * 2.2 + 40, y / scale * 2.2 + 40) * 0.24 + noise(x / scale * 5 + 80, y / scale * 5 + 80) * 0.06;
  const cols = Math.ceil(W / step), rows = Math.ceil(H / step);
  const grid = Array.from({ length: rows + 1 }, (_, j) => Array.from({ length: cols + 1 }, (_, i) => height(i * step, j * step)));
  return Array.from({ length: levels }, (_, l) => {
    const level = 0.2 + (0.62 * (l + 0.5)) / levels;
    /** @type {Map<string, string[]>} */
    const next = new Map();
    const join = (a, b) => {
      next.set(a, [...(next.get(a) ?? []), b]);
      next.set(b, [...(next.get(b) ?? []), a]);
    };
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const [a, b, c, d] = [grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]];
        const cut = (p, q) => (level - p) / (q - p);
        const pts = [];
        if (a > level !== b > level) pts.push(`${n((i + cut(a, b)) * step)} ${n(j * step)}`);
        if (b > level !== c > level) pts.push(`${n((i + 1) * step)} ${n((j + cut(b, c)) * step)}`);
        if (d > level !== c > level) pts.push(`${n((i + cut(d, c)) * step)} ${n((j + 1) * step)}`);
        if (a > level !== d > level) pts.push(`${n(i * step)} ${n((j + cut(a, d)) * step)}`);
        if (pts.length >= 2) join(pts[0], pts[1]);
        if (pts.length === 4) join(pts[2], pts[3]);
      }
    let path = '';
    const walk = (from) => {
      path += `M${from}`;
      for (let here = from; ; ) {
        const to = next.get(here)?.[0];
        if (!to) break;
        next.set(here, next.get(here).filter((p) => p !== to));
        next.set(to, next.get(to).filter((p, k, all) => all.indexOf(here) !== k));
        path += `L${to}`;
        here = to;
      }
    };
    for (const [key, links] of next) if (links.length === 1) walk(key);
    for (const key of next.keys()) while (next.get(key).length) walk(key);
    return path;
  });
}

const grain = (W, H, opacity = 0.16) =>
  `<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 .5 0 0 0 0 .5 0 0 0 0 .5 0 0 0 1.6 -.55"/></filter><rect width="${W}" height="${H}" filter="url(#grain)" opacity="${opacity}"/>`;
const stops = (list) => list.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('');
const down = (id, ...list) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops(list)}</linearGradient>`;
const across = (id, ...list) => `<linearGradient id="${id}">${stops(list)}</linearGradient>`;

function conifers(f, seed, W, count, size, color) {
  const r = random(seed);
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = r() * W, h = size * (0.6 + r() * 0.8), y = f(x) + h * 0.25 + r() * size * 1.4;
    out += `M${n(x)} ${n(y - h)}l${n(h * 0.16)} ${n(h * 0.42)}h${n(-h * 0.07)}l${n(h * 0.13)} ${n(h * 0.52)}h${n(-h * 0.44)}l${n(h * 0.13)} ${n(-h * 0.52)}h${n(-h * 0.07)}Z`;
  }
  return `<path d="${out}" fill="${color}"/>`;
}

/** Ridges one behind another, paler with distance. */
function landscape(W, H, { sky, sun, layers, over = '', trees = [], light = '#fff' }) {
  let out = `<defs>${down('sky', ...sky)}<radialGradient id="glow">${stops([[0, sun[3], 0.95], [0.12, sun[3], 0.6], [1, sun[3], 0]])}</radialGradient>`;
  layers.forEach((l, i) => (out += down(`l${i}`, [0, l.top], [1, l.bottom])));
  out += `</defs><rect width="${W}" height="${H}" fill="url(#sky)"/><circle cx="${sun[0]}" cy="${sun[1]}" r="${sun[2] * 7}" fill="url(#glow)"/><circle cx="${sun[0]}" cy="${sun[1]}" r="${sun[2]}" fill="${light}" opacity=".9"/>`;
  layers.forEach((l, i) => {
    const f = ridge(l.seed, l.y, l.amp, l.wave);
    out += `<path d="${area(f, W, H)}" fill="url(#l${i})"/>`;
    const t = trees.find((t) => t.layer === i);
    if (t) out += conifers(f, l.seed + 5, W, t.count, t.size, t.color);
  });
  return `${out}${over}${grain(W, H)}`;
}

const lines = (paths, color, width, opacity) => `<g fill="none" stroke="${color}" stroke-linejoin="round" opacity="${opacity}">${paths.map((d, i) => `<path d="${d}" stroke-width="${i % 4 === 0 ? width * 2 : width}"/>`).join('')}</g>`;

/** A lit glass bottle on nothing, so the page supplies the colour behind it. Drawn in a 600 × 1400 box. */
export function bottle(id, { label, ink = '#fff', water = '#cfe9ee', shape = 'tall', bubbles = 0, seed = 3 }) {
  const body = {
    tall: 'M262 150V330C262 430 165 470 165 610V1290Q165 1340 215 1340H385Q435 1340 435 1290V610C435 470 338 430 338 330V150Z',
    slope: 'M262 150V300C262 480 145 560 145 740V1290Q145 1340 195 1340H405Q455 1340 455 1290V740C455 560 338 480 338 300V150Z',
    broad: 'M255 210V400C255 470 125 490 125 610V1285Q125 1340 180 1340H420Q475 1340 475 1285V610C475 490 345 470 345 400V210Z'
  }[shape];
  const top = shape === 'broad' ? 130 : 70;
  const labelTop = shape === 'slope' ? 850 : 760;
  const r = random(seed);
  const gas = Array.from({ length: bubbles }, () => `<circle cx="${n(180 + r() * 240)}" cy="${n(520 + r() * 780)}" r="${n(3 + r() * 6)}" fill="#fff" fill-opacity=".35" stroke="#fff" stroke-opacity=".8" stroke-width="1.5"/>`).join('');
  return `<defs>
    ${across(`${id}g`, [0, '#0f3a40', 0.75], [0.09, water, 0.85], [0.3, '#ffffff', 0.55], [0.62, water, 0.72], [0.9, water, 0.95], [1, '#0f3a40', 0.8])}
    ${across(`${id}s`, [0, '#000', 0.42], [0.2, '#000', 0], [0.34, '#fff', 0.22], [0.5, '#000', 0], [1, '#000', 0.5])}
    ${down(`${id}d`, [0, '#fff', 0.25], [0.5, '#fff', 0], [1, '#0f3a40', 0.35])}
    <radialGradient id="${id}f">${stops([[0, '#071c20', 0.55], [1, '#071c20', 0]])}</radialGradient>
    <clipPath id="${id}c"><path d="${body}"/></clipPath><clipPath id="${id}l"><rect x="100" y="${labelTop}" width="400" height="360"/></clipPath></defs>
    <ellipse cx="300" cy="1338" rx="250" ry="34" fill="url(#${id}f)"/>
    <path d="${body}" fill="#e9f5f5" fill-opacity=".55"/><path d="${body}" fill="url(#${id}g)"/><path d="${body}" fill="url(#${id}d)"/>
    <g clip-path="url(#${id}c)">${gas}<ellipse cx="300" cy="1330" rx="130" ry="26" fill="#0f3a40" opacity=".35"/>
      <rect x="100" y="${labelTop}" width="400" height="360" fill="${label}"/>
      <g clip-path="url(#${id}l)"><g transform="translate(100 ${labelTop})">${lines(contours(seed, 400, 360, { step: 8, levels: 11, scale: 210 }), ink, 1.6, 0.55)}</g>
      <circle cx="300" cy="${labelTop + 180}" r="74" fill="${label}"/><circle cx="300" cy="${labelTop + 180}" r="74" fill="none" stroke="${ink}" stroke-width="4"/>
      <path d="M300 ${labelTop + 128}c30 40 42 58 42 78a42 42 0 0 1-84 0c0-20 12-38 42-78Z" fill="${ink}"/></g>
      <rect x="100" y="${labelTop}" width="400" height="360" fill="url(#${id}s)"/></g>
    <path d="M${shape === 'tall' ? 188 : shape === 'slope' ? 172 : 150} ${labelTop - 25}V${shape === 'broad' ? 640 : 690}C${shape === 'tall' ? '188 560 268 480 274 380' : shape === 'slope' ? '172 600 268 500 274 380' : '150 540 262 500 268 440'}" fill="none" stroke="#fff" stroke-width="13" stroke-linecap="round" opacity=".7"/>
    <rect x="248" y="${top}" width="104" height="104" rx="10" fill="${label}"/><rect x="248" y="${top}" width="104" height="104" rx="10" fill="url(#${id}s)"/>
    <path d="${Array.from({ length: 9 }, (_, i) => `M${258 + i * 10.5} ${top + 12}v76`).join('')}" stroke="#000" stroke-opacity=".22" stroke-width="3"/>`;
}

const dawn = { sky: [[0, '#0d3a4a'], [0.34, '#2f7482'], [0.58, '#e2a77c'], [0.72, '#f8dcae']], light: '#fff3d6' };

/** The six waters: label colour, water colour and bottle shape. */
export const waters = {
  'first-snow': { label: '#3f6fa8', water: '#dcecf5', shape: 'tall', seed: 21 },
  'valley-still': { label: '#0c6675', water: '#c6e6ea', shape: 'tall', seed: 8 },
  'hill-sparkling': { label: '#2d7048', water: '#cfeadb', shape: 'slope', bubbles: 46, seed: 15 },
  'ridge-sparkling': { label: '#5b6410', water: '#e0e8bd', shape: 'slope', bubbles: 90, seed: 33 },
  'old-seam': { label: '#7c3a5c', water: '#ecd9e2', shape: 'broad', seed: 27 },
  'deep-source': { label: '#963f14', water: '#f0dcc4', shape: 'broad', seed: 11 }
};

/** @type {Record<string, { size: [number, number], draw: () => string }>} */
const scenes = {
  valley: {
    size: [2400, 1500],
    draw: () => {
      const river = `<defs>${down('riv', [0, '#ffe9c4'], [0.5, '#7fc0c6'], [1, '#2a7480'])}</defs><path d="M1560 1085C1640 1110 1400 1135 1400 1185C1400 1240 1830 1250 1760 1370C1720 1440 1420 1450 1300 1500L2050 1500C2130 1390 1990 1290 1800 1230C1660 1185 1560 1170 1590 1130C1605 1110 1590 1095 1560 1085Z" fill="url(#riv)"/><path d="M1540 1228l150 14M1790 1310l130 8M1690 1420l220-8M1480 1476l280 6" stroke="#fff" stroke-width="4" opacity=".4" stroke-linecap="round"/>`;
      return landscape(2400, 1500, {
        ...dawn, sun: [1650, 800, 46, '#ffd99a'],
        layers: [
          { seed: 3, y: 930, amp: 150, wave: 520, top: '#8fa9a6', bottom: '#f0d3ac' },
          { seed: 17, y: 960, amp: 150, wave: 400, top: '#55848a', bottom: '#cfc3a4' },
          { seed: 29, y: 1040, amp: 120, wave: 330, top: '#2c646b', bottom: '#8db0a6' },
          { seed: 41, y: 1160, amp: 90, wave: 300, top: '#1a4d50', bottom: '#2f6f68' },
          { seed: 58, y: 1390, amp: 90, wave: 420, top: '#0f3438', bottom: '#0a2529' }
        ],
        trees: [{ layer: 2, count: 260, size: 26, color: '#21555b' }, { layer: 3, count: 340, size: 48, color: '#113d41' }, { layer: 4, count: 150, size: 150, color: '#0a2a2e' }]
      }).replace(/(<path d="M0 1500[^>]*fill="url\(#l4\)"\/>)/, `${river}$1`);
    }
  },
  'spring-house': {
    size: [1800, 1200],
    draw: () => {
      const stones = (() => {
        const r = random(5);
        let s = '';
        for (let y = 0; y < 9; y++) for (let x = -1; x < 10; x++) s += `<rect x="${n(x * 46 + (y % 2) * 23 + 2)}" y="${y * 24 + 2}" width="${n(38 + r() * 6)}" height="20" rx="5" fill="hsl(${n(28 + r() * 14)} 14% ${n(34 + r() * 16)}%)"/>`;
        return s;
      })();
      const house = `<defs><clipPath id="wall"><path d="M0 0H420V216H0Z"/></clipPath><radialGradient id="lamp">${stops([[0, '#ffcf7d', 0.8], [1, '#ffcf7d', 0]])}</radialGradient></defs>
        <g transform="translate(690 690)"><rect width="420" height="216" fill="#3b352f"/><g clip-path="url(#wall)">${stones}</g><path d="M-34 6 60-118H360L454 6Z" fill="#23363a"/><path d="M-34 6 60-118H360L454 6Z" fill="none" stroke="#6b8a8a" stroke-width="5"/><path d="M20-20H400M42-52H378M64-84H356" stroke="#3e5a5e" stroke-width="4"/>
        <path d="M170 216V92a40 40 0 0 1 80 0V216Z" fill="#ffd48a"/><path d="M210 52V216" stroke="#7a4a1f" stroke-width="6"/><rect x="52" y="78" width="64" height="58" fill="#ffcf7d"/><rect x="304" y="78" width="64" height="58" fill="#ffcf7d"/><path d="M84 78v58M52 107h64M336 78v58M304 107h64" stroke="#3b352f" stroke-width="6"/></g>
        <circle cx="900" cy="830" r="330" fill="url(#lamp)" opacity=".7"/>
        <path d="M860 906h80c10 110 130 160 260 294H640c120-120 210-180 220-294Z" fill="#c9a978" opacity=".55"/>`;
      return landscape(1800, 1200, {
        sky: [[0, '#1a2747'], [0.45, '#5a5a86'], [0.75, '#e09a86']], sun: [420, 640, 20, '#ffc9a0'], light: '#fff0dc',
        layers: [
          { seed: 71, y: 700, amp: 130, wave: 380, top: '#4d5078', bottom: '#c08a8c' },
          { seed: 83, y: 800, amp: 110, wave: 300, top: '#2d3a5b', bottom: '#5b5d78' },
          { seed: 97, y: 945, amp: 26, wave: 420, top: '#1b3a3c', bottom: '#0d2427' }
        ],
        trees: [{ layer: 1, count: 260, size: 90, color: '#1d2f45' }], over: house
      });
    }
  },
  rain: {
    size: [1800, 1200],
    draw: () => {
      const r = random(12);
      const rain = Array.from({ length: 520 }, () => { const x = r() * 1900, y = r() * 1200, l = 30 + r() * 70; return `M${n(x)} ${n(y)}l${n(-l * 0.22)} ${n(l)}`; }).join('');
      const cloud = (x, y, s, o) => `<g transform="translate(${x} ${y}) scale(${s})" fill="#22373f" opacity="${o}" filter="url(#soft)"><ellipse rx="330" ry="80"/><ellipse cx="-150" cy="-40" rx="170" ry="90"/><ellipse cx="110" cy="-60" rx="210" ry="110"/></g>`;
      return landscape(1800, 1200, {
        sky: [[0, '#2a434c'], [0.6, '#8fa5a4'], [1, '#c8d2c8']], sun: [1300, 420, 1, '#dfe6da'],
        layers: [
          { seed: 101, y: 640, amp: 200, wave: 460, top: '#6d8587', bottom: '#a9b9b4' },
          { seed: 113, y: 820, amp: 170, wave: 360, top: '#3f5c60', bottom: '#7e9692' },
          { seed: 127, y: 1040, amp: 120, wave: 400, top: '#1c3d42', bottom: '#12292e' }
        ],
        trees: [{ layer: 2, count: 170, size: 80, color: '#132f34' }],
        over: `<filter id="soft"><feGaussianBlur stdDeviation="28"/></filter>${cloud(420, 170, 1.7, 0.85)}${cloud(1250, 120, 1.9, 0.8)}${cloud(1700, 260, 1.2, 0.6)}<path d="${rain}" stroke="#e5efec" stroke-width="2" opacity=".42" stroke-linecap="round"/>`
      });
    }
  },
  rock: {
    size: [1800, 1200],
    draw: () => {
      const bands = [['#3c6b4c', 90], ['#8c7142', 150], ['#c19a5e', 290], ['#a4774a', 430], ['#8a9088', 580], ['#646e6c', 760], ['#414e50', 930], ['#1d3439', 1060]];
      const r = random(40);
      let out = `<defs>${down('air', [0, '#cfe2e0'], [1, '#eef3ea'])}</defs><rect width="1800" height="1200" fill="url(#air)"/>`;
      bands.forEach(([color, y], i) => {
        const f = ridge(200 + i, y, 30 + i * 2, 700);
        out += `<path d="${area(f, 1800, 1200)}" fill="${color}"/>`;
        if (i === 0) return;
        let marks = '';
        for (let k = 0; k < 170; k++) { const x = r() * 1800, yy = f(x) + 14 + r() * 125; marks += i % 3 === 1 ? `M${n(x)} ${n(yy)}h1` : i % 3 === 2 ? `M${n(x)} ${n(yy)}h${n(20 + r() * 60)}` : `M${n(x)} ${n(yy)}l${n(14 + r() * 20)} ${n(-10 + r() * 20)}`; }
        out += `<path d="${marks}" stroke="${i < 4 ? '#5d4426' : '#0f2226'}" stroke-width="${i % 3 === 1 ? 7 : 3}" stroke-linecap="round" opacity=".3" fill="none"/>`;
      });
      const thread = (x, s, w) => { const q = random(s); let d = `M${x} 100`; let px = x; for (let y = 150; y <= 1080; y += 62) { px += (q() - 0.5) * 100; d += `S${n(px + 26)} ${y - 26} ${n(px)} ${y}`; } return `<path d="${d}" fill="none" stroke="#8fe0ea" stroke-width="${w}" stroke-linecap="round" opacity=".85"/>`; };
      return `${out}${thread(380, 1, 7)}${thread(760, 2, 11)}${thread(1120, 3, 8)}${thread(1480, 4, 6)}<path d="M180 1110q220-70 520-30t560-16 380 40q-160 60-540 56t-920-50Z" fill="#53bccb"/><path d="M420 1090q260-28 480 0M980 1086q200-20 400 6" stroke="#d8f6f8" stroke-width="5" fill="none" opacity=".7" stroke-linecap="round"/>${grain(1800, 1200, 0.3)}`;
    }
  },
  saplings: {
    size: [1800, 1200],
    draw: () => {
      let rows = '';
      const r = random(77);
      for (let j = 0; j < 9; j++) {
        const s = 0.45 + j * 0.16;
        const y0 = 610 + j * j * 7.4;
        for (let i = -1; i < 26 - j * 1.6; i++) {
          const x = i * 78 * s * 1.25 + (j % 2) * 40 * s, y = y0 + Math.sin(x / 300 + j * 0.5) * 34;
          rows += `<g transform="translate(${n(x + r() * 12)} ${n(y)}) scale(${n(s)})"><ellipse cx="6" cy="2" rx="26" ry="6" fill="#2b3d17" opacity=".45"/><path d="M0 0V-46" stroke="#5a3d22" stroke-width="4"/><path d="M0-96c22 26 26 44 0 64-26-20-22-38 0-64Z" fill="${j % 3 ? '#cfe08a' : '#a9cc6b'}"/><path d="M0-96c22 26 26 44 0 64Z" fill="#6f9a3f"/><path d="M12 0V-58" stroke="#e8dcc0" stroke-width="3"/></g>`;
        }
      }
      return landscape(1800, 1200, {
        sky: [[0, '#6fb0c4'], [0.6, '#d8ebe2']], sun: [1420, 220, 54, '#fffbe6'],
        layers: [
          { seed: 131, y: 470, amp: 150, wave: 420, top: '#7fa9a4', bottom: '#c5dac6' },
          { seed: 149, y: 540, amp: 90, wave: 360, top: '#527f62', bottom: '#8bae72' },
          { seed: 151, y: 600, amp: 22, wave: 620, top: '#7f9a4a', bottom: '#46632b' }
        ],
        trees: [{ layer: 1, count: 240, size: 34, color: '#3c6a50' }], over: rows
      });
    }
  },
  laboratory: {
    size: [1800, 1200],
    draw: () => {
      const tints = Object.values(waters).map((w) => w.label);
      const flask = (x, s, c, i) => `<g transform="translate(${x} ${970 - 620 * s}) scale(${s})"><ellipse cx="150" cy="622" rx="190" ry="20" fill="#03181c" opacity=".55"/><path d="M112 0h76v210l112 330q22 80-60 80H60q-82 0-60-80l112-330Z" fill="#dff3f3" fill-opacity=".16"/><path d="M${72 - i * 3} ${330 - i * 8}h${156 + i * 6}l${72 - i * 3} ${210 + i * 8}q20 74-60 74H60q-80 0-60-74Z" fill="${c}" fill-opacity=".72"/><ellipse cx="150" cy="${330 - i * 8}" rx="${78 + i * 3}" ry="12" fill="#fff" fill-opacity=".5"/><path d="M112 0h76v210l112 330q22 80-60 80H60q-82 0-60-80l112-330Z" fill="none" stroke="#e9fbfb" stroke-width="5" stroke-opacity=".75"/><path d="M96 0h108" stroke="#fff" stroke-width="12" stroke-linecap="round"/><path d="M130 30V214L46 470" stroke="#fff" stroke-width="10" stroke-opacity=".5" fill="none" stroke-linecap="round"/><path d="M212 420h34M222 460h38M232 500h42" stroke="#fff" stroke-width="4" stroke-opacity=".7"/></g>`;
      return `<defs>${down('wall', [0, '#0a3038'], [0.7, '#1f6470'], [0.8, '#2b7986'])}${down('desk', [0, '#0d3a43'], [1, '#04191d'])}<radialGradient id="lit">${stops([[0, '#bff3f0', 0.75], [1, '#bff3f0', 0]])}</radialGradient></defs><rect width="1800" height="1200" fill="url(#wall)"/><ellipse cx="900" cy="620" rx="980" ry="520" fill="url(#lit)" opacity=".7"/><rect y="930" width="1800" height="270" fill="url(#desk)"/><path d="M0 930H1800" stroke="#8fd6d8" stroke-width="3" opacity=".5"/>${tints.map((c, i) => flask(120 + i * 262, 0.78 + (i % 3) * 0.1, c, i)).join('')}${grain(1800, 1200)}`;
    }
  },
  glasses: {
    size: [1800, 1200],
    draw: () => {
      const r = random(9);
      const glass = (x, c, gas) => `<g transform="translate(${x} 390)"><path d="M190 545 720 690" stroke="#fff" stroke-width="120" opacity=".1" stroke-linecap="round"/><ellipse cx="205" cy="560" rx="190" ry="30" fill="#4a2f16" opacity=".4"/><path d="M0 0H380L340 520Q336 556 300 556H80Q44 556 40 520Z" fill="#fff" fill-opacity=".28"/><path d="M12 150H368L340 512Q336 544 300 544H80Q44 544 40 512Z" fill="${c}" fill-opacity=".62"/><ellipse cx="190" cy="150" rx="178" ry="26" fill="#fff" fill-opacity=".55"/>${Array.from({ length: gas }, () => { const y = 180 + r() * 340; return `<circle cx="${n(70 + r() * 240)}" cy="${n(y)}" r="${n(3 + r() * 6)}" fill="#fff" fill-opacity=".75"/>`; }).join('')}<ellipse cx="190" cy="0" rx="190" ry="28" fill="none" stroke="#fff" stroke-width="7" stroke-opacity=".9"/><path d="M0 0 40 520Q44 556 80 556H300Q336 556 340 520L380 0" fill="none" stroke="#fff" stroke-width="6" stroke-opacity=".75"/><path d="M50 60 78 470" stroke="#fff" stroke-width="20" stroke-opacity=".7" stroke-linecap="round"/><path d="M330 90 306 420" stroke="#fff" stroke-width="7" stroke-opacity=".6" stroke-linecap="round"/></g>`;
      return `<defs>${across('w', [0, '#f3c27c'], [0.55, '#e2965a'], [1, '#a8542f'])}${down('t', [0, '#a8683a'], [1, '#5b3218'])}</defs><rect width="1800" height="1200" fill="url(#w)"/><path d="M-100 0H420L1100 800H380Z" fill="#ffeab8" opacity=".42"/><path d="M560 0H820L1500 800H1240Z" fill="#ffeab8" opacity=".3"/><rect y="800" width="1800" height="400" fill="url(#t)"/><path d="M0 872q500-18 900 6t900-10M0 990q460 26 960-4t840 14M0 1120q520-20 900 4t900-14" stroke="#472410" stroke-width="4" fill="none" opacity=".45"/>${glass(150, '#d5eef2', 0)}${glass(710, '#bfe6d2', 90)}${glass(1270, '#f6e3c2', 0)}${grain(1800, 1200)}`;
    }
  },
  tasting: {
    size: [1800, 1200],
    draw: () => {
      const glass = (x, c) => `<g transform="translate(${x} 560)"><path d="M70 262 330 350" stroke="#1c4a5c" stroke-width="66" opacity=".16" stroke-linecap="round"/><ellipse cx="85" cy="268" rx="86" ry="14" fill="#1c4a5c" opacity=".3"/><path d="M0 0H170L152 240Q150 262 130 262H40Q20 262 18 240Z" fill="#fff" fill-opacity=".45"/><path d="M8 110H162L152 236Q150 256 130 256H40Q20 256 18 236Z" fill="${c}" fill-opacity=".85"/><ellipse cx="85" cy="110" rx="77" ry="11" fill="#fff" fill-opacity=".7"/><path d="M0 0 18 240Q20 262 40 262H130Q150 262 152 240L170 0" fill="none" stroke="#fff" stroke-width="5"/><ellipse cx="85" cy="0" rx="85" ry="13" fill="none" stroke="#fff" stroke-width="5"/><path d="M24 34 38 220" stroke="#fff" stroke-width="10" opacity=".8" stroke-linecap="round"/></g>`;
      return `<defs>${down('m', [0, '#5e8ea6'], [1, '#c3dbdf'])}${down('u', [0, '#e9efe9'], [1, '#b8ccc9'])}</defs><rect width="1800" height="1200" fill="url(#m)"/><g opacity=".9"><rect x="1080" y="90" width="430" height="470" fill="#f6eccb"/><path d="M1295 90V560M1080 320H1510" stroke="#5e8ea6" stroke-width="16"/></g><path d="M0 700H1800V1200H0Z" fill="url(#u)"/><path d="M700 1200 1080 700H1510L1420 1200Z" fill="#fff" opacity=".4"/>${Object.values(waters).map((w, i) => glass(150 + i * 262, w.water)).join('')}${grain(1800, 1200)}`;
    }
  },
  bottles: {
    size: [1800, 1200],
    draw: () => {
      const row = Object.entries(waters).map(([, w], i) => `<g transform="translate(${40 + i * 266} 128) scale(.69)">${bottle(`b${i}`, w)}</g>`).join('');
      return `<defs>${down('bg', [0, '#e8f1ee'], [0.74, '#b9d2ce'])}${down('fl', [0, '#8fb3b0'], [1, '#5d8785'])}</defs><rect width="1800" height="1200" fill="url(#bg)"/><g opacity=".5">${lines(contours(64, 1800, 860, { step: 20, levels: 12, scale: 560 }), '#7fa7a4', 2, 0.7)}</g><rect y="860" width="1800" height="340" fill="url(#fl)"/>${row}${grain(1800, 1200)}`;
    }
  },
  map: {
    size: [1800, 1200],
    draw: () => {
      const paths = contours(90, 1800, 1200, { step: 15, levels: 20, scale: 520 });
      const stop = (x, y) => `<circle cx="${x}" cy="${y}" r="20" fill="#963f14" stroke="#fff" stroke-width="7"/>`;
      return `<rect width="1800" height="1200" fill="#dfeae2"/>${lines(paths, '#4b7d70', 2.2, 0.75)}<path d="M-20 760C260 700 330 900 620 860S900 560 1190 600 1500 420 1820 470" fill="none" stroke="#fff" stroke-width="44" opacity=".7"/><path d="M-20 760C260 700 330 900 620 860S900 560 1190 600 1500 420 1820 470" fill="none" stroke="#3a93a5" stroke-width="22" stroke-linecap="round"/><path d="M300 1010C420 980 470 790 640 740S820 420 1010 400 1290 250 1450 230" fill="none" stroke="#963f14" stroke-width="10" stroke-dasharray="4 24" stroke-linecap="round"/>${stop(300, 1010)}${stop(640, 740)}${stop(1010, 400)}${stop(1450, 230)}${grain(1800, 1200, 0.12)}`;
    }
  }
};
for (const [slug, look] of Object.entries(waters))
  scenes[slug] = { size: [1200, 1500], draw: () => `<g transform="translate(300 60)">${bottle('b', look)}</g>` };

export const pictureNames = Object.keys(scenes);

/** @param {string} name */
export function draw(name) {
  const { size: [w, h], draw } = scenes[name];
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${draw()}</svg>`), { unlimited: true }).png({ compressionLevel: 6 }).toBuffer();
}
