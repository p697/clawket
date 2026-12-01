import type { AgentProfileOperations } from '@clawket/agent-protocol';

/**
 * What a native profile offers beyond the shared reads. Undeclared profiles keep
 * the full Codex surface (skill switches and an account quota), so only an
 * adapter that positively lacks one opts out; screens never branch on a backend.
 */
export type ProfileTraits = Readonly<{
  /** Skills can be turned on and off from the phone. */
  skillToggles: boolean;
  /** The account reports a plan and quota windows. */
  quota: boolean;
  /** How a chat names an installed skill; Codex references it as `$name`. */
  skillInvocation: (name: string) => string;
}>;

const FULL: ProfileTraits = Object.freeze({ skillToggles: true, quota: true, skillInvocation: (name: string) => `$${name}` });
const declared = new WeakMap<AgentProfileOperations, ProfileTraits>();

export function declareProfileTraits(profile: AgentProfileOperations, traits: ProfileTraits): AgentProfileOperations {
  declared.set(profile, Object.freeze({ ...traits }));
  return profile;
}

export function profileTraits(profile: AgentProfileOperations | undefined): ProfileTraits {
  return (profile && declared.get(profile)) ?? FULL;
}
