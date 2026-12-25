// Small helpers and interface texts shared by the server and the browser. Content comes from the
// CMS; only the words that belong to the design (buttons, labels) live here.

/** @typedef {'en' | 'ar'} SiteLocale */

export const texts = {
  en: {
    skip: 'Skip to content',
    newTab: '(opens in a new tab)',
    menu: 'Main',
    footer: 'Footer',
    otherLanguage: 'العربية',
    products: 'Our waters',
    productsIntro: 'Six sources, none of them blended. Sort by the mineral that matters to you; values are in milligrams per litre.',
    insights: 'Journal',
    allInsights: 'All articles',
    insightsIntro: 'Rock, rain, glass and the people who look after them.',
    range: 'Range',
    allRanges: 'All ranges',
    sort: 'Sort by',
    lowSodium: 'Low sodium (20 mg/L or less)',
    apply: 'Apply',
    noProducts: 'No products match these filters.',
    clear: 'Show all products',
    noInsights: 'No articles in this language yet.',
    minerals: 'Mineral composition',
    mineral: 'Mineral',
    amount: 'mg/L',
    sizes: 'Bottle sizes',
    litre: 'L',
    pack: (/** @type {string} */ n) => `pack of ${n}`,
    tds: 'Total dissolved solids',
    ph: 'pH',
    by: 'By',
    contact: 'Contact',
    previous: 'Newer',
    next: 'Older',
    pages: 'Pages',
    preview: 'Preview: drafts are shown',
    login: 'Log in',
    account: 'Account',
    favorites: 'Favorites',
    favorite: 'Add to favorites',
    unfavorite: 'Remove from favorites',
    favoriteCount: (/** @type {number} */ n) => `${n} saved`,
    noFavorites: 'You have not saved any products yet.',
    browseProducts: 'Browse products',
    name: 'Name',
    email: 'Email',
    subject: 'Subject',
    message: 'Message',
    sendMessage: 'Send message',
    messageSent: 'Thanks — your message was sent. We will be in touch soon.',
    sendError: 'Your message could not be sent. Check the fields and try again.',
    password: 'Password',
    signIn: 'Sign in',
    signingIn: 'Signing in…',
    loginError: 'We could not sign you in. Check your email and password.',
    accountIntro: 'Manage your saved products and sign-in session.',
    signedInAs: 'Signed in as',
    signOut: 'Sign out',
    signOutDone: 'You have been signed out.',
    loginIntro: 'Sign in to keep your favorite waters close.',
    createAccount: 'Create account',
    haveAccount: 'Already have an account? Sign in',
    noAccount: 'New here? Create an account',
    signUpError: 'We could not create that account. The email may already be registered, or the password is too short (12+ characters).',
    tooMany: 'Too many attempts. Please wait a while and try again.',
    passwordHint: 'At least 12 characters.',
    forgotPassword: 'Forgot your password?',
    forgotIntro: 'Enter your email and we will send you a link to choose a new password.',
    sendLink: 'Send link',
    linkSent: 'If an account exists for that email, a link is on its way.',
    linkError: 'The link could not be sent. Try again.',
    newPassword: 'Choose a new password',
    savePassword: 'Save password',
    resetError: 'The password could not be changed. The link may have expired: ask for a new one.',
    notFound: 'Page not found',
    notFoundText: 'This page does not exist, or is not published in this language.',
    problem: 'Something went wrong',
    home: 'Go to the home page',
    openMenu: 'Menu',
    search: 'Search',
    searchLabel: 'What are you looking for?',
    searchIntro: 'Look through our waters, the journal and the rest of the site.',
    searchTips: 'Try fewer words, or a different spelling. You can also browse:',
    results: (/** @type {number} */ n, /** @type {string} */ q) => `${n === 0 ? 'No results' : n === 1 ? '1 result' : `${n} results`} for “${q}”`,
    resultTypes: { products: 'Water', insights: 'Article', pages: 'Page' },
    water: 'Water',
    minutes: (/** @type {number} */ n) => `${n} min read`,
    readNext: 'Read next',
    otherWaters: 'The other waters',
    depth: 'Depth of the source',
    metres: 'm',
    serveAt: 'Serve at',
    pairsWith: 'Goes well with',
    labReport: 'Laboratory report',
    sampledOn: 'Sampled on',
    download: 'Download the report',
    address: 'Address',
    hours: 'Opening hours',
    count: (/** @type {number} */ n) => (n === 1 ? '1 product' : `${n} products`),
    donate: 'Donate',
    donateIntro: 'Help us look after the valley where our water rises. You pay on a separate, secure page: we never see your card.',
    donation: 'Donation to Gluon Springs',
    chooseAmount: 'Choose an amount',
    otherAmount: 'Another amount',
    amountInDirhams: 'Amount in dirhams',
    nameOptional: 'Name (optional)',
    donateSubmit: 'Continue to payment',
    amountFormat: 'Enter an amount in dirhams, such as 75 or 10.50.',
    amountRange: (/** @type {string} */ min, /** @type {string} */ max) => `Enter an amount between ${min} and ${max}.`,
    emailInvalid: 'Enter a valid email address.',
    donateError: 'The payment could not be started, and no money was taken. Please try again.',
    paidTitle: 'Thank you',
    paidText: 'We have received your donation.',
    donationAmount: 'Amount',
    receiptNumber: 'Receipt number',
    openTitle: 'Your payment is not confirmed yet',
    openText: 'If you have paid, it is being confirmed, which can take a moment. If you left the payment page without paying, no money was taken.',
    checkAgain: 'Check again',
    failedTitle: 'The payment did not go through',
    failedText: 'We have not received a payment. You can try again.',
    expiredTitle: 'The payment page has expired',
    expiredText: 'It was open for too long, and we have not received a payment. You can start again.',
    tryAgain: 'Try again',
    unknownTitle: 'We cannot find this payment',
    unknownText: 'This page only shows a payment at the address you were sent to after paying.'
  },
  ar: {
    skip: 'انتقل إلى المحتوى',
    newTab: '(يُفتح في علامة تبويب جديدة)',
    menu: 'الرئيسية',
    footer: 'التذييل',
    otherLanguage: 'English',
    products: 'مياهنا',
    productsIntro: 'ستة مصادر لا نخلط بينها. رتّب حسب المعدن الذي يهمك، والقيم بالمليغرام لكل لتر.',
    insights: 'المجلة',
    allInsights: 'كل المقالات',
    insightsIntro: 'الصخر والمطر والزجاج، ومن يعتني بها.',
    range: 'المجموعة',
    allRanges: 'كل المجموعات',
    sort: 'الترتيب حسب',
    lowSodium: 'قليلة الصوديوم (20 ملغم/لتر أو أقل)',
    apply: 'تطبيق',
    noProducts: 'لا توجد منتجات تطابق هذه الخيارات.',
    clear: 'عرض كل المنتجات',
    noInsights: 'لا توجد مقالات بهذه اللغة بعد.',
    minerals: 'التركيب المعدني',
    mineral: 'المعدن',
    amount: 'ملغم/لتر',
    sizes: 'أحجام العبوات',
    litre: 'لتر',
    pack: (/** @type {string} */ n) => `حزمة من ${n}`,
    tds: 'إجمالي الأملاح الذائبة',
    ph: 'الأس الهيدروجيني',
    by: 'بقلم',
    contact: 'اتصل بنا',
    previous: 'الأحدث',
    next: 'الأقدم',
    pages: 'الصفحات',
    preview: 'معاينة: تظهر المسودات',
    login: 'تسجيل الدخول',
    account: 'الحساب',
    favorites: 'المفضلة',
    favorite: 'إضافة إلى المفضلة',
    unfavorite: 'إزالة من المفضلة',
    favoriteCount: (/** @type {number} */ n) => `${n} محفوظة`,
    noFavorites: 'لم تحفظ أي منتجات بعد.',
    browseProducts: 'تصفح المنتجات',
    name: 'الاسم',
    email: 'البريد الإلكتروني',
    subject: 'الموضوع',
    message: 'الرسالة',
    sendMessage: 'إرسال الرسالة',
    messageSent: 'شكراً — تم إرسال رسالتك. سنتواصل معك قريباً.',
    sendError: 'تعذر إرسال رسالتك. تحقق من الحقول وحاول مرة أخرى.',
    password: 'كلمة المرور',
    signIn: 'تسجيل الدخول',
    signingIn: 'جارٍ تسجيل الدخول…',
    loginError: 'تعذر تسجيل الدخول. تحقق من بريدك الإلكتروني وكلمة المرور.',
    accountIntro: 'أدر منتجاتك المحفوظة وجلسة تسجيل الدخول.',
    signedInAs: 'مسجل الدخول باسم',
    signOut: 'تسجيل الخروج',
    signOutDone: 'تم تسجيل خروجك.',
    loginIntro: 'سجل الدخول لتبقي مياهك المفضلة قريبة.',
    createAccount: 'إنشاء حساب',
    haveAccount: 'لديك حساب؟ سجل الدخول',
    noAccount: 'جديد هنا؟ أنشئ حساباً',
    signUpError: 'تعذر إنشاء الحساب. قد يكون البريد مسجلاً مسبقاً أو كلمة المرور قصيرة (12 حرفاً فأكثر).',
    tooMany: 'محاولات كثيرة. انتظر قليلاً ثم حاول مرة أخرى.',
    passwordHint: '12 حرفاً على الأقل.',
    forgotPassword: 'نسيت كلمة المرور؟',
    forgotIntro: 'أدخل بريدك الإلكتروني وسنرسل إليك رابطاً لاختيار كلمة مرور جديدة.',
    sendLink: 'إرسال الرابط',
    linkSent: 'إذا كان هناك حساب بهذا البريد، فالرابط في طريقه إليك.',
    linkError: 'تعذر إرسال الرابط. حاول مرة أخرى.',
    newPassword: 'اختر كلمة مرور جديدة',
    savePassword: 'حفظ كلمة المرور',
    resetError: 'تعذر تغيير كلمة المرور. ربما انتهت صلاحية الرابط: اطلب رابطاً جديداً.',
    notFound: 'الصفحة غير موجودة',
    notFoundText: 'هذه الصفحة غير موجودة، أو لم تُنشر بهذه اللغة.',
    problem: 'حدث خطأ ما',
    home: 'اذهب إلى الصفحة الرئيسية',
    openMenu: 'القائمة',
    search: 'بحث',
    searchLabel: 'عمّ تبحث؟',
    searchIntro: 'ابحث في مياهنا والمجلة وبقية الموقع.',
    searchTips: 'جرّب كلمات أقل أو تهجئة أخرى. ويمكنك أيضاً تصفّح:',
    results: (/** @type {number} */ n, /** @type {string} */ q) =>
      `${n === 0 ? 'لا نتائج' : n === 1 ? 'نتيجة واحدة' : n === 2 ? 'نتيجتان' : n <= 10 ? `${n} نتائج` : `${n} نتيجة`} للبحث عن «${q}»`,
    resultTypes: { products: 'مياه', insights: 'مقال', pages: 'صفحة' },
    water: 'المياه',
    minutes: (/** @type {number} */ n) => (n === 1 ? 'قراءة في دقيقة' : n === 2 ? 'قراءة في دقيقتين' : `قراءة في ${n} دقائق`),
    readNext: 'اقرأ أيضاً',
    otherWaters: 'المياه الأخرى',
    depth: 'عمق المصدر',
    metres: 'م',
    serveAt: 'تُقدّم عند',
    pairsWith: 'تناسب',
    labReport: 'تقرير المختبر',
    sampledOn: 'تاريخ أخذ العينة',
    download: 'تنزيل التقرير (بالإنجليزية)',
    address: 'العنوان',
    hours: 'ساعات العمل',
    count: (/** @type {number} */ n) => `عدد المنتجات: ${n}`,
    donate: 'تبرّع',
    donateIntro: 'ساعدنا على رعاية الوادي الذي تنبع منه مياهنا. يتم الدفع في صفحة منفصلة وآمنة، ولا نطّلع على بيانات بطاقتك.',
    donation: 'تبرع لينابيع غلوون',
    chooseAmount: 'اختر المبلغ',
    otherAmount: 'مبلغ آخر',
    amountInDirhams: 'المبلغ بالدرهم',
    nameOptional: 'الاسم (اختياري)',
    donateSubmit: 'المتابعة إلى الدفع',
    amountFormat: 'أدخل المبلغ بالدرهم، مثل 75 أو 10.50.',
    amountRange: (/** @type {string} */ min, /** @type {string} */ max) => `أدخل مبلغاً بين ${min} و${max}`,
    emailInvalid: 'أدخل بريداً إلكترونياً صحيحاً.',
    donateError: 'تعذر بدء عملية الدفع، ولم يُسحب أي مبلغ. حاول مرة أخرى.',
    paidTitle: 'شكراً لك',
    paidText: 'لقد استلمنا تبرعك.',
    donationAmount: 'المبلغ',
    receiptNumber: 'رقم الإيصال',
    openTitle: 'لم يتأكد الدفع بعد',
    openText: 'إذا كنت قد دفعت، فنحن بانتظار التأكيد، وقد يستغرق ذلك لحظات. وإذا غادرت صفحة الدفع دون أن تدفع، فلم يُسحب أي مبلغ.',
    checkAgain: 'تحقق مرة أخرى',
    failedTitle: 'لم تتم عملية الدفع',
    failedText: 'لم نستلم أي مبلغ. يمكنك المحاولة مرة أخرى.',
    expiredTitle: 'انتهت صلاحية صفحة الدفع',
    expiredText: 'بقيت الصفحة مفتوحة مدة طويلة، ولم نستلم أي مبلغ. يمكنك البدء من جديد.',
    tryAgain: 'حاول مرة أخرى',
    unknownTitle: 'لم نعثر على هذه العملية',
    unknownText: 'لا تعرض هذه الصفحة عملية الدفع إلا من العنوان الذي نُقلت إليه بعد الدفع.'
  }
};

