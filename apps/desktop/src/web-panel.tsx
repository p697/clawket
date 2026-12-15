import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, Globe, Monitor, QrCode, Smartphone } from 'lucide-react';
import { checkDigits, parseTicket, webOrigin } from '../../mobile/src/web-access/channel';
import { api } from './client';
import type { WebPhone } from './model';

type Enrollment = { manual: string; image: string; id: string; expires: number; code: string };
type Collection = {
  id: string;
  key: string;
  epoch?: number;
  connections: number;
  scope: string;
  additional: string[];
};
type Props = {
  phones: WebPhone[];
  localUrl?: string;
  scope?: Collection;
  selection: ReactNode;
  run(fn: () => Promise<void>): Promise<void>;
  refresh(): Promise<unknown>;
  manage(): void;
};

export function WebPanel({ phones, localUrl, scope, selection, run, refresh, manage }: Props) {
  const [limited, limit] = useState(false);
  const [phone, mode] = useState(false);
  const [text, set] = useState('');
  const [writable, permit] = useState('');
  const [issued, show] = useState<Enrollment>();
  const [now, tick] = useState(Date.now());
  const alive = useRef(false);
  const pending = useRef<string | undefined>(undefined);
  const visit = parseTicket(text);
  const digits = visit?.lane === 'visit' ? checkDigits(visit.key) : undefined;
  const accepted = issued && phones.some((p) => p.id === issued.id);
  const computer = !phone && !limited;
  const context = JSON.stringify(computer ? ['computer', text] : [scope?.scope, scope?.additional, phone, phone ? '' : text]);
  const write = (computer || !!scope) && writable === context;

  const cancel = () => {
    const enrollment = pending.current;
    pending.current = undefined;
    if (enrollment) void api('cancelEnrollment', { enrollment }).catch(() => {});
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancel();
    };
  }, []);
  useEffect(() => {
    if (!issued || accepted) return;
    const interval = window.setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [issued, accepted]);
  useEffect(() => {
    permit('');
  }, [context]);
  function change(next: boolean) {
    if (next === phone) return;
    cancel();
    show(undefined);
    set('');
    mode(next);
  }
  async function authorize() {
    if (computer && digits) {
      await api('webComputer', { ticket: text, write });
      set('');
      await refresh();
      if (alive.current) manage();
      return;
    }
    if (!scope) return;
    if (phone) {
      const next = await api<Enrollment>('enrollPhone', { ...scope, write });
      pending.current = next.id;
      if (!alive.current) return cancel();
      tick(Date.now());
      show(next);
    } else {
      if (!digits) return;
      await api('webAllow', { ...scope, write, ticket: text });
      set('');
      await refresh();
      if (alive.current) manage();
    }
  }
  return (
    <div className="webControl connectionScroll">
      <div className="connectModes" role="group" aria-label="访问方式">
        <button aria-pressed={!phone} onClick={() => change(false)}>
          <Monitor />
          连接网页
        </button>
        <button aria-pressed={phone} onClick={() => change(true)}>
          <Smartphone />
          关联手机
        </button>
      </div>
      {phone && issued ? (
        accepted ? (
          <>
            <p role="status">手机 {issued.code} 已关联。现在可以用手机扫描网页版的二维码。</p>
            <button className="primary wide" onClick={manage}>
              管理设备与权限
            </button>
          </>
        ) : issued.expires > now ? (
          <>
            <p>在手机端打开「设置」→「网页版」，扫码并确认。请勿转发或截图。</p>
            <div className="webQr">
              <img src={issued.image} width={208} height={208} alt="关联手机的一次性二维码" />
            </div>
            <div className="compareCode">
              <span>核对数字</span>
              <strong>{issued.code}</strong>
              <span role="timer">{Math.ceil((issued.expires - now) / 1000)} 秒后失效</span>
            </div>
            <details>
              <summary>无法扫码？使用一次性关联码</summary>
              <p>仅复制到自己的手机，在「网页版」点「粘贴」。请勿发给他人。</p>
              <input
                type="text"
                aria-label="手机关联码"
                autoComplete="off"
                readOnly
                value={issued.manual}
                onFocus={(event) => event.target.select()}
              />
            </details>
            <button
              className="secondary"
              onClick={() => {
                cancel();
                show(undefined);
              }}
            >
              取消关联
            </button>
          </>
        ) : (
          <>
            <p role="status">二维码已过期。请重新选择要共享的对话。</p>
            <button
              className="secondary"
              onClick={() => {
                cancel();
                show(undefined);
                permit('');
              }}
            >
              重新选择
            </button>
          </>
        )
      ) : (
        <>
          {phone ? (
            <p>
              关联后，你可以用手机批准网页访问。权限保留 12 小时，退出桌面端或断开对应的 Agent 后自动失效。
            </p>
          ) : (
            <>
              <div className="webAddress">
                <strong>{new URL(webOrigin).hostname}</strong>
                <button onClick={() => void run(() => api('openOnline'))}>
                  打开网页版
                  <ArrowUpRight />
                </button>
              </div>
              <p>粘贴自己网页上的完整连接码，核对两端数字后再授权。</p>
              <input
                type="text"
                value={text}
                maxLength={64}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                aria-label="网页连接码"
                placeholder="粘贴 CKW1- 开头的网页连接码"
                onChange={(e) => set(e.target.value)}
              />
              {digits ? (
                <div className="compareCode" role="status">
                  <span>核对数字</span>
                  <strong>{digits}</strong>
                </div>
              ) : (
                !!text && <small role="alert">请从网页版复制 CKW1- 开头的完整连接码。六位数字仅供核对。</small>
              )}
            </>
          )}
          <div className="grant">
            {!phone && <>
              <p>{computer ? '开放所有本地 Agent，包括今后接入的 Agent 和对话。网页可选择记住主电脑，直到你移除授权。另加的电脑仅限本次。' : '仅临时分享以下对话，30 分钟后失效。'}</p>
              <label className="check"><input type="checkbox" checked={limited} onChange={e => limit(e.target.checked)} />只分享指定对话</label>
            </>}
            {!computer && selection}
            <label className="check">
              <input
                type="checkbox"
                disabled={!computer && !scope}
                checked={write}
                onChange={(event) => permit(event.target.checked ? context : '')}
              />
              {phone ? '允许手机授予发送权限' : computer ? '允许网页新建对话和发送指令' : '允许网页发送指令'}
            </label>
            <p>包含历史消息和工具结果。审批仍在本机进行。</p>
            <button
              className="primary wide"
              disabled={!computer && !scope || (!phone && !digits)}
              onClick={() => void run(authorize)}
            >
              {phone ? (
                <>
                  <QrCode />
                  生成关联二维码
                </>
              ) : (
                <>
                  <Check />
                  {computer ? '连接这台电脑' : '允许访问 30 分钟'}
                </>
              )}
            </button>
          </div>
          {!phone && localUrl && (
            <details>
              <summary>仅在本机浏览器中打开</summary>
              <p className="address">{localUrl}</p>
              <button
                className="secondary"
                onClick={() =>
                  void run(async () => {
                    await api('browser');
                    if (alive.current) manage();
                  })
                }
              >
                <Globe />
                打开本机浏览器
              </button>
            </details>
          )}
        </>
      )}
    </div>
  );
}

export function LinkedPhone({ phone, now, remove }: { phone: WebPhone; now: number; remove(): void }) {
  const [confirm, ask] = useState(false);
  const remaining = Math.max(0, Math.ceil((phone.expires - now) / 60000));
  return (
    <div className="webPhone">
      <div className="row">
        <Smartphone />
        <div className="fill">
          手机 {phone.code}
          <small>
            {phone.online ? '可扫码' : '正在连接'} · {phone.count} 条对话 ·{' '}
            {phone.write ? '可授权发送' : '只读'}
          </small>
          <small>
            剩余 {Math.floor(remaining / 60) > 0 && Math.floor(remaining / 60) + ' 小时 '}
            {remaining % 60} 分钟
          </small>
        </div>
        {!confirm && <button onClick={() => ask(true)}>移除</button>}
      </div>
      {confirm && (
        <>
          <p>移除后，这台手机授权的网页也会断开。</p>
          <div className="actions">
            <button onClick={() => ask(false)}>取消</button>
            <button className="primary" onClick={remove}>
              确认移除
            </button>
          </div>
        </>
      )}
    </div>
  );
}
