import type { Params, Picker, Text } from '@clawket/inbox';
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';

type Query = Omit<Params<'models'>, 'open'>;

/** A new page or another project reads cached information only. An explicit tap may read the full list. */
export function useModels(source: string, query: Query, warm: boolean) {
  const store = useStore();
  const [picker, set] = useState<Picker>();
  const [busy, wait] = useState(false);
  const [error, failed] = useState<Text>();
  const [visible, show] = useState(false);
  const last = useRef(0);
  const read = async (deep: boolean) => {
    const id = ++last.current;
    wait(true);
    failed(undefined);
    try {
      const result = await store.ask(source, 'models', { ...query, ...(deep && { open: true }) });
      if (id === last.current) set(result);
    } catch (problem) {
      if (id === last.current && deep) failed(whyOf(problem));
    } finally {
      if (id === last.current) wait(false);
    }
  };
  useEffect(() => {
    if (warm) void read(false);
    return () => { last.current++; };
  }, [source, query.agent, query.key, query.project, warm]);
  const open = () => {
    show(true);
    void read(true);
  };
  return { picker, error, busy, visible, open, close: () => show(false), set };
}
