<script>
  import { page } from '$app/state';
  import Seo from '#lib/Seo.svelte';
  import { localePath, texts } from '#lib/site.js';

  let { data } = $props();
  const t = $derived(texts[data.locale]);
  // Only what the server knows counts: the payer can come back here without having paid.
  const view = $derived.by(() => {
    switch (data.payment?.status) {
      case undefined:
        return { title: t.unknownTitle, text: t.unknownText };
      case 'paid':
        return { title: t.paidTitle, text: t.paidText };
      case 'failed':
        return { title: t.failedTitle, text: t.failedText, again: true };
      case 'expired':
        return { title: t.expiredTitle, text: t.expiredText, again: true };
      default:
        return { title: t.openTitle, text: t.openText, open: true };
    }
  });
</script>

<Seo title={view.title} />
<svelte:head><meta name="robots" content="noindex" /></svelte:head>

<div class="wrap narrow section">
  <h1>{view.title}</h1>
  <p class="lead">{view.text}</p>
  {#if data.payment}
    <dl>
      <div><dt>{t.donationAmount}</dt><dd><bdi>{data.payment.amountText}</bdi></dd></div>
      {#if data.payment.status === 'paid'}<div><dt>{t.receiptNumber}</dt><dd><bdi>{data.payment.receiptNumber}</bdi></dd></div>{/if}
    </dl>
  {/if}
  {#if view.open}
    <!-- The address itself, so the server asks the gateway again. -->
    <a class="button" href={page.url.pathname + page.url.search} data-sveltekit-reload>{t.checkAgain}</a>
  {/if}
  {#if view.again}<a class="button" href={localePath(data.locale, '/donate')}>{t.tryAgain}</a>{/if}
</div>

<style>
  dl {
    margin: 0 0 1.75rem;
  }
  dl div {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0 1.5rem;
    padding-block: 0.75rem;
    border-block-end: 1px solid var(--line);
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    font-weight: 600;
  }
</style>
