// The waters, the people who write about them, and the words for the pictures: [English, Arabic].

/** Focal points keep the subject in view when a picture is cropped. */
export const pictures = {
  valley: { focal: [68, 62], alt: ['Dawn over the Orlay valley, with the river turning between wooded ridges', 'الفجر فوق وادي أورلاي، والنهر ينعطف بين تلال مشجّرة'] },
  'spring-house': { focal: [50, 82], alt: ['The stone spring house at dusk, its windows lit', 'بيت النبع الحجري عند الغسق ونوافذه مضاءة'] },
  rain: { focal: [50, 70], alt: ['Heavy rain falling on the upper ridges of the valley', 'مطر غزير يهطل على التلال العليا للوادي'] },
  rock: { focal: [50, 55], alt: ['Cross-section of the hill: water threading down through soil, sandstone and limestone to an aquifer', 'مقطع في التل: الماء ينساب عبر التربة والحجر الرملي والحجر الجيري حتى الخزان الجوفي'] },
  saplings: { focal: [60, 62], alt: ['Rows of young trees on the upper slope in early summer', 'صفوف من الأشجار الفتية على المنحدر الأعلى في أول الصيف'] },
  laboratory: { focal: [45, 55], alt: ['Six flasks of tinted samples lined up on the laboratory bench', 'ست قوارير لعينات ملوّنة مصطفّة على طاولة المختبر'] },
  glasses: { focal: [50, 60], alt: ['Three glasses of water on a wooden table in late afternoon light', 'ثلاث كؤوس ماء على طاولة خشبية في ضوء آخر النهار'] },
  tasting: { focal: [50, 60], alt: ['Six unlabelled glasses set out in a row in early morning light', 'ست كؤوس بلا أسماء مصطفّة في ضوء الصباح الباكر'] },
  bottles: { focal: [50, 55], alt: ['The six Gluon Springs bottles standing in a row', 'زجاجات ينابيع غلوون الست مصطفّة'] },
  map: { focal: [50, 50], alt: ['Contour map of the valley with the source walk marked in four stops', 'خريطة كنتورية للوادي مع مسار المصدر ومحطاته الأربع'] },
  'first-snow': { alt: ['First Snow, a slim bottle with a sky-blue label', 'أول الثلج، زجاجة نحيلة بملصق أزرق سماوي'] },
  'valley-still': { alt: ['Valley Still, a slim bottle with a lake-green label', 'مياه الوادي الساكنة، زجاجة نحيلة بملصق أخضر مزرق'] },
  'hill-sparkling': { alt: ['Hill Sparkling, a sloping bottle with a pine-green label', 'مياه التل الفوارة، زجاجة منحدرة بملصق صنوبري'] },
  'ridge-sparkling': { alt: ['Ridge Sparkling, a sloping bottle with a moss-green label', 'مياه القمة الفوارة، زجاجة منحدرة بملصق طحلبي'] },
  'old-seam': { alt: ['Old Seam, a broad bottle with a plum label', 'العرق القديم، زجاجة عريضة بملصق برقوقي'] },
  'deep-source': { alt: ['Deep Source, a broad bottle with a rust-red label', 'المنبع العميق، زجاجة عريضة بملصق صدئي'] }
};

const minerals = (/** @type {number[]} */ ...v) => Object.fromEntries(['calcium', 'magnesium', 'sodium', 'potassium', 'bicarbonate', 'sulfate', 'chloride', 'nitrate', 'fluoride', 'silica'].map((name, i) => [name, v[i]]));

