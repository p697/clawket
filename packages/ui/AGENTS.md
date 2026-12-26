# Client page

The one page of phone, desktop and web in 4.0, in React DOM. The contract is [`docs/4.0/unified-architecture.md`](../../docs/4.0/unified-architecture.md). The phone opens it from a file inside a WebView, the desktop app from `clawket-app:`, the web from a Worker.

| Path | Holds |
|---|---|
| `build.mjs`, `csp.mjs` | `node build.mjs --target=phone\|desktop\|web` writes `dist`: one classic script, one stylesheet, `lang/<code>.js`, pictures, the policy and the licenses. Colors and pictures come from `apps/mobile` until they move to `packages/inbox` |
| `src/host` | `connectHost`, the only way to the shell. A new shell adds its adapter here |
| `src/look.ts`, `src/layout.ts` | Write appearance, one pane or two, and finger or mouse onto the root element. Styles and components read them there and never ask the browser |
| `src/layers.ts`, `src/edge-back.ts` | What lies above the list. Escape, the Back button of Android and the edge gesture close the topmost one first. A menu, a sheet or a page takes part through `useLayer` |
| `src/i18n` | `t` for phrases of this page, `say` for what a source sent, `times` for points in time |
| `src/store` | One state over all sources. `store.ts` hears every source and shell and hands on what it hears; `sources.ts` is what one source says of itself and its rows, `merge.ts` the one list, `cover.ts` a 3.x connection that a link stands in for, `conversations.ts` what was read, `viewing.ts` the one on screen, `requests.ts` answers that come after newer events, `outbox.ts`, `echoes.ts`, `fates.ts` and `take-back.ts` messages of this device until a conversation shows them, `keep.ts` what the shell keeps. Components read it through `hooks.ts` |
| `src/home` | The first page. `list.ts`, `projects.ts`, `quotas.ts` and `away.ts` decide without React what is shown, the components draw it |
| `src/conversation` | The open conversation. Only `use-anchor.ts` moves its scroll position. `use-turn-window.ts` keeps the turns around the reader, the selection and the end. `message-menu.tsx` uses the text of the selected message. Forwarding prepares an editable draft only. A preview never uses an earlier subscription's cached work or messages beyond the last two. Search shows local matches first and accepts other excerpts only from the same conversation. A tap can load earlier history. A DOM range positions the reader without changing the text |
| `src/words` | React rendering of the shared Markdown tree. Addresses open through the shell on a tap. A remote picture makes no request |
| `src/composer` | Draft and attachments under the conversation's key. The route decides how to send. A copy starts with `create.from`, leaving the unrelated new-conversation draft alone. Only a tap can send a transcription and only in the same untouched editor. Recovery adds words to the original draft |
| `src/files` | Only references the current source supplied. Desktop streams through its own scheme. Other previews use `bytes`; release their URLs with the conversation. A document is text, never markup |
| `src/devices` | Saved computers, pairing and disconnection. A new invite needs confirmation even when the shell received it as a link. Keep the original connection and classic interface in the same menu when available. A revocation offers the local unsent text of just that computer before dropping its link. A request to pair again keeps everything |
| `src/create` | A new conversation on one computer. The destination is fixed once seen, even if that computer goes away. A main assistant can start another conversation. A grant for one existing conversation alone cannot |
| `src/models` | The same choice sheet for the first message and the next. Only a tap opens the full model list (`open: true`). A project change may read the cache. The choice follows the seat, never a name |
| `src/parts` | What several pages draw: icons, pictures, menu, sheet, toast |
| `src/styles` | `tokens.css` first, then one file per part of the page. `index.css` is their order |
| `tests/scripted` | An invented day in five languages behind a real `Source` that can fall, hold and lose answers, and a host that a test can change |
| `tests/scripted/computers.ts` | The scenes of that day: two computers, the old connection of a phone, only assistants, long names and others |
| `tests/store` | The store over several scripted sources, with a clock that stands still. `bench.ts` builds them |
| `tests/browser` | Checks in Electron. `run.mjs` runs every `*.check.mjs`: `start` for what every page stands on, then `home` for how the first page looks, `list` for what it does, `conversation` for the reader and composer `create` for the first message on two computers, `attach`, `voice` and `files` for media, `suggestions` and `message` for commands, search, quoting and favorites and `pairing` for the confirmation and the original connections. `page.finger`, `page.keys` and `page.menu` send real input, not events of a script. A page that needs a finger is opened with `fingers: true` |

1. The page must start from `file://`: no module script, `fetch`, worker, web font or `localStorage`, and only relative addresses. The oldest engines are Safari 16.4 and Chrome 111. esbuild lowers syntax but adds no missing function, so check when a built-in arrived.
2. Every text size and line height is in `rem`, because the user's text size is the size of `html`. A height that holds text is a `min-height`. Icon buttons stay in pixels.
3. Name `inline-start` and `inline-end`, never left and right. A movement along the line is multiplied by `var(--dir)`. Only the icons back, next and open are mirrored.
4. Text of a person or an Agent gets `dir="auto"`, a name inside a line gets `<bdi>`, and code, paths and commands are left to right.
5. Covered edges and the keyboard come from the host as `--sat`, `--sar`, `--sab`, `--sal` and `--keyboard`.
6. Words on screen are phrases of `src/locales` or of `packages/inbox`: see [The 4.0 clients](../../apps/mobile/docs/localization.md#the-40-clients). A phrase never ends in "…" on screen; only names and sentences from outside may.
7. The scripted day is invented. Never copy a real conversation, name or path into it: the repository is public, and a failed CI run uploads its pictures.
8. Only a tap opens a conversation of a 3.x connection (`source.kind === 'connection'`), because reading one there starts the Agent on the computer. Start-up, two panes, rotation, another language and a reconnect read nothing, and one the page opened by itself is not read when it changes either (`Viewing.reread`).
9. The first frame has words and no pictures. A component that draws one reads `Pictures` and holds its box empty until then.
10. A new language draws the page again from its root and keeps its state. A `memo` would keep the old words, so it takes the language as a prop.
11. The store knows no product, platform or address. An event is applied at once, and again after an answer that was on its way: after `conv` only what names that conversation, never a whole window. Only one of the same `hello` counts, and a `hello` without an `up` before it is only what the source had kept. One source that throws, hangs or is old touches nothing of the others: call it only through `guard` or `askSource`.
12. A message is in the outbox before anything goes out, and in a conversation, the composer or the outbox at every moment after that, on disk too. Whoever moves one writes the new place first. It goes to its source again only under its own nonce, and gets a new one only after the source has given up the old one and has not said that it arrived. Of a source that was removed the text goes back to the user, and out to nobody. One that is only late (`announced`) is waited for.

13. A share joins the saved draft before `share/done`. Keep the share identifier with the entire matching message until confirmed delivered, including through a queue or an unknown result. Only then send `share/sent` for the phone to retire the original. Editing out any of the shared text or pictures drops that acknowledgement.

Checks: `npm run ui:typecheck`, `npm run ui:test`, `npm run ui:test:browser` (all under the `heavy` lease) and `npm run check:ui-css`. The browser checks fail on text that is cut off or runs out of its box at any width, language, color scheme and text size of the matrix, on a request to another host, and on any error the page writes. Add `-- --shots=<folder>` and look at the pictures: a check cannot see what is ugly.
