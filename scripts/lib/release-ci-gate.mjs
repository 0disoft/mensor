export function assertReleaseCi({ sha, ref, repository, mainSha, runs }) {
  if (repository !== "0disoft/mensor" || ref !== "refs/heads/main" ||
      !/^[a-f0-9]{40}$/u.test(sha ?? "")) {
    throw new Error("Release must use the 0disoft/mensor main branch.");
  }
  if (mainSha !== sha) {
    throw new Error(`Release commit ${sha} is no longer current. Verify CI on main at ${mainSha} before dispatching again.`);
  }
  if (!Array.isArray(runs)) throw new Error("GitHub did not return the required workflow runs.");
  const checks = [];
  for (const workflow of ["ci.yml", "guarded-rsvp.yml", "typehtml.yml", "typehtml-integration.yml"]) {
    const candidates = runs.filter((run) => run?.path === `.github/workflows/${workflow}` &&
      run.event === "push" && run.head_branch === "main" && run.head_sha === sha);
    if (candidates.some(run => !Number.isSafeInteger(run.id) || run.id <= 0)) {
      throw new Error(`Invalid run ID for ${workflow} on ${sha}.`);
    }
    candidates.sort((a, b) => b.id - a.id);
    const latest = candidates[0];
    if (latest?.status !== "completed" || latest.conclusion !== "success") {
      const reason = latest ? `run ${latest.id} is ${latest.conclusion ?? latest.status}` : "no main push run found";
      throw new Error(`Release requires successful ${workflow} on ${sha}: ${reason}.`);
    }
    checks.push({ workflow, runId: latest.id });
  }
  return { repository, sha, checks };
}
