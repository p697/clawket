# Inbox

What every 4.0 client and every source of conversations agrees on. The contract is [`docs/4.0/unified-architecture.md`](../../docs/4.0/unified-architecture.md); when code and contract disagree, fix one of them in the same change.

| File in `src` | Holds |
|---|---|
| `say.ts`, `notice-words.ts` | Phrases and how they are worded. Only the computer imports every language at once for notifications |
| `locales/*.json` | Every phrase code, in 19 languages. A code used anywhere must be in here; how to add one: [The 4.0 clients](../../apps/mobile/docs/localization.md#the-40-clients) |
| `types.ts` | Hosts, seats, rows, conversations, devices |
| `key.ts` | The only code that builds or splits keys and ids |
| `commands.ts` | The one table of commands, with their parameters, results and rules |
| `source.ts` | What a source offers and the events it sends |
| `outcome.ts` | What a source answers when nobody can tell what became of a command |
| `access.ts` | What this account may open |
| `look.ts`, `layout.ts` | Appearance, one pane or two |
| `host.ts` | What page and shell say to each other, and the parser of what the page says |
| `replace.ts` | When a link stands in for a 3.x connection |
| `row.ts` | How a row of the inbox stands: its state, whether it is the user's turn, and whether it is unread. Every source uses it |
| `sub-agent.ts` | Which sessions of OpenClaw and Hermes are work of an Agent and no conversation |
| `route.ts`, `route-cases.ts` | Where a message goes: `routeOf` over what a source knows, and the cases every source's own test runs. Tests import the cases from `@clawket/inbox/route-cases`; the index leaves them out |

What an Agent wrote is read here, for 4.0 only except where noted. Both folders are entries of their own (`@clawket/inbox/markdown`, `@clawket/inbox/judge`), because they bring the Markdown parser; never import them from `index.ts`.

| Folder in `src` | Holds |
|---|---|
| `markdown` | `syntax.ts`, the emphasis and address rules that desktop and web of 3.x use too; preparing, completing while it streams, drawing in blocks, one line, clean text; `html.ts`, the fixed list of tags; `url.ts`, the one function that decides on addresses |
| `judge` | Whether a reply waits for its reader. `rules.ts` holds the phrases per script |

The rules for reading Agent data, which the released phone, desktop and web clients already use, live here too:

| File in `src` | Holds |
|---|---|
| `turn-model.ts` | Turn boundaries, narration, failures, whether the history and a run say the same words (`sameWords`), step kinds, the receipt and the wording of all of it. A source sends `receiptOf`; `formatReceipt` and `WORK_PHRASES` use the keys of the phone's catalogs |
| `tool-display.ts` | Tool names, what a call was about, and unwrapped shell and tool calls |
| `app-directives.ts`, `markdown-fence.ts` | Codex app directives that nobody should read, and which lines are code |
| `time-rhythm.ts` | When the timeline shows a time, and which |
| `language.ts` | Which of our languages a device or browser gets |
| `quote.ts` | Editable quotations, safe attribution and forwarding. Both installed clients keep their existing imports through `apps/mobile/src/chat/messageQuote.ts` |
| `outline.ts` | Settled replies, heading boundaries and stable chapter keys for the 3.x phone and shared page |
| `export.ts` | Stable history pagination, transcript limits, attachment basenames and Markdown or JSON output. Both the 3.x phone and the shared page supply only the rows the user can export |
| `text-matches.ts` | Literal search, positions in the original string and grapheme-safe excerpts. The 3.x clients use the exports of `apps/mobile/src/chat/text-matches.ts` |
| `message-display.ts` | Agent text without leaked reasoning, envelopes and silent replies; previews and search excerpts |
| `openclaw-stream.ts` | The text of an OpenClaw reply while it is written: whole texts, additions, replacements, and never a text whose beginning is missing. One `OpenClawReplies` for each Gateway connection |
| `openclaw-events.ts`, `openclaw-headless.ts` | What each event frame of a Gateway means, heartbeats included, and reading the history for a reply whose beginning is missing. Both belong to one connection |
| `openclaw-sessions.ts`, `openclaw-activity.ts`, `openclaw-heartbeats.ts` | What a session key and row of a Gateway say: kind, job of a run, thinking levels, the time a person was last there, and active runs that are only heartbeats |
| `openclaw-asks.ts`, `ask-shapes.ts` | Approvals and questions of a Gateway, and the `Ask` made of any Agent's |
| `gateway-history.ts`, `gateway-attachments.ts`, `message-attribution.ts`, `openclaw-cli-history.ts` | Rows of an OpenClaw or Hermes history as messages: tools, files, who wrote them, reset and compaction, heartbeats, and what a CLI import tells twice |
| `spoken.ts` | What a person wrote in a user row, without the context an Agent or its client put around it |
| `notices.ts` | The sentences our own sources write into a history as `system` rows, and which of them end a reply badly |
| `reply-failure.ts` | Which of those sentences an error of a model or a provider comes to, and its text without credentials |
| `models.ts` | Who made a model; for 4.0 also what a choice comes to (`settle`), what to send of it (`asked`), and the phrases for the makers' own descriptions |

On top of them, for 4.0 only:

| File in `src` | Holds |
|---|---|
| `turns.ts` | `toTurns`: one page of any Agent's history as turns. `history-rows.ts` decides which rows count, `turn-files.ts` finds the files and links of a reply and names Clawket's own tool that hands files over (`GIFT`). Whatever only a program on that computer can do comes in as an option: opening files, reading Markdown, naming browser tools. Pass the run in progress as `writing`: a client shows its text below the turns, so the newest turn leaves those words out |
| `agents.ts`, `files.ts` | Name, picture and window of each Agent; what kind of file a name means, and the one reader of OpenClaw's `MEDIA:` lines, which 3.x uses too |
| `news.ts` | What is worth a notification, that it is told once, and whose words it carries |
| `receipt.ts`, `time.ts`, `quota.ts` | A receipt, an event of the work record and a time in the user's language; the limit that runs out first |

`tests/histories` holds written histories, at least one per Agent (`<agent>.json`, `<agent>.<what>.json`). `turns.test.ts` checks each line by line, and that every message of 2000 random histories stands in exactly one place: a prompt, a reply, the work record or `skipped`. Never add a real conversation: the repository is public.

1. A change to a file of the first table is its own small pull request that updates every consumer.
2. Import only `packages/agent-protocol`, and the Markdown parser in `src/markdown`. Use nothing of the DOM, Node, Electron, React Native or Expo: the source also runs in a WebView and in Hermes. The type check has no library for them, and `npm run check:boundaries` checks the imports.
3. Consumers compile this source themselves, so it has no build output. It must compile under the TypeScript settings of phone, desktop and Node.
4. A source never sends a sentence for people. Words we show are phrase codes; a plain string was written by an Agent or a person, or is a product name. `createWord` runs in the page, Electron and Node; the phone shell passes a `Say` on unworded.
5. Names and codes that arrive from outside are looked up as own properties only.
6. `access.ts` is a client rule, not a security boundary. A source enforces scope and `COMMANDS` itself. Two rules do not fit the table: a view-only device may only `mark` `read`, and `models` with `open` needs `write`.
7. Agent text is hostile. No element, attribute or address of it reaches the page except through `html.ts` and `url.ts`, no remote picture loads, and `hostile.test.ts` gets every new trick.
8. Calling the reader for nothing is worse than missing a question. A new phrase in `judge/rules.ts` needs an example that asks and a finished reply that comes close to it, in `tests/judge/<language>.json`. Write the examples; never copy a real conversation.

## Shared modules still elsewhere

Rules both clients follow belong here. Until one has moved, change it where it is and never add a second copy.

- To move, in `apps/mobile/src`: for `look.ts`, `theme/monochrome.json` with the accent and wallpaper palettes.
- Not copies: desktop `src/work.ts` and phone `components/chat/turn-work.ts` map their own rows to `turn-model.ts`. Change a rule in the module, not there.
- Without a planned move: what else desktop imports from `apps/mobile/src` by relative path, such as `chat/streamTextPacer` and `web-access/*`.
