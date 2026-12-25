# Conversation ownership between Clawket processes

Read this before changing the area it covers. Paths in backticks are relative to `packages/bridge-runtime`; links are relative to this file.

Several Clawket processes can run on one computer: a Bridge per pairing or environment, and the 4.0 engine. `src/session-owner.ts` lets exactly one of them load a native conversation for writing. It says nothing about terminals, editors or the vendors' own apps; every backend keeps its native ownership checks as well.

## Files and format

1. The lock is `~/.clawket/<backend>/session-owners/<sha256 of the native ID>/owner.lock`. Never change the directory, the file name or the required fields `pid` and `nonce`: Bridges up to 3.1.24 take the same lock for Claude Code and stay installed beside newer ones. New fields are optional and the file stays within 1,024 bytes, because those Bridges reject anything larger.
2. `startedAt` is the process start time as the operating system reports it. A live PID with a different start time is another program, so its lock is stale. Compare for equality only, and conclude nothing when either value is missing: older Bridges do not write it, and Windows does not read it.
3. A live owner never expires and is never removed, signalled or ended. Only a dead one is replaced, one contender at a time, under `owner-recovery.lock`. A process that may not be checked counts as alive.
4. `OwnerLockError.contended` separates another process at work from unusable files. Claude Code refuses in both cases, as it always has. Codex refuses only when `contended`; with unusable files it continues without the lock, as before the lock existed.
5. A `native: true` record only names the owner of a conversation whose backend already keeps a second writer out. It passes to the next owner of that kind and never replaces a lock without the mark. `sessionOwner()` reads either, so a refusal can name Clawket.

## Who takes it

- Claude Code: before its SDK process starts, until that process has closed.
- Codex (`src/codex/thread-owners.ts`): before `thread/resume` when `hasNativeWriterLock` is false, otherwise the naming record once the conversation is loaded. A lock without the mark refuses the resume in both cases, with the sentence phones already know for a busy conversation. The App Server cannot be told to unload on those older versions, so they hold the lock until the conversation is archived or the App Server ends. After an idle release the naming record stays for 90 seconds, because native frees its own lock about a minute later. The probe that asks native whether a conversation is held writes no record.
- Pi: only for a native session file opened for writing. The Bridge writes private copies in its own state directory, so it takes none.
- DeepSeek Harness: none; its own lease decides.

## Handing over an idle conversation

`requestSession()` writes `want` beside the lock. The owner reads it every two seconds while idle and leaves through its ordinary idle release; the request counts only while the asking process is alive, and it is never a claim.

It is honoured only for Codex versions with the native writer lock, where native refuses a second writer whatever the timing. It is deliberately not honoured where releasing early is not provably safe:

- Claude Code: work Claude started in the background outlives its reply, this package does not track it, and closing the process ends it. Requests are ignored and the usual idle time applies.
- Codex versions without the native lock: nothing proves that the App Server has let go of the file.
