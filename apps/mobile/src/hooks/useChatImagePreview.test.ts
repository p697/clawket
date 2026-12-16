import { act, renderHook } from '@testing-library/react-native';
import { useChatImagePreview } from './useChatImagePreview';

describe('useChatImagePreview', () => {
  it('opens preview with clamped index and resets state on close', () => {
    const { result } = renderHook(() => useChatImagePreview());

    act(() => {
      result.current.openPreview(['a', 'b', 'c'], 9);
    });

    expect(result.current.previewVisible).toBe(true);
    expect(result.current.previewUris).toEqual(['a', 'b', 'c']);
    expect(result.current.previewIndex).toBe(2);

    act(() => {
      result.current.closePreview();
    });

    expect(result.current.previewVisible).toBe(false);
    expect(result.current.previewUris).toEqual([]);
    expect(result.current.previewIndex).toBe(0);
  });

  it('closes a draft preview when its tray is hidden and ignores a late tap after replacing the draft', () => {
    const tray = [{ uri: 'file:///photo.png', mimeType: 'image/png', base64: 'photo' }];
    const { result, rerender } = renderHook((value: typeof tray) => useChatImagePreview(value), { initialProps: tray });
    const open = () => result.current.openPreview([tray[0].uri], 0, tray);
    act(open);
    expect(result.current.previewVisible).toBe(true);
    rerender([]);
    expect(result.current.previewVisible).toBe(false);
    expect(result.current.previewUris).toEqual([]);
    rerender([...tray]);
    act(open);
    expect(result.current.previewVisible).toBe(false);
    expect(result.current.previewUris).toEqual([]);
  });

  it('keeps an opened message image independent of the editable tray', () => {
    const { result, rerender } = renderHook(() => useChatImagePreview([]));
    act(() => result.current.openPreview(['file:///received.png'], 0));
    rerender(undefined);
    expect(result.current.previewVisible).toBe(true);
    expect(result.current.previewUris).toEqual(['file:///received.png']);
  });
});
