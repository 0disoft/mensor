import { recoveryControls, type RecoveryControl } from './browser-recovery.ts';
import { applyResolvedValues, captureResolvedFormFeedback, type FormFeedbackOptions, type ResolvedFormFeedback } from './feedback-plan.ts';
import { submitNativeForm, type BrowserSubmissionOptions } from './browser-submission.ts';
import type { StructuredSubmissionResult } from './submission-response.ts';
import type { SubmissionTask } from './submission.ts';

export interface NativeFormFeedbackOptions extends FormFeedbackOptions {
  readonly fileReselectHint?: string;
  readonly title?: string;
  readonly fieldErrorClass?: string;
}

const feedbackSelector = '[data-typehtml-field-error]';
const describedBy = (control: RecoveryControl) => control.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];

/** Connect native enhancement and safe recovery to a dedicated mount owned by the application. */
export function createNativeFormFeedback(form: HTMLFormElement, mount: HTMLElement, options: NativeFormFeedbackOptions = {}) {
  const doc = mount.ownerDocument;
  const prior = new Map<RecoveryControl, { id: string; invalid: string | null }>();
  const rendered = new Set<HTMLElement>();

  function clear() {
    mount.replaceChildren();
    const initial = Element.prototype.querySelectorAll.call(form, feedbackSelector);
    const messages = new Set([...initial, ...rendered]);
    const ids = new Set(Array.from(messages, message => message.id).filter(Boolean));
    for (const control of new Set([...recoveryControls(form, options.restoreChoices), ...prior.keys()])) {
      const saved = prior.get(control);
      const current = describedBy(control);
      const remaining = current.filter(id => !ids.has(id) && id !== saved?.id);
      if (remaining.length !== current.length) {
        if (remaining.length > 0) control.setAttribute('aria-describedby', remaining.join(' '));
        else control.removeAttribute('aria-describedby');
      }
      if (control.getAttribute('aria-invalid') === 'true' && (saved !== undefined || remaining.length !== current.length)) {
        if (saved?.invalid == null) control.removeAttribute('aria-invalid');
        else control.setAttribute('aria-invalid', saved.invalid);
      }
    }
    for (const message of messages) message.remove();
    prior.clear();
    rendered.clear();
  }

  function uniqueId(base: string) {
    let id = base;
    for (let index = 2; doc.getElementById(id) !== null; index++) id = `${base}-${index}`;
    return id;
  }

  function show(title: string, feedback?: ResolvedFormFeedback) {
    clear();
    const box = doc.createElement('section');
    box.tabIndex = -1;
    box.setAttribute('data-typehtml-error-summary', '');
    box.setAttribute('role', 'alert');
    const heading = doc.createElement('h2');
    heading.id = uniqueId('typehtml-errors-title');
    heading.textContent = title;
    box.setAttribute('aria-labelledby', heading.id);
    box.append(heading);

    if (feedback !== undefined) {
      const { controls, plan } = feedback;
      applyResolvedValues(feedback);
      if (plan.summary.items.length > 0) {
        const list = doc.createElement('ul');
        for (const { targetId, message } of plan.summary.items) {
          const item = doc.createElement('li');
          if (targetId !== null) {
            const link = doc.createElement('a');
            link.href = '#' + encodeURIComponent(targetId);
            link.textContent = message;
            item.append(link);
          } else item.textContent = message;
          list.append(item);
        }
        box.append(list);
      }
      for (const { name, messages } of plan.fields) {
        const group = controls.get(name)!;
        const feedback = doc.createElement('span');
        feedback.id = uniqueId((group[0]?.id || 'typehtml-field') + '-error');
        feedback.setAttribute('data-typehtml-field-error', '');
        if (options.fieldErrorClass !== undefined) feedback.className = options.fieldErrorClass;
        const hint = plan.reselectFiles?.includes(name) ? options.fileReselectHint ?? 'Select the file again before submitting.' : '';
        feedback.textContent = [...messages, hint].filter(Boolean).join(' ');
        for (const control of group) {
          prior.set(control, { id: feedback.id, invalid: control.getAttribute('aria-invalid') });
          control.setAttribute('aria-invalid', 'true');
          control.setAttribute('aria-describedby', [...describedBy(control), feedback.id].join(' '));
        }
        group.at(-1)!.after(feedback);
        rendered.add(feedback);
      }
    }
    mount.append(box);
    box.focus();
  }

  return {
    clear,
    showMessage(title: string) { if (form.isConnected && mount.isConnected) show(title); },
    submit(event: SubmitEvent, task: Pick<SubmissionTask<StructuredSubmissionResult>, 'run'>,
      submission: BrowserSubmissionOptions = {}): Promise<StructuredSubmissionResult> | undefined {
      if (event.target !== form || event.defaultPrevented) return;
      const recovery = captureResolvedFormFeedback(form, options);
      return submitNativeForm(event, task, submission)?.then(result => {
        if (result.status === 'invalid' && form.isConnected && mount.isConnected) show(options.title ?? 'Check your entries', recovery.resolve(result.state));
        return result;
      });
    },
  };
}
