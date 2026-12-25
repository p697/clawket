import './styles/index.css';
import type { Source, UiHost } from '@clawket/inbox';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { loadWords } from './i18n/load';
import { speak } from './i18n/t';
import { watchLayout } from './layout';
import { wear } from './look';
import { createStore } from './store/store';

/** Draws the page. The first frame waits for the words and for nothing else; pictures follow in the next. */
export async function start(host: UiHost, sources: readonly Source[]): Promise<void> {
  wear(host);
  watchLayout(host);
  const store = createStore(sources);
  const root = createRoot(document.getElementById('app')!);
  let newest = 0;
  const draw = async () => {
    const turn = ++newest;
    const { language, rtl } = host;
    const words = await loadWords(language);
    if (turn !== newest) return;
    speak(words);
    document.documentElement.lang = words.language;
    document.documentElement.dir = rtl && words.language === language ? 'rtl' : 'ltr';
    // Draws every word again and keeps what is open, as long as no part is a `memo` that sits it out.
    root.render(<App host={host} store={store} />);
  };
  host.on((message) => {
    if (message.t === 'language') void draw();
  });
  await draw();
}
