import type { FromHost, Up } from '@clawket/inbox';
import { Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { File } from 'expo-file-system';
import { resolveStoredChatBackgroundImagePath } from '../features/chat-appearance/image-store';
import { canOpenFromClient } from '../web/navigation-policy';

export function haptic(kind: Extract<Up, { t: 'haptic' }>['kind']) {
  if (kind === 'select') return Haptics.selectionAsync();
  if (kind === 'tap') return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  const types = {
    success: Haptics.NotificationFeedbackType.Success,
    warning: Haptics.NotificationFeedbackType.Warning,
    error: Haptics.NotificationFeedbackType.Error,
  };
  return Haptics.notificationAsync(types[kind]);
}

export async function answer(message: Up, send: (m: FromHost) => void, photo?: string) {
  const { ask } = message;
  if (typeof ask !== 'string') return;
  const ok = (r: unknown) => send({ t: 'answer', ask, ok: true, r });
  try {
    switch (message.t) {
      case 'copy':
        await Clipboard.setStringAsync(message.text);
        return ok(true);
      case 'share': {
        if (message.url && !canOpenFromClient(message.url)) break;
        const body = [message.text, message.url].filter(Boolean).join('\n');
        if (!body) break;
        const result = await Share.share({ message: body });
        return ok({ done: result.action === Share.sharedAction });
      }
      case 'wallpaper': {
        if (!photo || message.id !== 'current') break;
        const uri = resolveStoredChatBackgroundImagePath(photo);
        if (!uri) break;
        const file = new File(uri);
        if (!file.exists || file.size > 6 * 1024 * 1024 || !file.type.startsWith('image/')) break;
        return ok({ data: await file.base64(), mime: file.type });
      }
    }
    send({ t: 'answer', ask, ok: false, code: 'unsupported' });
  } catch {
    send({ t: 'answer', ask, ok: false, code: 'failed' });
  }
}
