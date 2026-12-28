import { keys } from '../v2/graph.ts';

export const features = ['field-id/1', 'generation/1', 'atomic-commit/1', 'result/5'] as const;
export type Extensions = Readonly<Record<string, unknown>>;
export function extensions(data: unknown) {
  keys(data);
  if (
    data &&
    typeof data === 'object' &&
    'required' in data &&
    (!Array.isArray(data.required) || data.required.some((v) => !features.includes(v)))
  )
    throw new TypeError('unsupported required feature');
}
