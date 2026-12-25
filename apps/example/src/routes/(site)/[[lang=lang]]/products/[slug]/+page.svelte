<script>
  import { Image, RichText } from 'gluon-cms/components';
  import DownloadLink from '#lib/DownloadLink.svelte';
  import FavoriteButton from '#lib/FavoriteButton.svelte';
  import ProductCard from '#lib/ProductCard.svelte';
  import Seo from '#lib/Seo.svelte';
  import { entryHref, formatDate, formatNumber, minerals, ranges, texts } from '#lib/site.js';

  let { data } = $props();
  const product = $derived(data.product);
  const t = $derived(texts[data.locale]);
  /** @param {number} n */
  const num = (n) => formatNumber(data.locale, n);
  const rows = $derived(Object.entries(minerals).filter(([name]) => typeof product.minerals?.[name] === 'number'));
  const most = $derived(Math.max(...rows.map(([name]) => product.minerals[name]), 1));
</script>

<Seo title={product.title} description={product.summary} image={product.image} />

<div class="tone-{product.colour}">
  <div class="stage contours">
    <div class="wrap opening">
      <div class="copy">
        <p class="range">{ranges[product.range]?.[data.locale] ?? product.range}</p>
        <h1>{product.title}</h1>
        <p class="lead">{product.summary}</p>
        <dl>
          {#if typeof product.sourceDepth === 'number'}<div><dt>{t.depth}</dt><dd>{num(product.sourceDepth)} {t.metres}</dd></div>{/if}
          {#if typeof product.servingTemperature === 'number'}<div><dt>{t.serveAt}</dt><dd><bdi>{num(product.servingTemperature)} °C</bdi></dd></div>{/if}
          {#if typeof product.tds === 'number'}<div><dt>{t.tds}</dt><dd>{num(product.tds)} <small>{t.amount}</small></dd></div>{/if}
        </dl>
      </div>
      <div class="bottle">
        <FavoriteButton slug={product.slug} locale={data.locale} />
        {#if product.image}<Image media={product.image} loading="eager" sizes="(min-width: 48rem) 30rem, 80vw" />{/if}
      </div>
    </div>
  </div>

  <div class="wrap section details">
    <div>
      <div class="prose"><RichText value={product.description} internalHref={entryHref(data.locale)} /></div>
      {#if product.pairsWith}<h2>{t.pairsWith}</h2><p>{product.pairsWith}</p>{/if}
      {#if product.sizes?.length}
        <h2>{t.sizes}</h2>
        <ul>
          {#each product.sizes as size (size.id)}
            <li>{num(size.litres)} {t.litre}{#if size.packOf}{data.locale === 'ar' ? '، ' : ', '}{t.pack(num(size.packOf))}{/if}</li>
          {/each}
        </ul>
      {/if}
    </div>
    <div>
      <table>
        <caption>{t.minerals}</caption>
        <thead><tr><th scope="col">{t.mineral}</th><td></td><th scope="col">{t.amount}</th></tr></thead>
        <tbody>
          {#each rows as [name, label] (name)}
            <tr>
              <th scope="row">{label[data.locale]}</th>
              <td class="bar"><i style:inline-size="{(product.minerals[name] / most) * 100}%"></i></td>
              <td>{num(product.minerals[name])}</td>
            </tr>
          {/each}
        </tbody>
        <tfoot>
          {#if typeof product.tds === 'number'}<tr><th scope="row" colspan="2">{t.tds}</th><td>{num(product.tds)}</td></tr>{/if}
          {#if typeof product.ph === 'number'}<tr><th scope="row" colspan="2">{t.ph}</th><td>{num(product.ph)}</td></tr>{/if}
        </tfoot>
      </table>
      {#if product.sampledOn}<p class="sampled">{t.sampledOn} {formatDate(data.locale, product.sampledOn)}</p>{/if}
      <DownloadLink file={product.labReport} locale={data.locale} />
    </div>
  </div>
</div>

{#if data.others?.length}
  <section class="wrap section">
    <h2>{t.otherWaters}</h2>
    <ul class="cards waters">
      {#each data.others as other (other.id)}<li><ProductCard product={other} locale={data.locale} /></li>{/each}
    </ul>
  </section>
{/if}

<style>
  .stage {
    color: var(--tone);
    background: var(--tone-soft);
  }
  .opening {
    display: grid;
    gap: 1rem 3rem;
    align-items: center;
  }
  .copy {
    padding-block: 2.5rem 0;
    color: var(--ink);
  }
  .range {
    margin: 0 0 0.5rem;
    font-size: 1.25rem;
    font-weight: 600;
    color: var(--tone);
  }
  h1 {
    font-size: clamp(3.25rem, 9vw, 6.5rem);
    line-height: 0.88;
    color: var(--tone);
  }
  :global([lang='ar']) h1 {
    line-height: 1.12;
  }
  .lead {
    color: var(--ink);
  }
  dl {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem 2.25rem;
    margin: 2rem 0 0;
  }
  dt {
    font-size: 1rem;
  }
  dd {
    margin: 0;
    font-size: 2rem;
    font-weight: 600;
    line-height: 1.1;
    color: var(--tone);
    font-variant-numeric: lining-nums;
  }
  small {
    font-size: 1rem;
    font-weight: 500;
  }
  .bottle {
    position: relative;
    justify-self: center;
  }
  .bottle :global(img) {
    display: block;
    inline-size: min(100%, 27rem);
    block-size: auto;
    margin-block-end: -1.5rem;
  }
  .details {
    display: grid;
    gap: 2.5rem 4.5rem;
  }
  .details h2 {
    margin-block: 2rem 0.35rem;
    font-size: 1.65rem;
  }
  .details p {
    margin-block-start: 0;
  }
  ul:not(.cards) {
    margin: 0;
    padding-inline-start: 1.25rem;
  }
  .cards {
    margin-block-start: 1.5rem;
  }
  @media (min-width: 48rem) {
    .opening {
      grid-template-columns: 7fr 5fr;
    }
    .copy {
      padding-block: 3rem;
    }
    .details {
      grid-template-columns: 5fr 7fr;
    }
  }
  /* The analysis panel printed on every mineral water label. */
  table {
    inline-size: 100%;
    border-collapse: collapse;
    font-variant-numeric: lining-nums tabular-nums;
  }
  caption {
    padding-block-end: 0.5rem;
    font-size: 1.9rem;
    font-weight: 600;
    text-align: start;
  }
  th,
  td {
    padding-block: 0.4rem;
    font-size: 1.1875rem;
    font-weight: 400;
    text-align: start;
    border-block-end: 1px solid var(--line);
  }
  td:last-child,
  thead th:last-child {
    font-weight: 600;
    text-align: end;
  }
  thead > tr > * {
    font-size: 1rem;
    color: var(--muted);
    border-block-end: 2px solid var(--ink);
  }
  .bar {
    inline-size: 45%;
    padding-inline: 1rem;
    vertical-align: middle;
  }
  .bar i {
    display: block;
    min-inline-size: 3px;
    block-size: 0.5rem;
    background: var(--tone);
  }
  tfoot tr:first-child > * {
    border-block-start: 2px solid var(--ink);
  }
  .sampled {
    margin: 0.75rem 0 0;
    color: var(--muted);
  }
</style>
