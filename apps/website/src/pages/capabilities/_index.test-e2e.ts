import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_BASE_PATH, normalizeBasePath, withBase } from '@moldea.ai/website-ui/site';

import { loadWebsiteModel } from '../../lib/generation/generation.ts';
import { getCapabilityShowcase, getCapabilityVisualFamily } from '../../lib/capabilities/index.ts';
import { getCapabilityInspectionView } from '../../components/inspection-result/presentation/index.ts';

const basePath = normalizeBasePath(process.env.BASE_PATH ?? DEFAULT_BASE_PATH);
const route = withBase('/capabilities/', basePath);
const catalog = loadWebsiteModel().capabilities;
const showcase = getCapabilityShowcase(catalog);
const mixedExample = catalog.cases.find(({ id }) => id === 'inspection-mixed-diagnostics')!;
const mixedFindings = getCapabilityInspectionView(mixedExample).findings;
const sectionFor = (page: Page, id: string) => page.locator(`#${id}[data-capability-section]`);
const triggerFor = (page: Page, id: string) =>
  page.locator(`#${id}`).getByRole('button', { name: /^Open example:/u });
const sourceExamples = catalog.cases.filter(
  ({ id }) =>
    id.startsWith('policy-reference-') || id === 'cli-canonical-content' || id === 'agent-identity',
);

test('links binding coverage to the Repository Format contract', async ({ page }) => {
  await page.goto(route);
  const reference = sectionFor(page, 'binding-coverage').getByRole('link', {
    name: 'Repository references and bindings',
    exact: true,
  });
  const destination = withBase('/repository-format/#repository-references-and-bindings', basePath);
  await expect(reference).toHaveAttribute('href', destination);
  await reference.click();
  await expect(page).toHaveURL(destination);
  await expect(
    page.getByRole('heading', { name: 'Repository references and bindings', exact: true }),
  ).toBeVisible();
});

for (const width of [320, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`keeps capability cards stable at first paint at ${width}px in ${colorScheme}`, async ({
      page,
    }) => {
      let releaseScripts!: () => void;
      const scriptsReady = new Promise<void>((resolve) => {
        releaseScripts = resolve;
      });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.route('**/_astro/*.js', async (request) => {
        await scriptsReady;
        await request.continue();
      });
      try {
        await page.goto(route, { waitUntil: 'commit' });
        const section = sectionFor(page, 'structure');
        await expect(section.locator('[data-capability-example]:visible')).toHaveCount(4);
        const pending = section.getByRole('button', { name: /^Open example:/u });
        await expect(pending).toHaveCount(4);
        for (const button of await pending.all()) await expect(button).toBeDisabled();
        await page.evaluate(() => document.fonts.ready);
        const before = await section.boundingBox();
        releaseScripts();
        await page.waitForLoadState('load');
        await expect(section.getByRole('button', { name: /^Open example:/u })).toHaveCount(4);
        await expect(section.getByRole('button', { name: /Load more/u })).toBeEnabled();
        const after = await section.boundingBox();
        expect(after!.height).toBeCloseTo(before!.height, 0);
      } finally {
        releaseScripts();
      }
    });
    for (const example of sourceExamples) {
      test(`preserves ${example.id} literal Markdown source at ${width}px in ${colorScheme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`${route}#${example.id}`);
        const dialog = page.getByRole('dialog', { name: example.title, exact: true });
        await expect(dialog).toBeVisible();
        const diagnostic =
          example.result.kind === 'validation' ? example.result.diagnostics[0] : undefined;
        const chunk = example.result.kind === 'cli' ? example.result.facts.chunk : undefined;
        const returned =
          chunk && typeof chunk === 'object' && 'content' in chunk ? chunk.content : undefined;
        const instruction = example.files.find(({ path }) => path === diagnostic?.path);
        const expectedSource =
          example.id === 'cli-canonical-content'
            ? returned
            : example.id === 'agent-identity'
              ? instruction?.content.split('\n')[0]
              : example.files.find(({ path }) => path === '/moldea/project.md')?.content;
        if (typeof expectedSource !== 'string') throw new Error('The source fixture is missing.');
        const name =
          example.id === 'cli-canonical-content'
            ? 'Returned document source'
            : example.id === 'agent-identity'
              ? 'Copied instruction source'
              : 'Return policy source';
        const source = dialog.getByRole('group', { name, exact: true });
        const code = source.locator('code');
        expect(await code.textContent()).toBe(expectedSource);
        await expect(code).toHaveCSS('white-space', 'pre-wrap');
        await expect(source.getByRole('heading')).toHaveCount(0);
        await expect(source.getByRole('button', { name: /Copy/u })).toHaveCount(0);
        const selected = await code.evaluate((element) => {
          const selection = window.getSelection()!;
          const range = document.createRange();
          range.selectNodeContents(element);
          selection.removeAllRanges();
          selection.addRange(range);
          const text = selection.toString();
          selection.removeAllRanges();
          return text;
        });
        // browser selection omits an empty final line; textContent above preserves the source newline
        expect(selected).toBe(expectedSource.replace(/\n$/u, ''));
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        ).toBe(true);
        expect(
          (await new AxeBuilder({ page }).include(`#example-${example.id}`).analyze()).violations,
        ).toStrictEqual([]);
        await page.keyboard.press('Escape');
        await expect(triggerFor(page, example.id)).toBeFocused();
      });
    }
  }
}

