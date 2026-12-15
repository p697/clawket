import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import type { Guest } from '../../mobile/src/web-access/guest';
import { retainLocalRows } from './continuity';
import type { Grant, Workspace } from './model';

const reasons: Record<string, string> = {
  catalog_changed: '正在同步对话，请稍后再试。',
  archive_unavailable: '暂时无法载入之前的记录，可按关键词查找。',
  history_changed: '会话记录已更新，请刷新后再查看。',
  request_ended: '原请求已失效，请核对待办。',
  main_unavailable: '已连接，但还没找到 OpenClaw 主对话。请重新检查。',
  approval_required: '请先在 OpenClaw 中批准这台电脑，再点连接。',
  in_use: '原应用正在使用这条对话，请先核对状态。',
  sign_in_required: '请先在这台电脑上登录 Agent，再回来连接。',
  project_required: '先选一个项目目录。',
  project_unavailable: '找不到这个项目，请在电脑上确认目录。',
  busy: '这条对话还在使用中，稍后再试。',
  unverified: '暂时无法确认连接归属，未启动第二个服务。',
  timeout: '连接超时，请检查电脑上的 Agent。',
  stopped: '服务已停止，请在电脑上恢复。',
  unsupported: '当前版本不支持此操作。',
  pairing_unavailable: '这条连接暂时不能生成配对码，请检查桌面服务。',
  update_required: '请先更新电脑上对应的 Agent 或连接服务。',
  web_expired: '连接码已失效。请在网页刷新连接码，然后重新粘贴。',
  web_busy: '同时连接的设备过多，请先移除不用的设备。',
  web_unavailable: '未能连上网页版，请检查网络后再试。',
  frame_too_large: '内容太大，请缩小图片或减少文字。',
};
export const reason = (code?: string) => reasons[code || ''] || '连接暂时不可用，请重新检查。';
let bearer = '';
let publicBuild = false;
export function disableLoopback() {
  publicBuild = true;
}
export class Failure extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(reason(code));
  }
}
// Bind once per React tree. Keeping the transport out of a mutable
// "active device" prevents a late request from crossing workspaces.
function bindGuest(guest: Guest): typeof api {
  return async function request<T = void>(op: string, params: Record<string, unknown> = {}): Promise<T> {
    const { status, data } = await guest.call(op, params);
    const result = data as { error?: string; local?: boolean } | undefined;
    if ((op === 'workspace' || op === 'refresh') && status === 200 && result?.local !== false) {
      guest.close();
      throw new Failure(401, 'disconnected');
    }
    if (status !== 200) throw new Failure(status, result?.error || 'unavailable');
    return data as T;
  };
}
export async function api<T = void>(op: string, params: Record<string, unknown> = {}): Promise<T> {
  if (publicBuild) throw new Failure(401, 'disconnected');
  const atStart = bearer;
  const res = await fetch('/api', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Clawket': '1',
      ...(bearer && { Authorization: 'Bearer ' + bearer }),
    },
    body: JSON.stringify({ op, ...params }),
    signal: AbortSignal.timeout(60000),
  });
  const data = await res.json();
  if (atStart !== bearer) throw new Failure(401, 'disconnected');
  if (res.status === 401) window.dispatchEvent(new Event('lost-access'));
  if (!res.ok) throw new Failure(res.status, data.error);
  return data;
}
export function useConnection(guest?: Guest) {
  const session = useRef(guest);
  const call = useMemo(() => (session.current ? bindGuest(session.current) : api), []);
  const [state, set] = useState<Workspace>();
  const [request, setRequest] = useState<Grant>();
  const [phase, phaseTo] = useState<'initial' | 'join' | 'denied' | 'pending' | 'ready'>('initial');
  const [offline, disconnect] = useState(false);
  const [tick, update] = useState(0);
  const [working, busy] = useState(false);
  const epoch = useRef(0);
  const current = useRef<Workspace | undefined>(undefined);
  const synced = useRef(0);
  const expires = useRef(0);
  const expiry = useRef<number | undefined>(undefined);
  const reading = useRef<Promise<Workspace> | undefined>(undefined);
  const queued = useRef<Promise<Workspace> | undefined>(undefined);
  const leave = useCallback(() => {
    epoch.current++;
    bearer = '';
    current.current = reading.current = queued.current = undefined;
    expires.current = 0;
    clearTimeout(expiry.current);
    set(undefined);
    setRequest(undefined);
    disconnect(false);
    phaseTo('denied');
    session.current?.close();
  }, []);
  const armExpiry = useCallback(
    (start: number, remaining?: number) => {
      if ((!bearer && !session.current) || remaining === undefined || !Number.isFinite(remaining)) return;
      expires.current = start + Math.min(1800000, remaining);
      clearTimeout(expiry.current);
      expiry.current = window.setTimeout(leave, Math.max(0, expires.current - Date.now()));
    },
    [leave],
  );
  const refresh = useCallback(
    (force = false): Promise<Workspace> => {
      const generation = epoch.current;
      const read = async () => {
        if (epoch.current !== generation) throw new Failure(401, 'disconnected');
        const start = Date.now();
        const fresh = await call<Workspace>(force ? 'refresh' : 'workspace');
        if (epoch.current !== generation) throw new Failure(401, 'disconnected');
        armExpiry(start, fresh.remainingMs);
        synced.current = Date.now();
        current.current = retainLocalRows(current.current, fresh);
        set(current.current);
        phaseTo('ready');
        disconnect(false);
        update((t) => t + 1);
        return fresh;
      };
      const begin = () => {
        if (epoch.current !== generation) throw new Failure(401, 'disconnected');
        queued.current = undefined;
        const pending = read().finally(() => {
          if (reading.current === pending) reading.current = undefined;
        });
        reading.current = pending;
        return pending;
      };
      if (!reading.current) return begin();
      if (!force) return queued.current ?? reading.current;
      return (queued.current ??= reading.current.then(begin, begin));
    },
    [armExpiry, call],
  );
  useEffect(() => {
    window.addEventListener('lost-access', leave);
    return () => {
      clearTimeout(expiry.current);
      window.removeEventListener('lost-access', leave);
    };
  }, [leave]);
  useEffect(() => {
    if (phase === 'join' || phase === 'denied') return;
    let alive = true,
      timer: number,
      polling = false;
    async function poll() {
      if (!alive || polling) return;
      polling = true;
      const start = Date.now();
      try {
        const { ready, version, remainingMs } = await call<{
          ready: boolean;
          version: number;
          remainingMs?: number;
        }>('status');
        if (!alive) return;
        armExpiry(start, remainingMs);
        if (ready && (version !== current.current?.version || Date.now() - synced.current > 9500)) {
          await refresh();
        }
        if (alive) disconnect(false);
      } catch (e) {
        if (!alive || (e instanceof Failure && e.status === 401)) return;
        if (e instanceof Failure && e.status === 403 && !current.current) {
          if (session.current) leave();
          else phaseTo('join');
        } else if (!(e instanceof Failure && e.code === 'catalog_changed')) {
          synced.current = 0;
          disconnect(true);
        }
      } finally {
        polling = false;
        if (alive) timer = window.setTimeout(poll, document.hidden ? 5500 : 1500);
      }
    }
    const wake = () => {
      if (document.hidden) return;
      if (expires.current && Date.now() >= expires.current) return leave();
      synced.current = 0;
      clearTimeout(timer);
      void poll();
    };
    document.addEventListener('visibilitychange', wake);
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [phase, refresh, leave, armExpiry, call]);
  async function join() {
    busy(true);
    try {
      const grant = await call<Grant & { token: string }>('request');
      bearer = grant.token;
      armExpiry(Date.now(), 90000);
      setRequest(grant);
      disconnect(false);
      phaseTo('pending');
    } catch {
      disconnect(true);
    } finally {
      busy(false);
    }
  }
  return {
    api: call,
    hosted: !!session.current,
    state,
    phase,
    request,
    working,
    join,
    offline,
    refresh,
    tick,
    leave,
  };
}
