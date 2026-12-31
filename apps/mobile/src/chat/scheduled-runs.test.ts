import { describeScheduledRuns, scheduledMessageTitles } from './scheduled-runs';

const t = ((key: string, options: Record<string, unknown> = {}) => key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name]))) as Parameters<typeof describeScheduledRuns>[0];
const at = (hour: number) => new Date(2026, 11, 30, hour, 10).getTime();
const run = (patch: Partial<Parameters<typeof describeScheduledRuns>[1][number]> = {}) => ({
  title: 'Briefing', status: 'succeeded' as const, statusLabel: 'Completed', updatedAt: at(3), ...patch,
});

describe('describeScheduledRuns', () => {
  it('sums up a good night in one line', () => {
    expect(describeScheduledRuns(t, [run(), run({ updatedAt: at(23) })]))
      .toEqual({ before: 'Ran 2 scheduled tasks overnight, all done', failure: '', after: '' });
  });

  it('isolates only the failure so nothing else turns red, and names the night only when all of it was', () => {
    expect(describeScheduledRuns(t, [run(), run({ status: 'failed' }), run({ updatedAt: at(12) })]))
      .toEqual({ before: 'Ran 3 scheduled tasks, ', failure: '1 failed', after: '' });
  });

  it('names a single run instead of counting it', () => {
    expect(describeScheduledRuns(t, [run({ status: 'failed', statusLabel: 'Failed' })]))
      .toEqual({ before: 'Briefing: ', failure: 'Failed', after: '' });
  });
});

describe('scheduledMessageTitles', () => {
  const delivered = { kind: 'cron', title: 'Briefing', status: 'succeeded', summary: 'Good morning. Two meetings\n and a parcel today.', updatedAt: 1_000_000 };
  const message = (patch = {}) => ({ id: 'm', role: 'assistant', text: 'Good morning. Two meetings and a parcel today.\n\nMore.', timestampMs: 1_010_000, ...patch });

  it('attributes a message that opens with the result of a run that just finished', () => {
    expect([...scheduledMessageTitles([message()], [delivered])]).toEqual([['m', 'Briefing']]);
  });

  it.each([
    ['the person wrote it', message({ role: 'user' }), delivered],
    ['it is still being written', message({ streaming: true }), delivered],
    ['it says something else', message({ text: 'Good evening. Nothing left for today.' }), delivered],
    ['it came hours later', message({ timestampMs: 1_000_000 + 3 * 3_600_000 }), delivered],
    ['the result is too short to prove anything', message({ text: 'Done' }), { ...delivered, summary: 'Done' }],
    ['the run failed', message(), { ...delivered, status: 'failed' }],
  ])('stays silent when %s', (_reason, item, source) => {
    expect(scheduledMessageTitles([item], [source]).size).toBe(0);
  });
});