/** @type {Record<string, Record<SiteLocale, string>>} */
export const ranges = {
  still: { en: 'Still', ar: 'مياه ساكنة' },
  sparkling: { en: 'Sparkling', ar: 'مياه فوارة' },
  'mineral-rich': { en: 'Mineral-rich', ar: 'غنية بالمعادن' }
};

/** @type {Record<string, Record<SiteLocale, string>>} */
export const categories = {
  news: { en: 'News', ar: 'أخبار' },
  science: { en: 'Water science', ar: 'علوم المياه' },
  sustainability: { en: 'Sustainability', ar: 'الاستدامة' }
};

/** @type {Record<string, Record<SiteLocale, string>>} */
export const minerals = {
  calcium: { en: 'Calcium', ar: 'الكالسيوم' },
  magnesium: { en: 'Magnesium', ar: 'المغنيسيوم' },
  sodium: { en: 'Sodium', ar: 'الصوديوم' },
  potassium: { en: 'Potassium', ar: 'البوتاسيوم' },
  bicarbonate: { en: 'Bicarbonate', ar: 'البيكربونات' },
  sulfate: { en: 'Sulfate', ar: 'الكبريتات' },
  chloride: { en: 'Chloride', ar: 'الكلوريد' },
  nitrate: { en: 'Nitrate', ar: 'النترات' },
  fluoride: { en: 'Fluoride', ar: 'الفلوريد' },
  silica: { en: 'Silica', ar: 'السيليكا' }
};