export const products = [
  {
    slug: 'first-snow', range: 'still', colour: 'sky', featured: true, sourceDepth: 12, servingTemperature: 8, tds: 52, ph: 7.1,
    minerals: minerals(11, 2.1, 2.4, 0.5, 41, 5.2, 1.6, 0.8, 0.05, 8),
    sizes: [{ litres: 0.5, packOf: 12 }, { litres: 0.75, packOf: 6 }],
    internalNotes: 'Short season: bottled March to June only. Check stock before promising it to restaurants.',
    title: ['First Snow', 'أول الثلج'],
    summary: ['Snowmelt from the top spring. The lightest water we bottle, and gone by July.', 'ماء الثلج الذائب من النبع الأعلى. أخفّ مياهنا، وتنفد قبل يوليو.'],
    pairsWith: ['Green tea, white fish, very good bread', 'الشاي الأخضر والسمك الأبيض والخبز الجيد'],
    description: [
      `When the snow on the north face starts to go, the top spring wakes up. The water has spent a few months in the ground, not decades, so it has picked up almost nothing: 52 milligrams of minerals in a whole litre.
      It tastes of very little, and that is the point. Tea makers ask for it by name.`,
      `حين يبدأ ثلج الواجهة الشمالية بالذوبان، يستيقظ النبع الأعلى. لم تمضِ هذه المياه في الأرض سوى أشهر قليلة، لا عقوداً، ولذلك لم تحمل معها شيئاً يُذكر: 52 مليغراماً من المعادن في اللتر كله.
      مذاقها خفيف جداً، وهذا هو المقصود. يطلبها صانعو الشاي بالاسم.`
    ]
  },
  {
    slug: 'valley-still', range: 'still', colour: 'lake', featured: true, sourceDepth: 60, servingTemperature: 12, tds: 174, ph: 7.6,
    minerals: minerals(42, 9, 6.5, 1.1, 160, 15, 6, 2.1, 0.1, 12),
    sizes: [{ litres: 0.33, packOf: 24 }, { litres: 0.75, packOf: 12 }, { litres: 1.5, packOf: 6 }],
    internalNotes: 'Best seller. The 1.5 L moves to the lighter bottle in February.',
    title: ['Valley Still', 'مياه الوادي الساكنة'],
    summary: ['The everyday water: soft, even, and the first one we ever bottled.', 'مياه كل يوم: ناعمة ومتوازنة، وأول ما عبّأناه.'],
    pairsWith: ['Everything on a weekday table', 'كل ما على مائدة أيام الأسبوع'],
    description: [
      `This is the spring the village drank from before there was a company. It comes up through sandstone at a steady eleven degrees, summer and winter.
      Calcium and magnesium are both modest, so it goes with food without joining the conversation.`,
      `هذا هو النبع الذي شربت منه القرية قبل أن تكون هناك شركة. يصعد عبر الحجر الرملي بحرارة ثابتة تبلغ إحدى عشرة درجة، صيفاً وشتاءً.
      الكالسيوم والمغنيسيوم فيه معتدلان، فيرافق الطعام دون أن يطغى عليه.`
    ]
  },
  {
    slug: 'hill-sparkling', range: 'sparkling', colour: 'pine', featured: true, sourceDepth: 95, servingTemperature: 7, tds: 234, ph: 5.4,
    minerals: minerals(58, 12, 9, 1.4, 220, 19, 10, 2, 0.1, 13),
    sizes: [{ litres: 0.33, packOf: 24 }, { litres: 0.75, packOf: 12 }],
    title: ['Hill Sparkling', 'مياه التل الفوارة'],
    summary: ['A fine, quiet sparkle that lasts to the end of the glass.', 'فوران ناعم وهادئ يدوم حتى آخر الكأس.'],
    pairsWith: ['Salads, soft cheese, long lunches', 'السلطات والجبن الطري والغداء الطويل'],
    description: [
      `We add the gas slowly and cold, over several hours. The bubbles stay small, and the water still tastes like water.
      If you usually find sparkling water too much, start here.`,
      `نضيف الغاز ببطء وعلى البارد خلال ساعات عدة، فتبقى الفقاعات صغيرة ويبقى مذاق الماء ماءً.
      إذا كنت تجد المياه الفوارة قوية عادةً، فابدأ من هنا.`
    ]
  },
  {
    slug: 'ridge-sparkling', range: 'sparkling', colour: 'moss', sourceDepth: 130, servingTemperature: 5, tds: 399, ph: 5.6,
    minerals: minerals(96, 22, 18, 2.1, 372, 42, 15, 1.8, 0.2, 16),
    sizes: [{ litres: 0.25, packOf: 24 }, { litres: 0.75, packOf: 12 }],
    title: ['Ridge Sparkling', 'مياه القمة الفوارة'],
    summary: ['Lively and bright, with enough calcium to stand up to a grill.', 'نشيطة ومنعشة، وفيها من الكالسيوم ما يجاري أطباق الشواء.'],
    pairsWith: ['Grilled meat, fried food, lemon', 'المشاوي والمقليات والليمون'],
    description: [
      `Ridge is the one bartenders buy. The bubbles are bigger, there are more of them, and the limestone gives it a clean, slightly chalky finish.
      Serve it cold and open it at the table.`,
      `هذه هي المياه التي يشتريها أصحاب المقاهي. فقاعاتها أكبر وأكثر، ويمنحها الحجر الجيري نهاية نظيفة فيها لمسة طباشيرية.
      قدّمها باردة وافتحها على المائدة.`
    ]
  },
  {
    slug: 'old-seam', range: 'mineral-rich', colour: 'plum', sourceDepth: 240, servingTemperature: 13, tds: 751, ph: 7,
    minerals: minerals(168, 51, 29, 3.1, 610, 148, 28, 1.2, 0.4, 18),
    sizes: [{ litres: 0.75, packOf: 6 }],
    internalNotes: 'New since 2024. Still explaining it to shops: suggest tasting it next to Valley Still.',
    title: ['Old Seam', 'العرق القديم'],
    summary: ['Rounded and savoury. A halfway house between the valley and the deep.', 'ممتلئة وغنية. محطة في منتصف الطريق بين الوادي والأعماق.'],
    pairsWith: ['Roast vegetables, lentils, mushrooms', 'الخضار المشوية والعدس والفطر'],
    description: [
      `In 2021 a survey drill met water we did not expect, in a thin band of dolomite at 240 metres. It took three years of testing before we were happy to put it in a bottle.
      Magnesium gives it a savoury edge. People who say all water tastes the same tend to change their mind here.`,
      `في عام 2021 صادف حفر استكشافي ماءً لم نتوقعه، في طبقة رقيقة من الدولوميت على عمق 240 متراً. واحتجنا إلى ثلاث سنوات من الاختبارات قبل أن نرضى بتعبئته.
      يمنحها المغنيسيوم مذاقاً غنياً. ومن يقول إن للماء كله المذاق نفسه يغيّر رأيه عادةً هنا.`
    ]
  },
  {
    slug: 'deep-source', range: 'mineral-rich', colour: 'rust', featured: true, sourceDepth: 410, servingTemperature: 14, tds: 1320, ph: 6.8,
    minerals: minerals(310, 84, 47, 4.6, 1080, 270, 41, 0.9, 0.6, 21),
    sizes: [{ litres: 0.75, packOf: 6 }, { litres: 1, packOf: 6 }],
    title: ['Deep Source', 'المنبع العميق'],
    summary: ['Forty years underground, and it tastes like it. Our fullest water.', 'أربعون عاماً تحت الأرض، ومذاقها يقول ذلك. أغنى مياهنا.'],
    pairsWith: ['Slow-cooked lamb, aged cheese, dark chocolate', 'لحم الضأن المطهو ببطء والجبن المعتّق والشوكولاتة الداكنة'],
    description: [
      `The rain that became this water fell before most of our team was born. It has worked its way through 410 metres of rock and kept something from every layer.
      Serve it cool, not cold: chilling hides most of what makes it interesting.`,
      `المطر الذي صار هذا الماء هطل قبل أن يولد معظم أفراد فريقنا. شقّ طريقه عبر 410 أمتار من الصخر، واحتفظ بشيء من كل طبقة.
      قدّمها معتدلة لا مثلّجة، فالتبريد الشديد يخفي معظم ما يميزها.`
    ]
  }
];

export const authors = {
  lina: { name: ['Lina Haddad', 'لينا حداد'], role: ['Hydrogeologist', 'عالمة مياه جوفية'], bio: ['Lina has mapped the rock under the valley since 2009, and can usually be found up a hill with a hammer.', 'ترسم لينا خرائط الصخور تحت الوادي منذ عام 2009، وغالباً ما تجدها على تلٍّ ومعها مطرقة.'] },
  omar: { name: ['Omar Sayegh', 'عمر صايغ'], role: ['Head of bottling', 'مدير التعبئة'], bio: ['Omar started on the night shift in 1998. He still opens the hall himself on Mondays.', 'بدأ عمر في الوردية الليلية عام 1998، وما زال يفتح القاعة بنفسه كل يوم اثنين.'] },
  mira: { name: ['Mira Conti', 'ميرا كونتي'], role: ['Water taster', 'متذوقة مياه'], bio: ['Mira trained as a cook, then discovered that nobody was paying attention to what was in the glass.', 'درست ميرا الطبخ، ثم اكتشفت أن لا أحد ينتبه إلى ما في الكأس.'] }
};
