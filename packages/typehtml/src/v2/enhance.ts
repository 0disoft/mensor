import { createSubmissionTask, type SubmissionTaskOptions } from '../form/submission.ts';
import { submitDetailed, submit, controlName, type Target, type Result } from './client.ts';
import type { Issue } from './decode.ts';

type Detailed = Awaited<ReturnType<typeof submitDetailed>>;
class DetailedFailure extends Error {
  constructor(readonly result: Detailed) {
    super(result.kind);
  }
}
export interface Enhancement extends SubmissionTaskOptions<Result> {
  errors?: { container: HTMLElement; message: (issue: Issue) => string; focus?: 'summary' | 'first' | 'none' };
  actions: readonly Target[];
  send?: (request: Request) => Promise<Response>;
  onInvalid?: (issues: readonly Issue[], result: Extract<Result, { status: 'invalid' }>) => void;
  onSuccess?: (result: Extract<Result, { status: 'success' }>) => void;
  onConflict?: (result: Extract<Detailed, { kind: 'conflict' }>) => void;
  onRateLimited?: (result: Extract<Detailed, { kind: 'rate-limited' }>) => void;
  onTransportError?: (result: Extract<Detailed, { kind: 'transport-error' }>) => void;
  onError?: (error: unknown) => void;
}
// Index row membership and repeated values once per snapshot, in first-seen order.
function feedbackIndex(data: FormData) {
  const fields = new Map<string, FormDataEntryValue[]>();
  const groups = new Map<string, string[]>();
  for (const [key, value] of data) {
    const values = fields.get(key);
    if (values) {
      values.push(value);
      continue;
    }
    fields.set(key, [value]);
    for (const match of key.matchAll(/\{|\}\./g)) {
      const prefix = key.slice(0, match.index + match[0].length);
      const keys = groups.get(prefix);
      if (keys) keys.push(key);
      else groups.set(prefix, [key]);
    }
  }
  return { fields, groups };
}

function rowCount(data: ReturnType<typeof feedbackIndex>, name: string) {
  const prefix = name + '{';
  const rows = new Set<string>();
  for (const key of data.groups.get(prefix) ?? []) {
    const end = key.indexOf('}.', prefix.length);
    if (end > prefix.length) rows.add(key.slice(prefix.length, end));
  }
  return rows.size;
}

// Each FormData snapshot creates a fresh placeholder for an unselected file input.
function emptyUpload(value: FormDataEntryValue | undefined) {
  return value !== undefined && typeof value !== 'string' && value.name === '' && value.size === 0;
}

function sameValues(a: FormDataEntryValue[], b: FormDataEntryValue[]) {
  return a.length === b.length && a.every((value, i) => value === b[i] || (emptyUpload(value) && emptyUpload(b[i])));
}

// Collection and row addresses have no direct FormData entry. Compare their
// descendants by field, preserving repeated values and the order of rows.
function groupValues(data: ReturnType<typeof feedbackIndex>, prefix: string) {
  const values = new Map<string, FormDataEntryValue[]>();
  const rows = new Map<string, Set<string>>();
  for (const key of data.groups.get(prefix) ?? []) {
    values.set(key, data.fields.get(key)!);
    for (const match of key.matchAll(/\{([^{}]+)\}\./g)) {
      const collection = key.slice(0, match.index);
      let order = rows.get(collection);
      if (!order) rows.set(collection, (order = new Set()));
      order.add(match[1]!);
    }
  }
  for (const [collection, order] of rows) values.set(collection + '#order', [...order]);
  return values;
}

