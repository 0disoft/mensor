const orderPrefix = '_bc_order.';
const rowAddress = /^([^{}]+)\{([A-Za-z0-9_-]{1,342})\}\.(.+)$/u;

/** This token identifies a row in one form. It does not confer permissions. */
export function encodeRowKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0 || !key.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(key) || Array.from(key).length > 64) throw new TypeError('invalid row key');
  return btoa(String.fromCharCode(...new TextEncoder().encode(key))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function decodeRowKey(token: string): string | undefined {
  if (!/^[A-Za-z0-9_-]{1,342}$/.test(token)) return;
  try {
    const key = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(token.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0)));
    if (encodeRowKey(key) === token) return key;
  } catch { /* A non-canonical token cannot identify a row. */ }
}

export function keyedFieldName(collection: string, key: string, member: string): string {
  if (!collection || !member || /[{}]/.test(collection + member)) throw new TypeError('invalid keyed field address');
  return `${collection}{${encodeRowKey(key)}}.${member}`;
}

export function splitRowAddress(name: string) {
  const match = rowAddress.exec(name);
  if (match === null) return;
  return { collection: match[1]!, token: match[2]!, member: match[3]! };
}

export function rowOrderName(collection: string) { return orderPrefix + collection; }
export function rowOrderCollection(name: string) { return name.startsWith(orderPrefix) ? name.slice(orderPrefix.length) : undefined; }

export function formatCollectionFieldId(collection: string, key: string, member: string): string {
  return `row-${Array.from(JSON.stringify([collection, key, member]), character => character.codePointAt(0)!.toString(16)).join('-')}`;
}

export function getKeyedRowOrderProps(collection: string, key: string) {
  return { type: 'hidden' as const, name: rowOrderName(collection), value: encodeRowKey(key) };
}

/** Attributes shared by custom server markup and rows inserted in the browser. */
export function getKeyedRowProps(collection: string, key: string, rowKey: string) {
  const order = getKeyedRowOrderProps(collection, key);
  const field = (member: string) => ({
    name: keyedFieldName(collection, key, member),
    id: formatCollectionFieldId(collection, key, member),
  });
  return { order, identity: { type: 'hidden' as const, ...field(rowKey), value: key }, field };
}
