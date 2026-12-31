import type { RegistryBackend } from './backend-policy';

export type LandingLanguage = 'zh' | 'en';

const APP_STORE_URL = 'https://apps.apple.com/app/id6759597015';
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.p697.clawket';

const TEXT = {
  zh: {
    title: '连上 Clawket',
    assistant: '连上你的助手',
    computer: '连上你的电脑',
    open: '打开 Clawket',
    code: '或者在 Clawket 里输入',
    copy: '复制',
    copied: '已复制',
    install: '还没装？',
    browser: '点右上角，选「在浏览器打开」',
    partialTitle: '这个链接不完整',
    partial: '在 Clawket 里输入那六位码，也能连上。',
    expired: '这个链接过期了',
    used: '这个链接用过了',
    again: '对你的助手再说一次：',
    request: '帮我连上 Clawket',
  },
  en: {
    title: 'Connect Clawket',
    assistant: 'Connect your assistant',
    computer: 'Connect your computer',
    open: 'Open Clawket',
    code: 'Or enter this in Clawket',
    copy: 'Copy',
    copied: 'Copied',
    install: 'Don’t have it yet?',
    browser: 'Tap the corner menu and choose Open in Browser',
    partialTitle: 'This link is incomplete',
    partial: 'You can still connect by entering the six-character code in Clawket.',
    expired: 'This link has expired',
    used: 'This link has already been used',
    again: 'Tell your assistant again:',
    request: 'Help me connect Clawket',
  },
} as const;

/** The first language the browser asks for that this page speaks. */
export function landingLanguage(header: string | null): LandingLanguage {
  const asked = (header ?? '').split(',').map((item, order) => {
    const [tag, ...parameters] = item.trim().toLowerCase().split(';');
    const quality = Number(parameters.find(parameter => parameter.trim().startsWith('q='))?.trim().slice(2) ?? 1);
    return { language: tag.trim().split('-')[0], quality: Number.isFinite(quality) ? quality : 0, order };
  }).sort((left, right) => right.quality - left.quality || left.order - right.order);
  return asked.find(item => item.quality > 0 && (item.language === 'zh' || item.language === 'en'))?.language === 'zh' ? 'zh' : 'en';
}

/**
 * The link's secret and code stay in the URL fragment, which browsers never
 * send: this page reads them on the phone, and nothing here may put them in a
 * request, a log or storage.
 */
export function renderInvitationPage(language: LandingLanguage, input: {
  backend: RegistryBackend;
  sessionId: string;
  displayName: string | null;
  remainingMs: number;
  serverUrl: string;
}): string {
  const text = TEXT[language];
  const heading = input.backend === 'openclaw' || input.backend === 'hermes' ? text.assistant : text.computer;
  const values = scriptJson({
    server: input.serverUrl, session: input.sessionId, left: Math.max(0, input.remainingMs), copied: text.copied,
    partialTitle: text.partialTitle, partial: text.partial,
  });
  return page(language, `<main id="go">${CAT}<h1 id="heading">${heading}</h1>${
    input.displayName ? `<p class="sub" id="sub">${escapeHtml(input.displayName)}</p>` : '<p class="sub" id="sub" hidden></p>'
  }<a class="primary" id="open" href="clawket://">${text.open}</a><p class="hint" id="browser" hidden>${text.browser}</p>`
    + `<section class="card" id="codeCard" hidden><p>${text.code}</p><div><strong id="code"></strong><button type="button" data-copy="code">${text.copy}</button></div></section>`
    + `<footer><p>${text.install}</p><nav><a href="${APP_STORE_URL}">App Store</a><a href="${GOOGLE_PLAY_URL}">Google Play</a></nav></footer></main>`
    + endedMain(language, 'expired', true),
  `const v=${values},$=i=>document.getElementById(i);`
    + `const p=new URLSearchParams(location.hash.slice(1)),key=p.get('k')||'',code=p.get('c')||'';`
    + `if(key)$('open').href='clawket://pair?'+new URLSearchParams({server:v.server,session:v.session,key});`
    + `else{$('heading').textContent=v.partialTitle;$('sub').textContent=v.partial;$('sub').hidden=false}`
    + `if(code){$('code').textContent=/^[A-Z0-9]{6}$/i.test(code)?code.slice(0,3)+' '+code.slice(3):code;$('codeCard').hidden=false}`
    + `if(/MicroMessenger|QQ\\//.test(navigator.userAgent))$('browser').hidden=false;`
    // Measured from when the page was made, so a wrong phone clock cannot end it early.
    + `const from=Date.now(),check=()=>{if(Date.now()-from>=v.left){$('go').hidden=true;$('over').hidden=false}};`
    + `setTimeout(check,v.left+50);document.addEventListener('visibilitychange',check);`
    + copyScript(`t.dataset.copy==='code'?code:$(t.dataset.copy).textContent`, 'v.copied'));
}

export function renderEndedPage(language: LandingLanguage, why: 'expired' | 'used'): string {
  return page(language, endedMain(language, why, false),
    `const $=i=>document.getElementById(i);${copyScript('$(t.dataset.copy).textContent', scriptJson(TEXT[language].copied))}`);
}

function endedMain(language: LandingLanguage, why: 'expired' | 'used', hidden: boolean): string {
  const text = TEXT[language];
  return `<main id="over"${hidden ? ' hidden' : ''}>${CAT}<h1>${text[why]}</h1><p class="sub">${text.again}</p>`
    + `<section class="card"><blockquote id="request">${text.request}</blockquote></section>`
    + `<button class="primary" type="button" data-copy="request">${text.copy}</button></main>`;
}

