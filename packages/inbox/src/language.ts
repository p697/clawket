// Regions whose Chinese uses the Traditional script.
const TRADITIONAL_CHINESE_REGIONS = new Set(['tw', 'hk', 'mo']);
// Lusophone regions that read European Portuguese; every other `pt` tag is Brazilian.
const EUROPEAN_PORTUGUESE_REGIONS = new Set(['pt', 'ao', 'cv', 'gw', 'mo', 'mz', 'st', 'tl']);
// Spanish-speaking regions of the Americas; every other `es` tag is Spain Spanish.
const LATIN_AMERICAN_SPANISH_REGIONS = new Set(
  '419 ar bo br bz cl co cr cu do ec gt hn mx ni pa pe pr py sv us uy ve'.split(' '),
);

/** The language of ours closest to what a device or a browser asks for. English when there is none. */
export function closestLanguage<L extends string>(tag: string | null | undefined, ours: readonly L[]): L | 'en' {
  const parts = (tag ?? '').trim().toLowerCase().split(/[-_]/).filter(Boolean);
  const [language, ...subtags] = parts;
  const known = (code: string | undefined) => ours.find((entry) => entry.toLowerCase() === code);
  const among = (regions: ReadonlySet<string>) => subtags.some((part) => regions.has(part));
  if (language === 'zh') {
    const traditional = subtags.includes('hant') || among(TRADITIONAL_CHINESE_REGIONS);
    return known(traditional ? 'zh-hant' : 'zh-hans') ?? 'en';
  }
  const exact = known(parts.join('-'));
  if (exact) return exact;
  if (language === 'pt') return known(among(EUROPEAN_PORTUGUESE_REGIONS) ? 'pt-pt' : 'pt-br') ?? 'en';
  if (language === 'es') return known(among(LATIN_AMERICAN_SPANISH_REGIONS) ? 'es-419' : 'es') ?? 'en';
  return known(language) ?? 'en';
}
