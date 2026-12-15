import { createRoot } from 'react-dom/client';
import { Activity, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ComparisonDigits } from './comparison-digits';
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
import { EndAccess } from './end-access';
import { Drafts, type ExitRisk } from './outbox';
import type { Workspace } from './model';
import { Brand, WelcomePanel } from './brand';
import { Welcome } from './ui';
import './web.css';

type State =
  | { phase: 'opening' }
  | { phase: 'waiting'; token: string; digits: string; until: number }
  | { phase: 'connected'; guest: Guest; code?: string; until: number }
  | { phase: 'stopped'; reason: CloseReason | 'unsupported' };

type Device = { id: number; name: string; code?: string; computer?: boolean; write: boolean; until: number; risk?: ExitRisk };
type ListedDevice = Device & { number: number };
type DeskState = { ids: number[]; current: number; devices: ListedDevice[]; back?: number };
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
      if (device) {
        // A cancelled invitation has no display number. Do not renumber a
        // connected computer when a different one with the same name leaves.
        const same = before.devices.filter((d) => d.name === device.name);
        const number = same.find((d) => d.id === id)?.number ?? Math.max(0, ...same.map((d) => d.number)) + 1;
        devices.push({ ...device, number });
      }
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
      return { ...before, current: id, ids, back: id === before.current ? before.back : before.current };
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

function numberFor(devices: ListedDevice[], device?: ListedDevice) {
  if (!device || !devices.some((d) => d.name === device.name && d.id !== device.id)) return '';
  return ' #' + device.number;
}

type BrowserKey = 'empty' | 'unavailable' | 'saving' | 'saved' | 'saveFailed' | 'forgetting' | 'forgetFailed' | 'forgotten';
const hasKey = (key: BrowserKey) => key === 'saved' || key === 'forgetting' || key === 'forgetFailed';

type Visit = {
  controls: Controls;
  session: Extract<State, { phase: 'connected' }>;
  stored: BrowserKey;
  save(): void;
  remove(): void;
};

// Activity suspends subscriptions in an inactive view. Keep this visit's
// draft store just outside it so a late receipt can clear the marker while
// another computer is visible. Only the flag is shared with the switcher.
function ActiveRoom(visit: Visit) {
  const { id, state, report } = visit.controls;
  const [drafts] = useState(() => new Drafts());
  const risk = useSyncExternalStore(drafts.subscribe, drafts.exitRisk);
  const [device, describe] = useState<Device>();
  useLayoutEffect(() => {
    if (device) report(id, { ...device, risk });
  }, [device, id, report, risk]);
  return (
    <Activity mode={state.current === id ? 'visible' : 'hidden'}>
      <Welcome
        guest={visit.session.guest}
        guestDrafts={drafts}
        menu={(workspace) => <DeviceMenu {...visit} workspace={workspace} describe={describe} />}
      />
    </Activity>
  );
}

