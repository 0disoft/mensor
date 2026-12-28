/** All profiles accept flat, wire and selected canonical declarations.
 * Replay scope is narrower than declaration support. verify/1 uses v2 implicitly. */
export const comparisonProfiles = {
  v1: { format: 'typehtml-form-diff/1', minVerify: null, replay: 'none', counts: false, cacheable: false },
  v2: { format: 'typehtml-form-diff/2', minVerify: 1, replay: 'none', counts: false, cacheable: true },
  v3: { format: 'typehtml-form-diff/3', minVerify: 2, replay: 'none', counts: true, cacheable: true },
  v4: { format: 'typehtml-form-diff/4', minVerify: 2, replay: 'transport', counts: false, cacheable: false },
  v5: { format: 'typehtml-form-diff/5', minVerify: 3, replay: 'strict', counts: false, cacheable: true },
  v6: { format: 'typehtml-form-diff/6', minVerify: 4, replay: 'strict-with-canonical-urlencoded', counts: false, cacheable: true },
  v7: { format: 'typehtml-form-diff/7', minVerify: 4, replay: 'strict-with-canonical-multipart', counts: false, cacheable: true },
} as const;

export type ComparisonProfile = keyof typeof comparisonProfiles;

export function isComparisonProfile(value: unknown): value is ComparisonProfile {
  return typeof value === 'string' && Object.hasOwn(comparisonProfiles, value);
}

export const comparisonNames = Object.keys(comparisonProfiles).filter(isComparisonProfile);

export function supportsVerifyProfile(value: unknown, version: number): value is Exclude<ComparisonProfile, 'v1'> {
  if (!isComparisonProfile(value)) return false;
  const minimum = comparisonProfiles[value].minVerify;
  return minimum !== null && version >= minimum;
}

type ProfilesMatching<Rule> = {
  [Name in ComparisonProfile]: typeof comparisonProfiles[Name] extends Rule ? Name : never
}[ComparisonProfile];

export type NativeComparisonProfile = ProfilesMatching<{ minVerify: 1 | 2 | 3 }>;

export function cacheableComparison(profile: ComparisonProfile): profile is ProfilesMatching<{ cacheable: true }> {
  return comparisonProfiles[profile].cacheable;
}
