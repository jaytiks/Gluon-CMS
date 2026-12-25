<script>
  import { isSafeHref } from '../richtext/schema.js';
  import { nodeDirection } from '../richtext/direction.js';
  import Image from './Image.svelte';

  /**
   * Renders Gluon rich text as HTML elements, without {@html}: text is always text, and only
   * safe link targets are written. Paragraphs and headings set `dir="auto"`, and lists and quotes
   * take the direction of their first letter, so Arabic and English each read the right way.
   *
   *   <RichText value={post.body} internalHref={(ref) => `/${ref.relationTo}/${ref.value.slug}`} />
   *
   * @type {{
   *   value: any,
   *   internalHref?: (ref: { relationTo: string, value: any }) => string | null | undefined,
   *   upload?: import('svelte').Snippet<[{ relationTo: string, value: any }]>,
   *   imageSizes?: string
   * }}
   */
  let { value, internalHref, upload, imageSizes = '(min-width: 48rem) 48rem, 100vw' } = $props();

  /** @param {any} n */
  const level = (n) => ([1, 2, 3, 4, 5, 6].includes(n.attrs?.level) ? n.attrs.level : 2);
  /** @param {any} attrs */
  const hrefOf = (attrs) => {
    const href = internalHref?.(attrs);
    return href && isSafeHref(href) ? href : null;
  };
  /** @param {any} doc */
  const isImage = (doc) => doc && typeof doc === 'object' && typeof doc.mimeType === 'string' && doc.mimeType.startsWith('image/');
</script>

{#snippet marked(/** @type {string} */ text, /** @type {any[]} */ marks, /** @type {number} */ i)}
  {#if i >= marks.length}{text}{:else}
    {@const m = marks[i]}
    {#if m?.type === 'bold'}<strong>{@render marked(text, marks, i + 1)}</strong>
    {:else if m?.type === 'italic'}<em>{@render marked(text, marks, i + 1)}</em>
    {:else if m?.type === 'underline'}<u>{@render marked(text, marks, i + 1)}</u>
    {:else if m?.type === 'strike'}<s>{@render marked(text, marks, i + 1)}</s>
    {:else if m?.type === 'code'}<code>{@render marked(text, marks, i + 1)}</code>
    {:else if m?.type === 'link' && isSafeHref(m.attrs?.href)}
      <a href={m.attrs.href.trim()} target={m.attrs.newTab ? '_blank' : undefined} rel={m.attrs.newTab ? 'noopener noreferrer' : undefined}>{@render marked(text, marks, i + 1)}</a>
    {:else if m?.type === 'internalLink' && hrefOf(m.attrs)}
      <a href={hrefOf(m.attrs)} target={m.attrs.newTab ? '_blank' : undefined} rel={m.attrs.newTab ? 'noopener noreferrer' : undefined}>{@render marked(text, marks, i + 1)}</a>
    {:else}{@render marked(text, marks, i + 1)}{/if}
  {/if}
{/snippet}

{#snippet inline(/** @type {any[]} */ nodes)}
  {#each nodes ?? [] as n, i (i)}
    {#if n?.type === 'hardBreak'}<br />{:else if n?.type === 'text' && typeof n.text === 'string'}{@render marked(n.text, n.marks ?? [], 0)}{/if}
  {/each}
{/snippet}

{#snippet blocks(/** @type {any[]} */ nodes)}
  {#each nodes ?? [] as n, i (i)}
    {#if n?.type === 'paragraph'}
      <p dir="auto">{@render inline(n.content)}</p>
    {:else if n?.type === 'heading'}
      <svelte:element this={`h${level(n)}`} dir="auto">{@render inline(n.content)}</svelte:element>
    {:else if n?.type === 'bulletList'}
      <ul dir={nodeDirection(n)}>{#each n.content ?? [] as item, j (j)}<li dir={nodeDirection(item)}>{@render blocks(item.content)}</li>{/each}</ul>
    {:else if n?.type === 'orderedList'}
      <ol start={Number.isInteger(n.attrs?.start) && n.attrs.start !== 1 ? n.attrs.start : undefined} dir={nodeDirection(n)}>
        {#each n.content ?? [] as item, j (j)}<li dir={nodeDirection(item)}>{@render blocks(item.content)}</li>{/each}
      </ol>
    {:else if n?.type === 'blockquote'}
      <blockquote dir={nodeDirection(n)}>{@render blocks(n.content)}</blockquote>
    {:else if n?.type === 'horizontalRule'}
      <hr />
    {:else if n?.type === 'upload'}
      {#if upload}
        {@render upload(n.attrs)}
      {:else if isImage(n.attrs?.value)}
        <figure><Image media={n.attrs.value} sizes={imageSizes} /></figure>
      {:else if n.attrs?.value?.url}
        <p><a href={n.attrs.value.url}>{n.attrs.value.filename ?? n.attrs.value.url}</a></p>
      {/if}
    {/if}
  {/each}
{/snippet}

{@render blocks(value?.content)}
