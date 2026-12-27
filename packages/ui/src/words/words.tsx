import { blocks, type Blocks, completeLive, destinationOf, parse } from '@clawket/inbox/markdown';
import { Fragment, memo, type ReactNode, useMemo, useRef } from 'react';
import { useChatHost, useCopy } from '../conversation/context';
import { LocalLink } from '../files/files';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';

type Node = ReturnType<typeof parse>['children'][number];

/** The only links that leave this page are the ones the reader taps. */
export function Address({ url, children }: { url: string; children: ReactNode }) {
  const host = useChatHost();
  const to = destinationOf(url);
  if (!to) return <>{children}</>;
  if (to.kind === 'file') return <LocalLink path={to.path}>{children}</LocalLink>;
  return (
    <button type="button" className="address" role="link" title={to.url} onClick={() => host.send({ t: 'open', url: to.url })}>
      {children}
    </button>
  );
}

function Code({ text, lang }: { text: string; lang?: string | null }) {
  const copy = useCopy();
  return (
    <div className="codeBox" dir="ltr">
      <div className="codeTop">
        <span>{lang}</span>
        <button className="ib" aria-label={t('words.copyCode')} onClick={() => copy(text)}><Icon name="copy" size={16} /></button>
      </div>
      <pre><code>{text}</code></pre>
    </div>
  );
}

function Grid({ node }: { node: Extract<Node, { type: 'table' }> }) {
  const copy = useCopy();
  const table = useRef<HTMLTableElement>(null);
  const rows = node.children.map((row, at) => {
    const Cell = at === 0 ? 'th' : 'td';
    const width = Math.max(row.children.length, node.align?.length ?? 0);
    return (
      <tr key={at}>
        {Array.from({ length: width }, (_, i) => (
          <Cell key={i} dir="auto" data-align={node.align?.[i] ?? undefined}>
            {draw(row.children[i]?.children ?? [])}
          </Cell>
        ))}
      </tr>
    );
  });
  return (
    <div className="gridFrame">
      <div className="gridScroll" tabIndex={0}>
        <table ref={table}><thead>{rows[0]}</thead><tbody>{rows.slice(1)}</tbody></table>
      </div>
      <button className="ib" aria-label={t('words.copyTable')} onClick={() => copy(table.current?.innerText ?? '')}>
        <Icon name="copy" size={16} />
      </button>
    </div>
  );
}

function draw(nodes: Node[]): ReactNode {
  return nodes.map((node, i) => <Fragment key={i}>{element(node)}</Fragment>);
}

/** Render the settled Markdown tree. No source markup, attributes or arbitrary tag names ever become DOM. */
function element(node: Node): ReactNode {
  const children = () => 'children' in node && draw(node.children);
  switch (node.type) {
    case 'paragraph': return <p dir="auto">{children()}</p>;
    case 'text': case 'html': return node.value;
    case 'strong': return <strong>{children()}</strong>;
    case 'emphasis': {
      const tag = node.data && 'hName' in node.data && node.data.hName;
      switch (tag) {
        case 'kbd': return <kbd>{children()}</kbd>;
        case 'u': return <u>{children()}</u>;
        case 'sub': return <sub>{children()}</sub>;
        case 'sup': return <sup>{children()}</sup>;
        case 'mark': return <mark>{children()}</mark>;
        case 'small': return <small>{children()}</small>;
        default: return <em>{children()}</em>;
      }
    }
    case 'delete': return <del>{children()}</del>;
    case 'break': return <br />;
    case 'thematicBreak': return <hr />;
    case 'inlineCode': return <code dir="ltr">{node.value}</code>;
    case 'code': return <Code text={node.value} lang={node.lang} />;
    case 'link': return <Address url={node.url}>{children()}</Address>;
    case 'image': {
      const to = destinationOf(node.url);
      const alt = node.alt || t('files.file');
      return to?.kind === 'file' ? <LocalLink path={to.path} picture>{alt}</LocalLink> : alt;
    }
    case 'heading': {
      const Tag = (['h2', 'h3', 'h4', 'h5', 'h6'] as const)[node.depth - 1] ?? 'h6';
      return <Tag dir="auto">{children()}</Tag>;
    }
    case 'blockquote': return <blockquote>{children()}</blockquote>;
    case 'list': return node.ordered ? <ol start={node.start ?? 1}>{children()}</ol> : <ul>{children()}</ul>;
    case 'listItem': return (
      <li dir="auto">
        {node.checked != null && <span className="tick">{node.checked ? '☑ ' : '☐ '}</span>}
        {children()}
      </li>
    );
    case 'table': return <Grid node={node} />;
    case 'footnoteReference': return <sup>{node.label ?? node.identifier}</sup>;
    case 'footnoteDefinition': return (
      <aside><sup>{t('words.footnote')} {node.label ?? node.identifier}</sup> {children()}</aside>
    );
    default: return 'value' in node ? String(node.value) : children();
  }
}

const Part = memo(function Part({ text, live, language }: { text: string; live: boolean; language: string }) {
  // A broken block should not prevent replying or stop the rest of the client's conversations from opening.
  try {
    return <>{draw(parse(text, { picture: t('files.file'), live }).children)}</>;
  } catch {
    return <p dir="auto" lang={language} className="literal">{text}</p>;
  }
});

export function Words({ text, live = false }: { text: string; live?: boolean }) {
  const { language } = useChatHost();
  const last = useRef<Blocks>(undefined);
  const parts = useMemo(() => {
    if (!live) return [text];
    try {
      last.current = blocks(completeLive(text), last.current);
      return last.current.parts;
    } catch {
      return [text];
    }
  }, [text, live]);
  return <div className="words" dir="auto">{parts.map((part, i) => <Part key={i} text={part} live={live} language={language} />)}</div>;
}
