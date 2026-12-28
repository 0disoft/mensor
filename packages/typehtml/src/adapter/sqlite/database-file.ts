import { closeSync, openSync } from 'node:fs';

export function createPrivateDatabaseFile(filename: string): void {
  if (process.platform === 'win32' || !filename || filename === ':memory:') return;
  let fd: number;
  try {
    fd = openSync(filename, 'wx', 0o600);
  } catch (error) {
    // Existing databases may have deliberately provisioned permissions.
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return;
    throw error;
  }
  closeSync(fd);
}
