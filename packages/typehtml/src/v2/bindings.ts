import type { EditSession, EditState } from './session.ts';
import { controlName, type Address, type Issue } from './address.ts';

export function selectEdit<T>(session: EditSession, select: (state: EditState) => T) {
  const getSnapshot = () => select(session.getSnapshot());
  function subscribe(notify: () => void) {
    let last = getSnapshot();
    return session.subscribe(() => {
      const value = getSnapshot();
      if (!Object.is(last, value)) {
        last = value;
        notify();
      }
    });
  }
  return { subscribe, getSnapshot };
}
export function issueMessages(catalog: Readonly<Record<string, string | ((issue: Issue) => string)>>) {
  return (issue: Issue) => {
    const entry = Object.hasOwn(catalog, issue.code) ? catalog[issue.code] : undefined;
    return typeof entry === 'function' ? entry(issue) : (entry ?? issue.code);
  };
}
export function bindIssues(issues: readonly Issue[], message: (issue: Issue) => string, idPrefix: string) {
  if (!idPrefix || /\s/.test(idPrefix)) throw new TypeError('invalid id prefix');
  const list = issues.map((issue, i) => ({
    issue,
    message: message(issue),
    id: idPrefix + '-' + i,
    name: controlName(issue.address),
  }));
  function at(address: Address, descendants = false) {
    const key = controlName(address);
    const errors = list.filter(
      (e) => e.name === key || (descendants && (!key || e.name.startsWith(key + '.') || e.name.startsWith(key + '{'))),
    );
    return {
      errors,
      props: errors.length
        ? { 'aria-invalid': 'true' as const, 'aria-describedby': errors.map((e) => e.id).join(' ') }
        : {},
    };
  }
  return { list, at };
}
