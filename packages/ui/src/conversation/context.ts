import type { UiHost } from '@clawket/inbox';
import { createContext, useContext } from 'react';
import { t } from '../i18n/t';
import { useStore } from '../store/hooks';

export const ChatHost = createContext<UiHost | undefined>(undefined);

export function useChatHost(): UiHost {
  const host = useContext(ChatHost);
  if (!host) throw new Error('No host');
  return host;
}

export function useCopy() {
  const host = useChatHost();
  const store = useStore();
  return (text: string) => {
    void host.ask({ t: 'copy', text }).then(
      () => store.toast(t('words.copied')),
      () => store.toast({ say: 'error.other' }),
    );
  };
}
