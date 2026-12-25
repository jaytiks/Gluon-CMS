/**
 * A `srcset` for an upload document: its resized versions (and the original), widest last.
 * Browser-safe.
 *
 *   <img src={media.url} srcset={srcset(media)} sizes="(min-width: 60rem) 50vw, 100vw" …>
 *
 * Cropped sizes (with a different aspect ratio than the original) are left out unless named in
 * `only`, because a srcset must offer one picture at different widths.
 *
 * @param {any} media  an upload document (populated)
 * @param {{ only?: string[] }} [options]
 */
export function srcset(media, options = {}) {
  if (!media || typeof media !== 'object' || typeof media.url !== 'string') return '';
  const ratio = media.width && media.height ? media.width / media.height : null;
  /** @type {Array<[string, number]>} */
  const list = [];
  for (const [name, s] of Object.entries(media.sizes ?? {})) {
    if (!s?.url || !s.width) continue;
    if (options.only) {
      if (!options.only.includes(name)) continue;
    } else if (ratio && s.height && Math.abs(s.width / s.height - ratio) > 0.02) {
      continue;
    }
    list.push([s.url, s.width]);
  }
  if (media.width && !options.only) list.push([media.url, media.width]);
  return list
    .sort((a, b) => a[1] - b[1])
    .filter((item, i, all) => i === 0 || item[1] !== all[i - 1][1])
    .map(([url, w]) => `${url.replace(/ /g, '%20').replace(/,/g, '%2C')} ${w}w`)
    .join(', ');
}
