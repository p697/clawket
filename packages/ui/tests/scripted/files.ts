import { type Bytes, Refused } from '@clawket/inbox';

const draw = (ground: string, ink: string, shape: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${ground}"/>${shape.replaceAll('$', ink)}</svg>`;

const PICTURES: Record<string, string> = {
  cafe: draw('#2F5D50', '#F3E9D2', '<path d="M24 38h44v18a20 20 0 01-20 20h-4a20 20 0 01-20-20z" fill="$"/><path d="M68 42h4a9 9 0 010 18h-5" fill="none" stroke="$" stroke-width="6"/><path d="M38 20q6 6 0 12M52 20q6 6 0 12" fill="none" stroke="$" stroke-width="5" stroke-linecap="round"/>'),
  trip: draw('#E9B44C', '#5B3A1E', '<circle cx="50" cy="42" r="14" fill="#fff"/><path d="M0 70q25-18 50 0t50 0v30H0z" fill="$"/>'),
  bird: draw('#CFE3EE', '#2B4A5E', '<path d="M22 58q18-32 44-20l14-4-8 13q0 26-28 27-12 0-22-16z" fill="$"/><circle cx="63" cy="44" r="3" fill="#fff"/>'),
  aide: draw('#F2D7C6', '#8C4A33', '<circle cx="50" cy="54" r="24" fill="$"/><path d="M32 40l4-18 14 12 14-12 4 18z" fill="$"/><circle cx="42" cy="54" r="3" fill="#fff"/><circle cx="58" cy="54" r="3" fill="#fff"/>'),
};

/** The invented pictures by their ref, which is `pic/` and a name. */
export async function bytesOf(ref: string): Promise<Bytes> {
  const picture = PICTURES[ref.replace('pic/', '')];
  if (!picture) throw new Refused({ say: 'file.gone' });
  const data = new TextEncoder().encode(picture);
  return { data, mime: 'image/svg+xml', size: data.length };
}
