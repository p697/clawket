import { describe, expect, it } from 'vitest';
import { routeOf, type Standing } from './route';
import { ROUTE_CASES } from './route-cases';

describe('the route cases', () => {
  it('are there, each once', () => {
    expect(ROUTE_CASES).toHaveLength(25);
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

  it('takes the queue first, whoever holds it', () => {
    const app = 'ChatGPT';
    const holders: Standing['holder'][] = ['terminal', 'program', { app }, { app, quit: 'idle' }, { app, quit: 'busy' }];
    expect(holders.map((holder) => routeOf({ agent, holder, queue: true })))
      .toMatchObject([agent, agent, app, app, app].map((name) => ({ how: 'official', app: name, textOnly: { with: { app: name } } })));
  });

  it('uses the queue only while another program holds it', () => {
    const others: Standing[] = [{ agent }, { agent, holder: 'unknown' }, { agent, holder: 'clawket' }, { agent, live: { steer: true } }];
    for (const now of others) expect(routeOf({ ...now, queue: true })).toEqual(routeOf(now));
  });

  it('never calls quitting an app agreed', () => {
    expect(routeOf({ agent, holder: { app: 'ChatGPT', quit: 'idle' } })).toMatchObject({ cost: 'quit', agreed: false });
  });
});
