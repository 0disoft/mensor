export const ACTION_FIELD = '_bc_action';

/** Resolve an exact selector, defaulting only to the declared primary on its own path. */
export function selectFormAction<T>(actions: ReadonlyMap<string, T>, primaryActionId: string, token: string | null,
  path: string, pathOf: (action: T) => string,
): T | undefined {
  const selected = actions.get(token ?? primaryActionId);
  if (selected !== undefined && pathOf(selected) === path) return selected;
}
