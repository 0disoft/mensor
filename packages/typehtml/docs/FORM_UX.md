# Native form rendering and framework state

`renderNativeForm(form, csrfToken, options)` renders the same escaped form fragment on the initial GET and an invalid 422. Use `options.state = createFormState(rawValues, issues, ...)` on failure and `mode: 'invalid'` to omit optional fields that were never submitted. The default schema-form invalid renderer also uses this path. `fields` provides human labels, hints and radio/select choices; `renderNativeField` and `renderNativeFields` fit existing page layouts. These functions do not start a server or create a template language.

```ts
const render = (state = createFormState({}, [])) => renderNativeForm(form, token, {
  state,
  fields: { name: { label: 'Display name', hint: 'Visible on your profile' } },
  summaryAutofocus: true,
});
// GET: render()
// invalid hook: render(createFormState(rawValues, issues))
```

Repeated arrays keep order and duplicate values. A select/checkbox choice set is used only when it can represent those values exactly; otherwise the renderer uses ordered text controls. Dynamic rows use declared concrete names and caller-supplied stable row keys, never generated random identity. File controls retain no file value after a 422. Labels, descriptions and summaries link to the same field IDs; duplicate invalid row keys fall back to distinct index IDs. `focusNativeErrorSummary(root)` optionally focuses the committed error summary after a host state update.

## Restore reordered rows on a 422

With a canonical `typehtml-form/2` form, take a `captureFormRecovery`
snapshot at submit time. Move the existing row controls and their hidden
`_bc_order.<collection>` entries together. On a structured 422, `recovery.plan`
keeps field-level recovery for an unchanged control whose row token appears
once in both snapshots, even when its order changed. Pass
`{ rowKeys: { items: 'rowId' } }` to also check the hidden key member.
Edits made while awaiting the reply remain in the controls. Errors for edited,
removed, replaced, or ambiguously addressed controls become form-level messages.

For a plain DOM form, `createNativeFormFeedback(form, mount, options)` from
`@0disoft/typehtml/browser` joins submission and recovery. Call its `submit`
method synchronously with the submit event, task and submission options.
It returns the original submission result and displays and focuses a structured
422 in the dedicated mount. The application still handles success and transport
failures. Set `title`, `fieldErrorClass` and `rowKeys` to match the layout.
Use `data-typehtml-field-error` on server-rendered field feedback with matching
`aria-describedby` IDs so it is replaced on the next response. By default, repeated
controls and choice groups retain their values.

### Submit and commit host-rendered feedback

Use `submitFormWithFeedback` from the browser, React, or Svelte entry point
to connect the selected action to the host's 422 renderer. Call it
synchronously from the submit listener. Pass the existing submission task
from `createSubmissionTask`, the React hook, or the Svelte store adapter.

```ts
const sent = submitFormWithFeedback(event, task, {
  resolveAction,
  rowKeys: { items: 'rowId' },
  summaryRoot: scope,
  async apply(plan, { signal }) {
    signal.throwIfAborted();
    applyValuePatch(plan.values);
    renderFeedback(plan.fields, plan.summary.items);
    await afterRender();
  },
});
if (sent) {
  void sent.then(result => {
    if (result.status === 'success') location.assign(result.location);
  }, showSubmissionError);
}
```

`applyValuePatch` and `renderFeedback` belong to the application. Apply the
patch when the callback starts so it reflects the same controls the planner
just inspected. Finish the callback after the framework commits the
`data-typehtml-error-summary` element. Use Svelte's `tick()` or a React
commit acknowledgement such as a layout effect. A synchronous React commit
with `flushSync` also works. Scope the summary to the form or to a wrapper
that owns that one form. Use `focus: false` if the host manages focus.

The submission stays pending through the callback. Duplicate activations
of that form are suppressed. Cancellation aborts the task and skips focus
after a late render. The callback receives the same signal so it can guard
its own async work. Unsupported activations still submit natively. The
original result and transport errors remain available to the caller.

Use `captureFormFeedback` for a host that needs to sequence those steps
directly, including controlled
React and Svelte inputs. It is exported by `/browser`, `/adapters/react`, and
`/adapters/svelte`. Capture before submitting and compute the plan immediately
before applying the response. It contains a scalar value patch, field messages
with control IDs, and summary items with link targets. An edited or replaced
control receives no patch and its issue appears without a field link.

