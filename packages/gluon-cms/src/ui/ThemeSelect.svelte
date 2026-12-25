<script>
  import { getAdmin } from './context.js';
  import { t } from './i18n.js';

  const admin = getAdmin();
</script>

{#if admin.theme}
  <label>
    <span class="g-visually-hidden">{t('appearance')}</span>
    <select class="g-select g-select--theme" bind:value={() => admin.theme, admin.setTheme}>
      <option value="system">{t('systemTheme')}</option>
      <option value="light">{t('lightTheme')}</option>
      <option value="dark">{t('darkTheme')}</option>
    </select>
  </label>
{/if}
