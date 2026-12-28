import type { RolloutBatch } from "@0disoft/mensor-compiler/migration-v1";

export function batchExitCode(report: RolloutBatch): number {
  let code = 0;
  for (const row of report.candidates) {
    if (row.status === "io-error") return 3;
    if (row.status === "invalid" || row.status === "manual") code = 2;
    else if (row.status !== "verified" && !code) code = 1;
  }
  return code;
}

export function formatBatch(report: RolloutBatch): string {
  const lines = [
    "Baseline " + report.baseline + "  index " + report.baselineIndex,
    "Current  " + report.current + "  index " + report.currentIndex,
    " #  Status     Candidate SHA-256  First conflict or error",
  ];
  for (const row of report.candidates) {
    const detail = "code" in row ? row.code : row.conflict
      ? row.conflict.direction + " step " + row.conflict.step : "-";
    const hash = row.digest?.slice(7, 23) ?? "-";
    lines.push(String(row.number).padStart(2) + "  " + row.status.padEnd(9) + "  " + hash.padEnd(16) + "  " + detail);
  }
  for (const finding of report.findings) lines.push("Finding: " + JSON.stringify(finding));
  for (const check of report.manualChecks) lines.push("Check: " + JSON.stringify(check));
  return lines.join("\n") + "\n";
}
