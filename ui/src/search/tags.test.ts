import { describe, expect, it } from 'vitest';
import { tagCounts, tagsOf } from './tags';
import type { DocumentSummary } from '../types';

const doc = (tags?: string): DocumentSummary =>
  ({ meta: tags === undefined ? { title: 't' } : { title: 't', tags } }) as any;

describe('tagsOf', () => {
  it('splits the stored string and drops blanks', () => {
    expect(tagsOf({ tags: 'unyt,  Peer Chat, ,tech-doc' })).toEqual(['unyt', 'Peer Chat', 'tech-doc']);
    expect(tagsOf({})).toEqual([]);
  });
});

describe('tagCounts', () => {
  it('counts documents per tag, folding case, most used first', () => {
    const counts = tagCounts([
      doc('Holochain, unyt'),
      doc('holochain'),
      doc('holochain, holochain'),
      doc(),
    ]);
    expect(counts).toEqual([
      { key: 'holochain', label: 'holochain', count: 3 },
      { key: 'unyt', label: 'unyt', count: 1 },
    ]);
  });
});
