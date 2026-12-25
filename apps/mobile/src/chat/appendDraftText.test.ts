import { appendDraftText } from './appendDraftText';

test.each([
  ['', 'Incoming', 'Incoming'],
  ['My draft', 'Incoming', 'My draft\n\nIncoming'],
  ['My draft\n\nIncoming', 'Incoming', 'My draft\n\nIncoming'],
  ['My draft', '', 'My draft'],
])('keeps the draft %j when %j arrives', (draft, text, result) => {
  expect(appendDraftText(draft, text)).toBe(result);
});
