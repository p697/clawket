import { resolveModelIconSource } from './model-icons';

// Which maker a model has is tested in packages/inbox.
describe('model manufacturer artwork', () => {
  it.each([
    'openai/gpt-5.4', 'claude-sonnet-4-6', 'google/gemini-2.5-pro', 'deepseek/deepseek-chat', 'ollama/qwen3:32b',
    'xai/grok-4', 'moonshot/kimi-k2.5', 'minimax/ MiniMax-M2.5 ', 'zai/glm-4.7',
  ])('has a picture for %s', (id) => {
    expect(resolveModelIconSource({ id })).not.toBeNull();
  });

  it('has none for a maker nobody knows', () => {
    expect(resolveModelIconSource({ provider: 'OpenRouter', id: 'my-model' })).toBeNull();
    expect(resolveModelIconSource({})).toBeNull();
  });
});
