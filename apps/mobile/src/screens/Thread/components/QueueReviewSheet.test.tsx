import React from 'react';
import { useWindowDimensions } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { QueueReviewSheet } from './QueueReviewSheet';
import type { QueueReview } from '../../../chat/useQueueReview';

jest.mock('react-native', () => ({
  Platform: { OS: 'android' }, View: 'View', Text: 'Text', StyleSheet: { create: (style: unknown) => style },
  useWindowDimensions: jest.fn(() => ({ width: 393, height: 810, fontScale: 1, scale: 2.75 })),
}));
jest.mock('../../../components/ui/Sheet', () => ({ Sheet: ({ children, footer, ...props }: any) =>
  require('react').createElement('Sheet', props, children, footer) }));
jest.mock('../../../components/ui/Button', () => ({ Button: ({ testID, onPress, label }: any) => {
  const { Text } = require('react-native');
  return <Text testID={testID} onPress={onPress}>{label}</Text>;
} }));
jest.mock('../../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetScrollView: ({ children }: any) => children }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, args?: any) =>
  key.replace('{{total}}', args?.total).replace('{{count}}', args?.count) }) }));

function fixture() {
  const review: QueueReview = {
    rows: [
      { paused: false, text: 'Order tulips.', images: [] },
      { paused: true, text: 'Bring a cart.\nFor two.\nNear the entrance.\nBefore six.', images: [
        { uri: 'file:///private/files.pdf', mimeType: 'application/pdf', base64: '', fileName: '/private/plan.pdf' },
        { uri: 'file:///private/photo.png', mimeType: 'image/png', base64: 'AAAA' },
      ] },
    ],
    cancel: jest.fn(), confirm: jest.fn(),
  };
  const view = render(<QueueReviewSheet review={review} />);
  const sheet = () => view.getByTestId('queue-resume').props;
  return { view, review, sheet };
}

it('shows the full messages and file names in dispatch order, hiding local paths and payloads', () => {
  const { view, review } = fixture();
  expect(view.getByTestId('queue-resume-row-0').props.accessibilityLabel).toBe('1 · Draft\nOrder tulips.');
  expect(view.getByTestId('queue-resume-row-1').props.accessibilityLabel).toBe(
    '2 · Not sent\nBring a cart.\nFor two.\nNear the entrance.\nBefore six.\n2 attachments\nplan.pdf\nPhoto',
  );
  expect(view.getByText('Send all (2)')).toBeTruthy();
  expect(JSON.stringify(view.toJSON())).not.toMatch(/private|AAAA/);
  expect(review.confirm).not.toHaveBeenCalled();
});

it('opens expanded on a small phone with large text, keeping both decisions available', () => {
  jest.mocked(useWindowDimensions).mockReturnValueOnce({ width: 320, height: 640, fontScale: 1.35, scale: 2.75 });
  const { view, sheet } = fixture();
  expect(sheet().snapPoints).toEqual(['88%']);
  expect(view.getByText('Cancel')).toBeTruthy();
  expect(view.getByText('Send all (2)')).toBeTruthy();
});

it.each(['cancel', 'confirm', 'back'] as const)('commits only the first decision, once the sheet closes (%s)', choice => {
  const { view, review, sheet } = fixture();
  if (choice === 'back') act(() => sheet().onClose());
  else fireEvent.press(view.getByTestId('queue-resume-' + choice));
  expect(sheet().visible).toBe(false);
  expect(review.confirm).not.toHaveBeenCalled();
  expect(review.cancel).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId(choice === 'confirm' ? 'queue-resume-cancel' : 'queue-resume-confirm'));
  act(() => { sheet().onAfterClose(); sheet().onAfterClose(); });
  expect(review.confirm).toHaveBeenCalledTimes(choice === 'confirm' ? 1 : 0);
  expect(review.cancel).toHaveBeenCalledTimes(choice === 'confirm' ? 0 : 1);
});
