<script>
  import { goto } from '$app/navigation';
  import { texts, localePath } from '#lib/site.js';
  import Seo from '#lib/Seo.svelte';
  import { refreshSession } from '#lib/session.svelte.js';

  let { data } = $props();
  const t = $derived(texts[data.locale]);
  let mode = $state('login');
  let name = $state('');
  let email = $state('');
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
      if (mode === 'signup') {
        const created = await fetch('/api/customers', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, email, password })
        });
        if (!created.ok) {
          error = created.status === 429 ? t.tooMany : t.signUpError;
          return;
        }
      }
      const response = await fetch('/api/customers/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      if (response.status === 429) {
        error = t.tooMany;
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.mfaRequired) {
        error = t.loginError;
        return;
      }
      await refreshSession();
      await goto(localePath(data.locale, '/account'));
    } catch {
      error = t.loginError;
    } finally {
      busy = false;
    }
  }
</script>

<Seo title={mode === 'signup' ? t.createAccount : t.login} />

<div class="wrap login-layout section">
  <div class="login-copy">
    <h1>{mode === 'signup' ? t.createAccount : t.login}</h1>
    <p class="lead">{t.loginIntro}</p>
  </div>

  <form class="login-form" method="post" onsubmit={submit}>
    {#if mode === 'signup'}
      <label>
        <span>{t.name}</span>
        <input name="name" autocomplete="name" required maxlength="120" bind:value={name} />
      </label>
    {/if}
    <label>
      <span>{t.email}</span>
      <input type="email" name="email" autocomplete="email" required bind:value={email} />
    </label>
    <label>
      <span>{t.password}</span>
      <input type="password" name="password" autocomplete={mode === 'signup' ? 'new-password' : 'current-password'} required minlength={mode === 'signup' ? 12 : undefined} aria-describedby={mode === 'signup' ? 'password-hint' : undefined} bind:value={password} />
    </label>
    {#if mode === 'signup'}<p class="hint" id="password-hint">{t.passwordHint}</p>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <button class="button" disabled={busy || !ready}>{busy ? t.signingIn : mode === 'signup' ? t.createAccount : t.signIn}</button>
    <button type="button" class="switch" onclick={() => { mode = mode === 'signup' ? 'login' : 'signup'; error = ''; }}>
      {mode === 'signup' ? t.haveAccount : t.noAccount}
    </button>
    {#if mode === 'login'}<a class="forgot" href={localePath(data.locale, '/forgot-password')}>{t.forgotPassword}</a>{/if}
  </form>
</div>

<style>
  .login-layout {
    display: grid;
    gap: 2.5rem;
  }
  .login-copy {
    align-self: center;
  }
  .login-form {
    display: grid;
    gap: 1.25rem;
    padding: clamp(1.25rem, 4vw, 2.25rem);
    background: var(--surface);
    border: 1px solid var(--line);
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
  .hint {
    margin: -0.75rem 0 0;
    font-size: 1rem;
    color: var(--muted);
  }
  .forgot {
    justify-self: start;
    font-size: 1rem;
  }
  .switch {
    justify-self: start;
    padding: 0;
    font: inherit;
    font-size: 1rem;
    color: var(--muted);
    text-decoration: underline;
    background: none;
    border: 0;
    cursor: pointer;
  }
  @media (min-width: 52rem) {
    .login-layout {
      grid-template-columns: 1fr minmax(20rem, 28rem);
      align-items: start;
      gap: 5rem;
    }
  }
</style>
