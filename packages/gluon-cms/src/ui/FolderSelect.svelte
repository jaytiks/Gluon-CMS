<script>
  import { getAdmin } from './context.js';
  import { folderOptions } from '../uploads/folders.js';
  import { t } from './i18n.js';

  /**
   * A menu of an upload collection's folders, each as a path. The value is a folder's id, '' for
   * the top level, or null for all folders (offered when there is an `allLabel`).
   * @type {{ id: string, slug: string, value: string | null, exclude?: Set<string>, allLabel?: string, name?: string, disabled?: boolean, describedBy?: string, invalid?: boolean }}
   */
  let { id, slug, value = $bindable(), exclude, allLabel, name, disabled = false, describedBy, invalid = false } = $props();
  const admin = getAdmin();
  const options = $derived(folderOptions(admin.folders[slug] ?? [], exclude));
  /** Never an id: ids have no spaces. */
  const ALL = ' all';
</script>

<select
  class="g-select"
  {id}
  {name}
  {disabled}
  aria-describedby={describedBy}
  aria-invalid={invalid || undefined}
  bind:value={() => value ?? ALL, (v) => (value = v === ALL ? null : v)}
>
  {#if allLabel}<option value={ALL}>{allLabel}</option>{:else}<option value="">{t('topLevel')}</option>{/if}
  {#each options as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
</select>
