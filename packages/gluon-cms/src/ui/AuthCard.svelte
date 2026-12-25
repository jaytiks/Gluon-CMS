<script>
  import { t } from './i18n.js';
  import LanguageSwitch from './LanguageSwitch.svelte';
  import Logo from './Logo.svelte';
  import ThemeSelect from './ThemeSelect.svelte';
  /** @type {{ title: string, wide?: boolean, children: import('svelte').Snippet }} */
  let { title, wide = false, children } = $props();
</script>

<svelte:head><title>{title} · {t('appName')}</title></svelte:head>

<main class="g-auth" id="gluon-main" tabindex="-1">
  <div class="g-auth-card g-card" class:g-auth-card--wide={wide}>
    <div class="g-auth-top">
      <p class="g-brand"><Logo /></p>
      <ThemeSelect />
      <LanguageSwitch />
    </div>
    <h1>{title}</h1>
    {@render children()}
  </div>
</main>
