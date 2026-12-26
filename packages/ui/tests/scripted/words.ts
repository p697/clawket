// Everything a person or an Agent says in the scenes. All of it is invented: a small cafe, a trip, some birds.
// The Chinese texts are the ones the look of the 4.0 clients was approved with.

export type SceneLanguage = 'en' | 'zh-Hans' | 'ar' | 'th' | 'de';
type PlaceName = 'cafe' | 'trip' | 'read' | 'bird' | 'aide' | 'keeper';
export type ItemName =
  | 'home' | 'route' | 'deploy' | 'map' | 'notes' | 'week' | 'logo' | 'pack' | 'main' | 'group' | 'cron' | 'birds' | 'poem';

export interface Words {
  places: Record<PlaceName, string>;
  /** Title and line. */
  items: Record<ItemName, readonly [title: string, line: string]>;
  /** The conversation `home`: what you said and what came back, three times. */
  home: readonly (readonly [me: string, reply: string])[];
  /** In the group: who asked and what, who answered and what. */
  group: readonly [string, string, string, string];
  /** What the scripted Agent answers to anything you send. */
  answer: string;
}

export const WORDS: Record<SceneLanguage, Words> = {
  en: {
    places: { cafe: 'Hillside Cafe', trip: 'Island Trip', read: 'Reading Notes', bird: 'Bird Map', aide: 'Juniper', keeper: 'Shopkeeper' },
    items: {
      home: ['The home page is slow and the menu is hard to find', 'The home page is done. Should I add a line about the market?'],
      route: ['Find a calmer route for the third day', 'The east coast and the mountain road each have a price. Pick one'],
      deploy: ['Put the new menu online', 'Wants to run the publish command'],
      map: ['The birds overlap on the map', 'The map service is out of quota. It needs another key to go on'],
      notes: ['Sort my excerpts from West with the Night', 'Sorting them by chapter'],
      week: ['What to cook next week', 'Five days are planned, Wednesday is for eating out'],
      logo: ['A more handwritten type for the sign', 'Three directions are in the design folder'],
      pack: ['Write a packing list', 'Rain gear and mosquito spray are listed separately'],
      main: ['Main conversation', 'I will remind you at eight to pick up the beans'],
      group: ['#shop', 'Saturday is settled: Ash opens, Hazel closes'],
      cron: ['Check the weather before opening', 'Showers today. Put the umbrella stand outside'],
      birds: ['Which bird is in this picture', 'Most likely a red-billed blue magpie. Look at the tail'],
      poem: ['Where is this line from', 'Wang Wei, In the Mountains'],
    },
    home: [
      ['Guests say the page is slow and nobody finds the menu', 'I measured it. Six large pictures in the carousel add up to 11 MB, and the menu sits on the third screen.\n\nI would drop the carousel and move opening hours and menu to the top. Is that all right?'],
      ['Yes', 'Good, starting now.'],
      ['Align the prices and use the picture of the door', 'All three things are done. The page now opens in 0.9 seconds instead of 2.8, and the opening hours are on the first screen.'],
    ],
    group: ['Hazel', 'Who can open on Saturday? I have a class in the afternoon', 'Ash', 'I can open'],
    answer: 'Added below the opening hours. It disappears by itself on Sunday evening, so you do not have to think of it.',
  },
  'zh-Hans': {
    places: { cafe: '山脚咖啡', trip: '环岛手账', read: '读书笔记', bird: '观鸟地图', aide: '小满', keeper: '店里管家' },
    items: {
      home: ['首页太慢，菜单也不好找', '要不要在营业时间下面加一行周末市集的消息？'],
      route: ['给第三天换一条不赶的路线', '东线和山线各有取舍，等你选一条'],
      deploy: ['把新菜单放上线', '想运行发布命令'],
      map: ['地图上的鸟点重叠在一起', '地图服务的额度用完了，换一把钥匙才能继续'],
      notes: ['整理《夜航西飞》的摘抄', '正在按章节归类'],
      week: ['下周的晚饭怎么安排', '排了五天，周三留给外面吃'],
      logo: ['招牌字体换一个更手写的', '三个方向都放进 design 文件夹了'],
      pack: ['列一张行李清单', '雨具和驱蚊液单独标出来了'],
      main: ['主对话', '明早八点提醒你收豆子，已经记下了'],
      group: ['#店里', '周六的班排好了，阿树早班，小禾晚班'],
      cron: ['每天开门前看天气', '今天有阵雨，门口的伞架要搬出来'],
      birds: ['认一下这张照片里的鸟', '应该是红嘴蓝鹊，尾羽很长'],
      poem: ['帮我记住这句诗的出处', '出自王维《山中》'],
    },
    home: [
      ['客人都说首页打开太慢，菜单也找不到', '我量了一下，主要是轮播的六张大图，加起来 11 MB。菜单藏在第三屏，手机上要翻两次才看得到。\n\n打算去掉轮播，把营业时间和菜单提到最上面。可以吗？'],
      ['可以', '好，动手了。'],
      ['价格记得右对齐，照片用门口那张', '三处都改好了。首页从 2.8 秒降到 0.9 秒，营业时间在第一屏就能看到。'],
    ],
    group: ['小禾', '周六谁能来早班？我下午有课', '阿树', '我可以早班'],
    answer: '加好了，放在营业时间下面，一行小字。周日晚上会自动撤掉，不用你惦记。',
  },
  ar: {
    places: { cafe: 'مقهى سفح الجبل', trip: 'رحلة الجزيرة', read: 'ملاحظات القراءة', bird: 'خريطة الطيور', aide: 'ياسمين', keeper: 'مدير المتجر' },
    items: {
      home: ['الصفحة الرئيسية بطيئة ويصعب العثور على القائمة', 'انتهت الصفحة الرئيسية. هل أضيف سطرًا عن السوق؟'],
      route: ['ابحث عن طريق أهدأ لليوم الثالث', 'لكل من الساحل الشرقي وطريق الجبل ميزة، اختر واحدًا'],
      deploy: ['انشر القائمة الجديدة', 'يريد تشغيل أمر النشر'],
      map: ['الطيور متداخلة على الخريطة', 'نفدت حصة خدمة الخرائط، ويلزم مفتاح آخر للمتابعة'],
      notes: ['رتّب مقتطفاتي من كتاب West with the Night', 'يرتبها حسب الفصول'],
      week: ['ماذا نطبخ الأسبوع القادم', 'خُططت خمسة أيام، والأربعاء للأكل خارج البيت'],
      logo: ['خط أقرب إلى الكتابة اليدوية للافتة', 'ثلاثة اتجاهات في مجلد design'],
      pack: ['اكتب قائمة بالأمتعة', 'أدوات المطر وطارد البعوض في قسم منفصل'],
      main: ['المحادثة الرئيسية', 'سأذكّرك في الثامنة صباحًا باستلام البن'],
      group: ['#المتجر', 'اكتمل جدول السبت: سامر صباحًا وليلى مساءً'],
      cron: ['تحقق من الطقس قبل الافتتاح', 'أمطار اليوم، أخرج حامل المظلات'],
      birds: ['أي طائر في هذه الصورة', 'على الأرجح عقعق أزرق أحمر المنقار، انظر إلى الذيل'],
      poem: ['من أين هذا البيت', 'وانغ وي، «في الجبال»'],
    },
    home: [
      ['يقول الزوار إن الصفحة بطيئة ولا أحد يجد القائمة', 'قست ذلك: ست صور كبيرة يبلغ مجموعها 11 MB، والقائمة في الشاشة الثالثة.\n\nأقترح حذف الصور المتحركة ووضع ساعات العمل والقائمة في الأعلى. هل هذا مناسب؟'],
      ['نعم', 'حسنًا، بدأت.'],
      ['اجعل الأسعار بمحاذاة واحدة واستخدم صورة الباب', 'انتهت الأمور الثلاثة. تفتح الصفحة الآن خلال 0.9 ثانية بدلًا من 2.8، وساعات العمل في الشاشة الأولى.'],
    ],
    group: ['ليلى', 'من يستطيع الافتتاح يوم السبت؟ لدي درس بعد الظهر', 'سامر', 'أنا أستطيع'],
    answer: 'أضفته تحت ساعات العمل، وسيختفي تلقائيًا مساء الأحد.',
  },
  th: {
    places: { cafe: 'กาแฟเชิงเขา', trip: 'ทริปรอบเกาะ', read: 'บันทึกการอ่าน', bird: 'แผนที่ดูนก', aide: 'น้ำฝน', keeper: 'ผู้ดูแลร้าน' },
    items: {
      home: ['หน้าแรกช้าและหาเมนูไม่เจอ', 'หน้าแรกเสร็จแล้ว จะเพิ่มเรื่องตลาดนัดด้วยไหม'],
      route: ['หาเส้นทางวันที่สามที่ไม่ต้องรีบ', 'ทางฝั่งตะวันออกกับทางภูเขามีข้อดีต่างกัน เลือกหนึ่งทาง'],
      deploy: ['นำเมนูใหม่ขึ้นเว็บ', 'ต้องการรันคำสั่งเผยแพร่'],
      map: ['จุดนกซ้อนกันบนแผนที่', 'โควตาของบริการแผนที่หมดแล้ว ต้องใช้กุญแจใหม่จึงจะทำต่อได้'],
      notes: ['จัดข้อความที่คัดไว้จากหนังสือ', 'กำลังจัดตามบท'],
      week: ['สัปดาห์หน้าทำอะไรกินดี', 'วางแผนไว้ห้าวัน วันพุธออกไปกินข้างนอก'],
      logo: ['เปลี่ยนตัวอักษรป้ายให้เหมือนเขียนมือ', 'ใส่ไว้สามแบบในโฟลเดอร์ design'],
      pack: ['เขียนรายการของที่ต้องเอาไป', 'แยกอุปกรณ์กันฝนกับยากันยุงไว้แล้ว'],
      main: ['การสนทนาหลัก', 'พรุ่งนี้แปดโมงจะเตือนให้ไปรับเมล็ดกาแฟ'],
      group: ['#ที่ร้าน', 'จัดกะวันเสาร์แล้ว ต้นอยู่เช้า ข้าวอยู่เย็น'],
      cron: ['ดูอากาศก่อนเปิดร้าน', 'วันนี้มีฝน เอาที่วางร่มออกมาด้วย'],
      birds: ['นกในภาพนี้คือนกอะไร', 'น่าจะเป็นนกขุนแผน ดูที่หางยาว ๆ'],
      poem: ['บทกวีนี้มาจากไหน', 'หวังเหว่ย ในขุนเขา'],
    },
    home: [
      ['ลูกค้าบอกว่าหน้าเว็บช้าและหาเมนูไม่เจอ', 'ลองวัดแล้ว ภาพใหญ่หกภาพรวมกัน 11 MB ส่วนเมนูอยู่หน้าจอที่สาม\n\nจะเอาภาพเลื่อนออก แล้วย้ายเวลาเปิดร้านกับเมนูขึ้นบนสุด ได้ไหม'],
      ['ได้', 'เริ่มทำแล้ว'],
      ['จัดราคาให้ตรงกันและใช้ภาพหน้าประตู', 'เสร็จทั้งสามอย่าง ตอนนี้หน้าเว็บเปิดใน 0.9 วินาที จากเดิม 2.8 และเห็นเวลาเปิดร้านตั้งแต่หน้าจอแรก'],
    ],
    group: ['ข้าว', 'วันเสาร์ใครเปิดร้านได้บ้าง ตอนบ่ายมีเรียน', 'ต้น', 'เปิดได้'],
    answer: 'เพิ่มไว้ใต้เวลาเปิดร้านแล้ว คืนวันอาทิตย์จะหายไปเอง',
  },
  de: {
    places: { cafe: 'Bergfußcafé', trip: 'Inselrundreise', read: 'Lesenotizen', bird: 'Vogelbeobachtungskarte', aide: 'Wacholder', keeper: 'Ladenverwaltung' },
    items: {
      home: ['Die Startseite ist langsam und die Speisekarte schwer zu finden', 'Die Startseite ist fertig. Soll ich die Zeile zum Wochenendmarkt ergänzen?'],
      route: ['Eine ruhigere Strecke für den dritten Tag suchen', 'Ostküste und Bergstraße haben beide Vor- und Nachteile. Such dir eine aus'],
      deploy: ['Die neue Speisekarte veröffentlichen', 'Möchte den Veröffentlichungsbefehl ausführen'],
      map: ['Die Vögel überlappen sich auf der Karte', 'Das Kontingent des Kartendienstes ist aufgebraucht. Ohne neuen Schlüssel geht es nicht weiter'],
      notes: ['Meine Buchauszüge ordnen', 'Sortiert sie nach Kapiteln'],
      week: ['Was wir nächste Woche kochen', 'Fünf Tage sind geplant, am Mittwoch gehen wir essen'],
      logo: ['Eine handschriftlichere Schrift für das Schild', 'Drei Richtungen liegen im Ordner design'],
      pack: ['Eine Packliste schreiben', 'Regensachen und Mückenschutz stehen getrennt'],
      main: ['Hauptunterhaltung', 'Ich erinnere dich morgen um acht an die Bohnen'],
      group: ['#laden', 'Samstag steht: Esche öffnet, Hasel schließt'],
      cron: ['Vor dem Öffnen das Wetter prüfen', 'Heute Schauer. Den Schirmständer nach draußen stellen'],
      birds: ['Welcher Vogel ist auf diesem Bild', 'Wahrscheinlich eine Rotschnabelkitta, siehe den Schwanz'],
      poem: ['Woher stammt diese Zeile', 'Wang Wei, In den Bergen'],
    },
    home: [
      ['Gäste sagen, die Seite sei langsam und niemand finde die Speisekarte', 'Ich habe nachgemessen: Sechs große Bilder ergeben zusammen 11 MB, und die Speisekarte steht erst auf dem dritten Bildschirm.\n\nIch würde das Karussell entfernen und Öffnungszeiten und Speisekarte ganz nach oben setzen. Einverstanden?'],
      ['Ja', 'Gut, ich fange an.'],
      ['Die Preise bitte ausrichten und das Bild der Tür nehmen', 'Alle drei Punkte sind erledigt. Die Seite öffnet in 0,9 statt 2,8 Sekunden, und die Öffnungszeiten stehen auf dem ersten Bildschirm.'],
    ],
    group: ['Hasel', 'Wer kann am Samstag öffnen? Ich habe nachmittags Unterricht', 'Esche', 'Ich kann öffnen'],
    answer: 'Steht jetzt unter den Öffnungszeiten und verschwindet am Sonntagabend von selbst.',
  },
};
