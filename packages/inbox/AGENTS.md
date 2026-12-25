# Inbox

What every 4.0 client and every source of conversations agrees on. The contract is [`docs/4.0/unified-architecture.md`](../../docs/4.0/unified-architecture.md); when code and contract disagree, fix one of them in the same change.

| File in `src` | Holds |
|---|---|
| `say.ts` | Phrases and how they are worded |
| `types.ts` | Hosts, seats, rows, conversations, devices |
| `key.ts` | The only code that builds or splits keys and ids |
| `commands.ts` | The one table of commands, with their parameters, results and rules |
| `source.ts` | What a source offers and the events it sends |
| `access.ts` | What this account may open |
| `look.ts`, `layout.ts` | Appearance, one pane or two |
| `host.ts` | What page and shell say to each other, and the parser of what the page says |
| `replace.ts` | When a link stands in for a 3.x connection |

1. A change to one of these files is its own small pull request that updates every consumer.
2. Import only `packages/agent-protocol`. Use nothing of the DOM, Node, Electron, React Native or Expo: the source also runs in a WebView and in Hermes. The type check has no library for them, and `npm run check:boundaries` checks the imports.
3. Consumers compile this source themselves, so it has no build output. It must compile under the TypeScript settings of phone, desktop and Node.
4. A source never sends a sentence for people. Words we show are phrase codes; a plain string was written by an Agent or a person, or is a product name. `createWord` runs in the page, Electron and Node; the phone shell passes a `Say` on unworded.
5. Names and codes that arrive from outside are looked up as own properties only.
6. `access.ts` is a client rule, not a security boundary. A source enforces scope and `COMMANDS` itself. Two rules do not fit the table: a view-only device may only `mark` `read`, and `models` with `open` needs `write`.

## Shared modules still elsewhere

Rules both clients follow belong here. These have not moved yet:

- In `apps/mobile/src`, imported by desktop with a relative path: `utils/tool-display`, `screens/Thread/timestamps`, `chat/streamTextPacer`, `web-access/*`.
- Written twice: desktop `src/directives.ts` beside mobile `stripAppDirectives`, desktop `src/work.ts` beside mobile `turn-work.ts`.
- `monochrome.json` and the accent and wallpaper palettes in `apps/mobile/src/theme`, which `look.ts` will resolve.
