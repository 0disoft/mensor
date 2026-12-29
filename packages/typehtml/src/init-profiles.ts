type Feature = 'verify' | 'verification-plan' | 'scenarios' | 'browser';

const profiles = {
  plain: [],
  rich: ['verify', 'scenarios', 'browser'],
  contract: ['verify', 'verification-plan', 'browser'],
  v2: ['verify'],
  v3: ['verify'],
} satisfies Record<string, Feature[]>;

export type StarterProfile = keyof typeof profiles;
export const profileNames = Object.keys(profiles);

export function isStarterProfile(value: unknown): value is StarterProfile {
  return typeof value === 'string' && Object.hasOwn(profiles, value);
}

export function profilesFor(feature: Feature) {
  const supports = (name: StarterProfile) => {
    const enabled: readonly Feature[] = profiles[name];
    return enabled.includes(feature);
  };
  return profileNames.filter(isStarterProfile).filter(supports);
}

export function requireFeature(profile: StarterProfile, feature: Feature) {
  const allowed = profilesFor(feature);
  if (!allowed.includes(profile)) {
    throw new TypeError('--with-' + feature + ' requires --profile ' + allowed.join(' or '));
  }
}
