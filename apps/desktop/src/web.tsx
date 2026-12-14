import { createRoot } from 'react-dom/client';
import { Activity, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Monitor,
  Plus,
  RotateCw,
  ScanLine,
} from 'lucide-react';
import { toDataURL } from 'qrcode';
import { authWindow, checkDigits, newKey, ticket, visitWindow } from '../../mobile/src/web-access/channel';
import { joinRoom, type Guest, type CloseReason } from '../../mobile/src/web-access/guest';
import { remember, recall, forget } from './browser-key';
import { disableLoopback } from './client';
import { Popup } from './elements';
import type { Workspace } from './model';
import { Brand, WelcomePanel } from './brand';
import { Welcome } from './ui';
import './web.css';

type State =
  | { phase: 'opening' }
  | { phase: 'waiting'; token: string; digits: string; until: number }
  | { phase: 'connected'; guest: Guest; restored: boolean; code: string; until: number }
  | { phase: 'stopped'; reason: CloseReason | 'unsupported' };

type Device = { id: number; name: string; code: string; write: boolean; until: number };
type DeskState = { ids: number[]; current: number; devices: Device[] };
type Controls = {
  id: number;
  state: DeskState;
  report: (id: number, device?: Device) => void;
  select: (id?: number) => void;
  endAll: () => void;
};

function Website() {
  const next = useRef(1);
  const [state, update] = useState<DeskState>({ ids: [1], current: 1, devices: [] });
  const report = useCallback((id: number, device?: Device) => {
    update((before) => {
      if (!before.ids.includes(id)) return before;
      const devices = before.devices.filter((item) => item.id !== id);
      if (device) devices.push(device);
      devices.sort((a, b) => a.id - b.id);
      return {
        ...before,
        devices,
        ids: device || id === before.current ? before.ids : before.ids.filter((n) => n !== id),
      };
    });
  }, []);
  function select(target?: number) {
    const id = target ?? ++next.current;
    update((before) => {
      if (target && !before.devices.some((item) => item.id === target)) return before;
      if (!target && before.ids.length >= 4) return before;
      const ids = before.devices.map((item) => item.id);
      if (!ids.includes(id)) ids.push(id);
      return { ...before, current: id, ids };
    });
  }
  function endAll() {
    update((before) => ({ ids: [before.current], current: before.current, devices: [] }));
  }
  return (
    <>
      {state.ids.map((id) => (
        <Room key={id} id={id} state={state} report={report} select={select} endAll={endAll} />
      ))}
    </>
  );
}

