import { makerOf, type Maker, type ModelName } from '@clawket/inbox';

const icons = {
  openai: require('../../../assets/model-icons/select_model_chatgpt.png'),
  anthropic: require('../../../assets/model-icons/select_model_claude.png'),
  google: require('../../../assets/model-icons/select_model_gemini.png'),
  deepseek: require('../../../assets/model-icons/select_model_deepseek.png'),
  qwen: require('../../../assets/model-icons/select_model_qwen.png'),
  xai: require('../../../assets/model-icons/select_model_grok.png'),
  moonshot: require('../../../assets/model-icons/select_model_kimi.png'),
  minimax: require('../../../assets/model-icons/select_model_minimax.png'),
  zhipu: require('../../../assets/model-icons/zhipuai.png'),
} as const satisfies Record<Maker, unknown>;

export function resolveModelIconSource(model: ModelName) {
  const maker = makerOf(model);
  return maker ? icons[maker] : null;
}
