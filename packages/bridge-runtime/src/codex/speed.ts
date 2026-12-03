/** Native catalog IDs are authoritative; never infer support from model names. */
export function fastServiceTier(model: any): string | undefined {
  if (Array.isArray(model?.serviceTiers)) {
    return model.serviceTiers.find((tier: any) => typeof tier?.id === 'string' && tier.id !== 'ultrafast'
      && (isFastServiceTier(tier.id) || (typeof tier.name === 'string' && /^(fast|priority)$/i.test(tier.name.trim()))))?.id;
  }
  return Array.isArray(model?.additionalSpeedTiers)
    ? model.additionalSpeedTiers.find(isFastServiceTier) : undefined;
}

export function supportsUltrafast(model: any): boolean {
  if (Array.isArray(model?.serviceTiers)) return model.serviceTiers.some((tier: any) => tier?.id === 'ultrafast');
  return model?.serviceTiers == null && Array.isArray(model?.additionalSpeedTiers) && model.additionalSpeedTiers.includes('ultrafast');
}

export function isFastServiceTier(tier: unknown): boolean {
  return tier === 'fast' || tier === 'priority';
}

export function hasServiceTier(value: any): value is { serviceTier: string | null } {
  return value != null && Object.hasOwn(value, 'serviceTier')
    && (value.serviceTier === null || typeof value.serviceTier === 'string');
}
