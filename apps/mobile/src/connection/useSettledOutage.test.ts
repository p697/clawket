import { act, renderHook } from '@testing-library/react-native';
import type { ConnectionOutage } from './reachability';
import { OUTAGE_QUIET_MS, useSettledOutage } from './useSettledOutage';

describe('useSettledOutage', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const offline: ConnectionOutage = { kind: 'computer-offline', lastSeenAt: null };
  const setup = () => renderHook(({ outage, scope }: { outage: ConnectionOutage | null; scope: string }) => useSettledOutage(outage, scope),
    { initialProps: { outage: null, scope: 'a' } });

  it('says nothing about a reconnect that ends within three seconds', () => {
    const view = setup();
    view.rerender({ outage: { kind: 'connecting' }, scope: 'a' });
    act(() => jest.advanceTimersByTime(OUTAGE_QUIET_MS - 1));
    expect(view.result.current).toBeNull();
    view.rerender({ outage: null, scope: 'a' });
    act(() => jest.advanceTimersByTime(OUTAGE_QUIET_MS));
    expect(view.result.current).toBeNull();
  });

  it('reports a lasting outage, follows its reason and clears at once', () => {
    const view = setup();
    view.rerender({ outage: { kind: 'connecting' }, scope: 'a' });
    act(() => jest.advanceTimersByTime(OUTAGE_QUIET_MS));
    expect(view.result.current?.kind).toBe('connecting');
    view.rerender({ outage: offline, scope: 'a' });
    expect(view.result.current).toEqual(offline);
    view.rerender({ outage: null, scope: 'a' });
    expect(view.result.current).toBeNull();
  });
});
