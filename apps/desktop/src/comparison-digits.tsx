import type { ReactNode } from 'react';
import { spokenComparisonDigits } from '../../mobile/src/web-access/comparison-digits';

/** Only the six public comparison digits belong here. Keep the countdown
 * separate so its updates never repeat the whole comparison. */
export function ComparisonDigits({ code, layout = 'compareCode', label = '核对数字', announce, children }: {
  code?: string;
  layout?: 'compareCode' | 'phoneDigits' | 'code';
  label?: '核对数字' | '仅供核对';
  announce?: boolean;
  children?: ReactNode;
}) {
  const digits = spokenComparisonDigits(code);
  if (!digits) return null;
  return (
    <div className={layout} role={announce ? 'status' : 'group'} aria-label={label + ' ' + digits}>
      {layout === 'code' ? <bdi aria-hidden="true">{code}</bdi> : (
        <>
          <span aria-hidden="true">{label}</span>
          <strong aria-hidden="true" className={layout === 'phoneDigits' ? 'code' : undefined}>{code}</strong>
        </>
      )}
      {children}
    </div>
  );
}
