const MAX_CLEANUP_WAIT_MS = 1000;

/** Unfinished cleanup still owns its resources and can complete in the background. */
export async function waitForUploadCleanup(pending: Promise<void>, onLateError?: (error: unknown) => void): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const finished = await Promise.race([pending.then(() => true), new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), MAX_CLEANUP_WAIT_MS);
    })]);
    if (!finished) void pending.catch((error) => onLateError?.(error)).catch(() => undefined);
    return finished;
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
