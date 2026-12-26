import type { Text } from '@clawket/inbox';
import { Fragment } from 'react';
import { say } from '../i18n/t';

/** A personal account, its main chat and its Agent can all share a name. Keep status labels separate. */
export function caption(title: string | undefined, names: (Text | undefined)[], status: (string | false | undefined)[] = []) {
  const words = names.map(say).filter((word, i, all) => word && word !== title && all.indexOf(word) === i);
  for (const label of status) if (label) words.push(label);
  if (!words.length) return null;
  return words.map((word, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      <bdi>{word}</bdi>
    </Fragment>
  ));
}
