import { inferOpenClawAgentId, Refused, type Choice, type Picker } from '@clawket/inbox';
import { isJson, type Json } from '../store/files';
import { refusal } from './letters';
import { assistantOf, patchOf, pickerOf, usualOf, type Catalog } from './models';
import { list } from './read';
import { GatewayError, type Wire } from './wire';

interface ChoicesParts {
  wire: Pick<Wire, 'has' | 'request'>;
  /** The conversations as they were listed last. A choice changes the one it is for. */
  rows(): Map<string, Json>;
  usualPerson(): string;
}

/** Which models an assistant has, and what a conversation answers with. */
export class Choices {
  private readonly catalogs = new Map<string, Catalog>();

  constructor(private readonly parts: ChoicesParts) {}

  /** Another Gateway may answer now. */
  reset(): void {
    this.catalogs.clear();
  }

  async read(session: string | undefined, open: boolean): Promise<Picker> {
    const person = this.personOf(session);
    if (open) await Promise.all([this.load(person), session && this.look(session)]);
    const catalog = this.catalogs.get(person);
    const rows = this.parts.rows();
    return catalog ? pickerOf(catalog, session ? rows.get(session) : undefined, rows.values()) : { models: [], now: { speed: 'standard' } };
  }

  /** For the next message. `isNew`: it has no choice of its own yet. */
  async choose(session: string, choice: Choice, isNew = false): Promise<void> {
    const { model } = choice;
    const person = this.personOf(session);
    let usual: string | undefined;
    if (model !== undefined) {
      const catalog = this.catalogs.get(person) ?? await this.load(person).catch((error: unknown) => {
        // Nothing has been changed yet.
        throw refusal(error) ?? new Refused({ say: 'error.other' });
      });
      usual = usualOf(catalog);
    }
    const patch = patchOf(choice, usual, isNew ? {} : this.parts.rows().get(session));
    if (Object.keys(patch).length === 0) return;
    try {
      await this.parts.wire.request('sessions.patch', { key: session, ...patch });
    } catch (error) {
      if (!(error instanceof GatewayError) || error.code === 'UNAVAILABLE') throw refusal(error) ?? error;
      throw new Refused({ say: model !== undefined ? 'error.modelGone' : choice.level ? 'error.level' : 'error.unsupported' });
    }
    // It holds, even if the Gateway does not say so now.
    await this.look(session).catch(() => {});
  }

  private personOf(session: string | undefined): string {
    const usual = this.parts.usualPerson();
    return session ? inferOpenClawAgentId(session, usual) : usual;
  }

  private async load(person: string): Promise<Catalog> {
    const { wire } = this.parts;
    const models = wire.request('models.list', { agentId: person }).catch((error: unknown) => {
      // An older Gateway has one list for all assistants.
      if (error instanceof GatewayError && error.code === 'INVALID_REQUEST') return wire.request('models.list');
      throw error;
    });
    const [answer, agents] = await Promise.all([models, wire.request('agents.list')]);
    const catalog = { models: list(answer.models).filter(isJson), assistant: assistantOf(agents, person) };
    this.catalogs.set(person, catalog);
    return catalog;
  }

  /** The conversation as it stands now, which the last list does not know yet. */
  private async look(session: string): Promise<void> {
    const { wire } = this.parts;
    const isOld = !wire.has('sessions.describe');
    const answer = await (isOld ? wire.request('sessions.list') : wire.request('sessions.describe', { key: session }));
    const row = isOld ? list(answer.sessions).filter(isJson).find(({ key }) => key === session) : answer.session;
    const rows = this.parts.rows();
    if (isJson(row)) rows.set(session, { ...rows.get(session), ...row });
  }
}
