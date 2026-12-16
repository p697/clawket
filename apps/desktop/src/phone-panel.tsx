import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, CheckCircle2, Circle, Copy, QrCode, Smartphone, TimerOff } from 'lucide-react';
import { desktopLimit } from '../../mobile/src/web-access/desktop-ticket';
import { ComparisonDigits } from './comparison-digits';
import { desktopPairingLabels, desktopReviewNames } from '../../mobile/src/web-access/desktop-review';
import { api, reason } from './client';
import { Avatar } from './conversation';
import type { Agent, Workspace } from './model';
import './phone-panel.css';

type Single = { image: string; code?: string; expiresAt?: string };
type Group = { image: string; code: string; expires: number; manual: string; id: string };
type Ticket = (Single | Group) & { selection: { id: string; name: string }[] };
type Props = {
  status: Workspace['pairing'];
  agents: Agent[];
  connections: number;
  offline: boolean;
  run(fn: () => Promise<void>): Promise<void>;
  devices(): void;
  close(): void;
};

const choice = (a: Agent) => ({ id: a.id, backend: a.backend, title: a.project ?? '' });
const eligible = (a: Agent) => a.connected && !a.issue && !a.reconnecting && !a.remoteGroup && !a.machine;

export function PhonePanel({ status, agents, connections, offline, run, devices, close }: Props) {
  const localNames = desktopReviewNames(agents.map(choice), (a) => a.id);
  const names = new Map(agents.map((a, index) => [a.id, localNames[index]]));
  const available = agents.filter(eligible);
  const [ids, choose] = useState(() => (available.length <= desktopLimit ? available.map((a) => a.id) : []));
  // Keep the group selection intact when trying the older, single-Agent method.
  const [single, selectOne] = useState<string>();
  const legacy = single !== undefined;
  const selected = legacy ? (single ? [single] : []) : ids;
  const picked = available.filter((a) => selected.includes(a.id));
  const changed = picked.length !== selected.length;
  const valid = !changed && picked.length > 0 && picked.length <= desktopLimit;
  const all = !legacy && valid && picked.length === available.length;
  // Losing an unselected row must never turn a subset into automatic sync consent.
  const scope = JSON.stringify(available.map((a) => a.id).sort());
  const [consent, allow] = useState(scope);
  const [ticket, show] = useState<Ticket>();
  const heading = useRef<HTMLHeadingElement>(null);
  const alive = useRef(false);
  const pending = useRef('');
  function cancel() {
    const pairing = pending.current;
    pending.current = '';
    if (pairing) void api('cancelDesktopPair', { pairing }).catch(() => {});
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancel();
    };
  }, []);
  useLayoutEffect(() => {
    if (!ticket) heading.current?.focus();
  }, [ticket, legacy]);

  async function issue() {
    if (!valid || offline) return;
    const issued = desktopReviewNames(picked.map(choice));
    const selection = picked.map((a, index) => {
      const local = names.get(a.id)!;
      const phone = issued[index];
      // A subset or reordered inventory can change the ticket's numbering.
      // Show the exact phone label first, retaining the local counterpart.
      const name = legacy ? local.name : phone.name + (phone.short === local.short ? '' : '（本机 ' + local.short + '）');
      return { id: a.id, name };
    });
    if (legacy) {
      const a = picked[0];
      const result = await api<Single>('invite', { id: a.id, epoch: a.epoch });
      if (alive.current) show({ ...result, selection });
    } else {
      const result = await api<Group>('desktopPair', {
        ids: picked.map((a) => a.id),
        connections,
        follow: all && consent === scope,
      });
      pending.current = result.id;
      if (!alive.current) return cancel();
      show({ ...result, selection });
    }
  }
  if (ticket)
    return (
      <PhoneCode
        ticket={ticket}
        available={available}
        status={status}
        offline={offline}
        close={close}
        back={(afterReview) => {
          cancel();
          // Only the phone knows the results. Require an explicit retry selection.
          if (afterReview) {
            choose([]);
            allow('');
          }
          show(undefined);
        }}
      />
    );

  return (
    <section className="phonePair choosing">
      <div className="connectionScroll">
        <div className="phoneHeading">
          <h3 tabIndex={-1} ref={heading}>
            {legacy ? '单独配对一个 Agent' : '选择要在手机上使用的 Agent'}
          </h3>
          {!legacy && (
            <small role="status">
              已选 {picked.length} 个{agents.length > desktopLimit && ' · 最多选择 ' + desktopLimit + ' 个'}
            </small>
          )}
        </div>
        <p>
          {legacy
            ? '旧版手机也能扫码。此码只用于连接选中的 Agent。'
            : '免费连接 1 个，Pro 可连接多个。只向自己的手机展示配对码。'}
        </p>
        {offline && (
          <div className="notice" role="status">
            正在重连本机服务，恢复后可生成配对码。
          </div>
        )}
        {changed && available.length > 0 && (
          <div className="notice" role="alert">
            部分选择已不可用，请重新核对。
            <button
              onClick={() => {
                if (legacy) selectOne('');
                else {
                  choose(picked.map((a) => a.id));
                  allow('');
                }
                heading.current?.focus();
              }}
            >
              移除不可用项
            </button>
          </div>
        )}
        {!available.length && <p role="status">请先在这台电脑上连接一个可用的 Agent。</p>}
        <div role="group" aria-label={legacy ? '选择一个 Agent' : '选择 Agent'}>
          {agents.map((a) => {
            const checked = eligible(a) && selected.includes(a.id);
            const Mark = checked ? CheckCircle2 : Circle;
            return (
              <button
                className="choice"
                key={a.id}
                aria-pressed={checked}
                disabled={!eligible(a)}
                onClick={() => {
                  if (legacy) return selectOne(a.id);
                  choose(checked ? ids.filter((id) => id !== a.id) : [...ids, a.id]);
                }}
              >
                <span aria-hidden="true">
                  <Avatar agent={a} />
                </span>
                <span className="fill">
                  <bdi>{names.get(a.id)!.name}</bdi>
                  {!eligible(a) && <small>{reason(a.issue)}</small>}
                </span>
                <Mark aria-hidden="true" />
              </button>
            );
          })}
        </div>
        {(changed || !available.length || available.length < agents.length) && (
          <button className="secondary" onClick={devices}>
            返回设备与连接
          </button>
        )}
        <p className="phoneNote">
          请保持电脑唤醒。单独生成或手机领取新码后，未用的旧码会失效。每个连接最多 8
          台设备，超出后最早的设备需重新配对。
        </p>
      </div>
      <div className="phoneActions">
        {!legacy && available.length > 0 && available.length <= desktopLimit && (
          <label className="check">
            <input
              type="checkbox"
              disabled={!all}
              checked={all && consent === scope}
              onChange={(e) => allow(e.target.checked ? scope : '')}
            />
            {all ? '允许 Pro 手机自动同步本机新增的 Agent' : '全选后可让 Pro 手机同步本机新增的 Agent'}
          </label>
        )}
        <button className="primary wide" disabled={!valid || offline} onClick={() => run(issue)}>
          <QrCode />
          {desktopPairingLabels.generate}
        </button>
        <button
          onClick={() => selectOne(legacy ? undefined : valid && picked.length === 1 ? picked[0].id : '')}
        >
          {legacy ? '返回电脑配对' : '单独配对一个 Agent（兼容旧版）'}
        </button>
      </div>
    </section>
  );
}

