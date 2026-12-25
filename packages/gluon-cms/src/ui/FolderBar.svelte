<script>
  import { t } from './i18n.js';
  import Icon from './Icon.svelte';

  /**
   * Where the media list is (breadcrumbs), and what can be done to the open folder.
   * @type {{ root: string, path: import('../uploads/folders.js').Folder[], canManage: boolean, hrefTo: (id: string | null) => string, onaction: (mode: 'create' | 'rename' | 'move' | 'delete') => void }}
   */
  let { root, path, canManage, hrefTo, onaction } = $props();
</script>

<div class="g-folder-bar">
  {#if path.length}
    <nav class="g-crumbs" aria-label={t('breadcrumb')}>
      <ol>
        <li><a href={hrefTo(null)}>{root}</a></li>
        {#each path as folder, i (folder.id)}
          <li>
            {#if i === path.length - 1}<bdi aria-current="page">{folder.name}</bdi>{:else}<a href={hrefTo(folder.id)}><bdi>{folder.name}</bdi></a>{/if}
          </li>
        {/each}
      </ol>
    </nav>
  {/if}
  {#if canManage}
    <div class="g-actions">
      <button type="button" class="g-btn g-btn--small" onclick={() => onaction('create')}><Icon name="plus" />{t('newFolder')}</button>
      {#if path.length}
        <button type="button" class="g-btn g-btn--small" onclick={() => onaction('rename')}>{t('rename')}</button>
        <button type="button" class="g-btn g-btn--small" onclick={() => onaction('move')}>{t('move')}</button>
        <button type="button" class="g-btn g-btn--small g-btn--danger" onclick={() => onaction('delete')}>{t('deleteFolder')}</button>
      {/if}
    </div>
  {/if}
</div>
