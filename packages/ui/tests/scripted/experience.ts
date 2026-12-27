import type { UiHost } from '@clawket/inbox';
import { connectHost } from '../../src/host/host';
import { NoAnswer } from '../../src/host/no-answer';
import { t } from '../../src/i18n/t';
import { launch } from '../../src/launch';
import { start } from '../../src/start';
import { replyTo } from './replies';
import { sceneOf } from './scenes';
import { scriptedSource } from './source';
import { WORDS, type SceneLanguage } from './words';
import './experience.css';

/** Only a QA phone with no saved connections, or a local file opened on its own. Nothing is persisted. */
async function tryPage(host: UiHost) {
  const standalone = host.kind === 'web' && location.protocol === 'file:';
  const phone = host.kind === 'phone' && host.prefs.demo === '1' && !host.sources.length && !host.links.length;
  if (!standalone && !phone) return launch(host);
  const language = standalone ? 'zh-Hans' : host.language;
  const locale = Object.hasOwn(WORDS, language) ? language as SceneLanguage : 'en';
  const scene = sceneOf('day', locale);
  scene.answer = replyTo(locale);
  const home = scene.convs['claude-code:home']!;
  delete home.item.opens;
  const last = home.turns.at(-1)?.reply.at(-1);
  if (last) last.text += '\n\n' + String(home.item.line);
  const deploy = scene.convs['claude-code:deploy']!;
  deploy.asks = [{
    id: 'deploy', type: 'approval', kind: 'command', title: String(deploy.item.line), detail: 'npm run preview',
    where: '/cafe', picks: ['once', 'deny'],
  }];
  delete scene.host.can.official;
  scene.host.can.models = true;
  scene.host.can.permissions = true;
  for (const seat of scene.host.agents) {
    seat.takes = { images: false, files: false };
    if (seat.id === 'codex') seat.modes = true;
  }
  // Keep the old interface, OS, clipboard, browser and actual connections out of the examples.
  const leave = () => host.send({ t: 'page', page: { name: 'connect' } });
  const isolated: UiHost = {
    ...host, language, rtl: !standalone && host.rtl, online: true, last: undefined, open: undefined,
    prefs: { demo: 'isolated' }, access: { full: true, canAdd: false, rules: [] }, links: [], sources: [],
    linkService: undefined,
    can: { ...host.can, scan: false, camera: false, library: false, voice: false, paste: false, files: false,
      classic: false, share: false, favorites: false, poster: false, preview: false, save: false, pages: [] },
    send(message) {
      if (['painted', 'nav', 'haptic', 'bars'].includes(message.t)) host.send(message);
    },
    ask: () => Promise.reject(new NoAnswer('unsupported')),
    on: (listener) => host.on((message) => {
      switch (message.t) {
        case 'back': case 'active': case 'cover': case 'top': case 'trim':
          listener(message);
          break;
        case 'look': case 'insets':
          Object.assign(isolated, { insets: host.insets, look: host.look });
          listener(message);
          break;
      }
    }),
  };
  const bar = document.createElement('aside');
  bar.className = 'sampleBar';
  document.body.classList.add('samplePage');
  document.body.prepend(bar);
  await start(isolated, [scriptedSource(scene, { pace: 110 })]);
  const label = document.createElement('span');
  label.textContent = t('start.sampleTag');
  bar.append(label);
  if (phone) {
    const end = document.createElement('button');
    end.textContent = t('start.connectComputer');
    end.onclick = leave;
    bar.append(end);
  }
}

void connectHost().then(tryPage);
