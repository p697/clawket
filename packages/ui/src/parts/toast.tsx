import { say } from '../i18n/t';
import { useShared } from '../store/hooks';

/** One sentence that goes away by itself. The box stays, or a screen reader would not hear the first one. */
export function Toast() {
  const text = useShared(({ toast }) => toast);
  return <div className="toasts" role="status">{text !== undefined && <p className="toast" key={say(text)}>{say(text)}</p>}</div>;
}
