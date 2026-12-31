import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { FirstMinute, useFirstMinute } from './first-minute';

const props = (spoken: boolean, connectionId = 'studio') => ({ connectionId, agentId: 'main', enabled: true, spoken });

describe('first minute with an assistant', () => {
  beforeEach(async () => {
    await FirstMinute.clearConnection('studio');
    await AsyncStorage.clear();
  });

  it('is over for good once anything was said, also after a reset empties the conversation', async () => {
    const view = renderHook((next: ReturnType<typeof props>) => useFirstMinute(next), { initialProps: props(false) });
    expect(view.result.current).toBe('loading');
    await waitFor(() => expect(view.result.current).toBe('new'));
    view.rerender(props(true));
    expect(view.result.current).toBe('over');
    view.rerender(props(false));
    await act(async () => undefined);
    expect(view.result.current).toBe('over');
    // Another assistant still has its own.
    view.rerender(props(false, 'lab'));
    await waitFor(() => expect(view.result.current).toBe('new'));
  });

  it('forgets a removed connection', async () => {
    FirstMinute.markSpoken('studio', 'main');
    await FirstMinute.clearConnection('studio');
    expect(await FirstMinute.spoken('studio', 'main')).toBe(false);
  });
});
