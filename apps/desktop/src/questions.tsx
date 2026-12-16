import { useId, useState } from 'react';
import { Check, MessageCircleQuestion, ShieldCheck } from 'lucide-react';
import type { AgentQuestion } from '@clawket/agent-protocol';
import type { Approval } from './model';

type Reply = (data: Record<string, unknown>) => void;

export function Question({ q, reply }: { q: AgentQuestion; reply: Reply }) {
  const [chosen, choose] = useState<Record<string, string[]>>({});
  const [free, edit] = useState<Record<string, string>>(q.prefill ? { simple: q.prefill } : {});
  const [stopping, stop] = useState(false);
  const form = q.kind === 'form';
  const fields: NonNullable<AgentQuestion['fields']> = q.fields || [
    {
      id: 'simple',
      title: '',
      options: (q.options || []).map((label) => ({ label })),
      allowCustom: q.kind !== 'select',
      multiSelect: false,
    },
  ];
  const answers = Object.fromEntries(
    fields.map((f) => [f.id, [...(chosen[f.id] || []), ...(free[f.id]?.trim() ? [free[f.id].trim()] : [])]]),
  );
  const valid = fields.length > 0 && fields.every((f) => answers[f.id].length);
  return (
    <section className="request">
      <b className="eyebrow">
        <MessageCircleQuestion />
        等你回答
      </b>
      <h3>{q.title}</h3>
      {q.message && <p>{q.message}</p>}
      {q.kind !== 'confirm' &&
        fields.map((f) => (
          <div className="field" key={f.id}>
            {f.title && <strong>{f.title}</strong>}
            {f.options.map((o) => (
              <button
                key={o.label}
                className="option"
                aria-label={o.label}
                aria-pressed={chosen[f.id]?.includes(o.label) || false}
                onClick={() => {
                  const list = chosen[f.id] || [];
                  choose({
                    ...chosen,
                    [f.id]: list.includes(o.label)
                      ? list.filter((x) => x !== o.label)
                      : [...(f.multiSelect ? list : []), o.label],
                  });
                  if (!f.multiSelect) edit({ ...free, [f.id]: '' });
                }}
              >
                <span className={'indicator' + (f.multiSelect ? ' multiple' : '')} aria-hidden="true">
                  {f.multiSelect && <Check />}
                </span>
                <span>
                  {o.label}
                  {o.description && <small>{o.description}</small>}
                </span>
              </button>
            ))}
            {f.allowCustom && (
              <textarea
                aria-label={f.title || q.title || '输入你的回答'}
                placeholder={q.placeholder || (f.options.length ? '其他想法' : '输入你的回答')}
                rows={q.kind === 'editor' ? 6 : 2}
                value={free[f.id] ?? q.prefill ?? ''}
                onChange={(e) => {
                  edit({ ...free, [f.id]: e.target.value });
                  if (!f.multiSelect) choose({ ...chosen, [f.id]: [] });
                }}
              />
            )}
          </div>
        ))}
      {stopping ? (
        <>
          <p>停止后，Agent 将结束当前任务。只想晚点回答的话，可以直接切换对话。</p>
          <div className="actions">
            <button onClick={() => stop(false)}>继续回答</button>
            <button onClick={() => reply({ cancelled: true })}>确认停止</button>
          </div>
        </>
      ) : (
        <div className="actions">
          <button
            className={form ? 'cancelTask' : undefined}
            onClick={() =>
              form ? stop(true) : reply(q.kind === 'confirm' ? { confirmed: false } : { cancelled: true })
            }
          >
            {q.kind === 'confirm' ? '否' : form ? '停止当前任务' : '取消'}
          </button>
          <button
            className="primary"
            disabled={q.kind !== 'confirm' && !valid}
            onClick={() =>
              reply(
                q.kind === 'confirm'
                  ? { confirmed: true }
                  : form
                    ? { answers }
                    : { value: answers.simple[0] },
              )
            }
          >
            {q.kind === 'confirm' ? '是' : '提交回答'}
          </button>
        </div>
      )}
    </section>
  );
}
export function ApprovalCard({ item, decide }: { item: Approval; decide: (d: string) => void }) {
  const title = useId();
  const choices = item.decisions || ['deny', 'allow-once'];
  const deny = choices.includes('deny');
  const once = choices.includes('allow-once');
  return (
    <section className="request">
      <div className="approvalTitle">
        <b className="eyebrow">
          <ShieldCheck />
          请求确认
        </b>
        <h3 id={title}>{item.reason || '允许这次操作吗？'}</h3>
      </div>
      <pre dir="auto">{item.command}</pre>
      {item.cwd && <p>{item.cwd}</p>}
      {(deny || once) && (
        <div className="actions approvalChoices" role="group" aria-labelledby={title}>
          {deny && <button type="button" onClick={() => decide('deny')}>拒绝</button>}
          {once && <button type="button" onClick={() => decide('allow-once')}>允许一次</button>}
        </div>
      )}
    </section>
  );
}
