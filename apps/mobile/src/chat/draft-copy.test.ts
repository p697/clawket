import catalog from '../i18n/locales/zh-Hans/chat.json';
import { draftCopy } from './draft-copy';

test('uses the chat catalog for a draft, its filter and the empty preview', () => {
  const translated = draftCopy((key, options) => {
    expect(options?.ns).toBe('chat');
    return catalog[key as keyof typeof catalog];
  });
  expect(translated).toEqual({ label: '草稿', filter: '草稿', resume: '继续编辑', composeOriginal: '给原对话补一句…' });
  expect(draftCopy(key => key)).toEqual({ label: 'Draft', filter: 'Drafts', resume: 'Continue writing', composeOriginal: 'Write a message…' });
});
