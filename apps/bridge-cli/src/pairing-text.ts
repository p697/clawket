export interface PairingText {
  /** What the phone will connect to, such as `Codex` or `OpenClaw`. */
  name: string;
  code?: string | null;
  link?: string | null;
  expiresAt?: string | number | null;
  /** The QR code, already drawn for a terminal. */
  qr: string;
  qrImagePath?: string | null;
  notes?: readonly string[];
}

/** The passage an assistant hands to its user as is, so it holds nothing but what the phone needs. */
export const CHAT_FLAG = '--for-chat';
export const forChat = (args: readonly string[]): boolean => args.includes(CHAT_FLAG);

/** The code and link come last: a tall QR code pushes everything above it off the screen. */
export function pairingText({ name, code, link, expiresAt, qr, qrImagePath, notes = [] }: PairingText): string {
  const expires = expiresAt == null ? null : new Date(expiresAt);
  const connect = [
    ...(code ? [`Pairing code: ${code}`] : []),
    ...(link ? [`Pairing link: ${link}`] : []),
    ...(expires && !Number.isNaN(expires.getTime()) ? [`Expires: ${expires.toLocaleString()}`] : []),
  ];
  const details = [...(qrImagePath ? [`QR image: ${qrImagePath}`] : []), ...notes];
  return [
    `${name} is ready to pair. Scan this QR code in the Clawket app${code || link ? ', or use the code or link below' : ''}:`,
    qr.replace(/^\n+|\n+$/g, ''),
    ...(connect.length ? [connect.join('\n')] : []),
    ...(details.length ? [details.join('\n')] : []),
  ].join('\n\n');
}

export function chatPairingText({ name, code, link, expiresAt }: Pick<PairingText, 'name' | 'code' | 'link' | 'expiresAt'>,
  args: readonly string[], now = Date.now(), env: NodeJS.ProcessEnv = process.env): string {
  if (!code && !link) throw new Error(`${name} has no pairing link or code right now. Run this command again, or pair with the QR code without ${CHAT_FLAG}.`);
  // The computer's time zone may not be the reader's, so give the time left instead of a clock time.
  const left = expiresAt == null ? NaN : Math.floor((new Date(expiresAt).getTime() - now) / 60_000);
  const minutes = left > 0 && left <= 120 ? left : null;
  if (chatLanguage(args, env) === 'zh') {
    return [
      `${name} 可以连接了。`,
      ...(link ? [`在手机上打开这个链接：\n${link}`] : []),
      ...(code ? [`${link ? '或者在' : '在'} Clawket 里输入配对码：${code}`] : []),
      `${link && code ? '链接和配对码' : link ? '链接' : '配对码'}只能用一次${minutes ? `，${minutes} 分钟内有效` : ''}。不要转发给别人。`,
    ].join('\n\n');
  }
  return [
    `${name} is ready to connect.`,
    ...(link ? [`Open this link on your phone:\n${link}`] : []),
    ...(code ? [`${link ? 'Or enter' : 'Enter'} this code in the Clawket app: ${code}`] : []),
    `${link && code ? 'They work' : 'It works'} once${minutes ? `, within ${minutes} minute${minutes === 1 ? '' : 's'}` : ''}. Do not forward ${link && code ? 'them' : 'it'}.`,
  ].join('\n\n');
}

function chatLanguage(args: readonly string[], env: NodeJS.ProcessEnv): 'en' | 'zh' {
  const index = args.indexOf('--lang');
  const chosen = index < 0 ? env.LC_ALL || env.LC_MESSAGES || env.LANG || '' : args[index + 1] ?? '';
  if (index >= 0 && !/^(en|zh)([-_].*)?$/i.test(chosen)) throw new Error('--lang takes en or zh');
  return /^zh/i.test(chosen) ? 'zh' : 'en';
}
