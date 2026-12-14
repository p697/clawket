import { useEffect, useRef, useState } from 'react';
import { Check, QrCode } from 'lucide-react';
import { desktopLimit } from '../../mobile/src/web-access/desktop-ticket';
import { api } from './client';
import { Avatar } from './conversation';
import { names, type Agent, type Workspace } from './model';

type Single = { image: string; code?: string; expiresAt?: string };
type Group = { image: string; code: string; expires: number; manual: string; id: string };

export function PhonePanel({ status, agents, connections, run, close }: {
  status: Workspace['pairing'];
  agents: Agent[];
  connections: number;
  run(fn: () => Promise<void>): Promise<void>;
  close(): void;
}) {
  const [ids, choose] = useState(() => agents.filter(a => !a.issue).map(a => a.id));
  const [invite, show] = useState<Single | Group>();
  const [follow, sync] = useState(true);
  const [legacy, single] = useState(false);
  const seen = useRef('');
  if (status) seen.current = status.id;
  const [copied, mark] = useState(false);
  const [now, tick] = useState(Date.now());
  const alive = useRef(false);
  const pending = useRef('');
  function cancel() {
    const pairing = pending.current;
    pending.current = '';
    if (pairing) void api('cancelDesktopPair', { pairing }).catch(() => {});
  }
  useEffect(() => {
    alive.current = true;
    const interval = window.setInterval(() => tick(Date.now()), 1000);
    return () => {
      alive.current = false;
      clearInterval(interval);
      cancel();
    };
  }, []);
  const picked = agents.filter(a => ids.includes(a.id) && !a.issue);
  const all = picked.length === agents.filter(a => !a.issue).length;
  async function issue() {
    if (legacy) {
      const a = picked[0];
      const result = await api<Single>('invite', { id: a.id, epoch: a.epoch });
      if (alive.current) show(result);
    } else {
      const result = await api<Group>('desktopPair', { ids, connections, follow: follow && all });
      pending.current = result.id;
      if (!alive.current) return cancel();
      show(result);
    }
    tick(Date.now());
  }
  if (invite) {
    const group = 'manual' in invite;
    const joined = group && status?.id === invite.id && status.joined;
    const ended = group && seen.current === invite.id && status?.id !== invite.id;
    const expired = group ? !joined && invite.expires <= now : invite.expiresAt && Date.parse(invite.expiresAt) <= now;
    return <div className="scan">
      {ended ? <p>配对已结束。请在手机上查看各个 Agent 的连接结果。</p> :
        expired ? <p>配对码已过期。</p> : joined ? <>
          <p>请在手机上核对数字并确认连接。完成前请保持窗口打开。</p>
          <div className="code">{invite.code}</div>
        </> : <>
        <p>在手机打开 Clawket，选择「连接电脑」→「扫码连接」。</p>
        <img alt="配对二维码" src={invite.image} />
        {invite.code && <div className="code">{invite.code}</div>}
        {group ? <>
          <p>请在手机核对上方数字。在 90 秒内扫码，保持此窗口打开直到配对完成。</p>
          <button className="secondary" onClick={() => run(async () => {
            await navigator.clipboard.writeText(invite.manual);
            mark(true);
          })}>{copied ? '已复制，请在手机粘贴' : '无法扫码？复制完整配对码'}</button>
        </> : invite.code && <p>也可以在手机选择相同的 Agent，输入上方配对码。</p>}
      </>}
      <button onClick={() => { cancel(); show(undefined); mark(false); }}>重新选择</button>
      <button className="secondary" onClick={close}>关闭配对码</button>
    </div>;
  }
  return <>
    <p>{legacy ? '选择一个 Agent，生成旧版手机也能使用的配对码。' :
      '一次扫码连接选中的 Agent。仅向自己的手机展示配对码。连接多个 Agent 需要手机端 Pro。'}</p>
    {agents.map(a => <button className="choice" key={a.id} aria-pressed={ids.includes(a.id)}
      disabled={!!a.issue} onClick={() => choose(legacy ? [a.id] :
        ids.includes(a.id) ? ids.filter(x => x !== a.id) : [...ids, a.id])}>
      <Avatar agent={a} />
      <span className="fill">{names[a.backend]}{a.project ? ' · ' + a.project : ''}
        {a.issue && <small>请先检查本机连接</small>}
      </span>
      {ids.includes(a.id) && <Check />}
    </button>)}
    {!legacy && all && <label className="check"><input type="checkbox" checked={follow} onChange={e => sync(e.target.checked)} />向这台 Pro 手机自动同步今后接入的本地 Agent</label>}
    <p>请保持电脑唤醒。生成单独配对码或手机领取新码时，原来未使用的码将失效。每个连接最多保留 8 台设备，超出后最早的设备需要重新配对。</p>
    {ids.length > desktopLimit && <p>一次最多选择 {desktopLimit} 个连接。</p>}
    <button className="primary wide" disabled={!ids.length || ids.length > desktopLimit || picked.length !== ids.length}
      onClick={() => run(issue)}><QrCode />生成配对码</button>
    <button className="secondary" onClick={() => {
      choose(legacy ? agents.filter(a => !a.issue).map(a => a.id) : picked.slice(0, 1).map(a => a.id));
      single(!legacy);
    }}>{legacy ? '返回电脑配对' : '单独配对一个 Agent（兼容旧版）'}</button>
  </>;
}
