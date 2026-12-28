import { encodeRowKey } from '../form/row-address.ts';

export type Address = readonly ({ field: string } | { row: string })[];
export type Issue = { address: Address; code: string };

export function controlName(address: Address) {
  let name = '';
  for (const part of address) {
    if (!part || typeof part !== 'object' || Object.keys(part).length !== 1) throw new TypeError('invalid address');
    if (
      'field' in part &&
      typeof part.field === 'string' &&
      /^[A-Za-z]\w*$/.test(part.field) &&
      !['constructor', 'prototype'].includes(part.field)
    ) {
      name += (name ? '.' : '') + part.field;
    } else if ('row' in part && name && !name.endsWith('}')) name += '{' + encodeRowKey(part.row) + '}';
    else throw new TypeError('invalid address');
  }
  return name;
}
