import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Check, ChevronRight, Copy, FolderOpen, Images, Monitor, Play, X } from 'lucide-react';
import { AGENT_INSTALL_GUIDES } from '../../mobile/src/screens/Onboarding/install-guide';
import { sampleTask } from '../../mobile/src/screens/Onboarding/sample-task';
import config from '../../mobile/src/i18n/locales/zh-Hans/config.json';
import { Popup } from './elements';
import { Avatar } from './conversation';
import { names, type Agent, type Backend } from './model';
import { reason } from './client';
import { needsFolder, needsGatewaySetup } from './local-agents';
import { t } from './copy';

const demo = sampleTask((key) => (config as Record<string, string>)[key] ?? key);

// The sample can only advance through these local steps. Nothing here has
// a host, a connection ID, an editable prompt or access to the file system.
export function TryDemo() {
  const [step, show] = useState<'task' | 'approval' | 'done'>();
  const close = () => show(undefined);
  return (
    <>
      <button className="tryDemo" onClick={() => show('task')} aria-haspopup="dialog">
        <Play />
        {config['Try a demo']}
      </button>
      {step && (
        <Popup title={demo.title} close={close}>
          <div className="demoChat">
            {step === 'task' ? (
              <>
                <p id="demo-hint">{demo.hint}</p>
                <div className="demoDraft">
                  <span className="fill" id="demo-task">{demo.task}</span>
                  <button
                    autoFocus
                    className="primary send"
                    aria-label={demo.send}
                    aria-describedby="demo-task demo-hint"
                    onClick={() => show('approval')}
                  >
                    <ArrowUp />
                  </button>
                </div>
              </>
            ) : (
              <>
                <article className="mine arriving">
                  <div className="bubble">{demo.task}</div>
                </article>
                <div className="demoAnswer" id="demo-answer" role="status" key={step}>
                  {step === 'approval' ? <Images /> : <FolderOpen />}
                  {step === 'approval' ? demo.question : demo.result}
                </div>
                {step === 'approval' ? (
                  <div className="actions">
                    <button aria-describedby="demo-answer" onClick={close}>{t('Reject')}</button>
                    <button className="primary" aria-describedby="demo-answer" onClick={() => show('done')}>
                      {t('Allow')}
                    </button>
                  </div>
                ) : (
                  <button autoFocus className="primary wide" onClick={close}>
                    返回连接
                  </button>
                )}
              </>
            )}
          </div>
        </Popup>
      )}
    </>
  );
}

// Share the phone's reviewed installation targets. No shell commands run
// from the renderer, even when the user chooses the command line.
function InstallStep({ backend }: { backend: Backend }) {
  const guide = AGENT_INSTALL_GUIDES[backend];
  const mac = /^Mac/.test(navigator.platform);
  const desktop = (mac || (backend === 'claude-code' && /^Win/.test(navigator.platform))) && guide.desktopUrl;
  const url = desktop || guide.windowsGuideUrl;
  const value = url || guide.command;
  const details = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    details.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <div className="installStep" ref={details}>
      <p>
        {backend === 'openclaw'
          ? '在浏览器打开安装指南。已安装？请在 OpenClaw 完成本机设置，保持网关运行。'
          : desktop
            ? '在浏览器打开下载页。'
            : url
              ? '在浏览器打开安装指南，按说明完成设置。'
              : '在装有 Node.js 的电脑上打开终端，运行这条命令。'}
        {backend === 'claude-code' && '安装后，在本机终端登录 Claude Code。'}
        {backend === 'codex' && desktop && '安装后登录 ChatGPT 并打开 Codex。'}
        {!url && backend !== 'claude-code' && '然后登录 ' + names[backend] + '。'}
        {backend === 'deepseek-harness' && desktop && '安装后登录 DeepSeek Harness。'}
      </p>
      <CopySource value={value} label={url ? '官方网址' : '安装命令'} />
    </div>
  );
}

function CopySource({ value, label }: { value: string; label: '官方网址' | '安装命令' | '登录命令' | '检查命令' }) {
  const field = useRef<HTMLInputElement>(null);
  const [status, set] = useState<'copied' | 'manual'>();
  return (
    <>
      <div className="installSource">
        <input
          ref={field}
          aria-label={label}
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              set('copied');
            } catch {
              field.current?.select();
              set('manual');
            }
          }}
        >
          {status === 'copied' ? <Check /> : <Copy />}
          <span>{status === 'copied' ? '已复制' : label === '官方网址' ? '复制网址' : '复制命令'}</span>
        </button>
      </div>
      {status === 'manual' && <small role="status">请手动复制已选中的内容。</small>}
    </>
  );
}

