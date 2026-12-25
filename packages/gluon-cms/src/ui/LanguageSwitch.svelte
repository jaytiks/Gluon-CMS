<script>
  import { page } from '$app/state';
  import { ADMIN_LANGUAGES, adminLang, t } from './i18n.js';

  /**
   * Switch the admin interface between English and Arabic. A plain form post (works without
   * JavaScript): the server stores the choice in a cookie and reloads the same page.
   */
  const other = ADMIN_LANGUAGES.find((l) => l.code !== adminLang) ?? ADMIN_LANGUAGES[0];
</script>

<form method="POST" action="?/language" class="g-lang-switch">
  <input type="hidden" name="lang" value={other.code} />
  <input type="hidden" name="redirect" value={page.url.pathname + page.url.search} />
  <button type="submit" class="g-btn g-btn--ghost">
    <span class="g-visually-hidden">{t('adminLanguage')}: </span><span lang={other.code}>{other.label}</span>
  </button>
</form>
