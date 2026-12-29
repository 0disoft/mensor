import { collectRedactedHtml, type CollectRenderedHtmlOptions, type RenderedCollection, type RenderedSnapshotSelection } from '../doctor/capture.ts';
export { redactCapturedHtml } from '../doctor/capture-redaction.ts';

export interface FrameworkCaptureSelection extends RenderedSnapshotSelection {
  /** An invalid-form state may explicitly expect 422; unexpected statuses always fail. */
  readonly expectedStatus?: number;
}
export interface FrameworkCaptureContext { readonly request: Request; readonly signal: AbortSignal }
export interface FrameworkCaptureOptions extends Omit<CollectRenderedHtmlOptions, 'selections' | 'render' | 'fetch'> {
  readonly selections: readonly FrameworkCaptureSelection[];
  /** Additional named control values to remove. Protocol tokens and password inputs are always redacted. */
  readonly redactFields?: readonly string[];
}
export interface FrameworkRenderedCollection extends RenderedCollection {
  readonly framework: 'hono' | 'astro' | 'sveltekit';
  readonly redaction: Readonly<{ mode: 'control-values'; fields: readonly string[]; controls: number }>;
}

type Renderer = (selection: FrameworkCaptureSelection, context: FrameworkCaptureContext) => string | Response | Promise<string | Response>;

async function collectFrameworkHtml(framework: FrameworkRenderedCollection['framework'], options: FrameworkCaptureOptions, render: Renderer): Promise<FrameworkRenderedCollection> {
  const selections = options.selections.map((selection) => Object.freeze({ ...selection, expectedStatus: selection.expectedStatus ?? 200 }));
  const byId = new Map(selections.map((selection) => [selection.id, selection]));
  const collection = await collectRedactedHtml({ ...options, selections,
    render: (selection, { signal }) => {
      const request = new Request(selection.url, { method: 'GET', headers: { Accept: 'text/html' }, signal });
      return render(byId.get(selection.id)!, Object.freeze({ request, signal }));
    },
  }, framework);
  const controls = collection.snapshots.reduce((total, snapshot) => total + snapshot.capture.controls, 0);
  const snapshots = collection.snapshots.map(({ capture: _, ...snapshot }) => Object.freeze(snapshot));
  return Object.freeze({ format: 'typehtml-rendered-snapshots/1', applicationCompleteness: collection.applicationCompleteness,
    framework, snapshots: Object.freeze(snapshots), redaction: Object.freeze({ mode: 'control-values', fields: collection.redactedFields, controls }) });
}

/** Host calls its already initialized Hono app; TypeHTML starts no server or application import. */
export function collectHonoHtml(options: FrameworkCaptureOptions & Readonly<{
  request: (request: Request, selection: FrameworkCaptureSelection, context: FrameworkCaptureContext) => Response | Promise<Response>;
}>): Promise<FrameworkRenderedCollection> {
  const request = options.request;
  return collectFrameworkHtml('hono', options, (selection, context) => Reflect.apply(request, options, [context.request, selection, context]));
}

/** Host owns the Astro component/container and selected props. */
export function collectAstroHtml(options: FrameworkCaptureOptions & Readonly<{ render: Renderer }>): Promise<FrameworkRenderedCollection> {
  const render = options.render;
  return collectFrameworkHtml('astro', options, (selection, context) => Reflect.apply(render, options, [selection, context]));
}

/** Host owns the SvelteKit Server/respond callback and request platform context. */
export function collectSvelteKitHtml(options: FrameworkCaptureOptions & Readonly<{
  respond: (request: Request, selection: FrameworkCaptureSelection, context: FrameworkCaptureContext) => Response | Promise<Response>;
}>): Promise<FrameworkRenderedCollection> {
  const respond = options.respond;
  return collectFrameworkHtml('sveltekit', options, (selection, context) => Reflect.apply(respond, options, [context.request, selection, context]));
}
