import { createHash } from './crypto-hash';

describe('createHash', () => {
  it('returns an 8-char hex string', () => {
    const hash = createHash('test');
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
  });

  it('produces deterministic output', () => {
    expect(createHash('hello')).toBe(createHash('hello'));
  });

  it('produces different hashes for different inputs', () => {
    expect(createHash('hello')).not.toBe(createHash('world'));
  });

  it('handles empty string', () => {
    const hash = createHash('');
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
  });

  it('handles long strings', () => {
    const hash = createHash('a'.repeat(10000));
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
  });

  it('handles unicode', () => {
    const hash = createHash('emoji 🎉');
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
  });
});
