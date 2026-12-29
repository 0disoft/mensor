import { decodeStrictJson } from '../contract/strict-json-data.ts';

/** Restricted declaration-file grammar. No import, expression or initializer is executed. */
export function extractDeclaration(text: string) {
  function unsupported(): never {
    throw new TypeError('manual migration required for non-literal declarations');
  }
  if (text.length > 2 * 1024 * 1024) return unsupported();
  const scanner =
    /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[a-zA-Z_$][\w$]*|-?(?:0|[1-9]\d*)|[{}[\]():,;*=]/y;
  let i = 0;
  function peek(): string {
    while (i < text.length) {
      scanner.lastIndex = i;
      const token = scanner.exec(text)?.[0];
      if (!token) return unsupported();
      if (!/^[\s/]/.test(token)) return token;
      i += token.length;
    }
    return '';
  }
  function take(expected?: string) {
    const token = peek();
    if (!token || (expected !== undefined && token !== expected)) return unsupported();
    i += token.length;
    return token;
  }
  function quoted(token: string): string {
    if (token.startsWith('"')) return JSON.parse(token);
    if (!token.startsWith("'") || token.includes('\\')) return unsupported();
    return token.slice(1, -1);
  }
  function literal(depth: number): unknown {
    if (depth > 64) return unsupported();
    const first = take();
    if (first === '{' || first === '[') {
      const array: unknown[] = [];
      const object: Record<string, unknown> = Object.create(null);
      const end = first === '{' ? '}' : ']';
      while (peek() !== end) {
        if (first === '[') array.push(literal(depth + 1));
        else {
          const key = take();
          const name = /^[a-zA-Z_$]/.test(key) ? key : quoted(key);
          if (Object.hasOwn(object, name)) return unsupported();
          take(':');
          object[name] = literal(depth + 1);
        }
        if (peek() !== end) take(',');
      }
      take(end);
      return first === '{' ? object : array;
    }
    if (/^(?:true|false|-?\d+)$/.test(first)) return decodeStrictJson(first, { integerOnly: true });
    return quoted(first);
  }
  if (peek() === 'import') {
    take();
    take('{');
    while (peek() !== '}') {
      if (!/^[a-zA-Z_$]/.test(take())) return unsupported();
      if (peek() !== '}') take(',');
    }
    take('}');
    take('from');
    if (quoted(take()) !== '@0disoft/typehtml') return unsupported();
    if (peek() === ';') take();
  }
  if (peek() === 'export') take();
  take('const');
  if (!/^[a-zA-Z_$]/.test(take())) return unsupported();
  take('=');
  const factory = take();
  if (!['defineForm', 'defineFormContract', 'defineWireForm'].includes(factory)) return unsupported();
  take('(');
  const data = literal(0);
  if (peek() === 'as') {
    take();
    take('const');
  }
  take(')');
  if (peek() === ';') take();
  if (peek() || !data || typeof data !== 'object' || Array.isArray(data)) return unsupported();
  return {
    format:
      factory === 'defineForm'
        ? 'typehtml-form/1'
        : factory === 'defineWireForm'
          ? 'typehtml-wire-form/1'
          : 'typehtml-form/2',
    ...data,
  };
}
