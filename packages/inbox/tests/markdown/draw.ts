import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { completeLive, prepare, type ReplyOptions, replyPlugins } from '../../src/markdown';

/** Draws text the way the page does. react-markdown's own check of addresses is off: `replyPlugins` has to be enough. */
export const draw = (prepared: string, options: ReplyOptions = {}): string =>
  renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: replyPlugins({ picture: 'Picture', ...options }),
    urlTransform: (url: string) => url,
    children: prepared,
  }));

export const drawFinished = (md: string): string => draw(prepare(md));
export const drawLive = (md: string): string => draw(completeLive(md), { live: true });

/** What a reader sees of it, without spaces. */
export const visible = (html: string): string => html
  .replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
  .replace(/\s/g, '');