function DeviceMenu({
  controls, workspace, session, stored, save, remove, describe,
}: Visit & {
  workspace: Workspace;
  describe: (device: Device) => void;
}) {
  const [open, show] = useState(false);
  const [confirming, confirmForget] = useState(false);
  const { id, state, select, endAll } = controls;
  const [now, tick] = useState(Date.now());
  const name = workspace.machine || '已连接的电脑';
  const number = numberFor(state.devices, state.devices.find((d) => d.id === id));
  useLayoutEffect(() => {
    const until = Math.min(session.until, Date.now() + (workspace.remainingMs ?? visitWindow));
    describe({ id, name, code: session.code, write: workspace.write, computer: workspace.computer, until });
  }, [id, name, session, describe, workspace.write, workspace.computer, workspace.remainingMs]);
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
  const saving = stored === 'saving';
  const forgetting = stored === 'forgetting';
  return (
    <>
      <h1 className="deviceBrand">
        <button
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            confirmForget(false);
            show(true);
          }}
          title={name + number + ' · 管理已连接的电脑'}
        >
          <Brand />
          <bdi className="deviceName">{name}</bdi>
          {number && <span className="deviceNumber">{number}</span>}
          <span className="deviceAction">管理已连接的电脑</span>
          <ChevronDown />
        </button>
      </h1>
      {open && (
        <Popup stable title="已连接的电脑" close={() => show(false)}>
          <div className="connectionScroll webDevices">
            {state.devices.map((device) => (
              <button
                key={device.id}
                className="choice"
                aria-pressed={id === device.id}
                onClick={() => go(device.id)}
              >
                <Monitor />
                <span className="fill">
                  <bdi>{device.name}</bdi>{numberFor(state.devices, device)}
                  {device.risk && (
                    <span className="deviceDraft">
                      {device.risk === 'draft' ? '有草稿' : device.risk === 'pending' ? '发送待确认' : '有草稿 · 发送待确认'}
                    </span>
                  )}
                  <small>{device.computer ? '全部本地 Agent' : '临时访问'} · {device.write ? '允许发送' : '只读'}</small>
                  <small>
                    {device.code ? '核对数字 ' + device.code : '已记住'} · 剩余{' '}
                    {Math.max(0, Math.ceil((device.until - now) / 60000))} 分钟
                  </small>
                </span>
                {device.id === id && <Check />}
              </button>
            ))}
            {state.devices.length < 4 ? (
              <button className="secondary" onClick={() => go()}>
                <Plus />
                连接另一台电脑
              </button>
            ) : (
              <small>本页已连接 4 台电脑。请先结束一台的访问。</small>
            )}
            {workspace.computer && id === 1 && (
              <div className="webRemember">
                {hasKey(stored) ? (
                  <>
                    <small role="status">
                      {confirming
                        ? '从此浏览器忘记这台电脑？本次访问将结束，网页对话和草稿会清除。电脑上的授权会保留。'
                        : '已记住这台电脑。要移除授权，请到电脑上的「设备与权限」。'}
                    </small>
                    <div className="actions">
                      <button disabled={forgetting} onClick={() => confirmForget(!confirming)}>
                        {confirming ? '取消' : '忘记电脑并结束访问'}
                      </button>
                      {confirming && (
                        <button disabled={forgetting} onClick={remove}>
                          {forgetting ? '正在忘记…' : '确认忘记'}
                        </button>
                      )}
                    </div>
                    {stored === 'forgetFailed' && <small role="alert">{forgetFailure}</small>}
                  </>
                ) : stored === 'unavailable' ? (
                  <small role="status">无法读取浏览器存储。本次访问不会保存。</small>
                ) : stored === 'saveFailed' ? (
                  <small role="alert">未能记住电脑。请检查浏览器存储和桌面「设备与权限」，本次仍可使用。</small>
                ) : (
                  <>
                    <button disabled={saving} onClick={save}>
                      {saving ? '正在保存…' : '在此浏览器记住电脑'}
                    </button>
                    <small>仅在自己的浏览器使用。下次打开会尝试自动重连。</small>
                  </>
                )}
              </div>
            )}
            {!confirming && <p>{id !== 1 && '另加的电脑仅限本次。'}结束访问会清除对应的网页对话和草稿。</p>}
            {!confirming && state.devices.length > 1 && (
              <EndAccess
                all
                risks={() => state.devices.map((device) => device.risk)}
                leave={() => {
                  show(false);
                  endAll();
                  session.guest.close();
                }}
              />
            )}
          </div>
        </Popup>
      )}
    </>
  );
}

const forgetFailure = '未能忘记电脑。检查浏览器存储后再试。';