/** The sort choices offered to visitors. Only these reach the database. */
export const sorts = {
  name: { sort: 'title', en: 'Name', ar: 'الاسم' },
  calcium: { sort: '-minerals.calcium', en: 'Calcium, highest first', ar: 'الكالسيوم، الأعلى أولاً' },
  magnesium: { sort: '-minerals.magnesium', en: 'Magnesium, highest first', ar: 'المغنيسيوم، الأعلى أولاً' },
  sodium: { sort: 'minerals.sodium', en: 'Sodium, lowest first', ar: 'الصوديوم، الأقل أولاً' },
  tds: { sort: 'tds', en: 'Dissolved solids, lowest first', ar: 'الأملاح الذائبة، الأقل أولاً' }
};

/** The product filters in an address. Unknown values are ignored. @param {URLSearchParams} params */
export function productFilters(params) {
  const range = params.get('range') ?? '';
  const sort = params.get('sort') ?? '';
  return {
    range: Object.hasOwn(ranges, range) ? range : '',
    sort: Object.hasOwn(sorts, sort) ? sort : 'name',
    lowSodium: params.get('lowSodium') === '1'
  };
}

/** @param {string | null | undefined} locale @returns {SiteLocale} */
export const asLocale = (locale) => (locale === 'ar' ? 'ar' : 'en');