```ts
const feedback = captureFormFeedback(form, { rowKeys: { items: 'rowId' } });
const sent = submitNativeForm(event, task, submissionOptions);
void sent?.then(result => {
  if (result.status !== 'invalid') return;
  const plan = feedback.plan(result.state);
  // Merge plan.values into host state and render plan.fields and plan.summary.items.
  // After the summary is committed, call feedback.focusSummary(scope).
});
```

### Restore choices and repeated inputs

Set `restoreChoices: true` when calling `createNativeFormFeedback`,
`captureFormFeedback` or `submitFormWithFeedback`. The default plan contains
only scalar strings in `values`, plus field and summary information.
Opting in adds three properties while keeping `values` unchanged.

| Property | Meaning |
| --- | --- |
| `choices` | A boolean for a lone checkbox, ordered string arrays for checkbox groups, radios and multiple selects |
| `repeated` | One string per same-name text control, in submission order, including duplicates |
| `reselectFiles` | Names of unchanged file inputs with field errors |

For direct DOM updates, capture once at submission. Calling `plan(state)`
only computes a plan. Calling `apply(state)` checks the controls again,
applies the value patches and returns the plan for rendering messages.

```ts
const recovery = captureFormFeedback(form, {
  restoreChoices: true, rowKeys: { items: 'rowId' },
});
const result = await submitNativeForm(event, task);
if (result?.status === 'invalid') {
  const plan = recovery.apply(result.state);
  renderFeedback(plan.fields, plan.summary.items);
}
```

For controlled state, import `feedbackValuePatch` and `submitFormWithFeedback`
from the browser, React or Svelte entry point. The helper combines all
three value maps into a frozen object keyed by the original control names.
Use the same commit and focus sequence as above.

```ts
submitFormWithFeedback(event, task, {
  restoreChoices: true,
  async apply(plan) {
    const patch = feedbackValuePatch(plan);
    setValues(previous => ({ ...previous, ...patch }));
    renderFeedback(plan.fields, plan.summary.items);
    await afterRender();
  },
});
```

Only explicitly returned values are patched. A missing name leaves a
selection untouched. An empty array clears a selection. A checked single
checkbox must match its submitted value, usually `"on"`. The helper skips
unavailable choices, ambiguous duplicates, out-of-order selections and
repeated groups with a different number of values. It also skips controls
edited or replaced while waiting. Move existing keyed rows with their
hidden keys and order controls.

File values are never assigned. Native feedback appends a configurable
`fileReselectHint` to file errors. Controlled renderers can use
`plan.reselectFiles` to provide the same guidance.

Use `collectionRows` when the application owns row ordering. Give the view a
list of keys and member defaults per declared collection. Use wire strings or
arrays of strings for the defaults. The row key itself comes from `key`.

```ts
import { defineNativeFormView } from '@0disoft/typehtml/v1';

const view = defineNativeFormView(saveOrder, {
  additionalActions: [{ form: previewOrder, label: 'Preview' }],
  collectionRows: () => ({
    items: [
      { key: 'second', value: { quantity: '2' } },
      { key: 'first', value: { quantity: '1' } },
    ],
  }),
  fileReselectHint: 'Choose the attachment again.',
});
// Use view.render(token) on GET, and pass { errors: { view } } to both handlers.
```

The callback receives `mode`, `locale`, `title` and form `state`. The app
owns add, remove and reorder actions and may return a different row order on
the next render. Matching submitted keys carry their values and field errors
to the new indexes. Defaults fill new rows, and a removed row's error becomes
a form-level message. A missing, duplicate or rejected submitted key keeps the
collection in its original order with editable keys. Omitted collections follow
the ordinary renderer. For a one-off fragment, pass the row map directly to
`renderNativeForm`.

On a 422, the opted-in view autofocuses the first rendered field with an error.
`summaryAutofocus: true` gives the summary priority. File inputs display a
reselection hint and remain empty. Custom `invalid` callbacks can render their
own layout as before.

## Restore rows in a custom layout

Use `prepareNativeCollectionRows(form, state, collectionRows)` to apply the
same recovery rules before rendering your own page. Read values and errors
from `prepared.state`. `prepared.rows()` returns the active rows for the named
collection, and each row's `name()` accepts its declared member names. Use
`prepared.fieldId()` for labels, field errors and summary links.

