/**
 * Arabic for the messages Gluon's core and server send to the admin panel (validation errors,
 * sign-in errors). The core keeps one language, English, so the REST and Local APIs stay
 * predictable; the panel translates what it shows. Messages written in a site's own config
 * (custom `validate` functions, hooks) are shown as written.
 */

/** Exact messages. */
const EXACT = {
  'This field is required.': 'هذا الحقل مطلوب.',
  'Must be text.': 'يجب أن تكون القيمة نصًا.',
  'Enter a valid email address.': 'أدخل عنوان بريد إلكتروني صحيحًا.',
  'Email addresses can be at most 254 characters.': 'الحد الأقصى لطول عنوان البريد الإلكتروني: 254 حرفًا.',
  'Must be a number.': 'يجب أن تكون القيمة رقمًا.',
  'Must be a whole number.': 'يجب أن تكون القيمة عددًا صحيحًا.',
  'Must be true or false.': 'يجب أن تكون القيمة صحيحة أو خاطئة.',
  'Must be a list of options.': 'يجب أن تكون القيمة قائمة خيارات.',
  'Each option can be chosen only once.': 'يمكن اختيار كل خيار مرة واحدة فقط.',
  'Must be a date.': 'يجب أن تكون القيمة تاريخًا.',
  'Must be a valid date.': 'يجب أن يكون التاريخ صحيحًا.',
  'Enter a date and time.': 'أدخل التاريخ والوقت.',
  'Choose a time in the future.': 'اختر وقتًا في المستقبل.',
  'Must be after the publish date.': 'يجب أن يكون بعد تاريخ النشر.',
  'Scheduled publishing is not turned on here.': 'النشر المجدول غير مفعّل هنا.',
  'Choose what to cancel.': 'اختر ما تريد إلغاءه.',
  'Must be a rich text document.': 'يجب أن تكون القيمة نصًا منسقًا.',
  'Must be a list.': 'يجب أن تكون القيمة قائمة.',
  'Each row must be an object.': 'يجب أن يكون كل صف كائنًا.',
  'Must be a list of blocks.': 'يجب أن تكون القيمة قائمة أقسام.',
  'Each block must be an object.': 'يجب أن يكون كل قسم كائنًا.',
  'Must be an object.': 'يجب أن تكون القيمة كائنًا.',
  'Must be a list of documents.': 'يجب أن تكون القيمة قائمة مستندات.',
  'This value is already used by another document.': 'هذه القيمة مستخدمة في مستند آخر.',
  'This value is used by a document in the trash. Restore that document or delete it permanently first.':
    'هذه القيمة مستخدمة في مستند في سلة المحذوفات. استعد ذلك المستند أو احذفه نهائيًا أولًا.',
  'This choice is not allowed here.': 'هذا الاختيار غير مسموح به هنا.',
  'A referenced document does not exist.': 'أحد المستندات المرتبطة غير موجود.',
  'A folder with this name already exists here.': 'يوجد هنا مجلد بهذا الاسم.',
  'A folder cannot be moved into itself.': 'لا يمكن نقل مجلد إلى داخله.',
  'Folders can be at most 10 levels deep.': 'الحد الأقصى لمستويات المجلدات: 10.',
  'This folder no longer exists.': 'لم يعد هذا المجلد موجودًا.',
  'You may not change it.': 'لا يحق لك تعديله.',
  'This folder holds files you may not delete.': 'يحتوي هذا المجلد على ملفات لا يحق لك حذفها.',
  'This folder is not empty, or its contents have changed. Nothing was deleted.': 'هذا المجلد غير فارغ أو تغيّر محتواه. لم يُحذف أي شيء.',
  'Choose at least one file.': 'اختر ملفًا واحدًا على الأقل.',
  'Move at most 100 files at a time.': 'الحد الأقصى للملفات في كل عملية نقل: 100.',
  'Choose a file to upload.': 'اختر ملفًا لرفعه.',
  'Please correct the errors below.': 'يُرجى تصحيح الأخطاء أدناه.',
  'Your session has ended. Sign in again.': 'انتهت جلستك. سجّل الدخول مرة أخرى.',
  'The passwords do not match.': 'كلمتا المرور غير متطابقتين.',
  'Not found.': 'غير موجود.',
  'The site rebuild could not be started. Try again later.': 'تعذر بدء إعادة بناء الموقع. حاول مرة أخرى لاحقًا.',
  'The site could not be updated. Visitors still see the previous version, and it will be tried again automatically.':
    'تعذر تحديث الموقع. ما زال الزوار يرون النسخة السابقة، وستُعاد المحاولة تلقائيًا.',
  'This server cannot update the site\'s pages. Start the site with "gluon start" and check the server log.':
    'لا يستطيع هذا الخادم تحديث صفحات الموقع. شغّل الموقع بالأمر gluon start وراجع سجل الخادم.',
  'The form data could not be read. Reload the page and try again.': 'تعذرت قراءة بيانات النموذج. أعد تحميل الصفحة وحاول مرة أخرى.',
  'Give the key a name (at most 100 characters).': 'أعطِ المفتاح اسمًا (100 حرف كحد أقصى).',
  'You are not allowed to perform this action.': 'ليست لديك صلاحية تنفيذ هذا الإجراء.',
  'The requested resource was not found.': 'العنصر المطلوب غير موجود.',
  'You must be logged in to perform this action.': 'يجب تسجيل الدخول لتنفيذ هذا الإجراء.',
  'This is in the trash: someone deleted it while you were editing. Nothing was saved, but your changes are still on this page. When it has been restored, save again.':
    'هذا المحتوى في سلة المحذوفات: حذفه شخص ما أثناء تحريرك. لم يتم حفظ أي شيء، لكن تغييراتك ما زالت في هذه الصفحة. بعد استعادته، احفظ مرة أخرى.',
  'This was changed by someone else after you opened it. Nothing was saved.': 'غيّر شخص آخر هذا المحتوى بعد أن فتحته. لم يتم حفظ أي شيء.',
  'Cross-site request refused.': 'تم رفض طلب من موقع آخر.',
  'A first user already exists. Sign in instead.': 'الحساب الأول موجود بالفعل. سجّل الدخول بدلًا من ذلك.',
  'The email or password is incorrect, or the account is locked after too many failed attempts. Try again later.':
    'البريد الإلكتروني أو كلمة المرور غير صحيحة، أو أن الحساب مقفل بعد محاولات فاشلة كثيرة. حاول لاحقًا.',
  'This password reset link is invalid or has expired. Ask for a new one.': 'رابط إعادة تعيين كلمة المرور غير صالح أو منتهي الصلاحية. اطلب رابطًا جديدًا.',
  'API key not found.': 'مفتاح API غير موجود.',
  'This field cannot link to that collection.': 'لا يمكن لهذا الحقل الربط بتلك المجموعة.',
  'The setup token is missing or incorrect.': 'رمز الإعداد مفقود أو غير صحيح.',
  'Creating the first account over the web is turned off in production. Run `npx gluon create-admin --email you@example.com` on the server, or set GLUON_SETUP_TOKEN and enter it here.':
    'إنشاء الحساب الأول عبر الويب معطّل في بيئة الإنتاج. شغّل `npx gluon create-admin --email you@example.com` على الخادم، أو اضبط GLUON_SETUP_TOKEN وأدخله هنا.',
  'The code is incorrect, or the account is locked after too many failed attempts. Try again later.': 'الرمز غير صحيح، أو أن الحساب مقفل بعد محاولات فاشلة كثيرة. حاول لاحقًا.',
  'This sign-in has expired. Sign in again.': 'انتهت صلاحية تسجيل الدخول هذا. سجّل الدخول مرة أخرى.',
  'Set up two-factor authentication before continuing.': 'أعدّ المصادقة الثنائية قبل المتابعة.',
  'The code is incorrect. Check the time on your device and try again.': 'الرمز غير صحيح. تحقق من الوقت على جهازك وحاول مرة أخرى.',
  'The code is incorrect.': 'الرمز غير صحيح.',
  'The password is incorrect.': 'كلمة المرور غير صحيحة.',
  'The password is incorrect, or the account is locked after too many failed attempts. Try again later.': 'كلمة المرور غير صحيحة، أو أن الحساب مقفل بعد محاولات فاشلة كثيرة. حاول لاحقًا.',
  'Enter your current password to change your password or email address.': 'أدخل كلمة المرور الحالية لتغيير كلمة المرور أو البريد الإلكتروني.',
  'Two-factor authentication is already on. Turn it off first to set up a new device.': 'المصادقة الثنائية مفعّلة بالفعل. أوقفها أولًا لإعداد جهاز جديد.',
  'Two-factor authentication is already on.': 'المصادقة الثنائية مفعّلة بالفعل.',
  'Start the setup again: no setup is in progress.': 'ابدأ الإعداد من جديد: لا يوجد إعداد قيد التنفيذ.',
  'Start the setup again: it changed in the meantime.': 'ابدأ الإعداد من جديد: لقد تغيّر في هذه الأثناء.',
  'Two-factor authentication is not on.': 'المصادقة الثنائية غير مفعّلة.',
  'To turn off your own two-factor authentication, use your account page.': 'لإيقاف المصادقة الثنائية لحسابك، استخدم صفحة حسابك.',
  'Two-factor authentication can only be managed from a signed-in session.': 'لا يمكن إدارة المصادقة الثنائية إلا من جلسة مسجّلة الدخول.'
};

