<script>
  import { goto } from '$app/navigation';
  import Seo from '#lib/Seo.svelte';
  import { refreshSession } from '#lib/session.svelte.js';
  import { localePath, texts } from '#lib/site.js';

  let { data } = $props();
  const t = $derived(texts[data.locale]);
  let password = $state('');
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
      // The token from the email is in the fragment, which is not sent to servers.
      const response = await fetch('/api/customers/reset-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: location.hash.slice(1), password })
      });
      if (!response.ok) {
        error = response.status === 429 ? t.tooMany : t.resetError;
        return;
      }
      await refreshSession(); // a successful reset signs the customer in
      await goto(localePath(data.locale, '/account'), { replace: true });
    } catch {
      error = t.resetError;
    } finally {
      busy = false;
    }
  }
</script>

<Seo title={t.newPassword} />

<div class="wrap section">
  <h1>{t.newPassword}</h1>
  <p class="lead" id="password-hint">{t.passwordHint}</p>
  <form method="post" onsubmit={submit}>
    <label>
      <span>{t.password}</span>
      <input type="password" name="password" autocomplete="new-password" required minlength="12" aria-describedby="password-hint" bind:value={password} />
    </label>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <button class="button" disabled={busy || !ready}>{t.savePassword}</button>
  </form>
  <p><a href={localePath(data.locale, '/forgot-password')}>{t.forgotPassword}</a></p>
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
