<script>
  import { page } from '$app/state';
  import { linkHref, texts } from './site.js';

  /**
   * The links of the navigation and footer globals. A link whose entry is not published in this
   * language is left out.
   * @type {{ items: any[] | null | undefined, locale: string }}
   */
  let { items, locale } = $props();
  const links = $derived((items ?? []).map((item) => ({ ...item, to: linkHref(locale, item) })).filter((item) => item.to));
</script>

<ul>
  {#each links as { id, to, label, newTab } (id)}
    <li>
      <a
        href={to}
        aria-current={to === page.url.pathname ? 'page' : undefined}
        target={newTab ? '_blank' : undefined}
        rel={newTab ? 'noopener noreferrer' : undefined}
      >{label}{#if newTab}<span class="sr-only"> {texts(locale).newTab}</span>{/if}</a>
    </li>
  {/each}
</ul>
