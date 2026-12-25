<script>
  import { page } from '$app/state';
  import { texts } from '../site.js';

  /** @type {{ block: import('../cms-types').ContactFormBlock, locale: 'en' | 'ar' }} */
  let { block, locale } = $props();
  const t = $derived(texts[locale]);
  const contactEmail = $derived(page.data.settings?.contactEmail);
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
    const form = /** @type {HTMLFormElement} */ (event.currentTarget);
    busy = true;
    error = '';
    try {
      const response = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form)))
      });
      if (response.status === 429) {
        error = t.tooMany;
        return;
      }
      if (!response.ok) throw new Error();
      sent = true;
    } catch {
      error = t.sendError;
    } finally {
      busy = false;
    }
  }
</script>

<section class="wrap section contact">
  <div class="contact-copy">
    {#if block.heading}<h2>{block.heading}</h2>{/if}
    {#if block.text}<p class="lead">{block.text}</p>{/if}
    {#if contactEmail}<p><a href="mailto:{contactEmail}">{contactEmail}</a></p>{/if}
  </div>

  {#if sent}
    <div class="success" role="status">
      <p>{block.successMessage || t.messageSent}</p>
    </div>
  {:else}
    <form class="contact-form" method="post" onsubmit={submit}>
      <div class="fields">
        <label>
          <span>{t.name}</span>
          <input type="text" name="name" autocomplete="name" required />
        </label>
        <label>
          <span>{t.email}</span>
          <input type="email" name="email" autocomplete="email" required />
        </label>
      </div>
      <label>
        <span>{t.subject}</span>
        <input type="text" name="subject" required />
      </label>
      <label>
        <span>{t.message}</span>
        <textarea name="message" rows="7" required></textarea>
      </label>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <button class="button" type="submit" disabled={busy || !ready}>{block.buttonLabel || t.sendMessage}</button>
    </form>
  {/if}
</section>

<style>
  .contact {
    display: grid;
    gap: 2.5rem;
  }
  .contact-copy {
    align-self: start;
  }
  .contact-copy h2 {
    margin-block-start: 0;
  }
  .contact-form,
  .success {
    display: grid;
    gap: 1.25rem;
  }
  .contact-form {
    padding: clamp(1.25rem, 4vw, 2.25rem);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .fields {
    display: grid;
    gap: 1.25rem;
  }
  label {
    display: grid;
    gap: 0.35rem;
  }
  input,
  textarea {
    min-block-size: 3rem;
    padding: 0.75rem;
    font: inherit;
    color: var(--ink);
    background: #fff;
    border: 1px solid var(--control);
    border-radius: var(--radius);
  }
  textarea {
    resize: vertical;
  }
  .error {
    margin: 0;
    color: #9f2d20;
  }
  .success {
    place-content: center;
    min-block-size: 22rem;
    padding: 2rem;
    background: var(--tint);
  }
  .success p {
    max-inline-size: 22ch;
    margin: 0;
    font-size: 1.5rem;
    font-weight: 650;
  }
  @media (min-width: 52rem) {
    .contact {
      grid-template-columns: 1fr minmax(22rem, 32rem);
      align-items: start;
      gap: 5rem;
    }
    .fields {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
