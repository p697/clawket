// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Conversation } from '../src/conversation';
import { fileGroups, filePreviews, fileScope, fileSource } from '../src/deliverables';
import { inboxLabels } from '../src/inbox';
import { identity, type Agent, type HistoryMessage, type Thread } from '../src/model';
import { Drafts } from '../src/outbox';

const codex: Agent = {
  id: 'codex', backend: 'codex', label: 'Codex', epoch: 2, connected: true, installed: true,
  sessions: [], projects: [], images: true, create: true,
};
const fair: Thread = {
  id: 'codex', key: 'a', title: '周五排期', preview: '', updated: 1, active: false, mode: 'send',
  project: { id: 'one', name: '春日市集', available: true },
};
const photo = { type: 'image' as const, name: '参考图.png', mimeType: 'image/png', content: 'YQ==' };
const result = { type: 'file' as const, name: '确认清单.txt', mimeType: 'text/plain', artifactId: 'private' };

it('uses the inbox ordinal for identical names and never reuses an index across projects or connections', () => {
  const studio = { ...fair, key: 'b', project: { ...fair.project!, id: 'two', name: '晨间电台' } };
  const labels = inboxLabels([studio, fair], [codex], '电脑');
  expect(fileSource(fair, codex, labels.get(fair))).toBe('Codex #1 · 春日市集');
  expect(fileSource(studio, codex, labels.get(studio))).toBe('Codex #2 · 晨间电台');
  const original = fileScope(fair, codex);
  expect(fileScope({ ...fair, project: studio.project }, codex)).not.toBe(original);
  expect(fileScope(fair, { ...codex, epoch: 3 })).not.toBe(original);
  expect(fileScope({ ...fair, nativeMain: true }, codex)).not.toBe(original);
});

