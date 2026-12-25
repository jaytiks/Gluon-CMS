<script>
  import Seo from '#lib/Seo.svelte';
  import { texts } from '#lib/site.js';

  let { data, form } = $props();
  const t = $derived(texts[data.locale]);
  // Bound, because Svelte then keeps what the visitor entered before the page's scripts had loaded.
  let choice = $derived(form?.values.choice || '100');
  let other = $derived(form?.values.other ?? '');
  let name = $derived(form?.values.name ?? '');
  let email = $derived(form?.values.email ?? '');
  const problem = $derived(form?.error.field);
</script>

<Seo title={t.donate} description={t.donateIntro} />

{#snippet error()}<p class="error" id="error" role="alert">{form?.error.message}</p>{/snippet}

<div class="wrap layout section">
  <div>
    <h1>{t.donate}</h1>
    <p class="lead">{t.donateIntro}</p>
  </div>

  <!-- An ordinary form, with or without JavaScript: the answer is the gateway's page, or this one again. -->
  <form method="post">
    {#if form && !problem}{@render error()}{/if}
    <fieldset>
      <legend>{t.chooseAmount}</legend>
      <div class="choices">
        {#each data.amounts as { value, label } (value)}
          <label class="choice"><input type="radio" name="choice" {value} bind:group={choice} required /> <span>{label}</span></label>
        {/each}
        <label class="choice"><input type="radio" name="choice" value="other" bind:group={choice} required /> <span>{t.otherAmount}</span></label>
      </div>
      <div class="field other">
        <label for="other">{t.amountInDirhams}</label>
        <!-- After a mistake, the field to correct is ready for typing. -->
        <!-- svelte-ignore a11y_autofocus -->
        <input id="other" name="other" inputmode="decimal" autocomplete="off" maxlength="20" bind:value={other} autofocus={problem === 'amount'} aria-invalid={problem === 'amount' || undefined} aria-describedby={problem === 'amount' ? 'error' : undefined} />
      </div>
      {#if problem === 'amount'}{@render error()}{/if}
    </fieldset>
    <div class="field">
      <label for="name">{t.nameOptional}</label>
      <input id="name" name="name" autocomplete="name" maxlength="200" bind:value={name} />
    </div>
    <div class="field">
      <label for="email">{t.email}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="email" type="email" name="email" autocomplete="email" maxlength="254" required bind:value={email} autofocus={problem === 'email'} aria-invalid={problem === 'email' || undefined} aria-describedby={problem === 'email' ? 'error' : undefined} />
      {#if problem === 'email'}{@render error()}{/if}
    </div>
    <button class="button">{t.donateSubmit}</button>
  </form>
</div>

<style>
  .layout {
    display: grid;
    gap: 2.5rem;
  }
  form {
    display: grid;
    gap: 1.25rem;
    padding: clamp(1.25rem, 4vw, 2.25rem);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  fieldset {
    display: grid;
    gap: 1.25rem;
    min-inline-size: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  legend {
    margin-block-end: 0.35rem;
    padding: 0;
  }
  .choices {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.6rem;
  }
  .choice {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-block-size: 3rem;
    padding: 0.35rem 0.75rem;
    line-height: 1.15;
    border: 1px solid var(--control);
    border-radius: var(--radius);
    cursor: pointer;
  }
  .choice:has(:checked) {
    background: var(--tint);
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .choice:has(:focus-visible) {
    outline: 3px solid var(--accent);
    outline-offset: 3px;
  }
  .choice input {
    flex: none;
    inline-size: 1.1rem;
    block-size: 1.1rem;
    margin: 0;
    accent-color: var(--accent);
    outline: none;
  }
  .field {
    display: grid;
    gap: 0.35rem;
  }
  /* Without a script. A browser that does not know :has() always shows the field. */
  fieldset:not(:has([value='other']:checked)) .other {
    display: none;
  }
  .field input {
    min-block-size: 3rem;
    padding-inline: 0.75rem;
    font: inherit;
    color: var(--ink);
    background: #fff;
    border: 1px solid var(--control);
    border-radius: var(--radius);
  }
  .field input[aria-invalid] {
    border-color: #9f2d20;
  }
  .error {
    margin: 0;
    color: #9f2d20;
  }
  @media (min-width: 52rem) {
    .layout {
      grid-template-columns: 1fr minmax(22rem, 30rem);
      align-items: start;
      gap: 5rem;
    }
  }
</style>
