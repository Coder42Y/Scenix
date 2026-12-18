import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const appDir = fileURLToPath(new URL('./', import.meta.url));

test('an A2UI filter changes the marks on the same Vega-Lite chart using local data', { timeout: 30000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'scenix-chart-'));
  let app;
  t.after(async () => {
    try {
      if (app) await app.close();
    } finally {
      await rm(profile, { recursive: true });
    }
  });
  app = await electron.launch({
    cwd: appDir,
    args: [appDir, '--user-data-dir=' + profile],
    timeout: 12000,
  });
  const page = await app.firstWindow();
  const plot = page.locator('[data-chart] svg');
  const bars = plot.locator('[role="graphics-symbol"][aria-roledescription="bar"]');
  await bars.first().waitFor({ timeout: 6000 });
  await plot.locator('[aria-label*="订单: 30"]').waitFor({ timeout: 6000 });
  assert.equal(await bars.count(), 3);
  const original = await plot.elementHandle();

  await page.getByRole('button', { name: '华北' }).click();
  await plot.locator('[aria-label*="订单: 10"]').waitFor({ timeout: 6000 });
  assert.equal(await bars.count(), 2);
  assert.equal(await original.evaluate(node => node === document.querySelector('[data-chart] svg')), true);

  await page.getByRole('button', { name: '全部地区' }).click();
  await plot.locator('[aria-label*="订单: 30"]').waitFor({ timeout: 6000 });
  assert.equal(await bars.count(), 3);
  assert.equal(await original.evaluate(node => node === document.querySelector('[data-chart] svg')), true);
});
