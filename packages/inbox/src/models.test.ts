import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Model, Picker } from './commands';
import { aboutModel, asked, makerOf, settle } from './models';

describe('the maker of a model', () => {
  it.each([
    ['openai/gpt-5.4', 'openai'], ['openai-codex/gpt-5.3-codex', 'openai'],
    ['openrouter/anthropic/claude-sonnet-4.6', 'anthropic'],
    ['amazon-bedrock/us.anthropic.claude-sonnet-4-6-v1:0', 'anthropic'],
    ['ollama/gpt-oss:20b', 'openai'], ['azure/o3-mini', 'openai'],
    ['google/gemini-2.5-pro', 'google'], ['ollama/gemma3:27b', 'google'],
    ['deepseek/deepseek-chat', 'deepseek'], ['ollama/qwen3:32b', 'qwen'],
    ['xai/grok-4', 'xai'], ['moonshot/kimi-k2.5', 'moonshot'],
    ['minimax/ MiniMax-M2.5 ', 'minimax'], ['zai/glm-4.7', 'zhipu'],
  ])('of %s is %s', (id, maker) => {
    expect(makerOf({ id })).toBe(maker);
  });

  it('follows the model ahead of a compatible endpoint or display alias', () => {
    expect(makerOf({ provider: 'openai', id: 'claude-sonnet-4-6', name: 'GPT proxy' })).toBe('anthropic');
    expect(makerOf({ provider: 'openrouter', id: 'qwen/qwen3-32b' })).toBe('qwen');
  });

  it.each(['OpenRouter', 'groq', 'ollama', 'google-antigravity', 'together', 'custom', 'constructor', '__proto__'])(
    'is not known from the provider %s',
    (provider) => {
      expect(makerOf({ provider, id: 'my-model' })).toBeNull();
    },
  );

  it.each(['my-gpt-proxy', 'not-claude', 'grokking', 'o42', 'glmcustom', 'llama-3.3', 'mistral-large', ''])(
    'is not known for %s',
    (id) => {
      expect(makerOf({ id })).toBeNull();
    },
  );

  it('may come from exact provider aliases and bounded display names, but not when weak evidence conflicts', () => {
    expect(makerOf({ provider: ' OpenAI-Codex ', id: 'deployment-1' })).toBe('openai');
    expect(makerOf({ id: 'deployment-1', name: 'Claude Sonnet 4.6' })).toBe('anthropic');
    expect(makerOf({ provider: 'openai', id: 'deployment-1', name: 'Claude Sonnet' })).toBeNull();
    expect(makerOf({ provider: 'openai', id: 'anthropic/deployment-1' })).toBeNull();
    expect(makerOf({})).toBeNull();
  });
});

describe('what a maker says about a model', () => {
  const english = JSON.parse(readFileSync(join(__dirname, 'locales/en.json'), 'utf8')) as Record<string, string>;

  it.each([
    ['For your toughest challenges', 'model.hardest'],
    ['Best for everyday, complex tasks', 'model.everyday'],
    ['For complex work and everyday tasks', 'model.everyday'],
    ['Efficient for routine tasks', 'model.light'],
    ['Fastest for quick answers', 'model.quickest'],
    ['Our most capable and intuitive model', 'model.strongest'],
    ['The go-to model for coding', 'model.balanced'],
    ['Optimized for visual understanding and computer use', 'model.visual'],
    ['Fast and affordable', 'model.small'],
    ['Previous generation model', 'model.previous'],
    ['Legacy model', 'model.older'],
  ])('is worded for %s', (sentence, code) => {
    expect(aboutModel(sentence)).toEqual({ say: code });
    expect(english[code]).toBeTruthy();
  });

  it('is left out when the sentence is new', () => {
    expect(aboutModel('Thinks in colours')).toBeUndefined();
    expect(aboutModel('')).toBeUndefined();
    expect(aboutModel(undefined)).toBeUndefined();
  });
});

describe('the chosen model, level and speed', () => {
  const levels = (...ids: string[]) => ids.map((id) => ({ id }));
  const large: Model = {
    id: 'large', name: 'Large', levels: levels('low', 'medium', 'high'), level: 'medium',
    speeds: [{ id: 'fast', times: 1.5, more: true }, { id: 'ultrafast', paid: true }],
  };
  const small: Model = { id: 'small', name: 'Small', levels: levels('low', 'high'), level: 'low', speeds: [] };
  const plain: Model = { id: 'plain', name: 'Plain', levels: [], speeds: [] };
  const picker: Picker = { models: [large, small, plain], usual: 'large', now: { model: 'large', level: 'high', speed: 'fast' } };

  it('is what the Agent uses until something is chosen', () => {
    expect(settle(picker, {})).toEqual({ model: large, level: 'high', speed: 'fast' });
    expect(asked(picker, {})).toEqual({});
    expect(settle(undefined, { model: 'large' })).toEqual({ speed: 'standard' });
    expect(asked(undefined, { model: 'large' })).toEqual({ model: 'large' });
  });

  it('falls to the level of another model, and to the standard speed where that one has no other', () => {
    expect(settle(picker, { model: 'small' })).toEqual({ model: small, level: 'low', speed: 'standard' });
    expect(asked(picker, { model: 'small' })).toEqual({ model: 'small', speed: 'standard' });
    expect(settle(picker, { model: 'plain', level: 'high' })).toEqual({ model: plain, level: undefined, speed: 'standard' });
    expect(asked(picker, { model: 'plain', level: 'high' })).toEqual({ model: 'plain', speed: 'standard' });
  });

  it('counts a level or model that is gone as not chosen', () => {
    expect(settle(picker, { level: 'ultra' }).level).toBe('high');
    expect(asked(picker, { level: 'ultra' })).toEqual({});
    expect(settle(picker, { model: 'gone' }).model).toBe(large);
    expect(asked(picker, { model: 'gone' })).toEqual({});
  });

  it('is sent only where it differs from the default', () => {
    expect(asked(picker, { level: 'low' })).toEqual({ level: 'low' });
    expect(asked(picker, { level: 'high' })).toEqual({});
    expect(asked(picker, { model: 'small', level: 'low' })).toEqual({ model: 'small', speed: 'standard' });
    expect(asked(picker, { model: 'small', level: 'high' })).toEqual({ model: 'small', level: 'high', speed: 'standard' });
  });

  it('goes back to the level of the model on request', () => {
    expect(settle(picker, { level: null }).level).toBe('medium');
    expect(asked(picker, { level: null })).toEqual({ level: null });
    expect(asked(picker, { model: 'small', level: null })).toEqual({ model: 'small', speed: 'standard' });
    const already = { ...picker, now: { ...picker.now, level: 'medium' } };
    expect(asked(already, { level: null })).toEqual({});
  });

  it('takes a speed that costs extra only when it was chosen', () => {
    expect(settle(picker, { speed: 'ultrafast' }).speed).toBe('ultrafast');
    expect(asked(picker, { speed: 'ultrafast' })).toEqual({ speed: 'ultrafast' });
    expect(asked(picker, { speed: 'standard' })).toEqual({ speed: 'standard' });
  });

  it('has no model when the Agent does not say which one it uses', () => {
    expect(settle({ models: [], now: { speed: 'standard' } }, {})).toEqual({ model: undefined, level: undefined, speed: 'standard' });
    expect(asked({ models: [large], now: { speed: 'standard' } }, { model: 'large' })).toEqual({ model: 'large' });
  });
});
