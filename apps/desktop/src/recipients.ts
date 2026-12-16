import { faceLabel, inboxLabels, listTitle, recipientHint } from './inbox';
import { identity, names, type Agent, type Thread } from './model';
import { matchesRecipient, quoteAttribution, quoteProject, quoteSource } from '../../mobile/src/chat/messageQuote';
import { numberedLabel, recipientLabels, recipientPreview } from '../../mobile/src/chat/recipientLabels';
import { t as chatText } from './copy';

export function reviewedSource(source: Thread, visible: Thread[], lookup: (t: Thread) => Agent) {
  const title = (t: Thread) => listTitle(t, lookup(t));
  const product = (t: Thread) => names[lookup(t).backend];
  const duplicate = recipientLabels(visible, title, product, identity).get(source);
  const chat = quoteSource(title(source), source.key, product(source), duplicate);
  return {
    attribution: quoteAttribution(chatText, chat),
    project: duplicate && quoteProject(source.project),
  };
}

const binding = (t: Thread, a: Agent) => JSON.stringify([identity(t), t.project?.id, a.epoch ?? 0]);

// The order belongs to this picker. An incoming reply must not move a
// different chat under the pointer. Replacements need a fresh selection.
export function recipientOrder(threads: Thread[], lookup: (t: Thread) => Agent, source: string) {
  return new Map(
    threads.flatMap((t, index) => {
      const agent = lookup(t);
      return identity(t) !== source && agent.connected && t.mode !== 'watch'
        ? [[binding(t, agent), index] as const]
        : [];
    }),
  );
}

export function recipientChoices(order: Map<string, number>, threads: Thread[], agents: Agent[], host: string) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const faces = new Map(agents.map((a) => [a.id, faceLabel(a, agents, host)]));
  const known = threads.filter((t) => byId.has(t.id));
  const labels = inboxLabels(known, agents, host);
  return known
    .flatMap((t) => {
      const agent = byId.get(t.id)!;
      const index = order.get(binding(t, agent));
      if (index === undefined || !agent.connected || t.mode === 'watch') return [];
      const title = listTitle(t, agent);
      const face = faces.get(t.id)!;
      const ordinal = labels.get(t)?.ordinal;
      const context = [
        recipientHint(t),
        face === title && t.direct === 'main' ? '主对话' : face,
        t.project?.name,
        agent.machine && !face.includes(agent.machine) ? agent.machine : '',
      ].filter((part) => part && part !== title);
      const preview = recipientPreview(ordinal, t.preview);
      return [{ t, agent, title, label: [...new Set(context)].join(' · '), ordinal, index, preview }];
    })
    .sort((a, b) => a.index - b.index);
}

export function filterRecipients(choices: ReturnType<typeof recipientChoices>, search: string) {
  // Only search the preview shown for ambiguous destinations. Filtering
  // must not reveal hidden messages or change the displayed numbers.
  return choices.filter(({ title, ordinal, label, preview }) =>
    matchesRecipient(search, numberedLabel(title, ordinal), label, preview),
  );
}
