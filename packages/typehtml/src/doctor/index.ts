export * from './types.ts';
export * from './html.ts';
export { DoctorConfigError, MAX_DOCUMENT_BYTES, MAX_TOTAL_DOCUMENT_BYTES, loadDoctorConfig, readConfiguredDocument } from './config.ts';
export { configErrorReport, runDoctor, runDoctorEvidence } from './analyze.ts';
export { DEFAULT_ANALYSIS_LIMITS } from './budget.ts';
export type { AnalysisLimits } from './budget.ts';
export { collectRenderedHtml, collectSelectedHtml, writeRenderedCollection,
  type RenderedSnapshotSelection, type RenderedSnapshot, type RenderedCollection, type CollectRenderedHtmlOptions,
  type SelectedSnapshot, type SelectedRenderedCollection, type CollectSelectedHtmlOptions } from './capture.ts';
export * from './format.ts';
export * from './watch.ts';
export * from './lsp.ts';
export {inspectWorkspace as inspectV2Workspace} from '../v2/workspace.ts';
export {projectV2, inspectHtml as inspectV2Html} from '../v2/doctor.ts';

export {discoverConsumers} from '../v2/workspace.ts';
