import { asked, type Choice, scopedId } from '@clawket/inbox';
import { useState } from 'react';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { ModelSheet, summary } from './model-sheet';
import { useModels } from './use-models';

export function ConversationModel({ row }: { row: Row }) {
  const { item, source, key } = row;
  const store = useStore();
  const agent = scopedId(source.id, item.agent);
  const query = useModels(source.id, { agent, key }, false);
  const [pending, save] = useState(false);
  const apply = async (choice: Choice) => {
    if (pending) return;
    save(true);
    const delta = asked(query.picker, choice);
    if (Object.keys(delta).length) {
      const update = await store.act(source.id, 'model', { key, ...delta });
      save(false);
      if (!update) return;
      query.set(update);
    } else save(false);
    query.close();
  };
  return (
    <>
      <button className="modelChip" aria-label={t('conv.changeModel')} onClick={query.open}>
        <span dir="auto">{summary(query.picker, {})}</span><Icon name="fold" size={14} />
      </button>
      {query.visible && <ModelSheet title={t('models.title')} initial={{}} picker={query.picker} busy={query.busy || pending}
        error={query.error} retry={query.open} apply={apply} close={query.close} />}
    </>
  );
}
