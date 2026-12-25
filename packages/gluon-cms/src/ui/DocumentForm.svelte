<script>
  import { deserialize, enhance } from '$app/forms';
  import { beforeNavigate, goto } from '$app/navigation';
  import { tick, untrack } from 'svelte';
  import { validateValue } from '../validation/validators.js';
  import { setForm } from './form-context.js';
  import { changedPaths, labelForPath, mergeChanges, normalize, sharedPaths, valueAt, within } from './form-utils.js';
  import { notify } from './state.svelte.js';
  import { t, tm } from './i18n.js';
  import { adminHref } from '../admin/shared/paths.js';
  import { getAdmin } from './context.js';
  import Fields from './fields/Fields.svelte';
  import ErrorSummary from './ErrorSummary.svelte';
  import PasswordFields from './fields/PasswordFields.svelte';
  import CurrentPassword from './fields/CurrentPassword.svelte';
  import UploadPanel from './UploadPanel.svelte';
  import PublishControls from './PublishControls.svelte';
  import { scheduleFields } from './schedule-utils.js';
  import Modal from './Modal.svelte';
  import Portal from './Portal.svelte';
  import ConflictDialog from './ConflictDialog.svelte';

  /**
   * @type {{
   *   fields: any[],
   *   initial: Record<string, any>,
   *   action: string,
   *   mode: 'create' | 'update',
   *   locale?: { code: string, dir: string, label: string } | null,
   *   isDefaultLocale?: boolean,
   *   readOnly?: boolean,
   *   fieldPermissions?: Record<string, { read: boolean, write: boolean }>,
   *   password?: { minLength: number, required: boolean } | null,
   *   ownAccount?: boolean,
   *   submitLabel?: string,
   *   onSaved?: (data: any) => void | Promise<void>,
   *   side?: import('svelte').Snippet,
   *   extra?: import('svelte').Snippet,
   *   hideFields?: string[],
   *   compact?: boolean,
   *   related?: Record<string, any>,
   *   searchAction?: string,
   *   upload?: { slug: string, mimeTypes: string[], maxFileSize: number, focalPoint: boolean, imageSizes: string[] } | null,
   *   drafts?: { autosave: number | null } | null,
   *   publication?: { statuses: Record<string, 'published' | 'changed' | 'draft'>, sharedChanged: string[] } | null,
   *   schedule?: any[] | null,
   *   autosaveEvery?: number | null,
   *   onAutosaved?: () => void,
   *   onReloaded?: (doc: any) => void
   * }}
   */
  let {
    fields,
    initial,
    action,
    mode,
    locale = null,
    isDefaultLocale = true,
    readOnly = false,
    fieldPermissions = {},
    password = null,
    ownAccount = false,
    submitLabel = t('save'),
    onSaved,
    side,
    extra,
    hideFields = [],
    compact = false,
    related: initialRelated = {},
    searchAction = '?/search',
    upload = null,
    drafts = null,
    publication: initialPublication = null,
    schedule: initialSchedule = null,
    autosaveEvery = null,
    onAutosaved,
    onReloaded
  } = $props();

  const admin = getAdmin();
  const visible = $derived(fields.filter((f) => !f.system && !hideFields.includes(f.name)));
  const mainFields = $derived(visible.filter((f) => f.admin?.position !== 'sidebar'));
  const sideFields = $derived(visible.filter((f) => f.admin?.position === 'sidebar'));

  // The form is re-created for each document, so the initial values are read once.
  let doc = $state(untrack(() => normalize(fields, structuredClone(initial ?? {}))));
  let baseline = $state(untrack(() => JSON.stringify(doc)));
  /**
   * The server's copy of what the form last saw, which a newer version is compared with. It differs
   * from `baseline` after an autosave when a hook changed what was sent.
   */
  let seen = untrack(() => baseline);
  /** Saves say which state they started from, so that one never silently undoes another. */
  const checks = untrack(() => mode === 'update' && 'updatedAt' in (initial ?? {}));
  let token = untrack(() => initial?.updatedAt ?? null);
  /**
   * A newer version that changed what this form shows, waiting for the editor to choose.
   * `auto`: an autosave found it; else `submitter` is the button to send again with.
   * @type {null | { updatedAt: string | null, by: string | null, theirs: any, publication: any, related: any, changed: string[], auto: boolean, submitter: HTMLElement | null }}
   */
  let conflict = $state.raw(null);
  let conflictOpen = $state(false);
  /** Saves sent again by themselves in a row, because only another language had changed. */
  let retries = 0;
  /** Bumped to have the autosave timer started again. */
  let autosaveRound = $state(0);
  /** @type {HTMLButtonElement | undefined} */
  let reviewButton = $state();
  /** @type {Record<string, string>} */
  let errors = $state({});
  let reveal = $state({ version: 0, paths: /** @type {string[]} */ ([]) });
  let message = $state(/** @type {string | null} */ (null));
  let showSummary = $state(false);
  let submitting = $state(false);
  let leaving = false;
  let newPassword = $state('');
  let confirmPassword = $state('');
  let currentPassword = $state('');
  let announcement = $state('');
  /** @type {Record<string, any>} */
  let related = $state(untrack(() => ({ ...initialRelated })));
  /** Bumped after each successful save (the upload panel then forgets the chosen file). */
  let savedCount = $state(0);
  /** @type {File | null} */
  let pendingFile = $state(null);
  /** @type {HTMLFormElement | undefined} */
  let formEl = $state();
  /** @type {HTMLElement | undefined} */
  let summaryEl = $state();

  let publication = $state(untrack(() => initialPublication));
  /** What is planned, per language; null without scheduling. */
  let schedule = $state.raw(untrack(() => initialSchedule));
  /** The "Schedule" panel: what was typed in it, and what came of the last attempt. */
  let plan = $state({
    open: false,
    scope: /** @type {'one' | 'all'} */ ('one'),
    publish: /** @type {string | null} */ (null),
    unpublish: /** @type {string | null} */ (null),
    errors: /** @type {{ publishAt?: string, unpublishAt?: string }} */ ({}),
    note: '',
    problems: /** @type {string[]} */ ([])
  });
  /** Errors found in other languages when publishing every language. */
  /** @type {string[]} */
  let otherErrors = $state([]);
  /** A publish or unpublish waiting for the editor to confirm it. */
  /** @type {null | { kind: 'shared' | 'unpublish', submitter: HTMLElement, fields?: string[], langs?: string[], scope?: string }} */
  let pending = $state(null);
  let confirmed = false;
  /** @type {HTMLButtonElement | undefined} */
  let draftButton = $state();
  let autosaveState = $state(/** @type {'idle' | 'saving' | 'saved' | 'failed'} */ ('idle'));
  /** @type {Promise<void> | null} */
  let autosaving = null;
  const allLocales = $derived(admin.config.localization?.locales ?? []);
  const langLabel = (/** @type {string} */ code) => allLocales.find((/** @type {any} */ l) => l.code === code)?.label ?? code;

  const dirty = $derived(JSON.stringify(doc) !== baseline || newPassword !== '' || confirmPassword !== '' || pendingFile !== null);

  /** Your own password or email address is about to change: the server asks for the current password. */
  const mustConfirm = $derived(ownAccount && Boolean(newPassword || confirmPassword || doc.email !== JSON.parse(baseline).email));

  setForm({
    get errors() {
      return errors;
    },
    get reveal() {
      return reveal;
    },
    get readOnly() {
      return readOnly;
    },
    get fieldPermissions() {
      return fieldPermissions;
    },
    get mode() {
      return mode;
    },
    get doc() {
      return doc;
    },
    get locale() {
      return locale;
    },
    get isDefaultLocale() {
      return isDefaultLocale;
    },
    validate(path, field, value) {
      const result = validateValue(field, value);
      if (result === true) delete errors[path];
      else errors[path] = tm(result);
    },
    clearErrors(prefix) {
      for (const key of Object.keys(errors)) if (within(key, prefix)) delete errors[key];
    },
    announce(text) {
      announcement = '';
      tick().then(() => (announcement = text));
    },
    get related() {
      return related;
    },
    addRelated(list) {
      for (const item of list) related[`${item.relationTo}:${item.id}`] = item;
    },
    async search(args) {
      const body = new FormData();
      body.set('field', args.field);
      body.set('path', args.path);
      body.set('relationTo', args.relationTo);
      body.set('q', args.q ?? '');
      body.set('page', String(args.page ?? 1));
      body.set('kind', args.kind ?? 'link');
      if (args.folder) body.set('folder', args.folder);
      body.set('_locale', locale?.code ?? '');
      body.set('_data', JSON.stringify($state.snapshot(doc)));
      const res = await fetch(searchAction, {
        method: 'POST',
        body,
        headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }
      });
      const result = deserialize(await res.text());
      if (result.type !== 'success') throw new Error(/** @type {any} */ (result).data?.message ?? t('searchFailed'));
      const data = /** @type {any} */ (result.data);
      this.addRelated(data.docs);
      return data;
    },
    get createBase() {
      return adminHref(admin.base, 'collections');
    },
    get savedCount() {
      return savedCount;
    },
    setFile(file) {
      pendingFile = file;
      delete errors.file;
    }
  });

  beforeNavigate(({ cancel, type }) => {
    if (!dirty || leaving || submitting || readOnly) return;
    if (type === 'leave') cancel();
    else if (!confirm(t('unsavedChanges'))) cancel();
  });

  /** @param {KeyboardEvent} e */
  function onkeydown(e) {
    // With a dialog open, only a form inside that dialog saves.
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog && formEl && !openDialog.contains(formEl)) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's' && formEl && !readOnly) {
      e.preventDefault();
      // With drafts, the shortcut saves a draft; publishing is always a deliberate click.
      formEl.requestSubmit(drafts ? draftButton : undefined);
    }
  }

  /** @param {{ path?: string, message: string, locale?: string }[]} list @param {string | null} msg */
  async function showErrors(list, msg) {
    const here = list.filter((e) => !e.locale || e.locale === locale?.code);
    otherErrors = list
      .filter((e) => e.locale && e.locale !== locale?.code)
      .map((e) => `${langLabel(/** @type {string} */ (e.locale))}: ${e.path ? `${labelForPath(fields, e.path)}: ` : ''}${tm(e.message)}`);
    errors = Object.fromEntries(here.map((e) => [e.path ?? '', tm(e.message)]));
    message = msg === null ? null : tm(msg);
    showSummary = true;
    reveal = { version: reveal.version + 1, paths: Object.keys(errors) };
    await tick();
    summaryEl?.focus();
  }

  /**
   * Shared fields that publishing now would change for visitors of other, already published
   * languages: changed in the saved draft, or changed in the form since it was loaded.
   */
  function sharedChangesForOthers() {
    if (!publication || allLocales.length < 2) return null;
    const others = Object.entries(publication.statuses)
      .filter(([code, st]) => code !== locale?.code && st !== 'draft')
      .map(([code]) => langLabel(code));
    if (!others.length) return null;
    const before = JSON.parse(baseline);
    const paths = new Set(publication.sharedChanged);
    for (const p of sharedPaths(fields)) {
      if (JSON.stringify(valueAt(before, p) ?? null) !== JSON.stringify(valueAt(doc, p) ?? null)) paths.add(p);
    }
    if (!paths.size) return null;
    return { fields: [...paths].map((p) => labelForPath(fields, p)), langs: others };
  }

  /** The server's copy after a save: its token, and what a newer version is compared with. @param {any} saved */
  function sawSaved(saved) {
    if (saved?.updatedAt) token = saved.updatedAt;
    retries = 0;
    conflict = null;
    conflictOpen = false;
  }

  /** Keep what is shown as planned in step with an action's result. @param {any} result */
  function takeSchedule(result) {
    if (result?.schedule !== undefined) schedule = result.schedule;
  }

  /** @param {{ path?: string, message: string, locale?: string }} e */
  function problemText(e) {
    const lang = e.locale && allLocales.length > 1 ? `${langLabel(e.locale)}: ` : '';
    return `${lang}${e.path ? `${labelForPath(fields, e.path)}: ` : ''}${tm(e.message)}`;
  }

  /**
   * Show what is wrong with the dates at their inputs, and go to the first.
   * @param {{ publishAt?: string, unpublishAt?: string }} found
   * @param {string} [note]
   */
  async function showDateErrors(found, note = '') {
    plan.errors = found;
    plan.note = note;
    plan.open = true;
    await tick();
    document.getElementById(found.publishAt ? 'g-schedule-publish' : 'g-schedule-unpublish')?.focus();
  }

  /**
   * The `_publishAt`, `_unpublishAt` and `_scope` of a "Save and schedule", or null when the
   * inputs cannot be sent (the reason is then shown at them).
   * @param {FormData} formData
   */
  function addScheduleFields(formData) {
    const codes = !locale ? [null] : plan.scope === 'all' && allLocales.length > 1 ? allLocales.map((/** @type {any} */ l) => l.code) : [locale.code];
    const message = tm('Enter a date and time.');
    /** A half-filled input has the value '', which would cancel. */
    const half = (/** @type {string} */ id) => Boolean(/** @type {HTMLInputElement | null} */ (document.getElementById(id))?.validity.badInput);
    /** @type {{ publishAt?: string, unpublishAt?: string }} */
    const found = {};
    if (half('g-schedule-publish')) found.publishAt = message;
    if (half('g-schedule-unpublish')) found.unpublishAt = message;
    const values = scheduleFields(schedule ?? [], codes, plan);
    if (!Object.keys(found).length && !Object.keys(values).length) found.publishAt = message;
    if (Object.keys(found).length) {
      showDateErrors(found);
      return false;
    }
    if (values.publishAt !== undefined) formData.set('_publishAt', values.publishAt);
    if (values.unpublishAt !== undefined) formData.set('_unpublishAt', values.unpublishAt);
    formData.set('_scope', codes.length > 1 ? 'all' : 'one');
    return true;
  }

  /**
   * After cancelling: the button is gone, so go to the next one, or to the disclosure.
   * @param {number} index
   */
  async function focusAfterCancel(index) {
    await tick();
    const buttons = /** @type {HTMLElement[]} */ ([...(formEl?.querySelectorAll('[data-unschedule]') ?? [])]);
    (buttons[Math.min(index, buttons.length - 1)] ?? document.getElementById('g-schedule-summary'))?.focus();
  }

  /** Carry on from the latest version. @param {any} latest */
  function takeLatest(latest) {
    token = latest.updatedAt;
    if (latest.publication) publication = latest.publication;
    takeSchedule(latest);
    Object.assign(related, latest.related);
    conflict = null;
    conflictOpen = false;
  }

  /**
   * A save was refused because the document changed. Returns what the editor has to choose about,
   * or null when nothing this form shows changed (another language was saved): then the new token
   * is enough.
   * @param {any} refused
   */
  function readConflict(refused) {
    const theirs = normalize(fields, refused.doc);
    const changed = changedPaths(fields, JSON.parse(seen), theirs);
    if (!changed.length) {
      takeLatest(refused);
      return null;
    }
    retries = 0;
    return { updatedAt: refused.updatedAt, by: refused.by, publication: refused.publication, schedule: refused.schedule, related: refused.related, theirs, changed };
  }

  /** The changed fields, those the editor changed too listed apart. */
  const conflictPaths = $derived.by(() => {
    if (!conflict || !conflictOpen) return null;
    const mine = new Set(changedPaths(fields, JSON.parse(baseline), doc));
    // A chosen file replaces these, though the form does not show it until it is saved.
    if (pendingFile) for (const name of ['filename', 'mimeType', 'filesize', 'width', 'height', 'url', 'sizes']) mine.add(name);
    return { theirs: conflict.changed.filter((p) => !mine.has(p)), both: conflict.changed.filter((p) => mine.has(p)) };
  });

  async function closeConflict() {
    conflictOpen = false;
    await tick();
    reviewButton?.focus();
  }

  /**
   * Send a refused save again with the same button.
   * @param {HTMLElement | null | undefined} submitter
   * @param {boolean} [alreadyConfirmed]
   */
  async function resend(submitter, alreadyConfirmed = false) {
    // The buttons are enabled again, and a dialog is gone.
    await tick();
    confirmed = alreadyConfirmed;
    // Without its button a save with drafts would publish: save a draft instead.
    formEl?.requestSubmit(submitter?.isConnected ? submitter : drafts ? draftButton : undefined);
  }

  async function keepMine() {
    const c = conflict;
    if (!c) return;
    doc = mergeChanges(fields, JSON.parse(baseline), $state.snapshot(doc), c.theirs);
    baseline = seen = JSON.stringify(c.theirs);
    takeLatest(c);
    if (!c.auto) return resend(c.submitter);
    await tick();
    // As the timer does, leave a chosen file or a new password for the Save button.
    if (!pendingFile && !newPassword && !confirmPassword) await autosave();
  }

  function discardMine() {
    const c = conflict;
    if (!c) return;
    baseline = seen = JSON.stringify(c.theirs);
    doc = c.theirs;
    takeLatest(c);
    newPassword = '';
    confirmPassword = '';
    currentPassword = '';
    pendingFile = null;
    savedCount += 1;
    errors = {};
    otherErrors = [];
    showSummary = false;
    message = null;
    autosaveState = 'idle';
    onReloaded?.($state.snapshot(doc));
  }

  /** Submit again with the button that was held back for confirmation. */
  function confirmPending() {
    const p = pending;
    pending = null;
    if (!p || !formEl) return;
    confirmed = true;
    formEl.requestSubmit(p.submitter);
  }

  /** Save without publishing, in the background, replacing the previous autosave version. */
  async function autosave() {
    if (autosaving) await autosaving;
    if (submitting || readOnly || mode !== 'update' || conflict) return;
    const sent = JSON.stringify($state.snapshot(doc));
    if (sent === baseline) return;
    const data = JSON.parse(sent);
    for (const f of fields) if (f.system) delete data[f.name];
    const body = new FormData();
    body.set('_data', JSON.stringify(data));
    body.set('_locale', locale?.code ?? '');
    body.set('_intent', 'autosave');
    if (checks) body.set('_updatedAt', token ?? '');
    autosaveState = 'saving';
    autosaving = (async () => {
      try {
        const res = await fetch(action, { method: 'POST', body, headers: { accept: 'application/json', 'x-sveltekit-action': 'true' } });
        const result = deserialize(await res.text());
        if (result.type === 'success') {
          baseline = sent;
          const saved = /** @type {any} */ (result.data)?.doc;
          seen = saved ? JSON.stringify(normalize(fields, saved)) : sent;
          sawSaved(saved);
          publication = /** @type {any} */ (result.data)?.publication ?? publication;
          takeSchedule(result.data);
          autosaveState = 'saved';
          onAutosaved?.();
        } else if (result.type === 'failure' && result.data?.conflict) {
          const found = readConflict(result.data.conflict);
          autosaveState = 'idle';
          if (found) {
            // No dialog: it would take the focus while the editor is typing.
            conflict = { ...found, auto: true, submitter: null };
          } else if (retries < 3) {
            retries += 1;
            autosaveRound += 1;
          } else {
            retries = 0;
            autosaveState = 'failed';
          }
        } else {
          autosaveState = 'failed';
        }
      } catch {
        autosaveState = 'failed';
      } finally {
        autosaving = null;
      }
    })();
    await autosaving;
  }

  $effect(() => {
    const snapshot = JSON.stringify(doc);
    void autosaveRound;
    if (!autosaveEvery || mode !== 'update' || readOnly || submitting || conflict) return;
    if (snapshot === baseline || pendingFile || newPassword || confirmPassword) return;
    const timer = setTimeout(autosave, autosaveEvery);
    return () => clearTimeout(timer);
  });

  /** @type {import('$app/forms').SubmitFunction} */
  async function submit({ formData, cancel, submitter, action: target }) {
    const intent = submitter?.getAttribute('name') === '_intent' ? /** @type {HTMLButtonElement} */ (submitter).value : null;
    const unpublishing = target.search.includes('/unpublish');
    const wasConfirmed = confirmed;
    confirmed = false;
    if (drafts && submitter && !wasConfirmed) {
      if (unpublishing) {
        cancel();
        const scope = /** @type {HTMLButtonElement} */ (submitter).value;
        pending = { kind: 'unpublish', submitter, scope, langs: scope === 'all' ? allLocales.map((/** @type {any} */ l) => l.label) : [locale?.label ?? ''] };
        return;
      }
      if (intent === 'publish' || intent === 'publishAll') {
        const shared = intent === 'publish' ? sharedChangesForOthers() : null;
        if (shared) {
          cancel();
          pending = { kind: 'shared', submitter, ...shared };
          return;
        }
      }
    }
    if (target.search.includes('/unschedule')) {
      const button = /** @type {HTMLElement} */ (submitter);
      const kind = /** @type {'publish' | 'unpublish'} */ (button.dataset.unschedule);
      const index = [...(formEl?.querySelectorAll('[data-unschedule]') ?? [])].indexOf(button);
      formData.set('_scope', 'one');
      formData.set('_locale', button.dataset.locale ?? '');
      formData.set('_kind', kind);
      submitting = true;
      return async ({ result }) => {
        submitting = false;
        if (result.type === 'success') {
          takeSchedule(result.data);
          plan[kind] = null;
          plan.errors = {};
          plan.note = '';
          plan.problems = [];
          notify(t('scheduleCancelled'));
          await focusAfterCancel(index);
        } else if (result.type === 'failure') {
          notify(/** @type {any} */ (result.data)?.message ?? t('genericError'), 'error');
        } else {
          notify(t('genericError'), 'error');
        }
      };
    }
    if (unpublishing) {
      formData.set('_locale', locale?.code ?? '');
      submitting = true;
      return async ({ result }) => {
        submitting = false;
        if (result.type === 'success') {
          publication = /** @type {any} */ (result.data)?.publication ?? publication;
          takeSchedule(result.data);
          notify(t('unpublished'));
        } else if (result.type === 'failure') {
          notify(/** @type {any} */ (result.data)?.message ?? t('genericError'), 'error');
        } else {
          notify(t('genericError'), 'error');
        }
      };
    }
    if (autosaving) {
      const before = conflict;
      await autosaving;
      // The autosave was refused: this save would be too, so ask now.
      if (conflict && conflict !== before) {
        cancel();
        conflict = { ...conflict, auto: false, submitter };
        conflictOpen = true;
        return;
      }
    }
    if (password && (newPassword || confirmPassword || password.required)) {
      if (newPassword !== confirmPassword) {
        cancel();
        showErrors([{ path: 'confirm', message: t('passwordsDontMatch') }], null);
        return;
      }
    }
    if (upload && mode === 'create' && !pendingFile) {
      cancel();
      showErrors([{ path: 'file', message: t('fileRequired') }], null);
      return;
    }
    formData.delete('g-schedule-scope');
    if (intent === 'schedule' && !addScheduleFields(formData)) {
      cancel();
      return;
    }
    if (pendingFile) formData.set('file', pendingFile);
    else formData.delete('file');
    /** @type {Record<string, any>} */
    const data = $state.snapshot(doc);
    for (const f of fields) if (f.system) delete data[f.name];
    if (password && newPassword) data.password = newPassword;
    formData.set('_data', JSON.stringify(data));
    formData.set('_locale', locale?.code ?? '');
    formData.set('confirm', confirmPassword);
    if (mustConfirm) formData.set('_currentPassword', currentPassword);
    if (checks) formData.set('_updatedAt', token ?? '');
    submitting = true;

    return async ({ result, update }) => {
      submitting = false;
      if (result.type === 'success') {
        const d = /** @type {any} */ (result.data);
        errors = {};
        otherErrors = [];
        showSummary = false;
        message = null;
        autosaveState = 'idle';
        if (d?.publication) publication = d.publication;
        takeSchedule(d);
        plan.errors = {};
        plan.note = '';
        plan.problems = (d?.problems ?? []).map(problemText);
        if (intent === 'schedule') plan.publish = plan.unpublish = null;
        newPassword = '';
        confirmPassword = '';
        currentPassword = '';
        pendingFile = null;
        savedCount += 1;
        if (d?.doc && !d.created) {
          doc = normalize(fields, d.doc);
          baseline = JSON.stringify(doc);
        } else {
          baseline = JSON.stringify(doc);
        }
        seen = baseline;
        sawSaved(d?.doc);
        await onSaved?.(d);
      } else if (result.type === 'failure') {
        const d = /** @type {any} */ (result.data ?? {});
        takeSchedule(d);
        if (d.signedOut) {
          leaving = true;
          notify(t('signedOut'), 'error');
          await goto(`${adminHref(admin.base, 'login')}?redirect=${encodeURIComponent(location.pathname + location.search)}`);
          return;
        }
        if (d.conflict) {
          const found = readConflict(d.conflict);
          if (found) {
            showSummary = false;
            conflict = { ...found, auto: false, submitter };
            conflictOpen = true;
          } else if (retries < 3) {
            retries += 1;
            // Not awaited: this callback ends before the form is sent again.
            resend(submitter, wasConfirmed);
          } else {
            retries = 0;
            await showErrors([], d.message ?? t('genericError'));
          }
          return;
        }
        retries = 0;
        if (d.saved && d.doc) {
          // Saved as a draft, but publishing found problems.
          doc = normalize(fields, d.doc);
          baseline = seen = JSON.stringify(doc);
          sawSaved(d.doc);
          if (d.publication) publication = d.publication;
          message = null;
        }
        plan.errors = {};
        plan.note = '';
        plan.problems = [];
        /** @type {any[]} */
        let list = d.errors ?? [];
        const scheduling = intent === 'schedule' && d.saved;
        if (scheduling) {
          const isDate = (/** @type {any} */ e) => e.path === 'publishAt' || e.path === 'unpublishAt';
          const dates = list.filter(isDate);
          list = list.filter((e) => !isDate(e));
          if (dates.length) {
            /** @type {{ publishAt?: string, unpublishAt?: string }} */
            const found = {};
            for (const e of dates) found[/** @type {'publishAt'} */ (e.path)] ??= problemText({ ...e, path: '' });
            if (!list.length) {
              errors = {};
              otherErrors = [];
              showSummary = false;
              await showDateErrors(found, t('savedNotScheduled'));
              return;
            }
            plan.errors = found;
            plan.open = true;
          }
        }
        let summary = d.saved ? t(scheduling ? 'savedNotScheduled' : 'savedNotPublished') : (d.message ?? t('genericError'));
        // Refused for another reason than the dates or the content: say which.
        if (scheduling && !d.errors?.length && d.message) summary = `${summary} ${tm(d.message)}`;
        await showErrors(list, summary);
      } else if (result.type === 'redirect') {
        leaving = true;
        await update();
      } else {
        const msg = result.type === 'error' ? /** @type {any} */ (result).error?.message : null;
        notify(msg || t('genericError'), 'error');
      }
    };
  }