/** A site path in a language: `/products` → `/ar/products`. @param {SiteLocale} locale @param {string} path */
export function localePath(locale, path) {
  const clean = path === '/' ? '' : path;
  return locale === 'ar' ? `/ar${clean}` : clean || '/';
}

/** The same path without its language prefix. @param {string} pathname */
export const basePath = (pathname) => publicPath(pathname).replace(/^\/ar(?=\/|$)/, '') || '/';

/** The public address of a live preview address: `/ar/preview/about` → `/ar/about`. @param {string} pathname */
export const publicPath = (pathname) => pathname.replace(/^(\/ar)?\/preview(?=\/|$)/, '$1') || '/';

/** Numbers always use Western digits. @param {SiteLocale} locale @param {number} value */
export const formatNumber = (locale, value) =>
  new Intl.NumberFormat(locale === 'ar' ? 'ar-u-nu-latn' : 'en', { maximumFractionDigits: 2 }).format(value);

/** A round amount in dirhams, for a choice or a limit. @param {SiteLocale} locale @param {number} value */
export const formatDirhams = (locale, value) =>
  new Intl.NumberFormat(locale === 'ar' ? 'ar-u-nu-latn' : 'en', { style: 'currency', currency: 'AED', maximumFractionDigits: 0 }).format(value);

