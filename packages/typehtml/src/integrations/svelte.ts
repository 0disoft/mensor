import { createSubmissionTask, initialSubmissionState, type SubmissionState, type SubmissionTask, type SubmissionTaskOptions } from '../form/submission.ts';

export { focusNativeErrorSummary } from '../form/focus.ts';
export { captureFormRecovery, type FormRecovery, type FormRecoveryOptions } from '../form/browser-recovery.ts';
export { captureFormFeedback, feedbackValuePatch, type FormFeedbackOptions, type FormFeedbackChoice, type FormChoicePatch, type FormFeedbackPlan, type FormFeedbackField, type FormFeedbackSummaryItem, type FormFeedbackRecovery } from '../form/feedback-plan.ts';
export { submitFormWithFeedback, type FormFeedbackSubmissionOptions } from '../form/feedback-submission.ts';
export { submitNativeForm, sendStructuredSubmission, type BrowserSubmissionOptions, type StructuredSubmissionSendOptions } from '../form/browser-submission.ts';
export { SubmissionHttpError, SubmissionTransportError, type SubmissionRetryAfter } from '../form/submission-failure.ts';
export type { StructuredSubmissionResult } from '../form/submission-response.ts';

export interface HostWritable<T> {
  subscribe(run: (value: T) => void): () => void;
  set(value: T): void;
}
export type HostWritableFactory = <T>(initial: T) => HostWritable<T>;

/** Uses the host's existing svelte/store writable; dispose from onDestroy. No action protocol is assumed. */
export function connectSvelteSubmission<T>(
  writable: HostWritableFactory, options: Omit<SubmissionTaskOptions<T>, 'onState'> = {},
): Pick<SubmissionTask<T>, 'run' | 'cancel' | 'dispose'> & Readonly<{ state: Pick<HostWritable<SubmissionState<T>>, 'subscribe'> }> {
  const state = writable(initialSubmissionState<T>());
  const task = createSubmissionTask<T>({ ...options, onState: (next) => state.set(next) });
  return Object.freeze({
    state: Object.freeze({ subscribe: (run: (value: SubmissionState<T>) => void) => state.subscribe(run) }),
    run: task.run, cancel: task.cancel, dispose: task.dispose,
  });
}
import {enhanceForm, type Enhancement} from '../v2/browser.ts';

/** Attach to a server-rendered native form with use:typeHtml. */
export function typeHtml(form: HTMLFormElement, options: Enhancement) {
  let controller = enhanceForm(form, options);
  return {
    update(next: Enhancement) {
      if (next === options) return;
      controller.dispose();
      controller = enhanceForm(form, next);
      options = next;
    },
    destroy() { controller.dispose(); },
  };
}
export * as v2 from '../v2/browser.ts';

import { selectEdit, type EditSession, type EditState } from '../v2/browser.ts';

export function editStore<T>(session: EditSession, select: (state: EditState) => T) {
  const view = selectEdit(session, select);
  return { subscribe(run: (value: T) => void) {
    const stop = view.subscribe(() => run(view.getSnapshot()));
    try {
      run(view.getSnapshot());
      return stop;
    } catch (error) {
      stop();
      throw error;
    }
  } };
}
