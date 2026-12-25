<script>
  import { afterNavigate } from '$app/navigation';
  import Seo from '#lib/Seo.svelte';
  import { localePath, texts } from '#lib/site.js';

  let { data } = $props();
  const t = $derived(texts[data.locale]);
  /** @type {HTMLInputElement} */
  let input;
  /** @type {HTMLFormElement} */
  let form;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let waiting;

  // Results follow the typing after a short pause.
  function typed() {
    clearTimeout(waiting);
    waiting = setTimeout(() => form.requestSubmit(), 300);
  }
  $effect(() => () => clearTimeout(waiting));
  // Going back or forward shows the search of that address; typing is never overwritten.
  afterNavigate(({ type }) => {
    if (type === 'popstate' || document.activeElement !== input) input.value = data.query;
  });
</script>

{#snippet marked(/** @type {{ text: string, hit: boolean }[]} */ parts)}{#each parts as part, i (i)}{#if part.hit}<mark>{part.text}</mark>{:else}{part.text}{/if}{/each}{/snippet}

<Seo title={t.search} description={t.searchIntro} />
<svelte:head><meta name="robots" content="noindex" /></svelte:head>

<div class="wrap section">
  <h1>{t.search}</h1>
  <form role="search" action={localePath(data.locale, '/search')} bind:this={form} onsubmit={() => clearTimeout(waiting)} data-sveltekit-keepfocus data-sveltekit-noscroll data-sveltekit-replacestate>
    <label for="q">{t.searchLabel}</label>
    <div class="row">
      <!-- This page is only opened to search, so the box is ready for typing. -->
      <!-- svelte-ignore a11y_autofocus -->
      <input id="q" autofocus={!data.query} name="q" type="search" value={data.query} maxlength="100" autocomplete="off" enterkeyhint="search" bind:this={input} oninput={typed} />
      <button class="button">{t.search}</button>
    </div>
  </form>

  <p class="count" role="status">{data.query ? t.results(data.total, data.query) : ''}</p>

  {#if data.results.length}
    <ol>
      {#each data.results as result (result.href)}
        <li class={['card', result.colour && `water tone-${result.colour}`]}>
          <p class="meta">{t.resultTypes[result.type]}</p>
          <div>
            <h2><a href={result.href}>{@render marked(result.titleParts)}</a></h2>
            <p>{@render marked(result.excerpt)}</p>
          </div>
        </li>
      {/each}
    </ol>
  {:else if data.query}
    <p class="lead">{t.searchTips}</p>
    <ul class="ways">
      <li><a href={localePath(data.locale, '/products')}>{t.products}</a></li>
      <li><a href={localePath(data.locale, '/insights')}>{t.allInsights}</a></li>
    </ul>
  {:else}
    <p class="lead">{t.searchIntro}</p>
  {/if}
</div>

<style>
  form {
    max-inline-size: 38rem;
  }
  label {
    display: block;
    margin-block-end: 0.35rem;
    font-weight: 600;
  }
  .row {
    display: flex;
    gap: 0.6rem;
  }
  input {
    flex: 1;
    min-inline-size: 0;
    min-block-size: 3rem;
    padding-inline: 1rem;
    font: inherit;
    font-size: 1.3125rem;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--control);
    border-radius: var(--radius);
  }
  .count {
    min-block-size: 1.5em;
    margin-block: 1.5rem 0.75rem;
    color: var(--muted);
  }
  ol,
  .ways {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .ways a {
    display: inline-flex;
    align-items: center;
    min-block-size: 2.25rem;
    font-size: 1.25rem;
  }
  .card {
    display: grid;
    gap: 0.15rem 2rem;
    padding-block: 1.25rem;
    border-block-start: 1px solid var(--line);
  }
  .meta {
    margin: 0.3rem 0 0;
  }
  h2 {
    margin: 0 0 0.3rem;
    font-size: 1.65rem;
  }
  .water h2 {
    color: var(--tone);
  }
  .card div > p {
    max-inline-size: 38rem;
    margin: 0;
  }
  mark {
    color: inherit;
    background: #c9e5e7;
  }
  @media (min-width: 48rem) {
    .card {
      grid-template-columns: 9rem 1fr;
    }
  }
</style>
