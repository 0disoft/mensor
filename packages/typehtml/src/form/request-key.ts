export function isValidRequestKey(value: string): boolean {
  return /^[A-Za-z0-9_-]{16,128}$/.test(value);
}
