// Written examples of what Agents answer, in many languages. None comes from a real conversation.

/** Longer replies with the marks that are easily left visible. */
export const marks = [
  `**都理好了。**一共改了三处，重点在**「菜单」**和**“营业时间”**两块，*别的没动。*~~轮播先留着。~~已经拿掉。

说明在https://example.com/guide。看完再定，旧版在（https://example.com/old）里，**https://example.com/new**。是新的。
第二行另起，***这句又粗又斜。***接着写，超过**100%**的部分标出来，**\`menu.json\`**里也改了👍**放心。**

## 还差什么

1. **照片：**门口那张偏暗
   - 晨光那张可以用
   - 院子那张要重拍

   先用晨光的顶上，**不影响上线。**改完告诉你。

   \`\`\`bash
   open photos/door-morning.jpg
   \`\`\`
2. **文案。**等你看一眼

- [x] 价格右对齐
- [ ] 周一休息写明白

### 每页多快

| 页面 | 改之前 | 改之后 | 说明 |
| --- | ---: | ---: | --- |
| 首页 | 2.8 秒 | **0.9 秒** | 去掉轮播<br>图片压小 |
| 菜单 | 1.9 秒 | 0.7 秒 | \`a \\| b\` 两栏，**手冲。**在左 |
| 到店路线 | 1.2 秒 | 0.6 秒 | 地图晚一点再出来，先给文字地址和停车位置 |`,
  `改动在 [Home.tsx](/Users/demo/My Shop/src/Home.tsx:42) 和 \`src/**/*.ts\`，通配写成 src/**/*.ts 和 test/**/*.js 也行，大约 5~10 分钟，3~4 个文件。

> **市集那行。**要不要加？
> 周末两天，十点到五点。

\`\`\`ts
export const hours = { mon: null, tue: ['10:00', '18:00'], wed: ['10:00', '18:00'], note: '**这里的星号不动**' };
\`\`\`

\`\`\`md
写说明时这样贴代码：
\`\`\`bash
npm run dev
\`\`\`
就好。
\`\`\`

上面
---
下面，按 <kbd>⌘</kbd> <kbd>K</kbd> 搜索，水是 H<sub>2</sub>O，占位写成 <你的名字>，\\*这个星号是故意的\\*。

<details>
<summary>更多细节</summary>

单价 $5 到 $12，公式 \\(E=mc^2\\) 照原样放着。

</details>`,
];

