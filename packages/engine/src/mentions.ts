import { pullRequestId, type Mentions } from '@clawket/inbox';
import { destinationOf, parse } from '@clawket/inbox/markdown';

interface Piece {
  type: string;
  url?: string;
  children?: readonly Piece[];
}

/** Nothing else in a text can point anywhere, and most texts have none of these. */
const POINTS = /\]\(|\]:|github\.com\//i;
/** Each file is looked for on the disk. */
const MOST = 60;

/** The files and pull requests a reply points to, with the parser that also draws it, so both see the same links. */
export function mentionsOf(markdown: string): Mentions {
  const files = new Map<string, boolean>();
  const prs = new Set<string>();
  const read = ({ children = [], type, url }: Piece): void => {
    const to = url !== undefined && (type === 'link' || type === 'image') ? destinationOf(url) : undefined;
    if (to?.kind === 'file' && (files.has(to.path) || files.size < MOST)) files.set(to.path, files.get(to.path) === true || type === 'image');
    const pr = to?.kind === 'web' ? pullRequestId(to.url) : undefined;
    if (pr) prs.add(pr);
    children.forEach(read);
  };
  if (POINTS.test(markdown)) read(parse(markdown) as Piece);
  return { files: [...files].map(([path, drawn]) => ({ path, drawn })), prs: [...prs] };
}
