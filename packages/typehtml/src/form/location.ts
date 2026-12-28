/** Dot-segment normalization must not turn a redirect into a network-path reference. */
export function successLocation(success: Readonly<{ location: string }>, origin: string): string {
  if (success === null || typeof success !== 'object' || typeof success.location !== 'string') throw new TypeError('success must return a location');
  const location = success.location;
  const target = new URL(location, origin);
  const normalized = target.pathname + target.search + target.hash;
  if (target.origin !== origin || !location.startsWith('/') || location.startsWith('//') || normalized.startsWith('//') || /[\r\n\\]/.test(location)) {
    throw new TypeError('success location must be a same-origin absolute path');
  }
  return normalized;
}
