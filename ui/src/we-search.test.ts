import { describe, expect, it } from 'vitest';
import { createStubClient } from '../harness/stub-client';
import { appletServices } from './we';

// searchAssets in a window without the main view: it loads and indexes the
// archive itself on the first search, and catches up on the next one.

const call = (client: ReturnType<typeof createStubClient>, fn_name: string, payload: unknown) =>
  client.callZome({ role_name: 'ark', zome_name: 'ark', fn_name, payload } as any);

describe('appletServices.searchAssets', () => {
  it('finds documents with their matches, and sees documents written since', async () => {
    const client = createStubClient();
    await call(client, 'create_document', {
      body: 'The pump failed.\n\nThe pump was replaced.',
      meta: { title: 'Well report', date: '2026-01-01' },
      folder_id: null,
    });
    const search = (q: string) =>
      appletServices.searchAssets!(client as any, new Uint8Array() as any, {} as any, q, {
        limit: 10,
        maxMatchesPerHit: 5,
      });

    const [hit] = await search('pump');
    expect(hit.assetInfo.name).toBe('Well report');
    expect(hit.matches!.map((m) => m.snippet.match)).toEqual(['pump', 'pump']);

    await call(client, 'create_document', {
      body: 'A new pump arrived.',
      meta: { title: 'Delivery', date: '2026-02-01' },
      folder_id: null,
    });
    expect((await search('pump')).map((h) => h.assetInfo.name).sort()).toEqual(['Delivery', 'Well report']);

    const wals = await appletServices.search(client as any, new Uint8Array() as any, {} as any, 'pump');
    expect(wals).toHaveLength(2);
  });
});
