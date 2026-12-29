import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAX_TOTAL_DOCUMENT_BYTES } from './config.ts';
import type { DoctorDocumentConfig, LoadedDoctorConfig } from './types.ts';

export function fileUri(uri: unknown) {
  if (typeof uri !== 'string') return;
  try {
    const path = fileURLToPath(uri).replace(/^[a-z]:/, drive => drive.toUpperCase());
    return pathToFileURL(path).href;
  } catch { return; }
}

interface EditorBuffer {
  readonly uri: string;
  readonly text: string;
  readonly version: number;
  readonly bytes: number;
  saved: boolean;
}

export class LiveDocuments {
  private readonly buffers = new Map<string, EditorBuffer>();
  private readonly documents = new Map<string, DoctorDocumentConfig | undefined>();

  configure(loaded: LoadedDoctorConfig | undefined, live: boolean) {
    this.documents.clear();
    // A failed configuration read does not close documents in the editor.
    if (!loaded) return;
    if (live) {
      for (const document of loaded.config.documents) {
        const uri = fileUri(pathToFileURL(resolve(loaded.baseDir, document.path)).href);
        // Multiple declarations of the same normalized URI remain ambiguous.
        if (uri !== undefined) this.documents.set(uri, this.documents.has(uri) ? undefined : document);
      }
    }
    for (const uri of this.buffers.keys()) if (!this.documents.get(uri)) this.buffers.delete(uri);
  }

  tracks(uri: string) {
    return !!this.documents.get(uri) || this.buffers.has(uri);
  }

  current(uri: string) {
    const document = this.documents.get(uri);
    const buffer = this.buffers.get(uri);
    if (document && buffer) return { document, buffer };
  }

  save(uri: string) {
    const buffer = this.buffers.get(uri);
    if (buffer) buffer.saved = true;
  }

  close(uri: string) {
    this.buffers.delete(uri);
  }

  update(uri: string, clientUri: string, version: unknown, text: unknown, opening: boolean) {
    const prior = this.buffers.get(uri);
    if (typeof text !== 'string' || typeof version !== 'number' || !Number.isSafeInteger(version) ||
        (!opening && (!prior || version <= prior.version))) return;
    const used = [...this.buffers.values()].reduce((sum, entry) => sum + entry.bytes, 0) - (prior?.bytes ?? 0);
    const bytes = Buffer.byteLength(text);
    const body = used + bytes > MAX_TOTAL_DOCUMENT_BYTES ? { text: '\0', bytes: 0 } : { text, bytes };
    const buffer = { ...body, version, uri: clientUri, saved: false };
    this.buffers.set(uri, buffer);
    return buffer;
  }
}
