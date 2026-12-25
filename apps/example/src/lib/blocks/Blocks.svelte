<script>
  import Comparison from './Comparison.svelte';
  import ContactForm from './ContactForm.svelte';
  import Cta from './Cta.svelte';
  import Faq from './Faq.svelte';
  import FeatureGrid from './FeatureGrid.svelte';
  import Gallery from './Gallery.svelte';
  import Hero from './Hero.svelte';
  import ImageText from './ImageText.svelte';
  import InsightsTeaser from './InsightsTeaser.svelte';
  import ProductShowcase from './ProductShowcase.svelte';
  import Quote from './Quote.svelte';
  import RichTextSection from './RichTextSection.svelte';
  import Statistics from './Statistics.svelte';
  import Timeline from './Timeline.svelte';

  /** One component per block type in cms.config.js. @type {Record<string, import('svelte').Component<any>>} */
  const components = {
    hero: Hero,
    richTextSection: RichTextSection,
    featureGrid: FeatureGrid,
    productShowcase: ProductShowcase,
    insightsTeaser: InsightsTeaser,
    imageText: ImageText,
    timeline: Timeline,
    comparison: Comparison,
    statistics: Statistics,
    quote: Quote,
    gallery: Gallery,
    faq: Faq,
    cta: Cta,
    contactForm: ContactForm
  };

  /** @type {{ blocks: any[], title: string, locale: 'en' | 'ar' }} */
  let { blocks, title, locale } = $props();
  // Every page has exactly one h1: the first hero's heading when the page opens with one,
  // otherwise the page title.
  const startsWithHero = $derived(blocks?.[0]?.blockType === 'hero');
</script>

{#if !startsWithHero}<div class="wrap section title"><h1>{title}</h1></div>{/if}
{#each blocks ?? [] as block, i (block.id)}
  {@const Block = components[block.blockType]}
  {#if Block}<Block {block} {locale} first={i === 0} />{/if}
{/each}

<style>
  .title {
    padding-block-end: 0;
  }
</style>
