export {preflightMigration,type MigrationInput,type MigrationPreflight} from "@0disoft/mensor-compiler";
export {releaseInfo} from "@0disoft/mensor-contract";
export {rehearseRecovery,rehearseRecoveryDetailed,rehearseRecoveryFollowUp,type RecoveryFollowUp,type RecoveryScenario,type RecoveryFixture} from "@0disoft/mensor-reference-runtime/rehearsal";
export {sqliteHistory,type Retention} from "@0disoft/mensor-reference-runtime/history";
export {createProjectAnalyzer,type InvalidationCause,type AnalysisScope,type AnalysisMode} from "@0disoft/mensor-compiler";
export {createProviderDeployment,type ProviderAdapter} from "@0disoft/mensor-reference-runtime/providers";
export {collectObservationWithin,type FormObservation,observeProviders,observeProvidersWithin,type ObservationBudget,type ProviderObservation,reviewDeployment,type ProviderRoute} from "@0disoft/mensor-compiler";
export type {ProviderRegistry} from "@0disoft/mensor-contract";
export {createSuccessionRuntime,operationId,sqliteClaims,type SuccessionOptions} from "@0disoft/mensor-reference-runtime";
export {recoverReceipt,type ReceiptRecovery,openQueueJournal,type Checkpoint,type QueueStatus} from "@0disoft/mensor-reference-runtime/queue";
export {prepareQueueTransfer,type OfflineDraft,type Transfer} from "@0disoft/mensor-reference-runtime/handoff";
export {createRolloutRuntime,type RolloutOptions,type Phase} from "@0disoft/mensor-reference-runtime/rollout";
import {type Project,compileManifest} from "@0disoft/mensor-contract";
import {createReferenceRuntime,type Options} from "@0disoft/mensor-reference-runtime";
import {analyzeProject,buildRevision,createProjectAnalyzer} from "@0disoft/mensor-compiler";
import {runCli} from "@0disoft/mensor-cli";
export const automatic=createProjectAnalyzer("auto");
export async function start(project:Project,baseline:Project,options:Omit<Options,"manifest">){
  const manifest=await compileManifest(project);
  const runtime=await createReferenceRuntime({...options,manifest});
  return {runtime,analysis:await analyzeProject(project),revision:await buildRevision(project,baseline),runCli};
}
export {buildImpact,buildFieldImpact,type FieldImpact} from "@0disoft/mensor-compiler";

import {openQueueJournal,type QueueStatus} from "@0disoft/mensor-reference-runtime/queue";
import type {Transfer} from "@0disoft/mensor-reference-runtime/handoff";
export function inspectQueue(journal:Awaited<ReturnType<typeof openQueueJournal>>,item:Transfer):Promise<QueueStatus>{
  return journal.status(item);
}
export {validConsumerRegistry,validExternalRun,type ExternalRun,type ConsumerRegistry} from "@0disoft/mensor-contract";
