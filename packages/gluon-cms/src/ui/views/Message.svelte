<script>
  import { t } from '../i18n.js';
  /** @type {{ title: string, text: string }} */
  let { title, text } = $props();
</script>

<svelte:head><title>{title} · {t('appName')}</title></svelte:head>

<div class="g-page-head"><h1>{title}</h1></div>
<p>{text}</p>
