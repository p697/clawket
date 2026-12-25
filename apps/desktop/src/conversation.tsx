import {
  Fragment,
  useMemo,
  useState,
  useRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from 'react';
import {
  Pin,
  ArrowUp,
  ArrowDown,
  Search,
  CloudOff,
  History as HistoryIcon,
  MessagesSquare,
  ArrowLeft,
  FolderOpen,
  Plus,
  List,
  Ellipsis,
  Square,
  X,
  RotateCw,
  SquarePen,
} from 'lucide-react';
import { Outline, visibleOutline } from './outline';
import { ChatFind, type QuoteLookup } from './chat-find';
import { tableLayout } from './message-table';
import { bubbleSelector } from './visible-text';
import { Highlight, Popup, splitLabelMatch } from './elements';
import { numberedLabel } from '../../mobile/src/chat/recipientLabels';
import { canShowLiveText } from '../../mobile/src/chat/streamText';
import { PendingDelivery, QueuedDelivery, ReplacedDraft } from './delivery';
import { QuotePreview } from './quote-preview';
import type { Handoff } from './forward-draft';
import { fileGroups, filePreviews, imageRestriction, type FilePart } from './deliverables';
import {
  readingClass,
  TimelineRows,
  watchMessageActions,
  Thumbnail,
  imageSource,
  type RowActions,
} from './timeline-rows';
import {
  type Agent,
  type Thread,
  type History,
  type Receipt,
  type HistoryMessage,
  MAX_MESSAGE_CHARS,
  identity,
  names,
  isGateway,
  unsentCommand,
} from './model';
import { type api as call, Failure } from './client';
import {
  bridgeReset,
  historyOverlap,
  sameTranscript,
  retainDuringRun,
  gatewayTimeline,
  recentReply,
  pendingTimeline,
  withoutDirectiveRows,
} from './transcript';
import { sanitizeDisplayText } from '@clawket/inbox';
import {
  Drafts, blank, changedSource, editDraft, outgoingText, scopedDraft, unresolved, type Draft, type DraftEdit,
} from './outbox';
import { SingleReader } from './continuity';
import { MessageSearch } from './message-search';
import { listTitle, needing, projectBasename, recipientHint, recipientName, remoteRequestText, type chatName } from './inbox';
import {
  following,
  hasNewReply,
  preserveReadingPosition,
  quoteTop,
  TimelineScroll,
  rememberEnd,
  rememberRow,
  returnToRow,
  type ReadingPosition,
} from './timeline-scroll';
import { Question, ApprovalCard } from './questions';
import { PacedBubble, savedPart, type StreamSeed } from './stream';
import { buildTurns, findTurn, type Turn } from './work';
import { LiveWork, WorkRecord } from './work-record';
import type { WorkLayout } from './timeline-rows';
import { canFillStarter, conversationStarters, emptyConversationNotice } from '../../mobile/src/chat/conversation-starters';
import { refusalText, t as chatText } from './copy';
import { isSendRefusal, type SendRefusal } from '@clawket/agent-protocol';
import { draftCopy } from '../../mobile/src/chat/draft-copy';
import { stopNotice, type StopRequest } from '../../mobile/src/chat/stop-request';

const starters = conversationStarters(chatText);
// A replacement draft, even with identical text, starts a new edit. The
// position belongs to the existing in-memory object, never a chat address.
const draftPositions = new WeakMap<Draft, {
  start: number;
  end: number;
  direction: HTMLTextAreaElement['selectionDirection'];
  top: number;
}>();

// A textarea can silently discard the end of a paste at maxLength. Check
// the whole edit first. The browser counts CRLF as one code unit here.
function fitsPaste(field: HTMLTextAreaElement, text: string) {
  const room = field.maxLength - field.value.length + (field.selectionEnd - field.selectionStart);
  return text.length <= room || (text.length <= room * 2 && text.replaceAll('\r\n', '\n').length <= room);
}

const roomForStarter = (draft: Draft) =>
  canFillStarter({
    text: outgoingText(draft),
    hasAttachments: !!draft.image,
    pendingDelivery: !!(draft.pending || draft.queuedText || unresolved(draft)),
  });

export const Avatar = ({ agent }: { agent: Agent }) => (
  <span className={'avatar ' + agent.backend}>
    <img alt={names[agent.backend]} src={'/' + agent.backend + '.png'} />
  </span>
);
// Keep the conversation number outside the title's ellipsis. A connection
// number, if any, belongs to the Agent caption instead.
export function ChatTitle({ title, ordinal, match, context, heading }: {
  title: string;
  ordinal?: number;
  match?: string;
  context?: string;
  heading?: boolean;
}) {
  const label = numberedLabel(title, ordinal);
  const suffix = label.slice(title.length);
  const [nameMatch, numberMatch] = splitLabelMatch(title, suffix, match);
  const Label = heading ? 'h2' : 'strong';
  return (
    <Label
      id={heading ? 'chat-title' : undefined}
      className="chatLabel"
      title={[label, context].filter(Boolean).join(' · ')}
    >
      <bdi><Highlight match={nameMatch}>{title}</Highlight></bdi>
      {suffix && <span dir="ltr"><Highlight match={numberMatch}>{suffix}</Highlight></span>}
    </Label>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <img alt="" src="/cat.svg" />
      <h2>{title}</h2>
      {children}
    </div>
  );
}
function Preview({ item }: { item: FilePart }) {
  const src = imageSource(item);
  if (src) return <img className="full" src={src} alt={item.name} />;
  if (item.content && /^(text\/|application\/json)/.test(item.mimeType)) {
    try {
      return (
        <pre>{new TextDecoder().decode(Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0)))}</pre>
      );
    } catch {
      /* invalid */
    }
  }
  return <p>这种文件暂不能预览，请回到原项目中查看。</p>;
}

// Keep the recipient readable even in the narrow pane next to a work record.
// A single action tree supplies the inline buttons and their compact menu.
function HeaderTools({ children, context }: { children: ReactNode; context?: string }) {
  const [open, show] = useState(false);
  return (
    <>
      <div className="inlineTools">{children}</div>
      <button
        className="subtle headerMore"
        aria-label="更多对话操作"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => show(true)}
      >
        <Ellipsis />
      </button>
      {open && (
        <Popup title="对话操作" close={() => show(false)}>
          {context && <p className="toolSource">{context}</p>}
          <div className="compactTools" onClick={(e) => {
            if (e.target instanceof Element && e.target.closest('button:enabled')) show(false);
          }}>
            {children}
          </div>
        </Popup>
      )}
    </>
  );
}

function FirstChatTitle({ name }: { name: string }) {
  // Suggest word boundaries in joined names without inserting characters
  // into the name, spelling out an acronym or breaking a sequence of digits.
  const words = /\s/.test(name) ? undefined : name.split(/(?=[A-Z][a-z])/);
  return (
    <h2 className={words?.length === 1 ? 'unspaced' : undefined} aria-label={'和 ' + name + ' 聊聊'}>
      和 <bdi>{words?.map((word, i) => (
        <Fragment key={i}>{i > 0 && <wbr />}{word}</Fragment>
      )) ?? name}</bdi> 聊聊
    </h2>
  );
}

