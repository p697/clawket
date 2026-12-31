import { itemKey, splitInner, type FromHost, type LinkRef, type Open, type Pic } from '@clawket/inbox';
import type { IncomingShare } from '../services/incoming-share';

type Send = (message: FromHost) => void;
/** `wait`: it is not known yet, or nothing can be opened at this moment. */
export type Way = 'page' | 'wait' | (() => void);

/**
 * The app owns pending openings, not the WebView. Only a painted, uncovered page can receive one, or one that
 * starts with a conversation as its first frame.
 * An invitation remains in memory until acknowledged. Never write it to the page cache or analytics.
 */
export class OpenQueue {
  private readonly items: Open[] = [];
  private readonly shares = new Set<string>();
  private readonly accepted = new Set<string>();
  private links?: readonly LinkRef[];
  private attachments?: (files: IncomingShare['files']) => Promise<Pic[]>;
  private readonly notices: { room: string; key?: string; draft?: string }[] = [];
  private delivered?: Send;
  private ready?: Send;
  /** A page whose own sheet is open. */
  private beneath?: Send;
  private home = false;
  private shareVisible = false;
  private route: (open: Open) => Way = () => 'page';
  private resting = false;

  constructor(private changed: () => void) {}

  push = (open: Open) => {
    if (open.do === 'share') {
      if (this.shares.has(open.id)) return;
      this.shares.add(open.id);
    }
    if (open.do === 'pair' && this.items.some(row => row.do === 'pair' && row.link === open.link)) return;
    this.items.push(open);
    this.changed();
    this.flush();
  };

  setLinks(links: readonly LinkRef[], importShare?: (files: IncomingShare['files']) => Promise<Pic[]>) {
    const changed = !this.links || this.links.length !== links.length || this.attachments !== importShare ||
      this.links.some((link, i) => link.id !== links[i]?.id || link.room !== links[i]?.room);
    this.links = links;
    this.attachments = importShare;
    for (const entry of this.notices.splice(0)) this.notice(entry);
    if (changed) this.changed();
  }

  link(id: string) { return this.links?.find(row => row.id === id); }
  get computers() { return this.links; }
  get linked() { return !!this.links?.length; }
  get mayOfferShare() { return (!!this.ready || this.resting) && !this.pending; }
  get shareTarget() { return this.linked && this.attachments ? this.share : undefined; }

  notice(event: { room: string; key?: string; draft?: string }) {
    if (!this.links) {
      if (this.notices.length < 16) this.notices.push(event);
      return;
    }
    const source = this.links.find(link => link.room === event.room);
    if (!source) return;
    if (!event.key || !splitInner(event.key)) return this.push({ do: 'home' });
    this.push({ do: 'conv', key: itemKey(source.id, event.key), ...(event.draft && { draft: event.draft }) });
  }

  readonly share = async (share: IncomingShare) => {
    if (!this.attachments || !this.linked) throw new Error('share_unavailable');
    const pics = await this.attachments(share.files);
    if (!this.linked) throw new Error('share_unavailable');
    this.push({ do: 'share', id: share.id, text: share.text, pics });
  };

  get pending() { return this.items.length > 0; }
  get first() { return this.items[0]; }
  get waitingForShare() { return this.shareVisible; }
  get atRest() { return (this.home || this.resting) && !this.pending && !this.shareVisible; }

  /** The next one is for the page, which may not have been made yet. */
  get wantsPage() { return !!this.first && !this.shareVisible && this.route(this.first) === 'page'; }

  /** What the shell opens itself, and whether its own home is on screen with nothing above it. */
  shell(route: (open: Open) => Way, resting: boolean) {
    this.route = route;
    if (this.resting !== resting) {
      this.resting = resting;
      this.changed();
    }
    this.flush();
  }

  showShare = (visible: boolean) => {
    if (this.shareVisible === visible) return;
    this.shareVisible = visible;
    this.changed();
    if (!visible) this.flush();
  };

  page(send: Send, visible: boolean, home: boolean, hasSheet = false) {
    const previouslyReady = !!this.ready;
    const isReady = visible && !hasSheet;
    const atHome = isReady && home;
    this.ready = isReady ? send : undefined;
    this.beneath = visible && hasSheet ? send : undefined;
    if (this.home !== atHome || previouslyReady !== isReady) {
      this.home = atHome;
      this.changed();
    }
    this.flush();
  }

  /**
   * The conversation a page is to start with. A page says hello until it is answered, so it may ask again. Anything
   * else needs a page that already listens.
   */
  claim(send: Send): Open | undefined {
    const { first } = this;
    if (first?.do !== 'conv' || this.shareVisible || (this.delivered && this.delivered !== send) || this.route(first) !== 'page') return;
    this.delivered = send;
    return first;
  }

  detach(send: Send) {
    if (this.delivered === send) this.delivered = undefined;
    if (this.ready === send || this.beneath === send) this.page(send, false, false);
  }

  opened(send: Send) {
    if (this.delivered !== send) return;
    this.delivered = undefined;
    this.items.shift();
    this.changed();
    this.flush();
  }

  done(id: string) {
    if (!this.shares.delete(id)) return false;
    this.accepted.add(id);
    return true;
  }

  /** A draft is not a receipt from the computer. Never consume incoming files on 'opened' or 'share/done'. */
  sent(id: string) { return this.accepted.delete(id); }

  private flush() {
    if (this.delivered || this.shareVisible) return;
    for (let way; this.first && (way = this.route(this.first)) !== 'page';) {
      if (way === 'wait') return;
      this.items.shift();
      this.changed();
      way();
    }
    const { first } = this;
    // Without a computer the page starts with its sheet for linking one, which an invitation would wait behind for ever.
    const page = this.ready ?? (first?.do === 'pair' && !this.linked ? this.beneath : undefined);
    if (!page || !first) return;
    this.delivered = page;
    page({ t: 'open', open: first });
  }
}
