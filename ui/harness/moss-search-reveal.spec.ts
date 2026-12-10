import { test, expect } from '@playwright/test';

// A Moss search hit opens the document with the hit's openContext as the WAL
// context (see moss-search.ts). The asset view marks the terms and scrolls to
// the match that was clicked: here the third "beacon", at the very end.

test('an asset opened from a search match marks the terms and scrolls to that match', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 400 });
  await page.goto('/harness/index.html?asset=search');
  await expect(page.locator('.asset-view h2')).toHaveText('Beacon minutes');

  const marked = await page.evaluate(() => {
    const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('ark-search');
    return h ? [...h].map((r) => r.toString()) : [];
  });
  expect(marked).toEqual(['beacon', 'beacon', 'beacon']);

  await expect(page.getByText('The last beacon is here.')).toBeInViewport();
  await expect(page.getByText('The beacon was lit early.')).not.toBeInViewport();
});
