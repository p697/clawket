import { describe, expect, it } from 'vitest';
import { routeOf, type Standing } from './route';
import { ROUTE_CASES } from './route-cases';

describe('the route cases', () => {
  it('are there, each once', () => {
    expect(ROUTE_CASES).toHaveLength(23);
    expect(new Set(ROUTE_CASES.map(({ name }) => name)).size).toBe(ROUTE_CASES.length);
    expect(new Set(ROUTE_CASES.map(({ standing }) => JSON.stringify(standing))).size).toBe(ROUTE_CASES.length);
  });

  it('reach every kind of route', () => {
    expect([...new Set(ROUTE_CASES.map(({ route }) => route.how))].sort())
      .toEqual(['handover', 'no', 'official', 'send', 'steer', 'wait']);
  });

  it.each(ROUTE_CASES)('$name', ({ standing, route }) => {
    expect(routeOf(standing)).toEqual(route);
  });
});

describe('the order', () => {
  const agent = 'Codex';
  // One standing for each row of the contract's table, in its order.
  const rows: Standing[] = [
    { agent, down: true },
    { agent, seat: { say: 'seat.signIn' } },
    { agent, locked: true },
    { agent, viewOnly: true },
    { agent, folderGone: true },
    { agent, holder: 'unknown' },
    { agent, unconfirmed: { page: 'thread' } },
    { agent, asked: true },
    { agent, holder: 'clawket' },
    { agent, holder: 'program' },
    { agent, live: { steer: true } },
    { agent },
  ];

  it('lets the earlier of two rows decide', () => {
    let pairs = 0;
    rows.forEach((first, index) => {
      for (const later of rows.slice(index + 1)) {
        expect(routeOf({ ...later, ...first })).toEqual(routeOf(first));
        pairs += 1;
      }
    });
    expect(pairs).toBe(66);
    expect(new Set(rows.map((row) => JSON.stringify(routeOf(row)))).size).toBe(rows.length);
  });

  it('prefers the queue of the app that holds it to quitting it', () => {
    expect(routeOf({ agent, holder: { app: 'ChatGPT', queue: true, quit: 'idle' } }).how).toBe('official');
  });

  it('never calls quitting an app agreed', () => {
    expect(routeOf({ agent, holder: { app: 'ChatGPT', quit: 'idle' } })).toMatchObject({ cost: 'quit', agreed: false });
  });
});
