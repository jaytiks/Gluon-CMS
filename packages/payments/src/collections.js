/**
 * The three collections payments are stored in. They are read only through access control and in
 * the admin panel: only this package writes them, with overrideAccess.
 */

const never = () => false;

const group = { en: 'Payments', ar: 'المدفوعات' };

/** @param {Record<string, [string, string]>} labels */
const options = (labels) => Object.entries(labels).map(([value, [en, ar]]) => ({ value, label: { en, ar } }));

/** @param {string} name @param {string} type @param {string} en @param {string} ar */
const field = (name, type, en, ar, more = {}) => ({ name, type, label: { en, ar }, ...more, admin: { readOnly: true } });

const date = (name, en, ar, more = {}) => ({
  ...field(name, 'date', en, ar, more),
  admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } }
});

const count = (name, en, ar, more = {}) => field(name, 'number', en, ar, { integer: true, defaultValue: 0, ...more });

const mode = () => field('mode', 'select', 'Mode', 'الوضع', { options: options({ live: ['Live', 'فعلي'], test: ['Test', 'تجريبي'] }) });

const STATUSES = options({
  created: ['Created', 'أُنشئ'],
  pending: ['Pending', 'قيد الانتظار'],
  paid: ['Paid', 'مدفوع'],
  failed: ['Failed', 'فشل'],
  expired: ['Expired', 'انتهت صلاحيته']
});

const REVIEW_REASONS = options({
  'amount-mismatch': ['The amount differs', 'المبلغ مختلف'],
  'currency-mismatch': ['The currency differs', 'العملة مختلفة'],
  'not-paid-at-gateway': ['Not paid at the gateway', 'غير مدفوع لدى بوابة الدفع'],
  'not-found-at-gateway': ['Not found at the gateway', 'غير موجود لدى بوابة الدفع'],
  'id-mismatch': ['The gateway answered for another payment', 'ردّت بوابة الدفع عن عملية دفع أخرى'],
  'still-open': ['Still open', 'لا يزال مفتوحًا']
});

const RECEIPT_STATUSES = options({
  none: ['None', 'لا يوجد'],
  pending: ['Waiting to be sent', 'بانتظار الإرسال'],
  sending: ['Sending', 'قيد الإرسال'],
  sent: ['Sent', 'أُرسل'],
  failed: ['Failed', 'فشل الإرسال']
});

const SOURCES = options({
  webhook: ['Webhook', 'إشعار البوابة'],
  return: ['Return of the payer', 'عودة الدافع'],
  check: ['Background check', 'الفحص الدوري'],
  reconciliation: ['Reconciliation', 'المطابقة']
});

