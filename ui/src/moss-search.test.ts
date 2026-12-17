import { describe, expect, it } from 'vitest';
import { ArkIndex } from './search/index';
import { bodyText, mossSearch, occurrenceSnippet, revealOf } from './moss-search';
import type { DocumentSummary } from './types';

const hash = (n: number) => new Uint8Array([132, 41, 36, n, n, n]) as any;
const DNA = new Uint8Array([132, 45, 36, 9]) as any;

const doc = (
  n: number,
  title: string,
  body: string,
  extra: Record<string, string> = {},
  updated_at = 0,
): DocumentSummary => ({
  original: hash(n),
  latest: hash(n),
  author: hash(n),
  created_at: updated_at,
  updated_at,
  body,
  meta: { title, date: `2024-01-0${n}`, ...extra },
});

function indexOf(docs: DocumentSummary[], trashed: DocumentSummary[] = []): ArkIndex {
  const index = new ArkIndex();
  index.rebuild([...docs, ...trashed]);
  index.setTrashed(new Set(trashed.map((d) => index.keyOf(d.original))));
  return index;
}

const OPTIONS = { limit: 10, maxMatchesPerHit: 5 };
const FILTERS_FOR_TEST = {
  folderId: null,
  folders: [],
  from: null,
  to: null,
  author: null,
  tags: [],
  includeTrashed: false,
  nearMatches: 'never' as const,
};

describe('mossSearch', () => {
  it('returns one hit per document with every place the query occurs', () => {
    const index = indexOf([
      doc(1, 'Roof repairs', 'The **roof** leaked.\n\nWe fixed the roof in May.'),
      doc(2, 'Garden', 'Nothing about it.'),
    ]);
    const hits = mossSearch(index, 'roof', OPTIONS, DNA);
    expect(hits).toHaveLength(1);
    expect(hits[0].wal.hrl[0]).toBe(DNA);
    expect(hits[0].wal.hrl[1]).toEqual(hash(1));
    expect(hits[0].assetInfo.name).toBe('Roof repairs');
    // Matched against the rendered text, so markdown syntax is not in the snippet.
    expect(hits[0].matches!.map((m) => m.snippet)).toEqual([
      { before: 'The ', match: 'roof', after: ' leaked.' },
      { before: 'We fixed the ', match: 'roof', after: ' in May.' },
    ]);
    expect(hits[0].matches!.map((m) => m.openContext)).toEqual([
      { highlight: ['roof'], occurrence: 0 },
      { highlight: ['roof'], occurrence: 1 },
    ]);
    expect(hits[0].matchCount).toBeUndefined();
  });

  it('keeps at most maxMatchesPerHit matches and reports the total', () => {
    const index = indexOf([doc(1, 'Well', Array(8).fill('The well.').join('\n\n'))]);
    const [hit] = mossSearch(index, 'well', { limit: 10, maxMatchesPerHit: 3 }, DNA);
    expect(hit.matches).toHaveLength(3);
    expect(hit.matchCount).toBe(8);
  });

  it('gives no matches for a document found only by its title', () => {
    const index = indexOf([doc(1, 'Budget', 'Numbers only.')]);
    const [hit] = mossSearch(index, 'budget', OPTIONS, DNA);
    expect(hit.assetInfo.name).toBe('Budget');
    expect(hit.matches).toBeUndefined();
  });

  it('labels a match in an attachment with the attachment name', () => {
    const index = indexOf([doc(1, 'Meeting', 'Agenda attached.')]);
    index.setAttachmentText(hash(1), 'minutes.txt', 'The treasurer reported.');
    const [hit] = mossSearch(index, 'treasurer', OPTIONS, DNA);
    expect(hit.matches).toEqual([
      {
        snippet: { before: 'The ', match: 'treasurer', after: ' reported.' },
        label: 'minutes.txt',
        openContext: { highlight: ['treasurer'] },
      },
    ]);
  });

  it('leaves out trashed documents, honours the limit, and answers nothing for an empty query', () => {
    const index = indexOf(
      [doc(1, 'A', 'pump one'), doc(2, 'B', 'pump two'), doc(3, 'C', 'pump three')],
      [doc(4, 'D', 'pump four')],
    );
    expect(mossSearch(index, 'pump', OPTIONS, DNA)).toHaveLength(3);
    expect(mossSearch(index, 'pump', { limit: 2, maxMatchesPerHit: 5 }, DNA)).toHaveLength(2);
    expect(mossSearch(index, '  ', OPTIONS, DNA)).toEqual([]);
    expect(mossSearch(index, '-pump', OPTIONS, DNA)).toEqual([]);
  });

  it('gives each hit its last change in ms, from the microsecond action timestamp', () => {
    const index = indexOf([doc(1, 'A', 'pump', {}, 1_700_000_000_123_456), doc(2, 'B', 'pump')]);
    const hits = mossSearch(index, 'pump', OPTIONS, DNA);
    expect(hits.map((h) => h.lastModified)).toEqual([1_700_000_000_123, undefined]);
    expect('lastModified' in hits[1]).toBe(false);
  });

  it('sorts most recent first, documents without a time last, then cuts to the limit', () => {
    const index = indexOf([
      // Title matches rank first in the app's own search; time still wins.
      doc(1, 'pump', 'pump', {}, 1_000_000),
      doc(2, 'B', 'pump', {}, 3_000_000),
      doc(3, 'C', 'pump'),
      doc(4, 'D', 'pump', {}, 2_000_000),
    ]);
    const names = (limit: number) =>
      mossSearch(index, 'pump', { limit, maxMatchesPerHit: 5 }, DNA).map((h) => h.assetInfo.name);
    expect(names(10)).toEqual(['B', 'D', 'pump', 'C']);
    expect(names(2)).toEqual(['B', 'D']);
  });

  it('keeps the app ranking between documents changed at the same time', () => {
    const index = indexOf([doc(1, 'B', 'pump', {}, 5_000_000), doc(2, 'pump', 'pump', {}, 5_000_000)]);
    const ranked = index.search('pump', { ...FILTERS_FOR_TEST }).hits.map((h) => h.doc.meta.title);
    const hits = mossSearch(index, 'pump', OPTIONS, DNA);
    expect(hits.map((h) => h.assetInfo.name)).toEqual(ranked);
    expect(ranked[0]).toBe('pump');
  });

  it('does not render bodies when no matches are wanted', () => {
    const index = indexOf([doc(1, 'A', 'pump')]);
    let rendered = 0;
    const hits = mossSearch(index, 'pump', { limit: 10, maxMatchesPerHit: 0 }, DNA, (md) => {
      rendered++;
      return bodyText(md);
    });
    expect(hits).toHaveLength(1);
    expect(hits[0].matches).toBeUndefined();
    expect(rendered).toBe(0);
  });
});

