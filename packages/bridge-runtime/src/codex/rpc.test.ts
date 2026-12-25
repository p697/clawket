import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { CodexRpc } from './rpc.js';
let root: string, rpc: CodexRpc;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-wire-'));
  const fixture = join(root, 'fixture.cjs');
  writeFileSync(fixture, `const rl=require('node:readline').createInterface({input:process.stdin});
  function send(v){process.stdout.write(JSON.stringify(v)+'\\n')}
  rl.on('line',l=>{const f=JSON.parse(l);if(!f.id)return;
    if(f.method==='initialize')send({id:f.id,result:{userAgent:'Codex Desktop/0.153.3 (test)'}});
    else if(f.method==='utf8'){const b=Buffer.from(JSON.stringify({method:'delta',params:{text:'你好 🌸\\n '}})+'\\n');let i=0;const t=setInterval(()=>{process.stdout.write(b.subarray(i,i+1));if(++i===b.length){clearInterval(t);send({id:f.id,result:{ok:true}})}},1)}
    else if(f.method==='request'){send({id:'native-id',method:'approval',params:{}});send({id:f.id,result:{ok:true}})}
    else if(f.method==='rejected')send({id:f.id,error:{code:-32602,message:'secret native detail'}});
    else if(f.method==='workspace-requirements')send({id:f.id,error:{code:-32603,message:'failed to load workspace requirements'}});
    else if(f.method==='workspace-lookalike')send({id:f.id,error:{code:-32603,message:'failed to load workspace requirements: private detail'}});
    else if(f.method==='thread/queue/list')send({id:f.id,error:{code:-32601,message:'Method not found'}});
    else if(f.method==='thread/queue/add')send({id:f.id,error:{code:-32600,message:f.params.message}});
    else if(f.method==='writer-busy'||f.method==='thread/resume')send({id:f.id,error:{code:-32603,message:'thread 12345678-1234-1234-1234-123456789abc already has an active writer'}});
    else if(f.method==='unloaded')send({id:f.id,error:{code:-32600,message:'thread not loaded: 12345678-1234-1234-1234-123456789abc'}});
    else if(f.method==='unloaded-other')send({id:f.id,error:{code:-32600,message:'thread not loaded: 12345678-1234-1234-1234-123456789abc (and more)'}});
    else if(f.method==='malformed')process.stdout.write('{broken\\n');
    else if(f.method==='null')send(null);
    else if(f.method==='exit')process.exit(1);
    else if(f.method==='oversized'){process.stdout.write(JSON.stringify({id:f.id,result:{text:'x'.repeat(33*1024*1024)}})+'\\n')}
    else if(f.method!=='hang')send({id:f.id,result:{ok:true}});
  });`);
  rpc = new CodexRpc(fixture, root);
});
afterEach(async () => { await rpc.stop(); rmSync(root, { recursive: true, force: true }); });
it('preserves split UTF-8 code points and whitespace', async () => {
  const next = once(rpc, 'notification'); await expect(rpc.request('utf8')).resolves.toEqual({ ok: true });
  expect((await next)[0].params.text).toBe('你好 🌸\n ');
});
it('distinguishes server requests from notifications', async () => {
  const next = once(rpc, 'request'); await rpc.request('request'); expect((await next)[0].id).toBe('native-id');
});
it('reports explicit refusal without exposing native secrets', async () => {
  await expect(rpc.request('rejected')).rejects.toMatchObject({ outcome: 'rejected' });
  await expect(rpc.request('rejected')).rejects.not.toThrow('secret native detail');
  await expect(rpc.request('writer-busy')).rejects.toMatchObject({ outcome:'rejected',code:'native_writer_busy' });
  // A conversation without its first message has nothing to read; only the exact native text says so.
  await expect(rpc.request('unloaded')).rejects.toMatchObject({ outcome:'rejected',code:'native_thread_unloaded' });
  const other = await rpc.request('unloaded-other').catch(error => error);
  expect(other).toMatchObject({ outcome:'rejected' }); expect(other.code).toBeUndefined();
  await expect(rpc.request('writer-busy')).rejects.not.toThrow('12345678-1234-1234-1234-123456789abc');
});
it('confirms a writer refusal only for the exact native resume target', async () => {
  const threadId = '12345678-1234-1234-1234-123456789abc';
  await expect(rpc.request('thread/resume', { threadId })).rejects.toMatchObject({ matchesRequestedWriter: true });
  await expect(rpc.request('thread/resume', { threadId: 'another' })).rejects.toMatchObject({ matchesRequestedWriter: false });
  await expect(rpc.request('writer-busy', { threadId })).rejects.toMatchObject({ matchesRequestedWriter: false });
});
it('distinguishes only definitive queue refusals from ambiguous errors', async () => {
  const full = 'queue cannot contain more than 100 submissions';
  await expect(rpc.request('thread/queue/list')).rejects.toMatchObject({ code: 'native_queue_unsupported' });
  await expect(rpc.request('thread/queue/add', { message: 'Invalid request: unknown variant `thread/queue/add`, expected `thread/list`' }))
    .rejects.toMatchObject({ code: 'native_queue_unsupported' });
  await expect(rpc.request('thread/queue/add', { message: full })).rejects.toMatchObject({ code: 'native_queue_full' });
  const other = await rpc.request('thread/queue/add', { message: full + ' extra' }).catch(error => error);
  expect(other.code).toBeUndefined();
});
it('diagnoses a workspace requirements rejection without recycling or replaying the native process', async () => {
  const events: unknown[] = []; rpc.on('diagnostic', value => events.push(value));
  await expect(rpc.request('workspace-requirements')).rejects.toMatchObject({ outcome: 'rejected' });
  expect(events).toEqual([{ reason: 'workspace_requirements_unavailable', pendingCount: 0 }]);
  await expect(rpc.request('workspace-lookalike')).rejects.not.toThrow('private detail');
  expect(events).toHaveLength(1);
  await expect(rpc.request('still-alive')).resolves.toEqual({ ok: true });
});
it('fails pending requests on malformed framing and process loss', async () => {
  await expect(rpc.request('malformed')).rejects.toThrow('disconnected');
  await expect(rpc.request('after')).rejects.toThrow('unavailable');
});
it.each(['malformed', 'exit'])('says when the process itself has ended, not only its connection (%s)', async method => {
  const events: string[] = [], child = (rpc as any).child;
  rpc.on('closed', () => events.push('closed'));
  rpc.on('exit', () => events.push(`exit ${child.exitCode !== null || child.signalCode !== null}`));
  const ended = once(rpc, 'exit');
  await expect(rpc.request(method)).rejects.toThrow('disconnected');
  await ended;
  expect(events).toEqual(['closed', 'exit true']);
});
it('bounds outbound frames before writing', async () => {
  await expect(rpc.request('large', { text: 'x'.repeat(8 * 1024 * 1024) })).rejects.toThrow('transfer limit');
  await expect(rpc.request('still-alive')).resolves.toEqual({ ok: true });
});
it('bounds pending calls and settles them on shutdown', async () => {
  await rpc.request('ready');
  const calls = Array.from({ length: 33 }, () => rpc.request('hang').catch(e => e));
  await Promise.resolve();
  expect(await calls[32]).toMatchObject({ message: 'Too many Codex requests' });
  await rpc.stop(); expect((await Promise.all(calls)).every(e => e instanceof Error)).toBe(true);
});

