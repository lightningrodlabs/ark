import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// A HackMD export includes every note that was opened and never written in:
// "Untitled" over a blank body. The panel finds them and offers, ticked by
// default, to leave them out.

let dir: string;
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ark-untitled-'));
  writeFileSync(join(dir, 'Untitled.md'), '---\ntitle: Untitled\n\n---\n\n');
  writeFileSync(join(dir, 'Untitled (1).md'), '---\ntitle: Untitled\n\n---\n\n');
  writeFileSync(join(dir, 'Real.md'), '---\ntitle: Real\n---\n\nBody.\n');
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('empty Untitled notes are ignored by default and can be included', async ({ page }) => {
  await page.goto('/harness/index.html');
  await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  await page.locator('sl-icon-button.about').click();
  await page.getByRole('button', { name: 'Import…' }).click();
  await page.setInputFiles('.pane-end input.pick-folder', dir);

  const summary = page.locator('.pane-end .summary');
  const ignore = page.locator('.ignore-empty input');
  await expect(page.locator('.ignore-empty')).toContainText('Ignore 2 empty "Untitled" document(s)');
  await expect(ignore).toBeChecked();
  await expect(summary).toContainText('1 new document');

  await ignore.uncheck();
  await expect(summary).toContainText('3 new document');

  await ignore.check();
  await page.locator('.pane-end section > button').click();
  await expect(page.locator('.pane-end .result')).toContainText('1 document(s) created');
});