/** Short replies and parts of replies. */
export const short = [
  '**已经装好。**商店版还在，两个不会互相覆盖。',
  '用**“引号”**包着的词，和**《书名》**一样处理。',
  '在**「设置」**里点*「同步」*，等它转完。',
  '***全都。***后面还有一句，***再来。***',
  '~~删掉。~~后面留着，~~这个也~~不要了。',
  '前**(a)**后，**（注意）**后面，**“好”**。',
  '**粗*斜。*粗**后，~~**删粗。**~~后，**一。**二**三。**四。',
  '看**`code`，好**后，**`x.ts`**后，用 `a_b*c` 就行。',
  '前**[文档](https://example.com/a)**后，再看[说明](https://example.com/b_c_d)。',
  '𠮷**“好”**𠮷，**好🎉**后🎉**好。**后，👨‍👩‍👧**一家。**',
  'Done. **The build passes** and *nothing else* changed.',
  'I fixed `login()` in **src/auth.ts** — it now returns `null`, not `undefined`.',
  'It takes 5 * 3 minutes, or 2 ** 4 in Python, and a_b_c stays a name.',
  'Use ***both*** at once, __this too__, and _one more_.',
  '1. First, **stop** the server\n2. Then run `npm ci`\n3. Start it again',
  '- [x] Tests\n- [ ] **Docs**\n- [ ] ~~Changelog~~ not needed',
  '- one\n  - two **deep**\n    - three *deeper*\n- four',
  '* star list\n* with **bold** and *slanted* words\n+ plus list',
  '# Title\n\nText below it.\n\n## Second **bold** title\n\nMore.',
  '### 改了什么\n- 首页\n- **菜单：**两栏\n### 没改什么\n- 路线',
  '##标题紧挨着\n\n正文**在这。**里',
  '> Quoted **bold** line\n> and a second one with `code`\n\nBack to normal.',
  '> **一。\n> 二**三\n\n后',
  '| Name | Size |\n| --- | --- |\n| **a.ts** | 1 KB |\n| b_c.ts | `2 KB` |',
  '结果如下：\n\n| 项目 | 状态 |\n|---|:---:|\n| 首页 | **好了。**没问题 |\n| 菜单 | ~~跳过~~ |\n\n就这些。',
  '```js\nconst a = `**not bold**`;\nconst b = a * 2 ** 3;\n```\nThat is **all**.',
  '~~~\nplain ``` inside\n~~~\n\n后面**一。**句',
  '```\nunfinished *star\n```\n\n- 列表\n\n  ```sh\n  npm test\n  ```\n\n  **完。**了',
  '````md\n```js\nx\n```\n````\n\n尾巴**在。**这',
  '```md\n# 标题\n```bash\nnpm i\n```\n完\n```\n\n后面。',
  'See https://example.com/a_b_c, then (https://example.com/d).',
  '看https://example.com/b。后面**重点。**后，见www.example.com/c；完',
  '**https://example.com/new**。是新的，**看 https://example.com/b。**后面',
  '<https://example.com/x_y> 和 <mail@example.com>，发到 mail@example.com 也行。',
  '[a.ts](/Users/demo/My Shop/a.ts:12) 和 [b](./src/b_c.ts) 都改了。',
  '![门口](/Users/demo/photo_1.png) 拍好了，![远处](https://example.com/p_1.png) 是网上的。',
  '![](https://example.com/p.png)\n\n**图。**在上面',
  '[**粗链接。**](https://example.com)后，[`code`](https://example.com/c) 也能点。',
  '名字是 [草稿] 的那个，数组写 a[0]，还有 [1, 2]。',
  '按 <kbd>⌘</kbd>+<kbd>K</kbd>，<b>粗</b>，<i>斜</i>，H<sub>2</sub>O，x<sup>2</sup>。',
  '用 <code>a*b*c</code> 和 <mark>标出</mark>，<s>不要</s>，<u>下划线</u>。',
  '一行<br>两行<br/>三行<br />四行',
  '<details>\n<summary>更多</summary>\n\n**里面。**的字\n\n- 一\n- 二\n\n</details>\n\n外面。',
  '<details open>\n<summary><b>Logs</b></summary>\nLine **one**\nLine two\n</details>\n\nDone.',
  '<table>\n<tr><th>名字</th><th>大小</th></tr>\n<tr><td>a</td><td><b>1</b> KB</td></tr>\n</table>\n\n完。',
  '<div align="center">\n\n**Centered**\n\n</div>\n\n<p>段落 <em>斜</em></p>\n\n后',
  '<ul>\n<li>一</li>\n<li>二 <code>x_y</code></li>\n</ul>\n\n<ol><li>a</li><li>b</li></ol>\n\n完',
  '<h3>小标题</h3>\n\n<blockquote>引用</blockquote>\n\n<pre><code class="x">a &lt; b\n**c**\n</code></pre>\n\n完',
  'List<String> 和 <名字>，a < b，x <= y，if a <b and c> d。',
  'The type is Map<string, Array<number>> and `Set<T>`.',
  '\\*这个星号是故意的\\*，\\_这个也是\\_，路径 C:\\\\demo。',
  'AT&T 和 R&D，&lt;tag&gt; 与 &amp;，A & B。',
  '公式 \\(E=mc^2\\) 照原样，\\(x\\) 也是，\\(\\alpha_1 + \\beta\\) 完。',
  '$$\na_1*b_1*c\n$$\n\n后面**一。**句',
  '\\[\n\\sum_{i=1}^n x_i\n\\]\n\n就是它。',
  '单价 $5 到 $12，一共 $20.50，变量 $HOME 不动。',
  'The result is $x_1$ and $\\alpha$ here.',
  '第一行\n第二行**好。**后\n第三行',
  '上面\n---\n下面\n\n***\n\n再下面',
  '一段\n===\n二段',
  '3~5天，7~9天，好的~明天见~',
  '改了 src/**/*.ts、test/**/*.js、*.md 和 {a,b}/*.json。',
  '完成了！**太好了！**下次见！',
  '1) 一\n2) **二。**后\n\n10. 十\n11. 十一',
  '- 一\n\n  段落**在。**列表里\n\n- 二\n\n      code *here*\n\n- 三',
  '    indented **code**\n\n后**一。**句',
  '脚注在这[^1]，还有[^note]。\n\n[^1]: 不排版。\n[^note]: 第二条。',
  '見出し\n\n**これは「重要」。**次へ進みます。`npm ci` の後で*再起動*してください。',
  '**완료했습니다.** 이제 `npm test`를 실행하면 *모두* 통과합니다.\n\n- **확인(필수)**을 누르세요',
  'Fertig. **Alles läuft**, siehe *Übersicht* in `README.md`.',
  "C'est fait : **trois fichiers** modifiés, *aucune* erreur.",
  'Listo. **Todo funciona** y *nada más* cambió. ¿Lo publico?',
  'Fatto. **Tre file** aggiornati e `config.json` *invariato*.',
  'Pronto. **Três arquivos** alterados, ~~nenhum~~ um erro restante.',
  'Готово. **Три файла** изменены, *остальное* без изменений.',
  'Tamam. **Üç dosya** değişti, *gerisi* aynı.',
  'Xong. **Ba tệp** đã sửa, *phần còn lại* giữ nguyên.',
  'เสร็จแล้ว **แก้สามไฟล์** ส่วน *ที่เหลือ* เหมือนเดิม',
  'हो गया। **तीन फ़ाइलें** बदलीं, *बाकी* वही है।',
  'تم. **ثلاثة ملفات** تغيّرت، و*الباقي* كما هو، انظر `app.ts`.',
  '（**一。**）二「**三。**」四',
  '**a**, **b** and **c**: *d*; _e_!',
  '**Note:** see *this*.\n**Second:** and `that`.',
  '改好了：`a`、`b`、`c`。**`d`**，*`e`*。',
  '**第一段没有\n第二行才结束。**后面',
  '“**引。**”‘*用*’——**破折——**后……**省略……**后',
  '数字 **1.5** 倍，**-20%**，**+3**，**#12** 号，**@你**。',
  '100% **完成(3).**后面，**[1]**，**{x}**，**a/b**。',
  '- **一：**说明\n- **二**：说明\n- *三*、说明\n- `四`：说明',
  '``a ` b`` 是双反引号，` `` ` 也行。',
  'Ends with code `x`',
  'Ends with **bold**',
  'Ends with a list\n- **a**\n- `b`',
  '一二三四五六七八九十，没有任何记号的一句话。',
  'emoji 👍🏽 与 **👍🏽 粗** 与 *🇨🇳* 完',
];

/** 200 replies: the short ones, and each of them followed by another. */
export const replies: string[] = [
  ...marks,
  ...short,
  ...Array.from({ length: 200 - marks.length - short.length }, (_, i) =>
    `${short[i % short.length]}\n\n${short[(i * 37 + 11) % short.length]}`),
];
