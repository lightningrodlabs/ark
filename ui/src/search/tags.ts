import type { DocumentSummary, Meta } from '../types';

/**
 * Tags are one comma-separated string in a document's metadata (`tags: "a, b"`
 * — see the importer), because the DNA's meta map is string to string. This is
 * the one place that splits it back apart.
 */
export function tagsOf(meta: Meta): string[] {
  return (meta.tags ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Tags are matched without regard to case: `Holochain` and `holochain` are one tag. */
export const tagKey = (tag: string) => tag.toLowerCase();

export interface TagCount {
  /** Lower-cased; what a filter stores and compares. */
  key: string;
  /** The spelling used most often, for display. */
  label: string;
  count: number;
}

/** Every tag in the corpus with how many documents carry it, most used first. */
export function tagCounts(docs: Iterable<DocumentSummary>): TagCount[] {
  const byKey = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const doc of docs) {
    for (const key of new Set(tagsOf(doc.meta).map(tagKey))) {
      const entry = byKey.get(key) ?? { count: 0, spellings: new Map() };
      entry.count++;
      byKey.set(key, entry);
    }
    for (const tag of tagsOf(doc.meta)) {
      const spellings = byKey.get(tagKey(tag))!.spellings;
      spellings.set(tag, (spellings.get(tag) ?? 0) + 1);
    }
  }
  return [...byKey.entries()]
    .map(([key, { count, spellings }]) => ({
      key,
      label: [...spellings.entries()].sort((a, b) => b[1] - a[1])[0][0],
      count,
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}
