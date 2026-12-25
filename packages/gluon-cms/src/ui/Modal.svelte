<script>
  import { onMount, tick } from 'svelte';
  import { t } from './i18n.js';
  import Icon from './Icon.svelte';

  /**
   * A modal dialog (native <dialog>): focus moves into it and stays there, Escape closes it,
   * and focus returns to what opened it. Render it inside <Portal> while it is open.
   * @type {{ title: string, onclose: () => void, wide?: boolean, describedBy?: string, children: import('svelte').Snippet, footer?: import('svelte').Snippet }}
   */
  let { title, onclose, wide = false, describedBy, children, footer } = $props();
  /** @type {HTMLDialogElement | undefined} */
  let dialog = $state();
  const uid = $props.id();
  /** @type {Element | null} */
  const opener = typeof document === 'undefined' ? null : document.activeElement;

  onMount(() => {
    dialog?.showModal();
    tick().then(() => {
      const first = /** @type {HTMLElement | null} */ (dialog?.querySelector('[autofocus], input:not([type=hidden]), select, textarea, [data-initial-focus]'));
      first?.focus();
    });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  });
</script>

<dialog
  class="g-dialog g-modal"
  class:g-modal--wide={wide}
  bind:this={dialog}
  aria-labelledby="g-modal-{uid}-title"
  aria-describedby={describedBy}
  oncancel={(e) => {
    e.preventDefault();
    onclose();
  }}
>
  <div class="g-modal-head">
    <h2 id="g-modal-{uid}-title">{title}</h2>
    <button type="button" class="g-btn g-btn--ghost g-btn--small g-icon-btn" aria-label={t('close')} title={t('close')} onclick={onclose}>
      <Icon name="close" />
    </button>
  </div>
  <div class="g-modal-body">
    {@render children()}
  </div>
  {#if footer}<div class="g-modal-foot g-actions">{@render footer()}</div>{/if}
</dialog>
