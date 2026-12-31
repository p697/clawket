import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Item, State } from '@clawket/inbox';
import type { BackendKind } from '@clawket/agent-protocol';

import { HomeView, type RosterDisplayRow, type RosterViewProps } from '../Roster';
import type { AssistantFacts, HomeShell } from '../Roster/home-model';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Person = Readonly<{
  id: string;
  kind: BackendKind;
  emoji?: string;
  /** Chinese first, then English. */
  name: readonly [string, string];
  said: readonly [string, string];
  ago: number;
  state?: State;
  unread?: number;
  pinned?: boolean;
}>;

const PEOPLE: readonly Person[] = [
  { id: 'full', kind: 'openclaw', emoji: String.fromCodePoint(0x1f33f), name: ['小满', 'Fern'], ago: 2 * MINUTE, state: 'ask', pinned: true,
    said: ['周六的火车票有两班，早上九点和下午两点，你想坐哪一班？', 'There are two trains on Saturday, at nine and at two. Which one suits you?'] },
  { id: 'hermes', kind: 'hermes', name: ['Hermes', 'Hermes'], ago: 26 * MINUTE, unread: 2,
    said: ['会议纪要整理好了，三个待办已经放进清单。', 'The notes are ready. I added the three follow-ups to your list.'] },
  { id: 'scout', kind: 'openclaw', emoji: String.fromCodePoint(0x1f52d), name: ['阿寻', 'Scout'], ago: 5 * HOUR, state: 'run',
    said: ['正在对比三家民宿的评价和交通', 'Comparing the reviews and the way there for three places'] },
  { id: 'cook', kind: 'openclaw', emoji: String.fromCodePoint(0x1f372), name: ['灶灶', 'Basil'], ago: 30 * HOUR,
    said: ['冰箱里的番茄够做两顿，明晚可以试试罗宋汤。', 'The tomatoes will do for two dinners. Borscht tomorrow?'] },
];

const SCENES = ['asking', 'asking-two', 'quiet', 'offline', 'away', 'loading', 'empty', 'one'] as const;
type Scene = typeof SCENES[number];

const connectionOf = ({ kind }: Person) => (kind === 'hermes' ? 'sample-hermes' : 'sample-openclaw');

function sampleRow(person: Person, words: 0 | 1, now: number): RosterDisplayRow {
  return {
    key: person.id, kind: 'agent', connectionId: connectionOf(person), backendKind: person.kind, agentId: person.id,
    sessionKey: `agent:${person.id}:main`, name: person.name[words], preview: person.said[words], lastActivityAt: now - person.ago,
    unreadCount: person.unread ?? 0, working: person.state === 'run', cached: false, locked: false, syncedAt: now, attention: null, agentPinned: person.pinned ?? false,
    ...(person.emoji ? { emoji: person.emoji } : {}),
  };
}

function sampleItem(person: Person, words: 0 | 1, now: number): Item {
  return {
    key: `${person.kind}:agent:${person.id}:main`, agent: person.kind, title: person.name[words], line: person.said[words],
    at: now - person.ago, state: person.state ?? 'idle', mine: person.state === 'ask', pinned: false, unread: false,
    place: { kind: 'person', id: person.id, name: person.name[words] },
  };
}

function sample(scene: Scene, words: 0 | 1, now: number) {
  const people: readonly Person[] = scene === 'loading' || scene === 'empty' ? [] : scene === 'one' ? PEOPLE.slice(3)
    : PEOPLE.map((person) => {
      if (scene === 'quiet' && person.state === 'ask') return { ...person, state: 'done' as const, unread: 1 };
      return scene === 'asking-two' && person.id === 'hermes' ? { ...person, state: 'ask' as const } : person;
    });
  const isAway = scene === 'away';
  const facts = new Map<string, AssistantFacts>(['sample-openclaw', 'sample-hermes'].map((id) => [id, {
    items: people.filter((person) => connectionOf(person) === id).map((person) => sampleItem(person, words, now)),
    ...(isAway || scene === 'offline' ? { down: isAway ? 'away' as const : 'net' as const } : {}),
  }]));
  return { rows: people.map((person) => ({ ...sampleRow(person, words, now), ...(isAway && { working: false }) })), facts };
}

/** The home with made-up people. The plus walks through its states, the account button leaves. */
export function HomeGallery({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { i18n } = useTranslation();
  const [index, setIndex] = useState(0);
  const [now] = useState(() => Date.now());
  const scene = SCENES[index % SCENES.length]!;
  const { rows, facts } = sample(scene, i18n.language.startsWith('zh') ? 0 : 1, now);
  const nothing = () => undefined;
  const home: HomeShell = {
    facts,
    labels: new Map(),
    computers: scene === 'one' || scene === 'empty' || scene === 'loading' ? undefined
      : { agents: ['claude-code', 'codex'], waiting: scene === 'quiet' || scene === 'away' ? 0 : 2, lastAt: now - 40 * MINUTE },
    online: scene !== 'offline',
    onOpenComputers: nothing,
  };
  const roster: RosterViewProps = {
    state: scene === 'loading' ? 'loading' : scene === 'empty' ? 'empty' : 'ready',
    rows,
    activeConnectionId: 'sample-openclaw',
    showProEntry: scene === 'one' || scene === 'asking-two',
    onOpenAccount: onClose,
    onAdd: () => setIndex((n) => n + 1),
    onSearch: nothing, onOpenRow: nothing, onOpenLockedRow: nothing, onOpenPro: nothing, onRefresh: nothing,
    onReconnect: () => new Promise((resolve) => setTimeout(resolve, 1_600)),
  };
  return <HomeView home={home} roster={roster} />;
}
