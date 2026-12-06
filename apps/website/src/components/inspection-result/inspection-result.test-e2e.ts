import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator } from '@playwright/test';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'astro';
import { DEFAULT_BASE_PATH, withBase } from '@moldea.ai/website-ui/site';

const homepage = withBase('/', process.env.BASE_PATH ?? DEFAULT_BASE_PATH);

for (const width of [320, 375, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`keeps finding fallbacks hidden while scripts load at ${width}px in ${colorScheme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const path of ['/', '/packages/', '/getting-started/', '/capabilities/']) {
        let releaseScripts!: () => void;
        const scriptsReady = new Promise<void>((resolve) => {
          releaseScripts = resolve;
        });
        await page.route('**/*', async (route) => {
          if (route.request().resourceType() === 'script') await scriptsReady;
          await route.continue();
        });
        try {
          await page.goto(withBase(path, process.env.BASE_PATH ?? DEFAULT_BASE_PATH), {
            waitUntil: 'commit',
          });
          await expect(page.locator('dialog[data-dialog-fallback-open]').first()).toHaveCSS(
            'position',
            'static',
          );
          expect(await page.evaluate(() => matchMedia('(scripting: enabled)').matches)).toBe(true);
          await expect(page.locator('[data-dialog-root][data-enhanced="true"]')).toHaveCount(0);
          await expect(page.locator('[data-dialog-fallback-open]:visible')).toHaveCount(0);
          for (const grid of await page.locator('[data-runtime-grid]').all()) {
            await expect(grid.locator(':scope > li:visible')).toHaveCount(width >= 1280 ? 9 : 3);
          }
        } finally {
          releaseScripts();
          await page.waitForLoadState('load');
          await page.unrouteAll({ behavior: 'wait' });
        }
        await expect(page.locator('[data-dialog-fallback-open]')).toHaveCount(0);
        await expect(page.locator('[data-website-ui-dialog]:visible')).toHaveCount(0);
      }
    });
  }
}

test.describe('inspection touch controls', () => {
  test.use({ hasTouch: true });
  for (const width of [320, 375, 1440]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`sizes inspection touch controls at ${width}px in ${colorScheme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(homepage);
        await page
          .locator('html')
          .evaluate(
            (node, isDark) => node.classList.toggle('dark', isDark),
            colorScheme === 'dark',
          );
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
        const opener = page.getByRole('link', { name: /View finding:/u }).first();
        await opener.click();
        const dialog = page.getByRole('dialog');
        const close = dialog.getByRole('button', { name: 'Close dialog', exact: true });
        await expect(close).toBeFocused();
        const bounds = (await close.boundingBox())!;
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        const evaluationOpener = dialog.getByRole('button', {
          name: 'Evaluation details',
          exact: true,
        });
        const guidance = dialog.getByRole('link', {
          name: 'See the Core diagnostics guidance for this finding.',
          exact: true,
        });
        for (const action of [opener, evaluationOpener, guidance]) {
          const actionBounds = (await action.boundingBox())!;
          expect(actionBounds.width).toBeGreaterThanOrEqual(44);
          expect(actionBounds.height).toBeGreaterThanOrEqual(44);
        }
        await evaluationOpener.click();
        const evaluation = page.getByRole('dialog', { name: 'Evaluation details', exact: true });
        const copy = evaluation.getByRole('button', { name: 'Copy code', exact: true });
        const copyBounds = (await copy.boundingBox())!;
        expect(copyBounds.width).toBeGreaterThanOrEqual(44);
        expect(copyBounds.height).toBeGreaterThanOrEqual(44);
        await page.keyboard.press('Escape');
        await expect(evaluationOpener).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(opener).toBeFocused();
        const bindings = page.getByText('View binding checks', { exact: true }).first();
        const bindingBounds = (await bindings.boundingBox())!;
        expect(bindingBounds.width).toBeGreaterThanOrEqual(44);
        expect(bindingBounds.height).toBeGreaterThanOrEqual(44);
      });
    }
  }
});

test('locks background scrolling without changing the document width', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(homepage);
  await page.addStyleTag({
    content: 'html { overflow-y: scroll; } html::-webkit-scrollbar { width: 16px; }',
  });
  const measure = () =>
    page.evaluate(() => ({
      bodyWidth: document.body.getBoundingClientRect().width,
      gutter: getComputedStyle(document.documentElement).scrollbarGutter,
      scrollY: window.scrollY,
    }));
  const before = await measure();
  expect(before.gutter).toBe('stable');
  await page.locator('[data-dialog-open="hero-check-finding-1"]').click();
  await expect(
    page.getByRole('dialog', {
      name: 'Structural finding',
      exact: true,
    }),
  ).toBeVisible();
  const during = await measure();
  expect(during.bodyWidth).toBe(before.bodyWidth);
  await page.mouse.move(8, 400);
  await page.mouse.wheel(0, 400);
  expect((await measure()).scrollY).toBe(during.scrollY);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  expect((await measure()).bodyWidth).toBe(before.bodyWidth);
});