function PhoneCode({
  ticket,
  available,
  status,
  offline,
  back,
  close,
}: Pick<Props, 'status' | 'offline' | 'close'> & {
  ticket: Ticket;
  available: Agent[];
  back(afterReview: boolean): void;
}) {
  const group = 'manual' in ticket;
  const unavailable = ticket.selection.filter((item) => !available.some((a) => item.id === a.id));
  const current = group && status?.id === ticket.id ? status : undefined;
  const expires = group ? ticket.expires : ticket.expiresAt ? Date.parse(ticket.expiresAt) : undefined;
  const [now, tick] = useState(Date.now);
  const [copied, mark] = useState<'copied' | 'failed'>();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // Workspace polling may still show the last ticket while a new one is issued.
  // A join only confirms the phone reached us. Only the phone knows which claims succeeded.
  const [seen, observe] = useState<'waiting' | 'joined'>();
  useLayoutEffect(() => {
    if (current) observe(current.joined ? 'joined' : 'waiting');
    tick(Date.now());
  }, [current?.joined]);
  const seconds =
    expires !== undefined && Number.isFinite(expires)
      ? Math.max(0, Math.ceil((expires - now) / 1000))
      : undefined;
  const phase = current?.joined
    ? 'confirm'
    : seen === 'joined'
      ? 'ended'
      : seconds === 0
        ? 'expired'
        : seen && !current
          ? 'closed'
          : 'scan';
  const scanning = phase === 'scan';
  const confirming = phase === 'confirm';
  const finished = !scanning && !confirming;
  const interrupted = group && offline && !finished;
  const reviewNeeded = !interrupted && scanning && unavailable.length > 0;
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [phase, interrupted, reviewNeeded]);
  useEffect(() => {
    if (!scanning || !Number.isFinite(expires)) return;
    const update = () => tick(Date.now());
    const interval = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
    };
  }, [scanning, expires]);

  const title = interrupted
    ? '正在重连本机服务'
    : {
        scan: reviewNeeded ? '请重新核对 Agent' : group ? '用手机扫码' : '单独配对',
        confirm: '请在手机上确认',
        ended: '配对已结束',
        expired: '配对码已过期',
        closed: '配对码已失效',
      }[phase];
  // A full inventory or even a pair of long titles can push the QR off screen.
  // Keep both short names by the heading. Longer lists stay open below the instructions.
  const detailed = ticket.selection.length > 2 || ticket.selection.some((item) => item.name.length > 32);
  const selection = (
    <ul
      className={detailed ? 'phoneSelection detailed' : 'phoneSelection'}
      aria-label="本次配对的 Agent"
      ref={list}
      tabIndex={detailed ? -1 : undefined}
    >
      {ticket.selection.map((item) => (
        <li key={item.id}>
          <bdi>{item.name}</bdi>
          {unavailable.includes(item) && !finished && '（暂不可用）'}
        </li>
      ))}
    </ul>
  );
  return (
    <section
      className={group ? 'phonePair scan connectionScroll' : 'phonePair scan connectionScroll individual'}
    >
      {phase === 'expired' || phase === 'closed' ? (
        <TimerOff className="phoneIcon" />
      ) : (
        !scanning && <Smartphone className="phoneIcon" />
      )}
      <div className="phoneCodeHeading">
        <h3 tabIndex={-1} ref={heading}>
          {title}
        </h3>
        {detailed && (
          <button
            type="button"
            className="phoneScope"
            aria-label={`查看已选的 ${ticket.selection.length} 个 Agent`}
            onClick={() => {
              list.current?.focus({ preventScroll: true });
              list.current?.scrollIntoView({ block: 'start' });
            }}
          >
            已选 {ticket.selection.length} 个 Agent
            <ArrowDown aria-hidden="true" />
          </button>
        )}
      </div>
      {!detailed && selection}
      {interrupted ? (
        <p>请保持窗口打开，恢复后继续。如果已扫码，请先在手机上查看结果。</p>
      ) : reviewNeeded ? (
        <p>未扫码请重新选择可用的 Agent。已扫码请先在手机查看结果。</p>
      ) : finished ? (
        <p>
          {phase === 'expired'
            ? '请重新核对要连接的 Agent，再生成新码。'
            : phase === 'ended'
              ? '请在手机上查看结果，只为连接失败的 Agent 生成新码。'
              : '未扫码可重新生成。已经扫码？请先在手机上查看结果。'}
        </p>
      ) : (
        <>
          {scanning && (
            <>
              <p>
                {group
                  ? '在手机上打开 Clawket，点「连接电脑」→「扫码连接」。'
                  : '用手机上的 Clawket 扫描下方二维码。'}
              </p>
              <img alt="配对二维码" src={ticket.image} />
            </>
          )}
          {group ? <ComparisonDigits layout="phoneDigits" code={ticket.code} /> : ticket.code && (
            <div className="phoneDigits">
              <span>配对码</span>
              <strong className="code">{ticket.code}</strong>
            </div>
          )}
          {scanning && seconds !== undefined && <small role="timer">{seconds} 秒后失效</small>}
          {group ? (
            <>
              <p>
                {confirming
                  ? '核对两端数字，一致后在手机上选择可用的 Agent。'
                  : '六位数字仅供核对，不用输入。'}
                请等手机显示结果再关窗。
              </p>
              {scanning && (
                <>
                  <button
                    className="secondary"
                    onClick={async () => {
                      if (ticket.expires <= Date.now()) return tick(Date.now());
                      try {
                        await navigator.clipboard.writeText(ticket.manual);
                        mark('copied');
                      } catch {
                        mark('failed');
                      }
                    }}
                  >
                    <Copy />
                    {copied === 'copied' ? '已复制完整配对码' : '无法扫码？复制完整配对码'}
                  </button>
                  {copied && (
                    <p role="status">
                      {copied === 'copied'
                        ? '在手机点「输入配对码」，粘贴完整的 CKD1- 码，点「连接」。'
                        : '复制失败，请检查剪贴板权限或改用扫码。'}
                    </p>
                  )}
                </>
              )}
            </>
          ) : (
            ticket.code && (
              <p>
                在手机点「输入配对码」→「使用单个 Agent 的配对码」，选好同一
                Agent，输入这个配对码后点「连接」。
              </p>
            )
          )}
        </>
      )}
      {detailed && selection}
      <div className="phoneActions">
        <button
          className={reviewNeeded || (finished && phase !== 'ended') ? 'primary' : undefined}
          onClick={() => back(confirming || phase === 'ended')}
        >
          {desktopPairingLabels.reselect}
        </button>
        <button className={phase === 'ended' ? 'primary' : 'secondary'} onClick={close}>
          {finished ? '关闭窗口' : '关闭配对码'}
        </button>
      </div>
    </section>
  );
}
