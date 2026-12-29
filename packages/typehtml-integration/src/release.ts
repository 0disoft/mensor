import { checkRecovery, checkRecoveryBatch, prepareReview, readArtifact } from "@0disoft/mensor-compiler";
import { type RecoveryBatchReportV1, validateRecoveryBatchV1, validateRecoveryV1 } from "@0disoft/mensor-contract";
import { verify, hash, type Verification } from "@0disoft/typehtml/v4";
import { inspectProject, strictData, type Request } from "./project.js";
import { pinnedImpact, type Pin } from "./changes.js";

export interface ReleaseInputs {
  environment:string;
  current:Pin;
  context:string;
  order:string;
  recovery:{file:string;kind:"single"|"batch"};
  verification?:Verification;
}

// Recompute decisions from inputs. Prior serialized decisions are never accepted.
export async function reviewRelease(request:Request, options:ReleaseInputs): Promise<{
  format:"mensor-typehtml-review/1";
  status:"blocked"|"hold"|"checks-passed";
  reasons:string[];
  policy:"all-required";
  check:Awaited<ReturnType<typeof inspectProject>>;
  deployment:ReturnType<Awaited<ReturnType<typeof prepareReview>>["verify"]>;
  recovery:RecoveryBatchReportV1["results"];
  preflight:Awaited<ReturnType<typeof verify>> | undefined;
}> {
  const {root,graph,build}=request;
  const {current,context,order,recovery,environment,verification}=options;
  const check = await inspectProject(request,environment);
  const reasons:string[]=[];
  let blocked = check.status==="blocked";
  if (check.status!=="checked") reasons.push("static-"+check.status);
  const raw = await readArtifact(root,context);
  const review = await prepareReview(root,context);
  const deployment = review.verify(order);
  const config = JSON.parse(raw);
  if (raw!==await readArtifact(root,context) || config.current.id!==current.id ||
      config.current.directory!==current.directory) throw new Error("Review target mismatch.");
  if (deployment.status==="failed") blocked=true;
  if (deployment.status!=="passed") reasons.push("deployment-"+deployment.status);
  const pinned = await pinnedImpact(root,current);
  if (pinned.snapshot.report.analysisId!==check.mensor.analysisId) reasons.push("foreign-analysis");

  const data = strictData(await readArtifact(root,recovery.file));
  const reports = [];
  if (recovery.kind==="single" && validateRecoveryV1(data)) {
    reports.push(await checkRecovery(root,recovery.file));
  } else if (recovery.kind==="batch" && validateRecoveryBatchV1(data)) {
    reports.push(...(await checkRecoveryBatch(root,recovery.file)).results);
  } else throw new TypeError("Invalid recovery observation.");
  if (JSON.stringify(data)!==JSON.stringify(strictData(await readArtifact(root,recovery.file))))
    throw new Error("Recovery observation changed.");
  const pinnedRevision = (pin:Pin)=>data.revisions.some(r=>r.id===pin.id && r.directory===pin.directory);
  const groups = (atomic:readonly (readonly string[])[]) =>
    JSON.stringify(atomic.map(group=>JSON.stringify([...group].sort())).sort());
  if (data.scope!==config.scope || data.policy!==config.policy || groups(data.atomic)!==groups(config.atomic) ||
      !pinnedRevision(current) || !pinnedRevision(config.baseline) ||
      !config.history.active.every((pin:Pin)=>pinnedRevision(pin) && data.history.active.some(row=>row.provider===pin.id)) ||
      !data.history.active.every(row=>config.history.active.some((pin:Pin)=>pin.id===row.provider)) ||
      data.history.known!==config.history.known ||
      !check.link.actions.every(a=>data.target.some(row=>row.route==="POST "+a.path &&
        row.provider===current.id && row.action===a.persistentId))) reasons.push("foreign-recovery");
  for (const report of reports) {
    if (report.status==="failed") blocked=true;
    if (report.status!=="passed") reasons.push("recovery-"+report.status);
  }
  let preflight;
  if (!verification) reasons.push("missing-verification");
  else if (verification.format!=="typehtml-verify/8" || !Array.isArray(verification.evidence) ||
      !Array.isArray(verification.drafts)) throw new TypeError("Invalid TypeHTML verification input.");
  else if (verification.environment!==environment || verification.build!==build) reasons.push("foreign-build");
  else if (check.link.actions.some(action=>!verification.evidence.some(e=>e.action===action.actionId)))
    reasons.push("missing-action-evidence");
  else {
    preflight=await verify(graph,verification);
    for (const evidence of verification.evidence) {
      if (evidence.kind!=="template") continue;
      const source = await hash(evidence.html);
      const id = check.link.actions.find(a=>a.actionId===evidence.action)?.persistentId;
      const file = check.mensor.actions.find(a=>a.persistentId===id)?.form.file;
      if (!check.typehtml.some(d=>d.file===file && d.report.source===source && d.report.actions.includes(evidence.actionDigest)))
        reasons.push("foreign-template");
    }
    if (preflight.recovery.gate==="block") blocked=true;
    if (preflight.recovery.gate!=="pass" || !preflight.recovery.checked) reasons.push("edit-"+preflight.recovery.gate);
  }
  return {format:"mensor-typehtml-review/1",status:blocked?"blocked":reasons.length?"hold":"checks-passed",
    reasons,policy:"all-required",check,deployment,recovery:reports,preflight};
}
