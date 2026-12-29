# Optional TypeHTML connector

Local preview only. Install the five product archives and the connector archive together. No changes to the existing Mensor CLI or to TypeHTML imports are required.

Create input.json under a project root using the definition already passed to TypeHTML v4 defineForm and a reviewed persistent ID from Mensor. Never include submitted values or credentials.

```json
{
  "format":"mensor-typehtml-input/1",
  "build":"candidate1",
  "definition":{
    "format":"typehtml-form/5","id":"purchase","retired":[],
    "fields":{"f17":{"name":"qty","type":"integer","required":true}},
    "actions":{"save":{"path":"/save","executionVersion":"1","output":"opaque"}}
  },
  "mapping":[{"actionId":"save","persistentId":"act_00000001"}]
}
```

```sh
mensor-typehtml link . input.json > link.json
mensor-typehtml check . input.json link.json
```

Use the actual action URL from formProps in both the project and rendered template. The Mensor contract must account for protocol fields such as _bc_csrf. Declare the field name only. Static files do not prove live registration in manifest mode. The CLI accepts strict JSON up to 1 MiB and never imports project code. Exit 0 means the requested static operation completed, 1 blocked, 2 manual review and 3 invalid input or analysis failure. Preserve both source reports. Doctor problem strings do not provide positions for every error.

Use createLink(graph, build, mapping) in a trusted build. verifyLink compares the submitted artifact to the independently reviewed inputs. inspectProject takes {root,graph,build,mapping,artifact} with artifact as JSON text. createInspector(environment) returns an optional per-process cached checker. No conversion between field codecs is asserted. Multipart, collections, patches, custom validators and unsupported codecs require separate TypeHTML review.

changes(before, after, {root,file,baseline,current}) takes two inspection requests and a pinned lineage file. It returns native change evidence and flags name reuse. reviewRelease(request, options) takes a pinned current release, environment, context path, order JSON text, recovery {kind,file} and original TypeHTML verification data. Results are recomputed, not trusted from serialized summaries. Rejection means validation failed. A hold or exception must never authorize deployment. The all-required policy holds even for ordinary forms when edit recovery is off. checks-passed is scoped to these checks and cannot replace manual operational checks. See test/check.test.mjs in the source repository for complete examples.

For repeated checks, retain one createInspector per environment. The compiler's createProjectAnalyzer() takes no options and returns an async function accepting a root directory. It retains one passed analysis in memory, checks the directory listings and input contents again, and clones results for each caller. Drop the inspector to discard its cache. Use inspectProject for a fresh check. Native release and recovery checks always run independently.

The typehtmlDiagnostics array references each Doctor problem or finding by file, stream and index. A missing position stays unknown. Field changes report logical renames on a stable wire name and list removed and added wire names separately. Handler evidence records files and content digests. A file change alone cannot establish a replacement of a particular function. A changed form identity or an unverified source requires manual review.

Recovery must use the same pinned baseline and current directories, scope, policy, atomic groups and retained providers as the deployment review. Each template must match the file of its mapped action. The default all-required policy is unchanged.

## Action-specific joint approval

Select by-action explicitly and supply the previous trusted build separately. Use the saved link from that build with the independently reviewed previous graph and mapping. Never reconstruct it from candidate input.

~~~js
const result = await reviewRelease(request, {
  ...options, // environment, current, context, order, Mensor recovery and TypeHTML verification
  policy: "by-action",
  baselineLink: { graph: previousGraph, build: previousBuild, mapping: previousMapping, artifact: previousLinkText }
});
if (result.status !== "checks-passed") throw new Error(result.reasons.join(", "));
~~~

- Both builds must cover the same reviewed action identities and kinds. The previous routes and IDs must match the pinned baseline and the recovery start. A changed identity, additional unsupported property or missing evidence prevents approval.
- Ordinary POST actions require verified template evidence matching their analyzed source. For a POST-only graph omit verification.recovery. The native preflight still reports off. The joint scope explicitly marks editRecovery as not-applicable. Explicit off never authorizes release. Mensor recovery remains mandatory.
- Edit actions require commit replay and verification.recovery in required mode with complete observations for the exact previous build and graph. Use reviewEditTransition and collectRecoveryEvidence with the actual policy. The static report remains manual. Only its edit-patch reservation can be resolved here. No Mensor storage mapping or codec equivalence is implied.
- A mixed graph needs both kinds of evidence. Inspect scope.templates and scope.edits for coverage. A failed mandatory check blocks the release. Incomplete evidence holds it. Invalid inputs reject the promise. Only checks-passed authorizes the stated checks. Traffic, database, sessions and other operational checks remain separate.
