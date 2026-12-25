<script>
  import { tick } from 'svelte';
  import { t } from './i18n.js';
  import Icon from './Icon.svelte';

  /** @typedef {import('../admin/shared/summary.js').RelatedSummary} Item */

  /**
   * A search box with a list of results (WAI-ARIA combobox with a listbox popup). Type to search;
   * Down and Up move through the results, Enter chooses, Escape closes the list.
   * @type {{
   *   id: string,
   *   labelledby: string,
   *   describedby?: string,
   *   search: (q: string, page: number) => Promise<{ docs: Item[], hasNextPage: boolean }>,
   *   onselect: (item: Item) => void,
   *   exclude?: Set<string>,
   *   thumbnails?: boolean,
   *   placeholder?: string,
   *   disabled?: boolean,
   *   invalid?: boolean
   * }}
   */
  let { id, labelledby, describedby, search, onselect, exclude = new Set(), thumbnails = false, placeholder = t('search'), disabled = false, invalid = false } = $props();

  let q = $state('');
  let open = $state(false);
  let loading = $state(false);
  let failed = $state(false);
  /** @type {Item[]} */
  let items = $state([]);
  let page = $state(1);
  let hasNextPage = $state(false);
  let active = $state(-1);
  let status = $state('');
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let requestId = 0;

  const visible = $derived(items.filter((i) => !exclude.has(`${i.relationTo}:${i.id}`)));
  /** Options are the results plus "Show more" when there are more pages. */
  const optionCount = $derived(visible.length + (hasNextPage ? 1 : 0));

  /** @param {boolean} more */
  async function run(more = false) {
    const mine = ++requestId;
    loading = true;
    failed = false;
    try {
      const nextPage = more ? page + 1 : 1;
      const result = await search(q.trim(), nextPage);
      if (mine !== requestId) return;
      items = more ? [...items, ...result.docs] : result.docs;
      page = nextPage;
      hasNextPage = result.hasNextPage;
      if (!more) active = -1;
      status = visible.length ? t('resultsCount', { n: visible.length }) : q.trim() ? t('noMatches', { q: q.trim() }) : t('nothingYet');
    } catch {
      if (mine !== requestId) return;
      failed = true;
      status = t('searchFailed');
    } finally {
      if (mine === requestId) loading = false;
    }
  }

  function show() {
    if (disabled) return;
    if (!open) {
      open = true;
      run();
    }
  }

  function close() {
    open = false;
    active = -1;
  }

  function oninput() {
    open = true;
    clearTimeout(timer);
    timer = setTimeout(() => run(), 200);
  }

  /** @param {number} i */
  async function choose(i) {
    if (i === visible.length && hasNextPage) {
      await run(true);
      active = Math.min(i, visible.length - 1);
      return;
    }
    const item = visible[i];
    if (!item) return;
    onselect(item);
    q = '';
    close();
  }

  /** @param {KeyboardEvent} e */
  async function onkeydown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) return show();
      active = optionCount ? (active + 1) % optionCount : -1;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      active = optionCount ? (active <= 0 ? optionCount - 1 : active - 1) : -1;
    } else if (e.key === 'Enter') {
      // Never submit the page's form from here.
      e.preventDefault();
      if (open && active >= 0) await choose(active);
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    } else if (e.key === 'Home' || e.key === 'End') {
      // Keep the default (move the caret in the input).
    }
    await tick();
    document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  }
</script>

<div class="g-combobox">
  <div class="g-combobox-input">
    <Icon name="search" />
    <input
      {id}
      type="text"
      role="combobox"
      autocomplete="off"
      aria-autocomplete="list"
      aria-expanded={open}
      aria-controls="{id}-list"
      aria-labelledby={labelledby}
      aria-describedby={describedby}
      aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
      aria-invalid={invalid || undefined}
      {placeholder}
      {disabled}
      bind:value={q}
      {oninput}
      {onkeydown}
      onclick={show}
      onblur={() => setTimeout(close, 150)}
    />
  </div>
  <ul class="g-combobox-list" id="{id}-list" role="listbox" aria-labelledby={labelledby} hidden={!open}>
    <!-- Options are chosen from the keyboard through the search box (aria-activedescendant). -->
    {#each visible as item, i (`${item.relationTo}:${item.id}`)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        id="{id}-opt-{i}"
        role="option"
        aria-selected={i === active}
        class:g-active={i === active}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => choose(i)}
      >
        {#if thumbnails}
          {#if item.thumbnail}<img src={item.thumbnail} alt="" loading="lazy" />{:else}<span class="g-thumb-icon"><Icon name="file" /></span>{/if}
        {/if}
        <span class="g-option-title">{item.title}</span>
        {#if item.filename && item.filename !== item.title}<span class="g-desc" dir="ltr">{item.filename}</span>{/if}
      </li>
    {/each}
    {#if hasNextPage}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li id="{id}-opt-{visible.length}" role="option" aria-selected={active === visible.length} class="g-option-more" class:g-active={active === visible.length} onmousedown={(e) => e.preventDefault()} onclick={() => choose(visible.length)}>
        {loading ? t('loading') : t('loadMore')}
      </li>
    {/if}
  </ul>
  {#if open && (loading || failed || !visible.length)}
    <p class="g-combobox-status" class:g-error={failed}>{loading && !visible.length ? t('loading') : status}</p>
  {/if}
  <div class="g-visually-hidden" role="status" aria-live="polite">{open ? status : ''}</div>
</div>
