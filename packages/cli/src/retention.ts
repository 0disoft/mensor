import type { RetainedManifest, RetentionInputs } from "@0disoft/mensor-compiler";

export const retentionFlags = ["retained", "retained-renames", "full-server"] as const;

export const retentionUsage = "Use retention-check --baseline <file> --current <file> --retained <file> (1 to 5) [--json | --explain]. Use --retained-renames for one pair.";

export function retentionOptions(
  root: string, values: Readonly<Record<string, unknown>>,
): RetentionInputs | string {
  const allowed = new Set<string>([...retentionFlags, "baseline", "current", "json", "explain"]);
  const paths = (key: string): string[] => {
    const paths = values[key];
    return Array.isArray(paths) && paths.every(v => typeof v === "string") ? paths : [];
  };
  const baseline = paths("baseline"), current = paths("current"), manifests = paths("retained");
  const issue = (human: string, message = retentionUsage) => values["json"] ? message : human;
  const unsupported = Object.keys(values).find(key => !allowed.has(key));
  if (unsupported) {
    // Only option names accepted by the strict CLI parser reach this branch.
    const example = unsupported === "renames" ? "--retained-renames 1:current:moves.json"
      : "retention-check --baseline old.json --current new.json --retained older.json";
    return issue("--" + unsupported + " is not supported by retention-check. Example: " + example);
  }
  if (baseline.length !== 1 || !baseline[0]) {
    return issue("--baseline requires a non-empty path exactly once. Example: --baseline old.json");
  }
  if (current.length !== 1 || !current[0]) {
    return issue("--current requires a non-empty path exactly once. Example: --current new.json");
  }
  if (manifests.length < 1 || manifests.length > 5 || manifests.some(file => !file)) {
    return issue("--retained requires 1 to 5 non-empty paths, one per flag. Example: --retained older.json");
  }
  const fullServers: ("baseline" | "current")[] = [];
  for (const name of paths("full-server")) {
    if ((name !== "baseline" && name !== "current") || fullServers.includes(name)) {
      return issue("--full-server accepts baseline or current once per complete inventory. Example: --full-server current",
        "Use --full-server baseline or --full-server current once per complete server inventory.");
    }
    fullServers.push(name);
  }
  const retained: RetainedManifest[] = manifests.map(manifest => ({ manifest }));
  for (const entry of paths("retained-renames")) {
    const match = /^([1-5]):(baseline|current):(.+)$/u.exec(entry);
    if (!match || !match[3]) {
      return issue("--retained-renames requires a number, server and path. Example: --retained-renames 1:current:moves.json",
        "Use --retained-renames <number>:<baseline|current>:<file>.");
    }
    const index = Number(match[1]) - 1;
    const source = retained[index];
    const key = match[2] === "baseline" ? "baselineRenames" : "currentRenames";
    if (!source || source[key] !== undefined) {
      const reason = source ? "can be used only once per retained manifest and server."
        : retained.length === 1 ? "requires manifest number 1 when only one manifest is retained."
        : "requires a retained manifest number from 1 to " + retained.length + ".";
      return issue("--retained-renames " + reason + " Example: --retained-renames 1:current:moves.json",
        "Supply one rename file per retained manifest and server. Number --retained inputs starting at 1.");
    }
    retained[index] = { ...source, [key]: match[3] };
  }
  return { root, baseline: baseline[0], current: current[0], retained, fullServers };
}