describe('occurrenceSnippet', () => {
  it('keeps to the line and shortens long context with an ellipsis', () => {
    const text = `first line\n${'x'.repeat(50)} target ${'y'.repeat(100)}\nlast`;
    const at = text.indexOf('target');
    const s = occurrenceSnippet(text, at, at + 6);
    expect(s.match).toBe('target');
    expect(s.before.startsWith('…')).toBe(true);
    expect(s.before.length).toBeLessThanOrEqual(30);
    expect(s.after.endsWith('…')).toBe(true);
    expect(s.after).not.toContain('last');
  });
});

describe('revealOf', () => {
  it('reads highlight terms and an occurrence from a WAL context', () => {
    expect(revealOf({ highlight: ['roof'], occurrence: 2 })).toEqual({ highlight: ['roof'], occurrence: 2 });
    expect(revealOf({ highlight: ['roof'] })).toEqual({ highlight: ['roof'] });
  });

  it('ignores anything else', () => {
    expect(revealOf(undefined)).toBeUndefined();
    expect(revealOf({ view: 'rendered' })).toBeUndefined();
    expect(revealOf({ highlight: [] })).toBeUndefined();
    expect(revealOf({ highlight: 'roof' })).toBeUndefined();
    expect(revealOf({ highlight: ['roof'], occurrence: -1 })).toEqual({ highlight: ['roof'] });
    expect(revealOf({ highlight: ['roof', 3] })).toBeUndefined();
  });
});