// Restore only the explicitly remembered primary computer, with a fresh encrypted socket.
function Room(controls: Controls) {
  const { id, report } = controls;
  const [stored, store] = useState<BrowserKey>('empty');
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
      let previous: string | undefined;
      if (id === 1) {
        try {
          previous = await recall();
          if (!live) return;
          store(previous ? 'saved' : 'empty');
        } catch {
          if (!live) return;
          store('unavailable');
        }
      }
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
            // A restored session uses a derived key, not the original comparison digits.
            set({ phase: 'connected', guest, code: previous ? undefined : checkDigits(key), until: Date.now() + visitWindow });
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

  function reopen() {
    set({ phase: 'opening' });
    retry((v) => v + 1);
  }
  function save() {
    if (id !== 1 || state.phase !== 'connected' || stored !== 'empty') return;
    store('saving');
    void remember(state.guest).then(() => store('saved'), () => store('saveFailed'));
  }
  function remove() {
    if (id !== 1 || !hasKey(stored) || stored === 'forgetting') return;
    store('forgetting');
    void forget().then(() => {
      store('forgotten');
      if (state.phase === 'connected') state.guest.close();
      else reopen();
    }, () => store('forgetFailed'));
  }

  if (state.phase === 'connected')
    return (
      <ActiveRoom controls={controls} session={state} stored={stored} save={save} remove={remove} />
    );
  if (!visible) return null;
  const { devices, back } = controls.state;
  const other = devices.find((d) => d.id === back) ?? devices.find((d) => d.id !== id);
  const known = hasKey(stored);
  const busy = stored === 'saving' || stored === 'forgetting';
  const expired = state.phase === 'stopped' && state.reason === 'expired' && !known;
  const problem = state.phase === 'stopped' ? issue(state.reason, stored, !!other) : undefined;
  return (
    <main className="welcome online">
      <WelcomePanel title={problem?.[0] ?? '在网页上继续聊'}>
        {problem ? (
          <>
            <p role="status">{problem[1]}</p>
            <button className="primary" disabled={busy} onClick={reopen}>
              <RotateCw />
              {expired ? '刷新连接码' : '重新连接'}
            </button>
            {known && (
              <button disabled={busy} onClick={remove}>
                {stored === 'forgetting' ? '正在忘记…' : '忘记电脑，使用新连接码'}
              </button>
            )}
            {stored === 'forgetFailed' && <small role="alert">{forgetFailure}</small>}
          </>
        ) : state.phase === 'waiting' ? (
          <>
            <div className="connectModes" role="group" aria-label="连接方式">
              <button aria-pressed={!phone} onClick={() => scan(false)}>
                <Monitor />
                用电脑连接
              </button>
              <button aria-pressed={phone} onClick={() => scan(true)}>
                <ScanLine />
                用手机连接
              </button>
            </div>
            {/* Changing methods keeps the visit but retires old QR and clipboard callbacks. */}
            <Pairing key={phone ? 'phone' : 'computer'} state={state} phone={phone} />
          </>
        ) : (
          <p className="preparing" role="status">
            {known ? '正在连接此浏览器记住的电脑…' : '正在准备连接…'}
          </p>
        )}
        {other && (
          <button className="returnDesk" onClick={() => controls.select(other.id)}>
            <ArrowLeft />
            返回 {other.name}{numberFor(devices, other)}
          </button>
        )}
        {state.phase === 'waiting' && (
          <small className="webPrivacy">
            {stored === 'unavailable' && '无法读取浏览器记录，可临时连接。'}
            {phone ? '手机只能分享已获授权的对话。' : '只在自己的桌面版上确认。默认只读。'}
            {id !== 1 && '另加的电脑仅限本次。'}每次访问最长 30 分钟。
          </small>
        )}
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

function issue(reason: CloseReason | 'unsupported', stored: BrowserKey, another: boolean) {
  if (reason === 'unsupported') return ['请在浏览器里打开', '请使用新版 Safari、Chrome、Firefox 或 Edge，通过安全连接打开此页。'];
  if (hasKey(stored)) {
    return [
      reason === 'ended' ? '本次访问已结束' : '暂时无法重连',
      '浏览器仍记得这台电脑。请确认桌面版在线。若已移除授权，请忘记电脑后再连接。',
    ];
  }
  if (stored === 'forgotten') return ['已在此浏览器忘记电脑', '本次访问已结束。要移除授权，请到原电脑的「设备与权限」。'];
  if (reason === 'expired') return ['连接码已过期', '旧码已经失效。准备好桌面版或手机后，再获取一个。'];
  if (reason === 'ended') return [
    '本次访问已结束',
    another ? '仅清除了这台电脑的网页对话和草稿。' : '网页中的对话和草稿已清除。如需继续，请重新连接。',
  ];
  return ['暂时无法连接', '请检查网络以及电脑上的 Clawket。已发出的指令不会自动重试。'];
}

function Pairing({ state, phone }: { state: Extract<State, { phase: 'waiting' }>; phone: boolean }) {
  const [now, tick] = useState(Date.now());
  const [copy, result] = useState<'new' | 'pending' | 'copied' | 'manual'>('new');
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
    if (copy !== 'manual' || !input.current) return;
    input.current.select();
    input.current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [copy]);
  const seconds = Math.max(0, Math.ceil((state.until - now) / 1000));
  const copyCode = async () => {
    if (copy === 'pending' || Date.now() >= state.until) return;
    result('pending');
    try {
      await navigator.clipboard.writeText(state.token);
      if (Date.now() < state.until) result('copied');
    } catch {
      if (Date.now() < state.until) result('manual');
    }
  };
  return (
    <div className="pairing">
      {phone ? (
        <>
          <p>用已关联的手机打开 Clawket「设置」→「网页版」扫码。网页就在这台手机上？复制后点「粘贴」。</p>
          {image === 'failed' ? (
            <p role="alert">二维码暂不可用，请复制连接码。</p>
          ) : (
            <div className="webQr">
              {image && <img alt="一次性网页连接二维码" width={176} height={176} src={image} />}
            </div>
          )}
        </>
      ) : (
        <p>先用 Clawket 桌面版连接 Agent，再点左下角「设备与连接」→「在网页上打开」，粘贴完整连接码。</p>
      )}
      <button
        className={phone ? 'secondary' : 'primary'}
        aria-live="polite"
        aria-busy={copy === 'pending'}
        disabled={!seconds}
        onClick={() => void copyCode()}
      >
        {copy === 'copied' ? <Check /> : <Copy />}
        {copy === 'copied' ? (phone ? '已复制，去手机端粘贴' : '已复制，去电脑确认') :
          copy === 'pending' ? '正在复制…' : '复制连接码'}
      </button>
      {copy === 'manual' && seconds > 0 && (
        <>
          <small role="status">请手动复制下方以 CKW1- 开头的完整连接码。</small>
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
      <ComparisonDigits label="仅供核对" code={state.digits}>
        <span role="timer">{seconds} 秒后失效</span>
      </ComparisonDigits>
      <small className="webCodeHint">
        请勿转发连接码。
        {phone && '还没关联？在桌面版「设备与连接」→「在网页上打开」点「关联手机」。'}
      </small>
    </div>
  );
}

disableLoopback();
createRoot(document.getElementById('root')!).render(<Website />);