function DeviceMenu({
  controls,
  workspace,
  session,
}: {
  controls: Controls;
  workspace: Workspace;
  session: Extract<State, { phase: 'connected' }>;
}) {
  const [open, show] = useState(false);
  const { id, state, report, select, endAll } = controls;
  const [now, tick] = useState(Date.now());
  const [saved, setSaved] = useState<'yes'|'no'|'busy'|'error'>(session.restored ? 'yes' : 'no');
  const name = workspace.machine || '已连接的电脑';
  useLayoutEffect(() => {
    const until = Math.min(session.until, Date.now() + (workspace.remainingMs ?? visitWindow));
    report(id, { id, name, code: session.code, write: workspace.write, until });
  }, [id, name, session, report, workspace.write, workspace.remainingMs]);
  useEffect(() => {
    if (!open) return;
    tick(Date.now());
    const timer = window.setInterval(() => tick(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [open]);
  function go(target?: number) {
    show(false);
    select(target);
  }
  return (
    <>
      {id === 1 && workspace.computer && saved !== 'yes' && <button disabled={saved === 'busy'} onClick={() => {
        setSaved('busy');
        void remember(session.guest).then(() => setSaved('yes'), () => setSaved('error'));
      }}>{saved === 'error' ? '无法记住，仅本次访问' : '在此浏览器记住电脑'}</button>}
      <h1 className="deviceBrand">
        <button
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => show(true)}
          title={name + ' · ' + session.code}
        >
          <Brand />
          <span className="deviceName">{name}</span>
          <span className="deviceAction">管理已连接的电脑</span>
          <ChevronDown />
        </button>
      </h1>
      {open && (
        <Popup title="已连接的电脑" close={() => show(false)}>
          {state.devices.map((device) => (
            <button
              key={device.id}
              className="choice"
              aria-pressed={id === device.id}
              onClick={() => go(device.id)}
            >
              <Monitor />
              <span className="fill">
                {device.name}
                <small>
                  {device.code} · {device.write ? '允许发送' : '只读'} · 剩余{' '}
                  {Math.max(0, Math.ceil((device.until - now) / 60000))} 分钟
                </small>
              </span>
              {device.id === id && <Check />}
            </button>
          ))}
          {state.devices.length < 4 && (
            <button className="secondary" onClick={() => go()}>
              <Plus />
              连接另一台电脑
            </button>
          )}
          {saved === 'yes' && <button onClick={() => void forget().then(() => session.guest.close(), () => setSaved('error'))}>在此浏览器忘记电脑</button>}
          <p>每台电脑单独授权。结束访问会清除对应的对话和未发送的草稿。</p>
          {state.devices.length > 1 && (
            <button
              className="wide"
              onClick={() => {
                show(false);
                endAll();
                session.guest.close();
              }}
            >
              结束全部访问
            </button>
          )}
        </Popup>
      )}
    </>
  );
}

// Restore only the explicitly remembered primary computer, with a fresh encrypted socket.
function Room(controls: Controls) {
  const { id, report } = controls;
  const [known, stored] = useState(false);
  const [attempt, retry] = useState(0);
  const [state, set] = useState<State>({ phase: 'opening' });
  const [phone, scan] = useState(false);
  useEffect(() => {
    let live = true,
      visiting = false;
    let socket: Guest | undefined;
    let timeout = 0;
    function stop(reason: CloseReason | 'unsupported') {
      if (!live) return;
      live = false;
      clearTimeout(timeout);
      report(id);
      socket?.close();
      set({ phase: 'stopped', reason });
    }
    const clear = () => stop('ended');
    const offline = () => stop('offline');
    window.addEventListener('pagehide', clear);
    window.addEventListener('offline', offline);
    async function connect(retries = 0) {
      const local = ['localhost', '127.0.0.1'].includes(location.hostname) && location.protocol === 'http:';
      if (!window.isSecureContext || (!local && location.protocol !== 'https:')) throw Error();
      const url = (local ? 'ws://' : 'wss://') + location.host;
      const previous = id === 1 ? await recall().catch(() => undefined) : undefined;
      if (!live) return;
      stored(!!previous);
      const key = previous ?? newKey();
      const until = Date.now() + authWindow;
      timeout = window.setTimeout(() => stop('expired'), authWindow);
      socket = joinRoom(
        key,
        previous ? 'computer' : 'visit',
        {
          waiting() {
            if (!live || Date.now() >= until) return stop('expired');
            if (previous) return;
            set({ phase: 'waiting', digits: checkDigits(key), token: ticket('visit', key), until });
          },
          opened(guest) {
            if (!live || Date.now() >= until) return stop('expired');
            visiting = true;
            clearTimeout(timeout);
            timeout = window.setTimeout(() => stop('ended'), visitWindow);
            set({ phase: 'connected', guest, restored: !!previous, code: checkDigits(key), until: Date.now() + visitWindow });
          },
          closed(reason) {
            // A reload can beat the desktop listener back to its rendezvous.
            // Retry just the pre-authentication handshake, never a command.
            if (live && previous && !visiting && retries < 3) {
              clearTimeout(timeout);
              timeout = window.setTimeout(() => void connect(retries + 1).catch(() => stop('offline')), 1000 * (retries + 1));
              return;
            }
            stop(visiting && reason === 'expired' ? 'ended' : reason);
          },
        },
        (path) => new WebSocket(url + path),
      );
    }
    void connect().catch(() => stop('unsupported'));
    return () => {
      live = false;
      clearTimeout(timeout);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('offline', offline);
      socket?.close();
    };
  }, [attempt, id, report]);
  const visible = controls.state.current === id;
  const until = controls.state.devices.find((d) => d.id === id)?.until;
  useEffect(() => {
    if (!until || state.phase !== 'connected') return;
    const expire = () => {
      if (Date.now() >= until) state.guest.close();
    };
    const timeout = window.setTimeout(() => state.guest.close(), Math.max(0, until - Date.now()));
    document.addEventListener('visibilitychange', expire);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [state, until]);

  // Each active computer has its own authenticated client and React state.
  // Inactive views retain drafts but unsubscribe from timers and shortcuts.
  if (state.phase === 'connected')
    return (
      <Activity mode={visible ? 'visible' : 'hidden'}>
        <Welcome
          guest={state.guest}
          menu={(workspace) => <DeviceMenu controls={controls} session={state} workspace={workspace} />}
        />
      </Activity>
    );
  if (!visible) return null;
  const other = controls.state.devices.find((d) => d.id !== id);
  const problem =
    state.phase === 'stopped'
      ? {
          ended: ['本次访问已结束', known ? '点击重新连接，无需再次配对。' : '对话已从此页面清除。如需继续，请重新连接。'],
          expired: ['连接码已过期', '旧码已经失效。准备好桌面端或手机后，再获取一个。'],
          offline: ['暂时无法连接', '请检查网络以及电脑上的 Clawket。已发出的指令不会自动重试。'],
          unsupported: [
            '请在浏览器里打开',
            '请使用新版 Safari、Chrome、Firefox 或 Edge，通过安全连接打开此页。',
          ],
        }[state.reason]
      : undefined;
  return (
    <main className="welcome online">
      <WelcomePanel title={problem?.[0] ?? '在网页上继续聊'}>
        {problem ? (
          <>
            <p role="status">{problem[1]}</p>
            {known && <button onClick={() => void forget().then(() => {
              set({ phase: 'opening' });
              retry(v => v + 1);
            })}>忘记电脑，使用新连接码</button>}
            <button
              className="primary"
              onClick={() => {
                set({ phase: 'opening' });
                retry((v) => v + 1);
              }}
            >
              <RotateCw />
              {state.phase === 'stopped' && state.reason === 'expired' ? '刷新连接码' : '重新连接'}
            </button>
          </>
        ) : (
          <>
            <div className="connectModes" role="group" aria-label="连接方式">
              <button aria-pressed={!phone} onClick={() => scan(false)}>
                <Monitor />
                电脑连接
              </button>
              <button aria-pressed={phone} onClick={() => scan(true)}>
                <ScanLine />
                手机扫码
              </button>
            </div>
            {state.phase === 'waiting' ? (
              <Pairing state={state} phone={phone} />
            ) : (
              <p className="preparing" role="status">
                正在生成一次性连接码…
              </p>
            )}
          </>
        )}
        {other && (
          <button className="returnDesk" onClick={() => controls.select(other.id)}>
            <ArrowLeft />
            返回 {other.name}
          </button>
        )}
        <small className="webPrivacy">电脑确认后可同步所有本地 Agent。默认只读，每次访问最长 30 分钟。</small>
        <a
          className="webGuide"
          href="https://github.com/p697/clawket/blob/main/docs/4.0/desktop-web.md"
          target="_blank"
          rel="noreferrer"
        >
          首次使用指南与源代码
          <ArrowUpRight />
        </a>
      </WelcomePanel>
    </main>
  );
}

function Pairing({ state, phone }: { state: Extract<State, { phase: 'waiting' }>; phone: boolean }) {
  const [now, tick] = useState(Date.now());
  const [copy, result] = useState<'new' | 'copied' | 'manual'>('new');
  const [image, qr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const interval = window.setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => {
    if (!phone || image) return;
    let live = true;
    void toDataURL(state.token, { width: 352, margin: 4, errorCorrectionLevel: 'M' }).then(
      (data) => {
        if (live) qr(data);
      },
      () => {
        if (live) qr('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [state.token, phone, image]);
  useEffect(() => {
    if (copy === 'manual') input.current?.select();
  }, [copy]);
  const seconds = Math.max(0, Math.ceil((state.until - now) / 1000));
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(state.token);
      result('copied');
    } catch {
      result('manual');
    }
  };
  return (
    <div className="pairing">
      {phone ? (
        <>
          <p>在手机端打开「设置」→「网页版」扫码。首次使用请先在桌面端关联手机。</p>
          {image === 'failed' ? (
            <p role="alert">二维码暂不可用，请使用电脑连接。</p>
          ) : (
            <div className="webQr">
              {image && <img alt="一次性网页连接二维码" width={176} height={176} src={image} />}
            </div>
          )}
        </>
      ) : (
        <>
          <p>在电脑左下角点「设备与连接」→「在网页上打开」，粘贴连接码并核对数字。</p>
          <button className="primary" disabled={!seconds} onClick={() => void copyCode()}>
            {copy === 'copied' ? (
              <>
                <Check />
                已复制，去电脑确认
              </>
            ) : (
              <>
                <Copy />
                复制连接码
              </>
            )}
          </button>
          {copy === 'manual' && (
            <>
              <small role="status">请手动复制下方的完整连接码。</small>
              <input
                ref={input}
                readOnly
                aria-label="一次性连接码"
                autoComplete="off"
                spellCheck={false}
                value={state.token}
                onFocus={(e) => e.currentTarget.select()}
              />
            </>
          )}
        </>
      )}
      <div className="compareCode">
        <span>核对数字</span>
        <strong>{state.digits}</strong>
        <span role="timer">{seconds} 秒后失效</span>
      </div>
    </div>
  );
}

disableLoopback();
createRoot(document.getElementById('root')!).render(<Website />);