/** Reveals one finite section through its real public control. */
const revealAll = async (page: Page, id: string): Promise<void> => {
  const button = sectionFor(page, id).locator('[data-capability-load]');
  while (await button.isVisible()) await button.click();
};

test('restores flush declaration spacing across the fit boundary and dialog reopen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 377, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${route}#policy-reference-missing`);
  const example = page.getByRole('dialog', {
    name: 'The referenced policy is missing',
    exact: true,
  });
  const trigger = example.getByRole('link', { name: /^View finding:/u });
  await trigger.click();

  const finding = page.getByRole('dialog', { name: 'Structural finding', exact: true });
  const source = finding.getByRole('group', {
    name: 'Declared in: moldea/moldea.yaml',
    exact: true,
  });
  const lastRow = source.locator('[data-highlighted-line]');
  await expect(lastRow).toHaveText('      - path: /src/returns/policy.ts', { useInnerText: false });
  await page.evaluate(() => document.fonts.ready);

  for (const width of [377, 374, 377]) {
    await page.setViewportSize({ width, height: 900 });
    const overflows = width === 374;
    await expect(source).toHaveCSS('padding-bottom', '0px');
    await expect(lastRow).toHaveCSS('padding-bottom', overflows ? '12px' : '0px');
    await expect(lastRow).toHaveCSS('padding-right', overflows ? '16px' : '0px');
    const geometry = await source.evaluate((pre) => {
      const row = pre.querySelector('[data-highlighted-line]')!;
      const gutter = row.querySelector('.code-line-number')!;
      pre.scrollLeft = pre.scrollWidth;
      const text = document.createRange();
      text.selectNodeContents(row);
      const bounds = pre.getBoundingClientRect();

      return {
        range: pre.scrollWidth - pre.clientWidth,
        scroll: pre.scrollLeft,
        gap: bounds.top + pre.clientTop + pre.clientHeight - row.getBoundingClientRect().bottom,
        gutterGap: row.getBoundingClientRect().bottom - gutter.getBoundingClientRect().bottom,
        rightClearance:
          bounds.left + pre.clientLeft + pre.clientWidth - text.getBoundingClientRect().right,
      };
    });
    expect(geometry.range > 0).toBe(overflows);
    expect(geometry.scroll).toBe(geometry.range);
    expect(Math.abs(geometry.gap)).toBeLessThan(1);
    expect(geometry.gutterGap).toBeCloseTo(0);
    expect(geometry.rightClearance).toBeGreaterThanOrEqual(0);
  }

  await page.keyboard.press('Escape');
  await expect(finding).toBeHidden();
  await page.setViewportSize({ width: 374, height: 900 });
  await trigger.click();
  await expect(lastRow).toHaveCSS('padding-bottom', '12px');
});

