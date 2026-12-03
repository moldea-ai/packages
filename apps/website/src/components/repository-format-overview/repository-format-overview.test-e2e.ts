// @vitest-environment node
import { expect, test } from '@playwright/test';
import { DEFAULT_BASE_PATH, withBase } from '@moldea.ai/website-ui/site';

import { loadWebsiteModel } from '../../lib/generation/generation.ts';

const basePath = process.env.BASE_PATH ?? DEFAULT_BASE_PATH;
const toPublicPath = (route: string): string => withBase(route, basePath);

test('distinguishes required repository files from optional project knowledge', async ({
  page,
}) => {
  await page.goto(toPublicPath('/'));
  const overview = page.getByRole('region', { name: 'The structure behind every evaluation.' });
  const files = overview.getByRole('list', { name: 'moldea directory' });
  await expect(files.getByRole('listitem').filter({ hasText: 'moldea.yaml' })).toContainText(
    'Required',
  );
  await expect(files.getByRole('listitem').filter({ hasText: 'project.md' })).toContainText(
    'Required',
  );
  await expect(files.getByRole('listitem').filter({ hasText: 'context/' })).toContainText(
    'Optional',
  );
  await expect(files).toContainText('decisions/');
  await expect(files).toContainText('agents/');
  await expect(overview.getByRole('list', { name: 'Repository files', exact: true })).toContainText(
    'src/',
  );
  for (const name of ['Files you own', 'Check the connections', 'Structured result']) {
    await expect(overview.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await expect(overview).toContainText('a separate, semantic evaluation');
  await expect(
    overview.getByRole('link', { name: 'Read the format specification' }),
  ).toHaveAttribute('href', toPublicPath('/repository-format/'));
  const preview = overview.getByRole('group', {
    name: 'Validation response excerpt',
    exact: true,
  });
  const result = loadWebsiteModel().inspectionExample[1].result;
  expect(JSON.parse(await preview.innerText())).toStrictEqual({
    valid: result.valid,
    diagnostics: result.diagnostics.map(({ code, severity, path }) => ({ code, severity, path })),
  });
  await expect(preview).not.toHaveAttribute('data-code-copy-enhanced');
  await expect(preview.locator('code')).toHaveClass('language-json');
  await expect(preview.locator('..').locator('[data-code-block-header]')).toHaveCount(0);
  await expect(overview.locator('#repository-overview-result')).toHaveCount(0);
});

test('visually separates the repository architecture from the example in both themes', async ({
  page,
}) => {
  await page.goto(toPublicPath('/'));
  const overview = page.getByRole('region', { name: 'The structure behind every evaluation.' });
  for (const theme of ['light', 'dark'] as const) {
    await page.locator('html').evaluate((root, activeTheme) => {
      root.classList.remove('light', 'dark');
      root.classList.add(activeTheme);
    }, theme);
    const surfaces = await overview.evaluate((section) => ({
      architecture: getComputedStyle(section).backgroundColor,
      page: getComputedStyle(document.body).backgroundColor,
    }));
    expect(surfaces.architecture).not.toBe(surfaces.page);
  }
});

test('orders the homepage from purpose and a real check to tools and boundaries', async ({
  page,
}) => {
  await page.goto(toPublicPath('/'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const titles = await page.getByRole('main').getByRole('heading', { level: 2 }).allTextContents();
  expect(titles.map((title) => title.replaceAll(/\s+/gu, ' ').trim())).toStrictEqual([
    'A file moves.The connection breaks.',
    'See a project change, end to end.',
    'The structure behind every evaluation.',
    'Start with the task.',
    'Know what a check tells you.',
  ]);
});

for (const width of [320, 768, 1024, 1440]) {
  test(`aligns the architecture, tools, and boundaries sections at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(toPublicPath('/'));
    const architecture = page.getByRole('region', {
      name: 'The structure behind every evaluation.',
    });
    const header = architecture.locator('header').first();
    const heading = await header.getByRole('heading', { level: 2 }).boundingBox();
    const description = await header.locator(':scope > p').boundingBox();
    if (width >= 1024) {
      expect(description!.x).toBeGreaterThan(heading!.x + heading!.width);
      expect(
        Math.abs(description!.y + description!.height - heading!.y - heading!.height),
      ).toBeLessThan(1);
    } else {
      expect(description!.y).toBeGreaterThan(heading!.y + heading!.height);
    }

    const tools = page.getByRole('region', { name: 'Start with the task.', exact: true });
    const boundaries = page.getByRole('region', {
      name: 'Know what a check tells you.',
      exact: true,
    });
    const toolsBounds = await tools.boundingBox();
    const boundariesBounds = await boundaries.boundingBox();
    expect(boundariesBounds!.y).toBeCloseTo(toolsBounds!.y + toolsBounds!.height, 0);
    const toolsHeading = await tools.getByRole('heading', { level: 2 }).boundingBox();
    const boundariesHeading = await boundaries.getByRole('heading', { level: 2 }).boundingBox();
    expect(boundariesHeading!.x).toBeCloseTo(toolsHeading!.x, 0);
  });
}
