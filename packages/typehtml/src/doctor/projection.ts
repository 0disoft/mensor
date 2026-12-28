import { projectionIdentity, projectionKey } from '../form/contract-projection.ts';
import { RICH_FORM_CHECK_FORMAT } from '../form/wire-manifest.ts';
import type { DoctorProjection, LoadedDoctorConfig } from './types.ts';

export function doctorProjectionIdentity(check: DoctorProjection): ReturnType<typeof projectionIdentity> {
  return check.format === RICH_FORM_CHECK_FORMAT ? projectionIdentity(check) : undefined;
}

export function doctorProjectionKey(check: DoctorProjection): string {
  return projectionKey(doctorProjectionIdentity(check)?.formId, check.action.id);
}

/** A canonical binding takes precedence even when its source is stale. */
export function selectProjection(loaded: LoadedDoctorConfig, formId: string, actionId: string) {
  const scopedKey = projectionKey(formId, actionId);
  const canonical = loaded.formChecks.has(scopedKey);
  const key = canonical ? scopedKey : actionId;
  return { canonical, check: loaded.formChecks.get(key), sourceIssue: loaded.sourceIssues.get(key) };
}