for (const width of [320, 375, 768, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`browses mixed finding cards and native outputs at ${width}px in ${colorScheme}`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(`${route}#${mixedExample.id}`);
      const opener = triggerFor(page, mixedExample.id);
      const dialog = page.locator(`#${mixedExample.id}-findings`);
      await expect(dialog).toBeVisible();
      await expect(page.locator(`#example-${mixedExample.id}`)).toHaveCount(0);
      await expect(page.locator('dialog:modal')).toHaveCount(1);
      await expect(dialog.getByRole('tab')).toHaveCount(0);
      if (mixedFindings.some((finding) => finding.accepted))
        await dialog.getByText(/^Accepted warnings \(/u).click();
      await expect(
        dialog.getByRole('article', { name: 'Structural finding', exact: true }),
      ).toHaveCount(mixedFindings.length);
      for (const finding of mixedFindings) {
        const card = dialog.getByRole('link', {
          name: `View finding: ${finding.message}`,
          exact: true,
        });
        await card.focus();
        await expect(card).not.toHaveCSS('box-shadow', 'none');
        await card.press('Enter');
        const detail = page.getByRole('dialog', { name: 'Structural finding', exact: true });
        await expect(detail).toBeVisible();
        await expect(page.locator('dialog:modal')).toHaveCount(2);
        await expect(
          detail.getByRole('heading', { name: finding.message, exact: true }),
        ).toBeVisible();
        const evaluationOpener = detail.getByRole('button', {
          name: 'Evaluation details',
          exact: true,
        });
        await evaluationOpener.click();
        const evaluation = page.getByRole('dialog', { name: 'Evaluation details', exact: true });
        await expect(page.locator('dialog:modal')).toHaveCount(3);
        if (finding.kind !== 'structural') throw new Error('Expected a native structural finding.');
        expect(
          JSON.parse(
            (await evaluation
              .getByRole('group', { name: 'Finding output', exact: true })
              .textContent())!,
          ),
        ).toStrictEqual(finding.record);
        expect(await evaluation.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(
          true,
        );
        await page.keyboard.press('Escape');
        await expect(evaluationOpener).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(card).toBeFocused();
      }
      await page.keyboard.press('Escape');
      await expect(opener).toBeFocused();
      await opener.press('Enter');
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole('article', { name: 'Structural finding', exact: true }),
      ).toHaveCount(mixedFindings.length);
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog:modal')).toHaveCount(0);
    });

    test(`finding cards accessibility at ${width}px in ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(`${route}#${mixedExample.id}`);
      const dialog = page.locator(`#${mixedExample.id}-findings`);
      await expect(dialog).toBeVisible();
      expect(
        (await new AxeBuilder({ page }).include(`#${mixedExample.id}-findings`).analyze())
          .violations,
      ).toStrictEqual([]);
    });

    for (const [index, finding] of mixedFindings.entries()) {
      test(`finding ${index + 1} accessibility at ${width}px in ${colorScheme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`${route}#${mixedExample.id}`);
        const parent = page.locator(`#${mixedExample.id}-findings`);
        if (finding.accepted) await parent.getByText(/^Accepted warnings \(/u).click();
        await parent
          .getByRole('link', { name: `View finding: ${finding.message}`, exact: true })
          .click();
        const dialog = page.getByRole('dialog', { name: 'Structural finding', exact: true });
        await expect(
          dialog.getByRole('heading', { name: finding.message, exact: true }),
        ).toBeVisible();
        expect(
          (await new AxeBuilder({ page }).include(`#${mixedExample.id}-${finding.id}`).analyze())
            .violations,
        ).toStrictEqual([]);
      });
    }
  }
}