/** Messages with values in them. */
const PATTERNS = /** @type {[RegExp, (...m: string[]) => string][]} */ ([
  [/^Must be at least (\S+) characters\.$/, (n) => `الحد الأدنى لعدد الأحرف: ${n}.`],
  [/^Must be at most (\S+) characters\.$/, (n) => `الحد الأقصى لعدد الأحرف: ${n}.`],
  [/^Must be at least (\S+)\.$/, (n) => `يجب ألا تقل القيمة عن ${n}.`],
  [/^Must be at most (\S+)\.$/, (n) => `يجب ألا تزيد القيمة عن ${n}.`],
  [/^Needs at least (\d+) items?\.$/, (n) => `الحد الأدنى لعدد العناصر: ${n}.`],
  [/^Allows at most (\d+) items?\.$/, (n) => `الحد الأقصى لعدد العناصر: ${n}.`],
  [/^"(.*)" is not one of the options\.$/, (v) => `«${v}» ليس من الخيارات المتاحة.`],
  [/^"(.*)" is not an allowed block type\.$/, (v) => `«${v}» ليس نوع قسم مسموحًا به.`],
  [/^The referenced document \((.*)\) in "(.*)" does not exist\.$/, (id, slug) => `المستند المرتبط (${id}) في «${slug}» غير موجود.`],
  [/^"(.*)" could not be moved: (.*)$/, (name, why) => `تعذر نقل «${name}»: ${messageAr(why)}`],
  [/^Too many attempts\. Try again in (\d+) minutes?\.$/, (n) => `محاولات كثيرة جدًا. حاول مرة أخرى لاحقًا (بعد ${n} د).`]
]);

/**
 * @param {string} message
 * @returns {string}
 */
export function messageAr(message) {
  if (typeof message !== 'string') return message;
  const exact = /** @type {Record<string, string>} */ (EXACT)[message];
  if (exact) return exact;
  for (const [re, fn] of PATTERNS) {
    const m = re.exec(message);
    if (m) return fn(...m.slice(1));
  }
  return message;
}
