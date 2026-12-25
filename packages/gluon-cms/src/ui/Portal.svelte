<script>
  import { getAllContexts, mount, unmount } from 'svelte';
  import PortalContent from './PortalContent.svelte';

  /**
   * Renders its children at the end of the admin root instead of where it is used. Dialogs use
   * it so a form inside one is never nested in the page's form. Nothing renders on the server.
   * @type {{ children: import('svelte').Snippet }}
   */
  let { children } = $props();
  const context = getAllContexts();

  $effect(() => {
    const target = document.querySelector('.g-admin') ?? document.body;
    const instance = mount(PortalContent, { target, props: { children }, context });
    return () => {
      unmount(instance);
    };
  });
</script>
