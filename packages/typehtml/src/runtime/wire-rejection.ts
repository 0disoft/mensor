// Track attribution without changing public WireError or InputIssue fields.
const fields = new WeakMap<object, string>();

export function recordRejectedField<T extends object>(rejection: T, field: string): T {
  fields.set(rejection, field);
  return rejection;
}

export function rejectedField(rejection: object): string | undefined {
  return fields.get(rejection);
}
