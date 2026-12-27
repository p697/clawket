import { type Item, splitInner } from '@clawket/inbox';
import { WORDS, type ItemName, type SceneLanguage } from './words';

type Answers = Record<Exclude<ItemName, 'home'> | 'mountain' | 'menu' | 'newTask' | 'noProject', string>;

/** The offline sample has no Agent. Its replies use only the example topic or the selected project. */
const answers: Record<SceneLanguage, Answers> = {
  'zh-Hans': {
    route: '第三天走东线吧。上午沿海骑到灯塔，下午留给海边，少赶两个景点。',
    mountain: '第三天走山线。上午到观景台，午饭后慢慢下山，傍晚前回到住处。',
    deploy: '先看菜单预览吧。首页可以直接点开新品，价格在右边。',
    map: '先用缓存里的鸟点做预览。缩小时，相邻的鸟点合成一个数字，放大后再分开。',
    notes: '按章节排好了。每条摘抄下面留了一行，方便补上自己的想法。',
    week: '周一做番茄炖牛肉，周二用剩下的汤煮面。周三还是出去吃。',
    logo: '我会先试第二款手写体。把笔画加粗一点，隔着马路也看得清。',
    pack: '雨衣放在背包外层，驱蚊液和防晒霜一起装进小袋，到了就能拿。',
    main: '豆子到了先核对烘焙日期，再按批次贴标签。收货时看这两项就好。',
    group: '周六早晚班之间留十五分钟交接，核对一下豆子和牛奶的余量。',
    cron: '下午还有阵雨。伞架可以一直留到打烊，入口记得铺上防滑垫。',
    birds: '可以再看一下喙和尾羽。红色的喙、长尾巴和白色尾端都符合红嘴蓝鹊的特征。',
    poem: '我会把这句和王维的《山中》记在一起，下次搜诗名就能找到。',
    menu: '说明放在菜名下面，价格仍然靠右。手机上每道菜占两行。',
    newTask: '我会先在「{project}」里做个小样，方便你确认效果。',
    noProject: '先做个小样给你看。你最想先确认哪一处？',
  },
  en: {
    route: 'Take the east coast on day three. Ride to the lighthouse in the morning and leave the afternoon free.',
    mountain: 'Take the mountain road. Visit the lookout in the morning and head back after lunch.',
    deploy: 'The menu preview opens straight from the home page. Prices stay on the right.',
    map: 'I can preview the cached bird sightings. Nearby pins merge into a count and separate as you zoom in.',
    notes: 'I grouped the excerpts by chapter and left room for a note under each one.',
    week: 'Beef stew on Monday, noodles with the broth on Tuesday and dinner out on Wednesday.',
    logo: 'Try the second handwritten sign with slightly heavier strokes for a clearer view from the street.',
    pack: 'Keep the raincoat in the outer pocket and pack the repellent with the sunscreen.',
    main: 'When the beans arrive, check the roast date and label each batch.',
    group: 'Allow fifteen minutes between shifts on Saturday to count the beans and milk.',
    cron: 'Showers are likely this afternoon too. Keep the umbrella stand out until closing.',
    birds: 'A red bill and long tail with white tips also point to a red-billed blue magpie.',
    poem: 'I’ll keep the line with Wang Wei’s In the Mountains so you can find it by title.',
    menu: 'The description fits under each dish. Prices stay aligned on the right.',
    newTask: 'I’ll put together a small preview in {project} for you to review.',
    noProject: 'I can start with a small preview. What would you like to check first?',
  },
  ar: {
    route: 'في اليوم الثالث نسلك الساحل الشرقي إلى المنارة صباحًا ونترك بعد الظهر للراحة.',
    mountain: 'نسلك طريق الجبل ونزور المطل صباحًا، ثم نعود بعد الغداء.',
    deploy: 'تفتح معاينة القائمة من الصفحة الرئيسية وتظهر الأسعار على اليمين.',
    map: 'يمكن معاينة مواقع الطيور المحفوظة. تتجمع النقاط القريبة في رقم واحد وتتفرق عند التكبير.',
    notes: 'رتبت المقتطفات حسب الفصول وتركت مساحة لملاحظاتك تحت كل مقتطف.',
    week: 'يخنة يوم الاثنين، وحساء بالشعيرية يوم الثلاثاء، وعشاء في الخارج يوم الأربعاء.',
    logo: 'أقترح الخط الثاني مع زيادة سماكة الحروف لقراءة اللافتة من الشارع.',
    pack: 'ضع معطف المطر في الجيب الخارجي وطارد البعوض مع واقي الشمس.',
    main: 'عند استلام البن راجع تاريخ التحميص وضع ملصقًا على كل دفعة.',
    group: 'لنترك ربع ساعة بين ورديتي السبت لمراجعة مخزون البن والحليب.',
    cron: 'الأمطار متوقعة بعد الظهر أيضًا. أبقِ حامل المظلات بالخارج حتى الإغلاق.',
    birds: 'المنقار الأحمر والذيل الطويل ذو الطرف الأبيض يدعمان هذا الترجيح.',
    poem: 'سأحفظ البيت مع قصيدة «في الجبال» لوانغ وي لتجده بالعنوان.',
    menu: 'يوضع الوصف تحت اسم الطبق ويبقى السعر على اليمين.',
    newTask: 'سأعدّ معاينة صغيرة في «{project}» لتراجعها.',
    noProject: 'يمكنني البدء بمعاينة صغيرة. ماذا تود أن تراجع أولًا؟',
  },
  th: {
    route: 'วันที่สามไปทางฝั่งตะวันออก แวะประภาคารตอนเช้าแล้วพักริมทะเลช่วงบ่าย',
    mountain: 'ไปทางภูเขา แวะจุดชมวิวตอนเช้า แล้วค่อยกลับหลังมื้อกลางวัน',
    deploy: 'เปิดดูตัวอย่างเมนูได้จากหน้าแรก ราคายังอยู่ชิดขวา',
    map: 'ลองใช้จุดดูนกที่บันทึกไว้ก่อน จุดใกล้กันจะรวมเป็นตัวเลขแล้วแยกออกเมื่อซูมเข้า',
    notes: 'จัดข้อความตามบทแล้ว เว้นที่ใต้แต่ละข้อความให้จดความเห็นเพิ่ม',
    week: 'วันจันทร์ทำสตูว์ วันอังคารใช้น้ำซุปทำบะหมี่ ส่วนวันพุธออกไปกินข้างนอก',
    logo: 'ลองใช้ลายมือตัวเลือกที่สอง เพิ่มความหนาให้อ่านป้ายจากฝั่งตรงข้ามได้ง่าย',
    pack: 'ใส่เสื้อกันฝนไว้ช่องนอก เก็บยากันยุงกับครีมกันแดดไว้ด้วยกัน',
    main: 'เมื่อเมล็ดกาแฟมาถึง ให้ตรวจวันคั่วและติดป้ายแยกแต่ละชุด',
    group: 'วันเสาร์เผื่อเวลาส่งกะไว้ 15 นาทีเพื่อตรวจเมล็ดกาแฟและนม',
    cron: 'ช่วงบ่ายยังมีฝน วางที่เก็บร่มด้านนอกไว้จนปิดร้านได้เลย',
    birds: 'ลองดูสีของปีกและลักษณะหางยาวเพื่อช่วยยืนยันชนิดนกอีกครั้ง',
    poem: 'จะบันทึกข้อความนี้ไว้กับบทกวีในขุนเขาของหวังเหว่ย เพื่อให้ค้นจากชื่อได้',
    menu: 'วางคำอธิบายใต้ชื่ออาหาร ราคายังอยู่ชิดขวา',
    newTask: 'จะทำตัวอย่างสั้น ๆ ใน «{project}» ให้ตรวจดูก่อน',
    noProject: 'เริ่มจากตัวอย่างเล็ก ๆ ก่อน อยากดูส่วนไหนเป็นอย่างแรก',
  },
  de: {
    route: 'Am dritten Tag geht es an der Ostküste entlang. Vormittags zum Leuchtturm, nachmittags ans Meer.',
    mountain: 'Über die Bergstraße geht es vormittags zum Aussichtspunkt und nach dem Mittagessen zurück.',
    deploy: 'Die Vorschau der Speisekarte ist auf der Startseite zu sehen. Die Preise stehen rechts.',
    map: 'Die gespeicherten Vogelsichtungen reichen für eine Vorschau. Nahe Punkte zeigen eine Zahl und trennen sich beim Vergrößern.',
    notes: 'Die Auszüge sind nach Kapiteln sortiert. Unter jedem bleibt Platz für deine Notizen.',
    week: 'Montag gibt es Eintopf, Dienstag Nudeln in der Brühe. Mittwoch gehen wir essen.',
    logo: 'Ich würde die zweite Handschrift etwas kräftiger setzen. Dann ist das Schild auch von der Straße aus lesbar.',
    pack: 'Die Regenjacke kommt ins Außenfach, das Mückenspray zur Sonnencreme.',
    main: 'Beim Empfang der Bohnen das Röstdatum prüfen und jede Charge beschriften.',
    group: 'Am Samstag bleiben zwischen den Schichten 15 Minuten, um Bohnen und Milch zu zählen.',
    cron: 'Nachmittags sind weitere Schauer möglich. Lass den Schirmständer bis Ladenschluss draußen.',
    birds: 'Auch der rote Schnabel und die langen Schwanzfedern mit weißen Spitzen sprechen für eine Rotschnabelkitta.',
    poem: 'Ich lege die Zeile zu „In den Bergen“ von Wang Wei. So findest du sie über den Titel.',
    menu: 'Die Beschreibung steht unter dem Gericht. Der Preis bleibt rechtsbündig.',
    newTask: 'Ich erstelle eine kleine Vorschau in „{project}“, damit du sie prüfen kannst.',
    noProject: 'Ich kann mit einer Vorschau anfangen. Was möchtest du zuerst prüfen?',
  },
};

export function replyTo(language: SceneLanguage) {
  const words = WORDS[language];
  const lines = answers[language];
  return (item: Item, text: string): string => {
    const id = splitInner(item.key)?.session;
    if (id === 'home') return words.answer;
    if (id === 'route' && /山|mountain|الجبل|ภูเขา|berg/i.test(text)) return lines.mountain;
    if (id && Object.hasOwn(words.items, id)) return lines[id as Exclude<ItemName, 'home'>];
    if (/菜单|菜名|menu|قائمة|เมนู|speisekarte/i.test(text)) return lines.menu;
    const { place } = item;
    if (place.kind === 'project') return lines.newTask.replace('{project}', () => place.name);
    return lines.noProject;
  };
}
