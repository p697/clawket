import { unconfirmedSendCopy } from './send-confirmation';

it('reserves the computer acknowledgement for a recorded request', () => {
  const translate = (key: string, options?: Record<string, unknown>) => {
    expect(options?.ns).toBe('chat');
    return key;
  };
  expect(unconfirmedSendCopy(translate)).toEqual({
    label: 'Send unconfirmed',
    detail: 'This message may have arrived. Check the chat before sending it again.',
  });
  expect(unconfirmedSendCopy(translate, true)).toEqual({
    label: 'Computer received it · Progress unknown',
    detail: 'Your computer received this message. It’s unclear whether the Agent started working on it. Check progress before sending again.',
  });
});
