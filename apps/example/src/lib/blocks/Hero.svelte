<script>
  import { Image } from 'gluon-cms/components';
  import ButtonLink from './ButtonLink.svelte';

  /** @type {{ block: import('../cms-types').HeroBlock, locale: 'en' | 'ar', first?: boolean }} */
  let { block, locale, first = false } = $props();
</script>

<section class="hero contours" class:tall={block.size === 'tall'}>
  {#if block.image}
    <Image media={block.image} class="hero-image" loading={first ? 'eager' : 'lazy'} fetchpriority={first ? 'high' : 'auto'} sizes="100vw" />
  {/if}
  <div class="wrap copy">
    <svelte:element this={first ? 'h1' : 'h2'} class="heading">{block.heading}</svelte:element>
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    <ButtonLink label={block.linkLabel} href={block.linkHref} {locale} />
  </div>
</section>

<style>
  .hero {
    display: grid;
    min-block-size: clamp(24rem, 62vh, 34rem);
    overflow: hidden;
    color: #fff;
    background: #123c48;
  }
  .tall {
    min-block-size: clamp(32rem, 88vh, 50rem);
  }
  .hero > :global(*) {
    grid-area: 1 / 1;
  }
  .hero :global(.hero-image) {
    position: absolute;
    inline-size: 100%;
    block-size: 100%;
    object-fit: cover;
  }
  /* Keeps white text readable over any picture an editor chooses. */
  .hero::after {
    content: '';
    grid-area: 1 / 1;
    z-index: 1;
    background: linear-gradient(to right, rgb(6 28 34 / 82%), rgb(6 28 34 / 60%) 45%, rgb(6 28 34 / 8%) 85%);
  }
  :global([dir='rtl']) .hero:not(.tall)::after {
    transform: scaleX(-1);
  }
  .tall::after {
    background: linear-gradient(rgb(6 28 34 / 70%), rgb(6 28 34 / 38%) 40%, transparent 62%);
  }
  .copy {
    z-index: 2;
    align-self: end;
    padding-block: 3rem;
  }
  .tall .copy {
    align-self: start;
    padding-block: clamp(2.5rem, 9vh, 6rem);
  }
  .heading {
    max-inline-size: 11em;
    margin: 0 0 1rem;
    font-size: clamp(2.75rem, 7vw, 5rem);
    line-height: 0.95;
    text-wrap: balance;
  }
  .tall .heading {
    font-size: clamp(3.25rem, 10vw, 7.25rem);
    line-height: 0.88;
  }
  :global([lang='ar']) .heading {
    line-height: 1.12;
  }
  .lead {
    margin: 0;
    color: #fff;
  }
  .copy :global(.button) {
    color: var(--ink);
    background: #fff;
  }
  .copy :global(.button:hover) {
    background: #d5edf0;
  }
  .copy :global(.button:focus-visible) {
    outline-color: #fff;
  }
</style>
