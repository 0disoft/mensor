import type { FormEntry } from '../runtime/wire.ts';

interface Link {
  entry: FormEntry;
  prev?: Link;
  next?: Link;
}
export function prefixes(key: string) {
  const result: string[] = [];
  for (let at = key.indexOf('}.'); at >= 0; at = key.indexOf('}.', at + 2)) result.push(key.slice(0, at + 2));
  return result;
}
/** Keep repeated values in submission order, including interleaved groups. */
export class EntryList {
  // Initial and append-only membership already follows submission order.
  private dirty = new Set<string>();
  private first?: Link;
  private last?: Link;
  private index = new Map<string, Set<Link>>();
  length = 0;
  constructor(entries: readonly FormEntry[]) {
    this.insert(entries);
  }
  private keys(key: string) {
    return [key, ...prefixes(key)];
  }
  private ordered(key: string) {
    const set = this.index.get(key);
    if (!set) return [];
    if (!this.dirty.has(key) || set.size === 1) return [...set];
    const links: Link[] = [];
    for (let p = this.first; p && links.length < set.size; p = p.next) if (set.has(p)) links.push(p);
    return links;
  }
  has(key: string) {
    return this.index.has(key);
  }
  insert(entries: readonly FormEntry[], before?: Link) {
    for (const entry of entries) {
      const prev = before ? before.prev : this.last;
      const link = { entry, prev, next: before };
      if (prev) prev.next = link;
      else this.first = link;
      if (before) before.prev = link;
      else this.last = link;
      for (const key of this.keys(entry.key)) {
        let set = this.index.get(key);
        if (!set) this.index.set(key, (set = new Set()));
        else if (before) this.dirty.add(key);
        set.add(link);
      }
      this.length++;
    }
  }
  remove(key: string, preserveParent = true) {
    const links = this.ordered(key);
    // Unsetting the final field of a row must preserve the nearest surviving ancestor.
    const parent = preserveParent
      ? prefixes(key).findLast((prefix) => (this.index.get(prefix)?.size ?? 0) > links.length)
      : undefined;
    const keepPosition = parent && links.length && this.head(parent) === links[0];
    const previous = links[0]?.prev;
    for (const link of links) {
      if (link.prev) link.prev.next = link.next;
      else this.first = link.next;
      if (link.next) link.next.prev = link.prev;
      else this.last = link.prev;
      for (const part of this.keys(link.entry.key)) {
        const set = this.index.get(part)!;
        set.delete(link);
        if (!set.size) {
          this.index.delete(part);
          this.dirty.delete(part);
        }
      }
      this.length--;
    }
    // Decoding uses the first surviving member to determine each row's position.
    if (parent && keepPosition) {
      const survivor = this.head(parent);
      const anchor = previous ? previous.next : this.first;
      if (anchor && survivor && anchor !== survivor) {
        const ancestors = prefixes(parent).map((prefix) => prefix.slice(0, prefix.lastIndexOf('{') + 1));
        for (let p: Link | undefined = anchor; p && p !== survivor; p = p.next) {
          const intervening = p.entry.key;
          if (!ancestors.some((collection) => intervening.startsWith(collection))) continue;
          // The survivor is already first in every index it belongs to.
          if (survivor.prev) survivor.prev.next = survivor.next;
          if (survivor.next) survivor.next.prev = survivor.prev;
          else this.last = survivor.prev;
          survivor.prev = previous;
          survivor.next = anchor;
          anchor.prev = survivor;
          if (previous) previous.next = survivor;
          else this.first = survivor;
          break;
        }
      }
    }
    return links.map((l) => l.entry);
  }
  replace(key: string, entries: FormEntry[]) {
    const first = this.index.get(key)?.values().next().value;
    const prev = first?.prev;
    this.remove(key, entries.length === 0);
    this.insert(entries, first ? (prev ? prev.next : this.first) : undefined);
  }
  head(key: string) {
    return this.dirty.has(key) ? this.ordered(key)[0] : this.index.get(key)?.values().next().value;
  }
  array() {
    const result: FormEntry[] = [];
    for (let p = this.first; p; p = p.next) result.push(p.entry);
    return result;
  }
}
