import type { RetainedManifest, RetentionInputs } from "@0disoft/mensor-compiler";

export const retentionFlags = ["retained", "retained-renames", "full-server"] as const;

export function retentionOptions(
  root: string, values: Readonly<Record<string, unknown>>,
): RetentionInputs | string {
  const allowed = new Set<string>([...retentionFlags, "baseline", "current", "json", "explain"]);
  const paths = (key: string): string[] => {
    const paths = values[key];
    return Array.isArray(paths) && paths.every(v => typeof v === "string") ? paths : [];
  };
  const baseline = paths("baseline"), current = paths("current"), manifests = paths("retained");
  if (Object.keys(values).some(key => !allowed.has(key)) || baseline.length !== 1 || !baseline[0] ||
      current.length !== 1 || !current[0] || manifests.length < 1 || manifests.length > 5 ||
      manifests.some(file => !file) || (values["json"] && values["explain"])) {
    return "Use retention-check --baseline <file> --current <file> --retained <file> (1 to 5) [--json | --explain]. Use --retained-renames for one pair.";
  }
  const fullServers: ("baseline" | "current")[] = [];
  for (const name of paths("full-server")) {
    if ((name !== "baseline" && name !== "current") || fullServers.includes(name)) {
      return "Use --full-server baseline or --full-server current once per complete server inventory.";
    }
    fullServers.push(name);
  }
  const retained: RetainedManifest[] = manifests.map(manifest => ({ manifest }));
  for (const entry of paths("retained-renames")) {
    const match = /^([1-5]):(baseline|current):(.+)$/u.exec(entry);
    if (!match || !match[3]) return "Use --retained-renames <number>:<baseline|current>:<file>.";
    const index = Number(match[1]) - 1;
    const source = retained[index];
    const key = match[2] === "baseline" ? "baselineRenames" : "currentRenames";
    if (!source || source[key] !== undefined) {
      return "Supply one rename file per retained manifest and server. Number --retained inputs starting at 1.";
    }
    retained[index] = { ...source, [key]: match[3] };
  }
  return { root, baseline: baseline[0], current: current[0], retained, fullServers };
}