export function Conversation({
  api,
  agent,
  thread: t,
  pinned,
  togglePin,
  newChat,
  switchChat,
  focusRequest,
  closeRecord,
  local,
  write,
  machine,
  contact,
  ordinal,
  projectOrdinal,
  offline,
  tick,
  refresh,
  back,
  forward,
  drafts,
  scrolls,
  previewReply,
  reportRun,
  reveal,
  revealed,
  fileSource,
  indexFiles,
  read,
}: {
  api: typeof call;
  agent: Agent;
  thread: Thread;
  pinned: boolean;
  togglePin?: () => Promise<void>;
  newChat?: () => void;
  switchChat?: () => void;
  focusRequest?: { request: number; review: boolean };
  closeRecord?: Ref<() => void>;
  local: boolean;
  write: boolean;
  machine: string;
  contact?: ReturnType<typeof chatName>;
  ordinal?: number;
  projectOrdinal?: number;
  offline: boolean;
  tick: number;
  refresh: () => Promise<unknown>;
  back: () => void;
  forward: (item: Omit<Handoff, 'attribution' | 'project'>) => void;
  drafts: Drafts;
  scrolls: Map<string, ReadingPosition>;
  previewReply: (text: string) => void;
  reportRun?: (scope?: string) => void;
  reveal: boolean;
  revealed: () => void;
  fileSource: string;
  indexFiles: (names: string[]) => void;
  read: () => void;
}) {
  const key = identity(t);
  const touchWeb = useMemo(() => (local ? undefined : globalThis.matchMedia?.('(pointer: coarse)')), [local]);
  const recipient = recipientName(t, agent);
  const product = t.direct === 'main'
    ? (t.title === names[agent.backend] ? '主对话' : names[agent.backend] + ' · 主对话')
    : [recipientHint(t), names[agent.backend]].filter(Boolean).join(' · ');
  const project = projectBasename(t.project?.name);
  const projectLabel = project && numberedLabel(project, projectOrdinal);
  const connection = contact && contact.label !== names[agent.backend] ? contact : undefined;
  const peer = connection ?? (projectOrdinal && project
    ? { label: product + ' · ' + projectLabel, short: project, ordinal: '#' + projectOrdinal }
    : undefined);
  const source = [peer?.short === project ? '' : projectLabel, machine]
    .filter((part) => part && part !== peer?.short && part !== connection?.host).join(' · ');
  const context = [peer?.label ?? product, source].filter(Boolean).join(' · ');
  const projectOnDevice = !!projectOrdinal && connection?.short === machine && source === projectLabel;
  const epoch = agent.epoch ?? 0;
  const [verified, verify] = useState(epoch);
  const target = {
    id: agent.id,
    key: t.key,
    ...(!agent.machine && local && { scope: key, epoch }),
    ...(!local && agent.epoch !== undefined && { epoch }),
  };
  const canFind = local && !agent.machine && agent.backend === 'openclaw' && t.direct === 'main';
  const [searching, search] = useState(false);
  const [finding, find] = useState<string | QuoteLookup>();
  const findTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [copied, copy] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => copy(''), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const seed = useRef<StreamSeed>({ text: '', open: false });
  const priorAnchor = useRef<string | undefined>(undefined);
  const historyReader = useRef<SingleReader | undefined>(undefined);
  const nextReview = useRef<((read: boolean) => void) | undefined>(undefined);
  const alive = useRef(false);
  const online = useRef(!offline);
  const freshRow = useRef(t);
  const [stale, mark] = useState(false);
  const [snapshot, setSnapshot] = useState<{ history: History; updated: number }>();
  const h = snapshot?.history;
  const readCurrent = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    online.current = !offline;
    freshRow.current = t;
    // The list can advance while the previous history is still in flight.
    // The resize observer and deferred scrolls must use the committed pair.
    readCurrent.current =
      !offline && !stale && verified === epoch && snapshot?.updated === t.updated ? read : undefined;
  });
  function readVisible(area: HTMLElement) {
    if (!document.hidden && area.clientHeight > 0) readCurrent.current?.();
  }
  // Activity preserves drafts and the scroll position while disconnecting
  // effects. A reader closed during a switch must never receive new work,
  // and replies from its last in-flight request cannot replace fresh history.
  useLayoutEffect(() => {
    alive.current = true;
    const reader = new SingleReader();
    historyReader.current = reader;
    return () => {
      alive.current = false;
      reader.close();
      nextReview.current?.(false);
      nextReview.current = undefined;
      historyReader.current = undefined;
    };
  }, [offline, epoch]);
  const [pages, prepend] = useState<HistoryMessage[]>([]);
  const [cursor, older] = useState<string>();
  // The work record follows one turn by every identity its rows are known by.
  const recordPin = useRef<Set<string>>(new Set());
  const [recording, setRecording] = useState(0);
  useImperativeHandle(closeRecord, () => () => setRecording(0), []);
  const [joining, join] = useState<string>();
  const [pageError, setPageError] = useState('');
  const [loadingPage, setLoadingPage] = useState(false);
  const paging = useRef(false);
  const restore = useRef<(() => void) | undefined>(undefined);
  const [scroll] = useState(() => new TimelineScroll());
  const [arrival, arrived] = useState(0);
  function checkLatest() {
    if (!offline && !document.hidden && scroll.refresh(performance.now())) arrived((v) => v + 1);
  }
  const loaded = useRef(false);
  const pageGeneration = useRef(0);
  const head = useRef<History | undefined>(undefined);
  const headEpoch = useRef(epoch);
  const openClaw = agent.backend === 'openclaw';
  const [error, warn] = useState('');
  const [file, preview] = useState<FilePart>();
  const [outline, showOutline] = useState<ReturnType<typeof visibleOutline>>([]);
  const [files, showFiles] = useState(false);
  const [busy, lock] = useState(false);
  const stored = useSyncExternalStore(drafts.subscribe, () => drafts.get(key) || blank);
  const sourceReady = !!h && !offline && !stale && epoch === verified;
  const observed = sourceReady && agent.connected && !!h?.run;
  useLayoutEffect(() => {
    if (!observed || !reportRun) return;
    reportRun(key);
    return () => reportRun();
  }, [key, observed, reportRun]);
  const transcript = h ? h.transcript ?? null : undefined;
  const draft = scopedDraft(stored, t.mode, epoch, sourceReady ? transcript : undefined);
  useLayoutEffect(() => {
    if (draft !== stored && drafts.get(key) === stored) drafts.set(key, draft);
  }, [draft, stored, drafts, key]);
  const length = useMemo(() => outgoingText(draft).length, [draft]);
  const [pasteBlocked, blockPaste] = useState(false);
  const canSendText = length > 0 && length <= MAX_MESSAGE_CHARS && !pasteBlocked;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (list.current) return watchMessageActions(list.current);
  }, []);
  const stick = useRef(!scrolls.has(key));
  const resume = useRef(scrolls.get(key));
  const readEnd = useRef(resume.current?.end);
  const [away, setAway] = useState(!stick.current);
  const findTarget = useRef<Range | undefined>(undefined);
  const releaseMatch = () => {
    findTarget.current = undefined;
  };
  const bottom = () => {
    const area = list.current;
    if (!area) return;
    releaseMatch();
    area.scrollTop = area.scrollHeight;
    scroll.position(area);
    stick.current = true;
    resume.current = undefined;
    scrolls.delete(key);
    setAway(false);
    readVisible(area);
  };
  function jumpTo(heading: HTMLElement) {
    showOutline([]);
    requestAnimationFrame(() => {
      const area = list.current;
      if (!area?.contains(heading)) return;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      area.scrollTop += heading.getBoundingClientRect().top - area.getBoundingClientRect().top - 16;
      // A chapter jump isn't a user scroll into the previous page.
      resume.current = undefined;
      scroll.position(area);
      // Keep the exact chapter where it landed even just above the live
      // edge. The ordinary scrolling threshold would snap it to the bottom.
      stick.current = area.scrollHeight - area.clientHeight - area.scrollTop <= 1;
      setAway(!following(area));
    });
  }
  function locate(range: Range) {
    const area = list.current;
    if (!area?.clientHeight || !area.contains(range.startContainer)) return;
    findTarget.current = range;
    // Center the words themselves, including inside wide code and table cells.
    const part = range.startContainer.parentElement?.closest<HTMLElement>('pre,.table');
    const start = () => range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (part) {
      const match = start();
      const box = part.getBoundingClientRect();
      // A match in a scrolled column can sit under the pinned row label.
      // A match in that label is already visible at either end of the table.
      const cell = range.startContainer.parentElement?.closest('th, td');
      const inset = cell?.matches(':first-child') ? 0 : Number(part.dataset.pinned ?? 0);
      const left = box.left + inset;
      if (match.left < left || match.right > box.right)
        part.scrollLeft += match.left - left - Math.max(0, (part.clientWidth - inset - match.width) / 2);
      // Long code blocks have their own vertical scroll position.
      if (match.top < box.top || match.bottom > box.bottom)
        part.scrollTop += match.top - box.top - Math.max(12, (part.clientHeight - match.height) / 2);
    }
    const rect = start();
    area.scrollTop +=
      rect.top - area.getBoundingClientRect().top - Math.max(0, (area.clientHeight - rect.height) / 2);
    resume.current = undefined;
    scroll.position(area);
    stick.current = area.scrollHeight - area.clientHeight - area.scrollTop <= 1;
    setAway(!stick.current);
  }
  useLayoutEffect(() => {
    const area = list.current;
    if (typeof finding !== 'object' || !area?.clientHeight || !area.contains(finding.button)) return;
    // In narrow guest sessions the search bar adds a row. Keep the quote
    // still until there is a real match to visit. The live edge follows itself.
    if (!stick.current) scroll.placeQuote(area, finding.button, finding.top);
  }, [finding, scroll]);
  function endFind() {
    find(undefined);
    const quote = typeof finding === 'object' ? finding : undefined;
    // The return-to-latest button takes space from the timeline. Restore
    // its original visibility before measuring the question again.
    if (quote && list.current?.contains(quote.button)) setAway(quote.away);
    const focus = quote?.button ?? returnFocus.current;
    requestAnimationFrame(() => {
      const area = list.current;
      if (!area?.clientHeight || document.querySelector('dialog[open]')) return;
      if (quote && area.contains(quote.button)) {
        // Return the question to the same spot even if text reflowed or
        // earlier rows moved. Do not request another page or scroll a peer.
        scroll.placeQuote(area, quote.button, quote.top);
        resume.current = undefined;
        if (area.scrollHeight - area.clientHeight - area.scrollTop <= 1) bottom();
        else {
          stick.current = false;
          setAway(true);
        }
      }
      (focus?.isConnected ? focus : findTrigger.current)?.focus({ preventScroll: true });
    });
  }
  const input = useRef<HTMLTextAreaElement>(null);
  const cancelledFocus = useRef<typeof focusRequest>(undefined);
  useLayoutEffect(() => {
    if (!focusRequest || focusRequest.review || h) return;
    // A later keyboard selection owns Enter. Even a brief move to search
    // cancels this request, including when the user returns to the same row.
    const origin = document.activeElement;
    const cancel = () => {
      cancelledFocus.current = focusRequest;
    };
    document.addEventListener('focusin', cancel, { once: true });
    return () => {
      document.removeEventListener('focusin', cancel);
      // In a background window the selection can change without focusin.
      const selected = document.activeElement;
      if (selected && selected !== document.body && selected !== origin) cancel();
    };
  }, [focusRequest, !!h]);
  useEffect(() => {
    if (!focusRequest || !h || cancelledFocus.current === focusRequest) return;
    if (focusRequest.review) {
      list.current?.querySelector('fieldset .request')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (document.querySelector('dialog[open]') || document.activeElement?.matches('input, textarea')) return;
    input.current?.focus({ preventScroll: true });
  }, [focusRequest, !!h]);
  const upload = useRef<HTMLInputElement>(null);
  const picking = useRef<FileReader | undefined>(undefined);
  const [readingImage, reading] = useState(false);
  // A queue or vision change can pause sending, but the file still belongs
  // to this draft. Never carry an unfinished read to a different source.
  useLayoutEffect(() => {
    reading(false);
    return () => {
      const reader = picking.current;
      picking.current = undefined;
      reader?.abort();
    };
  }, [epoch, h?.transcript, t.project?.id, local, write]);
  const justSent = useRef('');
  // The send acknowledgement and the first active snapshot travel
  // independently. Keep one reply slot while the Gateway catches up.
  const [awaiting, expectReply] = useState('');
  useEffect(() => {
    if (!awaiting) return;
    const timer = setTimeout(() => expectReply(''), 4000);
    return () => clearTimeout(timer);
  }, [awaiting]);
  const lastReply = useRef('');
  // A streamed reply is already visible and must not animate a second
  // time, but its arrival still retires the processing placeholder.
  const completed = useRef('');
  const [confirmed, confirmSend] = useState('');
  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => confirmSend(''), 2400);
    return () => clearTimeout(timer);
  }, [confirmed]);
  const changed = changedSource(draft, epoch, transcript);
  const echo = draft.queue || t.nativeMain || changed ? undefined : draft.echo;
  useEffect(() => {
    if (draft.receipt !== 'accepted') return;
    const expiry = setTimeout(() => {
      const current = drafts.get(key);
      if (current && current.nonce === draft.nonce && current.receipt === 'accepted')
        drafts.set(key, { ...current, receipt: undefined });
    }, 1800);
    return () => clearTimeout(expiry);
  }, [draft.receipt, draft.nonce, key]);
  function edit(patch: DraftEdit) {
    const latest = scopedDraft(drafts.get(key) ?? blank, t.mode, epoch, sourceReady ? transcript : undefined);
    drafts.set(key, editDraft(latest, patch, epoch, transcript));
  }
  useEffect(() => {
    if (!offline && verified === epoch) return;
    mark(true);
    confirmSend('');
    search(false);
    find(undefined);
    preview(undefined);
    pageGeneration.current++;
  }, [offline, epoch]);
  useEffect(() => {
    const reader = historyReader.current;
    if (offline || !reader) return;
    reader.request(async () => {
      if (!online.current) return;
      // Only a read started after the click can answer it. Use the existing
      // coalescing reader so a slow poll cannot race a second history request.
      const review = nextReview.current;
      nextReview.current = undefined;
      let reviewed = false;
      try {
        const v = await api<History>('history', target);
        if (!alive.current || reader.closed || !online.current) return;
        const previous = head.current;
        const sameSource = previous && sameTranscript(previous, v, headEpoch.current === epoch);
        headEpoch.current = epoch;
        verify(epoch);
        if (previous && !sameSource) {
          confirmSend('');
          search(false);
          find(undefined);
          showOutline([]);
          showFiles(false);
          preview(undefined);
          lastReply.current = '';
          stick.current = true;
        }
        if (previous && sameSource) retainDuringRun(previous, v);
        const reset =
          canFind && v.cursor?.startsWith('archive:') && v.messages.find((m) => m.boundary === 'reset');
        if (previous) {
          const boundary = sameSource ? historyOverlap(previous, v) : -1;
          if (
            reset &&
            previous.transcript &&
            sameSource &&
            !previous.messages.some((m) => m.id === reset.id) &&
            previous.messages.length
          ) {
            pageGeneration.current++;
            restore.current =
              stick.current || !list.current ? undefined : preserveReadingPosition(list.current);
            prepend((rows) => rows.concat(previous.messages));
            loaded.current = true;
            // Keep reading until the host confirms which messages precede
            // the reset, including replies that arrived during sleep.
            older(v.cursor);
            join(reset.id);
            setPageError('');
          } else if (boundary < 0 || (boundary > 0 && !loaded.current && stick.current)) {
            if (boundary < 0) showOutline([]);
            pageGeneration.current++;
            restore.current = undefined;
            prepend([]);
            loaded.current = false;
            join(reset ? reset.id : undefined);
            setPageError('');
          } else if (boundary > 0) {
            loaded.current = true;
            prepend((rows) => rows.concat(previous.messages.slice(0, boundary)));
          }
        } else if (reset) join(reset.id);
        if (!loaded.current) {
          older(v.cursor);
          priorAnchor.current = v.before;
        }
        const reply = v.messages.at(-1);
        if (!sameSource || !freshRow.current.active || v.run || reply?.id !== completed.current)
          completed.current = '';
        if (
          previous &&
          sameSource &&
          reply?.role === 'assistant' &&
          previous.messages.at(-1)?.id !== reply.id
        ) {
          if (stick.current && !previous.run?.text) lastReply.current = reply.id;
          if (freshRow.current.active && !v.run && !v.partial && !v.questions.length && !v.approvals.length) {
            completed.current = reply.id;
            // Ask once for a fresh busy flag. The catalog is still the
            // authority for enabling a subsequent send.
            void refresh().catch(() => {});
          }
        }
        head.current = v;
        setSnapshot({ history: v, updated: t.updated });
        const latestReply = recentReply(freshRow.current, v);
        if (latestReply && freshRow.current.updated === t.updated) previewReply(latestReply);
        mark(false);
        const before = drafts.get(key) || blank;
        if (!changedSource(before, epoch, v.transcript ?? null)) {
          const nonce = drafts.reconcile(key, v.messages);
          if (nonce && before.receipt === 'unknown') confirmSend(nonce);
          reviewed = true;
        }
      } catch (e) {
        if (!alive.current || reader.closed || (e instanceof Failure && e.code === 'catalog_changed')) return;
        mark(true);
      } finally {
        review?.(reviewed);
      }
    });
  }, [tick, arrival, offline, epoch]);
  useEffect(() => {
    if (offline) return;
    const waiting = !!h?.run || t.active || (!!draft.echo && !changed);
    if (!waiting && !stale) return;
    // An accepted turn may not be in the catalog yet. Poll the open
    // conversation gently while live, never the entire workspace.
    const start = Date.now();
    const timer = setInterval(
      () => {
        if (!document.hidden && (t.active || h?.run || stale || Date.now() - start < 20000))
          arrived((n) => n + 1);
      },
      stale ? 3500 : 1400,
    );
    return () => clearInterval(timer);
  }, [!!h?.run, t.active, draft.echo, changed, offline, stale]);
  useLayoutEffect(() => {
    const el = input.current;
    // Native field sizing also reflows a draft when the pane resizes.
    // Older browsers still size the editor from its line height and padding.
    if (el && !CSS.supports('field-sizing', 'content')) {
      el.rows = 1;
      el.rows = Math.max(1, Math.min(7, Math.round((el.scrollHeight - 20) / 22)));
    }
  }, [draft.text, h !== undefined]);
  useLayoutEffect(() => {
    const area = list.current;
    if (!area) return;
    let visible = area.clientHeight > 0;
    const follow = () => {
      const wasVisible = visible;
      visible = area.clientHeight > 0;
      if (!visible) {
        // Restoring a display:none conversation counts as a further
        // insertion for @starting-style. Its existing rows already landed.
        for (const row of area.querySelectorAll('article.arriving, article.stream'))
          row.setAttribute('data-landed', '');
        return;
      }
      if (stick.current) {
        area.scrollTop = area.scrollHeight;
        // Reopening the same narrow chat reveals the already loaded history.
        if (!wasVisible) readVisible(area);
      }
      scroll.position(area);
    };
    // Rotation, a keyboard or the return button can move the only hit out of
    // sight. Reposition on viewport changes only, until the reader moves on.
    const resize = new ResizeObserver(() => {
      const target = findTarget.current;
      if (target && area.clientHeight && area.contains(target.startContainer)) {
        visible = true;
        locate(target);
      } else follow();
    });
    resize.observe(area);
    area.addEventListener('load', follow, true);
    area.addEventListener(tableLayout, follow);
    return () => {
      resize.disconnect();
      area.removeEventListener('load', follow, true);
      area.removeEventListener(tableLayout, follow);
    };
  }, [scroll]);
  async function action(fn: () => Promise<void>) {
    if (busy) return;
    lock(true);
    warn('');
    try {
      await fn();
    } catch (e) {
      warn(e instanceof Failure ? e.message : '状态未确认，请刷新核对。');
    } finally {
      lock(false);
    }
  }
  function reviewHistory(refreshList = false) {
    const reader = historyReader.current;
    if (!reader || reader.closed) return Promise.resolve(false);
    // A receipt check and a decision may be waiting for the same fresh read.
    return new Promise<boolean>((resolve) => {
      const earlier = nextReview.current;
      nextReview.current = (read) => {
        earlier?.(read);
        resolve(read);
      };
      const read = () => {
        if (!reader.closed) arrived((n) => n + 1);
      };
      // Refresh the count at the same time as the expired card. A current
      // workspace already triggers a history read through its new tick.
      if (refreshList) void refresh().catch(read);
      else read();
    });
  }
  const perform = (op: 'answer' | 'approve', data: Record<string, unknown>) =>
    action(async () => {
      const reader = historyReader.current;
      try {
        await api(op, { ...target, ...data });
      } catch (e) {
        if (!reader || reader.closed || !stillHere()) return;
        const ended = e instanceof Failure && e.code === 'request_ended';
        warn(ended ? e.message : '上次操作未确认，请核对待办。');
        // Keep the old buttons disabled until a read started after this
        // decision completes. Never carry the decision over to a new ID.
        await reviewHistory(ended);
        return;
      }
      await refresh();
    });
  const queue = t.mode === 'queue';
  const blocked = busy || readingImage || draft.pending || !sourceReady;
  function stillHere() {
    return (
      alive.current && online.current && headEpoch.current === epoch && head.current?.transcript === h?.transcript
    );
  }
  const unknown = unresolved(draft);
  const gateway = isGateway(agent);
  async function checkPrevious() {
    const reader = historyReader.current;
    const { nonce, queue } = draft;
    if (!reader || !nonce || blocked || changed || !stillHere()) return 'unavailable' as const;
    const result = await drafts.review(key, nonce, {
      current: () =>
        !reader.closed && !changedSource(drafts.get(key) || blank, epoch, head.current?.transcript ?? null),
      receipt: gateway ? undefined : () => api<Receipt>('receipt', { ...target, nonce, queue }),
      history: reviewHistory,
    });
    const latest = drafts.get(key);
    if (!reader.closed && stillHere() && latest?.nonce === nonce && latest.receipt === 'accepted') {
      confirmSend(nonce);
      arrived((v) => v + 1);
    }
    return result;
  }
  function returnToDraft() {
    // A modal dialog makes the composer inert until it has closed.
    requestAnimationFrame(() => {
      if (alive.current) input.current?.focus({ preventScroll: true });
    });
  }
  const [startMain, beginMain] = useState(false);
  const fresh = !!(local && t.canStartMain && startMain);
  const canWrite = write && (t.mode !== 'watch' || fresh);
  // Once the list reports the same occupancy, the line under the composer
  // already explains it, or offers the queue instead of waiting.
  const heldHere = draft.refusal === 'send_in_use' && (queue || (!canWrite && t.reason === 'in_use'));
  const refusal = draft.receipt === 'rejected' && draft.refusal && !heldHere ? refusalText(draft.refusal) : undefined;
  const emptyNotice = emptyConversationNotice(chatText, canWrite, queue);
  const composing = useRef(false);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field || !canWrite) return;
    const original = drafts.get(key);
    const position = original && draftPositions.get(original);
    // Restore before paint without focusing. While this editor is mounted,
    // the browser owns the live selection, including IME and pointer edits.
    if (position && original?.text === field.value) {
      field.setSelectionRange(position.start, position.end, position.direction);
      field.scrollTop = position.top;
    }
    return () => {
      const current = drafts.get(key);
      if (current?.text && current.text === field.value) {
        // An unfinished IME range is not a selection to replace on return.
        draftPositions.set(current, {
          start: composing.current ? field.selectionEnd : field.selectionStart,
          end: field.selectionEnd,
          direction: composing.current ? 'none' : field.selectionDirection,
          top: field.scrollTop,
        });
      }
      composing.current = false;
    };
  }, [drafts, key, canWrite]);
  const images = local && agent.images && canWrite && !queue;
  const imageIssue = draft.image && imageRestriction(queue, images);
  const heldImages = useRef(images);
  useLayoutEffect(() => {
    if (!offline) heldImages.current = images;
  }, [images, offline]);
  function attach(files: FileList) {
    if (files.length === 0) return;
    if (!images) return warn('当前对话不支持发送图片。');
    if (draft.pending || unknown || changed) return warn('请先确认当前对话和上一条消息。');
    const f = files[0];
    if (files.length !== 1) return warn('一次可以添加一张图片。');
    if (!f.size || f.size > 5 * 1024 ** 2 || !/^image\/(png|jpeg|webp)$/.test(f.type))
      return warn('请选择不超过 5 MB 的 PNG、JPEG 或 WebP 图片。');
    const reader = new FileReader();
    const prior = picking.current;
    picking.current = reader;
    prior?.abort();
    reading(true);
    warn('');
    const before = drafts.get(key)?.nonce;
    reader.onloadend = () => {
      if (!alive.current || picking.current !== reader) return;
      picking.current = undefined;
      reading(false);
      if (drafts.get(key)?.nonce !== before) return;
      const content = typeof reader.result === 'string' && reader.result.split(',')[1];
      if (!content) return warn('图片读取失败，请重新选择。');
      edit({
        image: {
          name: f.name || '图片',
          type: 'image',
          mimeType: f.type,
          content,
        },
      });
    };
    reader.readAsDataURL(f);
    input.current?.focus({ preventScroll: true });
  }
  const submit = async () => {
    if (
      !canSendText ||
      !!picking.current ||
      blocked ||
      !stillHere() ||
      changed ||
      unknown ||
      !canWrite ||
      (!queue && (active || deciding)) ||
      imageIssue
    )
      return;
    const command = unsentCommand(outgoingText(draft), agent.backend);
    if (command) return warn(chatText('This Agent does not support {{command}}.', { command }));
    const sent = drafts.begin(key, queue, h?.messages.at(-1)?.id, transcript, epoch);
    if (!sent) return;
    confirmSend('');
    const { nonce } = sent;
    justSent.current = nonce;
    if (!queue && !fresh) expectReply(nonce);
    stick.current = true;
    warn('');
    input.current?.focus({ preventScroll: true });
    let result: Receipt;
    let refused: SendRefusal | undefined;
    try {
      result = await api<Receipt>(fresh ? 'send' : t.mode, {
        ...target,
        ...(fresh && { startMain: true }),
        nonce,
        text: sent.text,
        image: sent.image,
      });
    } catch (e) {
      // Both prove the message was never dispatched. Everything else is unknown.
      if (e instanceof Failure && isSendRefusal(e.code)) refused = e.code;
      result = {
        status: refused || (e instanceof Failure && e.status === 403) ? 'rejected' : 'unknown',
      };
    }
    drafts.settle(key, nonce, result.status, refused);
    if (!alive.current) return;
    // An uncertain turn may be confirmed while the four-second placeholder
    // is still alive. Don't bring back “sending” when the real row appears.
    if (result.status === 'unknown' || result.status === 'rejected')
      expectReply((waiting) => (waiting === nonce ? '' : waiting));
    if (!fresh) arrived((n) => n + 1);
    void refresh().catch(() => {
      if (alive.current) mark(true);
    });
  };
  const artifactIssue = !local || agent.machine
    ? '请在原电脑上查看'
    : offline || stale || verified !== epoch ? '连接恢复后可查看' : undefined;
  const open = (item: FilePart) =>
    action(async () => {
      if (item.content) preview(item);
      else if (item.artifactId && !artifactIssue) {
        const reader = historyReader.current;
        const result = await api<FilePart>('artifact', { ...target, artifactId: item.artifactId });
        if (reader && !reader.closed && online.current && head.current?.transcript === h?.transcript)
          preview(result);
      }
    });
  const history = useMemo(() => {
    const combined = pages.concat(h?.messages || []);
    return openClaw ? gatewayTimeline(combined) : combined;
  }, [h, pages, openClaw]);
  const all = useMemo(
    () => withoutDirectiveRows(pendingTimeline(history, h?.transcript, changed ? undefined : draft.previous, echo)),
    [history, h?.transcript, changed, draft.previous, echo],
  );
  const groups = useMemo(() => fileGroups(history), [history]);
  useEffect(() => {
    if (!h || stale || offline || verified !== epoch) return;
    if (local) indexFiles(filePreviews(groups));
    if (reveal) {
      showFiles(true);
      revealed();
    }
  }, [h, groups, reveal, stale, offline, verified, epoch, local]);
  async function loadEarlier() {
    if (!cursor || loadingPage || paging.current || offline || !list.current) return;
    paging.current = true;
    const generation = pageGeneration.current;
    setLoadingPage(true);
    setPageError('');
    try {
      const page = await api<History>('history', { ...target, cursor });
      if (!list.current || generation !== pageGeneration.current) return;
      if (page.transcript !== head.current?.transcript || page.cursor === cursor) {
        setPageError('记录已更新，请刷新后再试。');
        return;
      }
      restore.current = stick.current ? undefined : preserveReadingPosition(list.current);
      loaded.current = true;
      if (joining) {
        const merged = bridgeReset(pages, page.messages);
        prepend(merged.rows);
        older(merged.keptPrefix ? priorAnchor.current : page.cursor);
        if (!merged.keptPrefix) priorAnchor.current = page.before;
        join(undefined);
      } else {
        priorAnchor.current = page.before;
        prepend((rows) => page.messages.concat(rows));
        older(page.cursor);
      }
    } catch (e) {
      if (!list.current || generation !== pageGeneration.current) return;
      if (e instanceof Failure && e.code === 'history_changed') void refresh().catch(() => {});
      setPageError(
        e instanceof Failure && ['history_changed', 'archive_unavailable'].includes(e.code)
          ? e.message
          : '更早的消息加载失败',
      );
    } finally {
      paging.current = false;
      setLoadingPage(false);
    }
  }
  const visibleRows = useRef(all);
  useLayoutEffect(() => {
    const area = list.current;
    if (!area) return;
    return () => {
      if (!stick.current && !resume.current && area.clientHeight) {
        scrolls.delete(key);
        scrolls.set(key, {
          ...rememberRow(area, visibleRows.current, head.current?.transcript),
          end: readEnd.current,
        });
        if (scrolls.size > 80) scrolls.delete(scrolls.keys().next().value!);
      }
    };
  }, []);
  useLayoutEffect(() => {
    visibleRows.current = all;
    const area = list.current;
    if (!area || !h || !area.clientHeight) return;
    if (resume.current && resume.current.transcript !== h.transcript) stick.current = true;
    if (stick.current) bottom();
    else {
      if (resume.current) {
        if (returnToRow(area, resume.current, all, !!cursor && scroll.canFill)) {
          resume.current = undefined;
          setAway(!following(area));
        }
      } else {
        restore.current?.();
        // A chapter jump can land just inside the normal scroll threshold
        // without following. Show the return cue once the reply grows.
        if (!away && !following(area)) setAway(true);
      }
      scroll.position(area);
    }
    restore.current = undefined;
  }, [h, echo, pages]);
  useEffect(() => {
    const area = list.current;
    if (
      area &&
      h &&
      cursor &&
      !offline &&
      !stale &&
      !loadingPage &&
      !pageError &&
      !document.hidden &&
      (joining || (finding === undefined && scroll.fill(area)))
    )
      void loadEarlier();
  }, [h, cursor, joining, offline, stale, loadingPage, pageError]);
  const events: RowActions = {
    retry: () => void loadEarlier(),
    find: () => search(true),
    findQuote: (button, terms) => {
      const area = list.current;
      if (!area?.contains(button)) return;
      find({ button, terms, top: quoteTop(button, area), away });
    },
    dismiss: () => {
      if (input.current) input.current.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement)?.blur?.();
    },
    open,
    forward: (text) => {
      if (!local || offline || stale || !h || epoch !== verified) return warn('请等对话重新连接后再转交。');
      window.getSelection()?.removeAllRanges();
      forward({
        text, source: key, epoch,
        valid: stillHere,
      });
    },
    copy: (m) =>
      action(async () => {
        await navigator.clipboard.writeText(m.text);
        copy(m.id);
      }),
    record: (turn) => {
      if (recording && recordTurn?.key === turn.key) return setRecording(0);
      recordPin.current = new Set(turn.ids);
      setRecording((n) => (n < 0 ? 1 : n) + 1);
    },
    invalidSelection: () => warn('请只选中一条消息里的正文。'),
    reply: (text) => {
      const current = drafts.get(key) ?? blank;
      if (current.quote) return warn('草稿已有引用。可以编辑或取消当前引用。');
      const quote = { text };
      if (outgoingText({ text: current.text, quote }).length > MAX_MESSAGE_CHARS)
        return warn('这段引用太长，请选中需要的部分。');
      window.getSelection()?.removeAllRanges();
      warn('');
      edit({ quote });
      input.current?.focus({ preventScroll: true });
    },
  };
  const actions = useRef(events);
  useLayoutEffect(() => {
    actions.current = events;
  });
  const active = t.active || !!h?.run;
  const turns = useMemo(() => buildTurns(all, active), [all, active]);
  const liveTurn = active ? turns.find((turn) => turn.live) : undefined;
  const recordTurn = recording ? findTurn(turns, recordPin.current) : undefined;
  const historySearch = canFind && !offline && !stale;
  function beginFind() {
    if (historySearch) {
      search(true);
      return;
    }
    const area = list.current;
    if (!area?.querySelector(bubbleSelector)) return;
    const selected = window.getSelection();
    const bubble = selected?.anchorNode?.parentElement?.closest(bubbleSelector);
    const inChat = bubble && area.contains(bubble) && bubble.contains(selected?.focusNode ?? null);
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    find(inChat && selected ? selected.toString().trim().slice(0, 256) : '');
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      const area = list.current;
      if (
        !area?.clientHeight || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
        e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'f' ||
        document.querySelector('dialog[open]') || document.activeElement?.closest('.record')
      ) return;
      if (finding === undefined && !historySearch && !area.querySelector(bubbleSelector)) return;
      e.preventDefault();
      if (typeof finding === 'object') {
        returnFocus.current = findTrigger.current;
        find(finding.terms[0]);
      } else if (finding !== undefined) {
        const input = area.closest('.chatMain')?.querySelector<HTMLInputElement>('.chatFind input');
        input?.focus();
        input?.select();
      } else beginFind();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  useEffect(() => {
    if (recordTurn) for (const id of recordTurn.ids) recordPin.current.add(id);
    else if (recording && h) setRecording(0);
  }, [recordTurn, recording, h]);
  const work = useMemo<WorkLayout>(() => {
    const layout: WorkLayout = {
      folded: new Set(),
      after: new Map(),
      events: new Map(),
      open: recordTurn?.key,
      earlier: !!cursor,
    };
    for (const turn of turns) {
      turn.folded.forEach((row) => layout.folded.add(row));
      for (const e of turn.entries) if (e.type === 'event') layout.events.set(e.row, { label: e.label, turn });
      if (!turn.live) layout.after.set(turn.anchor >= 0 ? turn.anchor : turn.last, turn);
    }
    return layout;
  }, [turns, recordTurn?.key, cursor]);
  const liveStepRunning = !!liveTurn?.steps.some((step) => step.status === 'running');
  const deciding = !!(h?.questions.length || h?.approvals.length);
  const remoteRequest = (!local || !!agent.machine) && !offline && needing(t);
  const waiting = deciding || remoteRequest;
  const tail = all.at(-1);
  const streaming = h?.run?.text ? sanitizeDisplayText(h.run.text) : '';
  const saved = savedPart(tail, streaming);
  const inHistory = saved === 'all';
  const showingStream = !inHistory && !liveStepRunning && canShowLiveText(streaming);
  useLayoutEffect(() => {
    if (!h || offline || stale || verified !== epoch) return;
    const end = readEnd.current;
    if ((!away && stick.current) || end?.epoch !== epoch || end.transcript !== h.transcript)
      readEnd.current = rememberEnd(all, work.folded, epoch, h.transcript);
  }, [h, all, work.folded, away, offline, stale, verified, epoch]);
  function latestNotice() {
    if (!away || !h || offline || stale || verified !== epoch) return;
    if (!local || agent.machine) {
      if (needing(t)) return '原设备有待办';
    } else if (h.approvals.length) return '查看审批请求';
    else if (h.questions.length) return '查看提问';
    if (hasNewReply(readEnd.current, all, work.folded, epoch, h.transcript)) return '查看新回复';
    if (showingStream) return '查看实时回复';
  }
  const notice = latestNotice();
  const awaitingSnapshot =
    !!awaiting && awaiting === tail?.idempotencyKey && tail.role === 'user' && !unknown;
  const replySaved = !h?.run && tail?.role === 'assistant' && tail.id === completed.current;
  const progress =
    !offline &&
    !stale &&
    !deciding &&
    !replySaved &&
    (active || awaitingSnapshot || (!!draft.pending && !!echo));
  // A stop belongs to this run even while its timeline and partial answer
  // change. A delayed acknowledgement must never lock the next run.
  const stopOwner = useMemo(
    () => sourceReady && local && canWrite && !queue && h?.run?.stoppable ? { runId: h.run.runId } : undefined,
    [sourceReady, local, canWrite, queue, key, epoch, transcript, h?.run?.stoppable, h?.run?.runId],
  );
  const [stopRequest, setStopRequest] = useState<StopRequest>();
  const stopping = stopNotice(stopRequest, stopOwner, chatText);
  async function requestStop() {
    const reader = historyReader.current;
    if (!stopOwner || blocked || stopping?.pending || !reader || reader.closed || !stillHere()) return;
    const pending = { owner: stopOwner, pending: true };
    setStopRequest(pending);
    warn('');
    const current = () => !reader.closed && stillHere() && head.current?.run?.runId === stopOwner.runId;
    try {
      await api('abort', { ...target, runId: stopOwner.runId });
    } catch (e) {
      setStopRequest((request) => request === pending ? undefined : request);
      if (current()) warn(e instanceof Failure ? e.message : chatText('Could not stop the task. Check its status and try again.'));
      return;
    }
    setStopRequest((request) => request === pending ? { owner: stopOwner, pending: false } : request);
    if (current()) await refresh().catch(() => { if (current()) arrived((n) => n + 1); });
  }

  // A footer appearing or a reply slot collapsing can shrink the scroll
  // range without a new history object. Register the clamped position
  // before the browser emits its scroll event. Otherwise it looks like
  // the user scrolled up and triggers an older page or a stray down arrow.
  useLayoutEffect(() => {
    const area = list.current;
    if (!area || !area.clientHeight || !stick.current) return;
    area.scrollTop = area.scrollHeight;
    scroll.position(area);
  }, [
    scroll,
    progress,
    stopping?.label,
    active,
    deciding,
    remoteRequest,
    offline,
    stale,
    changed,
    error,
    draft.pending,
    draft.receipt,
    draft.image,
    draft.quote,
  ]);
  return (
    <section
      className={'conversation' + (recordTurn ? ' recording' : '')}
      aria-labelledby="chat-title"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = images ? 'copy' : 'none';
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        attach(e.dataTransfer.files);
      }}
    >
      <div className="chatMain">
      <header className="chatbar">
        <button
          className="back"
          aria-label="返回对话"
          onClick={() => {
            find(undefined);
            back();
          }}
        >
          <ArrowLeft />
        </button>
        <span className={'presence' + (active && !offline && !stale ? ' running' : '')}>
          <Avatar agent={agent} />
        </span>
        <div className="fill">
          <ChatTitle heading title={listTitle(t, agent)} ordinal={ordinal} />
          <small>
            {offline || stale ? (
              <button
                className="recover"
                disabled={busy}
                onClick={() =>
                  action(async () => {
                    await refresh();
                  })
                }
              >
                <RotateCw />
                正在自动重连 <span>重试</span>
              </button>
            ) : peer ? (
              <span
                className="chatContact"
                data-local-project={local && !agent.machine && !connection && projectOrdinal ? true : undefined}
                data-device-project={projectOnDevice || undefined}
                title={context}
              >
                <span><span className="chatProduct">{product} · </span><bdi>{peer.short}</bdi></span>
                {peer.ordinal && <span className="number">{' ' + peer.ordinal}</span>}
                {source && <span className="source"> · {projectOnDevice ? project : source}</span>}
                {projectOnDevice && <span className="number">{' #' + projectOrdinal}</span>}
              </span>
            ) : [product, source].filter(Boolean).join(' · ')}
          </small>
        </div>
        <button
          className="subtle contentsButton"
          aria-label="对话目录"
          title="对话目录"
          aria-haspopup="dialog"
          onClick={() => {
            if (list.current) showOutline(visibleOutline(list.current, names[agent.backend]));
          }}
        >
          <List />
          <span>目录</span>
        </button>
        <button
          ref={findTrigger}
          className={'subtle findChat' + (historySearch ? ' history' : '')}
          aria-label={historySearch ? '查找聊天记录' : '查找当前对话'}
          aria-keyshortcuts="Meta+F Control+F"
          title={historySearch ? '查找聊天记录' : '查找已加载的消息'}
          onClick={beginFind}
        >
          <Search />
        </button>
        <HeaderTools context={peer ? context : undefined}>
          {newChat && (
            <button className="subtle" aria-label="新对话" title="新对话" onClick={newChat}>
              <SquarePen />
              <span className="menuLabel">新对话</span>
            </button>
          )}
          {togglePin && (
            <button
              className="subtle pinChat"
              aria-pressed={pinned}
              title={(pinned ? '取消置顶' : '置顶对话') + (local && !agent.machine ? '' : '（仅本次访问）')}
              aria-label={pinned ? '取消置顶' : '置顶对话'}
              disabled={busy || offline}
              onClick={() =>
                action(async () => {
                  try {
                    await togglePin();
                  } catch {
                    warn('未能确认置顶状态，请刷新后重试。');
                  }
                })
              }
            >
              <Pin />
              <span className="menuLabel">{pinned ? '取消置顶' : '置顶对话'}</span>
            </button>
          )}
          {switchChat && (
            <button
              className="subtle"
              title={t.direct === 'main' ? '其他会话' : '返回主对话'}
              disabled={offline}
              onClick={switchChat}
            >
              {t.direct === 'main' ? <HistoryIcon /> : <MessagesSquare />}
              <span>{t.direct === 'main' ? '其他会话' : '主对话'}</span>
            </button>
          )}
          <button className="subtle" aria-label="交付物" title="交付物" onClick={() => showFiles(true)}>
            <FolderOpen />
            <span className="fileLabel">交付物</span>
          </button>
        </HeaderTools>
        {finding !== undefined && list.current && (
          <ChatFind key={typeof finding} area={list.current} initial={finding} locate={locate} release={releaseMatch} close={endFind} />
        )}
      </header>
      <div className="timelineWrap">
        <div
          className="timeline"
          role="region"
          aria-label="聊天记录"
          tabIndex={0}
          ref={list}
          onWheel={releaseMatch}
          onTouchMove={releaseMatch}
          onKeyDown={(e) => {
            if (typeof finding !== 'object' || e.key !== 'Escape' || e.defaultPrevented ||
                e.nativeEvent.isComposing || e.keyCode === 229 || document.querySelector('dialog[open]')) return;
            e.preventDefault();
            e.stopPropagation();
            endFind();
          }}
          onClickCapture={(e) => {
            if (!stick.current || !(e.target instanceof Element) || !e.target.closest('summary')) return;
            const previous = list.current?.scrollHeight ?? 0;
            requestAnimationFrame(() => {
              const area = list.current;
              if (area && area.scrollHeight - previous < area.clientHeight * 0.45) bottom();
            });
          }}
          onScroll={(e) => {
            const a = e.currentTarget;
            if (!a.clientHeight || scroll.atPosition(a)) return;
            // Electron can deliver a clamped scroll before ResizeObserver
            // when resizing the window, sidebar or multi-line composer.
            if (scroll.resized(a)) {
              if (stick.current) a.scrollTop = a.scrollHeight;
              scroll.position(a);
              return;
            }
            releaseMatch();
            resume.current = undefined;
            const edge = scroll.move(a);
            stick.current = following(a) && edge !== 'older';
            if (edge === 'older' && !pageError && !stale) void loadEarlier();
            if (edge === 'latest') checkLatest();
            setAway(!stick.current);
            if (stick.current) {
              scrolls.delete(key);
              readVisible(a);
            }
          }}
        >
          {cursor && !joining && (
            <div className="historyNav">
              {pageError && <span role="status">{pageError}</span>}
              <button
                className="older"
                disabled={loadingPage || offline}
                onClick={() => {
                  stick.current = false;
                  resume.current = undefined;
                  setAway(true);
                  void loadEarlier();
                }}
              >
                {loadingPage ? '正在加载…' : pageError ? '重试' : '查看更早的消息'}
              </button>
            </div>
          )}
          {!h && !offline && !stale && <div className="stamp loading">正在读取对话…</div>}
          {!h && (offline || stale) && (
            <div className="empty">
              <CloudOff />
              <p>连接恢复后会自动加载消息</p>
            </div>
          )}
          {h &&
            !all.length &&
            !active &&
            !deciding &&
            !t.attention &&
            !cursor &&
            !progress && (
              <div className="empty firstChat">
                <span aria-hidden="true">
                  <Avatar agent={agent} />
                </span>
                {emptyNotice === null ? <FirstChatTitle name={recipient} /> : <h2>{emptyNotice}</h2>}
                {emptyNotice === null && !changed && !unknown && !agent.issue && !blocked && (
                  <div className="starters" hidden={!roomForStarter(draft)}>
                    <p>{starters.hint}</p>
                    {starters.messages.map((text) => (
                      <button
                        key={text}
                        onClick={() => {
                          if (!roomForStarter(drafts.get(key) ?? blank)) return;
                          edit({ text });
                          input.current?.focus({ preventScroll: true });
                        }}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          <TimelineRows
            all={all}
            work={work}
            questions={h?.questions}
            actions={actions}
            local={local}
            artifactIssue={artifactIssue}
            canWrite={canWrite}
            canFind={canFind}
            copied={copied}
            retryId={pageError ? joining : undefined}
            retryDisabled={offline || loadingPage}
            replyDisabled={!!(busy || draft.pending || unknown || changed)}
            seed={seed}
            liveTail={inHistory}
            hideTail={showingStream && saved === 'beginning'}
            sentId={justSent.current}
            replyId={lastReply.current}
            delivery={
              draft.pending
                ? 'sending'
                : !unknown
                  ? 'sent'
                  : draft.receipt === 'rejected'
                    ? 'rejected'
                    : 'unknown'
            }
          />
          {showingStream && (
            <article className={'stream ' + readingClass(streaming)} aria-label="正在回复">
              <PacedBubble text={streaming} live seed={seed} />
            </article>
          )}
          {(progress || (active && deciding && !offline && !stale)) &&
            (!showingStream || (waiting && !!liveTurn?.steps.length)) && (
              <LiveWork
                turn={liveTurn}
                all={all}
                said={liveStepRunning ? streaming : undefined}
                thought={h?.run?.thought}
                stopping={stopping?.label}
                waiting={waiting}
                sending={!active}
                open={liveTurn ? () => actions.current.record(liveTurn) : undefined}
                expanded={!!liveTurn && recordTurn?.key === liveTurn.key}
              />
            )}
          {remoteRequest && <p className="note">{remoteRequestText(t.attention, machine).note}</p>}
          {h?.partial && <p className="note">未能核对全部待办，请查看原应用。</p>}
          <fieldset disabled={blocked}>
            {h?.questions.map((q) => (
              <Question key={q.id} q={q} reply={(answer) => perform('answer', { answer, ref: q.id })} />
            ))}
            {h?.approvals.map((a) => (
              <ApprovalCard
                key={a.id}
                item={a}
                decide={(decision) => perform('approve', { ref: a.id, decision })}
              />
            ))}
          </fieldset>
        </div>
        {away && (
          <button
            className={notice ? 'latest updated' : 'latest'}
            aria-live="polite"
            aria-atomic="true"
            onClick={(e) => {
              if (!e.detail) list.current?.focus({ preventScroll: true });
              bottom();
              checkLatest();
            }}
          >
            <ArrowDown aria-hidden="true" />
            {notice ?? '回到最新消息'}
          </button>
        )}
      </div>
      <footer className="composer">
        {progress && showingStream && stopping && (
          <div className="note" role="status">{stopping.label}</div>
        )}
        {error && (
          <div role="alert" className="notice">
            {error}
            <button aria-label="关闭提示" onClick={() => warn('')}>
              <X />
            </button>
          </div>
        )}
        {draft.pending && (changed || queue || fresh) && (
          <div className="note" role="status">
            {changed ? '正在等待原对话的发送结果…' : queue ? '正在加入队列…' : '正在发送…'}
          </div>
        )}
        {confirmed && !changed && !offline && !stale && (!draft.nonce || draft.nonce === confirmed) && (
          <div className="note" role="status">
            已确认上一条发送成功
          </div>
        )}
        {canWrite && changed && sourceReady && !unknown && !draft.pending && (
          <ReplacedDraft
            key={JSON.stringify([epoch, h.transcript])}
            draft={draft}
            blocked={!!blocked}
            resolve={(choice) => {
              if (blocked || !stillHere()) return;
              drafts.resolveSource(key, draft, epoch, h.transcript ?? null, choice);
              returnToDraft();
            }}
          />
        )}
        {write &&
          draft.receipt &&
          draft.receipt !== 'accepted' &&
          (!changed || unknown) &&
          (unknown ? (
            <PendingDelivery
              key={JSON.stringify([draft.nonce, epoch, h?.transcript, offline, changed])}
              draft={draft}
              reason={refusal}
              changed={changed}
              blocked={!!blocked}
              busy={busy}
              check={checkPrevious}
              release={() => {
                drafts.dismiss(key, draft.nonce!);
                returnToDraft();
              }}
              restore={() => {
                if (changed || changedSource(drafts.get(key) || blank, epoch, head.current?.transcript ?? null))
                  return;
                drafts.restore(key);
                returnToDraft();
              }}
            />
          ) : draft.receipt === 'rejected' ? (
            <div className={refusal ? 'note refusal' : 'note'} role="status">
              {refusal
                ? `${chatText('Not sent')} · ${refusal}`
                : heldHere && !canWrite ? chatText('Not sent') : '未发送，已放回输入框。'}
            </div>
          ) : sourceReady && draft.queuedText ? (
            <QueuedDelivery key={draft.nonce} text={draft.queuedText} />
          ) : null)}
        {local && t.canStartMain && (
          <div className="note">
            上方是 Hermes 原有的只读记录。发送后会开启独立主对话，不带入这些消息。
            {!fresh && (
              <button className="link" onClick={() => beginMain(true)}>
                开启主对话
              </button>
            )}
          </div>
        )}
        {!canWrite ? (
          local && t.canStartMain ? null : (
            <div className={write ? 'note' : 'note readOnlyAccess'}>
              {!write
                ? '本次网页访问为只读'
                : t.reason === 'in_use'
                  ? '原应用正在使用这条对话，可在这里跟进进度。'
                  : '暂时只能查看这条对话。'}
              {write && (length > 0 || draft.image) ? ' 草稿已保留，恢复发送后可继续编辑。' : null}
            </div>
          )
        ) : (
          <>
            {imageIssue && !offline && !stale && !changed && !unknown && (
              <div className="note" role="status">{imageIssue}</div>
            )}
            {queue && (!draft.receipt || heldHere) && !draft.image && (
              <div className="note">原应用正在使用这条对话。新消息将加入原队列，执行时间由 Codex 决定。</div>
            )}
            {draft.quote && (
              <QuotePreview
                quote={draft.quote}
                note={draft.text}
                onChange={(quote, pointer) => {
                  if (drafts.get(key)?.quote !== draft.quote) return;
                  edit({ quote });
                  warn('');
                  // Only the editor has a modal to close. Deferring a direct
                  // removal would steal the user's next keyboard selection.
                  if (quote) returnToDraft();
                  else if (!pointer || !touchWeb?.matches) input.current?.focus({ preventScroll: true });
                }}
              />
            )}
            {pasteBlocked && (
              <div role="alert" className="notice">
                文字太长，未粘贴。请分段粘贴。
                <button
                  aria-label="关闭粘贴提示，保留原草稿"
                  onClick={() => {
                    blockPaste(false);
                    input.current?.focus({ preventScroll: true });
                  }}
                >
                  <X />
                </button>
              </div>
            )}
            {length > MAX_MESSAGE_CHARS && (
              <div role="alert" className="note">发送前请缩短 {length - MAX_MESSAGE_CHARS} 个字符。</div>
            )}
            {draft.image && (
              <div className="attachment">
                <button
                  className="inspect"
                  title="预览图片"
                  aria-label="预览图片"
                  onClick={() => preview(draft.image)}
                >
                  <img alt="" src={imageSource(draft.image)} />
                  <span>{draft.image.name}</span>
                </button>
                <button
                  className="remove"
                  title="移除图片"
                  aria-label="移除图片"
                  disabled={busy || draft.pending || unknown || readingImage}
                  onClick={() => {
                    edit({ image: undefined });
                    input.current?.focus();
                  }}
                >
                  <X />
                </button>
              </div>
            )}
            <div className="row">
              {(images || (offline && heldImages.current)) && (
                <>
                  <input
                    hidden
                    ref={upload}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      if (e.currentTarget.files) attach(e.currentTarget.files);
                      e.currentTarget.value = '';
                    }}
                  />
                  <button
                    className="round"
                    disabled={!images || busy || draft.pending || unknown || changed}
                    aria-label="添加图片"
                    onClick={() => upload.current?.click()}
                  >
                    <Plus />
                  </button>
                </>
              )}
              <div className="input">
                <textarea
                  ref={input}
                  rows={1}
                  maxLength={MAX_MESSAGE_CHARS}
                  value={draft.text}
                  disabled={!h && !stale && !offline}
                  onPaste={(e) => {
                    if (e.clipboardData.files.length) {
                      e.preventDefault();
                      attach(e.clipboardData.files);
                    } else if (!fitsPaste(e.currentTarget, e.clipboardData.getData('text/plain'))) {
                      e.preventDefault();
                      blockPaste(true);
                    }
                  }}
                  placeholder={
                    draft.image
                      ? '说说想让它看什么…'
                      : queue
                        ? draftCopy(chatText).composeOriginal
                        : deciding
                          ? '先写草稿，处理后再发…'
                          : active
                            ? '可以先写下下一条指令…'
                            : draft.quote
                              ? chatText('Add a comment…')
                              : '发消息给 ' + recipient + '…'
                  }
                  aria-label="消息"
                  enterKeyHint={touchWeb?.matches ? 'enter' : undefined}
                  onCompositionStart={() => { composing.current = true; }}
                  onCompositionEnd={() => { composing.current = false; }}
                  onChange={(e) => {
                    blockPaste(false);
                    edit({
                      text: e.target.value,
                      ...(draft.receipt === 'rejected' && !draft.echo && { receipt: undefined }),
                    });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && draft.quote && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      edit({ quote: undefined });
                      warn('');
                      return;
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      // Let a soft keyboard insert a newline without needing a modifier key.
                      if (touchWeb?.matches && !e.ctrlKey && !e.metaKey) return;
                      e.preventDefault();
                      if (!e.repeat) void submit();
                    }
                  }}
                />
                {progress && local && h?.run?.stoppable && !queue ? (
                  <button
                    className="primary send stop"
                    title={stopping?.action ?? '停止当前任务'}
                    aria-label={stopping?.action ?? '停止当前任务'}
                    disabled={blocked || stopping?.pending}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={requestStop}
                  >
                    <Square />
                  </button>
                ) : (
                  <button
                    className="primary send"
                    aria-label={queue ? '加入原队列' : '发送'}
                    disabled={
                      blocked ||
                      changed ||
                      !canSendText ||
                      unknown ||
                      (!queue && (active || deciding)) ||
                      !!imageIssue
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={submit}
                  >
                    {queue ? '加入原队列' : <ArrowUp />}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </footer>
      </div>
      {recordTurn && (
        <WorkRecord
          key={recording}
          turn={recordTurn}
          all={all}
          earlier={!!cursor}
          waiting={waiting}
          close={() => setRecording(0)}
        />
      )}
      {outline.length > 0 && <Outline entries={outline} close={() => showOutline([])} jump={jumpTo} />}
      {searching && canFind && (
        <Popup stable title="查找聊天记录" close={() => search(false)}>
          <MessageSearch target={target} inChat={list.current?.querySelector(bubbleSelector)
            ? (query) => {
                returnFocus.current = findTrigger.current;
                search(false);
                find(query);
              }
            : undefined} />
        </Popup>
      )}
      {file ? (
        <Popup title={file.name || '预览'} close={() => preview(undefined)}>
          <Preview item={file} />
        </Popup>
      ) : (
        files && (
          <Popup title="交付物" close={() => showFiles(false)}>
            <p className="fileSource">{listTitle(t, agent)} · {fileSource}</p>
            {groups.map(({ title, files }) => (
              <section className="fileGroup" key={title}>
                <h3>{title} <span>{files.length}</span></h3>
                {files.map((item, i) => (
                  <Thumbnail key={i} item={item} open={() => open(item)} artifactIssue={artifactIssue} />
                ))}
              </section>
            ))}
            {!groups.length && (
              <p>{h ? '已加载的消息里还没有附件。' : stale || offline ? '连接恢复后可查看附件。' : '正在读取对话…'}</p>
            )}
          </Popup>
        )
      )}
    </section>
  );
}
