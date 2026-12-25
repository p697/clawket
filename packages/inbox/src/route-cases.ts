import type { Standing } from './route';
import type { Route } from './types';

/**
 * The table of cases every source passes, in the order of the contract ("Route"). A source's own test
 * brings its fake Agent into each `standing` that can happen there and compares the route it sends.
 * For tests only, so the index does not export it: `@clawket/inbox/route-cases`.
 */
export const ROUTE_CASES: readonly { name: string; standing: Standing; route: Route }[] = [
  {
    name: 'the source is paused, down or needs the user',
    standing: { agent: 'Codex', down: true },
    route: { how: 'no', why: { say: 'error.offline' } },
  },
  {
    name: 'the Agent is signed out',
    standing: { agent: 'Codex', seat: { say: 'seat.signIn' } },
    route: { how: 'no', why: { say: 'route.offline', with: { agent: 'Codex', why: { say: 'seat.signIn' } } } },
  },
  {
    name: 'the account may not open it',
    standing: { agent: 'Codex', locked: true },
    route: { how: 'no', why: { say: 'error.locked' } },
  },
  {
    name: 'the device may only look',
    standing: { agent: 'Codex', viewOnly: true },
    route: { how: 'no', why: { say: 'error.viewOnly' } },
  },
  {
    name: 'its folder is gone, so a copy could not run either',
    standing: { agent: 'Claude Code', folderGone: true, branches: true },
    route: { how: 'no', why: { say: 'route.folderGone' } },
  },
  {
    // The 3.x Codex Bridge says so only through `project.available`, beside a holder that could quit.
    name: 'its folder is gone while an app holds it, so nobody is asked to quit',
    standing: { agent: 'Codex', folderGone: true, holder: { app: 'ChatGPT', quit: 'idle' }, branches: true },
    route: { how: 'no', why: { say: 'route.folderGone' } },
  },
  {
    name: 'nobody can tell who holds it',
    standing: { agent: 'DeepSeek Harness', holder: 'unknown' },
    route: { how: 'no', why: { say: 'route.readOnly' } },
  },
  {
    name: 'nobody can tell who holds it, and it can branch',
    standing: { agent: 'Claude Code', holder: 'unknown', branches: true },
    route: { how: 'no', why: { say: 'route.readOnly' }, copy: true },
  },
  {
    name: 'a permission was never confirmed, and a native page does it',
    standing: { agent: 'Codex', unconfirmed: { page: 'thread' }, branches: true },
    route: { how: 'no', why: { say: 'route.confirmSettings' }, page: 'thread' },
  },
  {
    name: 'a permission was never confirmed, and the interface does it',
    standing: { agent: 'Codex', unconfirmed: {} },
    route: { how: 'no', why: { say: 'route.confirmSettings' } },
  },
  {
    name: 'its run waits for an answer',
    standing: { agent: 'Codex', asked: true, live: { steer: true } },
    route: { how: 'wait', why: { say: 'route.answerFirst' } },
  },
  {
    name: 'another Clawket process holds it',
    standing: { agent: 'Claude Code', holder: 'clawket', branches: true },
    route: { how: 'wait', why: { say: 'route.busyInClawket' } },
  },
  {
    name: 'the app that holds it takes a message, also while it runs',
    standing: { agent: 'Codex', holder: { app: 'ChatGPT', quit: 'busy' }, queue: true, live: { steer: false } },
    route: { how: 'official', app: 'ChatGPT', textOnly: { say: 'error.textOnly', with: { app: 'ChatGPT' } } },
  },
  {
    name: 'a program without a name we know holds it, and the queue takes a message',
    standing: { agent: 'Codex', holder: 'program', queue: true, branches: true },
    route: { how: 'official', app: 'Codex', textOnly: { say: 'error.textOnly', with: { app: 'Codex' } } },
  },
  {
    name: 'the app that holds it can be asked to quit',
    standing: { agent: 'Codex', holder: { app: 'ChatGPT', quit: 'idle' }, branches: true },
    route: { how: 'handover', app: 'ChatGPT', cost: 'quit', agreed: false },
  },
  {
    name: 'the app that could be asked to quit runs a task',
    standing: { agent: 'Codex', holder: { app: 'ChatGPT', quit: 'busy' }, branches: true },
    route: { how: 'wait', why: { say: 'route.busyInApp', with: { app: 'ChatGPT' } } },
  },
  {
    name: 'an app holds it that neither takes a message nor quits for us',
    standing: { agent: 'Claude Code', holder: { app: 'Claude' }, branches: true },
    route: { how: 'no', why: { say: 'route.openIn', with: { app: 'Claude' } }, copy: true },
  },
  {
    name: 'it is open in a terminal',
    standing: { agent: 'Pi', holder: 'terminal' },
    route: { how: 'no', why: { say: 'route.inTerminal' } },
  },
  {
    name: 'a program without a name we know holds it',
    standing: { agent: 'Claude Code', holder: 'program', branches: true },
    route: { how: 'no', why: { say: 'route.inOtherProgram' }, copy: true },
  },
  {
    name: 'a run takes a message',
    standing: { agent: 'Codex', live: { steer: true } },
    route: { how: 'steer' },
  },
  {
    name: 'a run takes no message, or its id is not known',
    standing: { agent: 'Claude Code', live: { steer: false }, branches: true },
    route: { how: 'wait', why: { say: 'route.afterTurn', with: { agent: 'Claude Code' } } },
  },
  {
    name: 'nothing stands in the way',
    standing: { agent: 'OpenClaw' },
    route: { how: 'send' },
  },
  {
    name: 'a message in a channel conversation stays in Clawket',
    standing: { agent: 'OpenClaw', channel: 'Slack' },
    route: { how: 'send', note: { say: 'route.staysHere', with: { channel: 'Slack' } } },
  },
  {
    name: 'the note stays while a channel conversation waits',
    standing: { agent: 'OpenClaw', channel: 'Slack', live: { steer: true } },
    route: { how: 'steer', note: { say: 'route.staysHere', with: { channel: 'Slack' } } },
  },
  {
    name: 'a refusal needs no note',
    standing: { agent: 'OpenClaw', channel: 'Slack', viewOnly: true },
    route: { how: 'no', why: { say: 'error.viewOnly' } },
  },
];