function copyScript(value: string, copied: string): string {
  return `document.addEventListener('click',async e=>{const t=e.target.closest('[data-copy]');if(!t)return;`
    + `try{await navigator.clipboard.writeText(${value});const was=t.textContent;t.textContent=${copied};`
    + `setTimeout(()=>{t.textContent=was},1600)}catch{const r=document.createRange();r.selectNodeContents($(t.dataset.copy));`
    + `const s=getSelection();s.removeAllRanges();s.addRange(r)}});`;
}

function page(language: LandingLanguage, body: string, script: string): string {
  return `<!doctype html><html lang="${language === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">`
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex">'
    + '<meta name="format-detection" content="telephone=no">'
    + '<meta name="theme-color" content="#F4F4F3" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#111112" media="(prefers-color-scheme:dark)">'
    + `<title>${TEXT[language].title}</title><style>${CSS}</style></head><body>${body}<script>(()=>{${script}})();</script></body></html>`;
}

/** JSON inside a script element must not be able to close it. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character);
}

/** The App's own cat, from `apps/mobile/src/brand/companion.json`. */
const CAT = '<svg viewBox="0 0 94 88" aria-hidden="true"><g fill="currentColor">'
  + '<path transform="rotate(-13 22.09 29.48)" d="M12.95 7.92H14.48A20.3 34.5 0 0 1 34.78 42.42V45.87A3.05 5.17 0 0 1 31.73 51.04H14.48A5.08 8.62 0 0 1 9.4 42.42V13.96A3.55 6.04 0 0 1 12.95 7.92Z"/>'
  + '<path transform="rotate(13 71.91 32.12)" d="M79.52 13.2H81.05A3.55 5.3 0 0 1 84.6 18.5V43.47A5.08 7.57 0 0 1 79.52 51.04H62.27A3.05 4.54 0 0 1 59.22 46.5V43.47A20.3 30.27 0 0 1 79.52 13.2Z"/>'
  + '<path d="M41.34 22H52.66A34.76 26.87 0 0 1 87.42 48.87V59.49A32.34 24.99 0 0 1 55.08 84.48H38.92A32.34 24.99 0 0 1 6.58 59.49V48.87A34.76 26.87 0 0 1 41.34 22Z"/></g>'
  + '<g fill="var(--desk)"><rect x="24.44" y="39.6" width="11.73" height="20.24" rx="5.87"/><rect x="57.83" y="39.6" width="11.73" height="20.24" rx="5.87"/></g></svg>';

/** Colours, type and radii are the App's (`apps/mobile/src/theme`). */
const CSS = ':root{color-scheme:light dark;--desk:#F4F4F3;--card:#FFF;--fill:#E9E9E8;--ink:#171718;--soft:#616164;--on:#FFF}'
  + '@media(prefers-color-scheme:dark){:root{--desk:#111112;--card:#252526;--fill:#29292B;--ink:#F7F7F6;--soft:#B1B1B4;--on:#151515}}'
  + '*{box-sizing:border-box;margin:0;-webkit-tap-highlight-color:transparent}[hidden]{display:none!important}'
  + 'body{display:flex;justify-content:center;background:var(--desk);color:var(--ink);'
  + 'font:400 17px/24px -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",Roboto,"Noto Sans SC",sans-serif;-webkit-text-size-adjust:100%}'
  + 'main{width:100%;max-width:420px;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;'
  + 'padding:calc(env(safe-area-inset-top) + clamp(32px,13vh,120px)) 16px calc(env(safe-area-inset-bottom) + 24px)}'
  + 'svg{width:84px;align-self:center;margin-bottom:24px}'
  + 'h1{font-size:28px;line-height:34px;font-weight:600;text-align:center;text-wrap:balance}'
  + '.sub{margin-top:8px;color:var(--soft);text-align:center;overflow-wrap:anywhere;text-wrap:balance}'
  + 'button,a{font:inherit;color:inherit;border:0;background:none;text-decoration:none;cursor:pointer;touch-action:manipulation;transition:transform .12s ease-out}'
  + 'button:active,a:active{transform:scale(.98)}:focus-visible{outline:2px solid var(--ink);outline-offset:3px}'
  + '.primary{display:flex;align-items:center;justify-content:center;min-height:52px;margin-top:32px;padding:0 20px;border-radius:26px;background:var(--ink);color:var(--on);font-weight:600}'
  + '.hint{margin-top:12px;font-size:15px;line-height:20px;color:var(--soft);text-align:center}'
  + '.card{margin-top:12px;padding:16px;border-radius:22px;background:var(--card)}.card p{font-size:15px;line-height:20px;color:var(--soft)}'
  + '.card div{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap}'
  + '.card strong{font-size:28px;line-height:34px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.04em;user-select:all;-webkit-user-select:all}'
  + '.card button{min-height:44px;padding:0 4px;font-weight:600}.card+.primary{margin-top:20px}h1+.sub+.card{margin-top:24px}'
  + 'blockquote{text-align:center;user-select:all;-webkit-user-select:all}'
  + 'footer{margin-top:auto;padding-top:32px;text-align:center}footer p{font-size:15px;line-height:20px;color:var(--soft)}'
  + 'nav{display:flex;gap:12px;margin-top:12px}nav a{flex:1;display:flex;align-items:center;justify-content:center;min-height:44px;border-radius:22px;background:var(--fill);font-size:15px;font-weight:600}'
  + '@media(prefers-reduced-motion:reduce){button,a{transition:none}button:active,a:active{transform:none;opacity:.8}}';