for (const width of [320, 768, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`shows the initial example catalog at ${width}px in ${colorScheme}`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        "Catch what's broken.See what's connected.",
      );
      await expect(page.locator('[data-capability-example]')).toHaveCount(catalog.cases.length);
      await expect(page.locator('main dialog')).toHaveCount(
        catalog.cases.length +
          catalog.cases.reduce(
            (count, example) => count + getCapabilityInspectionView(example).findings.length * 2,
            0,
          ),
      );
      await expect(page.locator('main dialog:modal')).toHaveCount(0);
      await expect(page.locator('[data-capability-visual]:visible')).toHaveCount(0);
      await expect(page.locator('main')).not.toContainText('Also covers:');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const button = sectionFor(page, 'structure').locator('[data-capability-load]');
      await page.keyboard.press('Tab');
      await button.focus();
      expect(
        await button.evaluate((element) => {
          const style = getComputedStyle(element);
          return style.outlineStyle !== 'none' || style.boxShadow !== 'none';
        }),
      ).toBe(true);
      expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toStrictEqual(
        [],
      );
    });
    for (const { group, examples } of showcase) {
      test(`opens the ${group.id} examples at ${width}px in ${colorScheme}`, async ({ page }) => {
        // Axe evaluates the complete static catalogue, including every inline finding record.
        test.setTimeout(60_000);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(route);
        const section = sectionFor(page, group.id);
        await expect(section.locator('[data-capability-example]:visible')).toHaveCount(4);
        await expect(section.locator('[data-capability-count]')).toHaveText(
          `4 of ${examples.length} examples`,
        );
        const count = section.locator('[data-capability-count]');
        await expect(count).toHaveAttribute('aria-live', 'polite');
        await expect(count).toHaveAttribute('aria-atomic', 'true');
        expect(
          await count.evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            return bounds.width <= 1 && bounds.height <= 1;
          }),
        ).toBe(true);
        await expect(section.locator('[data-capability-load]')).toHaveAccessibleName(
          `Load more ${group.label.toLowerCase()} examples`,
        );
        await expect(section.locator('[data-capability-load]')).toHaveAttribute(
          'aria-controls',
          `${group.id}-examples`,
        );
        const exampleButtons = section.getByRole('button', { name: /^Open example:/u });
        await expect(exampleButtons).toHaveCount(4);
        for (const [index, example] of examples.slice(0, 4).entries())
          await expect(exampleButtons.nth(index)).toHaveAccessibleName(
            `Open example: ${example.title}`,
          );
        await expect(section.getByRole('link', { name: group.reference.label })).toHaveAttribute(
          'href',
          withBase(group.reference.route, basePath),
        );
        const first = examples[0];
        const trigger = triggerFor(page, first.id);
        await trigger.click();
        const dialog = page.locator(`#example-${first.id}`);
        await expect(dialog).toHaveAccessibleName(first.title);
        await expect(dialog.locator('[data-capability-visual]')).toBeVisible();
        expect(
          (await new AxeBuilder({ page }).include(`#example-${first.id}`).analyze()).violations,
        ).toStrictEqual([]);
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      });
    }
  }
}