export function feedback(submitted: FormData, current: FormData, issues: readonly Issue[]) {
  if (!issues.length) return [];
  // A single field with submitted values needs no row or descendant index.
  if (issues.length === 1) {
    const issue = issues[0]!;
    const name = controlName(issue.address);
    if (!name) return [issue];
    if (issue.code !== 'MIN_ROWS') {
      const values = submitted.getAll(name);
      if (values.length) return sameValues(values, current.getAll(name)) ? [issue] : [];
    }
  }
  const sent = feedbackIndex(submitted);
  const live = submitted === current ? sent : feedbackIndex(current);
  return issues.filter((issue) => {
    const name = controlName(issue.address);
    if (!name) return true;
    if (issue.code === 'MIN_ROWS' && rowCount(sent, name) !== rowCount(live, name)) return false;
    // A missing control (e.g. an unchecked checkbox) has no value even before its row is deleted.
    const rowEnd = name.lastIndexOf('}');
    if (rowEnd >= 0) {
      const prefix = name.slice(0, rowEnd + 1) + '.';
      if (sent.groups.has(prefix) && !live.groups.has(prefix)) return false;
    }
    const a = sent.fields.get(name) ?? [],
      b = live.fields.get(name) ?? [];
    if (a.length || b.length || issue.code === 'MIN_ROWS') return sameValues(a, b);
    const prefix = name + (name.endsWith('}') ? '.' : '{');
    const before = groupValues(sent, prefix);
    const after = groupValues(live, prefix);
    if (before.size !== after.size) return false;
    for (const [key, values] of before) if (!sameValues(values, after.get(key) ?? [])) return false;
    return true;
  });
}
const attached = new WeakSet<HTMLFormElement>();
export function createSubmissionController(options: SubmissionTaskOptions<Result> = {}) {
  const listeners = new Set<() => void>();
  const task = createSubmissionTask<Result>({
    ...options,
    onState(state) {
      options.onState?.(state);
      for (const listener of listeners) listener();
    },
  });
  return {
    ...task,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      listeners.clear();
      task.dispose();
    },
  };
}
export function enhanceForm(form: HTMLFormElement, options: Enhancement) {
  if (attached.has(form)) throw new TypeError('form already enhanced');
  const task = createSubmissionController(options);
  const byPath = new Map(options.actions.map((target) => [target.url, target]));
  const marked = new Map<Element, string | null>();
  let summary: HTMLElement | undefined;
  const described = new Map<Element, Set<string>>();
  let disposed = false;
  const clear = () => {
    for (const [element, old] of marked)
      if (element.getAttribute('aria-invalid') === 'true') {
        if (old === null) element.removeAttribute('aria-invalid');
        else element.setAttribute('aria-invalid', old);
      }
    marked.clear();
    summary?.remove();
    for (const [el, ids] of described) {
      const rest = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((t) => t && !ids.has(t));
      if (rest.length) el.setAttribute('aria-describedby', rest.join(' '));
      else el.removeAttribute('aria-describedby');
    }
    described.clear();
  };
  const attr = (name: string) => Element.prototype.getAttribute.call(form, name);
  const controls = () =>
    Array.from(
      Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements')!.get!.call(
        form,
      ) as HTMLFormControlsCollection,
    );
  function onSubmit(event: SubmitEvent) {
    if (disposed || event.defaultPrevented || !event.cancelable) return;
    const button = event.submitter;
    const option = (k: string) => button?.getAttribute('form' + k) ?? attr(k);
    if (
      option('method')?.toLowerCase() !== 'post' ||
      !['', '_self'].includes(
        option('target') || document.querySelector('base[target]')?.getAttribute('target') || '',
      ) ||
      (button instanceof HTMLInputElement && button.type === 'image')
    )
      return;
    const url = new URL(option('action') || location.href, document.baseURI);
    const target = byPath.get(url.pathname);
    if (
      !target ||
      url.origin !== location.origin ||
      url.search ||
      url.hash ||
      (option('enctype') ?? 'application/x-www-form-urlencoded').toLowerCase() !==
        (target.multipart ? 'multipart/form-data' : 'application/x-www-form-urlencoded')
    )
      return;
    if (task.getSnapshot().pending) {
      event.preventDefault();
      return;
    }
    const data = new FormData(form, button);
    const text = new URLSearchParams();
    if (!target.multipart)
      for (const [key, value] of data) {
        if (typeof value !== 'string') return;
        text.append(key, value.replace(/\r\n?|\n/g, '\r\n'));
      }
    event.preventDefault();
    clear();
    const names = new Set(controls().map((el) => el.getAttribute('name')));
    const submission = task.run(async ({ signal }) => {
      const body = target.multipart ? data : text,
        opts = { signal, send: options.send };
      if (!options.onConflict && !options.onRateLimited && !options.onTransportError) return submit(target, body, opts);
      const result = await submitDetailed(target, body, opts);
      if (result.kind === 'success' || result.kind === 'invalid') return result;
      throw new DetailedFailure(result);
    });
    const sequence = task.getSnapshot().sequence;
    void submission
      .then((result) => {
        if (disposed || task.getSnapshot().sequence !== sequence) return;
        if (result.status === 'success') {
          if (options.onSuccess) options.onSuccess(result);
          else location.assign(result.location);
          return;
        }
        const stillSubmitter =
          (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
          button.type === 'submit' &&
          button.form === form;
        const current = new FormData(form, stillSubmitter ? button : null);
        const issues = feedback(data, current, result.issues);
        const issueNames = issues.map(issue => controlName(issue.address));
        const invalid = new Map<string, Set<string>>();
        for (const name of issueNames)
          if (name && names.has(name) && !invalid.has(name)) invalid.set(name, new Set());
        for (const el of controls())
          if (invalid.has(el.getAttribute('name') ?? '')) {
            marked.set(el, el.getAttribute('aria-invalid'));
            el.setAttribute('aria-invalid', 'true');
          }
        const view = options.errors;
        if (view && issues.length) {
          summary = document.createElement('ul');
          summary.tabIndex = -1;
          summary.setAttribute('role', 'alert');
          summary.setAttribute('data-typehtml-error-summary', '');
          for (const [index, issue] of issues.entries()) {
            const item = document.createElement('li');
            item.textContent = view.message(issue);
            item.id = 'th-' + crypto.randomUUID();
            summary.append(item);
            invalid.get(issueNames[index]!)?.add(item.id);
          }
          for (const el of marked.keys()) {
            const ids = invalid.get(el.getAttribute('name') ?? '');
            if (!ids?.size) continue;
            described.set(el, ids);
            el.setAttribute('aria-describedby', [el.getAttribute('aria-describedby'), ...ids].filter(Boolean).join(' '));
          }
          view.container.append(summary);
          const first = [...marked.keys()].find(
            (el) => el instanceof HTMLElement && !el.matches(':disabled,[type=hidden]'),
          );
          if (view.focus === 'first' && first instanceof HTMLElement) first.focus();
          else if (view.focus !== 'none') summary.focus();
        }
        options.onInvalid?.(issues, result);
      })
      .catch((error) => {
        const state = task.getSnapshot();
        if (!disposed && state.sequence === sequence && state.status !== 'cancelled') {
          if (error instanceof DetailedFailure) {
            const r = error.result;
            if (r.kind === 'conflict' && options.onConflict) return options.onConflict(r);
            if (r.kind === 'rate-limited' && options.onRateLimited) return options.onRateLimited(r);
            if (r.kind === 'transport-error' && options.onTransportError) return options.onTransportError(r);
          }
          if (options.onError) options.onError(error);
          else EventTarget.prototype.dispatchEvent.call(form, new CustomEvent('typehtml:error', { detail: error }));
        }
      });
  }
  attached.add(form);
  EventTarget.prototype.addEventListener.call(form, 'submit', onSubmit as EventListener);
  return {
    cancel: task.cancel,
    subscribe: task.subscribe,
    getSnapshot: task.getSnapshot,
    dispose() {
      if (disposed) return;
      disposed = true;
      attached.delete(form);
      task.dispose();
      clear();
      EventTarget.prototype.removeEventListener.call(form, 'submit', onSubmit as EventListener);
    },
  };
}
