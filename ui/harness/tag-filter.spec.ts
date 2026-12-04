import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The search filter's tag picker, fed the way tags actually arrive: through an
// import of files whose front matter carries `tags: [...]` (a HackMD export).

let dir: string;

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ark-tags-'));
  const note = (name: string, tags: string) =>
    writeFileSync(join(dir, `${name}.md`), `---\ntitle: ${name}\ntags: [${tags}]\n---\n\nThe roof needs work.\n`);
  note('Alpha', 'Holochain, unyt');
  note('Beta', 'holochain');
  writeFileSync(join(dir, 'Gamma.md'), '---\ntitle: Gamma\n---\n\nThe roof needs work.\n');
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function importNotes(page: Page): Promise<void> {
  await page.locator('sl-icon-button.about').click();
  await page.getByRole('button', { name: 'Import…' }).click();
  await page.setInputFiles('.pane-end input.pick-folder', dir);
  await expect(page.locator('.pane-end .summary')).toContainText('3 new document');
  await page.locator('.pane-end section > button').click();
  await expect(page.locator('.pane-end .result')).toContainText('3 document(s) created');
}

test('picking tags narrows a search to documents carrying all of them', async ({ page }) => {
  await page.goto('/harness/index.html');
  await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  await importNotes(page);

  await page.locator('input[type="search"]').fill('roof');
  await expect(page.locator('.bar .count')).toHaveText('3 results');

  await page.getByRole('button', { name: 'Filters' }).click();
  const picker = page.locator('.tag-filter');
  // Case is folded: `Holochain` and `holochain` are one tag on two documents.
  await expect(picker.locator('.tag-toggle')).toHaveCount(2);
  await expect(picker.locator('.tag-toggle').first()).toContainText('2');

  await picker.locator('.tag-toggle', { hasText: /holochain/i }).click();
  await expect(page.locator('.bar .count')).toHaveText('2 results');

  await picker.locator('.tag-toggle', { hasText: 'unyt' }).click();
  await expect(page.locator('.bar .count')).toHaveText('1 result');

  await picker.locator('.clear-tags').click();
  await expect(page.locator('.bar .count')).toHaveText('3 results');
});

test('typing in the picker narrows the list of tags', async ({ page }) => {
  await page.goto('/harness/index.html');
  await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  await importNotes(page);

  await page.getByRole('button', { name: 'Filters' }).click();
  const picker = page.locator('.tag-filter');
  await picker.locator('.tag-narrow').fill('uny');
  await expect(picker.locator('.tag-toggle')).toHaveCount(1);
  await expect(picker.locator('.tag-toggle')).toContainText('unyt');
});

test('picking a tag with nothing typed lists that tag\'s documents', async ({ page }) => {
  await page.goto('/harness/index.html');
  await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  await importNotes(page);

  await page.getByRole('button', { name: 'Filters' }).click();
  await page.locator('.tag-filter .tag-toggle', { hasText: /holochain/i }).click();
  await expect(page.locator('.bar .count')).toHaveText('2 results');
});

test('a tag on a document lists every document with that tag', async ({ page }) => {
  await page.goto('/harness/index.html');
  await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  await importNotes(page);

  await page.locator('input[type="search"]').fill('Alpha');
  await page.locator('.search-popup').getByText('Alpha').first().click();
  await page.locator('article .tag', { hasText: 'Holochain' }).click();
  await expect(page.locator('input[type="search"]')).toHaveValue('');
  await expect(page.locator('.bar .count')).toHaveText('2 results');
});
