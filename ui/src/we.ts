import { CellType, type AppClient, type DnaHash } from '@holochain/client';
import type { AppletServices, RecordInfo, SearchHit, SearchOptions, WAL } from '@theweave/api';
import { ArkClient, ROLE_NAME } from './ark-client';
import { DOCUMENT_ICON } from './icons';
import { mossSearch } from './moss-search';
import type { ArkIndex } from './search/index';
import { reconcile } from './reconcile';
import { DocumentStore } from './stores/documents.svelte';
import { SearchStore } from './stores/search.svelte';
import { TreeStore } from './stores/tree.svelte';

/** The index Moss search reads, and the DNA its hits point into. */
interface SearchSource {
  index: ArkIndex;
  dnaHash: DnaHash;
}

/**
 * The main view's own index, when Moss searches in the window that shows it.
 * It is already complete and kept current by signals and the reconcile, so
 * search reads it instead of loading the archive a second time. A promise,
 * because a search can arrive while the main view is still loading.
 */
let shared: Promise<SearchSource> | undefined;

/**
 * The index search keeps for itself, in a window without the main view. Built
 * on the first search; each later search catches it up with the same cheap
 * reconcile the main view runs on a timer.
 */
let own:
  | Promise<{ source: SearchSource; tree: TreeStore; store: DocumentStore; search: SearchStore }>
  | undefined;

/** Called by the main view: with its index once it starts loading, with nothing when it goes. */
export function setSearchSource(source: Promise<SearchSource> | undefined): void {
  shared = source;
}

async function startOwn(appletClient: AppClient) {
  const info = await appletClient.appInfo();
  const cell = info?.cell_info[ROLE_NAME]?.find((c) => c.type === CellType.Provisioned);
  if (cell?.type !== CellType.Provisioned) throw new Error('ark cell not found');
  const ark = new ArkClient(appletClient);
  const tree = new TreeStore(ark);
  const store = new DocumentStore(ark);
  const search = new SearchStore(store);
  await tree.load();
  await store.load(tree.folders, (_loaded, _total, documents) => search.upsertAll(documents));
  search.sync();
  return { source: { index: search.index, dnaHash: cell.value.cell_id[0] }, tree, store, search };
}

async function sourceFor(appletClient: AppClient): Promise<SearchSource> {
  if (shared) return shared;
  if (!own) {
    own = startOwn(appletClient);
    // A failed start must not be cached: the next search tries again.
    own.catch(() => (own = undefined));
    return (await own).source;
  }
  const { source, tree, store, search } = await own;
  await reconcile('timer', { tree, store, search });
  return source;
}

async function searchArchive(
  appletClient: AppClient,
  query: string,
  options: SearchOptions,
): Promise<SearchHit[]> {
  const { index, dnaHash } = await sourceFor(appletClient);
  return mossSearch(index, query, options, dnaHash);
}

/**
 * ark exposes no creatables. getAssetInfo is what lets a document dropped in
 * the pocket show a real title and icon; searchAssets answers Moss's search
 * bar, one hit per document with the places it matched (see moss-search.ts).
 */
export const appletServices: AppletServices = {
  creatables: {},
  getAssetInfo: async (
    appletClient: AppClient,
    wal: WAL,
    _recordInfo?: RecordInfo,
  ) => {
    try {
      const ark = new ArkClient(appletClient);
      const doc = await ark.getDocument(wal.hrl[1]);
      // A document can be trashed, or simply not exist any more by the time
      // Moss asks — this is not an error, just nothing to show.
      if (!doc) return undefined;
      // `wal.context` is ignored here. It can be a search reveal (see
      // moss-search.ts), or `{ view: 'rendered' }` on pocket items from before
      // the second pocket view was removed; neither changes what the asset is.
      return {
        name: doc.meta.title ?? '(untitled)',
        icon_src: DOCUMENT_ICON,
      };
    } catch {
      return undefined;
    }
  },
  // For a Moss that does not call searchAssets.
  search: async (appletClient, _appletHash, _weaveServices, searchFilter) => {
    const hits = await searchArchive(appletClient, searchFilter, { limit: 50, maxMatchesPerHit: 0 });
    return hits.map((h) => h.wal);
  },
  searchAssets: async (appletClient, _appletHash, _weaveServices, searchFilter, options) =>
    searchArchive(appletClient, searchFilter, options),
};