it('leads with the latest Agent output, keeps uploads and system prompts separate and indexes names only', () => {
  const groups = fileGroups([
    { id: 'u', role: 'user', text: '输入', attachments: [photo] },
    { id: 't', role: 'tool', text: '', attachments: [{ ...result, name: '第一稿' }] },
    { id: 'r', role: 'assistant', text: '最终版', attachments: [result] },
    { id: 's', role: 'user', text: '[System] 恢复', attachments: [{ ...result, name: '事件' }] },
  ]);
  expect(filePreviews(groups)).toEqual([
    'Agent 提供 · 确认清单.txt 等 2 项', '发给 Agent · 参考图.png', '系统附件 · 事件',
  ]);
  expect(groups[0].files.map((a) => a.name)).toEqual(['确认清单.txt', '第一稿']);
  expect(fileGroups([])).toEqual([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function chat(messages: HistoryMessage[] = []) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('CSS', { supports: () => true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const request = vi.fn().mockResolvedValue({ messages, approvals: [], questions: [], partial: false });
  const indexFiles = vi.fn();
  const drafts = new Drafts();
  const key = identity(fair);
  const render = (mode: Thread['mode'], images = true, local = true, write = local) => act(async () => {
    root.render(<Conversation
      api={request} agent={{ ...codex, images }} thread={{ ...fair, mode }} pinned={false}
      local={local} write={write} machine="电脑" offline={false} tick={1} refresh={vi.fn(async () => {})} back={vi.fn()}
      forward={vi.fn()} drafts={drafts} scrolls={new Map()} previewReply={vi.fn()}
      reveal={false} revealed={vi.fn()} fileSource="Codex" indexFiles={indexFiles} read={vi.fn()}
    />);
  });
  return { drafts, key, request, indexFiles, render, unmount: () => act(() => root.unmount()) };
}

it('restores an image caption offset and scroll only on the original draft without moving focus', async () => {
  const { drafts, key, render, unmount } = chat();
  const field = () => document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
  const caption = { text: '检查图片\n'.repeat(10), image: photo };
  drafts.set(key, caption);
  const other = document.body.appendChild(document.createElement('button'));
  try {
    await render('send');
    field().setSelectionRange(27, 27);
    field().scrollTop = 54;
    await render('watch');
    expect(field()).toBeNull();
    other.focus();
    await render('send');
    expect(document.activeElement).toBe(other);
    expect([field().selectionStart, field().selectionEnd, field().scrollTop]).toEqual([27, 27, 54]);
    field().setSelectionRange(2, 4);
    await render('send');
    expect([field().selectionStart, field().selectionEnd]).toEqual([2, 4]);
    await render('watch');
    act(() => { drafts.set(key, { ...caption }); });
    await render('send');
    expect(field().selectionStart).toBe(field().selectionEnd);
    expect(field().scrollTop).toBe(0);
  } finally {
    unmount();
  }
});

it('keeps a command the Agent would read as a message in the composer and says why', async () => {
  const { drafts, key, render, request, unmount } = chat();
  const send = () => act(async () => { document.querySelector<HTMLButtonElement>('.composer .send')!.click(); });
  drafts.set(key, { text: '/think high' });
  try {
    await render('send');
    await send();
    expect(document.querySelector('.composer [role=alert]')?.textContent).toContain('这个 Agent 不支持 /think。');
    expect(document.querySelector('textarea')?.value).toBe('/think high');
    expect(drafts.get(key)?.pending).toBeUndefined();
    await render('queue');
    await send();
    expect(request.mock.calls.every(([op]) => op === 'history')).toBe(true);
    act(() => { drafts.set(key, { text: '/usr/bin 里有什么？' }); });
    await render('send');
    await send();
    expect(request.mock.calls.filter(([op]) => op === 'send').map(([, body]) => body.text)).toEqual(['/usr/bin 里有什么？']);
    expect(document.querySelector('.composer [role=alert]')).toBeNull();
  } finally {
    unmount();
  }
});

it('never leaves an interrupted guest IME candidate selected for replacement', async () => {
  const { drafts, key, render, request, unmount } = chat();
  const field = () => document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
  drafts.set(key, { text: '灯光设计。' });
  try {
    await render('send', false, false, true);
    field().focus();
    act(() => { field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    field().setSelectionRange(2, 4);
    await render('watch', false, false, true);
    expect(field()).toBeNull();
    await render('send', false, false, true);
    expect(field().value).toBe('灯光设计。');
    expect([field().selectionStart, field().selectionEnd]).toEqual([4, 4]);
    act(() => { field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    act(() => { field().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
    field().setSelectionRange(1, 3, 'backward');
    await render('watch', false, false, true);
    await render('send', false, false, true);
    expect([field().selectionStart, field().selectionEnd, field().selectionDirection]).toEqual([1, 3, 'backward']);
    await render('send', false, false, false);
    expect(field()).toBeNull();
    expect(request.mock.calls.every(([op]) => op !== 'send')).toBe(true);
  } finally {
    unmount();
  }
});

it('shows an unconfirmed image in its message without adding it to the file index', async () => {
  const { render, key, drafts, indexFiles, unmount } = chat();
  drafts.set(key, { text: '', receipt: 'unknown', nonce: 'wait', echo: { text: '还没确认', image: photo, nonce: 'wait' } });
  try {
    await render('send');
    expect(document.querySelector('.timeline .file')?.textContent).toContain(photo.name);
    expect(indexFiles).toHaveBeenCalledWith([]);
  } finally {
    unmount();
  }
});

it('lets a read-only viewer inspect inline photos without fetching a desktop file or building an index', async () => {
  const { render, request, indexFiles, unmount } = chat([
    { id: 'r', role: 'assistant', text: '附件', attachments: [photo, result] },
  ]);
  try {
    await render('watch', false, false);
    const [inline, restricted] = document.querySelectorAll<HTMLButtonElement>('.timeline .file');
    expect(inline.disabled).toBe(false);
    expect(restricted.disabled).toBe(true);
    expect(restricted.textContent).toContain('请在原电脑上查看');
    restricted.click();
    expect(indexFiles).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([op]) => op)).toEqual(['history']);
  } finally {
    unmount();
  }
});

it('reviews only the queued turn, closes on lost access and leaves the next draft alone', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  const copy = vi.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  const { render, key, drafts, request, unmount } = chat();
  const quote = { text: '原始方案。'.repeat(60) };
  const text = '请核对 <图例> & 16 个展位';
  drafts.set(key, { text, quote, epoch: codex.epoch });
  const sent = drafts.begin(key, true)!;
  drafts.settle(key, sent.nonce, 'queued');
  drafts.set(key, { ...drafts.get(key)!, text: '新草稿', image: photo });
  const click = (selector: string) => act(async () => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
  });
  try {
    await render('queue');
    expect(document.querySelector('.queueText')?.textContent).toContain(text);
    expect(document.body.textContent).not.toContain(quote.text);
    expect(document.querySelector('dialog, article.mine')).toBeNull();
    await click('.queued button');
    const raw = document.querySelector('dialog[open] pre')!;
    expect(raw.textContent).toBe(sent.text);
    expect(raw.querySelector('*')).toBeNull();
    expect(document.querySelector('dialog :is(textarea, .send, input)')).toBeNull();
    await click('dialog .copyPrevious');
    expect(document.querySelector('dialog')?.textContent).toContain('请手动复制');
    await click('dialog .copyPrevious');
    expect(copy.mock.calls).toEqual([[sent.text], [sent.text]]);
    await render('queue', false, false);
    expect(document.querySelector('dialog, .queueText, textarea')).toBeNull();
    expect(document.body.textContent).not.toContain(text);
    await render('send');
    expect(document.querySelector('dialog, .queueText')).toBeNull();
    expect(drafts.get(key)).toMatchObject({ text: '新草稿', image: photo });
    expect(drafts.get(key)?.queuedText).toBeUndefined();
    expect(request.mock.calls.every(([op]) => op === 'history')).toBe(true);
  } finally {
    unmount();
  }
});

it('keeps an in-flight image with its quote, blocks both Enter and click, then recovers without a write', async () => {
  const { render, key, drafts, request, unmount } = chat();
  const quote = { text: '请周四确认。', attribution: '来自晨间电台' };
  drafts.set(key, { text: '核对颜色', epoch: codex.epoch });
  let finish!: () => void;
  vi.stubGlobal('FileReader', class {
    result = 'data:image/png;base64,YQ==';
    onloadend?: () => void;
    readAsDataURL() { finish = () => this.onloadend?.(); }
    abort() { finish = () => {}; }
  });
  const send = () => document.querySelector<HTMLButtonElement>('.composer .send')!;
  const trySend = () => act(async () => {
    send().click();
    document.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  try {
    await render('send');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['a'], photo.name, { type: photo.mimeType })] });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => { drafts.set(key, { ...drafts.get(key)!, quote }); });
    await render('queue');
    act(() => finish());
    expect(document.body.textContent).toContain('只支持文字');
    expect(document.querySelector('.quoteBody')?.textContent).toContain(quote.attribution);
    expect(send().disabled).toBe(true);
    await trySend();
    await render('send', false);
    expect(document.body.textContent).toContain('暂不支持图片');
    expect(send().disabled).toBe(true);
    await trySend();
    await render('send');
    expect(send().disabled).toBe(false);
    expect(drafts.get(key)).toMatchObject({ text: '核对颜色', image: photo, quote });
    await render('queue');
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="移除图片"]')!.click());
    expect(send().disabled).toBe(false);
    expect(drafts.get(key)).toMatchObject({ text: '核对颜色', quote });
    expect(drafts.get(key)?.image).toBeUndefined();
    expect(request.mock.calls.map(([op]) => op)).toEqual(['history']);
  } finally {
    unmount();
  }
});