export function InstallHelp({ missing }: { missing: Agent[] }) {
  const [which, choose] = useState<Backend>();
  return (
    <div className="installHelp">
      {missing.map((a) => (
        <div key={a.backend}>
          <button
            className="choice"
            aria-expanded={which === a.backend}
            onClick={() => choose(which === a.backend ? undefined : a.backend)}
          >
            <span aria-hidden="true">
              <Avatar agent={a} />
            </span>
            <span className="fill">{names[a.backend]}</span>
            <ChevronRight />
          </button>
          {which === a.backend && <InstallStep backend={a.backend} />}
        </div>
      ))}
    </div>
  );
}

export function ContinueSetup({ steps, busy, choose, review, dismiss }: {
  steps: Agent[];
  busy: boolean;
  choose(a: Agent): void;
  review(a?: Agent): void;
  dismiss(): void;
}) {
  const single = steps.length === 1 ? steps[0] : undefined;
  const pick = single && needsFolder(single) &&
    (!single.issue || single.issue === 'stopped' || single.issue === 'project_required');
  let label = '还有 ' + steps.length + ' 个 Agent 待连接';
  if (single) {
    const name = names[single.backend];
    if (pick) label = '为 Pi 选择文件夹';
    else if (needsGatewaySetup(single)) label = '检查 OpenClaw 网关';
    else if (single.issue === 'sign_in_required') label = name + ' 需要登录';
    else if (single.issue === 'approval_required') label = name + ' 需要批准';
    else label = '继续连接 ' + name;
  }
  return (
    <div className="continueSetup">
      <button disabled={busy} onClick={() => pick && single ? choose(single) : review(single)}>
        <span aria-hidden="true">{single ? <Avatar agent={single} /> : <Monitor />}</span>
        <span className="fill">{label}</span>
        <ChevronRight />
      </button>
      <button aria-label="关闭连接提示" onClick={dismiss}>
        <X />
      </button>
    </div>
  );
}

