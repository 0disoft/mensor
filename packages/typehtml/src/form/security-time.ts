export function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`invalid ${name}`);
  return value;
}

export function clock(now: () => number): number {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('invalid security clock');
  return value;
}
