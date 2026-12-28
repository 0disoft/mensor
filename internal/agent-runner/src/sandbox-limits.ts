interface ResourceLimitsInput {
  readonly memoryMiB?: unknown;
  readonly cpuCount?: unknown;
  readonly pidsLimit?: unknown;
}

interface SandboxLimitsInput extends ResourceLimitsInput {
  readonly timeoutMs?: unknown;
  readonly maxInputBytes?: unknown;
  readonly maxOutputBytes?: unknown;
}

export function validateResourceLimits(limits: ResourceLimitsInput, prefix = "limits.") {
  return {
    memoryMiB: requireInteger(limits.memoryMiB, 64, 16_384, prefix + "memoryMiB"),
    cpuCount: requireInteger(limits.cpuCount, 1, 16, prefix + "cpuCount"),
    pidsLimit: requireInteger(limits.pidsLimit, 16, 4_096, prefix + "pidsLimit"),
  };
}

export function validateSandboxLimits(limits: SandboxLimitsInput, prefix = "limits.") {
  return {
    timeoutMs: requireInteger(limits.timeoutMs, 1, 300_000, prefix + "timeoutMs"),
    maxInputBytes: requireInteger(limits.maxInputBytes, 1, 65_536, prefix + "maxInputBytes"),
    maxOutputBytes: requireInteger(limits.maxOutputBytes, 1, 1_048_576, prefix + "maxOutputBytes"),
    ...validateResourceLimits(limits, prefix),
  };
}

function requireInteger(value: unknown, minimum: number, maximum: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}
