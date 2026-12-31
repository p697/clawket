# Unified client architecture

The contract for the 4.0 client in [`unified-client.md`](unified-client.md) (product decisions, Chinese). Several people build against it at once, so every name, shape, number and owner below is binding. When code and this file disagree, fix one of them in the same pull request. Nothing here describes the 3.x path, which keeps its own rules. "Page" is `packages/ui` running in a WebView, a window or a browser. "Shell" is what hosts it. "Engine" is the process on a computer. "3.x" is every released app, Bridge, Relay and pairing.

## 1. Packages

| Path | Contents | May import from the workspace | Owner |
| --- | --- | --- | --- |
| `packages/inbox` | Shapes, keys, commands, phrases, access, layout, look, host protocol, replacement rule; history to turns, judging, Markdown syntax | `agent-protocol` | ui |
| `packages/link` | Noise [channel](#wire), wire format, invitation, sealing, fingerprint, limits | nothing (`@noble/*` only) | link |
| `packages/engine` | One inbox over every Agent on a computer | `inbox`, `link`, `bridge-core`, `agent-protocol`, `bridge-runtime` (its `./engine` export) | engine, except the link files below |
| `packages/ui` | The React DOM page, one source for phone, desktop and web | `inbox`, `link` | ui |
| `apps/link-worker` | Cloudflare Worker: blind rooms, push delivery | `link/limits` | link |
| `apps/bridge-cli` | Ships and supervises the engine beside the Bridges | what it has today, `engine`, `link` | engine; `clawket link` and the upgrade: link |
| `apps/desktop` | Electron shell, hosted web Worker, 3.x host child | what it has today (`agent-protocol`, `apps/mobile`, the CLI's `src/desktop`), `ui` build output, `engine`, `link`, `inbox` | engine; web Worker: link |
| `apps/mobile` | React Native shell, 3.x sources | what it has today, `inbox`, `link` (`invite`, `seal`, `fingerprint`, `dh`), `ui` build output | shell; `src/inbox-source`: 3.x; `src/link`: link |

- `packages/inbox/src/{say,types,key,commands,source,access,layout,look,host,replace}.ts` land first, in one pull request without consumers. A later change to one of them is its own small pull request that updates every consumer.
- `packages/link` knows no command, event or phrase. `packages/ui/src/source/link.ts` turns its channel into a `Source`; `packages/ui/src/source/shell.ts` does the same for what the shell carries (`{t: 'source'}`). The ui area owns both, and there is no third.
- `inbox` and `link` have no DOM library, Node, Electron, React Native or Expo import. Both are CommonJS packages consumed as TypeScript source, like `agent-protocol`; `apps/mobile` takes them as `file:` dependencies in both lockfiles, `scripts/setup-mobile-node-modules.mjs` links them, and `@noble` joins `transform` and `transformIgnorePatterns`. The phone lists `@noble/*` itself, because npm does not install the dependencies of a package outside its folder.
- `packages/inbox` exports `.`, `./markdown`, `./judge` and, for tests, `./route-cases`. The parser of Markdown comes only with `./markdown` and `./judge`, so that the 3.x phone, which imports `.`, stays free of it. `packages/engine` exports `.` (`startEngine`) and `./client` (attach, start if needed, commands; no Agent code). `packages/link` exports `.`, `./invite`, `./seal`, `./fingerprint`, `./dh`, `./limits`.
- In `packages/engine` the engine area owns state, receipts, queue, lock, hub, backends, platform, import and `moved` (`Host.replaces`, `Item.was`, hidden conversations), with `bridge-core/src/saved-pairings.ts` that reads the 3.x pairings; the link area owns `identity`, `devices`, `permissions`, `pairing`, `gate`, `tunnel`, `lan`, `room`, `http`, `shelf`, `bell`, `letter`, `push`, `actions`.
- Phone folders: `src/client` is the shell and the only WebView host with the bridge, `src/inbox-source` the 3.x source, `src/link` keys, upgrade and push. All desktop files stay under `apps/desktop/src`.
- `turn-model`, `tool-display`, `app-directives`, `markdown-fence` and `time-rhythm` live in `packages/inbox/src` with their tests, and the 3.x clients use them from there; `turn-model` takes `TurnKind`, `SystemEvent` and `Receipt` from `types.ts`. The Markdown syntax is `packages/inbox/src/markdown/syntax.ts`, which desktop and web of 3.x use too; `tests/markdown` holds both case files. No copy and no re-export stays behind.
- Every new package declares `AGPL-3.0-only` and lists the third-party notices of what it bundles. A string-loaded entry point is documented in the nearest rule file: the phone page in `native-build.md`, `engine.js` in the CLI distribution rules. `scripts/ci/import-boundaries.mjs` enforces the table; no Knip or license check is added.

## 2. Ids and keys

| Id | Form |
| --- | --- |
| Agent | A `BackendKind` value: `openclaw`, `hermes`, `codex`, `claude-code`, `pi`, `deepseek-harness`, `local-model`. An unknown one shows a neutral face and `Seat.name`. It never names a computer |
| Source | `here` the engine on this computer; `l` + first 16 hex of SHA-256(computer's 32-byte public key); `c` + first 16 hex of SHA-256(UTF-8 3.x connection id) |
| Conversation key | `agent:session` inside a source, `source/agent:session` in the page |
| Any other id from a source | `scopedId(source, id)` = `source/id` |

```ts
// packages/inbox/src/key.ts: the only code that builds or splits keys
export const isSourceId: (value: string) => boolean;                       // /^[a-z0-9]{1,24}$/
export function linkSource(sha256: Uint8Array): string;                    // the caller hashes: link/fingerprint
export function connectionSource(sha256: Uint8Array): string;
export function innerKey(agent: string, session: string): string;          // throws on an invalid part, like the two below
export function itemKey(source: string, inner: string): string;            export function scopedId(source: string, id: string): string;
export function splitInner(key: string): { agent: string; session: string } | undefined;
export function splitKey(key: string): { source: string; inner: string; agent: string; session: string } | undefined;
export function splitScoped(value: string): { source: string; id: string } | undefined;
```

- Split at the first `/`, then at the first `:`. The session is opaque, may contain both, and is compared byte for byte. Agent ids match `/^[a-z][a-z0-9-]{0,39}$/`.
- A key gets its prefix once, when an event enters the page, and loses it once, in `ask`. The phone shell keeps the table from source id to connection id. A connection id never enters the page.
- `Item.was` holds `<fingerprint>/<3.x sessionKey>` for each saved 3.x pairing that knew the conversation ([fingerprint](#10-replacing-a-3x-connection)). The engine computes it from the pairings' `sessions.json`, and on a join imports that pairing's `hidden` list as removed, so a conversation deleted on the phone stays gone. A 3.x row and a link row are the same conversation when the link's `Host.replaces` contains the 3.x source's `Host.fp` and either `was` contains `fp/session` or both sessions are equal (OpenClaw). Pins, read marks, drafts, favorites, notification routing and duplicate removal use this rule and nothing else.
- Two projects merge in the page only when both carry the same `repo`. Otherwise both stay, with the computer's name added when their names are equal.

## 3. Words

A source never sends a sentence for people. A plain string was written by an Agent or a person, or is a product name.

```ts
// packages/inbox/src/say.ts
export interface Say { readonly say: string; readonly with?: Readonly<Record<string, string | number | Say>> }
export type Text = string | Say;                   export const isSay: (value: unknown) => value is Say;
export interface Catalog { readonly language: string; readonly phrases: Readonly<Record<string, string>> }
export class Refused extends Error { constructor(readonly why: Say) }
export function createWord(catalogs: readonly Catalog[]): (text: Text | undefined) => string;
```

- A code is `group.name`. Groups: `seat tip doing step stop route error ask name file work quota model note state notify`. Every group has a worded `group.other`. A source may add names to a group at any time; a new group needs a new protocol version.
- An unknown code shows `group.other`; an unknown group shows `error.other`. Codes are looked up as own properties only. Nested phrases stop at depth 4. `{{name}}` is the placeholder, `count` picks the plural form (`_one`, `_other` and so on).
- Catalogs are `packages/inbox/src/locales/<language>.json` (codes) and `packages/ui/src/locales/<language>.json` (`page.name`), in the languages of `apps/mobile/src/i18n/supported-locales.js`. The inbox catalog is the list of codes: `check:ui-i18n` fails on a code used in source but missing there, on key, plural or placeholder differences, and on Chinese literals in `ui`, `inbox` and `engine` outside catalogs and test data.
- A sentence is never built from pieces. Text for a model is one fixed English sentence, never a code. `createWord` runs in the page, Electron and Node. The React Native shell passes a `Say` on unworded.
- Codes shared by areas: `error.uncertain` ([outcome unknown](#7-nonces-and-unknown-outcomes)), `error.handled` (already settled), `error.offline`, `error.locked`, `error.notCached`, `error.justFinished`, `error.queueFull`, `error.uploadGone`, `error.appBusy{app}`, `error.appStayed{app}`, `error.unsupported`, `error.viewOnly`, `error.ownerOnly`, `error.textOnly{app}`, the `route` codes under [Route](#route), `tip.openclaw.allowDevice`, `file.{gone,secret,blocked,large,failed}`.

## 4. Shapes

```ts
// packages/inbox/src/types.ts
export type AgentId = BackendKind | (string & {});
export type State = 'ask' | 'allow' | 'stuck' | 'done' | 'run' | 'idle';
export type TurnKind = 'command' | 'read' | 'edit' | 'search' | 'web' | 'browser' | 'memory' | 'schedule' | 'message' | 'plan' | 'agent' | 'mcp' | 'question' | 'other';
export type SystemEvent = 'gateway-restart' | 'system';
export type Place = { kind: 'none' } | { kind: 'project' | 'person'; id: string; name: string; icon?: string /* every icon is a ref, like Img.ref */;
  repo?: string /* hash of the normalized Git remote, equal on every computer */ };
export interface Via { id: string; name: Text; room?: string }                    // the channel it came from
export type ItemAction = 'rename' | 'archive' | 'remove' | 'reset' | 'model' | 'copy';
export interface Item {
  key: string; agent: AgentId; title: Text; place: Place; at: number; pinned: boolean; unread: boolean;
  state: State; line: Text;                // how it stands now
  mine: boolean; need?: Text;              // the user's turn, and what they have to do
  ask?: string; put?: true;                // id of the request being waited on; the user said no reply is needed
  main?: true; job?: true; via?: Via;      // an assistant's standing conversation; started by a schedule
  opens?: Text;                            // app that `official` opens; absent when there is none
  queued?: number; archived?: true; was?: string[]; parent?: string; // parent: key of the conversation that started this one
  may?: ItemAction[];                      // absent: the actions of its seat
  removeKind?: 'hide' | 'delete';          // required to offer removal, in addition to may
}
export type FileGone = 'gone' | 'secret' | 'blocked' | 'large' | 'failed';
export interface Img {
  ref?: string;                            // opaque, for Source.bytes; never parsed or built by the page
  name?: string; image: boolean; kind?: 'image' | 'video' | 'audio' | 'text' | 'doc' | 'folder';
  size?: number; w?: number; h?: number; secs?: number; gone?: FileGone;
  small?: true; odd?: true;                // a small version exists; browsers cannot draw the original
}
export interface Pr { id: string; title: string; url: string; state: 'open' | 'draft' | 'failed' | 'merged' | 'closed' }
export interface Step { title: Text; detail?: string; kind: TurnKind; failed?: true; running?: true; ms?: number; child?: string }
export type WorkEntry = { say: string } /* the Agent's own words */ | { event: SystemEvent } /* the page words it */ | { steps: Step[] };
export interface Receipt {
  ms?: number; did: { kind: TurnKind; n: number }[] /* two at most */; more?: true /* of more than two kinds only the first is named, beside the total; never when edits lead: then two are named and the rest is left out */;
  steps: number; failed: number;
  event?: SystemEvent; earlier?: true /* the page starts inside this turn */;
}
export interface Said {
  id: string; text: string; at?: number; files?: Img[]; failed?: Text | true; links?: Record<string, Img>; prs?: Pr[]; gave?: true /* handed over during the work */;
}
export interface Turn {
  id: string; reply: Said[]; note?: Text; work?: { receipt: Receipt; entries: WorkEntry[] }; model?: string; usage?: Usage;
  me?: { text: string; at?: number; files?: Img[]; nonce?: string; from?: Text /* someone else in a group */;
    wait?: 'steered' | 'official' /* accepted, not in the history yet */ };
}
export interface Live { runId: string; text: string; startedAt: number; doing?: Text; steps: number; said: string[]; there?: true /* the official app runs it: no Stop, no steering */ }
export interface Option { id: string /* goes back to the Agent */; label: Text; description?: string }
export interface Field {
  id: string; title: Text; header?: string; hint?: Text; prefill?: string;
  kind: 'choice' | 'text' | 'long' | 'yesno'; options: Option[]; custom: boolean; multi?: true;
}
export type Pick = 'once' | 'always' | 'deny';
export type Ask = { id: string; until?: number; viewOnly?: true } & (
  | { type: 'question'; message?: Text; fields: Field[] }
  | { type: 'approval'; title: Text; why?: Text; detail?: string /* shown complete */; where?: string /* folder or host */;
      kind: 'command' | 'file' | 'network' | 'app' | 'plan' | 'site' | 'browser' | 'other';
      picks: Pick[] /* what the Agent accepts; no other choice is ever drawn */ });
export type Agree = 'release' | 'quit';
export type Route = { note?: Text; textOnly?: Text /* why files cannot go now */ } & (
  | { how: 'send' } | { how: 'steer' } /* or wait, the user's choice */ | { how: 'wait'; why: Text }
  | { how: 'official'; app: Text } /* queued for the program that holds it: its name, or the Agent's */
  | { how: 'handover'; app: Text; cost: Agree; agreed: boolean }
  | { how: 'no'; why: Text; copy?: true; page?: NativePage['name'] });
export interface Queued {
  nonce: string; text: string; at: number; files?: Img[]; state: 'waiting' | 'sending' | 'held'; held?: Text;
  by?: string /* name of the other device that sent it */; replaces?: string[] /* nonces of steers the Agent gave back */;
}
export interface Unsure { nonce: string; text: string; at: number; files?: Img[]; received?: true /* the computer has it */ }
export interface Conv {
  key: string; item: Item; turns: Turn[]; cursor?: string; live?: Live; asks: Ask[]; route: Route;
  queued: Queued[] /* at most 10 */; unsure: Unsure[] /* newest 20 */;
  asOf: number;                            // the source's clock at reading
}
export interface Quota { id: string; label: Text; left: number; resets?: number; only?: true /* one model */; asOf?: number /* seen in a reply at that time, not read now */ }
export interface Member { id: string; name: string; icon?: string; main?: true }
export interface Seat {
  id: AgentId; name: Text /* product name, never translated; a phrase for `local-model`, which is no product */; note: Text; tip?: Text;
  state: 'connecting' | 'ready' | 'signed-out' | 'offline' | 'absent' | 'outdated' | 'denied' | 'failed';
  members?: Member[];                                                             // its assistants
  place: 'project' | 'person' | 'none'; folders?: Text;                           // where a new conversation goes; why not any folder
  takes: { images: boolean; files: boolean }; may: ItemAction[];
  models: 'each' | 'shared' | 'none'; modelHint?: Text; modes?: true;             // modes: `permissions` works
  quota?: Quota[]; account?: string; // hash of the provider's opaque account id, never of an address, so one account on two computers shows one quota; none for Claude Code, whose newest `asOf` wins
}
export interface Grant { agent: AgentId; roots?: string[] /* absolute folders; absent: the whole Agent */ }
export type Scope = 'all' | Grant[];
export type DeviceKind = 'phone' | 'tablet' | 'web' | 'desktop';
export interface Device {
  id: string; name: string; kind: DeviceKind; at: number; seen: number; write: boolean; scope: Scope;
  push?: { need: boolean; done: boolean; body: boolean };
}
export interface Me { id: string; owner: boolean; write: boolean; limited?: true /* `more` can ask for the rest */ }
export interface Near { host: string; port: number }
export type Feature = 'conv' | 'create' | 'find' | 'list' | 'models' | 'speed' | 'quota' | 'skills' | 'upload' | 'files' | 'prs'
  | 'official' | 'push' | 'archive' | 'remove' | 'reset' | 'permissions' | 'manage' | 'check' | 'update';
export interface Host {
  name: string; os?: 'mac' | 'windows' | 'linux';                                 // the computer, or the 3.x connection's label
  version: string; update?: { to?: string };                                      // shown to people, never compared
  since: number; onboarded: boolean; ready: boolean;                              // nothing before `since` is the user's turn or, from an engine, unread; ready: first full read done
  agents: Seat[]; can: Partial<Record<Feature, true>>; devices: Device[];         // the owner gets all devices, a device only itself
  away?: { on: boolean; ok: boolean; why?: Text }; lan?: { on: boolean; ok: boolean; why?: Text }; // owner only. why: what the user has to do
  counts?: { day: number; three: number; week: number; all: number; mine: [number, number, number] }; // owner, for `setup.days`
  reach?: { relay: string; near: Near[] };                                        // read by packages/link
  replaces?: { agent: AgentId; fp: string }[]; fp?: string;                       // within the receiver's scope; a 3.x source's own
}
```

`Usage` and `BackendKind` come from `agent-protocol`, `NativePage` from `host.ts`. `PushReg` ([push](#18-push)) is in this file too.

### How a row is derived

`state`, first match on every source: a live question or attention `input` → `ask`; a live approval or attention `approval` → `allow`; the last run failed and nothing newer happened → `stuck`; a run is known to be active → `run`; `judge()` of the last complete reply → `ask`, `stuck` or `done`; unread → `done`; otherwise `idle`.

- `line`: the ask's title; `doing` while running; the judged line; the cleaned preview; empty. A preview is never judged, because it can be the user's own words and is cut.
- `judge()` picks its rules by the script of the last lines, not the app language. Without positive evidence the result is `done`: a missed question is better than a wrong call. Written examples in 19 languages allow no false `ask` or `stuck` and at most 5 % missed.
- `mine`: `put` is absent, `state` is `ask`, `allow` or `stuck`, and `at > Host.since`. A live ask counts whatever its time. A job, group or channel row counts only with a live ask. `put` ends when `at` moves or the user sends.
- Grouping uses `place`, `main`, `job` and `via`, never a displayed name. Actions come from `may`, never from the Agent's name. A source always lists its `main` rows, even before the first message.
- The home page shows `main` rows first and opens on All when every ready seat of every source is `openclaw`, `hermes` or `local-model`.
- Turns come from the shared `turn-model`. Rows copy `startsTurn`; the text rule for woken turns applies only to a history in which no message carries `startsTurn`. The page words a `Receipt`; a source never does. A heartbeat is no turn of work: the row that begins one is a hidden prompt or carries `heartbeat`, and only what it had to say is shown, as a message of its own. It ends at a prompt, at one of OpenClaw's own `[System]` prompts, and at a row with `heartbeat: false`, which begins work whose prompt the Gateway left out.
- While a source is not up its rows are drawn plain. Once it counts as old they name their computer, and the list says `asOf` once above its rows instead of in each: alone where nothing in the list is newer, with the name of what is missing where newer rows stand beside them. A source that is `paused` or `unwatched` is not missing. They keep their state and group for 20 s, at a start until the first `hello` within that time; after that `mine` is false. The badge is never lowered from kept data.
- A pairing request is never an `Ask`. It is a `tip` with a count on that Agent's seat, opens the connection's native page (`openclaw-direct` for a direct connection), and counts as needing the user for notifications.

### Route

One order for every source, first match wins. `routeOf` of `packages/inbox` is that order: a source gathers a `Standing` and never decides itself. The tests of the engine and of the 3.x source both run `ROUTE_CASES` (`@clawket/inbox/route-cases`, never bundled) against their fake Agents.

| The conversation | Route |
| --- | --- |
| Its source is paused, down or needs the user | `no`, `error.offline` |
| Its Agent's seat is not `ready` | `no`, `route.offline{agent, why}` with the seat's `note` |
| It is locked, or the device is view-only | `no`, `error.locked` or `error.viewOnly` |
| Its folder is gone | `no`, `route.folderGone`, never with `copy` |
| Nobody can tell who holds it | `no`, `route.readOnly`, with `copy` where it can branch |
| Its settings or permissions are unconfirmed | `no`, `route.confirmSettings`, with `page` where a native page confirms them |
| It has an open ask | `wait`, `route.answerFirst` |
| Another Clawket process holds it | `wait`, `route.busyInClawket` |
| Another program holds it | `official` where the Agent's queue takes it, with `textOnly` `error.textOnly{app}`; `app` is that program's name, or the Agent's own for one without a name, never a guess; else `handover` where it can be asked to let go, and `wait`, `route.busyInApp{app}`, while that app is busy; else `no`, with `copy` where it can branch: `route.openIn{app}`, `route.inTerminal`, or `route.inOtherProgram` for one without a name |
| A run is live | `steer` where the Agent takes one and the run id is known, else `wait`, `route.afterTurn{agent}` |
| Anything else | `send` |

In a conversation from a channel every route but `no` also carries the `note` `route.staysHere{channel}`.

| In the engine | Message during its own run | When another program holds it |
| --- | --- | --- |
| `openclaw`, `hermes`, `pi` | `steer` | |
| `codex` | `steer` | `official`; `handover` with `quit` |
| `claude-code`, `deepseek-harness` | `wait` | `no` with `copy`, where it can branch |

- A source never steers without `as: 'steer'`. The page passes it by default where the route is `steer` and offers "after this turn" second. A steer whose run has ended is refused with `error.justFinished`, never turned into a send.
- Text and files stay together. `send` takes both; with `steer` and `wait` the whole message waits; with `handover` it goes after the agreement. A route with `textOnly`, which `official` always has, refuses files before dispatch with that reason, and text and files stay in the composer.
- `quit` is offered, and carried out, only while that app runs no task, checked again right before asking it. The user confirms it every time, in words that say the app on the computer will quit. A send that needs an agreement it does not carry answers `route.askFirst` and does nothing. An app that is busy (`error.appBusy`) or stays (`error.appStayed`) means nothing was sent: the text stays in the composer and the route is read again. Once the app is gone the source checks the route again and sends under the same nonce. `release` is [not built](#13-claude-code).

### Queue and identity

- A conversation holds at most 10 messages, waiting, sending and held together. A further one that would have to wait is refused with `error.queueFull` and stays in the composer. Waiting messages go in order, one per turn, once the route is `send` again. For Claude Code that holds only after Clawket's own turn; see [its section](#13-claude-code).
- A message whose dispatch has begun never becomes `held`: evidence settles it, or it moves to `Conv.unsure`. The *other* waiting messages become `held` after a stop, a failed or cancelled reply, a refused preflight, an unsure send, a route that became a handover, and a restart of the source.
- Input an Agent gives back unread becomes a new `held` message at the front, never a draft. The source makes its nonce and lists in `replaces` the accepted steers of that run that never appeared in the history. Files do not come back this way.
- A new send goes by its own route and releases nothing. The page then asks once whether to send the held ones too. `release` concerns one message and puts it before the other waiting ones.
- The source says which message is which, never the page, and nobody compares text. It remembers each nonce it accepted and puts it on the user row that is that message: for a steer or an `official` message, the first new user row after the acceptance, in order. Until there is one it adds a row at the end with `me.wait`. A steer's added row ends with its run. An `official` one that has not appeared once the conversation is idle and read again moves to `unsure`, because it may have been removed in the app.
- The page keeps an accepted `Echo` until its nonce is in `turns`, `queued` (`nonce` or `replaces`) or `unsure`. It shows `Conv.unsure` and its own unsure echoes as one list by nonce; the source's entry wins.
- `Unsure` ends when a user row carries exactly that nonce, or with `forget`. `forget` always succeeds, also for a nonce the source never received. An expired or settled ask answers `error.handled`, and the source reads the list again.

## 5. Sources and events

```ts
// packages/inbox/src/source.ts
export type Way = 'here' | 'near' | 'far';
export type DownWhy = 'starting' | 'away' | 'net' | 'old-app' | 'old-computer' | 'removed' | 'paused' | 'needs-you' | 'unwatched';
export type SourceEvent =
  | { t: 'up'; way: Way } | { t: 'down'; why: DownWhy }
  | { t: 'hello'; host: Host; me: Me; items: Item[]; asOf: number; more?: true }
  | { t: 'host'; host: Host } | { t: 'items'; items: Item[]; asOf: number; more?: true }
  | { t: 'item'; item: Item } | { t: 'gone'; key: string; why: 'removed' | 'scope' } | { t: 'conv'; conv: Conv }
  | { t: 'live'; key: string; live?: Live } | { t: 'asks'; key: string; asks: Ask[]; route: Route }
  | { t: 'done'; key: string; state: State; line: Text } | { t: 'touch'; key: string } // touch: metadata changed, read again if shown
  | { t: 'sent'; key: string; nonce: string; to: Delivered }                      // a queued or unsure message settled
  | { t: 'update'; state: 'checking' | 'running' | 'done' | 'failed'; why?: Say }
  // owner only
  | { t: 'note'; id: string; key: string; title: Text; sub?: Text; body: Text; acts?: { id: string; name: Text }[]; reply?: Text }
  | { t: 'pair'; id: string; device: string; name: string; scope: Scope } | { t: 'paired'; id: string } // a device asks for more; settled
  | { t: 'joined'; id: string; name: string; via: 'code' | 'upgrade' };           // a new device
export interface Bytes { data: Uint8Array; mime?: string; name?: string; size?: number }
export interface Source {
  readonly id: string; readonly kind: 'local' | 'link' | 'connection';
  start(): void; stop(): void; front(on: boolean): void;                          // front: on screen and unlocked
  view(key?: string, opened?: boolean): void;                                     // repeated every 8 s, lease 20 s
  ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>>;         // rejects with Refused, see section 7
  bytes(ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes>; // rejects with file.*
  url?(ref: string, small?: boolean): string | undefined;                         // desktop only, streams media
  on(event: (e: SourceEvent) => void): () => void;
}
```

- `view` names the conversation on screen. `opened` says that the user has just opened it: true once for each opening, from a tap, a notification or a link, and absent in the repetitions and for a conversation the page opened by itself. Only a 3.x connection acts on it: what is unwatched, and Claude Code, connects for nothing else. An engine reads only files for a view, so neither loopback nor the link carries it.
- Keys inside events are inner keys. An unknown `t` or field is ignored. After `down`, nothing held from the source is current until the next `hello`. A source sends `hello` after every gap. Returning to the foreground is one: the shell sends `hello` for each source it carries, then `conv` for the viewed conversation, before live events go on.
- `asOf` is compared only between data received under one `hello`, where an older one never replaces a newer one; the first `items` and `conv` after a new `hello` always replace. A source keeps it rising: `max(last + 1, now)`.
- On phone, desktop and web, a queued refresh or another page of history requires the same live connection, open conversation and reading permission. A gap releases pending history reads immediately. An old answer or failure cannot hold up the next connection or change what it shows.
- An answer can arrive after an event that is newer than it: on a link small messages [pass](#wire) a long answer, and loopback carries answers and events on separate sockets. `item`, `gone`, `live`, `asks`, `done` and `sent` have no `asOf`, so the page's store resolves it, once for every source: it applies each event at once, and after the answer to `conv` or `list` it applies those for the same keys that came since the request again, in their order. Each carries the whole state of what it names, so this ends at the newest. Nothing is announced twice, and a `hello` drops what was kept for this.
- `items` is a window: the newest 500, at least 300 per Agent, everything pinned, everything that is the user's turn, every `main` row. `more` says older ones exist; `list` pages them. `items` replaces the window; rows obtained through `list` stay until `gone` or the next `hello`.
- `gone` means the conversation no longer exists for this receiver, never that it left the window; archiving sends `item`. Its open page stays readable, says why, takes no message, and offers unsent text (draft, queued, held, unsure) for copying until the user leaves. `remove` on a conversation with such text asks first and names it.
- After the first list a source sends `item` and `gone`. It sends `items` again only when more than 50 rows changed at once. A change to `line` alone goes out at most once per second per conversation. An unchanged row or list is not sent.
- `live` goes out at most every 60 ms per conversation. Across the phone bridge, list events of one source are coalesced to 250 ms, first at once and last always, and in the background only `done` and `asks` cross.
- `hello`, `host`, `Conv.route` and `Item.may` are built per receiver, within its [scope](#17-what-a-device-may-reach). A view-only device gets the route `no` with `error.viewOnly` and an empty `may`; it sees asks without buttons and the queued text of other devices. The page treats a row at level `preview` the same way, with `error.locked`.
- What an Agent can do comes from `Seat`, `Item.may` and `Route`. `Host.can` lists what the source can do. The page hides what is not listed and never finds out by failing.

| `down` | A link | A 3.x connection | The page offers |
| --- | --- | --- | --- |
| `starting` | First handshake, or the engine is starting | First connect, or within the 20 s recovery window | Nothing yet |
| `net` | The device has no network | The same | Nothing; says so |
| `away` | The room answers, the computer does not | The Relay answers, the Bridge does not | Says the computer is asleep or off |
| `old-app` | The computer speaks only newer versions | | Update this app |
| `old-computer` | The computer speaks only older versions | `bridgeOutdated` | Update Clawket on the computer, page `bridge-update` |
| `needs-you` | `stranger` | A reason `requiresConnectionAction` accepts | Pair again, page `connection` |
| `removed` | `removed` | Gone from the registry | Scan a new code |
| `paused` | | Paused by the user | Resume |
| `unwatched` | | Beyond the watch limit of four | Nothing; opening a conversation connects it |

## 6. Commands

```ts
// packages/inbox/src/commands.ts
export interface Commands { /* one entry for each name in the table below: `name: { params: {…}; result: … }` */ }
export type Command = keyof Commands;
export type Params<C extends Command> = Commands[C]['params'];   export type Result<C extends Command> = Commands[C]['result'];
export interface Rule { who: 'read' | 'write' | 'owner'; once?: true; needs?: Feature; link?: true /* only over a link */ }
export const COMMANDS: { readonly [C in Command]: Rule };          export const isCommand: (name: string) => name is Command; // for a name from outside
export interface Done { ok?: true }
export interface Project { id: string; name: string; path: string; icon?: string; repo?: string; at: number }
export interface Skill { id: string; kind: 'command' | 'skill'; name: string; about?: Text; insert: string }
export interface Model {
  id: string; name: string; provider?: string; about?: Text; levels: { id: string; label?: Text }[]; level?: string;
  speeds: { id: 'fast' | 'ultrafast'; times?: number; more?: true; paid?: true /* billed outside the plan */ }[];
}
export interface Choice { model?: string; level?: string | null; speed?: string }
export interface Picker { models: Model[]; usual?: string; now: { model?: string; level?: string; speed: string } }
export interface Modes { now?: string; requiresConfirmation?: true; unencrypted?: true; modes: { id: string; name: Text; about?: Text; full?: true }[] }
export interface Hit { item: Item; turn?: string; at?: number; text: string }
/** data: small and inline. upload: sent before. pic: a shell handle, only for 3.x sources on that phone. */
export type Outgoing = { name: string; mime: string } & ({ data: string } | { upload: string } | { pic: string });
export type Delivered = 'sent' | 'steered' | 'official' | 'waiting' | 'unsure';   export interface Sent { to: Delivered; received?: true }
export interface Fate { state: 'unknown' | 'queued' | 'started' | 'done' | 'closed'; key?: string; to?: Delivered }
```

"3.x" says what `src/inbox-source` does. "—" means the command is not offered and answers `error.unsupported`. The engine implements every row.

| Command | Parameters | Result | Who | Needs | 3.x |
| --- | --- | --- | --- | --- | --- |
| `conv` | `key, cursor?, ahead?: true` | `Conv` | read | `conv` | Cache at once, then `loadSession(limit 50)`; `ahead` from the cache only, else `error.notCached` |
| `list` | `of: 'older'\|'archived'\|'children', key?, agent?, cursor?` | `{items, asOf, cursor?}` | read | `list` | The session list in memory; archived where the adapter lists them. `children` needs `key` |
| `find` | `text, key?, agent?, cursor?` | `{hits: Hit[], cursor?, partial?: true}` | read | `find` | Titles and cache, always `partial` |
| `projects` | `agent` | `Project[]` | read | | `projects.list` |
| `models` | `agent, key?, project?, open?: true` (the user opened the list) | `Picker` | read² | `models` | `management.models` |
| `check` | `agent` | `Done`, then `host` | write | `check` | — |
| `skills` | `agent, key?, project?` | `Skill[]` | read | `skills` | Slash commands and skills of the adapter |
| `quota` | | `Done`, then `host` | read | `quota` | — |
| `mark` | `key, what: 'read'\|'put'\|'back'\|'pin'\|'unpin', at` | `Done` | read¹ | | Read receipts, session preferences; `put` and `back` in `clawket.inboxMarks.v1.<connectionId>` |
| `push` | `PushReg` ([push](#18-push)) | `Done` | read | `push` | — |
| `push/test` | | `Done` | read | | — |
| `more`, `leave` | | `Done` | read | `link` | — |
| `fate` | `nonces: string[]` (50 at most) | `Record<string, Fate>` | read | | Ledger, then `chat.promptStatus` |
| `send` | `key, text, nonce, files?: Outgoing[], skill?, as?: 'steer'\|'wait', agree?: Agree` | `Sent` | write, once | | Route, then `prompt`, `steer`, `queuePrompt` or the queue |
| `create` | `agent, place?, from?, text, nonce, files?, skill?` + `Choice` | `{key?} & Sent` | write, once | `create` | Ledger, `createSession`, `ManualSessions.remember`, choice, prompt |
| `unqueue` | `key, nonce` | `{text, files?: Img[]}` | write | | Queue; refused while `sending` |
| `release`; `forget` | `key, nonce`; `key?, nonce` | `Done` | write | | Queue; ledger |
| `stop` | `key` | `Done` | write | | `cancel`, checked again after 5 s; the queue is held |
| `answer` | `key, id, nonce, pick?, answers?: Record<string, string[]>, dismiss?: true` | `Done` | write, once | | `questions.respond` or the approval's resolve call |
| `model` | `key` + `Choice` | `Picker` | write | `models` | `management.models`; an unconfirmed result makes the route `no` with `page`. Where `Seat.models` is `shared` it is the model of every conversation, and so is not knowing it. Claude Code gets it with the [next message](#13-claude-code) |
| `permissions` | `key, mode?` (absent: read) | `Modes` | write | `permissions` | `setPermissions`, confirmed by reading back |
| `rename` | `key, title` | `Done` | write | | `patchSession` |
| `official` | `key` | `{app: Text}` | write | `official` | — |
| `archive` | `key, on: boolean` | `Done` | write | `archive` | `archiveSession` |
| `remove` | `key` | `Done` | write | `remove` | `deleteSession`, plus cache, draft and marks of that key |
| `reset` | `key` | `Done` | write | `reset` | `resetSessionHistory` |
| `upload` | `id, name, mime, size, at, data` (base64 part) | `{have: number}` | write | `upload` | — |
| `manage` | `agent` | `{payload: string, until: number}` | write | `manage` | — |
| `update` | | `Done`, then `update` | write | `update` | — |
| `setup` | `days?, onboarded?: true, hide?: AgentId[]` | `Host` | owner | | — |
| `away`, `lan` | `on: boolean` | `Host` | owner | | — |
| `invite` | `write?: boolean, scope?: Scope` | `{url: string, until: number}` | owner | | — |
| `pair` | `id, yes: boolean` | `Done` | owner | | — |
| `device` | `id, name?, write?, scope?, remove?: true` | `Done` | owner | | — |
| `show` | `ref, how: 'open'\|'find'` | `{how}` | owner | | — |
| `act` | `id, do, text?` (`id` is the note's) | `Done` | owner, once | | — |
| `presence` | `idle: number` (seconds)`, locked: boolean, looking?: key` | `Done` | owner | | — |
| `retire` | `version, when: 'idle'\|'now'` | `{turns: number}` | owner | | — |
| `diagnose` | | `{checks: {id, state: 'ok'\|'bad'\|'unknown', code?}[]}` | owner | | — |

- ¹ A view-only device may only `mark read`. ² With `open` it needs `write`. `COMMANDS` cannot say either, so the code that checks a command does. `at` is the item's time as shown, so a newer reply is never dismissed unseen. The page marks read once the end is visible.
- The loopback API, the encrypted channel and the 3.x source carry exactly this table. An unknown command answers `error.unsupported`; unknown fields are ignored. Reading (`view`, `front`, `bytes`) is part of `Source`, not a command.
- `place` is a project or assistant id, as `Seat.place` says. `from` copies a conversation where `may` has `copy`.
- `create`: a prompt refused after the conversation exists leaves it in place. The answer is its `key` with `waiting`, and the text is there as a `held` message with the reason. `key` is absent only when `to` is `unsure` and no conversation is known to exist; the new-conversation page then keeps the text and marks it. A source looks for no such conversation and makes no second one under that nonce.
- An upload belongs to one device, lies in the engine's folder, and lives for 24 hours, and longer while a waiting message names it, restarts included. A message naming a missing or incomplete one is refused before dispatch with `error.uploadGone`; the page uploads again and repeats it under the same nonce. What `unqueue` returns the page reads with `bytes` and attaches again.
- On a computer, archive and removal change only the shared engine inbox. An archived conversation returns when the user needs to answer again. Removal hides it through its current activity and preserves the original history. Refuse either change during a run, an open request or an unsettled send. A restored Codex permission guard blocks sends until the selected preset is verified again. The engine searches visible titles, cached turns and the authorized Gateway index without opening another conversation.
- Engine commands are shared by phone, desktop and web. Archive recovery and permission controls in the shared page are tracked as part of the conversation menus.
- Offer `remove` only for a row that reports `removeKind` and permits the action. The engine reports `hide` for removing it from the list. A 3.x source that calls the same delete as its adapter reports `delete`. Say which will happen before confirming. In the engine `reset` exists only for OpenClaw; a 3.x source offers it where the adapter and the row allow it. `update` acts at once and may interrupt a reply; its confirmation says so.
- `presence` comes from the desktop every 20 s. After 40 s without one the user counts as away from the computer.
- `manage` returns a single-use 3.x pairing payload, so a phone paired only through the link can open the native management pages. If no 3.x Bridge of that Agent runs, `packages/engine/src/manage.ts` starts one: the desktop app's 3.x host when the engine is `by: 'desktop'`, otherwise the background start of `clawket pair`. The pairing keeps it running until the device is removed. The phone stores it as a hidden connection: no row, no watcher, no free-unit cost, no sending, connected only while a management page is open, first use explained in one line. Removing the phone on the computer ends it too.

## 7. Nonces and unknown outcomes

`send`, `create` and `answer` carry a client-made nonce: 128 random bits as 16 to 64 characters of `[A-Za-z0-9_-]`. For 3.x it is also the wire `idempotencyKey`. `act` uses its note's id. Lock-screen actions share the table.

**A command that is rejected never reached the Agent**, and the same nonce may run again. The one exception is `error.uncertain`. When nobody can tell, `send` and `create` resolve with `to: 'unsure'`, every other write rejects with `error.uncertain`, and the page reads the state again.

- Unknown means: the code `failed` from shell or engine, and a channel, shell or time-out that ended after the command was written. A command never written and every other `AskCode` or wire code prove that nothing was sent. `unknownOutcome` of `packages/inbox` is that answer for every source.
- While a source is `down` it refuses a write at once with `error.offline`. The page keeps the echo and gives it to the source again if it comes up within 20 s. After that the echo is `failed`, with Retry under the same nonce.

| Receipt | Written | A repeat gets |
| --- | --- | --- |
| `queued` | Before `waiting` is answered; again when a delivery is refused before dispatch | `waiting` |
| `started` | Right before the Agent is called, for a direct send and for every delivery from the queue. `create` adds the new key as soon as the conversation exists | The running call's result. After a restart: what the backend's own evidence proves (`clientKeys`, `chat.promptStatus`), else unknown |
| `done(result)` | When the delivery is settled: `sent`, `steered`, `official` or `unsure`, never `waiting` | The stored result |
| `closed` | By `unqueue` and `forget` | `error.handled` |

- The engine keeps them in one store, `receipts.json`, by device id and nonce, 24 hours, at most 2000 per device. A direct command refused before dispatch leaves none. A queued message leaves the queue only when its receipt is `done` or `closed`. For 10 minutes after receipts were lost, a command without one runs only when the backend's evidence shows that it never arrived; otherwise its outcome is unknown. `release` of a `started` one is refused with `error.uncertain`.
- On the phone, `src/chat/send-ledger.ts` keeps the same states per connection. Proven not sent there means: a failure before dispatch, `LocalSendRejectedError`, `recoveryAction: 'confirm_permissions'`, a queue receipt of `rejected`, or an exact sentence of `agent-protocol/src/send-refusal.ts`. That list gains the ones `chat.steer` and `chat.abort` throw before they reach the Agent ("Task is no longer running" is `error.justFinished`; "Guide it there", "Stop it there"; the two Hermes steering checks). One exception: when the native Thread receives such a sentence it shows it beside the bubble and settles the record as `unsure`, because that page cannot send the message again under its nonce. After a restart it therefore reads "may not have arrived", which claims less than is known but never more. A 4.0 source does not do this: it puts the message back as `held` with the reason. A change of a conversation or its settings has its own list, `change-refusal.ts`; after anything else nobody can tell whether it was made.
- After a lost connection the page repeats a pending command once with the same nonce, only within the same page run and 10 minutes of its `at`. After each `hello` it asks `fate` about every other pending echo, those restored by `boot` included, and never repeats them: `unknown` becomes `unsure`.
- The page words `unsure` as "may not have arrived", with Send again and Edit. Both first `forget` the old nonce, then use a new one. Nothing is resent by itself or through another source.

## 8. 3.x connections on the phone

Each registry connection is one `PhoneSource`, a plain class, never a hidden mounted screen. All share one `SourceBroker`:

1. `coordinator.observe(connectionId, listener)` delivers every update of the active or watched adapter with its `generation`. An older generation is ignored.
2. Every write goes through `broker.withActive(connectionId, op)`, one at a time, `stop` and `answer` before deliveries. It refuses at once when the connection is paused, locked, removed or needs the user; otherwise it activates, waits at most 10 s for `ready`, checks route and access again, then runs `op`. Where the connection can stay watched, `op` ends once the request is written and its adapter lives until the request settles; elsewhere `op` ends when it settles, 30 s at most. A command whose time ran out in the line is taken out of it, never run later. A failure before `op` is proven not sent.
3. Afterwards activation returns to the connection being viewed. `view` with `opened` activates its connection, except a paused, locked or needs-user one. Only the user un-pauses. Only the user's own opening lists and checks. A command [swaps in an open socket](live-connections.md#writing-for-the-40-client) as it is and connects a closed one; a delivery, a restored page and this return only swap.
4. A mounted native page pins its connection; background deliveries wait. An explicit user command runs all the same, then activation returns to the page.
5. A watcher never writes and never loads history. Reading pending asks is allowed.

| Topic | Rule |
| --- | --- |
| Pending asks | After every `ready`, where the Gateway or Bridge offers them: `exec.approval.list`, `plugin.approval.list`, `question.list`. A sub-agent's ask goes to its parent, a scheduled run's to its job, one without a key to that Agent's main conversation |
| Heartbeats | An event with `isHeartbeat` never creates a run, `live` or `done`. An ask raised inside one still counts |
| Reading | Network reads only for the viewed conversation: on `view`, after a gap, after a run, one trailing read per second. Session activity only for visible rows, 32 per call. `claude-code` is [stricter](#13-claude-code) |
| One writer | While a native Thread is mounted the source sends nothing and delivers no queue for that conversation. Both use the same queue, ledger, unsure and draft stores |
| `Host` | `can` from the adapter's resolved capabilities; `me` is `{id: <source id>, owner: false, write: true}`; `devices` is empty; `since` is the first 4.0 launch on that phone and limits only `mine`, because unread comes from the existing read receipts; `can.conv` turns on per backend after its contract test and a device check. Without it a conversation opens in the native Thread |
| Route | The [one order](#route). Its folder is gone when `project.available === false` or the reason is `project_unavailable`, whatever `canContinue` says: the Codex Bridge says it only the first way, beside `canContinue: true` or `in_use`. It takes no message when `canContinue === false`, and where the backend can branch (`sessionBranch`) also when a `native` row lacks `canContinue: true`, as every native Pi row does. Then `in_use` means another program holds it, named by `continuationHolderApp` or without a name; any other reason or none means nobody can tell. Its queue: `canQueue`, named or not. Asked to let go: `continuationHolderApp` with `sessionHolderRelease`, whose `not_quittable` and `did_not_quit` are both `error.appStayed`. Steering needs the capability and a run id. A run of that program sets `Live.there` |
| Locked rows | Only title and time leave the shell. `preview` returns the last two messages only |

| 3.x session | Row |
| --- | --- |
| main of `openclaw`, `hermes`, `local-model`; the coding Agents | `main`, `place` = person; `place` = its project, or none |
| direct, channel, group | `via`; `route.note` = `route.staysHere`; group and channel never `mine` without an ask |
| cron and its runs | One `job` row under the stable job key, never unread, `stuck` only when the job list says the last run failed and nobody acknowledged it |
| sub-agent | No row; its work and asks appear in the parent, or in the Agent's main conversation when nobody names one |

What a sub-agent is, `packages/inbox` decides from the backend's own words, for this source and the engine. OpenClaw: a key with `subagent:`, or `spawnedBy` on a conversation that is neither a `dashboard:` one nor in a group (`category`), which is how the Gateway's own list leaves them out. Hermes: a session whose `channel` is `subagent`. `parentSessionKey` alone says nothing: Gateways since 2026.10 set it on every new conversation, and on a copy.

`local-model` stays a 3.x source for good. It has no `create`, `rename`, `archive`, `remove`, `reset`, `projects`, `skills`, `permissions` or `official`; everything else in the 3.x column applies. A direct OpenClaw connection is never upgraded and stays beside a link until the user [hides it](#10-replacing-a-3x-connection).

## 9. Between page and shell

```ts
// packages/inbox/src/host.ts: types and one hand-written parser. The connectHost adapters are in packages/ui/src/host
export type Up = { v: 1; run: string; ask?: string } & (ToHost | AskHost);        // run: '' in hello. ask: number of an AskHost, unique per page load
export type Down = { v: 1; run: string } & FromHost;                              // run: random per page load
export type AskCode = 'cancelled' | 'denied' | 'unsupported' | 'busy' | 'refused' /* a source's Refused, in why */ | 'failed' /* outcome unknown */;
export interface Pic { id: string; name: string; mime: string; size: number; w?: number; h?: number; thumb?: string /* data: URL, 40 KB */ }
/** pub: the computer's public key. key: this device's public key. No private key is ever here. invited: the relay of the invitation, never changed. */
export interface LinkRef { id: string /* source id */; name: string; pub: string; key: string; room: string; invited: string; relay: string; near: Near[] }
/** CSS px. keyboard: how much of the page the keyboard covers, 0 when none or when the shell shortened the page. bottom is 0 while a keyboard is up. */
export interface Division { width: number; height: number; axis: 'x' | 'y'; start: number; end: number }
export interface Insets { top: number; right: number; bottom: number; left: number; keyboard: number; division?: Division }
export interface HostState {
  kind: 'phone' | 'desktop' | 'web'; os: 'ios' | 'android' | 'mac' | 'windows' | 'linux' | 'web'; form: 'phone' | 'tablet' | 'window';
  device: string; version: string; language: string; rtl: boolean; online: boolean; look: Look; insets: Insets; access: Access; can: HostCan;
  linkService?: { environment: 'production' | 'preview'; origin: string };
  links: LinkRef[]; sources: { id: string; kind: 'local' | 'connection' }[] /* the ones the shell carries */;
  last?: Kept; prefs: Record<string, string>; open?: Open;
  nested?: true /* the shell has a home of its own before this page */; native?: string[] /* 3.x fingerprints of the Agents that home shows itself */;
}
export interface Cancel { readonly aborted: boolean; addEventListener(type: 'abort', done: () => void): void } // an AbortSignal fits
export interface UiHost extends Readonly<HostState> {                             // current values, updated before listeners run
  send(m: ToHost): void; on(f: (m: FromHost) => void): () => void;
  ask<K extends AskHost['t']>(m: Extract<AskHost, { t: K }>, cancel?: Cancel): Promise<Answers[K]>;
}
export interface HostCan extends Record<'voice' | 'camera' | 'library' | 'files' | 'folder' | 'paste' | 'scan' | 'share' | 'save' | 'preview'
  | 'poster' | 'favorites' | 'haptics' | 'badge', boolean> { notify: 'no' | 'ask' | 'on' | 'denied'; notifyBody?: boolean; pages: NativePage['name'][] }
export interface Kept {
  v: 1; at: number; lists: Record<string, { host: Host; me: Me; items: Item[]; asOf: number }>;
  conv?: KeptConv; drafts: Record<string, Draft> /* by key; `new` for the new-conversation page */; outbox: Echo[]; ui: { filter?: string; key?: string; seen?: string[] };
}
export interface SharedContent { id: string; text: string; pics: string[] }
export interface Draft { text: string; pics?: Pic[]; shares?: SharedContent[] }
export interface KeptConv { key: string; conv: Conv; at: number; cut?: true; seen?: number }
export interface Echo {
  nonce: string; key?: string; create?: Params<'create'>; text: string; pics: Pic[]; shares?: SharedContent[]; at: number;
  state: 'sending' | 'sent' /* accepted, not in a Conv yet */ | 'unsure' | 'failed'; to?: Delivered; why?: Text;
}
export type AgentSection = 'identity' | 'models' | 'skills' | 'cron' | 'files' | 'usage' | 'connection' | 'openclaw' | 'tools' | 'plugins' | 'channels-devices' | 'logs';
export type NativePage =
  | { name: 'connections' | 'openclaw-direct' | 'account' | 'appearance' | 'bridge-update' | 'release-notes' | 'help' | 'favorites' | 'archives' }
  | { name: 'connect'; how?: 'scan' | 'code' | 'photo' } | { name: 'connection'; source: string }
  | { name: 'account-section'; section: 'pro' | 'help' | 'community' | 'about' | 'developer' }
  | { name: 'agent'; source: string; agent: string; section?: AgentSection; action?: string }
  | { name: 'sessions'; source: string; agent: string } | { name: 'thread'; key: string; at?: string; draft?: string };
export type Open = { do: 'home' } | { do: 'conv'; key: string; draft?: string; at?: string }
  | { do: 'new'; key?: string; draft?: string; start?: 'voice' | 'skills' | 'camera' | 'photos' }
  | { do: 'share'; id: string; text: string; pics: Pic[] } | { do: 'pair'; link: string };
export type ToHost =
  | { t: 'hello'; ui: string /* build id */ } | { t: 'painted'; what: 'kept' | 'live' | 'start' } | { t: 'drop'; ask: string }
  | { t: 'nav'; view: 'home' | 'conv' | 'new' | 'find' | 'start' | 'other'; depth: number; modal: boolean; key?: string }
  | { t: 'bars'; style: 'auto' | 'light' | 'dark' } | { t: 'haptic'; kind: 'tap' | 'select' | 'success' | 'warning' | 'error' }
  | { t: 'theme'; mode: Look['mode'] } | { t: 'open'; url: string } | { t: 'page'; page: NativePage } | { t: 'leave' } /* back to the home of the shell */
  | { t: 'link/save'; link: LinkRef } | { t: 'link/drop'; id: string }
  | { t: 'link/checked'; id: string; state: 'active' | 'stranger' | 'later' } | { t: 'link/state'; id: string; up: boolean; agents: AgentId[]; covered?: string[] /* ready */ }
  | { t: 'keep/list'; source: string; list?: Kept['lists'][string] } | { t: 'keep/conv'; key: string; conv?: KeptConv }
  | { t: 'keep/draft'; key: string; draft?: Draft } | { t: 'keep/outbox'; outbox: Echo[] } | { t: 'keep/ui'; ui: Kept['ui'] }
  | { t: 'keep/pref'; name: string; value?: string } | { t: 'badge'; n: number } | { t: 'push/tried'; n: number; ok: boolean; why?: string } | { t: 'notices/clear'; keys: string[] } | { t: 'opened' } | { t: 'share/done'; id: string } | { t: 'share/sent'; id: string }
  | { t: 'start'; source: string; on: boolean } | { t: 'front'; source: string; on: boolean } | { t: 'view'; source: string; key?: string; opened?: true }
  | { t: 'voice/start'; key: string; at: number } | { t: 'voice/stop'; send: boolean } | { t: 'voice/cancel' }
  | { t: 'track'; event: string; props?: Record<string, string | number | boolean> } | { t: 'log'; code: string };
export type AskHost =
  | { t: 'source'; source: string; name: Command; params: unknown } | { t: 'bytes'; source: string; ref: string; part?: { at: number; n: number } | 'small' }
  | { t: 'kept'; key: string } | { t: 'wallpaper'; id: string } | { t: 'paste' } | { t: 'pic'; id: string; at: number; n: number }
  | { t: 'copy'; text: string; html?: string } | { t: 'pick'; from: 'camera' | 'library' | 'files'; max: number } | { t: 'folder' } | { t: 'scan'; raw?: string /* user confirmed paste */ }
  | { t: 'share'; text?: string; url?: string } | { t: 'poster'; key: string; turns: Turn[]; usage?: true }
  | { t: 'file'; id: string; at?: number /* byte offset, required for parts */; name: string; mime: string; data: string; more: boolean; then: 'preview' | 'share' | 'save' }
  | { t: 'pro'; feature: string; key?: string } | { t: 'free'; source: string; agent: string }
  | { t: 'push'; on: boolean; body?: boolean } | { t: 'push/reg'; link: string }
  | { t: 'favorite'; key: string; turn: string; reply: string; text: string; on: boolean } | { t: 'favorites'; key: string }
  | { t: 'link/new'; pub: string } | { t: 'link/dh'; link: string; pub: string };
export interface Answers {
  source: unknown; bytes: { data: string; mime?: string; name?: string; size?: number }; kept: KeptConv | null;
  wallpaper: { mime: string; data: string }; paste: { text?: string; pics: Pic[] }; pic: { data: string; more: boolean }; copy: true;
  pick: Pic[]; folder: { path: string }; scan: string; share: { done: boolean }; poster: { done: boolean }; file: true;
  pro: { open: boolean }; free: Access; push: HostCan['notify']; 'push/reg': PushReg | null; favorite: true; favorites: string[];
  'link/new': { id: string; key: string }; 'link/dh': { secret: string };
}
export type FromHost =
  | { t: 'boot/outbox'; id: string; outbox: Echo[] }
  | ({ t: 'boot'; run: string; outboxId?: string } & HostState)
  | { t: 'answer'; ask: string; ok: true; r: unknown } | { t: 'answer'; ask: string; ok: false; code: AskCode; why?: Say }
  | { t: 'look'; look: Look } | { t: 'insets'; insets: Insets } | { t: 'language'; language: string; rtl: boolean }
  | { t: 'back' } | { t: 'top' } | { t: 'active'; on: boolean } | { t: 'cover'; on: boolean } | { t: 'net'; online: boolean } | { t: 'trim' }
  | { t: 'access'; access: Access } | { t: 'can'; can: HostCan } | { t: 'links'; links: LinkRef[] } | { t: 'link/check'; link: LinkRef } | { t: 'open'; open: Open } | { t: 'push' } | { t: 'push/try'; n: number; link?: string }
  | { t: 'draft'; key: string; draft?: Draft } | { t: 'pref'; name: string; value?: string }                      // changed in another window
  | { t: 'voice'; key: string; state: 'starting' | 'on' | 'writing' | 'done' | 'failed'; level?: number; ms?: number; text?: string; send?: boolean; why?: Say; kept?: true }
  | { t: 'sources'; sources: HostState['sources'] } | { t: 'source'; source: string; event: SourceEvent } | { t: 'nested'; on: boolean; native: string[] };
export function mayCross(message: string): boolean;                               // the size limit, either way
/** undefined: drop it. unsupported: answer the ask of that number with this code. */
export function parseUp(message: string, run: string): Up | { unsupported: string } | undefined;
```

- `connectHost()` returns the `UiHost`. Desktop: the preload's `window.clawketHost`, the same functions over IPC. Web: built in the page. Phone: the page installs `window.__clawket(json)` and sends `hello` every 300 ms until `boot`. Page to shell is `ReactNativeWebView.postMessage(JSON)`; shell to page is `injectJavaScript` of the twice-stringified JSON with U+2028 and U+2029 escaped. Nothing is injected before the script.
- A message from another `run`, a foreign URL, or one that fails the parser is dropped. An unknown `t` is ignored; an unknown ask answers `unsupported`. No message exceeds 512 KiB; bytes go as base64 parts of 256 KiB, three in flight.
- A large answer or snapshot from the phone comes as ordered calls to `window.__clawketPart(id, index, total, part)`, zero-based, up to 128 parts of 80 Ki UTF-16 code units. The page assembles only one at a time, rejects gaps, then checks the run of the complete envelope. A lost reply to a write has the outcome in section 7. Only explicit source refusals are reported as such.
- `source` and `bytes` asks time out after 60 s, others after 30 s. Asks that wait for a person (`pick`, `folder`, `scan`, `share`, `poster`, `file`, `pro`, `push`) do not. Aborting sends `drop`.
- **Keys.** The page never receives a device's private key. The Noise handshake takes an injected `dh`; the shell answers `link/dh` for the static key only, at most 30 a minute per link, caches the static-static result, and refuses low-order points and all-zero output. `link/new` returns the existing device key when that computer is already linked; a key never followed by `link/save` is deleted after 10 minutes. Vaults: `apps/mobile/src/link/vault.ts`, `apps/desktop/src/vault.ts` (`safeStorage`), and on the web a non-extractable `CryptoKey` in IndexedDB, or a secret wrapped by one.
- `push` from the shell means: ask `push/reg` for every link again and send it with the `push` command. `pic` handles survive a page restart and are released when no draft, echo, or queued, held or unsure message names them. For a link the page reads the handle in ranges and uses `upload`.

**Desktop.** Context isolation, sandbox, no Node in the page. The page is the app's own packaged build on the privileged scheme `clawket-app://ui/`. The main process holds the engine client and the owner token and passes source events over IPC. Media streams through the main process on the same scheme, at `clawket-app://ui/media?ref=…&small=1`, which is what `Source.url` returns; only pictures, sound and films are drawn there, anything else is a file to keep. `apps/desktop/src/engine-session.ts` is that side of one window. A second child, the 3.x host from `apps/bridge-cli/src/desktop/host.ts`, runs only while a 3.x pairing made by the desktop app or by `manage` exists, or after the user chooses the code for an older phone.

**Phone.**

| Topic | Rule |
| --- | --- |
| Package | `apps/mobile/modules/clawket-client` carries the page: iOS a folder resource `client`, Android `assets/client`. A config plugin builds it during prebuild and fails closed; local Android and Xcode builds run the same script; `eas-build-pre-install` only validates configuration. The output is git-ignored. `check-client-bundle.mjs` compares it with the current sources before a release build |
| Page file | One classic script, one stylesheet, relative addresses, build targets Safari 16.4 and Chrome 111. No module script, dynamic import, fetch, worker, web font, `localStorage`, IndexedDB, cookies or `crypto.subtle`, and no change of address |
| Mounting | One absolute-fill WebView at the root, below and outside the navigator, never unmounted, reparented or hidden. The navigator's first route is the native home of the assistants, or an empty transparent screen when only coding Agents are paired; then the page is mounted at once. Behind the home it is mounted once the home has come to rest, and only for a linked computer, a coding Agent or an open upgrade. The home slides aside to show it. Every native page paints its own background. While anything covers the page the shell sends `cover` |
| Boot | The page loads while the shell reads the install marker first, then look, language, access, links and kept data. On a fresh install the reset finishes before links, push keys or kept data are read, because Keychain items outlive the app. `boot` never waits for the connection registry, Pro, network or a 3.x adapter. The page draws text first and its pictures and icons one frame later. The splash holds until `painted`, 1.5 s at most, then fades: on Android the pixels follow `painted` by about 240 ms, so cold start is measured from a screen recording, never from `painted` |
| WebView | Android API 26 and WebView 111, checked at each start. Without it the assistants have the same home, and coding Agents paired in 3.x stay in the native list. iOS 16.4 always passes |
| Loading | Only the bundle's URL, from `file://` on both systems. `allowFileAccess`, `allowFileAccessFromFileURLs`, `allowUniversalAccessFromFileURLs`, multiple windows and mixed content off; debugging only in development and QA builds. Android reports the sender of a `file://` page as `null`: the shell accepts that only while the last load it saw is the bundle, and never any other foreign sender. react-native-webview lets a navigation through when JavaScript has not answered in 250 ms, so the page cancels every link itself and a foreign load remounts at once. `open` accepts `http`, `https` and `mailto` |
| Geometry, text | Android: the WebView stays full screen and is never resized for the keyboard; the shell consumes the system insets and sends `insets` once, when the keyboard starts to move, with the final height. The page slides the composer, and the transcript when it is at the end, with a transform (250 ms opening, 220 ms closing) and sets the real height once, in the same frame. iOS may shorten the WebView once instead and then sends `keyboard: 0`; the choice is made on a device. The page does not use `env()`. `Look.textScale` is the system scale, 0.85 to 1.6. The page multiplies it; Android `textZoom` is 100. `chatFont` scales message text only |
| Network | `NSAllowsArbitraryLoads` stays false. The iOS local-network text names the user's computers and the OpenClaw Gateway, localized. Where WebKit refuses `ws://` to a local address the link uses the room. On Android `ws://` to a local address works from the bundle; before the target SDK becomes 37 the app must declare and ask for `ACCESS_LOCAL_NETWORK` |
| Back | The page keeps its stack in memory and reports `nav`. iOS: the page handles the leading-edge swipe. Android: `BackHandler` sends `back` while `depth > 0` or `modal`, otherwise Android leaves. Selected text counts as `modal`; `back` clears it first |
| Recovery | A dead web process means a new mount with the open conversation, drafts and outbox in `boot`; without it the last picture stays on screen and looks alive. Android freezes the whole app after about a minute in the background and delivers everything at once on return, so on return the page asks its sources again and no elapsed time counts as a lost connection. No `hello` within 8 s, or three deaths in 60 s: one more mount, then the old interface for this run with one line of explanation |
| Opening | Notification, widget, link and share become one `Open`, kept until `opened`. A conversation that is waiting when the page says `hello` comes in `boot`, so it is the first frame. One without a row yet shows that it is being read, never the list. A share is received at `share/done`. Only `share/sent`, after the matching text and files are actually delivered, consumes the phone’s saved copy |
| Assistants on the phone | OpenClaw, Hermes and local models paired in 3.x belong to the shell: `client/assistants.ts` reads their sources, the native home and Thread show them, and the page gets neither those sources nor, in a linked computer, the Agents whose `replaces` names a fingerprint in `native`. The page keeps the whole host, so the 3.x identity survives. Link still carries their notifications and presence. An assistant reachable only through Link stays in the page. A stored `clawket.interface.v1` is ignored |
| Voice | Capture and recovery live in `src/chat/voice-session.ts`, used by both interfaces. `level` at most every 80 ms. A page restart does not end a recording |
| Languages, analytics | `lang` and `dir` come from `boot`; CSS uses logical properties only, checked. `nav` maps to the existing screen names. `track` accepts an allow list; no text, key or title |

| Stored by the phone shell | Where |
| --- | --- |
| Links | SecureStore: `clawket.links.v1`, and `clawket.link.v1.<id>` each, unlocked and this device only |
| Kept data | `Documents/client/`, written then renamed, excluded from backups: 60 rows per source; 80 conversations, 120 KB each, 1.5 MB in all; outbox; ui; pictures. `boot` carries at most 400 KB. If the saved outbox would not fit with the drafts, the phone delivers it first in `boot/outbox`. Match both run and attempt id before opening the page. An incomplete pair waits for the next hello, never an empty replacement queue |
| Drafts | `composerDraftStorage` for 3.x and links, within 300 ms, so both interfaces show the same draft |
| Queue, ledger and unsure messages of 3.x sources | `Documents/client/sends/<source>.json` with copies of their attachments in `sends/<source>/`, written before `waiting` is answered; removed with the connection. After a restart what was waiting is `held` and what was `sending` is `unsure` |
| Resets | The fresh-install and device resets clear links, push keys, kept data and `sends`. Clearing the cache keeps links, drafts, outbox and `sends` |

| Page or function today | In 4.0 on the phone |
| --- | --- |
| Roster, Thread (`can.conv`), new chat, find, message menu, forward, questions, approvals, work record, files | Page |
| Thread without `can.conv`; per-Agent session list until the page has all its actions; Agent management (all sections), connections, connecting, OpenClaw direct, account, appearance, Bridge update, help, release notes, favorites, archives | Native, opened with `page` |
| Paywall, share chooser, What's New, review request, posters, chat export | Native sheet above the page |
| Phone abilities an OpenClaw Agent uses | Native; they belong to the last opened 3.x connection that supports them |

On desktop and web, Agent management, archives and posters are absent in 4.0; one line points to the phone or the official app.

**Status.** Phone: the page handles boot, saved sources and a confirmed switch to the native interface from the computers menu when the shell offers it. Mounting the page and handling the switch in the app are pending (SHELL-6b and SHELL-13). Desktop: the same source adapter is ready, preload pending (engine 18). Web: browser clipboard and external links are handled locally, native pages and switching interfaces do not apply.

## 10. Replacing a 3.x connection

One pure rule, run only in the page:

```ts
// packages/inbox/src/replace.ts
export interface LinkHealth { id: string; up?: number /* since when; absent while down */; host?: Pick<Host, 'agents' | 'replaces'> }
export interface Cover { by?: string /* the link that stands in; absent: shown */; lost?: number /* since when it cannot */ }
/** One 3.x source. busy: unsettled messages or an open conversation. again: look once more at that time. */
export function nextCover(before: Cover, old: { fp?: string; busy: boolean }, links: readonly LinkHealth[], now: number): Cover & { again?: number };
export function sameConversation(old: { host: Pick<Host, 'fp'>; item: Item }, linked: { host: Pick<Host, 'replaces'>; item: Item }): boolean;
```

| Event | Effect |
| --- | --- |
| A link has been up for 5 s, lists the 3.x source's `fp` in `replaces`, and that Agent's seat is `ready` | Hide the 3.x source |
| The link has been down, or that seat not ready, for 20 s | Show it again. A matching 3.x row says what the link row still has queued, held, sending or unsure, and a new send there asks first until those settle |
| The 3.x source has queued, held or unsure messages; one of its conversations is open | It stays visible until they settle; the conversation keeps its key until the user leaves it |

- The page reports the covered source ids in `link/state` only after replacement. The phone can rest those background readers, keeping an active or pinned connection and restarting readers on link loss or page restart. A replacement with weaker access never hides an accessible old row. Even with full access, wait when a partial list cannot match an old row, nothing matches, or an unmatched row has a draft, a pin, unread work or a running turn. Desktop and web use the same row rule and have no phone watchers. On the first cover the page carries marks to the matching rows. The later time wins and originals stay. On a fallback it marks the matching 3.x rows read as far as the link's rows were read.
- A late 3.x draft rechecks the cover. Once the link is stable, each verified match can carry its draft even if the rest of the connection must stay visible. Both rows must allow full reading and the link must allow writing. Leave the original in place. Never overwrite an existing draft or copy a draft still being edited. If pictures arrive first, only complete an untouched copy. The page remembers up to 64 recent transfers as local digests to avoid refilling a cleared or sent composer on restart. These take only the space left by user preferences in the 8 KiB startup budget. The digests contain no draft text or identifiers.
- Fingerprint: `base64url(SHA-256(utf8('clawket-replaces/1\n' + backend + '\n' + kind + '\n' + value))[0..16))`, without padding. `kind` `relay`: `value` is the gateway id (Hermes: bridge id) as stored. `direct`: the Bridge's own random token. None for direct OpenClaw connections, whose secret a person chose, and none for `local-model`. The function and its vectors are in `packages/link` and used by phone and engine.
- So a direct OpenClaw connection is never covered by itself. Once a link lists OpenClaw as `ready`, its connection page offers to hide it; the user decides and can show it again.

## 11. Look, layout and access

```ts
// packages/inbox/src/look.ts: these types first. The resolver, monochrome.json and the accent and wallpaper palettes follow in ui 2 with every importer
export type Accent = 'mono' | 'iceBlue' | 'jadeGreen' | 'oceanTeal' | 'sunsetOrange' | 'rosePink' | 'royalPurple';
export interface Look {
  mode: 'light' | 'dark' | 'system'; scheme: 'light' | 'dark'; accent: Accent; textScale: number; chatFont: number;
  bubble: { style: 'solid' | 'soft' | 'glass'; opacity: number }; avatars: boolean; usage: boolean; reduceMotion: boolean;
  // When the native phone has a custom appearance, the resolved colors travel with it. No file name crosses.
  chat?: { outgoing: string; ink: string; incoming: string; edge: string; stroke: number;
    gradient: readonly [string, string, string]; doodle: string; doodleOpacity: number };
  wallpaper: { kind: 'pattern' | 'photo' | 'plain'; id?: string; blur: number; dim: number };
}
// packages/inbox/src/access.ts
export type Level = 'open' | 'preview' | 'locked';
export interface Access {
  loading?: true; full: boolean; graceUntil?: number; nextSwitch?: number; canAdd: boolean; // the last three are for wording only
  rules: { source: string; agent?: AgentId; person?: string /* scopedId */; main?: true; keys?: string[] /* page keys */; level: 'open' | 'preview' }[];
}
export function levelOf(access: Access, item: Item): Level;                       // full or loading: open. First rule wins. None: locked
// packages/inbox/src/layout.ts
export function panes(o: { kind: HostState['kind']; width: number; textScale: number }): 1 | 2;
```

- A new user gets `plain`, `solid`, `mono`. A saved appearance keeps what `normalizeChatAppearanceSettings` gives today.
- Measure the window inside its physical left and right insets. A phone can report an active division in view coordinates with the measured width and height, including changes without a resize. Ignore mismatched frames. Keep the editor and conversation mounted across pane changes. See [iPhone Duo](../3.0/26-iphone-duo.md) for pane and overlay placement.
- Two panes: from 760 px on desktop and web; on the phone app from 840 px when `width / max(1, textScale)` is at least 720. The result is `data-layout` on the root; styles use it, not media queries. Reading width is 760. Beside the list the page opens a conversation by itself, but never one of a 3.x connection: there reading may start Claude ([section 13](#13-claude-code)), so the pane stays empty until a tap.
- Pro is computed only in the shell, from today's functions. The free unit is one Agent on one computer; `local-model` is its own. Outside it everything is locked. Inside it a non-main assistant of an Agent with several is locked; main conversations, conversations made in the app and all conversations of a coding Agent are open; any other shows its last two messages.
- `levelOf` compares ids in the page's form ([section 2](#2-ids-and-keys)). The shell writes `person` with `scopedId(source, assistant)` and `keys` with `itemKey`, and gives a row of its own that form before it asks.
- A link inherits the free unit of the 3.x connection it covers. On a first pairing without one the shell takes the Agent of the most recent conversation in the first full list (`keep/list`), which does not start the 24 hours. `free` changes it under today's 24-hour rule. Desktop and web pass `full: true`.
- A locked row keeps title and time, shows a lock, and is left out of counts, badge, find and notifications. While `loading`, nothing is drawn as locked and opening waits. Pro is a client rule, not a security boundary.

## 12. The engine on a computer

One engine per user account, a process of its own. The CLI service and the desktop app share it.

| File in `~/.clawket/engine/` | Contents |
| --- | --- |
| `config.json`, `off` | `{v, min, enabled}`; `off` exists when the owner turned 4.0 off |
| `owner.lock` | `{v:1, pid, startedAt /* as the OS reports it */, nonce /* 32 hex */, by: 'service'\|'desktop'\|'terminal', version}`, created exclusively |
| `endpoint.json`, `handover.json` | `{v:1, nonce, port, api, version, by}`, written after listening, removed on exit; `{v:1, nonce, until}` |
| `owner.token`, `bridge.token`; `identity.json` | 64 hex each; link and signing keys, written once, with `identity.json.bak` |
| `devices.json`, `state.json`, `queue.json`, `receipts.json` | Separate, each with the last good copy as `.bak`. `devices.json` also holds the switches `lan` and `away` and the local port |
| `claude-code/`, `codex/`, `pi/`, `deepseek-harness/`, `hermes/`, `openclaw/device.json` | Per-Agent state |
| `uploads/`, `thumbs/` | What devices sent, one folder of files named by hash; small pictures, made again when they are missing |

- Every file is `0600` (Windows: an ACL for the user), written by temporary file, fsync and rename, and carries `{v, min}`. A reader opens it when its own version is at least `min` and keeps fields it does not know. A damaged file is renamed `<name>.broken-<time>` and reported in `Host` and `clawket doctor`; the engine continues without that part. When `identity.json` and its backup are both unreadable, the link stays off, also after a restart, the computer says so (`Host.away.why`), and only the owner creates a new identity, by resetting the engine.
- **Attach.** Read `endpoint.json` and the token, call `GET /v1/info` with header `x-clawket`; the answer repeats the lock's nonce. A lock is stale only when its process is gone, or when nothing answers and the process start time differs. Recovery first claims the dead lock exclusively and then replaces it, so two starters cannot both win ([rules](../rules/engine.md#one-owner)). A live but silent owner is waited on for 20 s and then reported, never killed. Ports 4417 to 4436, first free. `@clawket/engine/client` is the only implementation and the only caller of the loopback API, the Bridges included.
- **Version.** Only `packages/engine/package.json` `version` is compared. It rises in every pull request that changes engine behavior. Product versions are never compared; the phone decides by `Host.can`.
- **Handover.** A strictly newer engine asks with `retire {idle}` again and again; the older one answers how many turns run or are about to, and leaves at 0. An explicit update sends `now`, which ends running turns and says how many. The old engine writes `handover.json` (15 s) before it releases the lock; any starter that did not ask it to leave waits ([rules](../rules/engine.md#replacing-it)). `clawket update` never stops an engine that is `by: 'desktop'`.
- **Starting.** Updating the computer starts nothing. The engine starts on `bridge.link.offer`, `clawket link`, `clawket open`, `clawket engine on`, on `clawket pair` when a link code is all it has to show, and in the desktop app; from then on the service supervises it. After 10 minutes without a linked device or attached client it stops listing and closes Agent processes, and wakes on the next request.
- **Supervision.** `clawket run --service` supervises whatever exists of OpenClaw, Hermes and the engine, never exits because one is missing, and rechecks every 30 s. OpenClaw runtimes stay in that process as today. The engine is launched like the remote updater, outside the service's process group, and restarts after 1, 2, 4 … 60 s, reset by 5 healthy minutes.
- **Package.** The npm package holds `dist/index.js` and `dist/engine.js`. The engine always runs as `dist/index.js engine run`, which loads `./engine.js`, so a broken engine cannot stop a 3.x command. Both are built for Node 20.3. It is its own target of `clawket update`, never a `--backend` value.
- **One writer per native conversation.** All Clawket processes share `~/.clawket/<backend>/session-owners/<sha256(nativeId)>/owner.lock` for Claude Code, Codex and Pi ([rules](../../packages/bridge-runtime/docs/rules/session-owners.md)). A process that wants a conversation writes `want` beside it. An idle Codex holder checks every 2 s and lets go when Codex has its own writer lock and no Desktop broker is connected; every other holder keeps it. Meanwhile the route is `wait` with `route.busyInClawket`. DeepSeek Harness uses its own lease; Hermes and OpenClaw serialize in their servers. With unknown ownership the engine refuses.
- **OpenClaw** sees the engine as its own device with the real platform; approval is asked with `tip.openclaw.allowDevice`. **Hermes** is started only through `ensureHermesGateway`, one owner record and a start lock, never when a Hermes Bridge is configured, and never replacing a gateway Clawket cannot prove it started.
- Loose conversations live in `~/Clawket/Chats`. Variables: `CLAWKET_ENGINE_HOME`, `CLAWKET_ENGINE_PORT`, `CLAWKET_ENGINE_PROXY`; the Agents' own home variables are honored. PATH and proxy are resolved inside the engine, not passed by the starter. The prototype's data is imported once, by copying, when no identity exists and the prototype is not running. `claude:` and `deepseek:` keys become `claude-code:` and `deepseek-harness:`.
- CLI: `clawket engine <run|start|stop|restart|status|logs|on|off|reset>`, `engine lan on|off`, `engine away on|off`, `clawket link`, `clawket open`. `clawket open` opens the [web page](#19-web-page-and-agent-written-content) in the browser with a new invitation for `write` and scope `all`; like any first invitation it turns on local network and room. `clawket reset` does not touch the engine.

### What the engine uses from `bridge-runtime`

`ClaudeService` and `CodexService` run inside the engine with its own state directory, through public members only. No `as any`, no private member, no replaced method; a check enforces it. A file format, native protocol or lock is read by one module, in `bridge-runtime`. 3.x defaults do not change.

| Module | Added |
| --- | --- |
| `ClaudeOptions` | `query?` (conversation processes only), `listOwners?()` (list reads take holders from files), `maxSessions?` (3.x 2, engine 6), `maxRecords?` (3.x 500, engine 5000) |
| `ClaudeService`, `claude-code/desktop-holder.ts` | `nativeRef(key)`, `addProject(path)`, `isLive(key)`, `isSettling(key)`, `release(key)`, `historyStamp(key)`; `prepareModel(key, {model?, level?})` for the next message, `modelChoices({key?, cwd?}, open)`; `claudeHolders()`, `claudeDesk()`, read-only |
| `CodexService` | `elicitation` event and `answerElicitation(id, allow)`, `nativeRef`, `unconfirmedSessions`, `activeRun`, `turns`, `readConfig`, `modelCatalog`, `addProject`, `historyStamp`, `maxRecords`, `heldProbe: 'onOpen' \| 'beforeSend'` |
| Both services | `engineSessions()` returns a strict catalog or rejects on partial discovery. `chat.history {quiet: true}` reads ahead without counting as opened. Claude: files only. Codex: only when its index provably covers the whole conversation, only through the App Server already running, and not while a turn of it runs; otherwise it is refused, which means "not available now". `SessionHistory.incomplete` (Codex): messages may be missing that cannot be read now; show it, and read again when `historyStamp` changes or the holder lets go. The fast first page of a history (Claude reads a long file from its end) |
| Pi, DeepSeek Harness; Hermes, OpenClaw | `PiRpc.pid`, path, history and RPC exports, `nativeRef`, `addProject`, `prepareModel`; `hermesApiKey`, `ensureHermesGateway`; artifact and tool-result helpers |
| `agent-protocol` | `ApprovalRequest.subject?: {kind: 'site' \| 'app', name, icon?}`, `link-upgrade.ts` |

### Systems

`packages/engine/src/platform/` is the only place that names an OS program. Every call has a timeout and gives nothing on failure. A missing ability is absent from `Host.can`, `Seat` or `Route`, never an error.

| | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Desktop app | Signed and notarized installer, updates itself | Command line and web page | Unsigned test build; command line and web page |
| Agents: list, read, send, answer | Yes | Yes | Yes, where the Agent has a Windows build |
| ChatGPT holds a Codex conversation | Can be asked to quit | Not offered | Not offered |
| Open in the official app | Yes | When a handler is registered | When registered |
| Previews of files | Drawn by the system | The image itself up to 2 MB | As on Linux |

### Today's desktop

- Find in conversation, quoting, reading position, tables, setup and sign-in help and the sample conversation (data in `packages/inbox`, never in a source) move to `packages/ui`; `text-matches.ts` and `messageQuote.ts` to `packages/inbox`. OpenClaw history before a reset (`conv.cursor` continues into it), Gateway search (optional `node:sqlite`), diagnostics (`diagnose`), discovery (`setup.hide`) and reading marks (imported once) move to the engine.
- Web access, the first desktop pairing and the old web page are removed; no released client uses them. The old renderer is deleted last: after the shared rules and tests have moved, the new shell stands beside it, and the web build is replaced. That pull request names, for every deleted test, its replacement or why it no longer applies.

**Client status.** The desktop development entry and the offline sample use the [desktop host](../../apps/desktop/docs/rules/access.md#40-development-entry). Phone upgrade integration is pending the phone pairing task. The hosted web client remains separate pending L13. Distribution switches stay off.

## 13. Claude Code

**Clawket starts or contacts Claude only as the direct result of a user action.** The user's account is worth more than any feature. "Contact" is starting the `claude` executable, opening an Agent SDK session, or any request made with the user's login. Every allowed contact is in this table; a new one needs the owner's yes.

| The user | Clawket may | Limit |
| --- | --- | --- |
| Opens the new-conversation page for Claude Code, or picks it there (`check`) | Run `claude --version` and `claude auth status --json`, keeping only version and signed in or not | At most once in 5 minutes. Before the first check the seat is `ready` when the executable exists |
| Opens the model list of Claude Code (`models {open: true}`) | Start one process without a prompt, read the list, close it | Cached until the executable or the settings change. Models are never tried out one by one |
| Sends, creates, or releases a held message | Run `claude agents --json --all` once, then start or continue that conversation's process with the user's text | Six at once. Each text goes out once, right away or when the turn it waited for has ended well |
| Answers an approval or question, or stops | Use that conversation's running process | Starts none |

- Only those taps send `check` and `models {open: true}`, and both need `write`. A restored page, another project, `hello` and a reconnect are not taps, and no other command starts them. Without `open`, `models` answers from the cache or with an empty list and no `now.model`; the chip then says it uses Claude's own default.
- A changed model is stored and goes with the next message. `skills` reads files only, `permissions` answers `error.unsupported`, and `diagnose` only looks whether the executable exists.
- After a turn the process may stay idle, sending nothing: 2 minutes for a conversation started elsewhere, 30 minutes for one started in Clawket.
- Not a contact: reading conversation files, the CLI's `sessions/*.json` holder records and the Claude desktop app's session index, all read-only. The list, reading ahead, opening a conversation, `find` and "who holds it" use only these files. Opening the official app by its own link (`official`), on the user's tap, is not one either.
- Never: starting anything from a timer, start-up, reconnect, list refresh, reading ahead, notification or update; asking for usage; probing models or speeds; warming up a process; writing a prompt, title or summary of our own; retrying an unknown send; naming ourselves as an official client; opening `.credentials.json`, a Keychain item or a token, or passing a login on.
- The official Agent SDK runs the installed, unmodified CLI. Tools Clawket adds (handing over files, the official browser switch when the user has already connected it) carry Clawket's own names (`GIFT` in `packages/inbox` for the files), never the name of an official tool, and exist only inside a conversation the user sent from Clawket.
- **Honest identity.** Every process that may start Claude first removes the markers of a surrounding Claude session (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` and the other variables such a session sets for its children; the user's own configuration, such as `CLAUDE_CONFIG_DIR` or a provider choice, stays). It then sets `CLAUDE_AGENT_SDK_CLIENT_APP=clawket/<version>`. It never sets `CLAUDE_CODE_ENTRYPOINT` and never turns off the CLI's telemetry.
- **Sign-in** is the CLI's own, with a Claude plan or an Anthropic API key. Clawket has no Claude sign-in page and never handles either. The sign-in help says in plain words that Anthropic gives no guarantee for third-party apps on a plan, that an API key is the documented way, and in which regions Claude may be used. No text of ours says that this is approved or that an account cannot be suspended.
- **One person.** An invitation with `write` is for the owner's own devices, and the page that makes it says so. For anyone else the page offers a view-only one.
- **The released 3.x Bridge** starts the executable for `health`, `sessions.list`, `sessions.sync`, `sessions.activity`, `sessions.create`, `chat.history`, `chat.send`, `clawket.artifacts.open`, `models.list` and `models.select`. The phone's 3.x source must not add to that. For `claude-code` it never asks for activity and never reads ahead. It reads history when the user opens the conversation, after a gap while it is open, and once when a run ends, with no trailing reads. Lists and health keep exactly today's cadence, and `models.list` needs `open`; without it the answer is what the user opened last, or an empty list. A chosen model is kept on the phone until the app closes, and `models.select` goes out right before the user's next message. Changing that Bridge is the owner's decision.
- Tests: with a fake executable and SDK, starting the engine, an hour of list loops, opening conversations, reconnecting and an update make zero contacts, and each table row makes exactly its own. With a fake adapter, an hour on the home page and in an open conversation calls those Bridge methods no more often than 3.x does. In the page, opening the new-conversation page, changing the project and restoring a page send no `models {open: true}`.

| Decided after the account-safety review of 2026-12-25 | |
| --- | --- |
| A message typed while Clawket's own turn runs | Waits and goes out once when that turn has ended well. After a stop, a failure or a restart it is `held` until the user releases it |
| A message for a conversation another Clawket process holds | `held` when that wait ends; the user releases it |
| Taking over a conversation held by a Claude desktop window (`cost: 'release'`) | Not built. It is `no` with `copy`, and the rule in `claude-pi-deepseek.md` keeps its full force |
| Thinking level | `Model.levels` comes with the model list. The choice goes with the next message, inside that conversation's process |
| Speed | `speeds` is empty: whether an account has it can only be found by trying |
| Quota | Only what a reply the user asked for brings along (`rate_limit_event`), kept with `asOf` and worded as "as of the last reply". Without it `Seat.quota` is absent. `quota` skips Claude Code; nothing is ever sent to learn it |

## 14. Loopback, local network and room

| | Loopback | Local network | Room (Worker) |
| --- | --- | --- | --- |
| Serves | The engine API | A WebSocket at `/v1/link`, nothing else | The same bytes through `apps/link-worker` |
| On | Always | From the first invitation or accepted upgrade; `lan` turns it off | The same; `away` turns it off |
| Trust | `owner.token` in the `x-clawket` header, compared in constant time | Noise only | Noise only |
| Refuses | Any `Origin`; a `Host` other than `127.0.0.1:<port>` (421); POST that is not JSON; `OPTIONS` (405) | Web origins (`http`, `https`); more than 32 sockets, 6 per address | [Worker](#the-worker) |

- Loopback binds to 127.0.0.1, serves no page, has no unauthenticated endpoint and takes no token from a URL. Its client is the device `here`.
- The local listener binds to private interfaces, all at one port (the last one used, else the first free one of 4437 to 4456), and accepts a missing, `null`, `file://` or app-scheme `Origin`. Everything but the upgrade is an empty 404. Push registration never changes `away`.

| Loopback route | Request and answer |
| --- | --- |
| `GET /v1/info` | `{v, api, version, nonce, by}` |
| `POST /v1/ask` | `{c: Command, p: params}`. 200 with the JSON result, else 400 with `{code, error}` as on the [wire](#wire) |
| `GET /v1/events`, a WebSocket | From the engine one `SourceEvent` per text frame, `hello` first. To the engine `{t: 'view', key?}` and `{t: 'front', on}` |
| `GET /v1/bytes?ref=…&small=1` | The bytes, with `Range`; type, name and size in the usual headers; 404 with a `file.*` code |
| `POST /internal/link/offer`, `/internal/link/join` | The only two that take `bridge.token`; 10 joins an hour per backend |

### Wire

```ts
// packages/link/src/channel.ts
export type WireCode = 'unsupported' | 'forbidden' | 'gone' | 'busy' | 'limited' | 'too_large' | 'offline' | 'refused' /* the source's own no */ | 'failed' /* outcome unknown */;
export type Reply = { ok: true; json?: unknown; data?: Uint8Array; mime?: string; name?: string; size?: number }
  | { ok: false; written: boolean /* false: it never left */; code: WireCode; error?: unknown };
export type ChannelEvent = { t: 'up'; way: 'near' | 'far' } | { t: 'event'; event: unknown }
  | { t: 'down'; why: 'starting' | 'away' | 'net' | 'old-app' | 'old-computer' | 'removed' | 'stranger' };
export interface Channel {
  connect(): void; close(): void; wake(): void;                                   // wake: back on screen, or another network
  request(name: string, params: unknown): Promise<Reply>;                         // never rejects, never repeats
  view(key?: string): void; front(on: boolean): void; on(event: (e: ChannelEvent) => void): () => void;
}
// packages/link/src/client.ts, for the page. createChannel(options) returns it
export interface DeviceChannel extends Channel { learn(reach: unknown): Reach | undefined }   // Host.reach in, what to save out
// packages/link/src/lines.ts and visit.ts, for the engine. new Lines({self, room, desk, pack?})
export interface Lines { open(door: Door): Line; remove(key: string): void; close(): void }   // Line: frame(bytes), close()
export interface Desk {                                                          // called only for a device that is there now
  standing(key: string): 'device' | 'removed' | 'unknown'; claim(key: string, claim: Claim): Promise<boolean>;
  join(peer: Peer): void; leave(peer: Peer): void; view(peer: Peer, key?: string): void; front(peer: Peer, on: boolean): void;
  request(peer: Peer, name: string, params: unknown): Promise<Answer>;
}
```

- `Noise_IK_25519_ChaChaPoly_SHA256`, prologue `utf8('clawket-link/1|' + room)`. The version byte, the `/v1/` path and the prologue change together. A side keeps answering the previous version as long as `tests/compat` lists a released client that speaks it.
- Frames, at most 65536 bytes: hello `0x01 | u8 version | message 1` with an empty payload; answer `0x02 | message 2`, payload `{v, min, max, caps[]}`; data `0x03 | seal(u8 last | u32be id | up to 60000 bytes)`. The nonce is the counter of that direction. A piece that is not the last carries at least one byte. Any failure closes the channel.
- Between device and computer, outside encryption only `{"t":"here"}`, `{"t":"away"}`, `{"t":"again"}` and `{"t":"version","min","max"}`. They are hints: the worst a false one does is end a channel, which whoever can send it can do anyway. `here` asks for a hello; the Worker says it in a room, `Lines` on the local network. If the encrypted `max` shows a newer common version, the device reconnects with it.
- Message: `u32be headLength | JSON head (16 KB) | body`. Request `{q: n, c: Command, z?: 1}` and JSON parameters. Success `{a: n, ok: 1, z?, m?, n?, s?}` and JSON or bytes. `m`, `n` and `s` are the bytes' MIME type, name and full size. Failure `{a: n, ok: 0}` and `{code: WireCode, error: Say}`. Reading bytes is `{q: n, c: 'bytes'}` with `{ref, at?, n?, small?}`; it is no command, but passes the same scope check. Event `{t}` and JSON. Also `open {v, caps, app, lang, id, n}` first, `use`, `view {key?}`, `front {on}`, `ping`/`pong {n}`, `claim {code, name, kind}` answered with `claim {ok}`, `stranger`, `removed`. `z: 1` is gzip. An unknown `code` reads as `failed`.
- Order: messages take turns frame by frame. One that needs more than one frame can be passed by any later message, and so can an event that waits behind such an event. All others arrive in the order they were sent, and events always keep their order among themselves. An answer can therefore arrive after a newer event; [section 5](#5-sources-and-events) says who resolves that.
- Limits before the device is recognised: 4 KB of data frames in all, 3 hellos, 10 s. The first data frame always counts, also from a stored device. After: 32 MB per message to the engine, 48 MB to the device, 16 partial messages, 64 MB of partials; unpacking stops at four times the wire limit. At most 64 MB wait to be sent, and 64 MB to be handled; more closes the channel. Bytes go in ranges of at most 400000. KB and MB are 1024 and 1024².
- A new handshake runs beside the live channel and replaces it once its first data frame decrypts and is within the limits. The engine keeps 32 recognised and, separately, 8 unrecognised lines, and computes 4 handshakes at once. Over a limit, the device with the most lines, or the way with the most strangers, loses the line that has been quiet longest. Somebody else's handshake never replaces the channel of a recognised device, and a rule broken by a stranger costs only its own line.
- After `open` a stored device gets `hello`, a removed one `removed`, any other `stranger`; a device with a code sends `claim` right after `open`, on one way only, and waits for its answer. `ok` is true whenever the device is stored by then, so a code whose answer was lost is simply sent again. One device has at most 128 requests under way, over all its lines and until the engine has answered them; one more is `busy`.
- `id` is random for each channel object of a page, so two tabs differ, and `n` rises with every attempt; ways tried together share it. On the channel it takes, the device sends `use` before any request, and the engine ends the other lines with the same key and `id` whose `n` is not higher. Otherwise a relay could close only the device's socket, keep a request and deliver it a day later. The id is new after the app was ended, so then an old line lasts until its socket ends.
- Whoever holds a socket ends it when the device is gone: the Worker in a room, the engine on the local network, with TCP keep-alive. The system of a frozen phone still answers that, but its app would not answer a WebSocket ping.
- The device counts deadlines in seconds in which it was awake. A second that takes over three means that the app was frozen or the clock was set: nothing is counted, what has arrived is read first, and the computer is asked again. In front it pings every 20 s and gives up 8 s after a ping without a sign of life; bytes of a long upload that may still be under way are allowed for. A request ends as `failed` 60 s after its last byte left. The engine reads no clock at all: a device is in front until 45 s after its last ping.
- The device tries local addresses and room together. The first channel to receive `hello` is used, the other closed. In a room it tries the local addresses again after 10 s and then once a minute, and moves only with nothing in flight. Reconnects back off 0.5 to 30 s with jitter, and at once on waking or a network change, unless the attempt under way began less than a second ago by the clock.
- `removed`, sent encrypted, deletes the link, its push key and its kept content on the device, after the page has offered drafts and unsent text for copying. `stranger` means `down {needs-you}` and keeps everything. A device accepts only private addresses, the official relay of its own build, or the custom relay of its invitation (`LinkRef.invited`), to which a computer can always return. Private is 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 (Tailscale), fc00::/7 and fe80::/10; `isPrivateAddress` in `packages/link` decides.

### The Worker

The reasons, the answers to an action and how it is run are in [its rules](../rules/link.md).

| Topic | Rule |
| --- | --- |
| Routes | `GET /v1/computer/:room`, `GET /v1/device/:room` (upgrades), `POST /v1/act/:room`, `GET /v1/health`. A room is 22 base64url characters. Everything else is 404 |
| Computer | Signs the challenge within 10 s. At most 4 unproven sockets; a fifth evicts the oldest unproven, never the proven one |
| Device | 6 unconfirmed slots of 20 s, 24 confirmed by the computer. The 20 s run only while the computer is there. One more takes the place of the oldest unconfirmed, or of the quietest confirmed one. An unconfirmed device may send 64 KB in all |
| Limits | 64 MB burst and 1 MB/s each way, kept in the socket attachment. New sockets: 60 a minute per address and room, then 429. Clients that ignore their close make the room restart once they have sent as much as one device may, or at 2,000 sockets. New rooms: 10 an hour per hashed address. A room unused for 90 days is deleted |
| Actions, push | An action's body starts with the 8-byte key id; an id the computer did not register is 404. 10 a minute per id, 30 per hashed address. Push: 60 at once, then 1 per 6 s per room; 30 a minute per token |
| Close codes | 4001 not yours, 4003 removed, 4008 over a limit, 4011 replaced, 4012 too slow. An engine replaced 3 times in 10 minutes stops and says in `Host.away.why` that another copy of this computer is running. It tries again when the owner turns `away` on or makes an invitation |
| Logs, configuration | Counters of fixed categories. No room, token, key id, address, URL or payload; Workers Logs and traces off. Only example files with placeholders are committed. Secrets go in from standard input. Test hosts are honored only on loopback |

Between computer and Worker, frames of a device are binary with its u32be number in front; the Worker adds and removes it. Everything else is JSON text:

| From the Worker | From the computer |
| --- | --- |
| `{t: 'who', nonce}`: the challenge | `{t: 'proof', key, sig}`: Ed25519 over `clawket-room/1\|<relay host>\|<room>\|<nonce>`. The room is the first 16 bytes of SHA-256(`key`), base64url |
| `{t: 'ok', push: {ios, android}}`: proven, and what it can deliver to | `{t: 'keys', kids}`: every valid push key id, after `ok` and at each change; replaces the last list |
| `{t: 'bye', id}`: the device left | `{t: 'keep', id}`: recognised. `{t: 'drop', id}`: close it with 4003. `{t: 'again', id}`, `{t: 'version', id, min, max}`: passed on without `id` |
| `{t: 'pushed', n, to, after?}`: [the result](#18-push), `after` in seconds | `{t: 'push', n, p}`: one notification |
| `{t: 'act', n, b}`: a lock-screen action, sealed | `{t: 'acted', n, b}`: its sealed answer, within 20 s |

The computer sends `ping` every 25 s and counts as away after 75 s without one.

Addresses: relay `https://link.clawket.ai`, page `https://web.clawket.ai`. Preview is a separate Worker with separate objects and secrets; a Preview build never contacts Production. The production relay address enters a store build only after a real phone on mobile data has connected through it. The relay is part of each link, so a computer can announce a new one inside the channel.

## 15. Pairing

- Address: `https://web.clawket.ai/link#1.<base64url>`. The secret stays in the fragment. Bytes: `u8 1 | public key 32 | room 16 | code 16 | u8 relay (0 production, 1 preview, 2 custom: u8 length + lower-case host[:port], always https) | u8 count, at most 4 | count × (u8 family 4 or 6 | address | u16be port)`. A later version, before the dot or in the first byte, says to update Clawket. An address that is not private is ignored.
- The code is 128 random bits, lives 5 minutes, is kept as a hash, works once, is bound to `write` and `scope`, and is claimed only inside the channel with `claim {code, name, kind}`. Three wrong codes close the line. A new invitation cancels the old one. The computer then shows the device with Remove (`joined`).
- `clawket pair` keeps its output and QR bytes. A 4.0 phone that scans one upgrades afterwards. Where it ends today because neither OpenClaw nor Hermes is found, it prints the link code and one line naming `clawket pair choose` for older phones. `pair --json` gains an additive `link`, `null` when there is a 3.x result and the engine is not already on.
- `clawket link` prints a new code. `clawket link devices`, `allow <id>`, `readonly <id>`, `remove <id>` manage devices on a computer without a screen. There is no `clawket devices`.
- The desktop app shows the new code, with "My phone has the older Clawket" for a 3.x one. The 4.0 scanner reads both kinds from camera, picture and link. `/link` is a universal link and an Android app link; the association files keep every existing fingerprint.

## 16. Upgrading a 3.x pairing

Nobody scans again. No code crosses the 3.x connection.

| Step | Content |
| --- | --- |
| Capability | `bridge.link-upgrade.v1`, advertised when this computer can start an engine and `off` is absent; never by `local-model` or a Bridge whose private histories cannot be matched. Native Bridges say `linkUpgrade: 1` in health, Hermes lists it, OpenClaw patches it into the connect response. Constants and parsers: `agent-protocol/src/link-upgrade.ts`, registered in `KNOWN_HANDSHAKE_CAPABILITIES` |
| `bridge.link.offer {v: 1}` | `{v: 1, key, room, relay, near, name, agent}`. Starts the engine; `not_ready` until it is up, and the phone retries for up to 30 s |
| `bridge.link.join {v: 1, key, name, kind: 'phone'}` | `{ok: true, id, write, scope}` or `{ok: false, reason: 'disabled' \| 'unavailable' \| 'not_ready' \| 'limited' \| 'removed'}`. `key` is the phone's public key. Repeating it is harmless |
| Phone | Offer, reuse or create the device key, store it as pending, join (10 s, same key again), open the link, check the handshake used the offered `key`, mark it active. One upgrade at a time per computer key. `disabled` waits 24 h. `removed` stops it until a new code is scanned, and says so. `stranger` right after a join: stop, keep 3.x, say so on the connection page |

- The same computer means the same `key`, never a name, address or gateway id. Scope comes from the computer's own runtime files, never from the phone: a device pairing gives the whole Agent, a project pairing gives `roots: [project]`, a Pi grant always needs roots, Hermes gives Hermes. Grants from several pairings are merged per Agent; a whole-Agent grant absorbs that Agent's roots and nothing else.
- OpenClaw uses the relay controls `bridge-link-offer.*` and `bridge-link-join.*`. They answer only on that client's own channel, after the Gateway accepted its `connect` with role `operator`, and with a loopback Gateway. `write` needs `operator.write`; answering asks needs their scopes. Otherwise `link_not_ready`.
- Keep Pi’s private Bridge histories on 3.x. For Codex, Claude Code and DeepSeek Harness, the Bridge submits materialized key pairs locally, never through the phone. The engine matches the complete set within the original project. If it cannot, retain 3.x. Otherwise each corresponding `Item.was` carries the old fingerprint and session key only to that device. A retry cannot remap the same key or widen the original authorization. OpenClaw and Hermes keep their original session keys. Each imported gateway grant requires the same local destination and rights. An alternate gateway on the same computer cannot assume it.
- An upgrade trusts what its 3.x connection already trusts to pass on both keys, and gives no more access than that connection has. The new device appears in the computer's list and can be removed.

## 17. What a device may reach

```ts
// packages/engine/src/devices.ts
export interface DeviceRecord {
  id: string; key: string; name: string; kind: DeviceKind; write: boolean; scope: Scope;
  added: number; seen?: number; via: 'code' | 'upgrade' | 'local'; push?: PushReg;
  from?: string[]; // fingerprints of the 3.x pairings it joined through
  replacements?: Replacement[]; // original scope, rights and local session index, never sent to a client
}
```

- One function, `may(device, command | event, target)`, decides. It covers every command, every `SourceEvent`, bytes and push. `note`, `pair`, `paired` and `joined` are for the owner only, `update` for devices that may write. One table-driven test takes the names from the types and runs each against owner, write, read, one-Agent and one-project devices. `gate.ts` asks it for every receiver, the owner included, between the hub and whoever listens, and builds what differs for each. The hub gives everything and says where a conversation, a project or a file is (`Hub`); it never sees a key or a way.
- The gate sets `Ask.viewOnly` on questions and approvals a receiver may see but cannot answer, in both `conv` and `asks`. A device upgraded with `operator.write` alone can still send messages. Older pages can ignore this hint. Every `answer` still requires the current grant.
- `roots` compares resolved real paths with a separator. Something outside the scope answers `gone`, so its existence is not revealed.
- A queued message names the device that sent it, and `may()` decides again at delivery. Without the right the message becomes `held`, shown only to the owner with the device's name.
- Removing a device also remembers its key and `from`. A join with that key or through one of those pairings answers `removed` until a new code is scanned. When a device is removed or made view-only and such a 3.x pairing still works, the computer says so and offers to end that pairing.
- `more` creates one pending request; the owner says yes on the desktop or with `clawket link allow <id>`, and the engine sends `hello` again. Only the owner token makes an owner; a linked device never is one.
- A file belongs to a conversation, and every read checks that conversation's scope. Paths are resolved first. Refused on every system: key and credential stores, browser profiles, `.env*`, every Agent's login file and all of `~/.clawket`; also devices, sockets and pipes. One that changed since it was named answers `file.changed`.

## 18. Push

```ts
// packages/inbox/src/types.ts
export type PushReg = { on: false } | {
  on: true; platform: 'ios' | 'android'; env?: 'production' | 'sandbox' /* iOS */; token: string;
  key: string /* 32 bytes, one per link */; kid: string /* 8 random bytes */; lang: string; need: boolean; done: boolean; body: boolean;
  agents?: AgentId[] /* what this account can open; absent: all in scope */;
};
```

- What is worth one, in `inbox/news.ts` and `engine/push.ts`:

  | What happened | Phone |
  |---|---|
  | An assistant says something in its main conversation, asked or by itself | Rings, titled with its name |
  | Anything asks for an answer or an approval, or is stuck, a failed schedule included | Rings |
  | An assistant finishes in another conversation | Arrives without a sound, titled with its name, the conversation below |
  | Coding Agents finish | One silent notification for all of them, which counts up |
  | A schedule succeeds, a channel has the reply already, the phone or that conversation on the computer is in front | Nothing |

  A reply in the main conversation that a channel has already delivered is known from the history only, so OpenClaw's main conversation waits for it. A request there still rings.
- What needs the user waits up to 3 days while somebody sits at the computer and lives 7 days at Apple and Google; a message of an assistant 1 and 3 days, finished work 10 minutes and 1 day. Registering again keeps what was told. Within a minute a finished reply whose time still moves is the same one, unless another run has begun there since: `Runs.last` tells, because a short run begins and ends between two looks. When the phone leaves the front, a request it was told and that is still open and unread comes once more, without a sound, in the place of the first.
- `push/test` takes the whole way of a notification and refuses with the reason: `notify.tryAway`, `tryNoService`, `tryOff`, `tryRefused`, `tryGone` or `tryLater`. It is asked for even without `can.push`. Its payload carries `test`, which the phone shows in front as well. A native screen starts it with `noticeCenter.try()`: the shell sends `push/try`, the page asks the computer and answers `push/tried`, and the phone reports the arrival itself.
- The engine decides what is worth a notification, words it in `lang`, and seals title, text, buttons and key with `key`. The Worker gets `{platform, env?, token, kid, c, badge?, sound, loud, thread, same, keep, tidy?}`; `c` is `base64url(nonce12 | ChaCha20-Poly1305(JSON padded to 256))` with additional data `clawket-push/1|down|<kid>`, and `up` for actions, `back` for the answer to an action. The padding is spaces, up to a multiple of 256 bytes; `kid` is in base64url. `thread` and `same` are HMACs of at most 64 characters, `keep` is in seconds, `tidy` shows nothing and only takes back what was dealt with. `NOTICE_CHARS` in `link/limits` is the most `c` may be, which is 2,816 bytes of JSON.
- The Worker passes on only a notification whose `kid` the computer has named with `keys`. The name of an assistant would be readable there, so the fallback cannot carry it. An iPhone gets `{aps, kid, c}`; the alert in `aps` is the phrase `notify.other` as `loc-key`, so the app carries the 19 translations under this name. Android gets data only, all of it text: `kid`, `c`, `thread`, `same`, `badge` when given, and `sound`, `loud`, `tidy` as `1` when set.
- On phones with permission and delivery support, `notifyBody` reflects the saved choice. A `push` request with `body` changes it without asking for permission again. Turning previews off clears earlier notification keys and pending previews on the phone before registering again, including when the computer is offline. On desktop and web, phone notification preferences do not apply.
- `body` is on by default and can be turned off; then the notification says only which assistant wrote or which Agent needs the user. The key changes on every registration; the old one works for 24 h. The badge counts only `agents`.
- A device counts as in front until 45 s after its last ping with `front`; the phone drives `front` from the app state, not page visibility. `can.push` is absent when the Worker cannot deliver to that phone: it names `ios`, `sandbox` (development builds, whose key Apple gives out separately) and `android` one by one. Worker results: `sent`; `gone`: the engine drops the registration; `refused`: not repeated, the registration stays; `retry`: again after `after` seconds or the engine's own pause, three times at most and only within `keep`. No answer at all counts as `retry`. The first try may have arrived after all, so a repeated one is the same message with the same `same`: Apple puts it in the place of the first, though the iPhone may alert again, and the Android app has to do the same by `same`.
- **iOS.** Extension `ClawketNotice` (`com.p697.clawket.notice`, 16.4). It shares only the Keychain group `$(AppIdentifierPrefix)com.p697.clawket.push`, which holds only push keys, available after first unlock. The app's existing group stays first in the entitlement. An unreadable message shows a localized fallback, never ciphertext. Actions need an unlocked phone, register through expo-notifications' delegate list, not as a second notification delegate, and run without starting JavaScript. `aps-environment` is set explicitly for each build and read back from the exported app before a release; `env` comes from the embedded profile, and no profile means `production`.
- **Android.** FCM data messages to a native service in `modules/clawket-push`, extending Expo's. Firebase values come from the build environment; without them the switch is absent and the build succeeds. No `google-services.json`. Channels: needs you, finished. A phone without working Google services is told so and offered no switch.
- **Permission** is asked when the user turns notifications on, or once when it is first of use: after creating a schedule while a computer is linked. `apps/mobile/src/client/notice-center.ts` holds the state, the reason why there is none, and these entries for every native screen.
- An OpenClaw Agent's own `notify` keeps its separate channel and category.

The sealed payload has `{v:1, at, t, s?, b, ks, k?, n?, acts?:[{id,name}], say?, test?}`. A cleanup has `{v:1, at, keep}`. An action starts with the eight raw key-id bytes and a sealed `{v:1, id, k, n, at, do, text?}`. The answer seals `{id,ok,how,why?}`, where `how` is `done`, `gone`, `no` or `unsure`. Buttons offer `yes` for one approval, `no`, `o0` through `o2`, or `say` for text.

Phone: delivery through Preview is verified on real devices. Android: Hermes and OpenClaw, with the phone locked and with the app's process gone. iPhone, with the QA app and OpenClaw: arriving, opening its conversation and replying in place, in the background and with the process gone. A locked iPhone, requests for an approval and Production are pending ([HT-LINK-PUSH-1225](../3.0/PROGRESS.md)). The native screen 电脑和助手 shows state and test. Desktop: reports presence, its own notifications are unchanged. Web: not applicable, a browser page registers for none.

## 19. Web page and Agent-written content

- The 4.0 page replaces the current one at `/` of the `clawket-browser` Worker, once no client in use depends on it. The previous version stays available for rollback. No other old address is kept. Drafts stay in memory, with a warning before leaving; the browser keeps no conversation on disk and offers to forget itself.
- Headers are set in Worker code on every response. CSP: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src blob:; font-src 'self'; connect-src wss://<relay of the build>; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'`. No third-party script.
- The desktop page has the web policy with `clawket-app:` in place of `'self'`, also in `media-src`, and `connect-src ws: wss:` for linked computers.
- The phone's CSP is the first element of `head`: `default-src 'none'; script-src file:; style-src file: 'unsafe-inline'; img-src file: data: blob:; media-src blob: data:; connect-src ws: wss:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`. Where an engine does not match `file:`, the script is inlined with its hash, never with `'unsafe-inline'`.
- Agent text is Markdown. HTML outside a fixed list of formatting tags is shown as text; the list becomes Markdown nodes, never elements from the text. No `dangerouslySetInnerHTML` except our own QR. One function decides on URLs: `https`, `http` and `mailto` open outside after a tap, local paths go through files, everything else is plain text. Remote images are never loaded. SVG is drawn only in `<img>`. HTML is shown as source, or opened in the system browser from the owner's own computer. No iframes.
- The shell itself confirms anything that costs money, deletes a connection or shares a file.

## 20. Limits that keep it fast

| What | Limit |
| --- | --- |
| Cold start to first painted content with kept data, p50, release build | At most 200 ms slower than the 3.x roster on the same phone; 1.2 s on the iPhone and 1.8 s on the Android test device, where the page alone takes about 0.76 s. The 3.x baseline is measured first |
| Page | 60 conversations in memory; from 40 turns it draws a window, never more than 500 turns at once, and the line being read moves by at most 1 px. `content-visibility` does not replace the window |
| Engine | A list takes at most 4 s per Agent and one slow Agent never blocks the others; a history 6 s |
| Reading ahead | One request at a time per source; files or cache only |
| Pinned timing | Live text 60 ms, bridge lists 250 ms, `keep` 700 ms per name, voice level 80 ms |

## 21. Switches, and what 3.x keeps

| Switch | Off (the default on `main`) |
| --- | --- |
| Phone build value `EXPO_PUBLIC_CLIENT=1` | Native interface; no WebView check, no setting, no push registration, no new storage key; the 3.x queue and ledger stay in memory as before |
| CLI build constant `CLAWKET_ENGINE` | `link`, `engine` and `open` are not listed and say they are not available in this version; no Bridge advertises the upgrade; the service never starts an engine; `clawket pair` behaves as before |
| Link Worker and web page | Preview addresses only |

- They are not user settings. The release pull request removes them and records what was verified.
- Both accept exactly `0` and `1`. An official phone build must state `EXPO_PUBLIC_CLIENT=0`, and `check-public-config.mjs` fails when it is missing, `1` or anything else; other builds may leave it out, which means off. A CLI build without `CLAWKET_ENGINE` is off, the value is written into the bundle, and `verify-package.mjs` packages nothing but `0`. The first 4.0 code on the phone reads the value through `src/config/public.ts`, on only for `'1'`.
- Released apps keep working with new computers, and new apps with old computers: Bridges, identities, QR formats, Relay, Registry and `local-model` do not change. Every addition is additive and negotiated.
- A Bridge patch may ship from `main`, because the switches are off. A 3.2.x phone fix, if the owner asks for one, branches from the released commit, iOS `6cb97dda` (3.2.1) or Android `ed3fb7d9` (3.2.0), never from `main`.
- The old interface in 4.0 is the native app on `main`, frozen except for bug fixes. Speed baselines and every upgrade test start from the store versions with real 3.2.x data. Nothing a 3.x user has is migrated destructively. Mac Catalyst stays out of scope.

## 22. Tests that gate it

| Where | What |
| --- | --- |
| `packages/inbox`, `packages/link` | Recorded histories of all seven backends; keys, phrases, access, replacement, the route cases; judging per language. Noise, seal, invitation and fingerprint vectors; limits; hostile and replayed frames |
| `packages/engine` | The command table against fake backends; `may()`; receipts and queue killed after `queued`, after `started`, after the Agent answered and at `done`; lock races, stale locks, reused process ids; handover both ways; state read by the previous version; Claude contacts |
| `apps/mobile/src/inbox-source` | One scripted story for seven backends with exact prompt counts; watchers never write; the ledger killed at the same four points |
| `packages/ui` | A scripted source in headless Chromium: phone, tablet and desktop, light and dark, both directions; a hostile transcript on every change; unknown codes, events, Agents and fields |
| `apps/bridge-cli` | OpenClaw only, Hermes only, both, neither, each with the engine off, healthy and crashing; output identical to 3.1.24 with the switch off; the packed package on Node 20.3.0 on three systems |
| `tests/compat` | 3.2.x phone with a new computer, new phone with a 3.x computer, both new, engine off. Red blocks every deployment |
| On devices | Upgrade from the store versions; the WebView's keyboard, back, long conversations and cold start; a page killed during a reply |
| Checks | `check:ui-i18n`, `check:ui-safety`, CSS direction, client bundle, import boundaries, private-member use. Each prints a count and has a corrupted-input test |

CI adds one job, `client`, which also packs and starts the CLI on Linux with Node 20.3.0 and 22; the gate then requires five. Windows and macOS engine checks are steps of the existing desktop matrix, which `packages/ui` alone does not trigger. A new `docs/rules` file lands with its topic row in the pull request that creates it: `link.md` with the Worker, `engine.md` with the lock, `client-shell.md` with the phone shell. Details move there from here. The pull request that creates `packages/inbox` replaces the module list in the root Cross-Client rule with one line and adds the rows of the new packages, inside the size limit.

## 23. Order of merging

Names are the task ids of the five areas: ui, link (L), engine, phone shell (SHELL), 3.x source (legacy), and cross-cutting (X).

| Wave | Contents |
| --- | --- |
| 0 | This contract; X1 CI and boundaries; SHELL-1, the device test of the WebView with an exit rule |
| 1 | ui 1 (the files of section 1, alone and first); then ui 2 shared rules; L1; engine 1–5 hooks; SHELL-6a; legacy 3–5; X2 switches |
| 2 | ui 3–9; L2, L3; engine 6–8; SHELL-2 to SHELL-5; legacy 2 (the message mapper only), 6–9 |
| 3 | ui 10–14; L4–L6; engine 9–11; SHELL-6b to SHELL-9, SHELL-11; legacy 10–12, 14 |
| 4 | L7–L12, L14; engine 14–17; SHELL-10, 12, 13; ui 15, 16; X5 update; X6 conversation features |
| 5 | engine 18–20, then X4 management; L13 web; X3 Mac and Windows builds; X7 community builds; X11 phone abilities; ui 17 |
| 6 | engine 21, 22; X8 upgrade runs; SHELL-14; L15; X9 release material; X10 removal of what never shipped; then the switches |

- Legacy 1 and 13 are dropped, covered by ui 1 and engine 17. Engine 12 is part of L6, engine 13 of L5 and L7; what depended on them depends on those. L2 delivers the channel, ui 9 both `Source` adapters.
- ui 7 (catalogs) lands before engine 9, legacy 7 and L7. SHELL-1 answered on 2026-12-25 with a probe on the Android test device: the page ships on Android too. Still open, and gating the release rather than the work: cold start behind React Native against the 3.x baseline, the same questions on iOS, react-native-webview itself, a slower phone, Gboard and TalkBack. SHELL-3 measures them first. If one fails for good on Android, Android keeps the native interface.
- engine 1's shared lock ships in a Bridge release before the engine is switched on. Packaging, uploading, submitting, deploying to Production and publishing to npm follow the Release Authorization Rule. The program ends at "ready to submit".
