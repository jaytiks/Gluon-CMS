// The pages, built from the sections in cms.config.js. Each language builds its own page.

/**
 * @param {{ media: Record<string, string>, products: Record<string, string>, rich: (source: string) => any }} refs
 */
export function pages({ media, products, rich }) {
  const all = ['first-snow', 'valley-still', 'hill-sparkling', 'ridge-sparkling', 'old-seam', 'deep-source'].map((slug) => products[slug]);
  const featured = ['first-snow', 'valley-still', 'hill-sparkling', 'deep-source'].map((slug) => products[slug]);
  return [
    {
      slug: 'visit',
      en: {
        title: 'Visit us',
        seo: { title: 'Visit the spring house', description: 'Walk the source path, taste six waters and see the spring arrive under a glass floor.' },
        layout: [
          { blockType: 'hero', size: 'short', heading: 'Come and meet the spring', text: 'A stone house, a glass floor, a table for twelve and a walk uphill. Allow half a day.', image: media['spring-house'] },
          { blockType: 'richTextSection', content: rich(`The spring house sits at the end of the valley road, eleven kilometres past the last village. Entry is free. The tasting is not, but the bread is good.
            ## Before you set out
            - **Open** Tuesday to Sunday, 9:00 to 17:00. In winter we close at 16:00, when the light goes.
            - **Tastings** at 10:30 and 14:00, for up to twelve people. Forty-five minutes, 12 per person. Children taste free.
            - **Getting here** by car, or on the number 14 bus, which turns around in our car park twice a day.
            - **Access** is level from the car park to the spring house and the tasting table. The source walk is not.
            To book a tasting, [[pages/contact|send us a note]] with the day and the number of people.`) },
          { blockType: 'imageText', heading: 'The source walk', image: media.map, side: 'start', text: rich(`Four stops, 5.2 kilometres, 340 metres of climbing. It starts behind the spring house and ends on the ridge, where the rain goes in.
            Bring shoes you do not love. After rain the second stretch is mostly mud, and that is rather the point.
            At the third stop you will find [[insights/planting-the-upper-slope|the trees we planted in 2017]], and a bench.`) },
          { blockType: 'timeline', look: 'dates', heading: 'The walk, stop by stop', steps: [
            { marker: '0 km', title: 'Spring house', text: 'Fill your bottle at the tap by the door. It is Valley Still, and it is free.' },
            { marker: '1.4 km', title: 'The river bend', text: 'The best place for a photograph, and the only one with a phone signal.' },
            { marker: '3.1 km', title: 'The upper slope', text: 'Eleven thousand young oaks, junipers and wild pears. Please keep to the path.' },
            { marker: '5.2 km', title: 'The ridge', text: 'On a clear day you can see the sea. On a wet one, you can watch the water start its journey.' }
          ] },
          { blockType: 'gallery', heading: 'What you will see', images: [media.valley, media['spring-house'], media.saplings, media.laboratory, media.rain] },
          { blockType: 'cta', heading: 'Bring the whole table', text: 'We host schools, kitchens and the occasional wedding party in very good shoes.', linkLabel: 'Book a tasting', linkHref: '/contact' }
        ]
      },
      ar: {
        title: 'زورونا',
        seo: { title: 'زيارة بيت النبع', description: 'امشِ في مسار المصدر، وتذوق ستة أنواع من المياه، وشاهد النبع يصل تحت أرضية زجاجية.' },
        layout: [
          { blockType: 'hero', size: 'short', heading: 'تعال وقابل النبع', text: 'بيت حجري وأرضية زجاجية وطاولة لاثني عشر شخصاً ومسار صاعد. خصّص نصف يوم.', image: media['spring-house'] },
          { blockType: 'richTextSection', content: rich(`يقع بيت النبع في نهاية طريق الوادي، على بعد أحد عشر كيلومتراً بعد آخر قرية. الدخول مجاني. التذوق ليس كذلك، لكن الخبز جيد.
            ## قبل أن تنطلق
            - **نفتح** من الثلاثاء إلى الأحد، من 9:00 إلى 17:00. وفي الشتاء نغلق عند 16:00 مع غياب الضوء.
            - **جلسات التذوق** عند 10:30 و14:00، لاثني عشر شخصاً كحد أقصى. خمس وأربعون دقيقة، 12 للشخص، والأطفال مجاناً.
            - **الوصول** بالسيارة، أو بالحافلة رقم 14 التي تستدير في موقفنا مرتين في اليوم.
            - **الطريق** مستوٍ من موقف السيارات إلى بيت النبع وطاولة التذوق، أما مسار المصدر فليس كذلك.
            لحجز جلسة تذوق [[pages/contact|أرسل لنا رسالة]] تذكر فيها اليوم وعدد الأشخاص.`) },
          { blockType: 'imageText', heading: 'مسار المصدر', image: media.map, side: 'start', text: rich(`أربع محطات و5.2 كيلومتر و340 متراً من الصعود. يبدأ المسار خلف بيت النبع وينتهي على القمة، حيث يدخل المطر إلى الأرض.
            أحضر حذاءً لا تحبه كثيراً. فالجزء الثاني بعد المطر طين في معظمه، وهذا هو المقصود تقريباً.
            في المحطة الثالثة ستجد [[insights/planting-the-upper-slope|الأشجار التي زرعناها عام 2017]] ومقعداً.`) },
          { blockType: 'timeline', look: 'dates', heading: 'المسار محطة بمحطة', steps: [
            { marker: '0 كم', title: 'بيت النبع', text: 'املأ زجاجتك من الصنبور عند الباب. إنها مياه الوادي الساكنة، وهي مجانية.' },
            { marker: '1.4 كم', title: 'منعطف النهر', text: 'أفضل مكان لالتقاط صورة، والمكان الوحيد الذي تصل إليه شبكة الهاتف.' },
            { marker: '3.1 كم', title: 'المنحدر الأعلى', text: 'أحد عشر ألف شجيرة من البلوط والعرعر والكمثرى البرية. نرجو البقاء على المسار.' },
            { marker: '5.2 كم', title: 'القمة', text: 'في يوم صافٍ ترى البحر، وفي يوم ماطر تشاهد الماء وهو يبدأ رحلته.' }
          ] },
          { blockType: 'gallery', heading: 'ما الذي ستراه', images: [media.valley, media['spring-house'], media.saplings, media.laboratory, media.rain] },
          { blockType: 'cta', heading: 'أحضر المائدة كلها', text: 'نستقبل المدارس وفرق المطابخ، وأحياناً ضيوف الأعراس بأحذيتهم الأنيقة.', linkLabel: 'احجز جلسة تذوق', linkHref: '/contact' }
        ]
      }
    },
    {
      slug: 'source',
      en: {
        title: 'The source',
        seo: { description: 'One valley, six waters and sixty years of paying attention to where they come from.' },
        layout: [
          { blockType: 'hero', size: 'short', heading: 'One valley. Six ways up.', text: 'All our water falls as rain on the same ridge. What it becomes depends on how deep it goes.', image: media.rock },
          { blockType: 'richTextSection', content: rich(`Orlay is a short valley with a long memory. The rock tilts, so rain that lands within a few hundred metres can end up in very different places: some comes out again by spring, some takes forty years.
            Six of those paths reach the surface where we can bottle them without mixing, softening or correcting anything. That is the whole business.
            ## What we do to the water
            We filter out sand. We add gas to two of the six. Then we put a cap on it.
            > People ask what our secret is. It is leaving it alone, and checking that we have.`) },
          { blockType: 'timeline', look: 'dates', heading: 'Sixty years, briefly', steps: [
            { marker: '1962', title: 'Two brothers and a tap', text: 'Sami and Elias Orlay start filling bottles for the village shop at the lower spring.' },
            { marker: '1963', title: 'The spring house', text: 'Neighbours carry stone up from the river. The walls are still standing.' },
            { marker: '1988', title: 'The laboratory', text: 'We stop posting samples to the city and hire our first chemist. The deep well opens the same year.' },
            { marker: '2009', title: 'Bottles come home', text: 'The washing line opens, and glass starts coming back up the valley to be filled again.' },
            { marker: '2017', title: 'The upper slope', text: 'We buy the hillside above the springs and plant it, so nobody can build on it.' },
            { marker: '2024', title: 'Old Seam', text: 'Our sixth water, found by accident and tested for three years.' }
          ] },
          { blockType: 'featureGrid', heading: 'Things we will not do', items: [
            { title: 'Blend', text: 'Each water comes from one source. When First Snow runs out in July, it has run out.' },
            { title: 'Round the numbers', text: 'The analysis on the page is the one from the laboratory, decimals included.' },
            { title: 'Take more than falls', text: 'We pump less than two thirds of what the rain puts back, measured every year.' }
          ] },
          { blockType: 'quote', text: 'The hill does the work. We mostly try not to get in its way.', name: 'Lina Haddad', role: 'Hydrogeologist, Gluon Springs' },
          { blockType: 'cta', heading: 'See it for yourself', text: 'The source walk is open all year, mud permitting.', linkLabel: 'Plan a visit', linkHref: '/visit' }
        ]
      },
      ar: {
        title: 'المصدر',
        seo: { description: 'وادٍ واحد وستة أنواع من المياه وستون عاماً من الانتباه إلى مصدرها.' },
        layout: [
          { blockType: 'hero', size: 'short', heading: 'وادٍ واحد وستة طرق إلى الأعلى', text: 'تهطل كل مياهنا مطراً على القمة نفسها، وما تصير إليه يتوقف على عمق رحلتها.', image: media.rock },
          { blockType: 'richTextSection', content: rich(`أورلاي وادٍ قصير بذاكرة طويلة. طبقات الصخر فيه مائلة، ولذلك قد ينتهي مطر يهطل في بضع مئات من الأمتار إلى أماكن مختلفة تماماً: بعضه يخرج مع الربيع، وبعضه يحتاج إلى أربعين عاماً.
            ستة من هذه الطرق تبلغ السطح حيث نستطيع تعبئتها دون خلط أو تليين أو تصحيح. وهذا هو عملنا كله.
            ## ماذا نفعل بالماء
            نصفّي الرمل، ونضيف الغاز إلى اثنين من الستة، ثم نضع الغطاء.
            > يسألنا الناس عن سرّنا. سرّنا أن نترك الماء وشأنه، وأن نتأكد من أننا فعلنا.`) },
          { blockType: 'timeline', look: 'dates', heading: 'ستون عاماً باختصار', steps: [
            { marker: '1962', title: 'أخوان وصنبور', text: 'يبدأ سامي وإلياس أورلاي بملء الزجاجات لدكان القرية من النبع الأسفل.' },
            { marker: '1963', title: 'بيت النبع', text: 'يحمل الجيران الحجارة من النهر. وما زالت الجدران قائمة.' },
            { marker: '1988', title: 'المختبر', text: 'نتوقف عن إرسال العينات إلى المدينة ونوظف أول كيميائي لدينا. وتُفتح البئر العميقة في العام نفسه.' },
            { marker: '2009', title: 'الزجاجات تعود', text: 'يبدأ خط الغسل، ويعود الزجاج إلى الوادي ليُملأ من جديد.' },
            { marker: '2017', title: 'المنحدر الأعلى', text: 'نشتري سفح التل فوق الينابيع ونزرعه، كي لا يبني عليه أحد.' },
            { marker: '2024', title: 'العرق القديم', text: 'مياهنا السادسة، وجدناها مصادفة واختبرناها ثلاث سنوات.' }
          ] },
          { blockType: 'featureGrid', heading: 'أشياء لا نفعلها', items: [
            { title: 'لا نخلط', text: 'كل نوع يأتي من مصدر واحد. وحين تنفد مياه أول الثلج في يوليو فقد نفدت.' },
            { title: 'لا نقرّب الأرقام', text: 'التحليل المنشور هو نفسه تحليل المختبر، بكسوره العشرية.' },
            { title: 'لا نأخذ أكثر مما يهطل', text: 'نضخ أقل من ثلثي ما يعيده المطر، ونقيس ذلك كل عام.' }
          ] },
          { blockType: 'quote', text: 'التل هو من يقوم بالعمل. أما نحن فنحاول في الغالب ألا نعترض طريقه.', name: 'لينا حداد', role: 'عالمة مياه جوفية، ينابيع غلوون' },
          { blockType: 'cta', heading: 'شاهده بنفسك', text: 'مسار المصدر مفتوح طوال العام، ما لم يمنعنا الطين.', linkLabel: 'خطط لزيارتك', linkHref: '/visit' }
        ]
      }
    },
    {
      slug: 'sustainability',
      en: {
        title: 'Sustainability',
        seo: { description: 'What we take from the valley, what we put back, and what we have not solved yet.' },
        layout: [
          { blockType: 'hero', size: 'short', heading: 'Leave the valley as wet as we found it', text: 'What we take, what we put back, and what we have not solved yet.', image: media.saplings },
          { blockType: 'statistics', heading: 'Last year in four numbers', text: 'Measured from January to December 2025.', items: [
            { value: '64%', label: 'of the rain that recharged our springs was pumped. Our own limit is 66%.' },
            { value: '71%', label: 'of glass bottles came back to be washed and filled again.' },
            { value: '1.3 L', label: 'of water used for every litre sold, most of it for washing bottles.' },
            { value: '11,000', label: 'trees planted on the slope above the springs since 2017.' }
          ] },
          { blockType: 'imageText', heading: 'Glass that makes the trip twice', image: media.bottles, side: 'end', text: rich(`A bottle that comes back needs a wash. A bottle that does not needs a furnace. So we pay a deposit on every one, and collect empties on the lorries that deliver full ones.
            This year we also took [[insights/lighter-bottles|ninety grams out of the big bottle]].`) },
          { blockType: 'richTextSection', content: rich(`## What we have not solved
            We would rather tell you than have you find out.
            - **Lorries.** Water is heavy. We deliver within 400 kilometres and turn down orders from further away, but the lorries still run on diesel.
            - **Caps.** They are aluminium with a plastic liner. The two are hard to separate, and most are not recycled.
            - **Dry years.** In 2017 we stopped pumping the top spring for eleven weeks. It will happen again.
            We publish these figures every spring, including the ones that go the wrong way.`) },
          { blockType: 'cta', heading: 'Eleven thousand trees and one dry summer', text: 'How we nearly lost the upper slope in its first year, and what we changed.', linkLabel: 'Read the story', linkHref: '/insights/planting-the-upper-slope' }
        ]
      },
      ar: {
        title: 'الاستدامة',
        seo: { description: 'ما نأخذه من الوادي وما نعيده إليه وما لم نجد له حلاً بعد.' },
        layout: [
          { blockType: 'hero', size: 'short', heading: 'أن نترك الوادي ريّاناً كما وجدناه', text: 'ما نأخذه وما نعيده وما لم نجد له حلاً بعد.', image: media.saplings },
          { blockType: 'statistics', heading: 'العام الماضي في أربعة أرقام', text: 'قيست من يناير إلى ديسمبر 2025.', items: [
            { value: '64%', label: 'من المطر الذي غذّى ينابيعنا جرى ضخه. وحدّنا الذي وضعناه هو 66%.' },
            { value: '71%', label: 'من الزجاجات عادت لتُغسل وتُملأ من جديد.' },
            { value: '1.3 لتر', label: 'من الماء يُستخدم لكل لتر يُباع، ومعظمه لغسل الزجاجات.' },
            { value: '11,000', label: 'شجرة زُرعت على المنحدر فوق الينابيع منذ عام 2017.' }
          ] },
          { blockType: 'imageText', heading: 'زجاج يقطع الرحلة مرتين', image: media.bottles, side: 'end', text: rich(`الزجاجة التي تعود تحتاج إلى غسل، والتي لا تعود تحتاج إلى فرن. لذلك ندفع تأميناً على كل زجاجة، ونجمع الفارغة بالشاحنات نفسها التي توصل الممتلئة.
            وهذا العام أزلنا أيضاً [[insights/lighter-bottles|تسعين غراماً من الزجاجة الكبيرة]].`) },
          { blockType: 'richTextSection', content: rich(`## ما لم نجد له حلاً
            نفضّل أن نخبرك على أن تكتشف ذلك بنفسك.
            - **الشاحنات.** الماء ثقيل. نوصل ضمن 400 كيلومتر ونعتذر عن الطلبات الأبعد، لكن الشاحنات ما زالت تعمل بالديزل.
            - **الأغطية.** هي من الألومنيوم ببطانة بلاستيكية، ويصعب فصلهما، ومعظمها لا يُعاد تدويره.
            - **سنوات الجفاف.** في عام 2017 أوقفنا الضخ من النبع الأعلى أحد عشر أسبوعاً. وسيحدث ذلك مجدداً.
            ننشر هذه الأرقام كل ربيع، بما فيها التي تسير في الاتجاه الخاطئ.`) },
          { blockType: 'cta', heading: 'أحد عشر ألف شجرة وصيف جاف واحد', text: 'كيف كدنا نخسر المنحدر الأعلى في عامه الأول، وما الذي غيّرناه.', linkLabel: 'اقرأ القصة', linkHref: '/insights/planting-the-upper-slope' }
        ]
      }
    },
    {
      slug: 'contact',
      en: {
        title: 'Contact us',
        layout: [
          { blockType: 'contactForm', heading: 'A person will read this', text: 'Usually Salma, before ten in the morning. Ask about deliveries, tastings, stockists or anything in the glass.', successMessage: 'Thank you, your message was sent. We answer within two working days.' },
          { blockType: 'faq', heading: 'Asked most weeks', items: [
            { question: 'Where can I buy your water?', answer: rich('In about 600 shops and restaurants within 400 kilometres of the valley. Tell us your town and we will send the nearest three.') },
            { question: 'Can I order directly?', answer: rich('Yes, from six cases upwards, if you are on one of our delivery routes. We collect the empties on the next visit.') },
            { question: 'How do I return bottles?', answer: rich('Take them to any shop that sells our water. You get the deposit back even if the label has come off.') }
          ] }
        ]
      },
      ar: {
        title: 'اتصل بنا',
        layout: [
          { blockType: 'contactForm', heading: 'سيقرأ رسالتك إنسان', text: 'سلمى في الغالب، قبل العاشرة صباحاً. اسأل عن التوصيل أو جلسات التذوق أو نقاط البيع أو أي شيء في الكأس.', successMessage: 'شكراً، تم إرسال رسالتك. نرد خلال يومي عمل.' },
          { blockType: 'faq', heading: 'أسئلة تصلنا كل أسبوع', items: [
            { question: 'أين أشتري مياهكم؟', answer: rich('في نحو 600 متجر ومطعم ضمن 400 كيلومتر من الوادي. أخبرنا باسم مدينتك وسنرسل إليك أقرب ثلاثة.') },
            { question: 'هل يمكنني الطلب مباشرة؟', answer: rich('نعم، من ستة صناديق فأكثر، إذا كنت على أحد خطوط التوصيل لدينا. ونجمع الزجاجات الفارغة في الزيارة التالية.') },
            { question: 'كيف أعيد الزجاجات؟', answer: rich('خذها إلى أي متجر يبيع مياهنا. ستسترد التأمين حتى لو سقط الملصق.') }
          ] }
        ]
      }
    },
    {
      slug: 'questions',
      en: {
        title: 'Questions',
        seo: { title: 'Questions about our water', description: 'What mineral water is, how long it keeps, and why ours sometimes runs out.' },
        layout: [
          { blockType: 'faq', heading: 'About the water', items: [
            { question: 'What makes it mineral water?', answer: rich('It comes from a protected underground source, it is bottled there, and its minerals are its own. We may not add any, and we do not.') },
            { question: 'Why do the numbers differ from my bottle?', answer: rich('The page shows the latest analysis. Your bottle shows the one from the month it was filled. Small changes are normal: rock is steady, but not still. See [[insights/how-to-read-a-water-label|how to read a water label]].') },
            { question: 'Why can I not find First Snow?', answer: rich('It only runs while the snow is melting. We bottle [[products/first-snow|First Snow]] from March to June, and when it is gone we wait.') },
            { question: 'Is there gas in the ground?', answer: rich('Not in our valley. We add it, slowly and cold, to [[products/hill-sparkling|Hill]] and [[products/ridge-sparkling|Ridge]].') }
          ] },
          { blockType: 'faq', heading: 'At home', items: [
            { question: 'How long does a bottle keep?', answer: rich('Closed, two years. Open, three days in the fridge for still water. Sparkling is safe for as long but dull after one.') },
            { question: 'Does it have to stand in the dark?', answer: rich('Somewhere cool and out of the sun. Next to the washing powder is the one place we would avoid: water picks up smells.') }
          ] },
          { blockType: 'cta', heading: 'Did we miss yours?', linkLabel: 'Ask us', linkHref: '/contact' }
        ]
      },
      ar: {
        title: 'أسئلة',
        seo: { title: 'أسئلة عن مياهنا', description: 'ما هي المياه المعدنية، وكم تدوم، ولماذا تنفد مياهنا أحياناً.' },
        layout: [
          { blockType: 'faq', heading: 'عن الماء', items: [
            { question: 'ما الذي يجعلها مياهاً معدنية؟', answer: rich('تأتي من مصدر جوفي محمي وتُعبّأ عنده، ومعادنها منها. لا يجوز لنا أن نضيف إليها شيئاً، ولا نفعل.') },
            { question: 'لماذا تختلف الأرقام عن زجاجتي؟', answer: rich('تعرض الصفحة أحدث تحليل، وتعرض زجاجتك تحليل الشهر الذي مُلئت فيه. والتغيرات الصغيرة طبيعية. انظر [[insights/how-to-read-a-water-label|كيف تقرأ ملصق المياه]].') },
            { question: 'لماذا لا أجد مياه أول الثلج؟', answer: rich('لا يجري هذا النبع إلا مع ذوبان الثلج. نعبّئ [[products/first-snow|أول الثلج]] من مارس إلى يونيو، وحين تنفد ننتظر.') },
            { question: 'هل يوجد غاز في الأرض؟', answer: rich('ليس في وادينا. نضيفه ببطء وعلى البارد إلى [[products/hill-sparkling|مياه التل]] و[[products/ridge-sparkling|مياه القمة]].') }
          ] },
          { blockType: 'faq', heading: 'في البيت', items: [
            { question: 'كم تدوم الزجاجة؟', answer: rich('مغلقةً عامين. ومفتوحةً ثلاثة أيام في الثلاجة للمياه الساكنة. والفوارة صالحة للمدة نفسها لكنها تفقد حيويتها بعد يوم.') },
            { question: 'هل يجب حفظها في الظلام؟', answer: rich('في مكان بارد بعيد عن الشمس. والمكان الوحيد الذي نتجنبه هو جوار مسحوق الغسيل، فالماء يلتقط الروائح.') }
          ] },
          { blockType: 'cta', heading: 'هل فاتنا سؤالك؟', linkLabel: 'اسألنا', linkHref: '/contact' }
        ]
      }
    },
    {
      slug: 'home',
      en: {
        title: 'Gluon Springs',
        seo: { title: 'Natural mineral water from the Orlay valley', description: 'Six mineral waters from one valley, bottled where they rise since 1962.' },
        layout: [
          { blockType: 'hero', size: 'tall', heading: 'It rained here forty years ago', text: 'Six mineral waters from one valley, bottled where they rise.', image: media.valley, linkLabel: 'Meet the waters', linkHref: '/products' },
          { blockType: 'productShowcase', heading: 'Same rain, different journeys', text: 'The deeper it goes, the more it brings back. From barely there to forty years in the rock.', products: featured },
          { blockType: 'timeline', look: 'strata', heading: 'What happens on the way down', text: 'A drop that lands on the ridge today has a long trip ahead of it.', steps: [
            { marker: '0 m', title: 'Rain on the ridge', text: 'It falls soft and almost empty. Oak and juniper roots slow it down so it sinks in instead of running off.' },
            { marker: '12 m', title: 'Snowmelt spring', text: 'Some of it does not go far. It comes back up within months as First Snow, our lightest water.' },
            { marker: '60 m', title: 'Sandstone', text: 'A natural filter, a few centimetres a day. Valley Still rises here at eleven degrees all year round.' },
            { marker: '240 m', title: 'Limestone and dolomite', text: 'The rock starts to dissolve, very slightly. Calcium and magnesium go into the water and stay there.' },
            { marker: '410 m', title: 'The deep well', text: 'Four decades later it reaches the bottom. We bring it up, test it, and put a cap on it.' }
          ] },
          { blockType: 'comparison', heading: 'Find your water', text: 'All six side by side, in milligrams per litre. Longer bar, more mineral.', products: all, minerals: ['calcium', 'magnesium', 'sodium'] },
          { blockType: 'statistics', heading: 'Checked before breakfast', text: 'Nothing is bottled until the laboratory calls down. The full reports are on each water’s page.', items: [
            { value: '5:40', label: 'The first sample of the day is taken, every day of the year.' },
            { value: '31', label: 'things we measure in each one, from calcium to the smell of the cap.' },
            { value: '9', label: 'times in eleven years that our taster has stopped the line.' }
          ], file: media.report },
          { blockType: 'quote', text: 'I put Valley Still and Deep Source on the table and say nothing. By the main course, everyone is talking about water.', name: 'Karim Nasser', role: 'Chef, The Lower Mill' },
          { blockType: 'insightsTeaser', heading: 'From the journal', count: 3 },
          { blockType: 'imageText', heading: 'The door is open', image: media['spring-house'], side: 'start', text: rich(`After eighteen months and one new roof, you can stand in the [[insights/the-spring-house-reopens|spring house]] again and watch the water arrive under your feet.
            Taste all six, walk up to where the rain goes in, and take a bottle home.`), linkLabel: 'Plan a visit', linkHref: '/visit' }
        ]
      },
      ar: {
        title: 'ينابيع غلوون',
        seo: { title: 'مياه معدنية طبيعية من وادي أورلاي', description: 'ستة أنواع من المياه المعدنية من وادٍ واحد، تُعبّأ حيث تنبع منذ عام 1962.' },
        layout: [
          { blockType: 'hero', size: 'tall', heading: 'أمطرت هنا قبل أربعين عاماً', text: 'ستة أنواع من المياه المعدنية من وادٍ واحد، تُعبّأ حيث تنبع.', image: media.valley, linkLabel: 'تعرّف على مياهنا', linkHref: '/products' },
          { blockType: 'productShowcase', heading: 'المطر نفسه ورحلات مختلفة', text: 'كلما نزل الماء أعمق عاد بالمزيد. من مياه تكاد لا تُحسّ إلى أربعين عاماً في الصخر.', products: featured },
          { blockType: 'timeline', look: 'strata', heading: 'ماذا يحدث في الطريق إلى الأسفل', text: 'أمام القطرة التي تهطل على القمة اليوم رحلة طويلة.', steps: [
            { marker: '0 م', title: 'مطر على القمة', text: 'يهطل خفيفاً شبه خالٍ. وتبطئه جذور البلوط والعرعر فيتسرب إلى الأرض بدل أن ينحدر فوقها.' },
            { marker: '12 م', title: 'نبع الثلج الذائب', text: 'بعضه لا يذهب بعيداً، فيعود خلال أشهر باسم أول الثلج، أخفّ مياهنا.' },
            { marker: '60 م', title: 'الحجر الرملي', text: 'مرشّح طبيعي، بضعة سنتيمترات في اليوم. هنا تنبع مياه الوادي الساكنة بحرارة إحدى عشرة درجة طوال العام.' },
            { marker: '240 م', title: 'الحجر الجيري والدولوميت', text: 'يبدأ الصخر بالذوبان قليلاً جداً، فيدخل الكالسيوم والمغنيسيوم إلى الماء ويبقيان فيه.' },
            { marker: '410 م', title: 'البئر العميقة', text: 'بعد أربعة عقود يبلغ الماء القاع. نرفعه ونفحصه ثم نضع الغطاء.' }
          ] },
          { blockType: 'comparison', heading: 'اعثر على مياهك', text: 'الأنواع الستة جنباً إلى جنب بالمليغرام لكل لتر. كلما طال الشريط زاد المعدن.', products: all, minerals: ['calcium', 'magnesium', 'sodium'] },
          { blockType: 'statistics', heading: 'نفحصها قبل الفطور', text: 'لا نعبّئ شيئاً قبل أن يتصل المختبر. وتجد التقارير الكاملة في صفحة كل نوع.', items: [
            { value: '5:40', label: 'موعد أول عينة في اليوم، في كل أيام السنة.' },
            { value: '31', label: 'شيئاً نقيسه في كل عينة، من الكالسيوم إلى رائحة الغطاء.' },
            { value: '9', label: 'مرات أوقفت فيها متذوقتنا خط التعبئة خلال أحد عشر عاماً.' }
          ], file: media.report },
          { blockType: 'quote', text: 'أضع مياه الوادي والمنبع العميق على المائدة ولا أقول شيئاً. ومع الطبق الرئيسي يكون الجميع يتحدثون عن الماء.', name: 'كريم ناصر', role: 'طاهٍ، مطعم الطاحونة السفلى' },
          { blockType: 'insightsTeaser', heading: 'من المجلة', count: 3 },
          { blockType: 'imageText', heading: 'الباب مفتوح', image: media['spring-house'], side: 'start', text: rich(`بعد ثمانية عشر شهراً وسقف جديد، يمكنك أن تقف من جديد في [[insights/the-spring-house-reopens|بيت النبع]] وتشاهد الماء يصل تحت قدميك.
            تذوق الأنواع الستة، واصعد إلى حيث يدخل المطر، وخذ زجاجة معك إلى البيت.`), linkLabel: 'خطط لزيارتك', linkHref: '/visit' }
        ]
      }
    }
  ];
}

export const settings = {
  en: {
    siteName: 'Gluon Springs',
    description: 'Six mineral waters from one valley, bottled where they rise since 1962.',
    contactEmail: 'hello@gluonsprings.example',
    address: 'The Spring House\nValley Road 11\nOrlay',
    openingHours: 'Tuesday to Sunday\n9:00 to 17:00',
    notice: { show: true, text: 'Winter hours: the spring house closes at 16:00 until the end of February.' }
  },
  ar: {
    siteName: 'ينابيع غلوون',
    description: 'ستة أنواع من المياه المعدنية من وادٍ واحد، تُعبّأ حيث تنبع منذ عام 1962.',
    address: 'بيت النبع\nطريق الوادي 11\nأورلاي',
    openingHours: 'من الثلاثاء إلى الأحد\nمن 9:00 إلى 17:00',
    notice: { show: true, text: 'مواعيد الشتاء: يغلق بيت النبع عند 16:00 حتى نهاية فبراير.' }
  }
};
