<script>
  import { onMount, tick, untrack } from 'svelte';
  import { getForm } from '../form-context.js';
  import { getAdmin, findCollection } from '../context.js';
  import { fieldId } from '../state.svelte.js';
  import { describedBy } from '../form-utils.js';
  import { labelText } from '../../admin/shared/labels.js';
  import { isSafeHref } from '../../richtext/schema.js';
  import { adminLang, t } from '../i18n.js';
  import FieldShell from './FieldShell.svelte';
  import Icon from '../Icon.svelte';
  import Portal from '../Portal.svelte';
  import Modal from '../Modal.svelte';
  import Combobox from '../Combobox.svelte';
  import FolderSelect from '../FolderSelect.svelte';
  import InlineCreate from '../InlineCreate.svelte';

  /**
   * Rich text: a toolbar (one Tab stop; arrow keys move between buttons) and the editor. The
   * editor (Tiptap) loads in the browser when the field is shown. Every paragraph sets its own
   * direction, so Arabic and English lines each read the right way.
   */
  /** @type {{ field: any, value: any, path: string, schemaPath: string, readOnly: boolean, lang?: string, dir?: 'ltr' | 'rtl' }} */
  let { field, value = $bindable(), path, schemaPath, readOnly, lang, dir } = $props();
  const form = getForm();
  const admin = getAdmin();
  const id = $derived(fieldId(path));
  const error = $derived(form.errors[path]);
  const label = $derived(labelText(field.label, adminLang, field.name));
  const features = $derived(field.features);

  /** @type {HTMLElement | undefined} */
  let mountEl = $state();
  /** @type {any} */
  let editor = $state.raw(null);
  let status = $state(/** @type {'loading' | 'ready' | 'failed'} */ ('loading'));
  /** Bumped on every editor transaction, so the toolbar's pressed states update. */
  let version = $state(0);
  let lastEmitted = untrack(() => JSON.stringify(value ?? null));
  let focusIndex = $state(0);

  onMount(() => {
    let destroyed = false;
    import('../richtext/editor.js')
      .then(({ createEditor }) =>
        createEditor({
          element: /** @type {HTMLElement} */ (mountEl),
          value: untrack(() => value),
          features: untrack(() => features),
          editable: untrack(() => !readOnly),
          attributes: untrack(() => ({
            id,
            role: 'textbox',
            'aria-multiline': 'true',
            'aria-labelledby': `${id}-label`,
            ...(describedBy(field, id, error) ? { 'aria-describedby': /** @type {string} */ (describedBy(field, id, error)) } : {}),
            ...(readOnly ? { 'aria-readonly': 'true' } : {}),
            ...(lang ? { lang } : {}),
            ...(dir ? { dir } : {}),
            class: 'g-rt-content'
          })),
          summary: (relationTo, docId) => {
            const s = form.related[`${relationTo}:${docId}`];
            return s?.trashed ? { ...s, title: t('inTrash') } : s;
          },
          embeddedLabel: (title) => t('embeddedFile', { x: title }),
          onchange: (next) => {
            lastEmitted = JSON.stringify(next ?? null);
            value = next;
            form.validate(path, field, next);
          },
          ontransaction: () => (version += 1)
        })
      )
      .then((e) => {
        if (destroyed) return e.destroy();
        editor = e;
        status = 'ready';
      })
      .catch((err) => {
        console.error(err);
        status = 'failed';
      });
    return () => {
      destroyed = true;
      editor?.destroy();
    };
  });

  // A value set from outside (after saving, or a row moved) replaces the editor's content.
  $effect(() => {
    const next = JSON.stringify(value ?? null);
    if (!editor || next === lastEmitted) return;
    lastEmitted = next;
    untrack(async () => {
      const { toEditor } = await import('../richtext/editor.js');
      editor.commands.setContent(toEditor(value), { emitUpdate: false });
    });
  });

  // Keep the editor's description in step with the error message.
  $effect(() => {
    const ids = describedBy(field, id, error);
    const el = editor?.view?.dom;
    if (!el) return;
    if (ids) el.setAttribute('aria-describedby', ids);
    else el.removeAttribute('aria-describedby');
    if (error) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  });

  /**
   * @typedef {{ key: string, label: string, icon?: string, text?: string, run: () => void,
   *   active?: () => boolean, enabled?: () => boolean, popup?: boolean }} Tool
   */
  /** @param {(chain: any) => any} fn */
  const cmd = (fn) => () => fn(editor.chain().focus()).run();
  const tools = $derived.by(() => {
    /** @type {Tool[]} */
    const list = [];
    /** @param {string} name */
    const mark = (name) => ({
      key: name,
      label: t(name),
      icon: name,
      run: cmd((c) => c.toggleMark(name)),
      active: () => editor?.isActive(name)
    });
    for (const name of ['bold', 'italic', 'underline', 'strike', 'code']) if (features[name]) list.push(mark(name));
    for (const level of features.headings) {
      // The accessible name contains the visible text ("H2"), as WCAG 2.5.3 asks.
      list.push({ key: `h${level}`, label: `H${level}: ${t('headingN', { n: level })}`, text: `H${level}`, run: cmd((c) => c.toggleHeading({ level })), active: () => editor?.isActive('heading', { level }) });
    }
    if (features.lists) {
      list.push({ key: 'bulletList', label: t('bulletList'), icon: 'listBullet', run: cmd((c) => c.toggleBulletList()), active: () => editor?.isActive('bulletList') });
      list.push({ key: 'orderedList', label: t('orderedList'), icon: 'listOrdered', run: cmd((c) => c.toggleOrderedList()), active: () => editor?.isActive('orderedList') });
    }
    if (features.blockquote) list.push({ key: 'blockquote', label: t('blockquote'), icon: 'quote', run: cmd((c) => c.toggleBlockquote()), active: () => editor?.isActive('blockquote') });
    if (features.horizontalRule) list.push({ key: 'horizontalRule', label: t('horizontalRule'), icon: 'hr', run: cmd((c) => c.setHorizontalRule()) });
    if (features.links || features.internalLinks.length) {
      list.push({ key: 'link', label: t('link'), icon: 'link', run: openLink, popup: true, active: () => editor?.isActive('link') || editor?.isActive('internalLink') });
    }
    if (features.uploads.length) list.push({ key: 'upload', label: t('insertImage'), icon: 'image', run: () => (inserting = true), popup: true });
    list.push({ key: 'undo', label: t('undo'), icon: 'undo', run: cmd((c) => c.undo()), enabled: () => editor?.can().undo() });
    list.push({ key: 'redo', label: t('redo'), icon: 'redo', run: cmd((c) => c.redo()), enabled: () => editor?.can().redo() });
    return list;
  });

  /** @param {KeyboardEvent} e */
  function ontoolbarkey(e) {
    const n = tools.length;
    let next = focusIndex;
    if (e.key === 'ArrowRight') next = (focusIndex + 1) % n;
    else if (e.key === 'ArrowLeft') next = (focusIndex - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else return;
    e.preventDefault();
    focusIndex = next;
    document.getElementById(`${id}-tool-${tools[next].key}`)?.focus();
  }

  // ---- links ------------------------------------------------------------------------------------
  let linkOpen = $state(false);
  let linkKind = $state(/** @type {'external' | 'internal'} */ ('external'));
  let linkHref = $state('');
  let linkNewTab = $state(false);
  let linkError = $state(/** @type {string | null} */ (null));
  let linkTarget = $state('');
  /** @type {import('../../admin/shared/summary.js').RelatedSummary | null} */
  let linkChoice = $state(null);
  let editingLink = $state(false);

  function openLink() {
    if (!editor) return;
    linkError = null;
    linkChoice = null;
    linkTarget = features.internalLinks[0] ?? '';
    if (editor.isActive('internalLink')) {
      const a = editor.getAttributes('internalLink');
      linkKind = 'internal';
      linkTarget = a.relationTo;
      linkChoice = form.related[`${a.relationTo}:${a.value}`] ?? { id: a.value, relationTo: a.relationTo, title: a.value };
      linkNewTab = Boolean(a.newTab);
      editingLink = true;
    } else if (editor.isActive('link')) {
      const a = editor.getAttributes('link');
      linkKind = 'external';
      linkHref = a.href ?? '';
      linkNewTab = a.target === '_blank';
      editingLink = true;
    } else {
      linkKind = features.links ? 'external' : 'internal';
      linkHref = '';
      linkNewTab = false;
      editingLink = false;
    }
    linkOpen = true;
  }

  /**
   * Close the dialog, then run an editor command: while a modal dialog is open the rest of the
   * page is inert, so the editor can only take focus back once it is closed.
   * @param {() => void} fn
   */
  async function closeThen(fn) {
    linkOpen = false;
    await tick();
    fn();
  }

  function applyLink() {
    const empty = editor.state.selection.empty;
    if (linkKind === 'external') {
      const href = linkHref.trim();
      if (!isSafeHref(href)) {
        linkError = t('linkInvalid');
        document.getElementById(`${id}-link-href`)?.focus();
        return;
      }
      const attrs = { href, target: linkNewTab ? '_blank' : null };
      closeThen(() => {
        let chain = editor.chain().focus();
        if (editingLink) chain = chain.extendMarkRange(editor.isActive('link') ? 'link' : 'internalLink');
        if (empty && !editingLink) chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs }] }).run();
        else chain.unsetMark('internalLink').setLink(attrs).run();
      });
    } else {
      if (!linkChoice) {
        linkError = t('noneSelected');
        return;
      }
      const attrs = { relationTo: linkChoice.relationTo, value: linkChoice.id, newTab: linkNewTab };
      const text = linkChoice.title;
      closeThen(() => {
        let chain = editor.chain().focus();
        if (editingLink) chain = chain.extendMarkRange(editor.isActive('link') ? 'link' : 'internalLink');
        if (empty && !editingLink) chain.insertContent({ type: 'text', text, marks: [{ type: 'internalLink', attrs }] }).run();
        else chain.unsetMark('link').setMark('internalLink', attrs).run();
      });
    }
  }

  function removeLink() {
    const type = editor.isActive('link') ? 'link' : 'internalLink';
    closeThen(() => editor.chain().focus().extendMarkRange(type).unsetMark(type).run());
  }

  // ---- images and files ---------------------------------------------------------------------------
  let inserting = $state(false);
  let creating = $state(false);
  let uploadTarget = $state(untrack(() => field.features.uploads[0] ?? ''));
  /** Look in this folder only; null for all. Another collection has other folders. */
  let uploadFolder = $derived(allFolders(uploadTarget));

  /** @param {string} _target @returns {string | null} */
  function allFolders(_target) {
    return null;
  }


  /** @param {import('../../admin/shared/summary.js').RelatedSummary} item */
  async function insertUpload(item) {
    form.addRelated([item]);
    inserting = false;
    creating = false;
    await tick();
    editor.chain().focus().insertContent({ type: 'upload', attrs: { relationTo: item.relationTo, value: item.id } }).run();
    form.announce(t('added', { x: item.title }));
  }

  /** @param {string} slug */
  const collectionLabel = (slug) => {
    const c = findCollection(admin.config, slug);
    return c ? labelText(c.labels.singular, adminLang, slug) : slug;
  };
