<script>
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { t } from './i18n.js';

  /** Choose the content language being edited or listed (`?locale=`). */
  /** @type {{ locales: { code: string, label: string, dir: string }[], current: string }} */
  let { locales, current } = $props();
  const pid = $props.id();
  const id = `g-locale-${pid}`;

  /** @param {string} code */
  function change(code) {
    const url = new URL(page.url.href);
    url.searchParams.set('locale', code);
    url.searchParams.delete('page');
    goto(url.pathname + url.search);
  }
</script>

<div class="g-per-page">
  <label class="g-label" for={id}>{t('contentLanguage')}</label>
  <select class="g-select" {id} value={current} onchange={(e) => change(e.currentTarget.value)}>
    {#each locales as l (l.code)}
      <option value={l.code} lang={l.code}>{l.label}</option>
    {/each}
  </select>
</div>
