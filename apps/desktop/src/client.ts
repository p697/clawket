import { useEffect, useState, useCallback, useRef } from 'react';
import type { Grant, Workspace } from './model';

const reasons: Record<string, string> = {
  history_changed: '会话记录已更新，请刷新后再查看。',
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
  frame_too_large: '内容太大，请缩小图片或减少文字。',
};
export const reason = (code?: string) => reasons[code || ''] || '连接暂时不可用，请重新检查。';
let bearer = '';
export class Failure extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(reason(code));
  }
}
export async function api<T = void>(op: string, params: Record<string, unknown> = {}): Promise<T> {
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
  if (res.status === 401) window.dispatchEvent(new Event('lost-access'));
  if (!res.ok) throw new Failure(res.status, data.error);
  return data;
}
export function useConnection() {
  const [state, set] = useState<Workspace>();
  const [request, setRequest] = useState<Grant>();
  const [phase, phaseTo] = useState<'initial' | 'join' | 'denied' | 'pending' | 'ready'>('initial');
  const [offline, disconnect] = useState(false);
  const [tick, update] = useState(0);
  const [working, busy] = useState(false);
  const serial = useRef(0);
  const refresh = useCallback(async (force = false) => {
    const seq = ++serial.current;
    const fresh = await api<Workspace>(force ? 'refresh' : 'workspace');
    if (seq === serial.current) {
      set(fresh);
      phaseTo('ready');
      disconnect(false);
      update((t) => t + 1);
    }
    return fresh;
  }, []);
  function leave() {
    serial.current++;
    bearer = '';
    set(undefined);
    setRequest(undefined);
    disconnect(false);
    phaseTo('denied');
  }
  useEffect(() => {
    window.addEventListener('lost-access', leave);
    return () => window.removeEventListener('lost-access', leave);
  }, []);
  useEffect(() => {
    if (phase === 'join' || phase === 'denied') return;
    let alive = true,
      timer: number;
    let last = 0;
    async function poll() {
      try {
        const { ready, version } = await api<{ ready: boolean; version: number }>('status');
        if (!alive) return;
        if (ready && (version !== state?.version || Date.now() - last > 9500)) {
          await refresh();
          last = Date.now();
        }
        if (alive) disconnect(false);
      } catch (e) {
        if (e instanceof Failure && e.status === 401) return;
        if (alive && e instanceof Failure && e.status === 403) phaseTo('join');
        else if (alive) disconnect(true);
      } finally {
        if (alive) timer = window.setTimeout(poll, document.hidden ? 5500 : 1500);
      }
    }
    last = state ? Date.now() : 0;
    const wake = () => {
      if (!document.hidden) last = 0;
    };
    document.addEventListener('visibilitychange', wake);
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [phase, state?.version, refresh]);
  async function join() {
    busy(true);
    try {
      const grant = await api<Grant & { token: string }>('request');
      bearer = grant.token;
      setRequest(grant);
      disconnect(false);
      phaseTo('pending');
    } catch {
      disconnect(true);
    } finally {
      busy(false);
    }
  }
  return { state, phase, request, working, join, offline, refresh, tick, leave };
}