export function DeviceList({
  agents,
  initialGuide,
  group,
  batch,
  queue,
  issues,
  busy,
  start,
  together,
}: {
  agents: Agent[];
  initialGuide?: string;
  group: string[];
  batch: boolean;
  queue: string[];
  issues: ReadonlyMap<string, string>;
  busy: boolean;
  start(a: Agent): void;
  together(): void;
}) {
  const ready = agents.filter((a) => group.includes(a.id));
  const other = agents.filter((a) => !group.includes(a.id));
  const current = batch ? group.indexOf(queue[0]) : -1;
  const problemRow = useRef<HTMLButtonElement>(null);
  const guideStep = useRef<HTMLDivElement>(null);
  const guideButton = useRef<HTMLButtonElement>(null);
  const retrying = useRef(false);
  const [guide, showGuide] = useState<string | null | undefined>(initialGuide);
  // The parent opens its native dialog in a layout effect. A targeted
  // shortcut should land on the disclosure, even in a short window.
  useEffect(() => {
    const button = guideButton.current;
    if (!initialGuide || !button) return;
    button.focus({ preventScroll: true });
    // scrollIntoView(start) would also scroll the dialog header out of view.
    const list = button.closest('.connectionScroll');
    if (!list) return;
    const bounds = list.getBoundingClientRect();
    const top = button.getBoundingClientRect().top;
    const bottom = guideStep.current?.getBoundingClientRect().bottom ?? top;
    if (top < bounds.top + 8 || bottom > bounds.bottom - 8) list.scrollTop += top - bounds.top - 8;
  }, [initialGuide]);
  useLayoutEffect(() => {
    if (!guide) return;
    guideStep.current?.scrollIntoView({ block: 'nearest' });
    guideButton.current?.scrollIntoView({ block: 'nearest' });
  }, [guide]);
  const firstFailure = agents.find((a) => issues.has(a.id))?.id;
  useLayoutEffect(() => {
    if (busy) return;
    if (retrying.current) {
      retrying.current = false;
      // The disabled retry button loses focus. Return to this Agent's new
      // instructions unless the user already moved somewhere else.
      if (document.activeElement === document.body || document.activeElement?.tagName === 'DIALOG')
        guideButton.current?.focus();
    } else if (firstFailure) problemRow.current?.scrollIntoView({ block: 'nearest' });
  }, [busy, firstFailure]);
  function device(a: Agent) {
    const active = queue[0] === a.id;
    const waiting = !active && queue.includes(a.id);
    const index = group.indexOf(a.id);
    const checking = index >= 0 && index < current && !a.connected;
    const pick = needsFolder(a);
    const failed = issues.has(a.id);
    const issue = a.issue && a.issue !== 'stopped' ? a.issue : issues.get(a.id);
    const absent = a.reconnecting && !a.installed && issue === 'disconnected';
    const problem = issue && !absent && issue !== 'stopped' && !(pick && issue === 'project_required');
    const login = issue === 'sign_in_required';
    const gateway = needsGatewaySetup(a, issue);
    const help = gateway || (login && a.backend === 'claude-code' && a.installed && !a.machine && !a.remoteGroup);
    const expanded = help && (guide === a.id || (guide === undefined && firstFailure === a.id));
    let hint = problem ? reason(issue) : '';
    if (a.backend === 'openclaw' && issue === 'approval_required') hint = '请在 OpenClaw 中批准这台电脑';
    if (login) {
      if (a.backend === 'claude-code') hint = failed ? '仍需在本机终端登录' : '请先在本机终端登录';
      else if (gateway) hint = failed ? '仍需检查网关认证' : '本机网关需要认证';
      else if (a.backend === 'openclaw') hint = '请在原电脑上检查网关';
      else hint = '请先登录 ' + names[a.backend];
    }
    let action = '连接';
    if (active) action = '正在连接';
    else if (waiting) action = '等待连接';
    else if (checking) action = '确认中';
    else if (absent) action = '未检测到';
    else if (help) action = expanded ? '收起说明' : gateway ? '如何检查' : '如何登录';
    else if (login) action = a.backend === 'openclaw' ? '重试' : '登录后重试';
    else if (a.reconnecting) action = '重新连接';
    else if (problem) action = '重试';
    else if (a.connected) action = '打开';
    else if (pick) action = '选择文件夹';
    const row = (
      <button
        key={a.id}
        ref={guide === a.id ? guideButton : a.id === firstFailure ? problemRow : undefined}
        className="choice"
        aria-busy={active || waiting || undefined}
        aria-expanded={help ? expanded : undefined}
        disabled={busy || (!a.installed && !a.connected)}
        onClick={() => help ? showGuide(expanded ? null : a.id) : start(a)}
      >
        <span aria-hidden="true">
          <Avatar agent={a} />
        </span>
        <span className="fill">
          {names[a.backend]}
          {a.project ? ' · ' + a.project : ''}
          {hint && <small role={failed ? 'alert' : undefined}>{hint}</small>}
        </span>
        <span className="deviceActionLabel">
          {active && <span className="spin" aria-hidden="true" />}
          {a.connected && !problem && !a.reconnecting && !active && !waiting && <Check aria-label="已连接" />}
          {action}
        </span>
      </button>
    );
    if (!help) return row;
    return (
      <Fragment key={a.id}>
        {row}
        {expanded && (
          <div ref={guideStep} className="installStep">
            {gateway ? (
              <>
                <p>在 OpenClaw 中确认本机网关已启用认证。若终端能识别 openclaw，可用下方命令查看状态。</p>
                <CopySource value="openclaw gateway status" label="检查命令" />
              </>
            ) : (
              <>
                <p>Claude 桌面版和 Claude Code 分开登录。若终端能识别 claude，请运行下方命令。</p>
                <CopySource value="claude auth login" label="登录命令" />
              </>
            )}
            <button
              className="secondary loginAgain"
              disabled={busy}
              onClick={() => {
                retrying.current = true;
                showGuide(a.id);
                start(a);
              }}
            >
              {gateway ? '检查后重试' : '登录后重试'}
            </button>
          </div>
        )}
      </Fragment>
    );
  }
  return (
    <div className="localDevices">
      {!!ready.length && (
        <div className="readyAgents" role="group" aria-label="可直接连接">
          {ready.map(device)}
          {group.length > 1 && (
            <button className="primary wide" aria-live="polite" disabled={busy} onClick={together}>
              {current >= 0 ? (
                <>
                  <span className="spin" aria-hidden="true" />
                  正在连接 {current + 1} / {group.length}
                </>
              ) : (
                '一起连接这 ' + group.length + ' 个 Agent'
              )}
            </button>
          )}
        </div>
      )}
      {!!other.length && <div className="manualAgents">{other.map(device)}</div>}
    </div>
  );
}
