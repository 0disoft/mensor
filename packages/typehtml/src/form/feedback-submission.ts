import { submitPreparedNativeForm, type BrowserSubmissionOptions } from './browser-submission.ts';
import { captureFormFeedback, type FormFeedbackOptions, type FormFeedbackPlan } from './feedback-plan.ts';
import type { SubmissionTask } from './submission.ts';
import type { StructuredSubmissionResult } from './submission-response.ts';

export interface FormFeedbackSubmissionOptions extends BrowserSubmissionOptions, FormFeedbackOptions {
  /** Apply the plan to current host state and resolve after the summary is committed. */
  readonly apply: (plan: FormFeedbackPlan, context: Readonly<{ form: HTMLFormElement; signal: AbortSignal }>) => void | Promise<void>;
  /** Defaults to the form. A wrapper must contain just the submitted form. */
  readonly summaryRoot?: HTMLElement;
  readonly focus?: FocusOptions | false;
}

/** Enhance one native submission and focus feedback after the host commits a structured 422. */
export function submitFormWithFeedback(event: SubmitEvent, task: Pick<SubmissionTask<StructuredSubmissionResult>, 'run'>,
  options: FormFeedbackSubmissionOptions,
): Promise<StructuredSubmissionResult> | undefined {
  const { apply, summaryRoot, focus } = options;
  return submitPreparedNativeForm(event, task, options, form => {
    const feedback = captureFormFeedback(form, options);
    return async (result, signal) => {
      if (result.status !== 'invalid' || !form.isConnected) return;
      await apply(feedback.plan(result.state), { form, signal });
      signal.throwIfAborted();
      if (focus !== false) feedback.focusSummary(summaryRoot, focus);
    };
  });
}
