import type { Room } from './room';
import { sha256, toBase64Url, utf8 } from './text';

/**
 * The object of a room. Cloudflare's own metrics keep the name of every object and nobody can turn
 * them off, so the name is a hash. It leads from a room to its object and never back.
 */
export async function roomObject(rooms: DurableObjectNamespace<Room>, room: string): Promise<DurableObjectStub<Room>> {
  return rooms.getByName(toBase64Url(await sha256(utf8(`room|${room}`))));
}