const payments = () => ({
  slug: 'payments',
  labels: { singular: { en: 'Payment', ar: 'عملية دفع' }, plural: group },
  admin: {
    useAsTitle: 'amountText',
    group,
    defaultColumns: ['createdAt', 'amountText', 'status', 'purpose', 'needsReview'],
    listSearchableFields: ['payerName', 'payerEmail', 'receiptNumber', 'gatewayRef', 'paymentRef']
  },
  fields: [
    field('status', 'select', 'Status', 'الحالة', { options: STATUSES, required: true, index: true }),
    field('amountText', 'text', 'Amount', 'المبلغ'),
    field('amount', 'number', 'Amount in minor units', 'المبلغ بأصغر وحدة', { integer: true, required: true }),
    field('currency', 'text', 'Currency', 'العملة', { required: true }),
    count('refundedAmount', 'Refunded, in minor units', 'المبلغ المسترد بأصغر وحدة'),
    field('disputed', 'checkbox', 'Disputed', 'متنازع عليه', { defaultValue: false }),
    field('needsReview', 'checkbox', 'Needs review', 'يحتاج إلى مراجعة', { defaultValue: false, index: true }),
    field('reviewReason', 'select', 'Reason for review', 'سبب المراجعة', { options: REVIEW_REASONS }),
    // The reasons a person has dealt with, separated by commas: they are not raised again.
    field('reviewResolved', 'text', 'Resolved reasons', 'الأسباب التي عولجت', { hidden: true }),
    field('purpose', 'text', 'Purpose', 'الغرض'),
    field('description', 'textarea', 'Description', 'الوصف'),
    field('metadata', 'textarea', 'Extra information (JSON)', 'معلومات إضافية (JSON)', { maxLength: 4096 }),
    field('payerName', 'text', 'Payer name', 'اسم الدافع'),
    field('payerEmail', 'email', 'Payer email', 'بريد الدافع الإلكتروني'),
    field('locale', 'text', 'Language', 'اللغة'),
    field('site', 'text', 'Site', 'الموقع'),
    field('gateway', 'text', 'Gateway', 'بوابة الدفع'),
    mode(),
    field('gatewayRef', 'text', 'Gateway reference', 'مرجع البوابة', { index: true }),
    field('paymentRef', 'text', 'Payment reference', 'مرجع الدفع', { index: true }),
    // <gateway>:<mode>:<ref>, so that one gateway payment is stored once. Empty until known.
    field('gatewayKey', 'text', 'Gateway key', 'مفتاح البوابة', { unique: true, hidden: true }),
    field('returnTokenHash', 'text', 'Return token hash', 'بصمة رمز العودة', { index: true, hidden: true }),
    field('receiptNumber', 'text', 'Receipt number', 'رقم الإيصال', { unique: true }),
    field('receiptStatus', 'select', 'Receipt', 'الإيصال', { options: RECEIPT_STATUSES, defaultValue: 'none' }),
    count('receiptAttempts', 'Receipt attempts', 'محاولات إرسال الإيصال'),
    date('receiptNextAt', 'Next receipt attempt', 'محاولة الإرسال التالية', { index: true }),
    date('paidAt', 'Paid', 'وقت الدفع'),
    date('expiresAt', 'Checkout expires', 'انتهاء صفحة الدفع'),
    date('checkedAt', 'Last checked', 'آخر فحص'),
    date('nextCheckAt', 'Next check', 'الفحص التالي', { index: true }),
    count('revision', 'Revision', 'رقم المراجعة')
  ]
});

const events = () => ({
  slug: 'payment-events',
  labels: { singular: { en: 'Payment event', ar: 'حدث دفع' }, plural: { en: 'Payment events', ar: 'أحداث الدفع' } },
  defaultSort: '-at',
  admin: { useAsTitle: 'change', group, defaultColumns: ['at', 'payment', 'source', 'change'] },
  fields: [
    field('payment', 'relationship', 'Payment', 'عملية الدفع', { relationTo: 'payments', index: true }),
    date('at', 'Time', 'الوقت', { index: true }),
    field('source', 'select', 'Source', 'المصدر', { options: SOURCES }),
    field('change', 'text', 'Change', 'التغيير'),
    field('gateway', 'text', 'Gateway', 'بوابة الدفع'),
    field('gatewayRef', 'text', 'Gateway reference', 'مرجع البوابة', { index: true }),
    // Set where an event must be recorded only once.
    field('dedupeKey', 'text', 'Duplicate key', 'مفتاح منع التكرار', { unique: true, hidden: true })
  ]
});

const reconciliations = () => ({
  slug: 'payment-reconciliations',
  labels: { singular: { en: 'Reconciliation', ar: 'مطابقة' }, plural: { en: 'Reconciliations', ar: 'المطابقات' } },
  defaultSort: '-startedAt',
  admin: {
    useAsTitle: 'startedAt',
    group,
    defaultColumns: ['startedAt', 'from', 'to', 'checked', 'repaired', 'needsReview']
  },
  fields: [
    date('from', 'From', 'من'),
    date('to', 'To', 'إلى'),
    date('startedAt', 'Started', 'وقت البدء', { index: true }),
    date('finishedAt', 'Finished', 'وقت الانتهاء'),
    count('checked', 'Checked', 'المفحوصة'),
    count('repaired', 'Repaired', 'المصحَّحة'),
    count('needsReview', 'Need review', 'تحتاج إلى مراجعة'),
    field('differences', 'textarea', 'Differences (JSON)', 'الفروقات (JSON)'),
    field('unchecked', 'textarea', 'Not checked (JSON)', 'ما لم يُفحص (JSON)')
  ]
});

/**
 * New objects each call, since a config may be changed by what receives it.
 * @param {{ read: Function }} access
 */
export function paymentCollections(access) {
  return [payments(), events(), reconciliations()].map((c) => ({
    ...c,
    access: { read: access.read, create: never, update: never, delete: never },
    rebuild: false
  }));
}