```ts
import {
  prepareNativeCollectionRows, renderAttributes, renderNativeErrorSummary, renderNativeField,
} from '@0disoft/typehtml/v1';

const prepared = prepareNativeCollectionRows(saveOrder, state, {
  items: [{ key: 'second', value: { quantity: '2' } }, { key: 'first', value: { quantity: '1' } }],
});
const summary = renderNativeErrorSummary(prepared.state, { fieldId: prepared.fieldId });
const controls = prepared.rows('items').map((row) => {
  const key = prepared.hiddenKeys[row.keyName];
  const keyControl = key === undefined ? renderNativeField(saveOrder, row.keyName, prepared.state)
    : `<input${renderAttributes(key)}>`;
  return keyControl + renderNativeField(saveOrder, row.name('quantity'), prepared.state);
}).join('');
// Place summary and controls in your existing page and form.
```

Recovered rows use dense wire indexes. Collections with ambiguous submitted
keys keep their original indexes and editable key fields. Check `hiddenKeys`
before rendering each key. Errors from removed rows appear in the form summary.

## Skip browser constraints for a secondary button

```ts
const view = defineNativeFormView(saveOrder, {
  submitLabel: 'Save order',
  additionalActions: [{ form: saveDraft, label: 'Save draft', formNoValidate: true }],
});
```

`formNoValidate: true` emits the native `formnovalidate` attribute for that
button. The primary button stays first and still uses browser constraints.
Configure the draft action's server schema to accept the values it needs.
Both handlers still apply their server-side checks, including validation,
authentication, authorization and CSRF. Doctor records the browser constraint
setting for each submission target.

## Framework state and focus

In browser code, import `focusNativeErrorSummary` from `@0disoft/typehtml/adapters/react` or `@0disoft/typehtml/adapters/svelte`. Both expose the same DOM-only helper without importing server rendering, storage or Node crypto. The root export remains available for existing callers, but the package root includes server APIs and is not a browser entry point. Call the helper after the host has committed an invalid form, for example from a React effect or after Svelte's `tick()`; it does not move focus automatically.

`createFormMessages('ko', { fields: form.fields, uploads: form.uploads, labels })` provides localizable TypeHTML messages, including file count and duplicate-row errors. Vendor `SCHEMA` issues retain their own text unless an application supplies a message mapping.

`validateSchemaFormInput(form, businessEntries, { signal })` performs only bounded wire decoding and input-schema validation. It never reads a request, checks output, authorizes a requester, executes an operation, or creates an HTTP endpoint. Authentication, CSRF and authorization still belong to the real server handler; a preview result is not permission to write. Required uploads remain missing until a real multipart request supplies capabilities.

Optional connections use the application's existing state implementation:

```ts
import * as React from 'react';
import { createReactSubmissionHook, toReactFieldProps } from '@0disoft/typehtml/adapters/react';
const useSubmission = createReactSubmissionHook(React);
// Inside a component: const submission = useSubmission();
// A user action explicitly invokes submission.run(({signal}) => hostTask(signal)).
// toReactFieldProps(props) maps native attributes and uses uncontrolled defaults.
```

```ts
import { writable } from 'svelte/store';
import { onDestroy } from 'svelte';
import { connectSvelteSubmission } from '@0disoft/typehtml/adapters/svelte';
const submission = connectSvelteSubmission(writable);
onDestroy(submission.dispose);
```

`createSubmissionTask` coordinates one explicit host task. Duplicate pending runs fail, cancellation and deadlines release resources, and disposal aborts the active task. React uses its own hooks and Svelte its own writable store. The native form works without JavaScript. Durable duplicate-effect protection requires the server's idempotency policy.

## Enhance a native POST with JavaScript

On each participating action, pass `structuredSubmission` to
`createFormHandler` or `createSchemaFormHandler`.

```ts
const handler = createSchemaFormHandler(profileForm, {
  ...profileHooks,
  structuredSubmission: {
    fields: ['displayName'],
    values: ['displayName'],
    messages: { SCHEMA: 'Enter a valid display name.' },
  },
});
```

The server selects `application/vnd.typehtml.submission+json` when the
client explicitly accepts it with a positive quality at least as high as HTML.
It returns 422 with public issues and allowlisted raw values, or 200 with a
validated same-origin path from the existing success hook. Ordinary browser
submissions keep the 422 HTML and 303 redirect. Set `fields` to the exact HTML
names whose errors may be linked to controls, and `values` to the names whose
strings or repeated strings may be returned. Omitted fields contribute a
generic form-level message. Validator text stays in the HTML renderer. The
structured response uses generic text or the configured public messages,
with no protocol tokens, file data, or public projection payload.

