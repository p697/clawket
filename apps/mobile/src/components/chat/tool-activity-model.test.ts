import type { UiMessage } from '../../types/chat';
import { describeLiveStep, formatActivityDuration, stepDurationMs } from './tool-activity-model';

const t = (key: string, options?: Record<string, unknown>) => (
  key.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, token: string) => String(options?.[token] ?? ''))
);

let sequence = 0;
function call(toolName: string, args: Record<string, unknown> = {}, patch: Partial<UiMessage> = {}): UiMessage {
  sequence += 1;
  return { id: `call-${sequence}`, role: 'tool', text: '', toolName, toolArgs: JSON.stringify(args), toolStatus: 'success', ...patch };
}

describe('step time', () => {
  it('times a step by its reported duration, else by the start and finish the phone saw', () => {
    expect(stepDurationMs(call('exec', {}, { toolDurationMs: 1_500, toolStartedAt: 1_000, toolFinishedAt: 9_000 }))).toBe(1_500);
    expect(stepDurationMs(call('bash', {}, { toolStartedAt: 10_000, toolFinishedAt: 25_400 }))).toBe(15_400);
    expect(stepDurationMs(call('bash', {}, { toolStartedAt: 10_000 }))).toBeUndefined();
    expect(stepDurationMs(call('bash', {}, { toolStartedAt: 10_000, toolFinishedAt: 9_000 }))).toBeUndefined();
    expect(stepDurationMs(call('bash', {}, { toolDurationMs: Number.NaN }))).toBeUndefined();
  });

  it('formats seconds, minutes and hours compactly', () => {
    expect(formatActivityDuration(38_900, t)).toBe('38 s');
    expect(formatActivityDuration(160_000, t)).toBe('2 min 40 s');
    expect(formatActivityDuration(3_900_000, t)).toBe('1 h 5 min');
  });
});

describe('pill copy', () => {
  it('names a running step by its verb and target, split so the target can be styled as code', () => {
    expect(describeLiveStep(call('exec', { command: 'npm run mobile:check' }), t)).toEqual({ before: 'Running ', value: 'npm run mobile:check', after: '' });
    expect(describeLiveStep(call('custom_tool', { command: 'x' }), t)).toBeNull();
    expect(describeLiveStep(call('exec'), t)).toBeNull();
    const long = describeLiveStep(call('exec', { command: `echo ${'x'.repeat(80)}` }), t);
    expect(long?.value.length).toBe(48);
    expect(long?.value.endsWith('…')).toBe(true);
  });
});