</script>

<FieldShell {field} {id} {error} hideLabel>
  <span class="g-label" id="{id}-label">{label}{#if field.required}<span class="g-req" aria-hidden="true">*</span>{/if}</span>
  <div class="g-rt" class:g-rt--invalid={Boolean(error)} class:g-rt--readonly={readOnly}>
    {#if !readOnly && status === 'ready'}
      <div class="g-rt-toolbar" role="toolbar" aria-label={t('richTextToolbar', { x: label })} aria-controls={id} tabindex="-1" onkeydown={ontoolbarkey}>
        {#each tools as tool, i (tool.key)}
          {@const pressed = (void version, tool.active ? Boolean(tool.active()) : undefined)}
          {@const enabled = (void version, tool.enabled ? Boolean(tool.enabled()) : true)}
          <button
            type="button"
            id="{id}-tool-{tool.key}"
            class="g-rt-tool"
            tabindex={i === focusIndex ? 0 : -1}
            aria-label={tool.label}
            title={tool.label}
            aria-pressed={tool.popup ? undefined : pressed}
            aria-haspopup={tool.popup ? 'dialog' : undefined}
            aria-disabled={!enabled}
            onfocus={() => (focusIndex = i)}
            onmousedown={(e) => e.preventDefault()}
            onclick={() => enabled && tool.run()}
          >
            {#if tool.icon}<Icon name={tool.icon} />{:else}<span aria-hidden="true">{tool.text}</span>{/if}
          </button>
        {/each}
      </div>
    {/if}
    <div class="g-rt-editor" bind:this={mountEl}>
      {#if status === 'loading'}<p class="g-desc g-rt-status">{t('editorLoading')}</p>{/if}
      {#if status === 'failed'}<p class="g-error g-rt-status">{t('editorFailed')}</p>{/if}
    </div>
  </div>
</FieldShell>

{#if linkOpen}
  <Portal>
    <Modal title={editingLink ? t('editLink') : t('link')} onclose={() => (linkOpen = false)}>
      <div class="g-fields">
        {#if features.links && features.internalLinks.length}
          <fieldset class="g-radios">
            <legend>{t('linkTo')}</legend>
            <label><input type="radio" name="{id}-kind" value="external" bind:group={linkKind} /> {t('linkExternal')}</label>
            <label><input type="radio" name="{id}-kind" value="internal" bind:group={linkKind} /> {t('linkInternal')}</label>
          </fieldset>
        {/if}
        {#if linkKind === 'external'}
          <div class="g-field">
            <label class="g-label" for="{id}-link-href">{t('linkUrl')}</label>
            <p class="g-desc" id="{id}-link-help">{t('linkUrlHelp')}</p>
            <input
              id="{id}-link-href"
              class="g-input"
              type="text"
              inputmode="url"
              dir="ltr"
              autocomplete="off"
              bind:value={linkHref}
              aria-invalid={Boolean(linkError)}
              aria-describedby="{id}-link-help{linkError ? ` ${id}-link-err` : ''}"
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyLink();
                }
              }}
            />
            {#if linkError}<p class="g-error" id="{id}-link-err">{linkError}</p>{/if}
          </div>
        {:else}
          {#if features.internalLinks.length > 1}
            <div class="g-field">
              <label class="g-label" for="{id}-link-target">{t('collection')}</label>
              <select id="{id}-link-target" class="g-select" bind:value={linkTarget} onchange={() => (linkChoice = null)}>
                {#each features.internalLinks as slug (slug)}<option value={slug}>{collectionLabel(slug)}</option>{/each}
              </select>
            </div>
          {/if}
          <div class="g-field">
            <span class="g-label" id="{id}-link-doc-label">{t('chooseX', { x: collectionLabel(linkTarget).toLowerCase() })}</span>
            {#if linkChoice}
              <p class="g-rel-chosen"><strong>{linkChoice.trashed ? t('inTrash') : linkChoice.title}</strong> <button type="button" class="g-btn g-btn--small" onclick={() => (linkChoice = null)}>{t('change')}</button></p>
            {:else}
              {#key linkTarget}
                <Combobox
                  id="{id}-link-doc"
                  labelledby="{id}-link-doc-label"
                  invalid={Boolean(linkError)}
                  search={(q, page) => form.search({ field: schemaPath, path, relationTo: linkTarget, q, page, kind: 'link' })}
                  onselect={(item) => {
                    linkChoice = item;
                    linkError = null;
                  }}
                />
              {/key}
            {/if}
            {#if linkError}<p class="g-error">{linkError}</p>{/if}
          </div>
        {/if}
        <label class="g-check"><input type="checkbox" bind:checked={linkNewTab} /> {t('openInNewTab')}</label>
      </div>
      {#snippet footer()}
        <button type="button" class="g-btn g-btn--primary" onclick={applyLink}>{t('apply')}</button>
        {#if editingLink}<button type="button" class="g-btn" onclick={removeLink}>{t('removeLink')}</button>{/if}
        <button type="button" class="g-btn" onclick={() => (linkOpen = false)}>{t('cancel')}</button>
      {/snippet}
    </Modal>
  </Portal>
{/if}

{#if inserting}
  <Portal>
    <Modal title={t('insertImage')} onclose={() => (inserting = false)} wide>
      <div class="g-fields">
        {#if features.uploads.length > 1}
          <div class="g-field">
            <label class="g-label" for="{id}-upload-target">{t('collection')}</label>
            <select id="{id}-upload-target" class="g-select" bind:value={uploadTarget}>
              {#each features.uploads as slug (slug)}<option value={slug}>{collectionLabel(slug)}</option>{/each}
            </select>
          </div>
        {/if}
        <div class="g-field">
          <span class="g-label" id="{id}-upload-label">{t('chooseX', { x: collectionLabel(uploadTarget).toLowerCase() })}</span>
          {#key `${uploadTarget}:${uploadFolder}`}
            <Combobox
              id="{id}-upload-search"
              labelledby="{id}-upload-label"
              thumbnails
              search={(q, page) => form.search({ field: schemaPath, path, relationTo: uploadTarget, q, page, kind: 'upload', folder: uploadFolder ?? undefined })}
              onselect={insertUpload}
            />
          {/key}
        </div>
        {#if admin.folders[uploadTarget]}
          <div class="g-field">
            <label class="g-label" for="{id}-upload-folder">{t('folder')}</label>
            <FolderSelect id="{id}-upload-folder" slug={uploadTarget} allLabel={t('allFolders')} bind:value={uploadFolder} />
          </div>
        {/if}
        {#if admin.permissions?.collections?.[uploadTarget]?.create}
          <p><button type="button" class="g-btn g-btn--small" onclick={() => (creating = true)}><Icon name="upload" /> {t('uploadNew')}</button></p>
        {/if}
      </div>
    </Modal>
  </Portal>
{/if}

{#if creating}
  <InlineCreate slug={uploadTarget} folder={uploadFolder} onclose={() => (creating = false)} oncreated={insertUpload} />
{/if}