Import `submitNativeForm` and `StructuredSubmissionResult` from either
framework adapter. Call it synchronously with the browser `SubmitEvent` and
the existing React hook or Svelte store typed as `StructuredSubmissionResult`.
In React, pass `event.nativeEvent` from `onSubmit`. In Svelte, pass the event
from `onsubmit`.

```ts
function onSubmit(event: SubmitEvent) {
  const result = submitNativeForm(event, submission, {
    allowAction: (url) => optedInActions.has(new URL(url).pathname),
  });
  void result?.then((result) => {
    if (result.status === 'success') window.location.assign(result.location);
    else showInvalidState(result.state);
  }).catch(reportSubmitFailure);
}
```

Render the returned `FormState` in the host and call `focusNativeErrorSummary`
after the update commits. The helper intercepts same-origin UTF-8 POSTs with
URL encoding or multipart encoding and respects button-specific overrides.
Use `allowAction` when only some buttons target participating handlers. An
unsupported submission or declined action keeps the native path before any
fetch. With a selected button, TypeHTML checks that `FormData` includes it
using a detached form before reading the submitted form. During a pending
enhanced submit, another submit for the same form is
ignored. After a fetch starts, an unexpected status, redirect, cancellation, or
network error reaches the host through the task without replaying the POST.

### Recover a structured 422 without overwriting edits

Both framework adapters export `captureFormRecovery`. Capture the submitted
form synchronously, associate the snapshot with that submission's result, and
plan immediately before applying the invalid state. Apply only the values
present in the plan. React can focus from an effect after rendering the
summary, and Svelte can focus after `tick()`.

```ts
function onSubmit(event: SubmitEvent) {
  if (!(event.target instanceof HTMLFormElement)) return;
  const recovery = captureFormRecovery(event.target, { rowKeys: { items: 'rowId' } });
  const sent = submitNativeForm(event, submission, {
    allowAction: (url) => optedInActions.has(new URL(url).pathname),
  });
  void sent?.then(async (result) => {
    if (result.status === 'success') {
      window.location.assign(result.location);
      return;
    }
    const state = recovery.plan(result.state);
    await commitInvalidState(state);
    recovery.focusSummary();
  }).catch(reportSubmitFailure);
}
```

`plan` returns a `FormState` for the same form and leaves the original response
and controls untouched. It includes only returned values for still-present
controls that match the capture. Hidden inputs, file inputs, passwords, and
buttons are never restored. The host can use `state.fieldErrors` for remaining
field errors and `state.formErrors` for the summary. Errors for changed,
removed, or ineligible controls become form-level errors with the public
message from the response.

For indexed names such as `items[0].title`, supply the collection path and
its stable row key member in `rowKeys`. The key comes from the corresponding
text or hidden input, for example `items[0].rowId`. Values and field error
links require the same unique key at that index. Reordered, unkeyed, or
ambiguous rows keep their live values and any errors appear in the summary.
Put `[data-typehtml-error-summary]` inside the form or pass a dedicated
wrapper to `recovery.focusSummary(wrapper)` when the summary is beside it.
The wrapper must contain only the submitted form.

### Inspect failures and recover a keyed result

Set `failureDetails: true` on `submitNativeForm` or on
`sendStructuredSubmission(request, options)` from `@0disoft/typehtml/browser`
or either framework adapter. A `SubmissionHttpError` exposes the numeric
HTTP status and a parsed `retryAfter` when present. The parsed value is either
`{ kind: 'delay', seconds }` or `{ kind: 'date', timeMs }`. A
`SubmissionTransportError` means the send or response read failed before
the client could consume a result. The server may already have completed the
write. Cancellation keeps its original reason. Successful 200 and invalid 422
responses retain the same format.

For a file-free form with `protocol: { requestKey: 'required' }`, keep the
original encoded fields and `_bc_request` together in memory. Present an
explicit recovery action after an uncertain result. If the user selects it,
send the same input and request key to the same action, using valid CSRF and
session credentials. Treat a 409 as a conflict to investigate. The status
alone does not distinguish a changed input from an in-flight or uncertain
claim. A retry hint supplies timing information and leaves the next action to
the host.

On the server, scope `executeIdempotent` to the authenticated principal and
action, hash the decoded input with `idempotencyDigest`, and recheck
authorization on each request. Store the committed result for replay. Use a
durable application store and a transaction that coordinates the result with
the business write where available. The repository example runs with
`bun examples/keyed-submission.ts`. It simulates losing the 200 after the
result was saved, then recovers the same receipt with one business write and
gets 409 when it changes the input under the same key.
