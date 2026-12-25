import { parseDeepLink } from './deepLinks';

describe('parseDeepLink', () => {
  describe('agent route', () => {
    it('parses agent link with message', () => {
      const result = parseDeepLink('clawket://agent?message=hello');
      expect(result).toEqual({ type: 'agent', message: 'hello', sessionKey: undefined });
    });

    it('parses agent link with message and sessionKey', () => {
      const result = parseDeepLink('clawket://agent?message=hi&sessionKey=key123');
      expect(result).toEqual({ type: 'agent', message: 'hi', sessionKey: 'key123' });
    });

    it('returns null when message is missing', () => {
      expect(parseDeepLink('clawket://agent')).toBeNull();
    });

    const agent = (text: string) => parseDeepLink(`clawket://agent?message=${encodeURIComponent(text)}`);
    // One of 16 variation selectors per half byte.
    const secretIn = (first: number) => [...'secret'].flatMap((letter) => {
      const byte = letter.charCodeAt(0);
      return [String.fromCodePoint(first + (byte >> 4)), String.fromCodePoint(first + (byte & 15))];
    }).join('');
    const hidden = [...'secret'].map((letter) => String.fromCodePoint(0xE0000 + letter.charCodeAt(0))).join('');

    it.each([
      ['tag characters', `Hello${hidden}`, 'Hello'],
      ['variation selectors that carry data', 'Hello\u{E0100}\u{E01EF}', 'Hello'],
      ['a run of emoji variation selectors that carries data', `Hello${secretIn(0xFE00)}`, 'Hello'],
      ['the same run after an emoji, except its style', `Hello ❤\uFE0F${secretIn(0xFE00)}`, 'Hello ❤\uFE0F'],
      ['runs of joiners and direction marks', 'He\u200C\u200D\u200Cl\u200E\u200F\u061Cl\u034Fo', 'Hello'],
      ['a second joiner in a script that uses one', 'می\u200C\u200D\u200C\u200Cخواهم', 'می\u200Cخواهم'],
      ['joiners where nothing joins', 'H\u200De\u200Cl\u200Dl\u200Co 👍\u200D', 'Hello 👍'],
      ['zero-width and control characters', 'He\u200Bl\u2060l\u0000o\uFEFF', 'Hello'],
      ['text that reads in another order', 'rm \u202Efr- tset', 'rm fr- tset'],
      ['text pushed below the composer', 'Hello\n \n\n\r\n\u2028\t\nsecond', 'Hello\n\nsecond'],
      ['surrounding space', '\n  Hello \n', 'Hello'],
    ])('drops %s', (_name, text, message) => {
      expect(agent(text)).toEqual({ type: 'agent', message, sessionKey: undefined });
    });

    it.each([
      ['lines, quotes and Chinese', 'Line one\n\tindented\n\n“你好” ✅'],
      ['joined emoji', '👨\u200D👩\u200D👧 👩🏽\u200D💻 ❤\uFE0F\u200D🔥 👁\uFE0F\u200D🗨\uFE0F 🏳\uFE0F\u200D🌈'],
      ['emoji styles, keycaps and flags', '❤\uFE0F ☎\uFE0E 1\uFE0F\u20E3 #\uFE0F\u20E3 👍🏿 🇯🇵'],
      ['Persian and Urdu joiners', 'می\u200Cخواهم مُ\u200Cخ'],
      ['Indic joiners, also at the end of a word', 'क्\u200Dष ക്\u200D র\u200D্য ශ්\u200Dර'],
    ])('keeps %s', (_name, text) => {
      expect(agent(text)).toEqual({ type: 'agent', message: text, sessionKey: undefined });
    });

    it('returns null when nothing readable is left', () => {
      expect(agent(` ${hidden}\u200B\n`)).toBeNull();
    });
  });

  describe('session route', () => {
    it('parses session link with key', () => {
      const result = parseDeepLink('clawket://session?key=mySession');
      expect(result).toEqual({ type: 'session', key: 'mySession' });
    });

    it('returns null when key is missing', () => {
      expect(parseDeepLink('clawket://session')).toBeNull();
    });
  });

  describe('config route', () => {
    it('parses config link', () => {
      expect(parseDeepLink('clawket://config')).toEqual({ type: 'config' });
    });
  });

  describe('connect route', () => {
    it('parses connect link with url', () => {
      const result = parseDeepLink('clawket://connect?url=https://example.com');
      expect(result).toEqual({ type: 'connect', url: 'https://example.com', token: undefined });
    });

    it('parses connect link with url and token', () => {
      const result = parseDeepLink('clawket://connect?url=https://example.com&token=abc');
      expect(result).toEqual({ type: 'connect', url: 'https://example.com', token: 'abc' });
    });

    it('parses connect link with url and password', () => {
      const result = parseDeepLink('clawket://connect?url=https://example.com&password=secret');
      expect(result).toEqual({ type: 'connect', url: 'https://example.com', token: undefined, password: 'secret' });
    });

    it('returns null when url is missing', () => {
      expect(parseDeepLink('clawket://connect')).toBeNull();
    });
  });

  describe('secure pairing route', () => {
    const key = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

    it('parses the custom scheme used by the browser fallback button', () => {
      const url = `clawket://pair?server=${encodeURIComponent('https://registry.clawket.ai')}&session=ps_abc123&key=${key}`;
      expect(parseDeepLink(url)).toEqual({ type: 'pair', url });
    });

    it('parses official Universal Links', () => {
      const url = `https://registry.clawket.ai/pair/ps_abc123#k=${key}`;
      expect(parseDeepLink(url)).toEqual({ type: 'pair', url });
    });

    it('does not claim lookalike pairing links', () => {
      expect(parseDeepLink(`https://example.com/pair/ps_abc123#k=${key}`)).toBeNull();
    });
  });

  describe('edge cases', () => {
    it('returns null for invalid URL', () => {
      expect(parseDeepLink('not a url')).toBeNull();
    });

    it('returns null for non-clawket protocol', () => {
      expect(parseDeepLink('https://example.com/agent?message=hi')).toBeNull();
    });

    it('returns null for unknown route', () => {
      expect(parseDeepLink('clawket://unknown')).toBeNull();
    });

    it('handles encoded parameters', () => {
      const result = parseDeepLink('clawket://agent?message=hello%20world');
      expect(result).toEqual({ type: 'agent', message: 'hello world', sessionKey: undefined });
    });
  });
});


describe('widget shortcuts', () => {
  it('accepts only known read-only shortcuts', () => {
    expect(parseDeepLink('clawket://widget?action=chat')).toEqual({ type: 'widget', action: 'chat' });
    expect(parseDeepLink('clawket://widget?action=camera')).toEqual({ type: 'widget', action: 'camera' });
    expect(parseDeepLink('clawket://widget?action=photos')).toEqual({ type: 'widget', action: 'photos' });
    expect(parseDeepLink('clawket://widget?action=voice')).toEqual({ type: 'widget', action: 'voice' });
    expect(parseDeepLink('clawket://widget?action=skills')).toEqual({ type: 'widget', action: 'skills' });
    expect(parseDeepLink('clawket://widget?action=send&message=hello')).toBeNull();
  });
});