test('reveals four buttons at a time, keeps categories independent, and restores keyboard focus', async ({
  page,
}) => {
  await page.goto(route);
  const section = sectionFor(page, 'structure');
  const examples = showcase.find(({ group }) => group.id === 'structure')!.examples;
  const button = section.locator('[data-capability-load]');
  for (let count = 4; count < examples.length; count += 4) {
    await button.focus();
    await button.press('Enter');
    await expect(triggerFor(page, examples[count].id)).toBeFocused();
    await expect(section.locator('[data-capability-example]:visible')).toHaveCount(
      Math.min(count + 4, examples.length),
    );
  }
  await expect(button).toBeHidden();
  await expect(section.locator('[data-capability-count]')).toHaveText(
    `${examples.length} of ${examples.length} examples`,
  );
  expect(
    await section.locator('[data-capability-controls]').evaluate((element) => ({
      marginTop: getComputedStyle(element).marginTop,
      height: element.getBoundingClientRect().height,
      isHidden: element.hasAttribute('hidden'),
    })),
  ).toStrictEqual({ marginTop: '0px', height: 0, isHidden: false });
  await expect(sectionFor(page, 'agents').locator('[data-capability-example]:visible')).toHaveCount(
    4,
  );
});

test('keeps pointer reading position and repeated initialization correct on Astro return', async ({
  page,
}) => {
  await page.goto(route);
  const section = sectionFor(page, 'agents');
  const button = section.locator('[data-capability-load]');
  const fifth = showcase.find(({ group }) => group.id === 'agents')!.examples[4];
  await button.scrollIntoViewIfNeeded();
  const before = (await button.boundingBox())!.y;
  await button.click();
  await expect(section.locator('[data-capability-example]:visible')).toHaveCount(8);
  await expect
    .poll(async () => Math.abs((await page.locator(`#${fifth.id}`).boundingBox())!.y - before))
    .toBeLessThan(8);
  await page
    .getByRole('banner')
    .getByRole('link', { name: 'moldea packages home', exact: true })
    .click();
  await expect(page).toHaveURL(withBase('/', basePath));
  await expect(page.locator('[data-capability-section]')).toHaveCount(0);
  await page.goBack();
  await expect(section.locator('[data-capability-example]:visible')).toHaveCount(4);
  await button.click();
  await expect(section.locator('[data-capability-example]:visible')).toHaveCount(8);
});

test('reveals and opens direct, search, and history targets beyond two batches', async ({
  page,
}) => {
  const examples = showcase.find(({ group }) => group.id === 'agents')!.examples;
  const target = examples[12];
  await page.goto(`${route}#${target.id}`);
  await expect(page.locator(`#example-${target.id}`)).toBeVisible();
  await expect(sectionFor(page, 'agents').locator('[data-capability-example]:visible')).toHaveCount(
    16,
  );
  await expect(
    sectionFor(page, 'structure').locator('[data-capability-example]:visible'),
  ).toHaveCount(4);
  await page.goto(withBase('/search/', basePath));
  const input = page.getByRole('searchbox', { name: 'Search documentation' });
  await input.fill(target.title);
  await input.press('Enter');
  await page.locator(`[data-search-results] a[href="${route}#${target.id}"]`).click();
  await expect(page.locator(`#example-${target.id}`)).toBeVisible();
  await page.goto(`${route}#${examples[20].id}`);
  await expect(page.locator(`#example-${examples[20].id}`)).toBeVisible();
  await page.goBack();
  await expect(page.locator(`#example-${target.id}`)).toBeVisible();
  await page.goForward();
  await expect(page.locator(`#example-${examples[20].id}`)).toBeVisible();
  await expect(page.locator('dialog:modal')).toHaveCount(1);
});

for (const fragment of ['', '%ZZ', 'unknown-example']) {
  test(`ignores an unknown or malformed fragment #${fragment}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${route}#${fragment}`);
    await expect(page.locator('[data-capability-example]:visible')).toHaveCount(24);
    await expect(page.locator('dialog:modal')).toHaveCount(0);
    expect(errors).toStrictEqual([]);
  });
}