</script>

<svelte:window {onkeydown} />

<form method="POST" {action} novalidate bind:this={formEl} use:enhance={submit} aria-busy={submitting} enctype={upload ? 'multipart/form-data' : undefined}>
  <div class={compact ? 'g-fields' : 'g-edit'}>
    <div class="g-edit-main">
      {#if conflict}
        <div class="g-alert g-alert--error" role="alert">
          <p>{t('conflictBanner')}</p>
          <button type="button" class="g-btn g-btn--small" style="margin-block-start: 0.5rem" bind:this={reviewButton} onclick={() => (conflictOpen = true)}>{t('conflictReview')}</button>
        </div>
      {/if}
      {#if showSummary && (message || Object.keys(errors).length || otherErrors.length)}
        <ErrorSummary {fields} {errors} {message} {otherErrors} bind:el={summaryEl} onreveal={(p) => (reveal = { version: reveal.version + 1, paths: [p] })} />
      {/if}
      {#if upload}
        <UploadPanel {upload} bind:doc {readOnly} />
      {/if}
      <Fields fields={mainFields} bind:data={doc} path="" schemaPath="" />
      {#if password}
        <PasswordFields
          bind:password={newPassword}
          bind:confirm={confirmPassword}
          minLength={password.minLength}
          required={password.required}
          errors={{ password: errors.password, confirm: errors.confirm }}
          {readOnly}
        />
      {/if}
      {#if mustConfirm && !readOnly}
        <CurrentPassword bind:value={currentPassword} error={errors.currentPassword} />
      {/if}
      {@render extra?.()}
    </div>
    <div class="g-edit-side">
      {#if !readOnly && drafts}
        <PublishControls
          {publication}
          {locale}
          locales={allLocales}
          creating={mode === 'create'}
          {submitting}
          {dirty}
          {autosaveState}
          autosaveOn={Boolean(autosaveEvery)}
          {schedule}
          bind:plan
          {fields}
          bind:draftButton
        />
      {:else if !readOnly}
        <div class="g-card g-actions">
          <button type="submit" class="g-btn g-btn--primary" disabled={submitting}>
            {submitting ? t('saving') : submitLabel}
          </button>
          {#if dirty}<span class="g-badge">{t('unsaved')}</span>{/if}
        </div>
      {:else}
        <p class="g-alert">{t('readOnly')}</p>
      {/if}
      {#if sideFields.length}
        <div class="g-card">
          <Fields fields={sideFields} bind:data={doc} path="" schemaPath="" />
        </div>
      {/if}
      {@render side?.()}
    </div>
  </div>
</form>

<div class="g-visually-hidden" aria-live="polite">{announcement}</div>

{#if conflict && conflictPaths}
  <ConflictDialog
    {fields}
    by={conflict.by}
    updatedAt={conflict.updatedAt}
    theirs={conflictPaths.theirs}
    both={conflictPaths.both}
    onkeep={keepMine}
    ondiscard={discardMine}
    onclose={closeConflict}
  />
{/if}

{#if pending}
  <Portal>
    <Modal
      title={pending.kind === 'unpublish' ? t('unpublishTitle', { lang: pending.langs?.join(', ') ?? '' }) : t('publishSharedTitle')}
      onclose={() => (pending = null)}
      describedBy="g-pending-text"
    >
      {#if pending.kind === 'unpublish'}
        <p id="g-pending-text">{pending.scope === 'all' ? t('unpublishAllText') : t('unpublishText', { lang: pending.langs?.[0] ?? '' })}</p>
      {:else}
        <p id="g-pending-text">{t('publishSharedText', { langs: pending.langs?.join(', ') ?? '' })}</p>
        <ul>
          {#each pending.fields ?? [] as name (name)}<li>{name}</li>{/each}
        </ul>
      {/if}
      {#snippet footer()}
        <button type="button" class="g-btn {pending?.kind === 'unpublish' ? 'g-btn--danger-solid' : 'g-btn--primary'}" data-initial-focus onclick={confirmPending}>
          {pending?.kind === 'unpublish' ? t('unpublish') : t('publish')}
        </button>
        <button type="button" class="g-btn" onclick={() => (pending = null)}>{t('cancel')}</button>
      {/snippet}
    </Modal>
  </Portal>
{/if}
