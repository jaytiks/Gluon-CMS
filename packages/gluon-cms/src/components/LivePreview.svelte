<script>
  import { onMount } from 'svelte';
  import { invalidateAll } from '$app/navigation';

  /**
   * Put this on pages that can be previewed (e.g. in the root layout). Inside the admin
   * panel's live preview it reloads the page's data whenever the editor's changes are saved,
   * keeping the scroll position. Anywhere else it does nothing. It renders nothing.
   *
   *   <LivePreview />
   *
   * Only messages from a parent window on this same site are accepted.
   */
  onMount(() => {
    if (window.parent === window) return;
    let sameOrigin = false;
    try {
      sameOrigin = window.parent.location.origin === location.origin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) return;
    /** @param {MessageEvent} e */
    const onmessage = (e) => {
      if (e.origin !== location.origin || e.source !== window.parent) return;
      if (e.data?.type === 'gluon:refresh') invalidateAll();
    };
    window.addEventListener('message', onmessage);
    window.parent.postMessage({ type: 'gluon:ready' }, location.origin);
    return () => window.removeEventListener('message', onmessage);
  });
</script>
