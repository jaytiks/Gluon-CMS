<script>
  import { srcset as buildSrcset } from '../uploads/srcset.js';

  /**
   * A responsive image from an upload document: `srcset` from its resized versions, its width
   * and height (no layout shift), and the focal point as `object-position`, so CSS crops
   * (`object-fit: cover`) keep the important part in view.
   *
   *   <Image media={post.heroImage} sizes="(min-width: 60rem) 50vw, 100vw" />
   *
   * @type {{
   *   media: any,
   *   sizes?: string,
   *   size?: string,
   *   alt?: string,
   *   loading?: 'lazy' | 'eager',
   *   fetchpriority?: 'high' | 'low' | 'auto',
   *   class?: string,
   *   [key: string]: any
   * }}
   */
  let { media, sizes = '100vw', size, alt, loading = 'lazy', class: className, ...rest } = $props();

  /** One named size (e.g. a square thumbnail), or the original with every same-shaped size. */
  const chosen = $derived(size ? media?.sizes?.[size] : null);
  const src = $derived(chosen?.url ?? media?.url);
  const width = $derived(chosen?.width ?? media?.width ?? undefined);
  const height = $derived(chosen?.height ?? media?.height ?? undefined);
  const set = $derived(size ? undefined : buildSrcset(media) || undefined);
  const position = $derived(
    typeof media?.focalX === 'number' && typeof media?.focalY === 'number' ? `${media.focalX}% ${media.focalY}%` : undefined
  );
  const text = $derived(alt ?? (typeof media?.alt === 'string' ? media.alt : ''));
</script>

{#if src}
  <img
    {src}
    srcset={set}
    sizes={set ? sizes : undefined}
    {width}
    {height}
    alt={text}
    {loading}
    decoding="async"
    class={className}
    style:object-position={position}
    {...rest}
  />
{/if}
