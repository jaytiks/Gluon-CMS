<script>
  import Cta from './Cta.svelte';
  import Features from './Features.svelte';
  import Hero from './Hero.svelte';
  import ImageText from './ImageText.svelte';
  import Text from './Text.svelte';

  /** One component for each block in cms.config.js, by its slug. @type {Record<string, import('svelte').Component<any>>} */
  const components = { hero: Hero, text: Text, features: Features, imageText: ImageText, cta: Cta };

  /** @type {{ blocks: any[] | null | undefined, title: string, locale: string }} */
  let { blocks, title, locale } = $props();
  const sections = $derived((blocks ?? []).map((block) => ({ block, Block: components[block.blockType] })).filter((s) => s.Block));
</script>

<!-- Every page has exactly one h1: the heading of a hero that opens the page, or the page's title. -->
{#if sections[0]?.block.blockType !== 'hero'}<div class="wrap title"><h1>{title}</h1></div>{/if}
{#each sections as { block, Block }, i (block.id)}<Block {block} {locale} first={i === 0} />{/each}

<style>
  .title {
    padding-block-start: clamp(2.5rem, 7vw, 5rem);
  }
</style>
