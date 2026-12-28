import { WireError } from '../runtime/wire.ts';
import type { Fields } from './graph.ts';
import { resolveField, fieldName } from './decode.ts';

export function filePolicy(fields: Fields) {
  const totals = new Map<string, { count: number; bytes: number }>();
  return {
    accepts: (name: string) => resolveField(fields, name)?.node.type === 'file',
    open(name: string) {
      const resolved = resolveField(fields, name);
      if (!resolved || resolved.node.type !== 'file') throw new WireError(400, 'UNEXPECTED_FILE');
      const limits: { total: { count: number; bytes: number }; bytes?: number }[] = [];
      function charge(key: string, max?: number, bytes?: number) {
        const total = totals.get(key) ?? { count: 0, bytes: 0 };
        totals.set(key, total);
        if (++total.count > (max ?? Infinity)) throw new WireError(413, 'GROUP_FILE_COUNT');
        limits.push({ total, bytes });
      }
      let current = fields;
      for (const [i, part] of resolved.address.entries()) {
        if (!('field' in part)) continue;
        const node = current[part.field]!;
        if (node.type !== 'collection') continue;
        charge(fieldName(resolved.address.slice(0, i + 1)), node.maxFiles, node.maxBytes);
        charge(fieldName(resolved.address.slice(0, i + 2)), node.rowFiles, node.rowBytes);
        current = node.fields;
      }
      return (size: number) => {
        for (const { total, bytes } of limits)
          if ((total.bytes += size) > (bytes ?? Infinity)) throw new WireError(413, 'GROUP_FILE_BYTES');
      };
    },
  };
}
