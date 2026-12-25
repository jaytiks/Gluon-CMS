<script>
  import Seo from '#lib/Seo.svelte';
  import { texts } from '#lib/site.js';

  let { data } = $props();
  const t = $derived(texts[data.locale]);
  let email = $state('');
  let sent = $state(false);
  let busy = $state(false);
  // Built pages show before their script runs: until then the form must not be sent, or a
  // browser would put what was typed in the address.
  let ready = $state(false);
  $effect(() => {
    ready = true;
  });
  let error = $state('');

  async function submit(/** @type {SubmitEvent} */ event) {
    event.preventDefault();
    busy = true;
    error = '';
    try {
      const response = await fetch(`/api/customers/forgot-password?locale=${data.locale}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email })
      });
      if (response.ok) sent = true;
      else error = response.status === 429 ? t.tooMany : t.linkError;
    } catch {
      error = t.linkError;
    } finally {
      busy = false;
    }
  }
</script>

<Seo title={t.forgotPassword} />

<div class="wrap section">
  <h1>{t.forgotPassword}</h1>
  {#if sent}
    <p class="lead" role="status">{t.linkSent}</p>
  {:else}
    <p class="lead">{t.forgotIntro}</p>
    <form method="post" onsubmit={submit}>
      <label>
        <span>{t.email}</span>
        <input type="email" name="email" autocomplete="email" required bind:value={email} />
      </label>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <button class="button" disabled={busy || !ready}>{t.sendLink}</button>
    </form>
  {/if}
</div>

<style>
  form {
    display: grid;
    gap: 1.25rem;
    max-inline-size: 28rem;
  }
  label {
    display: grid;
    gap: 0.35rem;
  }
  input {
    min-block-size: 3rem;
    padding-inline: 0.75rem;
    font: inherit;
    color: var(--ink);
    background: #fff;
    border: 1px solid var(--control);
    border-radius: var(--radius);
  }
  .error {
    margin: 0;
    color: #9f2d20;
  }
</style>
