<script>
  import { page } from '$app/state';
  import { menuHref, texts } from './site.js';

  /**
   * A link from the menu or footer globals. Shows nothing when its target is not on the site in
   * this language. Links that open a new tab say so to screen readers.
   * @type {{ item: any, locale: 'en' | 'ar' }}
   */
  let { item, locale } = $props();
  const href = $derived(menuHref(locale, item));
</script>

{#if href}
  <li>
    <a
      {href}
      aria-current={href === page.url.pathname ? 'page' : undefined}
      target={item.newTab ? '_blank' : undefined}
      rel={item.newTab ? 'noopener noreferrer' : undefined}
    >{item.label}{#if item.newTab}<span class="sr-only"> {texts[locale].newTab}</span>{/if}</a>
  </li>
{/if}
