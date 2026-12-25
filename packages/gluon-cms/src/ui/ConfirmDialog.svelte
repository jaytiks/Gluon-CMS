<script>
  import { enhance } from '$app/forms';
  import { t } from './i18n.js';

  /**
   * A confirmation in a native modal <dialog>: focus stays inside, Escape closes it and focus
   * returns to the button that opened it. `fields` are posted to the action as hidden inputs.
   * @type {{ open: boolean, title: string, text: string, confirmLabel: string, action: string, fields?: Record<string, string>, ondone: (result: any) => void | Promise<void> }}
   */
  let { open = $bindable(), title, text, confirmLabel, action, fields = {}, ondone } = $props();
  /** @type {HTMLDialogElement | undefined} */
  let dialog = $state();
  /** @type {Element | null} */
  let opener = null;
  let busy = $state(false);
  const uid = $props.id();

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      opener = document.activeElement;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });
</script>

<dialog
  class="g-dialog"
  bind:this={dialog}
  aria-labelledby="g-dialog-{uid}-title"
  aria-describedby="g-dialog-{uid}-text"
  onclose={() => {
    open = false;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  }}
>
  <form
    method="POST"
    {action}
    use:enhance={() => {
      busy = true;
      return async ({ result }) => {
        busy = false;
        open = false;
        await ondone(result);
      };
    }}
  >
    {#each Object.entries(fields) as [name, value] (name)}
      <input type="hidden" {name} {value} />
    {/each}
    <h2 id="g-dialog-{uid}-title">{title}</h2>
    <p id="g-dialog-{uid}-text">{text}</p>
    <div class="g-actions">
      <button type="submit" class="g-btn g-btn--danger-solid" disabled={busy}>{confirmLabel}</button>
      <button type="button" class="g-btn" onclick={() => (open = false)}>{t('cancel')}</button>
    </div>
  </form>
</dialog>