test('supports public dialog customization without overriding modal behavior', async ({ page }) => {
  // Exercise consumer props through Astro compilation without publishing a fixture route.
  test.setTimeout(60_000);
  const appDirectory = fileURLToPath(new URL('../../../', import.meta.url));
  const directory = mkdtempSync(join(appDirectory, '.inspection-dialog-'));
  const fixturePath = withBase('/dialog-fixture/', process.env.BASE_PATH ?? DEFAULT_BASE_PATH);
  try {
    mkdirSync(join(directory, 'src', 'pages'), { recursive: true });
    writeFileSync(
      join(directory, 'src', 'styles.css'),
      "@import '@moldea.ai/website-ui/styles.css';\n",
    );
    writeFileSync(
      join(directory, 'src', 'pages', 'index.astro'),
      [
        '---',
        "import Dialog from '@moldea.ai/website-ui/dialog';",
        "import '../styles.css';",
        '---',
        '<html lang="en"><head><title>Dialog consumer</title></head><body><main><h1>Result details</h1>',
        '<Dialog id="default-result" title="Default result" triggerLabel="View result"><p>Compact result details.</p></Dialog>',
        '<Dialog id="wide-result" title="Detailed evidence" description="Recorded check evidence." triggerLabel="Inspect evidence" triggerVariant="primary" triggerSize="lg" size="large" isOverlayCloseEnabled><p>Evidence from the consumer.</p></Dialog>',
        '</main></body></html>',
      ].join('\n'),
    );
    await build({
      root: directory,
      configFile: false,
      base: fixturePath,
      logLevel: 'silent',
      build: { inlineStylesheets: 'always' },
      vite: { plugins: [tailwindcss()] },
    });
    const output = join(directory, 'dist');
    const files = new Map([[fixturePath, join(output, 'index.html')]]);
    for (const entry of readdirSync(join(output, '_astro'), { withFileTypes: true })) {
      if (entry.isFile())
        files.set(`${fixturePath}_astro/${entry.name}`, join(output, '_astro', entry.name));
    }
    await page.route(`**${fixturePath}**`, async (route) => {
      const source = files.get(new URL(route.request().url()).pathname);
      await route.fulfill(source ? { path: source } : { status: 404 });
    });
    for (const width of [320, 768, 1440]) {
      for (const theme of ['light', 'dark'] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await page.goto(fixturePath);
        await page
          .locator('html')
          .evaluate(
            (element, isDark) => element.classList.toggle('dark', isDark),
            theme === 'dark',
          );
        const defaultTrigger = page.getByRole('button', { name: 'View result', exact: true });
        const wideTrigger = page.getByRole('button', { name: 'Inspect evidence', exact: true });
        await expect(defaultTrigger).toBeVisible();
        await expect(wideTrigger).toBeVisible();
        expect((await wideTrigger.boundingBox())!.height).toBeGreaterThan(
          (await defaultTrigger.boundingBox())!.height,
        );
        for (const [title, trigger, maxWidth] of [
          ['Default result', defaultTrigger, 672],
          ['Detailed evidence', wideTrigger, 1024],
        ] as const) {
          await trigger.focus();
          await expect(trigger).toBeFocused();
          await expect(trigger).not.toHaveCSS('box-shadow', 'none');
          await trigger.press('Enter');
          const dialog = page.getByRole('dialog', { name: title, exact: true });
          await expect(dialog).toBeVisible();
          expect((await dialog.boundingBox())!.width).toBe(
            width < 640 ? width : Math.min(width - 32, maxWidth),
          );
          await expect(dialog).toHaveCSS('animation-name', 'none');
          const close = dialog.getByRole('button', { name: 'Close dialog' });
          await expect(close).toBeFocused();
          const closeBounds = (await close.boundingBox())!;
          expect(closeBounds.width).toBe(width < 640 ? 36 : 28);
          expect(closeBounds.height).toBe(width < 640 ? 36 : 28);
          await expect(dialog).toHaveAccessibleDescription(
            title === 'Detailed evidence' ? 'Recorded check evidence.' : '',
          );
          if (width >= 640) {
            await page.mouse.click(0, 0);
            if (title === 'Detailed evidence') {
              await expect(dialog).not.toBeVisible();
              await expect(trigger).toBeFocused();
              await trigger.press('Enter');
            } else {
              await expect(dialog).toBeVisible();
            }
          }
          const accessibility = await new AxeBuilder({ page }).include('dialog[open]').analyze();
          expect(
            accessibility.violations.filter(
              ({ impact }) => impact === 'serious' || impact === 'critical',
            ),
          ).toStrictEqual([]);
          await page.keyboard.press('Escape');
          await expect(dialog).not.toBeVisible();
          await expect(trigger).toBeFocused();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
      }
    }
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`keeps a finding scrollable beneath its heading and resets scroll in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 540 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.goto(homepage);
    const opener = page.locator('[data-dialog-open="hero-check-finding-1"]');
    const dialog = page.getByRole('dialog', { name: 'Structural finding', exact: true });
    const body = dialog.locator(':scope > div');
    const openResult = async () => {
      await opener.click();
      await expect(dialog).toBeVisible();
      await dialog.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
      });
      await expect(dialog.getByRole('tab')).toHaveCount(0);
      expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
    };
    await openResult();
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveCount(1);
    expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );
    const scrollDistance = await body.evaluate((element) =>
      Math.min(400, element.scrollHeight - element.clientHeight),
    );
    const pageScroll = await page.evaluate(() => window.scrollY);
    // target the dialog body's padding rather than a nested source scroll region
    await body.hover({ position: { x: 8, y: 8 } });
    await page.mouse.wheel(0, 400);
    await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(scrollDistance);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
    await expect(dialog.getByRole('heading', { level: 2 })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeInViewport({ ratio: 1 });
    expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await expect(dialog).not.toBeVisible();
    await openResult();
    await body.evaluate((element, distance) => {
      element.scrollTop = distance;
    }, scrollDistance);
    expect(await body.evaluate((element) => element.scrollTop)).toBe(scrollDistance);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await openResult();

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await body.evaluate((element, distance) => {
      element.scrollTop = distance;
    }, scrollDistance);
    expect(await body.evaluate((element) => element.scrollTop)).toBe(scrollDistance);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await expect(dialog).not.toBeVisible();
    await openResult();
  });
}

test('finding evaluation lifecycle restores focus through case, finding and evaluation transitions', async ({
  page,
  context,
}) => {
  // This journey loads the complete static catalogue, navigates to its guide, then loads it again.
  test.setTimeout(60_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  await page.goto(
    withBase('/capabilities/#cli-invalid-project', process.env.BASE_PATH ?? DEFAULT_BASE_PATH),
  );
  const example = page.getByRole('dialog', {
    name: 'A renamed export breaks a declared connection',
    exact: true,
  });
  await expect(example).toBeVisible();
  const opener = example.getByRole('link', { name: /^View finding:/u });
  await opener.click();
  const finding = page.getByRole('dialog', { name: 'Structural finding', exact: true });
  await expect(finding).toBeVisible();
  const evaluationOpener = finding.getByRole('button', { name: 'Evaluation details', exact: true });
  await evaluationOpener.click();
  const evaluation = page.getByRole('dialog', { name: 'Evaluation details', exact: true });
  await expect(evaluation).toBeVisible();
  await expect(page.locator('dialog:modal')).toHaveCount(3);
  await expect(page.locator('html')).toHaveCSS('overflow', 'hidden');
  await expect(evaluation.getByRole('button', { name: 'Close dialog', exact: true })).toBeFocused();
  const code = evaluation.getByRole('group', { name: 'Finding output', exact: true });
  await expect(code).toHaveCSS('white-space', 'pre');
  const source = (await code.locator('code').textContent())!;
  const record: unknown = JSON.parse(source);
  expect(record).toMatchObject({ kind: 'diagnostic', code: 'MOLDEA_REFERENCE_EXPORT_MISSING' });
  await evaluation.getByRole('button', { name: 'Copy code', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await page.keyboard.press('Escape');
  await expect(evaluation).toBeHidden();
  await expect(evaluationOpener).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(finding).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.locator('html')).toHaveCSS('overflow', 'hidden');
  const bindingDisclosure = example.getByText('View binding checks', { exact: true });
  await expect(example.getByRole('group', { name: 'Binding checks', exact: true })).toBeHidden();
  await bindingDisclosure.click();
  await expect(example.getByRole('group', { name: 'Binding checks', exact: true })).toBeVisible();
  await expect(example.getByRole('article', { name: 'Binding check', exact: true })).toContainText(
    'Export missing',
  );
  await page.keyboard.press('Escape');
  await expect(example).toBeHidden();
  await expect(
    page.getByRole('button', {
      name: 'Open example: A renamed export breaks a declared connection',
      exact: true,
    }),
  ).toBeFocused();
  await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden');
  await page
    .getByRole('button', {
      name: 'Open example: A renamed export breaks a declared connection',
      exact: true,
    })
    .click();
  await opener.click();
  const guidance = finding.getByRole('link', {
    name: 'See the Core diagnostics guidance for this finding.',
    exact: true,
  });
  const guidancePath = withBase(
    '/packages/core/diagnostics/#references-context-and-decisions',
    process.env.BASE_PATH ?? DEFAULT_BASE_PATH,
  );
  await expect(guidance).toHaveAttribute('href', guidancePath);
  await guidance.click();
  await expect(page).toHaveURL(new RegExp(`${guidancePath}$`));
  await expect(
    page.getByRole('heading', { name: 'References, context, and decisions', exact: true }),
  ).toBeVisible();
  await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden');
  await page.goBack();
  await expect(example).toBeVisible();
  await expect(finding).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(example).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

const inspectionExport = 'loadRepositoryInspectionReviewInstructions';
const inspectionFilename = 'retainedSourceInspectionApprovalInstructionsForAnExternalWorkspace.cjs';
const inspectionCode = 'MOLDEA_REFERENCE_EXPORT_MISSING';
const inspectionTarget = 'src/integrations/repository-inspection/approval-policies/review.ts';
const chipResult = {
  title: 'Repository inspection',
  label: 'Failed',
  tone: 'danger',
  findings: [
    {
      id: 'geometry-finding',
      kind: 'structural',
      code: inspectionCode,
      severity: 'error',
      group: 'references',
      message: 'The inspection references an export that the repository does not declare.',
      target: { label: 'Target', value: inspectionTarget, icon: 'file' },
      related: { label: 'Export', value: inspectionExport, icon: 'export' },
      record: { code: inspectionCode },
      field: [],
      facts: [],
      guidanceHref: '/guidance/',
      evidence: [],
    },
  ],
  bindings: [
    {
      relationship: 'instruction-loader',
      path: inspectionFilename,
      symbol: inspectionExport,
      owner: { label: 'Agent', value: 'reviewer', icon: 'agent' },
      outcome: 'not-checked',
      reason: 'Export checks are not supported for this file type.',
    },
  ],
};

/** Measures the code lines and adjacent icon without changing the rendered layout. */
const measureInspectionChip = (chip: Locator) =>
  chip.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
    const icon = element.parentElement?.querySelector(':scope > svg')?.getBoundingClientRect();
    const range = document.createRange();
    const lineStarts = new Map<number, number>();
    for (const node of element.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0) {
          lineStarts.set(rect.top, Math.min(lineStarts.get(rect.top) ?? rect.left, rect.left));
        }
      }
    }
    const edges = [...lineStarts.values()];
    return {
      lines: lineStarts.size,
      edgeVariance: edges.length ? Math.max(...edges) - Math.min(...edges) : 0,
      iconOffset: icon ? icon.top + icon.height / 2 - bounds.top - lineHeight / 2 : null,
      chipHeight: element.parentElement!.getBoundingClientRect().height,
      ellipsized:
        getComputedStyle(element).textOverflow === 'ellipsis' &&
        element.scrollWidth > element.clientWidth,
      fits: element.scrollWidth <= element.clientWidth + 1,
    };
  });

test.describe('inspection chip geometry', () => {
  test.use({ hasTouch: true });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`chip geometry keeps inspection values beside the icon in ${colorScheme}`, async ({
      page,
    }) => {
      // compile the disposable Astro consumer before measuring the live fixtures
      test.setTimeout(60_000);
      const appDirectory = fileURLToPath(new URL('../../../', import.meta.url));
      const directory = mkdtempSync(join(appDirectory, '.inspection-chip-'));
      const fixturePath = withBase('/chip-fixture/', process.env.BASE_PATH ?? DEFAULT_BASE_PATH);
      try {
        mkdirSync(join(directory, 'src', 'pages'), { recursive: true });
        writeFileSync(
          join(directory, 'src', 'styles.css'),
          "@import '@moldea.ai/website-ui/styles.css';\n",
        );
        writeFileSync(
          join(directory, 'src', 'pages', 'index.astro'),
          [
            '---',
            "import ActionButton from '@moldea.ai/website-ui/action-button';",
            "import CodeText from '@moldea.ai/website-ui/code-text';",
            "import InspectionList from '@moldea.ai/website-ui/inspection-list';",
            "import '../styles.css';",
            `const result = ${JSON.stringify(chipResult)};`,
            '---',
            '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1" />',
            '<title>Chip geometry</title></head><body><main class="mx-auto max-w-2xl space-y-4 p-4">',
            '<ActionButton variant="outline" aria-label="Example action"><CodeText value="reviewer" /></ActionButton>',
            '<InspectionList id="geometry" {result} isBindingDisclosureOpen />',
            '</main></body></html>',
          ].join('\n'),
        );
        await build({
          root: directory,
          configFile: false,
          base: fixturePath,
          logLevel: 'silent',
          build: { inlineStylesheets: 'always' },
          vite: { plugins: [tailwindcss()] },
        });
        const output = join(directory, 'dist');
        const files = new Map([[fixturePath, join(output, 'index.html')]]);
        for (const entry of readdirSync(join(output, '_astro'), { withFileTypes: true })) {
          if (entry.isFile()) {
            files.set(`${fixturePath}_astro/${entry.name}`, join(output, '_astro', entry.name));
          }
        }
        await page.route(`**${fixturePath}**`, async (route) => {
          const file = files.get(new URL(route.request().url()).pathname);
          await route.fulfill(file ? { path: file } : { status: 404 });
        });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        for (const width of [320, 1440]) {
          await test.step(`${width}px`, async () => {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(fixturePath);
            await page.evaluate(async (dark) => {
              document.documentElement.classList.toggle('dark', dark);
              await document.fonts.ready;
            }, colorScheme === 'dark');
            const finding = page.getByRole('article', { name: 'Structural finding' });
            const binding = page.getByRole('article', { name: 'Binding check' });
            const short = await measureInspectionChip(
              binding.getByText('reviewer', { exact: true }),
            );
            expect.soft(Math.abs(short.iconOffset!)).toBeLessThanOrEqual(1);
            expect.soft(short.chipHeight).toBeCloseTo(24, 0);
            const plain = page.getByRole('button', { name: 'Example action' }).locator('code');
            expect((await measureInspectionChip(plain)).iconOffset).toBeNull();
            const exportValue = await measureInspectionChip(
              binding.locator('code').filter({
                hasText: inspectionExport,
              }),
            );
            const filename = await measureInspectionChip(
              binding.locator('code').filter({
                hasText: inspectionFilename,
              }),
            );
            expect.soft(exportValue.fits).toBe(true);
            expect.soft(Math.abs(exportValue.iconOffset!)).toBeLessThanOrEqual(1);
            expect.soft(filename.fits).toBe(true);
            expect.soft(filename.ellipsized).toBe(false);
            const cardCode = await measureInspectionChip(
              finding.locator('code').filter({ hasText: inspectionCode }),
            );
            const cardExport = await measureInspectionChip(
              finding.locator('code').filter({ hasText: inspectionExport }),
            );
            expect.soft(cardCode.lines).toBe(1);
            expect.soft(cardExport.lines).toBe(1);
            if (width === 320) {
              expect.soft(filename.lines).toBeGreaterThan(1);
              expect.soft(cardCode.ellipsized).toBe(true);
              expect.soft(cardExport.ellipsized).toBe(true);
            }
            const trigger = finding.getByRole('link', { name: /^View finding:/u });
            await trigger.press('Enter');
            const dialog = page.getByRole('dialog', { name: 'Structural finding', exact: true });
            await expect(dialog).toBeVisible();
            const target = await measureInspectionChip(
              dialog.locator('code').filter({
                hasText: inspectionTarget,
              }),
            );
            expect.soft(Math.abs(target.iconOffset!)).toBeLessThanOrEqual(1);
            expect.soft(target.edgeVariance).toBeLessThanOrEqual(1);
            if (width === 320) expect.soft(target.lines).toBeGreaterThan(1);
            const fullCode = dialog.getByText(inspectionCode, { exact: true });
            await expect(fullCode).toBeVisible();
            expect.soft((await measureInspectionChip(fullCode)).fits).toBe(true);
            await dialog.press('Escape');
            await expect(dialog).toBeHidden();
            if (width === 320) {
              await trigger.tap();
              await expect(fullCode).toBeVisible();
              await dialog.press('Escape');
              await expect(dialog).toBeHidden();
            }
          });
        }
      } finally {
        await page.unrouteAll({ behavior: 'wait' });
        rmSync(directory, { force: true, recursive: true });
      }
    });
  }
});
