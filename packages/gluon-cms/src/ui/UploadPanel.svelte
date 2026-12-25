<script>
  import { untrack } from 'svelte';
  import { getForm } from './form-context.js';
  import { FILE_TYPES_BY_MIME, formatBytes } from '../uploads/types.js';
  import { t } from './i18n.js';
  import Icon from './Icon.svelte';

  /**
   * The file of an upload collection document: what is stored, a file chooser (with drag and
   * drop), and the focal point. The chosen file is sent with the next save.
   * @type {{ upload: { slug: string, mimeTypes: string[], maxFileSize: number, focalPoint: boolean, imageSizes: string[] }, doc: Record<string, any>, readOnly: boolean }}
   */
  let { upload, doc = $bindable(), readOnly } = $props();
  const form = getForm();
  const uid = $props.id();
  const error = $derived(form.errors.file);

  /** @type {File | null} */
  let file = $state(null);
  let preview = $state(/** @type {string | null} */ (null));
  let localError = $state(/** @type {string | null} */ (null));
  let dragging = $state(false);
  /** @type {HTMLInputElement | undefined} */
  let input = $state();

  const types = $derived(upload.mimeTypes.map((m) => FILE_TYPES_BY_MIME.get(m)?.label ?? m).join(', '));
  const isImage = (/** @type {string | undefined} */ m) => typeof m === 'string' && m.startsWith('image/');
  /** What the focal point picker and preview show: the chosen file, else the stored one. */
  const shownURL = $derived(preview ?? (isImage(doc.mimeType) ? doc.url : null));
  const canFocus = $derived(
    upload.focalPoint && !readOnly && ((file && isImage(file.type) && file.type !== 'image/svg+xml') || (!file && isImage(doc.mimeType) && doc.mimeType !== 'image/svg+xml'))
  );

  // Forget the chosen file once it is saved.
  $effect(() => {
    void form.savedCount;
    untrack(() => {
      if (form.savedCount > 0) clear();
    });
  });

  $effect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  });

  function clear() {
    if (preview) URL.revokeObjectURL(preview);
    preview = null;
    file = null;
    localError = null;
    if (input) input.value = '';
    form.setFile(null);
  }

  /** @param {File | undefined | null} f */
  function choose(f) {
    if (!f) return;
    localError = null;
    // The server checks the content; this only catches obvious mistakes early.
    if (f.size > upload.maxFileSize) {
      localError = t('fileTooLarge', { size: formatBytes(upload.maxFileSize) });
    } else if (f.type && !upload.mimeTypes.includes(f.type)) {
      localError = t('fileTypeNotAllowed');
    }
    if (localError) {
      if (input) input.value = '';
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    file = f;
    preview = isImage(f.type) ? URL.createObjectURL(f) : null;
    if (upload.focalPoint) {
      doc.focalX = 50;
      doc.focalY = 50;
    }
    form.setFile(f);
    form.announce(t('fileSelected', { name: f.name, size: formatBytes(f.size) }));
  }

  /** @param {MouseEvent} e */
  function pick(e) {
    if (!canFocus) return;
    const rect = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
    doc.focalX = Math.round(Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100)));
    doc.focalY = Math.round(Math.min(100, Math.max(0, ((e.clientY - rect.top) / rect.height) * 100)));
  }
</script>

<section class="g-upload g-card" aria-labelledby="g-upload-{uid}-title">
  <h2 id="g-upload-{uid}-title" class="g-upload-title">{t('file')}</h2>

  {#if shownURL}
    <!-- Clicking the image sets the focal point; the sliders below do the same from the keyboard. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="g-upload-preview" class:g-upload-preview--pick={canFocus} onclick={pick}>
      <img src={shownURL} alt="" draggable="false" />
      {#if canFocus}
        <span class="g-focal-marker" style:left="{doc.focalX ?? 50}%" style:top="{doc.focalY ?? 50}%" aria-hidden="true"></span>
      {/if}
    </div>
  {:else if doc.filename || file}
    <p class="g-upload-file"><Icon name="file" /> {file?.name ?? doc.filename}</p>
  {/if}

  {#if doc.filename && !file}
    <dl class="g-meta">
      <dt>{t('file')}</dt>
      <dd dir="ltr"><a href={doc.url} target="_blank" rel="noopener">{doc.filename}</a></dd>
      {#if doc.width && doc.height}<dt>{t('imageSize')}</dt><dd>{t('dimensions', { w: doc.width, h: doc.height })}</dd>{/if}
      {#if doc.filesize}<dt>{doc.mimeType}</dt><dd>{formatBytes(doc.filesize)}</dd>{/if}
    </dl>
  {/if}
  {#if file}
    <p class="g-desc">{t('fileSelected', { name: file.name, size: formatBytes(file.size) })}</p>
  {/if}

  {#if !readOnly}
    <!-- Dropping a file is a shortcut for the mouse; the file input does the same for everyone. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="g-dropzone"
      class:g-dropzone--over={dragging}
      ondragover={(e) => {
        e.preventDefault();
        dragging = true;
      }}
      ondragleave={() => (dragging = false)}
      ondrop={(e) => {
        e.preventDefault();
        dragging = false;
        choose(e.dataTransfer?.files?.[0]);
      }}
    >
      <label class="g-label" id="g-upload-{uid}-label" for="g-upload-{uid}-input">
        {doc.filename || file ? t('replaceFile') : t('chooseFile')}{#if form.mode === 'create'}<span class="g-req" aria-hidden="true">*</span>{/if}
      </label>
      <p class="g-desc" id="g-upload-{uid}-hint">{t('dropFile')} {t('fileHint', { types, size: formatBytes(upload.maxFileSize) })}</p>
      <input
        bind:this={input}
        id="g-upload-{uid}-input"
        data-field="file"
        type="file"
        accept={upload.mimeTypes.join(',')}
        required={form.mode === 'create'}
        aria-invalid={Boolean(error || localError)}
        aria-describedby="g-upload-{uid}-hint{error || localError ? ` g-upload-${uid}-err` : ''}"
        onchange={(e) => choose(/** @type {HTMLInputElement} */ (e.currentTarget).files?.[0])}
      />
      {#if error || localError}<p class="g-error" id="g-upload-{uid}-err">{localError ?? error}</p>{/if}
      {#if file}
        <button type="button" class="g-btn g-btn--small" onclick={clear}>{t('cancel')}</button>
      {/if}
    </div>
  {/if}

  {#if canFocus}
    <fieldset class="g-focal">
      <legend>{t('focalPoint')}</legend>
      <p class="g-desc" id="g-upload-{uid}-focal-help">{t('focalPointHelp')}</p>
      <div class="g-focal-sliders">
        <label>
          <span>{t('horizontal')}</span>
          <input type="range" min="0" max="100" step="1" bind:value={doc.focalX} aria-valuetext="{doc.focalX}%" aria-describedby="g-upload-{uid}-focal-help" />
        </label>
        <label>
          <span>{t('vertical')}</span>
          <input type="range" min="0" max="100" step="1" bind:value={doc.focalY} aria-valuetext="{doc.focalY}%" />
        </label>
        <button type="button" class="g-btn g-btn--small" onclick={() => ((doc.focalX = 50), (doc.focalY = 50))}>{t('resetFocalPoint')}</button>
      </div>
      <p class="g-desc">{t('focalPointValue', { x: doc.focalX ?? 50, y: doc.focalY ?? 50 })}</p>
    </fieldset>
  {/if}
</section>