it('rejects non-object JSON frames without crashing the host', async () => {
  await expect(rpc.request('null')).rejects.toThrow('disconnected');
});

it.each([['malformed', 'invalid_frame'], ['null', 'invalid_frame'], ['exit', 'native_exit']])('diagnoses %s with metadata only', async (method, reason) => {
  const events: unknown[] = [];
  rpc.on('diagnostic', value => events.push(value));
  await expect(rpc.request(method, { text: 'private transcript', token: 'secret' })).rejects.toThrow('disconnected');
  await rpc.stop();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ reason, pendingCount: 1 });
  expect(Object.keys(events[0] as object).every(key => ['reason', 'pendingCount', 'frameBytes'].includes(key))).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/private|secret|broken|native-id/);
});

it('records a bounded native request timeout without replaying or exposing request details', async () => {
  await rpc.request('ready');
  const events: unknown[] = []; rpc.on('diagnostic', value => events.push(value));
  vi.useFakeTimers();
  try {
    const pending = rpc.request('hang', { text: 'private transcript', token: 'secret' });
    const rejected = expect(pending).rejects.toMatchObject({ outcome: 'uncertain' });
    await vi.advanceTimersByTimeAsync(30_000); await rejected;
    expect(events).toEqual([{ reason: 'request_timeout', pendingCount: 0 }]);
  } finally { vi.useRealTimers(); }
  await expect(rpc.request('still-alive')).resolves.toEqual({ ok: true });
});

it('a failing diagnostics sink cannot prevent native failure cleanup', async () => {
  rpc.on('diagnostic', () => { throw new Error('logger failed'); });
  await expect(rpc.request('malformed')).rejects.toThrow('disconnected');
  await expect(rpc.request('after')).rejects.toThrow('unavailable');
});

it('drains an oversized native frame without killing the running process or replaying calls', async () => {
  const diagnostics: any[] = []; rpc.on('diagnostic', value => diagnostics.push(value));
  let closed = false; rpc.on('closed', () => { closed = true; });
  await expect(rpc.request('oversized')).rejects.toMatchObject({ outcome: 'uncertain' });
  await expect(rpc.request('still-alive')).resolves.toEqual({ ok: true });
  expect(closed).toBe(false);
  expect(diagnostics).toEqual([expect.objectContaining({ reason: 'frame_too_large', pendingCount: 1 })]);
});

it('recognizes the native version even when the host originator contains spaces', async () => {
  await rpc.request('ready'); expect(rpc.nativeVersion).toBe('0.153.3');
});
