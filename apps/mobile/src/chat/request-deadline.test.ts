import { requestExpired } from './request-deadline';

describe('Agent request deadlines', () => {
  it('leaves undated requests to the Agent', () => {
    expect(requestExpired(null, 120)).toBe(false);
    expect(requestExpired(undefined, 120)).toBe(false);
  });

  it('stops at the deadline, even when it is zero', () => {
    expect(requestExpired(120, 119)).toBe(false);
    expect(requestExpired(120, 120)).toBe(true);
    expect(requestExpired(0, 120)).toBe(true);
  });
});
