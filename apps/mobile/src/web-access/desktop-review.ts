import { getGatewayBackendDescriptor } from '@clawket/agent-protocol';
import { recipientLabels } from '../chat/recipientLabels';
import type { Choice } from './phone';

// The computer currently displays these actions in Chinese. A phone
// in another language still needs to point to the labels someone can see.
export const desktopPairingLabels = {
  devices: '设备与连接',
  phone: '连接手机',
  reselect: '重新选择 Agent',
  generate: '生成配对码',
} as const;

/** The ticket carries project titles up to 96 UTF-16 units in display order.
 * Both screens number that complete list, never the order of invite requests.
 * Before a ticket exists the computer can use a stable local identity as the
 * tie-breaker. It never becomes part of a label or crosses to the phone. */
export function desktopReviewNames<T extends Choice>(choices: readonly T[], localKey?: (row: T) => string) {
  const rows = choices.map((choice, index) => ({ choice, index }));
  const labels = recipientLabels(
    rows,
    row => row.choice.title.slice(0, 96),
    row => row.choice.backend,
    row => localKey?.(row.choice) ?? String(row.index).padStart(2, '0'),
  );
  return rows.map(row => {
    const { backend, title } = row.choice;
    const ordinal = labels.get(row)?.ordinal;
    const product = getGatewayBackendDescriptor(backend).label;
    const short = ordinal ? product + ' #' + ordinal : product;
    return { short, name: [short, title.trim()].filter(Boolean).join(' · ') };
  });
}
