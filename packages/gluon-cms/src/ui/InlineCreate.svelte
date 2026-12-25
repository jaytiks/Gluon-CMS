<script>
  import { untrack } from 'svelte';
  import { getAdmin, findCollection } from './context.js';
  import { getForm } from './form-context.js';
  import { labelText } from '../admin/shared/labels.js';
  import { summarizeDoc } from '../admin/shared/summary.js';
  import { withDefaults } from './form-utils.js';
  import { adminLang, t } from './i18n.js';
  import Portal from './Portal.svelte';
  import Modal from './Modal.svelte';
  import DocumentForm from './DocumentForm.svelte';

  /**
   * Create a document of another collection without leaving the page (e.g. upload an image
   * from an upload field), in `folder` if one is given. Calls `oncreated` with its summary.
   * @type {{ slug: string, folder?: string | null, onclose: () => void, oncreated: (item: import('../admin/shared/summary.js').RelatedSummary) => void }}
   */
  let { slug, folder = null, onclose, oncreated } = $props();
  const admin = getAdmin();
  const outer = getForm();
  const collection = $derived(findCollection(admin.config, slug));
  const singular = $derived(labelText(collection.labels.singular, adminLang, slug));
  const href = $derived(`${outer.createBase}/${encodeURIComponent(slug)}/create`);
  const initial = untrack(() => withDefaults(collection.fields, folder ? { folder } : {}));
</script>

<Portal>
  <Modal title={t('createX', { x: singular.toLowerCase() })} {onclose} wide>
    <DocumentForm
      fields={collection.fields}
      {initial}
      action="{href}?/save"
      searchAction="{href}?/search"
      mode="create"
      submitLabel={t('create')}
      compact
      locale={outer.locale}
      upload={collection.upload ? { slug, ...collection.upload } : null}
      onSaved={(/** @type {any} */ result) => {
        if (!result?.doc) return;
        oncreated(summarizeDoc({ slug, useAsTitle: collection.admin.useAsTitle, upload: Boolean(collection.upload) }, result.doc));
        onclose();
      }}
    />
  </Modal>
</Portal>
