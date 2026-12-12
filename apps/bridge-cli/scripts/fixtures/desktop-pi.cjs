// Offline JSONL peer for the desktop integration smoke and host.test.ts.
if (process.argv.includes('--version')) { console.log('0.87.1'); process.exit(0); }
const model = { id: 'fixture', provider: 'local' };
function emit(value) { console.log(JSON.stringify(value)); }
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line);
  if (frame.type === 'extension_ui_response') {
    if (frame.id !== 'question' || frame.value !== 'blue') process.exit(2);
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'done' } });
    emit({ type: 'agent_settled' });
    return;
  }
  const data = frame.type === 'get_state' ? { model } : frame.type === 'get_available_models' ? { models: [model] } : {};
  emit({ type: 'response', id: frame.id, data, success: true });
  if (frame.type === 'prompt') {
    emit({ type: 'agent_start' });
    emit({ type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'read', args: {} });
    emit({ type: 'tool_execution_end', toolCallId: 'tool-1', result: { content: [{ type: 'text', text: 'ok' }] } });
    emit({ type: 'extension_ui_request', method: 'select', id: 'question', title: 'Color?', options: ['red', 'blue'] });
  }
});
