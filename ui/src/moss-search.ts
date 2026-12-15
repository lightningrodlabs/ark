import type { DnaHash } from '@holochain/client';
import type { SearchHit as MossHit, SearchMatch, SearchOptions, SearchSnippet } from '@theweave/api';
import type { ArkIndex, SearchFilters } from './search/index';
import type { DocumentSummary } from './types';
import { mergeRanges, termRanges } from './search/terms';
import { renderedText } from './search/highlight';
import { renderMarkdown } from './render';
import { DOCUMENT_ICON } from './icons';

/**
 * Moss search: the archive answering the search bar of the Moss group it is
 * installed in, through the Weave API's `searchAssets`.
 *
 * The documents are the ones the app's own search (`ArkIndex`) finds, so a
 * document Moss lists is one the app's own search bar would list. Moss sorts
 * the hits of all Tools by time, so they come most recently changed first,
 * and the app's ranking only orders documents changed at the same time. What
 * this adds is the per-document list of places the query occurs, which Moss
 * shows under the document, and the context that opens the document at one
 * of them.
 */

/**
 * What a match's `openContext` holds, and so what the WAL context holds when
 * Moss opens a hit: the terms to mark in the document, and which occurrence
 * of them to scroll to. Attachment matches have no occurrence, because the
 * attachment text is not in the document body.
 */
export interface SearchReveal {
  highlight: string[];
  occurrence?: number;
}

/** Exact matches only: Moss has no way to say that a hit is a near match. */
const FILTERS: SearchFilters = {
  folderId: null,
  folders: [],
  from: null,
  to: null,
  author: null,
  tags: [],
  includeTrashed: false,
  nearMatches: 'never',
};

/**
 * A body's text as the document view shows it: rendered, with the same block
 * breaks the in-document highlighter uses. Occurrences counted in this text
 * are the occurrences the highlighter marks, in the same order, which is what
 * lets `occurrence` point at the right one.
 */
export function bodyText(markdown: string): string {
  const parsed = new DOMParser().parseFromString(renderMarkdown(markdown), 'text/html');
  return renderedText(parsed.body);
}

/**
 * The longest text Moss shows before a match. Moss cuts a longer one and adds
 * its own ellipsis, which would follow ours.
 */
const BEFORE_MAX = 30;
const AFTER_MAX = 80;

/** The match at [start, end) with the part of its line around it. */
export function occurrenceSnippet(text: string, start: number, end: number): SearchSnippet {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const newline = text.indexOf('\n', end);
  const lineEnd = newline === -1 ? text.length : newline;
  const cutBefore = start - lineStart > BEFORE_MAX;
  const from = cutBefore ? start - (BEFORE_MAX - 1) : lineStart;
  const to = Math.min(lineEnd, end + AFTER_MAX);
  return {
    before: (cutBefore ? '…' : '') + text.slice(from, start).trimStart(),
    match: text.slice(start, end),
    after: text.slice(end, to).trimEnd() + (to < lineEnd ? '…' : ''),
  };
}

/**
 * When a document last changed, in ms, from the zome's `updated_at` (an
 * action timestamp, in microseconds). Undefined when there is no time.
 */
export function lastModifiedOf(doc: DocumentSummary): number | undefined {
  const at = doc.updated_at;
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? Math.floor(at / 1000) : undefined;
}

/**
 * The documents that match `query`, as Moss search hits: one per document,
 * most recently changed first, documents without a time last, and the app's
 * ranking between documents changed at the same time. The limit cuts after
 * that sort. Each hit has the places its body and attachments contain the
 * query. A document found only by its title or tags has no matches.
 *
 * `textOf` is only called for hits that keep matches, so a Moss that asks
 * for none (`maxMatchesPerHit: 0`, the legacy `search`) renders nothing.
 */
export function mossSearch(
  index: ArkIndex,
  query: string,
  options: SearchOptions,
  dnaHash: DnaHash,
  textOf: (markdown: string) => string = bodyText,
): MossHit[] {
  if (!query.trim()) return [];
  // An exclusion-only query (`-draft`) lists documents for what they do NOT
  // contain. That is a browse, not a search, and Moss has no use for it.
  const found = index
    .search(query, FILTERS)
    .hits.filter((hit) => hit.highlight.length > 0)
    .map((hit, rank) => ({ hit, rank, lastModified: lastModifiedOf(hit.doc) }));
  // Array.sort is stable, but the rank makes the tie-break explicit.
  found.sort(
    (a, b) => (b.lastModified ?? -Infinity) - (a.lastModified ?? -Infinity) || a.rank - b.rank,
  );

  const out: MossHit[] = [];
  for (const { hit, lastModified } of found.slice(0, Math.max(0, options.limit))) {
    const result: MossHit = {
      wal: { hrl: [dnaHash, hit.doc.original] },
      assetInfo: { name: hit.doc.meta.title || '(untitled)', icon_src: DOCUMENT_ICON },
    };
    if (lastModified !== undefined) result.lastModified = lastModified;
    if (options.maxMatchesPerHit > 0) {
      const highlight = hit.highlight;
      const matches: SearchMatch[] = [];
      let total = 0;
      const keep = (match: SearchMatch) => {
        total++;
        if (matches.length < options.maxMatchesPerHit) matches.push(match);
      };

      const body = textOf(hit.doc.body);
      mergeRanges(termRanges(body, highlight)).forEach(([start, end], occurrence) => {
        const openContext: SearchReveal = { highlight, occurrence };
        keep({ snippet: occurrenceSnippet(body, start, end), openContext });
      });
      for (const attachment of index.attachmentTexts(hit.doc.original)) {
        for (const [start, end] of mergeRanges(termRanges(attachment.text, highlight))) {
          const openContext: SearchReveal = { highlight };
          keep({ snippet: occurrenceSnippet(attachment.text, start, end), label: attachment.name, openContext });
        }
      }

      if (matches.length) result.matches = matches;
      if (total > matches.length) result.matchCount = total;
    }
    out.push(result);
  }
  return out;
}

/**
 * The reveal a WAL context asks for, from a Moss search match (see
 * `SearchReveal`). The context comes from outside, so its shape is checked;
 * anything else, such as the `{ view: 'rendered' }` of old pocket items, is
 * no reveal at all.
 */
export function revealOf(context: unknown): SearchReveal | undefined {
  const raw = context as { highlight?: unknown; occurrence?: unknown } | null | undefined;
  const highlight = raw?.highlight;
  if (!Array.isArray(highlight) || highlight.length === 0) return undefined;
  if (!highlight.every((t) => typeof t === 'string' && t)) return undefined;
  const occurrence = raw!.occurrence;
  return typeof occurrence === 'number' && Number.isInteger(occurrence) && occurrence >= 0
    ? { highlight, occurrence }
    : { highlight };
}