for (const { group, examples } of showcase) {
  for (const example of examples) {
    test(`opens ${example.id} with its recorded result`, async ({ page }) => {
      // Load the complete catalogue, reveal its batch, and read each native finding record.
      test.setTimeout(60_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(route);
      await revealAll(page, group.id);
      await triggerFor(page, example.id).click();
      const isDirect = example.id === 'inspection-mixed-diagnostics';
      const dialog = page.locator(isDirect ? `#${example.id}-findings` : `#example-${example.id}`);
      await expect(
        dialog.getByRole('heading', { level: 2, name: example.title, exact: true }),
      ).toHaveText(example.title);
      if (!isDirect) {
        await expect(dialog.locator('[data-capability-visual]')).toHaveAttribute(
          'data-capability-visual',
          getCapabilityVisualFamily(example),
        );
        await expect(dialog.locator('[data-capability-summary]')).not.toBeEmpty();
      }
      const view = getCapabilityInspectionView(example, basePath);
      if (view.code)
        await expect(
          dialog.locator('[data-inspection-outcome]').getByText(view.code, { exact: true }),
        ).toBeVisible();
      for (const finding of view.findings) {
        if (finding.accepted) await dialog.getByText(/^Accepted warnings \(/u).click();
        const findingOpener = dialog
          .getByRole('link', { name: `View finding: ${finding.message}`, exact: true })
          .and(page.locator(`[aria-controls="${example.id}-${finding.id}"]`));
        await findingOpener.click();
        const detail = page.getByRole('dialog', { name: 'Structural finding', exact: true });
        const evaluationOpener = detail.getByRole('button', {
          name: 'Evaluation details',
          exact: true,
        });
        await evaluationOpener.click();
        const evaluation = page.getByRole('dialog', { name: 'Evaluation details', exact: true });
        expect(
          JSON.parse(await evaluation.locator('[data-inspection-record] pre').innerText()),
        ).toStrictEqual(finding.record);
        await page.keyboard.press('Escape');
        await expect(evaluationOpener).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(findingOpener).toBeFocused();
      }
      if (view.bindings.length > 0) {
        const bindingCards = dialog.getByRole('group', { name: 'Binding checks', exact: true });
        await expect(bindingCards).toBeHidden();
        await dialog.getByText('View binding checks', { exact: true }).click();
        await expect(
          bindingCards.getByRole('article', { name: 'Binding check', exact: true }),
        ).toHaveCount(view.bindings.length);
        await expect(bindingCards).toBeVisible();
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(triggerFor(page, example.id)).toBeFocused();
    });
  }
}

test('keeps source representations and catalog accessibility', async ({ page }) => {
  // Axe audits every revealed example and its build-time source, finding and output markup.
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(route);
  for (const { group } of showcase) await revealAll(page, group.id);
  await expect(page.locator('[data-capability-example]:visible')).toHaveCount(catalog.cases.length);
  await expect(page.locator('#manifest-duplicate-key [data-capability-visual] pre')).toContainText(
    'version: 1',
  );
  for (const [id, text] of [
    ['utf8-invalid', 'Byte representation'],
    ['unicode-invalid', 'JSON-string representation'],
    ['canonical-content-pages', 'Bytes 3 to 7'],
    ['reader-cancellation', 'Read cancelled'],
    ['policy-reference-connected', 'Declared target in moldea.yaml'],
    ['cli-composition', 'Completed'],
  ])
    await expect(page.locator(`#${id}`)).toContainText(text);
  await expect(page.locator('#binding-export-passed')).toContainText('A declared export exists');
  await expect(page.locator('#binding-commonjs')).toContainText('Not checked');
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toStrictEqual([]);
});

for (const exampleId of ['cli-pattern-warning', 'cli-accepted-warning']) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`opens illustration, finding and evaluation dialogs with separate focus restoration for ${exampleId} in ${colorScheme}`, async ({
      page,
    }) => {
      // both dialog states receive an Axe audit within this complete nested-dialog journey
      test.setTimeout(60_000);
      await page.setViewportSize({ width: 320, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(route);
      await revealAll(page, 'command-line');
      const example = catalog.cases.find(({ id }) => id === exampleId)!;
      const trigger = triggerFor(page, example.id);
      await trigger.click();
      const illustration = page.locator(`#example-${example.id}`);
      const view = getCapabilityInspectionView(example, basePath);
      const finding = view.findings[0];
      if (finding.accepted) await illustration.getByText(/^Accepted warnings \(/u).click();
      const findingTrigger = illustration.getByRole('link', {
        name: `View finding: ${finding.message}`,
        exact: true,
      });
      await findingTrigger.click();
      const findingDialog = page.getByRole('dialog', { name: 'Structural finding', exact: true });
      await expect(page.locator('dialog:modal')).toHaveCount(2);
      await expect(
        findingDialog.locator('[data-inspection-lead] [data-status-badge]'),
      ).toHaveAttribute('data-status-badge', finding.accepted ? 'success' : 'warning');
      expect(
        (await new AxeBuilder({ page }).include(`#${example.id}-${finding.id}`).analyze())
          .violations,
      ).toStrictEqual([]);
      const resultTrigger = findingDialog.getByRole('button', {
        name: 'Evaluation details',
        exact: true,
      });
      await resultTrigger.click();
      const result = page.getByRole('dialog', { name: 'Evaluation details', exact: true });
      const codeRegion = result.getByRole('group', { name: 'Finding output', exact: true });
      expect(JSON.parse(await codeRegion.locator('code').innerText())).toStrictEqual(
        finding.record,
      );
      await expect(codeRegion).toHaveAttribute('tabindex', '0');
      await expect(codeRegion.locator('code')).toHaveClass('language-json');
      expect(await codeRegion.locator('code span').count()).toBeGreaterThan(0);
      await codeRegion.focus();
      await page.keyboard.press('ArrowRight');
      await expect
        .poll(() => codeRegion.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
      expect(await result.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(
        (
          await new AxeBuilder({ page })
            .include(`#${example.id}-${finding.id}-evaluation`)
            .analyze()
        ).violations,
      ).toStrictEqual([]);
      await page.keyboard.press('Escape');
      await expect(result).toBeHidden();
      await expect(findingDialog).toBeVisible();
      await expect(resultTrigger).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(findingDialog).toBeHidden();
      await expect(findingTrigger).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(illustration).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }
}

test('keeps Load more usable without native dialog support', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.addInitScript(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: undefined });
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto(route);
  const { group, examples } = showcase.find(({ group }) => group.id === 'structure')!;
  const section = page.getByRole('region', { name: group.title, exact: true });
  const loadMore = section.getByRole('button', {
    name: `Load more ${group.label.toLowerCase()} examples`,
    includeHidden: true,
  });
  const fifthExample = section.getByRole('dialog', {
    name: examples[4].title,
    exact: true,
    includeHidden: true,
  });
  await expect(loadMore).toBeEnabled();
  await expect(loadMore).toBeVisible();
  await expect(fifthExample).toBeHidden();
  await loadMore.focus();
  await expect(loadMore).toBeFocused();
  await expect(loadMore).not.toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Enter');
  await expect(fifthExample).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  expect(errors).toStrictEqual([]);
});

test('keeps one complete illustration catalog readable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 900 },
  });
  try {
    const page = await context.newPage();
    await page.goto(route);
    await expect(page.locator('[data-capability-example]:visible')).toHaveCount(
      catalog.cases.length,
    );
    await expect(page.locator('[data-capability-load]:visible')).toHaveCount(0);
    await expect(page.locator('[data-capability-visual]:visible')).toHaveCount(
      catalog.cases.length - 1,
    );
    await expect(page.locator('dialog[data-dialog-fallback-open][open]')).toHaveCount(
      catalog.cases.length +
        catalog.cases.reduce(
          (count, example) => count + getCapabilityInspectionView(example).findings.length * 2,
          0,
        ),
    );
    await expect(page.getByRole('button', { name: /^Open example:/u })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await context.close();
  }
});