/** @param {SiteLocale} locale @param {string} iso */
export const formatDate = (locale, iso) =>
  new Intl.DateTimeFormat(locale === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

/** Where a linked CMS entry lives on the site. @param {SiteLocale} locale */
export const entryHref = (locale) => (/** @type {{ relationTo: string, value: any }} */ { relationTo, value }) => {
  const slug = value?.slug;
  if (!slug) return null; // deleted, or not published in this language
  if (relationTo === 'pages') return localePath(locale, slug === 'home' ? '/' : `/${slug}`);
  return localePath(locale, `/${relationTo}/${slug}`);
};

/** The fixed sections a menu link can point to. */
const sections = { home: '/', products: '/products', insights: '/insights' };

/**
 * Where a menu link goes, or null when it cannot be shown (its page is not published in this
 * language, or was deleted). Paths on this site get the language prefix; full addresses do not.
 * @param {SiteLocale} locale
 * @param {{ linkTo?: string | null, entry?: any, href?: string | null }} item
 */
export function menuHref(locale, item) {
  if (item.linkTo && Object.hasOwn(sections, item.linkTo)) return localePath(locale, sections[/** @type {keyof typeof sections} */ (item.linkTo)]);
  if (item.linkTo === 'entry') return typeof item.entry?.value === 'object' ? entryHref(locale)(item.entry) : null;
  const href = item.href?.trim();
  if (!href) return null;
  return href.startsWith('/') ? localePath(locale, href) : href;
}
