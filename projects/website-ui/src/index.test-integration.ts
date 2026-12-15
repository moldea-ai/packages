// @vitest-environment node
/// <reference lib="dom" />
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { AxeBuilder } from '@axe-core/playwright';
import { chromium, type BrowserContext, type Locator } from '@playwright/test';
import { extractMessage } from 'jg-exception';
import { afterEach, describe, expect, test } from 'vitest';

import { RUNTIME_CATALOG } from './runtime-catalog/index.js';

const projectDirectory = path.resolve(import.meta.dirname, '..');
const temporaryDirectories: string[] = [];

interface IPackDryRunResult {
  readonly files: readonly { readonly path: string }[];
  readonly name: string;
  readonly version: string;
}

// browser observations retain lifecycle timing across Astro client navigation
interface IDialogLifecycleObservation {
  id: string;
  type: string;
  isOpen: boolean;
  frames: number;
  bubbles: boolean;
  cancelable: boolean;
}
declare global {
  interface Window {
    videoLifecycle: IDialogLifecycleObservation[];
  }
}

/** Checks that the final token fits inside the visible scrollport at its horizontal limit. */
const expectFinalTokenAtScrollEnd = async (
  scroller: Locator,
  codeSelector: string,
): Promise<void> => {
  const geometry = await scroller.evaluate((viewport, selector) => {
    const body = viewport.querySelector(selector);
    if (body === null) throw new Error('The scroll fixture has no source code');

    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const token = 'end-of-source';
    for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
      const index = textNode.textContent?.indexOf(token) ?? -1;
      if (index < 0) continue;

      viewport.scrollLeft = viewport.scrollWidth;
      const range = document.createRange();
      range.setStart(textNode, index);
      range.setEnd(textNode, index + token.length);
      const text = range.getBoundingClientRect();
      const viewportLeft = viewport.getBoundingClientRect().left + viewport.clientLeft;
      return {
        scrollLeft: viewport.scrollLeft,
        maxScrollLeft: viewport.scrollWidth - viewport.clientWidth,
        leftClearance: text.left - viewportLeft,
        rightClearance: viewportLeft + viewport.clientWidth - text.right,
      };
    }

    throw new Error('The scroll fixture has no final token');
  }, codeSelector);
  expect(geometry.maxScrollLeft).toBeGreaterThan(0);
  expect(geometry.scrollLeft).toBe(geometry.maxScrollLeft);
  expect(geometry.leftClearance).toBeGreaterThanOrEqual(-1);
  expect(geometry.rightClearance).toBeGreaterThanOrEqual(-1);
};

/** Executes native or JavaScript package-manager entrypoints without a platform shell. */
const runPackageManager = (
  packageManagerEntrypoint: string,
  commandArguments: readonly string[],
  options: ExecFileSyncOptionsWithStringEncoding,
): string => {
  const isJavaScriptEntrypoint = /\.(?:c|m)?js$/u.test(packageManagerEntrypoint);

  try {
    return execFileSync(
      isJavaScriptEntrypoint ? process.execPath : packageManagerEntrypoint,
      isJavaScriptEntrypoint ? [packageManagerEntrypoint, ...commandArguments] : commandArguments,
      options,
    );
  } catch (error) {
    const standardError =
      error && typeof error === 'object' && 'stderr' in error
        ? (error as { stderr?: unknown }).stderr
        : undefined;
    const diagnostic = Buffer.isBuffer(standardError)
      ? standardError.toString('utf8')
      : typeof standardError === 'string'
        ? standardError
        : extractMessage(error);

    throw new Error(`The package-manager command failed: ${diagnostic}`, { cause: error });
  }
};

/** Returns the package-manager entrypoint provided to the integration test process. */
const getPackageManagerEntrypoint = (): string => {
  const packageManagerEntrypoint = process.env['npm_execpath'];

  if (packageManagerEntrypoint === undefined) {
    throw new Error('The package-manager entrypoint is unavailable.');
  }

  return packageManagerEntrypoint;
};

/** Creates one tracked temporary directory removed after the active test. */
const createTemporaryDirectory = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'moldea-website-ui-'));

  temporaryDirectories.push(directory);
  // native resolution also expands Windows short paths used by CI temporary directories
  return realpathSync.native(directory);
};

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

interface IInlineExpectation {
  before: string;
  after: string;
  removed: string[][];
  added: string[][];
}

/**
 * Verifies exact source and semantic ranges in the currently visible diff layout.
 * @returns A promise that resolves after source, selection, and edit assertions.
 */
const expectInlineRendering = async (
  region: Locator,
  expected: IInlineExpectation,
  expectedWeight: '500' | '600' = '500',
): Promise<void> => {
  for (const kind of ['removed', 'added'] as const) {
    const rows = await region.locator(`[data-diff-line="${kind}"]:visible`).evaluateAll((nodes) =>
      nodes.map((node) => {
        const source = node.querySelector('code')!;
        const selection = window.getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(source);
        selection.removeAllRanges();
        selection.addRange(range);
        const selected = selection.toString();
        selection.removeAllRanges();
        return {
          source: source.textContent,
          selected,
          label: node.querySelector('.sr-only')?.textContent?.trim(),
          edits: Array.from(source.querySelectorAll('[data-moldea-diff-change]')).map((edit) => ({
            source: edit.textContent,
            tag: edit.tagName,
            kind: edit.getAttribute('data-moldea-diff-change'),
            decoration: getComputedStyle(edit).textDecorationLine,
            weight: getComputedStyle(edit).fontWeight,
            focusable: edit.hasAttribute('tabindex'),
          })),
        };
      }),
    );
    const sourceLines = (kind === 'removed' ? expected.before : expected.after).split('\n');
    expect(rows.map((row) => row.source)).toStrictEqual(sourceLines);
    expect(rows.map((row) => row.selected)).toStrictEqual(sourceLines);
    expect(rows.map((row) => row.edits.map((edit) => edit.source))).toStrictEqual(expected[kind]);
    for (const [index, row] of rows.entries()) {
      expect(row.label).toBe(`${kind === 'added' ? 'Added' : 'Removed'} line ${index + 1}:`);
      for (const edit of row.edits) {
        expect(edit).toMatchObject({
          tag: kind === 'added' ? 'INS' : 'DEL',
          kind,
          decoration: 'none',
          weight: expectedWeight,
          focusable: false,
        });
      }
    }
  }
};

/**
 * Measures syntax foregrounds against all composited row and edit background layers, once the
 * color transitions a theme or forced-colors change starts on existing elements have finished.
 * @returns A promise that resolves to each syntax fragment's effective contrast ratio.
 */
const getInlineContrast = async (edits: Locator): Promise<{ text: string; contrast: number }[]> =>
  edits.evaluateAll(async (nodes) => {
    // getAnimations flushes pending style changes, so it includes transitions the change just started
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((transition) => transition.finished.catch(() => undefined)),
    );
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const luminance = (colors: string[]): number => {
      context.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const [red, green, blue] = Array.from(
        context.getImageData(0, 0, 1, 1).data.slice(0, 3),
        (channel) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    };
    return nodes.flatMap((edit) =>
      Array.from(edit.querySelectorAll('span')).map((syntax) => {
        const layers: string[] = [];
        for (let node: Element | null = syntax; node; node = node.parentElement) {
          layers.unshift(getComputedStyle(node).backgroundColor);
        }
        const background = luminance(['white', ...layers]);
        const foreground = luminance(['white', ...layers, getComputedStyle(syntax).color]);
        return {
          text: syntax.textContent ?? '',
          contrast:
            (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05),
        };
      }),
    );
  });

const stubYouTube = async (context: BrowserContext): Promise<void> => {
  await context.route('https://www.youtube-nocookie.com/**', async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="en"><head><title>Player fixture</title></head><body><button>Play fixture</button></body></html>',
    });
  });
};

describe('published website UI package', () => {
  test('packs only the documented runtime, component, style, and package files', () => {
    const output = runPackageManager(
      getPackageManagerEntrypoint(),
      ['pack', '--dry-run', '--json'],
      { cwd: projectDirectory, encoding: 'utf8' },
    );
    const packResult = JSON.parse(output) as IPackDryRunResult;
    const packedPaths = packResult.files.map((file) => file.path);

    expect(packResult).toMatchObject({ name: '@moldea.ai/website-ui', version: '6.1.2' });
    expect(readFileSync(path.join(projectDirectory, 'README.md'), 'utf8')).toContain(
      `pnpm add @moldea.ai/website-ui@${packResult.version}`,
    );
    expect(packedPaths).toContain('src/components/inspection-list/inspection-list.component.astro');
    expect(packedPaths).toContain(
      'src/components/inspection-dialog/inspection-dialog.component.astro',
    );
    expect(packedPaths).not.toContain(
      'src/components/inspection-list/output/inspection-output.component.astro',
    );
    expect(packedPaths).not.toContain(
      'src/components/inspection-dialog/overview/inspection-overview.component.astro',
    );
    expect(packedPaths).not.toContain(
      'src/components/inspection-dialog/output/inspection-output.component.astro',
    );
    expect(packedPaths).toContain('src/components/accordion/accordion.component.astro');
    expect(packedPaths).toContain('src/components/code-block/code-block.component.astro');
    expect(packedPaths).toContain('src/components/code-overflow/code-overflow.component.astro');
    expect(packedPaths).toContain(
      'src/components/code-copy-controls/code-copy-controls.component.astro',
    );
    expect(packedPaths).toContain(
      'src/components/connection-label/connection-label.component.astro',
    );
    expect(packedPaths).toContain('src/components/hero-backdrop/hero-backdrop.component.astro');
    expect(packedPaths).toContain('src/components/icon-tile/icon-tile.component.astro');
    expect(packedPaths).toContain('src/components/code-text/code-text.component.astro');
    expect(packedPaths).toContain('dist/evaluation-replay.js');
    expect(packedPaths).toContain('dist/index.js');
    expect(packedPaths).toContain('dist/runtime-catalog.js');
    expect(packedPaths).toContain('dist/runtime-catalog/index.d.ts');
    expect(packedPaths).toContain('runtime-logos/microsoft.png');
    expect(packedPaths).toContain('src/components/runtime-grid/runtime-grid.component.astro');
    expect(packedPaths).toContain('dist/code-diff.js');
    expect(packedPaths).toContain('dist/code-presentation.js');
    expect(packedPaths).toContain('dist/code-presentation/index.d.ts');
    expect(packedPaths).toContain('src/components/code-diff/code-diff.component.astro');
    expect(packedPaths).toContain('src/components/code-diff/rows/code-diff-rows.component.astro');
    expect(packedPaths).toContain('src/components/code-diff/line/code-diff-line.component.astro');
    expect(packedPaths).toContain('dist/markdown.js');
    expect(packedPaths).toContain('src/components/conversation/conversation.component.astro');
    expect(packedPaths).toContain(
      'src/components/conversation-message/conversation-message.component.astro',
    );
    expect(packedPaths.some((file) => file.includes('inline-brand-text'))).toBe(false);
    expect(packedPaths).toContain('dist/site/index.d.ts');
    expect(packedPaths).toContain('src/styles.css');
    expect(packedPaths).toContain('src/tokens.css');
    expect(packedPaths).toContain('src/components/local-search/local-search.component.astro');
    expect(packedPaths).toContain(
      'src/components/navigation-progress/navigation-progress.component.astro',
    );
    expect(packedPaths).toContain(
      'src/components/evaluation-replay/evaluation-replay.component.astro',
    );
    expect(packedPaths).toContain('src/components/tabbed-panels/tabbed-panels.component.astro');
    expect(packedPaths).toContain('src/components/dialog/dialog.component.astro');
    expect(packedPaths).toContain('src/components/youtube-video/youtube-video.component.astro');
    expect(packedPaths).toContain('src/youtube-video/index.ts');
    expect(packedPaths).toContain(
      'src/components/youtube-video-dialog/youtube-video-dialog.component.astro',
    );
    expect(packedPaths).toContain(
      'src/components/youtube-video-dialog/icon/youtube-icon.component.astro',
    );
    expect(packedPaths).toContain('src/dialog-lifecycle/index.ts');
    expect(packedPaths).toContain('src/components/file-preview/file-preview.component.astro');
    expect(packedPaths).toContain('src/components/file-tree/file-tree.component.astro');
    expect(packedPaths).toContain('src/components/result-summary/result-summary.component.astro');
    expect(packedPaths).toContain('LICENSE');
    expect(packedPaths).toContain('README.md');
    expect(packedPaths).toContain('cover.png');
    expect(packedPaths).toContain('package.json');
    expect(packedPaths.some((filePath) => filePath.includes('.test-'))).toBe(false);
    expect(packedPaths.some((filePath) => filePath.startsWith('docs/'))).toBe(false);
  });

  // real tarball installation, Astro builds, and 12 diff cases exceed four minutes on macOS/Windows CI
  test('installs the real tarball and builds an Astro consumer using every public component', async () => {
    const packageManagerEntrypoint = getPackageManagerEntrypoint();
    const temporaryDirectory = createTemporaryDirectory();
    const packDirectory = path.join(temporaryDirectory, 'pack');
    const fixtureDirectory = path.join(temporaryDirectory, 'fixture');
    const pagesDirectory = path.join(fixtureDirectory, 'src', 'pages');
    const inlineCases = [
      {
        name: 'Call rename',
        before: 'getUser();',
        after: 'getAccount();',
        removed: [['getUser']],
        added: [['getAccount']],
      },
      {
        name: 'Code rewrite',
        before: 'const total = items.length; if (total > 0) return total;',
        after: 'for (const entry of entries) { await save(entry, { force: true }); }',
        removed: [[]],
        added: [[]],
      },
      {
        name: 'Prose rewrite',
        before: 'Read the saved pickup policy before replying.',
        after: 'Archive the weekly sales report after processing.',
        removed: [[]],
        added: [[]],
      },
      {
        name: 'Mixed insertion',
        before: 'const count = getCount();',
        after: 'const count = readCount();\nstartWorker();',
        removed: [['getCount']],
        added: [['readCount'], []],
      },
      {
        name: 'Mixed deletion',
        before: 'const count = readCount();\nstartWorker();',
        after: 'const count = getCount();',
        removed: [['readCount'], []],
        added: [['getCount']],
      },
      {
        name: 'Wrapped insertion',
        before: 'policy and quote it.',
        after:
          'policy, confirm the customer identity\nwith two separate checks recorded in the ticket,\nand quote it.',
        removed: [[]],
        added: [[], [], []],
      },
      {
        name: 'Wrapped deletion',
        before:
          'policy, confirm the customer identity\nwith two separate checks recorded in the ticket,\nand quote it.',
        after: 'policy and quote it.',
        removed: [[], [], []],
        added: [[]],
      },
      {
        name: 'Syntax grouping',
        before: 'const value = foo(10);',
        after: 'const value = bar(14, true);',
        removed: [['foo', '10']],
        added: [['bar', '14, true']],
      },
      {
        name: 'String and comment',
        before: 'const label = "old"; // previous',
        after: 'const label = "new"; // updated',
        removed: [['old', 'previous']],
        added: [['new', 'updated']],
      },
      {
        name: 'Booking rewrite',
        before: ") => availableSlots.includes(slot) ? 'confirmed' : 'unavailable';",
        after:
          "  isSameDay: boolean,\n) => {\n  if (!availableSlots.includes(slot)) {\n    return 'unavailable';\n  }\n  return isSameDay\n    ? 'pending_staff_approval'\n    : 'confirmed';\n};",
        removed: [[]],
        added: [[], [], [], [], [], [], [], [], []],
      },
      {
        name: 'Refund boundary',
        before: 'return completedDays <= 30;',
        after: 'return completedDays <= 14;',
        removed: [['30']],
        added: [['14']],
      },
      {
        name: 'Short multiline change',
        before: 'Read the policy and quote it.',
        after: 'Read the updated policy\nand quote it.',
        removed: [[]],
        added: [['updated'], []],
      },
      {
        name: 'Markdown source',
        before: '# Policy: **30 days**, `approval`, [staff](/staff), and <b>source</b>.',
        after: '# Policy: **14 days**, `approval`, [staff](/staff), and <b>source</b>.',
        removed: [['30']],
        added: [['14']],
      },
    ];

    mkdirSync(packDirectory, { recursive: true });
    mkdirSync(pagesDirectory, { recursive: true });
    runPackageManager(packageManagerEntrypoint, ['pack', '--pack-destination', packDirectory], {
      cwd: projectDirectory,
      encoding: 'utf8',
    });

    const tarballName = readdirSync(packDirectory).find((fileName) => fileName.endsWith('.tgz'));

    if (tarballName === undefined) {
      throw new Error('The Website UI tarball was not created.');
    }

    const tarballPath = path.join(packDirectory, tarballName);

    writeFileSync(
      path.join(fixtureDirectory, 'package.json'),
      `${JSON.stringify(
        {
          name: 'moldea-website-ui-tarball-consumer',
          private: true,
          type: 'module',
          dependencies: {
            '@astrojs/check': '0.9.10',
            '@moldea.ai/website-ui': `file:${tarballPath}`,
            '@tailwindcss/vite': '4.3.3',
            astro: '7.2.8',
            'jg-exception': '1.7.1',
            tailwindcss: '4.3.3',
            typescript: '6.0.3',
          },
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(
      path.join(fixtureDirectory, 'astro.config.mjs'),
      [
        "import tailwindcss from '@tailwindcss/vite';",
        "import { defineConfig } from 'astro/config';",
        '',
        'export default defineConfig({',
        '  vite: { plugins: [tailwindcss()] },',
        '});',
        '',
      ].join('\n'),
    );
    writeFileSync(
      path.join(fixtureDirectory, 'tsconfig.json'),
      `${JSON.stringify(
        {
          extends: 'astro/tsconfigs/strict',
          include: ['.astro/types.d.ts', '**/*'],
          exclude: ['dist'],
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(
      path.join(fixtureDirectory, 'src', 'styles.css'),
      "@import '@moldea.ai/website-ui/styles.css';\n",
    );
    writeFileSync(
      path.join(pagesDirectory, 'index.astro'),
      [
        '---',
        "import type { ComponentProps } from 'astro/types';",
        "import { ClientRouter } from 'astro:transitions';",
        "import ActionButton from '@moldea.ai/website-ui/action-button';",
        "import Accordion from '@moldea.ai/website-ui/accordion';",
        "import ActionLink from '@moldea.ai/website-ui/action-link';",
        "import BrandLogo from '@moldea.ai/website-ui/brand-logo';",
        "import Breadcrumbs from '@moldea.ai/website-ui/breadcrumbs';",
        "import CodeDiff from '@moldea.ai/website-ui/code-diff';",
        "import CodeBlock from '@moldea.ai/website-ui/code-block';",
        "import CodeCopyControls from '@moldea.ai/website-ui/code-copy-controls';",
        "import ConnectionLabel from '@moldea.ai/website-ui/connection-label';",
        "import DocumentationShell from '@moldea.ai/website-ui/documentation-shell';",
        "import Dialog from '@moldea.ai/website-ui/dialog';",
        "import EvaluationReplay from '@moldea.ai/website-ui/evaluation-replay';",
        "import InspectionFinding from '@moldea.ai/website-ui/inspection-finding';",
        "import InspectionList from '@moldea.ai/website-ui/inspection-list';",
        "import InspectionDialog from '@moldea.ai/website-ui/inspection-dialog';",
        "import type { IInspectionFindingView, IInspectionResultView } from '@moldea.ai/website-ui/inspection-presentation';",
        "import FilePreview from '@moldea.ai/website-ui/file-preview';",
        "import FileTree from '@moldea.ai/website-ui/file-tree';",
        "import HeroBackdrop from '@moldea.ai/website-ui/hero-backdrop';",
        "import IconTile from '@moldea.ai/website-ui/icon-tile';",
        "import CodeText from '@moldea.ai/website-ui/code-text';",
        "import Conversation from '@moldea.ai/website-ui/conversation';",
        "import ConversationMessage from '@moldea.ai/website-ui/conversation-message';",
        "import LocalSearch from '@moldea.ai/website-ui/local-search';",
        "import NavigationProgress from '@moldea.ai/website-ui/navigation-progress';",
        "import RuntimeGrid from '@moldea.ai/website-ui/runtime-grid';",
        "import ResultSummary from '@moldea.ai/website-ui/result-summary';",
        "import SiteFooter from '@moldea.ai/website-ui/site-footer';",
        "import SiteHeader from '@moldea.ai/website-ui/site-header';",
        "import StatusBadge from '@moldea.ai/website-ui/status-badge';",
        "import TabbedPanels from '@moldea.ai/website-ui/tabbed-panels';",
        "import ThemeBootstrap from '@moldea.ai/website-ui/theme-bootstrap';",
        "import ThemeControl from '@moldea.ai/website-ui/theme-control';",
        "import YouTubeVideo from '@moldea.ai/website-ui/youtube-video';",
        "import { buildEvaluationReplayPathTree, type IEvaluationReplayModel } from '@moldea.ai/website-ui/evaluation-replay-model';",
        "import { renderMarkdownDocument, renderMarkdownFragment } from '@moldea.ai/website-ui/markdown';",
        "import { withBase } from '@moldea.ai/website-ui/site';",
        "import '../styles.css';",
        '',
        "const rendered = await renderMarkdownDocument('# Fixture\\n\\n## moldea Shared Markdown');",
        "const conversationDocument = await renderMarkdownDocument('> **You**\\n>\\n> Inspect `@moldea.ai/core`.\\n\\n> **Coding agent**\\n>\\n> The declared export exists.', { conversations: true });",
        "const tree = buildEvaluationReplayPathTree([{ path: 'src/index.ts', type: 'file' }]);",
        "const replay = { trials: [{ confirmationIndex: 3, evaluatedAt: '2026-09-10T00:00:00.000Z', id: 'confirmation-3', kind: 'confirmation', steps: [{ kind: 'message', role: 'coding-agent', source: 'recorded', content: '# Recorded report\\n\\n## Attributes\\n\\nAdded the greeting helper.\\n\\n' + String.fromCharCode(96).repeat(3) + 'js\\nexport const greet = (name) => name;\\n' + String.fromCharCode(96).repeat(3) + '\\n\\n' + String.fromCharCode(96).repeat(3) + 'gitattributes\\n* text=auto\\n' + String.fromCharCode(96).repeat(3) }], title: 'Confirmation 3' }] } satisfies IEvaluationReplayModel;",
        "const navigationItems = [{ href: '/', isActive: true, label: 'moldea Home' }, { href: '/repository-format/', isActive: false, label: 'Repository Format', compactLabel: 'Repo. Format' }] satisfies ComponentProps<typeof SiteHeader>['navigationItems'];",
        'const fileProps = { path: "src/returns/policy.ts", label: "Return policy", tone: "warning" } satisfies ComponentProps<typeof FilePreview>;',
        'const codeProps = { source: "echo order-status", language: "sh", variant: "plain", copyable: true, ariaLabel: "Order status command" } satisfies ComponentProps<typeof CodeBlock>;',
        'const contextBefore = Array.from({ length: 16 }, (_, index) => `const slot${index} = "${"booking-time-".repeat(16)}";`).join("\\n") + "\\n";',
        'const contextAfter = contextBefore.replace("slot8", "availableSlot8");',
        'const diffProps = { oldValue: "const hours = getHours(10);\\n// Previous hours\\n", newValue: "const hours = getHours(14);\\n// Updated hours\\n", language: "typescript", ariaLabel: "Booking changes", view: "unified", variant: "plain" } satisfies ComponentProps<typeof CodeDiff>;',
        `const inlineCases = ${JSON.stringify(inlineCases)};`,
        'const recordedInlinePatch = (before: string, after: string) => ["--- a/policy.ts", "+++ b/policy.ts", `@@ -1,${before.split("\\n").length} +1,${after.split("\\n").length} @@`, ...before.split("\\n").map((line) => "-" + line), ...after.split("\\n").map((line) => "+" + line), ""].join("\\n");',
        'const nonCopyableCodeProps = { source: "incomplete result", language: "text", copyable: false, ariaLabel: "Incomplete result" } satisfies ComponentProps<typeof CodeBlock>;',
        'const longProse = "Offer available times and send same-day requests to staff. ".repeat(32);',
        'const longCode = JSON.stringify({ instructions: longProse });',
        'const longSourceLine = "available-slot-".repeat(32) + "end-of-source";',
        'const longLiteral = "const request = " + JSON.stringify(longSourceLine) + ";";',
        'const fence = String.fromCharCode(96).repeat(3);',
        'let fenceIndex = 0;',
        'const fenceHtml = (await renderMarkdownFragment(["markdown", "text", "yaml", "json", ""].map((language) => [fence + language, longProse, fence].join("\\n")).join("\\n\\n"))).replaceAll(\'aria-label="Code block"\', () => `aria-label="Fenced source ${++fenceIndex}"`);',
        'const tableHtml = await renderMarkdownFragment(["| Configuration | Diagnostics | Responsibilities | Reference |", "| --- | --- | --- | --- |", "| Characteristically | Incomprehensibilities | Counterrevolutionaries | [Core limits](https://example.com/core/#resource-limits) |"].join("\\n"));',
        'const mixedPatch = ["--- a/policy.md", "+++ b/policy.md", "@@ -1 +1 @@", "-" + longProse, "+" + longProse + "Ask for approval.", "--- a/service.ts", "+++ b/service.ts", "@@ -1 +1 @@", "-const before = " + longCode + ";", "+const after = " + longCode + ";", ""].join("\\n");',
        'const unchangedSource = "const approval = true;\\nconst confirmed = false;\\n";',
        'const connectionProps = { tone: "danger" } satisfies ComponentProps<typeof ConnectionLabel>;',
        'const accordionProps = { id: "check-two", group: "fixture-accordion", title: "Second check", isOpen: true } satisfies ComponentProps<typeof Accordion>;',
        'const summaryProps = { title: "Reference not found", description: "The declared file is absent.", tone: "danger", as: "h2", headingId: "composed-result-title", ariaLabel: "Fixture outcome" } satisfies ComponentProps<typeof ResultSummary>;',
        'const dialogProps = { id: "fixture-wide", title: "Detailed evidence", triggerLabel: "Inspect evidence", triggerVariant: "primary", triggerSize: "lg", size: "large", panelClass: "sm:h-[32rem]!", description: "Recorded evidence details." } satisfies ComponentProps<typeof Dialog>;',
        'const videoProps = { videoUrl: "https://www.youtube.com/watch?v=M7lc1UVf-VE&autoplay=1&t=30", title: \'Inline tutorial "<sample>"\', id: "inline-video", role: "group", "aria-label": "Inline tutorial" } satisfies ComponentProps<typeof YouTubeVideo>;',
        'const iconDialogProps = { id: "fixture-icon", title: "Complete source", triggerLabel: "Open complete source", triggerAriaLabel: "Open complete source in a larger view", triggerVariant: "ghost", triggerSize: "icon-xs", size: "large" } satisfies ComponentProps<typeof Dialog>;',
        'const nativeRecord = { kind: "diagnostic", key: "native-missing", code: "MOLDEA_REFERENCE_MISSING", severity: "error", group: "references", message: "The declared policy file is absent.", path: "/moldea/moldea.yaml", pointer: "/context/~1moldea~1policy.md/bindings/0", range: { start: { line: 2, column: 3 }, end: { line: 2, column: 29 } }, details: { referencedPath: "src/policy.ts" }, retained: { original: true } };',
        'const missing = { id: "missing", kind: "structural", code: nativeRecord.code, severity: "error", group: "references", message: nativeRecord.message, path: nativeRecord.path, record: nativeRecord, field: ["context", "/moldea/policy.md", "bindings", "0"], target: { label: "Referenced file", value: "src/policy.ts", icon: "file" }, facts: [], guidanceHref: withBase("/packages/core/diagnostics/#references-context-and-decisions", "/preview/"), declaration: { path: nativeRecord.path, label: "Declared in", language: "yaml", content: "references:\\n  - path: src/policy.ts", startingLineNumber: 1, highlightedLines: [2] }, evidence: [{ path: "src/policy.ts", language: "typescript", label: "Referenced file", isMissing: true }] } satisfies IInspectionFindingView;',
        'const passed = { title: "Validation complete", label: "Passed", tone: "success", findings: [], bindings: [] } satisfies IInspectionResultView;',
        'const failed = { ...passed, title: "Validation failed", label: "Blocking", tone: "danger", findings: [missing] } satisfies IInspectionResultView;',
        'const acceptedRecord = { code: "MOLDEA_IMPACT_PATTERN_UNMATCHED", severity: "warning", group: "references", message: "No current file matches the declared pattern.", path: "src/" + "long-directory/".repeat(8) + "policy.ts", subject: "/planned/**", qualifier: null, acceptable: true, accepted: true, reason: "Generated files arrive during the release build." };',
        'const acceptedFinding = { id: "accepted", kind: "structural", code: acceptedRecord.code, severity: "warning", group: "references", message: acceptedRecord.message, path: acceptedRecord.path, accepted: true, reason: acceptedRecord.reason, record: acceptedRecord, field: [], facts: [], evidence: [], guidanceHref: withBase("/packages/core/diagnostics/#references-context-and-decisions", "/preview/") } satisfies IInspectionFindingView;',
        'const warningRecord = { code: "MOLDEA_INTEGRATION_LINK_UNRESOLVED", severity: "warning", group: "integration", message: "An instruction link does not resolve.", path: "/AGENTS.md", pointer: "/integration", subject: "/AGENTS.md", qualifier: "./missing.md", acceptable: true };',
        'const warningFinding = { id: "warning", kind: "structural", code: warningRecord.code, severity: "warning", group: "integration", message: warningRecord.message, path: warningRecord.path, record: warningRecord, field: ["integration"], facts: [{ label: "Reason", value: "External link (external-link)", icon: "reason" }], guidanceHref: "/packages/core/diagnostics/#coding-agent-integration", evidence: [], acceptance: \'acceptedWarnings:\\n  - code: "MOLDEA_INTEGRATION_LINK_UNRESOLVED"\\n    subject: "/AGENTS.md"\\n    qualifier: "./missing.md"\\n    reason:\\n    # Required: explain why this warning is accepted.\' } satisfies IInspectionFindingView;',
        'const multiple = { ...failed, title: "Inspection complete", findings: [acceptedFinding, missing, warningFinding] } satisfies IInspectionResultView;',
        'const illustrated = { title: "Illustrative policy review", label: "Blocking", tone: "danger", bindings: [], findings: [{ id: "authority", kind: "illustrative", code: "CONTEXT_CONTRADICTED", severity: "error", category: "context", message: "Only managers can approve refunds.", evidence: [{ path: "project.md", label: "Project rule", language: "markdown", content: "Only managers can approve refunds.", isExcerpt: true }, { path: "instruction.md", label: "Changed instruction", language: "markdown", beforeContent: "Explain the refund policy.", content: "Approve refunds for customers.", isExcerpt: true }] }], limitation: "Illustrative finding." } satisfies IInspectionResultView;',
        'const many = { ...illustrated, title: "Policy findings", findings: Array.from({ length: 32 }, (_, index) => ({ ...illustrated.findings[0], id: `policy-${index}`, message: `Policy finding ${index + 1}`, evidence: [] })) } satisfies IInspectionResultView;',
        'const refused = { ...passed, title: "Operation refused", label: "Refused", tone: "warning", code: "INVALID_PAGE_REQUEST" } satisfies IInspectionResultView;',
        'const bindingResult = { ...passed, title: "Binding outcomes", label: "Result", tone: "neutral", bindings: [{ relationship: "instruction-loader", path: "src/loader.ts", symbol: "loadPolicy", owner: { label: "Agent", value: "support", icon: "agent" }, outcome: "passed" }, { relationship: "context-binding", path: "src/policy.ts", symbol: "policy", outcome: "failed" }, { relationship: "decision-binding", path: "policy.md", outcome: "not-checked", reason: "No export was declared for this binding." }] } satisfies IInspectionResultView;',
        '---',
        '<html lang="en" data-theme="system">',
        '  <head>',
        '    <meta charset="utf-8" />',
        '    <ClientRouter />',
        '    <ThemeBootstrap storageKey="fixture-theme" />',
        '  </head>',
        '  <body>',
        '    <NavigationProgress />',
        '    <CodeCopyControls />',
        '    <SiteHeader navigationItems={navigationItems} searchAriaLabel="Search fixture" searchHref="/search/" searchIsActive={false} sourceAriaLabel="Fixture source" sourceHref="https://example.com/source" themeStorageKey="fixture-theme">',
        '      <span slot="brand">Fixture brand</span>',
        '    </SiteHeader>',
        '    <BrandLogo compact darkCompactLogoPath="/dark-icon.png" darkLogoPath="/dark.png" homeLabel="Fixture home" lightCompactLogoPath="/light-icon.png" lightLogoPath="/light.png" suffix="fixture" />',
        '    <BrandLogo basePath="/preview/" darkCompactLogoPath="/dark-icon.png" darkLogoPath="/dark.png" homeLabel="Preview home" lightCompactLogoPath="/light-icon.png" lightLogoPath="/light.png" />',
        '    <Breadcrumbs items={[{ href: "/", label: "Home" }, { label: "moldea Fixture" }]} />',
        '    <p>Use moldea here and preserve @moldea.ai/core as one token.</p>',
        '    {conversationDocument.blocks.map((block) => block.kind === "html" ? <div set:html={block.html} /> : <Conversation>{block.messages.map((message) => <ConversationMessage role={message.role}><div set:html={message.html} /></ConversationMessage>)}</Conversation>)}',
        '    <Conversation><ConversationMessage role="assistant"><p>Recorded change</p><div class="conversation-message-footer" data-bubble-footer><p>Files changed</p></div></ConversationMessage></Conversation>',
        '    <ActionLink href="https://example.com" target="_blank" rel="author">External action</ActionLink>',
        '    <ActionButton>Run</ActionButton>',
        '    <section class="relative overflow-hidden"><HeroBackdrop /><h1 class="relative">Consumer hero</h1></section>',
        '    <CodeBlock source={JSON.stringify({ valid: false })} language="json" />',
        '    <CodeBlock {...codeProps} />',
        '    <CodeBlock source="echo panel" language="sh" headerLabel="panel.sh" ariaLabel="Panel header source" />',
        '    <CodeBlock source="echo plain" language="sh" variant="plain" headerLabel="plain.sh" ariaLabel="Plain header source" />',
        '    <FilePreview path="fixtures/single.ts"><CodeBlock source="const single = 1;" language="typescript" variant="plain" ariaLabel="Single preview source" /></FilePreview>',
        '    <FilePreview path="fixtures/multiple.ts"><CodeBlock source="const first = 1;" language="typescript" variant="plain" ariaLabel="First preview source" /><CodeBlock source="const second = 2;" language="typescript" variant="plain" ariaLabel="Second preview source" /></FilePreview>',
        '    <FilePreview path="fixtures/header.ts"><CodeBlock source="const header = 1;" language="typescript" variant="plain" headerLabel="header.ts" ariaLabel="Preview explicit header source" /></FilePreview>',
        '    <div data-code-copy="false"><CodeBlock source="echo opt-out" language="sh" ariaLabel="Ancestor opt-out source" /></div>',
        '    <CodeBlock source={"name: example\\n\\n  literal: <tag>\\n"} language="yaml" startingLineNumber={8} highlightedLines={[8, 10]} ariaLabel="Numbered excerpt" />',
        '    <CodeDiff {...diffProps} overflow="wrap" />',
        '    <CodeDiff {...diffProps} overflow="wrap" view="split" ariaLabel="Booking changes split" />',
        '    <template data-inline-fixtures>{inlineCases.map((example) => (["unified", "split"] as const).map((view) => <><CodeDiff oldValue={example.before} newValue={example.after} language={example.name === "Markdown source" ? "markdown" : "typescript"} ariaLabel={`${example.name} ${view}`} view={view} overflow="wrap" /><CodeDiff patch={recordedInlinePatch(example.before, example.after)} language={example.name === "Markdown source" ? "markdown" : "typescript"} ariaLabel={`${example.name} recorded ${view}`} view={view} overflow="wrap" /></>))}</template>',
        '    <CodeDiff oldValue={contextBefore} newValue={contextAfter} language="typescript" ariaLabel="Availability changes" view="split" overflow="wrap" />',
        '    <CodeDiff oldValue={contextBefore} newValue={contextAfter} language="typescript" ariaLabel="Availability changes scroll" overflow="scroll" />',
        '    <CodeDiff oldValue={contextBefore} newValue={contextAfter} language="typescript" ariaLabel="Availability changes split scroll" view="split" overflow="scroll" />',
        '    <CodeDiff oldValue="" newValue={\'<script>literal</script>\'} />',
        '    <CodeDiff patch={"--- a/policy.ts\\n+++ b/policy.ts\\n@@ -8 +8 @@\\n-const hours = getHours(10);\\n+const hours = getHours(14);\\n"} language="typescript" view="split" ariaLabel="Recorded policy change" />',
        '    <CodeDiff patch={"Binary files a/image.png and b/image.png differ\\n"} ariaLabel="Recorded binary change" />',

        '    <CodeBlock {...nonCopyableCodeProps} />',
        '    <CodeBlock source="Plain text wraps in narrow containers." language="text" ariaLabel="Plain excerpt" />',
        '    <section data-wrapping-fixtures>',
        '      <CodeBlock source={longProse} language="markdown" ariaLabel="Markdown block" />',
        '      <CodeBlock source={longProse} language="text" ariaLabel="Text block" />',
        '      <CodeBlock source={longCode} language="json" ariaLabel="JSON block" />',
        '      <CodeBlock source={"instructions: " + longProse} language="yaml" ariaLabel="YAML block" />',
        '      <CodeBlock source={longCode} language="json" overflow="wrap" ariaLabel="Wrapped code block" />',
        '      <CodeBlock source={longProse} language="markdown" overflow="scroll" ariaLabel="Scrolling Markdown block" />',
        '      <CodeBlock source={longLiteral} language="typescript" variant="plain" copyable={false} ariaLabel="Compact scrolling source" />',
        '      <CodeBlock source={"Booking slots\\n" + longSourceLine} variant="plain" copyable={false} startingLineNumber={8} highlightedLines={[9]} ariaLabel="Numbered scrolling source" />',
        '      <div data-numbered-fit-fixture><CodeBlock source={"Booking slots\\n  const policy = end-of-source;"} variant="plain" copyable={false} startingLineNumber={8} highlightedLines={[9]} ariaLabel="Numbered fit boundary" /></div>',
        '      <CodeBlock source={longLiteral} variant="plain" overflow="wrap" copyable={false} ariaLabel="Compact wrapped source" />',
        '      <div class="prose-moldea" data-overflow-fences set:html={fenceHtml} />',
        '      <div class="prose-moldea" data-overflow-table set:html={tableHtml} />',
        '      <CodeDiff oldValue={longProse} newValue={longProse + "Ask for approval."} language="markdown" ariaLabel="Markdown diff" />',
        '      <CodeDiff oldValue={longProse} newValue={longProse + "Ask for approval."} language="text" ariaLabel="Text diff" />',
        '      <CodeDiff oldValue={longCode} newValue={longCode.replace("instructions", "current")} language="json" ariaLabel="JSON diff" />',
        '      <CodeDiff oldValue={longLiteral} newValue={longLiteral.replace("request", "booking")} language="typescript" ariaLabel="Final token diff" />',
        '      <CodeDiff oldValue={longProse} newValue={"New " + longProse} language="markdown" overflow="scroll" ariaLabel="Scrolling Markdown diff" />',
        '      <CodeDiff oldValue={longCode} newValue={longProse + longCode} language="typescript" view="split" overflow="wrap" ariaLabel="Wrapped split diff" />',
        '      <CodeDiff patch={mixedPatch} ariaLabel="Mixed patch" view="split" />',
        '      <CodeDiff patch={mixedPatch} overflow="wrap" ariaLabel="Wrapped mixed patch" />',
        '      <CodeDiff patch={mixedPatch} overflow="scroll" ariaLabel="Scrolling mixed patch" />',
        '      <FilePreview path="src/policy.ts"><CodeDiff {...diffProps} ariaLabel="Changed edge spacing" variant="plain" /></FilePreview>',
        '      <FilePreview path="src/policy.ts"><CodeDiff oldValue={unchangedSource} newValue={unchangedSource} language="typescript" ariaLabel="Unchanged edge spacing" variant="plain" /></FilePreview>',
        '    </section>',
        '    <ConnectionLabel {...connectionProps}><span slot="icon">!</span>Missing from <code class="inline-code">moldea.yaml</code></ConnectionLabel>',
        '    <ConnectionLabel>Linked file</ConnectionLabel>',
        '    <section><h2>Fixture checks</h2><Accordion id="check-one" group="fixture-accordion" title="First check" description="One concise outcome."><StatusBadge slot="status" label="Valid" tone="success" size="sm" /><p>First visual</p></Accordion><Accordion {...accordionProps}><FilePreview path="src/policy.ts" label="Policy"><p>Second visual</p></FilePreview></Accordion></section>',
        '    <Accordion id="closed-check" title="Closed check"><p>Optional detail</p></Accordion>',
        '    <FilePreview {...fileProps}><span slot="icon">File</span><StatusBadge slot="status" label="Missing" size="sm" tone="danger" /><pre class="code-block" tabindex="0" role="group" aria-label="Return policy source"><code>export const returnWindowDays = 30;</code></pre></FilePreview>',
        '    <section aria-label="Inline file markers" class="max-w-64"><FilePreview path="src/support/long-directory-name/order-lookup.ts" statusLayout="inline"><StatusBadge slot="status" label="M" size="sm" tone="warning" /></FilePreview><FilePreview path="moldea/agents/support/instruction.md" label="Instructions" statusLayout="inline"><StatusBadge slot="status" label="A" size="sm" tone="success" /></FilePreview></section>',
        '    <FileTree ariaLabel="Repository files" nodes={[{ kind: "file", name: "policy.md", path: "policy.md", removed: true }]} />',
        '    <Dialog id="composed-result" title="Reference not found" triggerLabel="Inspect composed result" isOverlayCloseEnabled><ResultSummary slot="heading" {...summaryProps}><span slot="icon">!</span><StatusBadge slot="status" label="Invalid" size="sm" tone="danger" /></ResultSummary><p>Composed result body</p></Dialog>',
        '    <ResultSummary title="Metadata available" description="Logical paths only." as="h3" />',
        '    <p><IconTile size="sm" tone="success">1</IconTile><CodeText value={"a".repeat(64)} /><CodeText value="src/answer-cache.ts" /><CodeText value="sha256-digest" title="Recorded digest" /></p>',
        '    <Dialog id="fixture-result" title="Fixture result" triggerLabel="View result"><div slot="heading"><h2 id="fixture-result-title">Fixture result</h2><StatusBadge label="Invalid" size="sm" tone="danger" /><p>Recorded check</p></div><p>Result content</p></Dialog>',
        '    <Dialog id="fixture-details" title="Fixture details" triggerLabel="View details"><p>Details without a badge</p></Dialog>',
        '    <Dialog {...dialogProps}><p>Wide evidence content</p></Dialog>',
        '    <Dialog {...iconDialogProps}><p>Expanded source content</p></Dialog>',
        '    <main data-inspection-fixture class="mx-auto max-w-3xl space-y-6 px-3"><h2>Inspection examples</h2><section aria-label="Passed result"><InspectionList id="passed" result={passed} /></section><section aria-label="Single finding result"><InspectionList id="single" result={failed} /></section><section aria-label="Authored illustration"><InspectionList id="illustrated" result={illustrated} /></section><section aria-label="Many findings"><InspectionList id="many" result={many} /></section><section aria-label="Refused result"><InspectionList id="refused" result={refused} /></section><section aria-label="Binding outcomes"><InspectionList id="bindings" result={bindingResult} /></section><section aria-label="Visible binding outcomes"><InspectionList id="visible-bindings" result={bindingResult} isBindingDisclosureOpen /></section><Dialog id="outer-case" title="Case details" triggerLabel="Open case"><InspectionList id="multiple" result={multiple} /></Dialog><section aria-label="Standalone finding"><InspectionFinding finding={missing} dialogId="standalone-finding" /><InspectionDialog id="standalone-finding" finding={missing} /></section><a href="/runtimes/">Navigate to runtimes</a></main>',
        '    <section aria-label="Standalone accepted finding"><InspectionFinding finding={acceptedFinding} dialogId="standalone-accepted" /><InspectionDialog id="standalone-accepted" finding={acceptedFinding} /></section>',
        '    <ActionLink href={withBase("/docs/")}>Docs</ActionLink>',
        '    <StatusBadge label="Available" tone="success" />',
        '    <CodeDiff patch={"--- a/policy.ts\\n+++ b/policy.ts\\n@@ -1000 +1000 @@\\n-export const days = 30;\\n+export const days = 60;\\n"} ariaLabel="Four-digit lines" overflow="wrap" />',
        '    <TabbedPanels ariaLabel="Fixture views" id="fixture-tabs" items={[{ id: "first", label: "First", slotName: "first" }, { id: "second", label: "Second", slotName: "second" }]}><p slot="first">First panel</p><p slot="second">Second panel</p></TabbedPanels>',
        '    <EvaluationReplay id="fixture-replay" replay={replay} />',
        '    <DocumentationShell breadcrumbs={[{ href: "/", label: "Home" }, { label: "moldea Docs" }]} currentRoute="/docs/" headings={rendered.headings} navigationGroups={[{ label: "moldea Guides", items: [{ href: "/docs/", label: "moldea Start" }] }]} previousPage={{ href: "/previous/", label: "Previous moldea guide" }} nextPage={{ href: "/next/", label: "Next moldea guide" }}><div class="prose-moldea" set:html={rendered.html} /></DocumentationShell>',
        '    <p>{tree[0]?.name}</p>',
        '    <section data-runtime-fixture><h2>Runtime labels</h2><RuntimeGrid /></section>',
        '    <section aria-label="YouTube examples" class="mx-auto max-w-3xl px-3"><h2>YouTube examples</h2><YouTubeVideo {...videoProps} /><YouTubeVideo videoUrl="https://youtu.be/M7lc1UVf-VE" title="Autoplay tutorial" autoPlay /></section>',
        '    <ThemeControl storageKey="fixture-theme" />',
        '    <LocalSearch action="/search/" failureMessage="Search unavailable." initialPrompt="Enter a query." placeholder="e.g. repository snapshots" searchIndexUrl="/search-index.json" shouldFocusOnLoad />',
        '    <SiteFooter hasTopSpacing={false}><p slot="brand">Fixture footer</p><nav slot="primary-navigation" aria-label="Fixture documentation">Docs</nav><nav slot="secondary-navigation" aria-label="Fixture project">Project</nav></SiteFooter>',
        '  </body>',
        '</html>',
        '',
      ].join('\n'),
    );

    runPackageManager(
      packageManagerEntrypoint,
      ['install', '--prefer-offline', '--ignore-scripts', '--frozen-lockfile=false'],
      { cwd: fixtureDirectory, encoding: 'utf8' },
    );
    const consumerRequire = createRequire(path.join(fixtureDirectory, 'package.json'));
    expect(() => consumerRequire.resolve('@moldea.ai/website-ui/inline-brand-text')).toThrow(
      'Package subpath',
    );
    writeFileSync(
      path.join(pagesDirectory, 'runtimes.astro'),
      [
        '---',
        "import RuntimeGrid from '@moldea.ai/website-ui/runtime-grid';",
        "import { ClientRouter } from 'astro:transitions';",
        "import { RUNTIME_CATALOG } from '@moldea.ai/website-ui/runtime-catalog';",
        "import microsoftLogo from '@moldea.ai/website-ui/runtime-logos/microsoft.png?url';",
        "import '../styles.css';",
        '---',
        '<html lang="en"><head><title>Runtime labels</title><ClientRouter /></head><body>',
        '<main data-runtime-count={RUNTIME_CATALOG.length}><RuntimeGrid />',
        '<img src={microsoftLogo} width="32" height="32" alt="Microsoft logo" /></main>',
        '</body></html>',
      ].join('\n'),
    );
    writeFileSync(
      path.join(pagesDirectory, 'videos.astro'),
      [
        '---',
        "import type { ComponentProps } from 'astro/types';",
        "import { ClientRouter } from 'astro:transitions';",
        "import Dialog from '@moldea.ai/website-ui/dialog';",
        "import ActionButton from '@moldea.ai/website-ui/action-button';",
        "import YouTubeVideoDialog from '@moldea.ai/website-ui/youtube-video-dialog';",
        "import '../styles.css';",
        'const videoProps = { id: "video-one", videoUrl: "https://youtu.be/M7lc1UVf-VE?autoplay=1&t=30", title: \'Installation "<sample>"\', description: "Install <sample> & initialize.", triggerLabel: "Watch installation", triggerAriaLabel: "Watch installation video", triggerVariant: "primary", triggerSize: "lg", triggerClass: "mt-2", panelClass: "sm:max-w-4xl", closeLabel: "Close video" } satisfies ComponentProps<typeof YouTubeVideoDialog>;',
        '---',
        '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" /><title>Video dialogs</title><ClientRouter /></head><body>',
        '<main class="p-3"><h1>Video dialogs</h1><YouTubeVideoDialog {...videoProps} />',
        '<ActionButton data-dialog-open="video-one" aria-controls="video-one">External installation opener</ActionButton>',
        '<YouTubeVideoDialog id="video-two" videoUrl="https://youtu.be/dQw4w9WgXcQ" title="   " triggerLabel="Watch second video" autoPlay isOverlayCloseEnabled={false} />',
        '<YouTubeVideoDialog id="video-poster" videoUrl="https://youtu.be/M7lc1UVf-VE" title="Poster tutorial" triggerLabel="Open poster video"><img slot="poster" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" width="1600" height="900" alt="" class="h-full w-full object-contain" /></YouTubeVideoDialog>',
        '<YouTubeVideoDialog id="video-poster-auto" videoUrl="https://youtu.be/M7lc1UVf-VE" title="Autoplay poster tutorial" triggerLabel="Open autoplay poster video" autoPlay><img slot="poster" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" width="1600" height="900" alt="" class="h-full w-full object-contain" /></YouTubeVideoDialog>',
        '<Dialog id="generic-session" title="Generic session" triggerLabel="Open generic dialog" fallbackOpen><p>Generic dialog content</p></Dialog>',
        '<a href="/runtimes/">Runtime page</a></main></body></html>',
      ].join('\n'),
    );
    runPackageManager(packageManagerEntrypoint, ['exec', 'astro', 'check'], {
      cwd: fixtureDirectory,
      encoding: 'utf8',
    });
    runPackageManager(packageManagerEntrypoint, ['exec', 'astro', 'build'], {
      cwd: fixtureDirectory,
      encoding: 'utf8',
    });

    expect(readFileSync(path.join(fixtureDirectory, 'dist', 'index.html'), 'utf8')).toContain(
      'Fixture home',
    );
    expect(readFileSync(path.join(fixtureDirectory, 'dist', 'index.html'), 'utf8')).toContain(
      'Page navigation progress',
    );
    expect(readFileSync(path.join(fixtureDirectory, 'dist', 'index.html'), 'utf8')).toContain(
      'Shared Markdown',
    );
    expect(readFileSync(path.join(fixtureDirectory, 'dist', 'index.html'), 'utf8')).toContain(
      'First panel',
    );
    expect(readFileSync(path.join(fixtureDirectory, 'dist', 'index.html'), 'utf8')).toContain(
      'Result content',
    );
    const fixtureHtml = readFileSync(path.join(fixtureDirectory, 'dist', 'index.html'), 'utf8');
    const runtimeHtml = readFileSync(
      path.join(fixtureDirectory, 'dist', 'runtimes', 'index.html'),
      'utf8',
    );
    const videoHtml = readFileSync(
      path.join(fixtureDirectory, 'dist', 'videos', 'index.html'),
      'utf8',
    );
    expect(runtimeHtml).toContain('data-runtime-count="35"');
    expect(runtimeHtml).toContain('href="https://openai.com/"');
    expect(fixtureHtml).toContain('Consumer hero');
    expect(fixtureHtml).toContain('data-code-diff="unified"');
    expect(fixtureHtml).toContain('data-code-diff="split"');
    expect(fixtureHtml).toContain('aria-label="Booking changes"');
    expect(fixtureHtml).not.toContain('1 removed, 1 added');
    expect(fixtureHtml).toContain('&lt;script&gt;literal&lt;/script&gt;');
    expect(fixtureHtml).not.toContain('<script>literal</script>');
    const stylesheetName = readdirSync(path.join(fixtureDirectory, 'dist', '_astro')).find((name) =>
      name.endsWith('.css'),
    );
    if (stylesheetName === undefined) {
      throw new Error('The Astro fixture did not emit its configured external stylesheet.');
    }
    const stylesheet = readFileSync(
      path.join(fixtureDirectory, 'dist', '_astro', stylesheetName),
      'utf8',
    );
    const staticFixtureHtml = fixtureHtml
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, '')
      .replaceAll('src="/_astro/', 'src="https://runtime-fixture.example/_astro/');
    const serveConsumer = async (
      context: BrowserContext,
      scriptsReady?: Promise<void>,
      heldScriptMarker?: string,
      failHeldScript = false,
    ): Promise<void> => {
      await context.route('https://ui-consumer.example/**', async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (
          pathname === '/' ||
          pathname === '/preview/' ||
          pathname === '/without-copy/' ||
          pathname === '/runtimes/' ||
          pathname === '/videos/'
        ) {
          await route.fulfill({
            contentType: 'text/html',
            body:
              pathname === '/without-copy/'
                ? fixtureHtml.replace(
                    /<template\b[^>]*data-code-copy-controls-template[^>]*>[\s\S]*?<\/template>/u,
                    '',
                  )
                : pathname === '/' || pathname === '/preview/'
                  ? fixtureHtml
                  : pathname === '/videos/'
                    ? // let the real controllers arrive independently in the ordering regressions
                      heldScriptMarker === undefined
                      ? videoHtml
                      : videoHtml.replaceAll('type="module"', 'type="module" async')
                    : runtimeHtml,
          });
          return;
        }
        const asset = /^\/_astro\/([a-zA-Z0-9_.-]+)$/u.exec(pathname)?.[1];
        if (asset === undefined) {
          await route.abort();
          return;
        }
        const body = readFileSync(path.join(fixtureDirectory, 'dist', '_astro', asset));
        if (
          asset.endsWith('.js') &&
          (heldScriptMarker === undefined || body.toString().includes(heldScriptMarker))
        ) {
          await scriptsReady;
          if (failHeldScript) {
            await route.abort();
            return;
          }
        }
        const contentType = asset.endsWith('.js')
          ? 'text/javascript'
          : asset.endsWith('.css')
            ? 'text/css'
            : asset.endsWith('.svg')
              ? 'image/svg+xml'
              : asset.endsWith('.png')
                ? 'image/png'
                : 'font/woff2';
        await route.fulfill({
          contentType,
          body,
        });
      });
    };
    const browser = await chromium.launch();
    try {
      let unenhancedCodeHeight: number | undefined;
      for (const javaScriptEnabled of [false, true]) {
        const context = await browser.newContext({ javaScriptEnabled, reducedMotion: 'reduce' });
        try {
          await stubYouTube(context);
          await serveConsumer(context);
          const page = await context.newPage();
          await page.goto(
            `https://ui-consumer.example/${javaScriptEnabled ? 'without-copy/' : ''}`,
          );
          await page.evaluate(() => document.fonts.ready);
          const height = await page
            .getByRole('group', { name: 'Order status command', exact: true })
            .evaluate((node) => node.closest('[data-code-block]')!.getBoundingClientRect().height);
          expect(await page.getByRole('button', { name: 'Copy code', exact: true }).count()).toBe(
            0,
          );
          if (javaScriptEnabled) expect(height).toBeCloseTo(unenhancedCodeHeight!, 0);
          else unenhancedCodeHeight = height;
        } finally {
          await context.close();
        }
      }
      for (const width of [320, 768, 1440]) {
        const pendingContext = await browser.newContext({
          hasTouch: width < 768,
          reducedMotion: 'reduce',
          viewport: { width, height: 740 },
        });
        let releaseScripts!: () => void;
        const scriptsReady = new Promise<void>((resolve) => {
          releaseScripts = resolve;
        });
        try {
          await stubYouTube(pendingContext);
          await serveConsumer(pendingContext, scriptsReady);
          const page = await pendingContext.newPage();
          await page.goto('https://ui-consumer.example/', { waitUntil: 'commit' });
          await expect
            .poll(() =>
              page.locator('#single-missing').evaluate((node) => getComputedStyle(node).position),
            )
            .toBe('static');
          expect(await page.locator('[data-dialog-root][data-enhanced="true"]').count()).toBe(0);
          expect(await page.locator('[data-dialog-fallback-open]:visible').count()).toBe(0);
          const tabs = page.locator('#fixture-tabs');
          expect(await tabs.locator('[data-tabbed-panel]:visible').count()).toBe(1);
          expect(await tabs.getByText('First panel', { exact: true }).isVisible()).toBe(true);
          const runtime = page.locator('[data-runtime-catalog]');
          expect(await runtime.locator('li:visible').count()).toBe(
            width < 768 ? 3 : width < 1280 ? 6 : 9,
          );
          await page.evaluate(() => document.fonts.ready);
          const codeBlocks = page.getByRole('group', {
            name: /^(Order status command|Numbered excerpt|Panel header source|Plain header source|Single preview source|First preview source|Second preview source|Preview explicit header source|Ancestor opt-out source)$/u,
          });
          const codeHeightsBefore = await codeBlocks.evaluateAll((nodes) =>
            nodes.map(
              (node) =>
                (node.closest('[data-file-preview]') ??
                  node.closest('[data-code-block]'))!.getBoundingClientRect().height,
            ),
          );
          const fences = page.locator('[data-overflow-fences]');
          const fencesBefore = await fences.evaluate((node) => node.getBoundingClientRect().height);
          const before = await runtime.evaluate((node) => node.getBoundingClientRect().height);
          releaseScripts();
          await page.waitForLoadState('load');
          expect(await page.locator('[data-dialog-fallback-open]').count()).toBe(0);
          const after = await runtime.evaluate((node) => node.getBoundingClientRect().height);
          expect(after).toBeCloseTo(before, 0);
          const codeHeightsAfter = await codeBlocks.evaluateAll((nodes) =>
            nodes.map(
              (node) =>
                (node.closest('[data-file-preview]') ??
                  node.closest('[data-code-block]'))!.getBoundingClientRect().height,
            ),
          );
          expect(codeHeightsBefore).toHaveLength(9);
          for (const [index, height] of codeHeightsAfter.entries())
            expect(height).toBeCloseTo(codeHeightsBefore[index]!, 0);
          expect(await fences.evaluate((node) => node.getBoundingClientRect().height)).toBeCloseTo(
            fencesBefore,
            0,
          );
          expect(await tabs.getByRole('tabpanel').count()).toBe(1);
        } finally {
          releaseScripts();
          await pendingContext.close();
        }
      }
      for (const marker of ['[data-youtube-dialog-template]', '[data-dialog-open]']) {
        for (const failScript of [false, true]) {
          const context = await browser.newContext({ reducedMotion: 'reduce' });
          let releaseScript!: () => void;
          const scriptReady = new Promise<void>((resolve) => {
            releaseScript = resolve;
          });
          try {
            await stubYouTube(context);
            await serveConsumer(context, scriptReady, marker, failScript);
            const page = await context.newPage();
            await page.goto('https://ui-consumer.example/videos/', { waitUntil: 'commit' });
            const dialogRoot = page.locator('#video-one').locator('..');
            if (marker === '[data-youtube-dialog-template]')
              await expect.poll(() => dialogRoot.getAttribute('data-enhanced')).toBe('true');
            else
              await expect
                .poll(() => dialogRoot.locator('..').getAttribute('data-youtube-enhanced'))
                .toBe('true');
            const fallback = page.getByRole('link', {
              name: 'Watch installation video',
              exact: true,
            });
            await expect.poll(() => fallback.isVisible()).toBe(true);
            expect(await fallback.getAttribute('href')).toBe(
              'https://www.youtube.com/watch?v=M7lc1UVf-VE',
            );
            expect(await fallback.getAttribute('target')).toBeNull();
            await expect
              .poll(() => fallback.evaluate((node) => getComputedStyle(node).display))
              .toBe('inline-flex');
            await page.evaluate(() => document.fonts.ready);
            const before = await fallback.boundingBox();
            await fallback.focus();
            releaseScript();
            await page.waitForLoadState('load');
            expect(await fallback.evaluate((node) => node === document.activeElement)).toBe(true);
            if (failScript) {
              await expect.poll(() => fallback.isVisible()).toBe(true);
              await page.route('https://www.youtube.com/watch?*', async (route) => {
                await route.fulfill({
                  contentType: 'text/html',
                  body: '<!doctype html><title>YouTube watch fixture</title>',
                });
              });
              await fallback.click();
              await page.waitForURL('https://www.youtube.com/watch?v=M7lc1UVf-VE');
              expect(context.pages()).toHaveLength(1);
              continue;
            }
            await page.keyboard.press('Tab');
            const trigger = page.getByRole('button', {
              name: 'Watch installation video',
              exact: true,
            });
            await expect.poll(() => trigger.isVisible()).toBe(true);
            const after = await trigger.boundingBox();
            expect(after?.width).toBeCloseTo(before!.width, 0);
            expect(after?.height).toBeCloseTo(before!.height, 0);
            await trigger.click();
            await expect
              .poll(() =>
                page
                  .getByRole('dialog', { name: 'Installation "<sample>"', exact: true })
                  .isVisible(),
              )
              .toBe(true);
          } finally {
            releaseScript();
            await context.close();
          }
        }
      }
      for (const theme of ['light', 'dark'] as const) {
        for (const width of [320, 375, 1440]) {
          const context = await browser.newContext({
            colorScheme: theme,
            hasTouch: true,
            reducedMotion: 'reduce',
            viewport: { width, height: 900 },
            permissions: ['clipboard-read', 'clipboard-write'],
          });
          try {
            await stubYouTube(context);
            await serveConsumer(context);
            const page = await context.newPage();
            await page.goto('https://ui-consumer.example/');
            await page.evaluate((selectedTheme) => {
              document.documentElement.className = selectedTheme;
            }, theme);
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
            for (const [name, href, src, imageWidth, imageHeight] of [
              ['Fixture home', '/', `/${theme}-icon.png`, '207', '215'],
              ['Preview home', '/preview/', `/preview/${theme}.png`, '954', '210'],
            ] as const) {
              const brand = page.getByRole('link', { name, exact: true });
              expect(await brand.getAttribute('href')).toBe(href);
              const displayed = await brand.locator('img').evaluateAll((images) =>
                images
                  .filter((image) => getComputedStyle(image).display !== 'none')
                  .map((image) => ({
                    src: image.getAttribute('src'),
                    width: image.getAttribute('width'),
                    height: image.getAttribute('height'),
                    alt: image.getAttribute('alt'),
                  })),
              );
              expect(displayed).toStrictEqual([
                { src, width: imageWidth, height: imageHeight, alt: '' },
              ]);
            }
            for (const control of [
              page.getByRole('tab', { name: 'First', exact: true }),
              page.getByRole('tab', { name: 'Second', exact: true }),
              page.getByRole('button', { name: 'Load more SDKs', exact: true }),
            ]) {
              const bounds = (await control.boundingBox())!;
              expect(bounds.width).toBeGreaterThanOrEqual(44);
              expect(bounds.height).toBeGreaterThanOrEqual(44);
            }

            const excerpt = page.getByRole('group', { name: 'Numbered excerpt', exact: true });
            expect(await excerpt.locator('code').textContent()).toBe(
              'name: example\n\n  literal: <tag>\n',
            );
            expect(
              await excerpt
                .locator('[data-line-number]')
                .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-line-number'))),
            ).toStrictEqual(['8', '9', '10', '11']);
            expect(await excerpt.locator('[data-highlighted-line]').count()).toBe(2);
            const rows = await excerpt.locator('.code-source-line').evaluateAll((nodes) =>
              nodes.map((node) => ({
                top: node.getBoundingClientRect().top,
                height: node.getBoundingClientRect().height,
              })),
            );
            for (const [index, row] of rows.entries()) {
              expect(row.height).toBe(24);
              if (index > 0) expect(row.top - rows[index - 1]!.top).toBe(24);
            }
            const copy = excerpt
              .locator('..')
              .getByRole('button', { name: 'Copy code', exact: true });
            await copy.click();
            expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
              'name: example\n\n  literal: <tag>\n',
            );
            for (const button of await page
              .getByRole('button', { name: 'Copy code', exact: true })
              .filter({ visible: true })
              .all()) {
              const bounds = (await button.boundingBox())!;
              expect(bounds.width).toBeGreaterThanOrEqual(44);
              expect(bounds.height).toBeGreaterThanOrEqual(44);
            }
            const captureDirectory = process.env['WEBSITE_UI_CAPTURE_DIRECTORY'];
            if (captureDirectory)
              await excerpt
                .locator('..')
                .screenshot({ path: path.join(captureDirectory, `excerpt-${theme}-${width}.png`) });
            for (const [trigger, dialogId] of [
              ['Inspect evidence', 'fixture-wide'],
              ['Watch installation video', 'video-one'],
            ] as const) {
              if (dialogId === 'video-one') {
                await page.goto('https://ui-consumer.example/videos/');
                await page.evaluate((selectedTheme) => {
                  document.documentElement.className = selectedTheme;
                }, theme);
              }
              const opener = page.getByRole('button', { name: trigger, exact: true });
              await opener.click();
              const dialog = page.locator(`#${dialogId}`);
              await dialog.waitFor({ state: 'visible' });
              const close = dialog.getByRole('button', {
                name: dialogId === 'video-one' ? 'Close video' : 'Close dialog',
                exact: true,
              });
              const bounds = (await close.boundingBox())!;
              expect(bounds.width).toBeGreaterThanOrEqual(44);
              expect(bounds.height).toBeGreaterThanOrEqual(44);
              expect(await close.evaluate((node) => node === document.activeElement)).toBe(true);
              expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(
                true,
              );
              await page.keyboard.press('Escape');
              await expect
                .poll(() => opener.evaluate((node) => node === document.activeElement))
                .toBe(true);
            }
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
          } finally {
            await context.close();
          }
        }
      }
      for (const theme of ['light', 'dark']) {
        for (const width of [320, 768, 1440]) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            reducedMotion: 'reduce',
          });
          try {
            await stubYouTube(context);
            const page = await context.newPage();
            await page.route('https://runtime-fixture.example/**', async (route) => {
              const assetName = new URL(route.request().url()).pathname.split('/').at(-1);
              if (assetName === undefined || !/^[a-zA-Z0-9_.-]+\.(?:svg|png)$/u.test(assetName)) {
                await route.abort();
                return;
              }
              await route.fulfill({
                contentType: assetName.endsWith('.png') ? 'image/png' : 'image/svg+xml',
                body: readFileSync(path.join(fixtureDirectory, 'dist', '_astro', assetName)),
              });
            });
            await page.setContent(staticFixtureHtml);
            await page.addStyleTag({ content: stylesheet });
            await page.evaluate((selectedTheme) => {
              document.documentElement.className = selectedTheme;
              document.title = 'Word diff examples';
              const template =
                document.querySelector<HTMLTemplateElement>('[data-inline-fixtures]')!;
              const main = document.createElement('main');
              const heading = document.createElement('h1');
              heading.textContent = 'Word diff examples';
              main.append(heading, template.content);
              document.body.replaceChildren(main);
            }, theme);
            for (const example of inlineCases) {
              for (const view of ['unified', 'split']) {
                for (const recorded of [false, true]) {
                  const name = `${example.name}${recorded ? ' recorded' : ''} ${view}`;
                  await expectInlineRendering(
                    page.getByRole('region', { name, exact: true }),
                    example,
                  );
                  const layout = await page
                    .getByRole('region', { name, exact: true })
                    .evaluate((node) => ({
                      overflow: node.scrollWidth > node.clientWidth,
                      whitespace: getComputedStyle(node.querySelector('code')!).whiteSpace,
                      split: [...node.querySelectorAll('[data-diff-split]')].some(
                        (row) => row.getClientRects().length > 0,
                      ),
                      lineHeights: [...node.querySelectorAll('[data-diff-line]')].map(
                        (row) => getComputedStyle(row).lineHeight,
                      ),
                    }));
                  expect(layout.overflow).toBe(false);
                  expect(layout.whitespace).toBe('pre-wrap');
                  expect(layout.split).toBe(view === 'split' && width >= 768);
                  expect(layout.lineHeights.every((height) => height === '24px')).toBe(true);
                }
              }
            }
            const semanticExample = page.getByRole('region', {
              name: 'Syntax grouping unified',
              exact: true,
            });
            const semantics = await semanticExample.ariaSnapshot();
            expect(semantics).toContain('insertion:');
            expect(semantics).toContain('deletion:');
            await semanticExample.focus();
            expect(
              await semanticExample.evaluate((node) => getComputedStyle(node).boxShadow),
            ).not.toBe('none');
            const contrasts = await getInlineContrast(
              page.locator('[data-moldea-diff-change]:visible'),
            );
            expect(contrasts.length).toBeGreaterThan(0);
            for (const result of contrasts)
              expect(result.contrast, `${theme} ${width}px ${result.text}`).toBeGreaterThanOrEqual(
                4.5,
              );
            await page.emulateMedia({ forcedColors: 'active' });
            expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(
              true,
            );
            for (const view of ['unified', 'split']) {
              const region = page.getByRole('region', {
                name: `Syntax grouping ${view}`,
                exact: true,
              });
              await expectInlineRendering(region, inlineCases[7]!, '600');
              const styles = await region
                .locator('[data-moldea-diff-change]:visible')
                .evaluateAll((nodes) =>
                  nodes.map((node) => ({
                    adjustment: getComputedStyle(node).forcedColorAdjust,
                    decoration: getComputedStyle(node).textDecorationLine,
                    weight: getComputedStyle(node).fontWeight,
                  })),
                );
              for (const style of styles) {
                expect(style.adjustment).toBe('auto');
                expect(style.decoration).toBe('none');
                expect(style.weight).toBe('600');
              }
            }
            for (const result of await getInlineContrast(
              page.locator('[data-moldea-diff-change]:visible'),
            ))
              expect(result.contrast).toBeGreaterThanOrEqual(4.5);
            await page.emulateMedia({ forcedColors: 'none' });
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
              ),
            ).toBe(true);
            expect((await new AxeBuilder({ page }).analyze()).violations).toStrictEqual([]);

            // keep the extra diff matrix out of unrelated component and interaction scans
            await page.setContent(staticFixtureHtml);
            await page.addStyleTag({ content: stylesheet });
            await page.evaluate((selectedTheme) => {
              document.documentElement.className = selectedTheme;
            }, theme);
            for (const result of await getInlineContrast(
              page.locator('[data-moldea-diff-change]:visible'),
            ))
              expect(result.contrast, `${theme} ${width}px ${result.text}`).toBeGreaterThanOrEqual(
                4.5,
              );
            await page.emulateMedia({ forcedColors: 'active' });
            for (const result of await getInlineContrast(
              page.locator('[data-moldea-diff-change]:visible'),
            ))
              expect(result.contrast).toBeGreaterThanOrEqual(4.5);
            await page.emulateMedia({ forcedColors: 'none' });
            expect(
              await page.getByRole('button', { name: 'Evaluation details', exact: true }).count(),
            ).toBe(0);
            const finding = page
              .getByRole('region', { name: 'Standalone finding', exact: true })
              .getByRole('article', { name: 'Structural finding', exact: true });
            expect(await finding.locator('svg.lucide-link-2').count()).toBe(1);
            expect(await finding.locator('svg.lucide-circle-alert').count()).toBe(1);
            const badgeStyle = await finding
              .getByText('Blocking', { exact: true })
              .evaluate((node) => ({
                transform: getComputedStyle(node).textTransform,
                weight: getComputedStyle(node).fontWeight,
              }));
            expect(badgeStyle).toStrictEqual({ transform: 'none', weight: '500' });
            // axe skips icons, so the accepted tile's icon is held to 3:1 against its composited tint
            const acceptedTileContrast = await page
              .getByRole('region', { name: 'Standalone accepted finding', exact: true })
              .getByRole('article', { name: 'Structural finding', exact: true })
              .locator('[data-icon-tile="success"]')
              .evaluate((tile) => {
                const canvas = document.createElement('canvas');
                canvas.width = 1;
                canvas.height = 1;
                const context = canvas.getContext('2d', { willReadFrequently: true })!;
                const paint = (colors: string[]) => {
                  context.clearRect(0, 0, 1, 1);
                  for (const color of colors) {
                    context.fillStyle = color;
                    context.fillRect(0, 0, 1, 1);
                  }
                  return context.getImageData(0, 0, 1, 1).data;
                };
                const layers: string[] = [];
                for (let node: Element | null = tile; node; node = node.parentElement) {
                  layers.unshift(getComputedStyle(node).backgroundColor);
                  if (paint([layers[0]!])[3] === 255) break;
                }
                const luminance = (colors: string[]) => {
                  const [red, green, blue] = Array.from(paint(colors).slice(0, 3), (channel) => {
                    const value = channel / 255;
                    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                  });
                  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
                };
                const tint = luminance(layers);
                const icon = luminance([
                  ...layers,
                  getComputedStyle(tile.querySelector('svg')!).color,
                ]);
                return (Math.max(tint, icon) + 0.05) / (Math.min(tint, icon) + 0.05);
              });
            expect(acceptedTileContrast).toBeGreaterThanOrEqual(3);
            // the accepted label's text contrast is scanned on its own, before any dialog covers the page
            expect(
              (
                await new AxeBuilder({ page })
                  .include('[data-finding-code="MOLDEA_IMPACT_PATTERN_UNMATCHED"]')
                  .analyze()
              ).violations,
            ).toStrictEqual([]);
            // finding-card codes keep the complete text in a single ellipsis line
            const separatedCode = finding.getByText('MOLDEA_REFERENCE_MISSING', { exact: true });
            expect(await separatedCode.textContent()).toBe('MOLDEA_REFERENCE_MISSING');
            expect(await separatedCode.getAttribute('data-code-text')).toBe('ellipsis');
            expect(await separatedCode.locator('wbr').count()).toBe(0);
            expect(
              await page
                .getByRole('link', {
                  name: 'Fixture source (opens in a new tab)',
                  exact: true,
                  includeHidden: true,
                })
                .first()
                .locator('svg.lucide-git-branch[data-external-link-icon]')
                .count(),
            ).toBe(1);
            const gutter = await page
              .getByRole('region', { name: 'Four-digit lines', exact: true })
              .evaluate((node) =>
                Array.from(node.querySelectorAll('[data-diff-line]')).map((row) => {
                  const cells = Array.from(row.children) as HTMLElement[];
                  const visibleNumbers = cells
                    .slice(0, -2)
                    .filter((cell) => getComputedStyle(cell).display !== 'none');
                  const number = visibleNumbers.at(-1)!;
                  const marker = cells.at(-2)!;
                  const content = cells.at(-1)!;
                  const numberRange = document.createRange();
                  numberRange.selectNodeContents(number);
                  const markerRange = document.createRange();
                  markerRange.selectNodeContents(marker);
                  const sourceRange = document.createRange();
                  sourceRange.selectNodeContents(content.querySelector('code')!);
                  return {
                    numberGap:
                      markerRange.getBoundingClientRect().left -
                      numberRange.getBoundingClientRect().right,
                    sourceGap:
                      sourceRange.getBoundingClientRect().left -
                      markerRange.getBoundingClientRect().right,
                    overflow: number.scrollWidth > number.clientWidth,
                  };
                }),
              );
            for (const row of gutter) {
              expect(row.numberGap).toBeGreaterThanOrEqual(8);
              expect(row.sourceGap).toBeGreaterThanOrEqual(6);
              expect(row.overflow).toBe(false);
            }
            const gutterWidth = (name: string) =>
              page
                .getByRole('region', { name, exact: true })
                .locator('[data-diff-line]')
                .first()
                .evaluate(
                  (row) =>
                    Array.from(row.children)
                      .slice(0, -2)
                      .filter((cell) => getComputedStyle(cell).display !== 'none')
                      .at(-1)!
                      .getBoundingClientRect().width,
                );
            expect(await gutterWidth('Booking changes')).toBeLessThan(
              await gutterWidth('Four-digit lines'),
            );
            expect(await page.locator('#single-missing-evaluation').isVisible()).toBe(true);
            expect(
              JSON.parse(
                await page
                  .locator('#single-missing-evaluation [data-inspection-record] code')
                  .innerText(),
              ),
            ).toMatchObject({ code: 'MOLDEA_REFERENCE_MISSING', retained: { original: true } });
            expect(
              await page
                .locator('#single-missing')
                .getByText('The referenced file is missing.', { exact: true })
                .isVisible(),
            ).toBe(true);
            const runtimeGrid = page.getByRole('list', {
              name: 'SDKs moldea works with',
              exact: true,
            });
            expect(await runtimeGrid.getByRole('link').count()).toBe(35);
            const runtimeLink = runtimeGrid.getByRole('link', {
              name: /^OpenAI openai \(opens in a new tab\)$/u,
            });
            expect(await runtimeLink.getAttribute('href')).toBe('https://openai.com/');
            await runtimeLink.focus();
            expect(await runtimeLink.evaluate((node) => getComputedStyle(node).boxShadow)).not.toBe(
              'none',
            );
            await page.keyboard.press('Tab');
            expect(
              await runtimeGrid
                .getByRole('link', {
                  name: /^Vercel AI SDK ai \(opens in a new tab\)$/u,
                })
                .evaluate((node) => node === document.activeElement),
            ).toBe(true);
            await runtimeGrid.scrollIntoViewIfNeeded();
            for (const image of await runtimeGrid.locator('img').all()) {
              expect(await image.getAttribute('loading')).toBe('lazy');
              expect(await image.getAttribute('decoding')).toBe('async');
              expect(await image.getAttribute('alt')).toBe('');
              expect(await image.getAttribute('width')).toBe('56');
              expect(await image.getAttribute('height')).toBe('56');
              if (await image.isVisible()) {
                await image.scrollIntoViewIfNeeded();
                await image.evaluate((node) => (node as HTMLImageElement).decode());
                expect(
                  await image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
                ).toBeGreaterThan(0);
              }
            }
            expect(
              (await new AxeBuilder({ page }).include('[data-runtime-grid]').analyze()).violations,
            ).toStrictEqual([]);
            for (const name of ['Documentation navigation', 'On this page']) {
              expect(await page.getByRole('complementary', { name, exact: true }).count()).toBe(
                width === 1440 ? 1 : 0,
              );
            }
            expect(
              (
                await new AxeBuilder({ page })
                  .include('aside')
                  .withRules(['landmark-unique'])
                  .analyze()
              ).violations,
            ).toStrictEqual([]);
            await page.evaluate((selectedTheme) => {
              document.documentElement.className = selectedTheme;
              document.title = 'Code diff fixture';
              const main = document.createElement('main');
              const heading = document.createElement('h1');
              heading.textContent = 'File comparison examples';
              const examples = Array.from(
                document.querySelectorAll(
                  '[data-code-diff], [data-code-block], [data-wrapping-fixtures], [data-runtime-fixture]',
                ),
              ).filter(
                (element) =>
                  !element.parentElement?.closest(
                    '[data-code-diff], [data-wrapping-fixtures], [data-inspection-fixture]',
                  ),
              );
              main.append(heading, ...examples);
              document.body.replaceChildren(main);
            }, theme);
            const diff = page.getByRole('region', { name: 'Availability changes', exact: true });
            expect(
              await page.getByRole('region', { name: 'Booking changes', exact: true }).innerText(),
            ).not.toMatch(/Before|After|removed,|added/u);
            await diff.focus();
            expect(await diff.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe(
              'none',
            );
            const summary = diff.locator('summary').first();
            await summary.focus();
            await summary.press('Enter');
            expect(
              await summary.evaluate((element) => element.parentElement!.hasAttribute('open')),
            ).toBe(true);
            await summary.press('Enter');
            expect(
              await summary.evaluate((element) => element.parentElement!.hasAttribute('open')),
            ).toBe(false);
            if (width === 320) {
              expect(await diff.locator('[data-diff-unified]:visible').count()).toBeGreaterThan(0);
              expect(await diff.locator('[data-diff-split]:visible').count()).toBe(0);
            } else {
              expect(await diff.locator('[data-diff-unified]:visible').count()).toBe(0);
              expect(await diff.locator('[data-diff-split]:visible').count()).toBeGreaterThan(0);
              // container width, rather than the page viewport, controls the fallback
              await diff.evaluate((element) => {
                element.style.width = '320px';
              });
              expect(await diff.locator('[data-diff-unified]:visible').count()).toBeGreaterThan(0);
              expect(await diff.locator('[data-diff-split]:visible').count()).toBe(0);
            }
            if (width === 320) {
              // the table's link sits past the viewport, so the page check covers its hidden new-tab notice
              expect(
                await page
                  .locator('[data-overflow-table] a')
                  .evaluate(
                    (node) =>
                      node.getBoundingClientRect().right > document.documentElement.clientWidth,
                  ),
              ).toBe(true);
            }
            const pageDimensions = await page.evaluate(() => ({
              width: document.documentElement.clientWidth,
              scrollWidth: document.documentElement.scrollWidth,
              regions: Array.from(document.querySelectorAll('[data-code-diff]')).map((node) => ({
                name: node.getAttribute('aria-label'),
                width: node.getBoundingClientRect().width,
                scrollWidth: node.scrollWidth,
                overflow: getComputedStyle(node).overflowX,
                childWidth: node.children[0]?.getBoundingClientRect().width,
              })),
            }));
            expect(
              pageDimensions.scrollWidth <= pageDimensions.width,
              JSON.stringify(pageDimensions),
            ).toBe(true);
            for (const element of await page.locator('[data-code-diff]').all()) {
              const isScrollable = (await element.getAttribute('data-diff-overflow')) === 'scroll';
              const hasOverflow = await element.evaluate(
                (node) => node.scrollWidth > node.clientWidth,
              );
              if (!isScrollable) expect(hasOverflow).toBe(false);
              if ((await element.getAttribute('data-diff-overflow')) === 'mixed') continue;
              const code = element.locator('[data-diff-line] code:visible').first();
              if (await code.count()) {
                expect(await code.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe(
                  isScrollable ? 'pre' : 'pre-wrap',
                );
              }
              if (isScrollable && hasOverflow) {
                await element.focus();
                await element.press('ArrowRight');
                await expect
                  .poll(() => element.evaluate((node) => node.scrollLeft))
                  .toBeGreaterThan(0);
                const rows = element.locator('[data-diff-line]:visible');
                expect(
                  await rows.first().evaluate((node) => getComputedStyle(node).lineHeight),
                ).toBe('24px');
                const splitRows = element.locator('[data-diff-split]:visible');
                const hasSplitRows =
                  (await element.getAttribute('data-code-diff')) === 'split' && width >= 768;
                expect((await splitRows.count()) > 0).toBe(hasSplitRows);
                const context = element.locator('summary').first();
                if (await context.count()) {
                  await context.focus();
                  await context.press('Enter');
                  expect(
                    await context.evaluate((node) => node.parentElement!.hasAttribute('open')),
                  ).toBe(true);
                  await context.press('Enter');
                }
              }
            }
            for (const [name, mode] of [
              ['Markdown block', 'wrap'],
              ['Text block', 'wrap'],
              ['JSON block', 'scroll'],
              ['YAML block', 'scroll'],
              ['Wrapped code block', 'wrap'],
              ['Scrolling Markdown block', 'scroll'],
            ] as const) {
              const block = page.getByRole('group', { name, exact: true });
              expect(await block.getAttribute('data-code-overflow')).toBe(mode);
              expect(await block.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe(
                mode === 'wrap' ? 'pre-wrap' : 'pre',
              );
              expect(await block.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(
                mode === 'scroll',
              );
              await block.focus();
              expect(await block.evaluate((node) => getComputedStyle(node).boxShadow)).not.toBe(
                'none',
              );
              if (mode === 'scroll') {
                await block.press('ArrowRight');
                await expect
                  .poll(() => block.evaluate((node) => node.scrollLeft))
                  .toBeGreaterThan(0);
              }
            }
            for (const name of ['Compact scrolling source', 'Numbered scrolling source']) {
              const source = page.getByRole('group', { name, exact: true });
              expect(await source.evaluate((node) => getComputedStyle(node).paddingBottom)).toBe(
                name === 'Compact scrolling source' ? '4px' : '0px',
              );
              await source.focus();
              expect(await source.evaluate((node) => getComputedStyle(node).boxShadow)).not.toBe(
                'none',
              );
              await source.press('ArrowRight');
              await expect
                .poll(() => source.evaluate((node) => node.scrollLeft))
                .toBeGreaterThan(0);
              await expectFinalTokenAtScrollEnd(source, 'code');
            }
            const numbered = page.getByRole('group', {
              name: 'Numbered scrolling source',
              exact: true,
            });
            const numberedWidth = await numbered.evaluate((pre) => {
              const code = pre.querySelector('code')!;
              return {
                display: getComputedStyle(code).display,
                sourceWidth: code.getBoundingClientRect().width,
                viewportWidth: pre.clientWidth,
              };
            });
            expect(numberedWidth.display).toBe('block');
            expect(numberedWidth.sourceWidth).toBeGreaterThan(numberedWidth.viewportWidth);
            const finalTokenDiff = page.getByRole('region', {
              name: 'Final token diff',
              exact: true,
            });
            await expectFinalTokenAtScrollEnd(finalTokenDiff, '[data-diff-line="removed"] code');
            await expectFinalTokenAtScrollEnd(finalTokenDiff, '[data-diff-line="added"] code');
            expect(
              await page.locator('[data-overflow-fences] pre').evaluateAll((nodes) =>
                nodes.map((node) => ({
                  mode: node.getAttribute('data-code-overflow'),
                  whiteSpace: getComputedStyle(node).whiteSpace,
                  hasOverflow: node.scrollWidth > node.clientWidth,
                })),
              ),
            ).toStrictEqual([
              { mode: 'wrap', whiteSpace: 'pre-wrap', hasOverflow: false },
              { mode: 'wrap', whiteSpace: 'pre-wrap', hasOverflow: false },
              { mode: 'scroll', whiteSpace: 'pre', hasOverflow: true },
              { mode: 'scroll', whiteSpace: 'pre', hasOverflow: true },
              { mode: 'scroll', whiteSpace: 'pre', hasOverflow: true },
            ]);
            for (const [name, rowCount, bottomInset] of [
              ['Changed edge spacing', 4, 4],
              ['Unchanged edge spacing', 2, 4],
              ['Booking changes', 4, 4],
            ] as const) {
              const comparison = page.getByRole('region', { name, exact: true });
              const spacing = await comparison.evaluate((node) => {
                const rows = Array.from(node.querySelectorAll('[data-diff-line]'));
                const first = rows[0]!;
                const last = rows.at(-1)!;
                return {
                  height: node.getBoundingClientRect().height,
                  leadingGap: first.getBoundingClientRect().top - node.getBoundingClientRect().top,
                  trailingGap:
                    node.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom,
                  firstPadding: getComputedStyle(first).paddingTop,
                  lastPadding: getComputedStyle(last).paddingBottom,
                };
              });
              expect(spacing).toStrictEqual({
                height: rowCount * 24 + 4 + bottomInset,
                leadingGap: 0,
                trailingGap: 0,
                firstPadding: '4px',
                lastPadding: String(bottomInset) + 'px',
              });
            }
            const mixed = page.getByRole('region', { name: 'Mixed patch', exact: true });
            expect(await mixed.getAttribute('data-diff-overflow')).toBe('mixed');
            const markdownGroup = mixed.locator('[data-diff-group-overflow="wrap"]');
            expect(
              await markdownGroup.evaluate((node) => node.scrollWidth <= node.clientWidth),
            ).toBe(true);
            expect(
              await markdownGroup
                .locator('code:visible')
                .first()
                .evaluate((node) => getComputedStyle(node).whiteSpace),
            ).toBe('pre-wrap');
            const codeGroup = mixed.getByRole('region', {
              name: 'Mixed patch: scrollable changes 2',
              exact: true,
            });
            expect(await codeGroup.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(
              true,
            );
            await codeGroup.focus();
            await codeGroup.press('ArrowRight');
            await expect
              .poll(() => codeGroup.evaluate((node) => node.scrollLeft))
              .toBeGreaterThan(0);
            for (const mode of ['wrap', 'scroll'] as const) {
              const overridden = page.getByRole('region', {
                name: mode === 'wrap' ? 'Wrapped mixed patch' : 'Scrolling mixed patch',
                exact: true,
              });
              expect(await overridden.getAttribute('data-diff-overflow')).toBe(mode);
              expect(await overridden.locator('[data-diff-group-overflow]').count()).toBe(0);
            }
            if (width >= 768) {
              const pairs = await page
                .getByRole('region', { name: 'Wrapped split diff', exact: true })
                .locator('[data-diff-split]:visible > div')
                .evaluateAll((rows) =>
                  rows.map((row) =>
                    Array.from(row.children).map(
                      (cell) => cell.firstElementChild!.getBoundingClientRect().height,
                    ),
                  ),
                );
              expect(pairs.length).toBeGreaterThan(0);
              for (const pair of pairs) expect(pair[0]).toBe(pair[1]);
            }
            const recorded = page.getByRole('region', {
              name: 'Recorded policy change',
              exact: true,
            });
            expect(
              (await page.locator('[data-diff-line]').allTextContents()).join('\n'),
            ).not.toContain('No newline at end of file');
            expect(await recorded.innerText()).not.toMatch(/b\/policy\.ts|@@/u);
            const raw = recorded.getByText('View recorded patch', { exact: true });
            await raw.focus();
            await raw.press('Enter');
            expect(
              await recorded
                .getByRole('group', {
                  name: 'Recorded policy change: recorded source',
                  exact: true,
                })
                .innerText(),
            ).toContain('@@ -8 +8 @@');
            await raw.press('Enter');
            expect(
              await page
                .getByRole('group', {
                  name: 'Recorded binary change: recorded source',
                  exact: true,
                })
                .innerText(),
            ).toContain('Binary files a/image.png and b/image.png differ');
            const accessibility = await new AxeBuilder({ page }).analyze();
            expect(accessibility.violations).toStrictEqual([]);
          } finally {
            await context.close();
          }
        }
      }
      // Execute the packed scripts against real built HTML, without a shared server or captures.
      for (const theme of ['light', 'dark']) {
        for (const width of [320, 768, 1440]) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            reducedMotion: 'reduce',
          });
          try {
            await stubYouTube(context);
            const page = await context.newPage();
            const pageErrors: string[] = [];
            page.on('pageerror', (error) => pageErrors.push(error.message));
            await serveConsumer(context);
            await page.goto('https://ui-consumer.example/');
            await page.evaluate(() => document.fonts.ready);
            const compactSource = page.getByRole('group', {
              name: 'Compact scrolling source',
              exact: true,
            });
            await expect
              .poll(() => compactSource.evaluate((pre) => getComputedStyle(pre).paddingBottom))
              .toBe('12px');
            await expectFinalTokenAtScrollEnd(compactSource, 'code');
            const wrappedSource = page.getByRole('group', {
              name: 'Compact wrapped source',
              exact: true,
            });
            expect(
              await wrappedSource.evaluate((pre) => ({
                range: pre.scrollWidth - pre.clientWidth,
                padding: getComputedStyle(pre).paddingBottom,
              })),
            ).toStrictEqual({ range: 0, padding: '4px' });

            const shortSource = page.getByRole('group', {
              name: 'Order status command',
              exact: true,
            });
            expect(
              await shortSource.evaluate((pre) => ({
                range: pre.scrollWidth - pre.clientWidth,
                padding: getComputedStyle(pre).paddingBottom,
              })),
            ).toStrictEqual({ range: 0, padding: '4px' });

            const longDiff = page.getByRole('region', { name: 'Final token diff', exact: true });
            await expect
              .poll(() =>
                longDiff
                  .locator('[data-diff-line]:visible')
                  .last()
                  .evaluate((row) => getComputedStyle(row).paddingBottom),
              )
              .toBe('12px');
            const shortDiff = page.getByRole('region', {
              name: 'Changed edge spacing',
              exact: true,
            });
            expect(
              await shortDiff
                .locator('[data-diff-line]:visible')
                .last()
                .evaluate((row) => getComputedStyle(row).paddingBottom),
            ).toBe('4px');

            if (width === 1440) {
              const numbered = page.getByRole('group', {
                name: 'Numbered fit boundary',
                exact: true,
              });
              const lastRow = numbered.locator('[data-highlighted-line]');
              const threshold = await lastRow.evaluate((row) => {
                const range = document.createRange();
                range.selectNodeContents(row);
                return range.getBoundingClientRect().right - row.getBoundingClientRect().left;
              });
              const frame = page.locator('[data-numbered-fit-fixture]');
              for (const overflows of [false, true, false, true]) {
                const frameWidth = threshold + (overflows ? -1 : 1);
                await frame.evaluate((element, size) => {
                  element.style.inlineSize = `${size}px`;
                }, frameWidth);
                await expect
                  .poll(() => lastRow.evaluate((row) => getComputedStyle(row).paddingBottom))
                  .toBe(overflows ? '12px' : '4px');
                expect(await numbered.evaluate((pre) => pre.scrollWidth > pre.clientWidth)).toBe(
                  overflows,
                );
                const geometry = await lastRow.evaluate((row) => ({
                  gutterEnd: row.querySelector('.code-line-number')!.getBoundingClientRect().bottom,
                  rowEnd: row.getBoundingClientRect().bottom,
                  rightInset: getComputedStyle(row).paddingInlineEnd,
                }));
                expect(geometry.gutterEnd).toBeCloseTo(geometry.rowEnd);
                expect(geometry.rightInset).toBe(overflows ? '16px' : '0px');
                if (overflows) await expectFinalTokenAtScrollEnd(numbered, 'code');
              }
            }
            await page.waitForSelector('[data-dialog-root][data-enhanced="true"]', {
              state: 'attached',
            });
            await page.evaluate((selectedTheme) => {
              document.documentElement.className = selectedTheme;
            }, theme);
            const video = page.getByRole('group', { name: 'Inline tutorial', exact: true });
            await video.scrollIntoViewIfNeeded();
            const iframe = video.getByTitle('Inline tutorial "<sample>"', { exact: true });
            expect(await iframe.getAttribute('src')).toBe(
              'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
            );
            expect(await iframe.getAttribute('allow')).toBe('encrypted-media; picture-in-picture');
            expect(await iframe.getAttribute('allowfullscreen')).not.toBeNull();
            expect(await iframe.getAttribute('loading')).toBe('lazy');
            expect(await iframe.getAttribute('referrerpolicy')).toBe(
              'strict-origin-when-cross-origin',
            );
            expect(
              await page.getByTitle('Autoplay tutorial', { exact: true }).getAttribute('src'),
            ).toBe('https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?autoplay=1');
            expect(
              await page.getByTitle('Autoplay tutorial', { exact: true }).getAttribute('allow'),
            ).toBe('autoplay; encrypted-media; picture-in-picture');
            await iframe
              .contentFrame()
              .getByRole('button', { name: 'Play fixture' })
              .waitFor({ state: 'visible' });
            const playerSize = await iframe.boundingBox();
            expect(playerSize?.height).toBeGreaterThanOrEqual(200);
            expect(playerSize?.width).toBeGreaterThanOrEqual(200);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
              ),
            ).toBe(true);
            expect(
              await video
                .getByRole('link', { name: 'Watch on YouTube (opens in a new tab)' })
                .count(),
            ).toBe(0);
            const videoAccessibility = await new AxeBuilder({ page })
              .include('#inline-video')
              .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
              .analyze();
            expect(videoAccessibility.violations).toStrictEqual([]);
            const captureDirectory = process.env['WEBSITE_UI_CAPTURE_DIRECTORY'];
            if (captureDirectory)
              await video.screenshot({
                path: path.join(captureDirectory, `inline-${theme}-${width}.png`),
              });
            const inlineFiles = page.getByRole('region', { name: 'Inline file markers' });
            const layouts = await inlineFiles
              .locator('[data-file-preview-header]')
              .evaluateAll((headers) =>
                headers.map((header) => {
                  const path = header.querySelector('code[title]')!.getBoundingClientRect();
                  const role = header
                    .querySelector('[data-file-preview-role]')
                    ?.getBoundingClientRect();
                  const status = header
                    .querySelector('[data-file-preview-status]')!
                    .getBoundingClientRect();
                  return {
                    alignmentOffset:
                      role === undefined
                        ? Math.abs(path.y + path.height / 2 - status.y - status.height / 2)
                        : Math.abs(role.y - status.y),
                    gap: status.x - path.right,
                    rightInset: header.getBoundingClientRect().right - status.right,
                    paddingRight: parseFloat(getComputedStyle(header).paddingRight),
                    overflow: header.scrollWidth > header.clientWidth,
                  };
                }),
              );
            expect(layouts).toHaveLength(2);
            for (const layout of layouts) {
              expect(layout.alignmentOffset).toBeLessThanOrEqual(1);
              expect(layout.gap).toBeGreaterThan(0);
              expect(layout.rightInset).toBeCloseTo(layout.paddingRight, 0);
              expect(layout.overflow).toBe(false);
            }
            const flatCode = page.getByRole('group', {
              name: 'Order status command',
              exact: true,
            });
            expect(await flatCode.locator('..').getAttribute('data-code-copy-frame')).toBeNull();
            expect(await flatCode.evaluate((node) => getComputedStyle(node).paddingLeft)).toBe(
              '0px',
            );
            expect(
              await flatCode
                .locator('..')
                .getByRole('button', { name: 'Copy code', exact: true })
                .count(),
            ).toBe(1);
            // the shared bubble footer cancels the bubble padding so its divider meets the border
            const bubbleFooterInsets = await page
              .locator('[data-bubble-footer]')
              .evaluate((footer) => {
                const bubble = footer.closest('article')!;
                const bubbleBounds = bubble.getBoundingClientRect();
                const footerBounds = footer.getBoundingClientRect();
                const bubbleStyle = getComputedStyle(bubble);
                return [
                  footerBounds.left - bubbleBounds.left - parseFloat(bubbleStyle.borderLeftWidth),
                  bubbleBounds.right -
                    parseFloat(bubbleStyle.borderRightWidth) -
                    footerBounds.right,
                ];
              });
            for (const inset of bubbleFooterInsets) expect(Math.abs(inset)).toBeLessThan(0.5);
            const replayMarkdown = page.locator('.replay-markdown');
            expect(await replayMarkdown.locator('h1, h2, h3, h4').count()).toBe(0);
            expect(
              await replayMarkdown
                .getByRole('heading', { name: 'Recorded report', level: 5 })
                .count(),
            ).toBe(1);
            expect(
              await replayMarkdown.getByRole('heading', { name: 'Attributes', level: 6 }).count(),
            ).toBe(1);
            expect(await replayMarkdown.locator('pre code').count()).toBe(2);
            expect(await replayMarkdown.locator('pre code').nth(1).textContent()).toBe(
              '* text=auto',
            );
            expect(await replayMarkdown.locator('[data-code-copy-button]').count()).toBe(0);
            const single = page.getByRole('region', { name: 'Single finding result', exact: true });
            const card = single.getByRole('article', { name: 'Structural finding', exact: true });
            expect(await single.getByText('Validation failed', { exact: true }).count()).toBe(0);
            expect(await single.getByText('References errors', { exact: true }).count()).toBe(0);
            const trailingGap = await card.evaluate(
              (node) =>
                node.closest('[data-inspection-list]')!.getBoundingClientRect().bottom -
                node.getBoundingClientRect().bottom,
            );
            expect(trailingGap).toBeCloseTo(0, 0);
            const impactBorder = await card.evaluate((node) => {
              const expected = document.createElement('span');
              expected.style.borderColor =
                'color-mix(in oklab, var(--destructive) 30%, transparent)';
              node.append(expected);
              const colors = {
                actual: getComputedStyle(node).borderTopColor,
                expected: getComputedStyle(expected).borderTopColor,
              };
              expected.remove();
              return colors;
            });
            expect(impactBorder.actual).toBe(impactBorder.expected);
            expect(await card.getByRole('link').count()).toBe(1);
            expect(await card.locator('[title]:not([title=""])').count()).toBe(0);
            const cardOpener = card.getByRole('link', {
              name: 'View finding: The declared policy file is absent.',
              exact: true,
            });
            await cardOpener.focus();
            await cardOpener.press('Enter');
            const singleDialog = page.getByRole('dialog', {
              name: 'Structural finding',
              exact: true,
            });
            expect(await singleDialog.isVisible()).toBe(true);
            expect(await singleDialog.getByRole('tab').count()).toBe(0);
            expect(
              await singleDialog
                .getByRole('button', { name: 'Close dialog', exact: true })
                .evaluate((node) => node === document.activeElement),
            ).toBe(true);
            expect(
              await singleDialog
                .getByRole('heading', { name: 'The declared policy file is absent.', exact: true })
                .count(),
            ).toBe(1);
            expect(
              await singleDialog
                .getByRole('region', { name: 'Affected declaration', exact: true })
                .innerText(),
            ).toContain('src/policy.ts');
            const declaration = singleDialog.getByRole('group', {
              name: 'Declared in: moldea/moldea.yaml',
              exact: true,
            });
            expect(
              await declaration
                .locator('[data-line-number]')
                .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-line-number'))),
            ).toStrictEqual(['1', '2']);
            expect(await declaration.locator('[data-highlighted-line]').count()).toBe(1);
            expect(
              await declaration.evaluate((node) => ({
                font: getComputedStyle(node).fontSize,
                lineHeight: getComputedStyle(node).lineHeight,
              })),
            ).toStrictEqual({ font: '14px', lineHeight: '21px' });
            expect(
              await singleDialog.getByRole('button', { name: 'Copy code', exact: true }).count(),
            ).toBe(0);
            const guidance = singleDialog.getByRole('region', { name: 'How to fix', exact: true });
            expect(
              await guidance.getByRole('heading', { name: 'How to fix', exact: true }).count(),
            ).toBe(1);
            expect(
              await guidance
                .getByText('See the Core diagnostics guidance for this finding.', { exact: true })
                .count(),
            ).toBe(1);
            expect(
              await singleDialog
                .getByRole('link', {
                  name: 'See the Core diagnostics guidance for this finding.',
                  exact: true,
                })
                .getAttribute('href'),
            ).toBe('/preview/packages/core/diagnostics/#references-context-and-decisions');
            const evaluationOpener = singleDialog.getByRole('button', {
              name: 'Evaluation details',
              exact: true,
            });
            await evaluationOpener.click();
            const evaluation = page.getByRole('dialog', {
              name: 'Evaluation details',
              exact: true,
            });
            expect(await evaluation.isVisible()).toBe(true);
            expect(await page.locator('dialog:modal').count()).toBe(2);
            expect(await evaluation.getByText('Method', { exact: true }).count()).toBe(1);
            expect(await evaluation.getByText('Original severity', { exact: true }).count()).toBe(
              1,
            );
            expect(await evaluation.getByText('Revision', { exact: true }).count()).toBe(0);
            expect(await evaluation.locator('[data-inspection-field]').innerText()).toContain(
              '/moldea/policy.md',
            );
            expect(
              await evaluation.locator('pre').evaluate((node) => ({
                font: getComputedStyle(node).fontSize,
                lineHeight: getComputedStyle(node).lineHeight,
              })),
            ).toStrictEqual({ font: '14px', lineHeight: '21px' });
            const stored: unknown = JSON.parse(
              (await evaluation
                .getByRole('group', { name: 'Finding output', exact: true })
                .textContent())!,
            );
            expect(stored).toStrictEqual({
              kind: 'diagnostic',
              key: 'native-missing',
              code: 'MOLDEA_REFERENCE_MISSING',
              severity: 'error',
              group: 'references',
              message: 'The declared policy file is absent.',
              path: '/moldea/moldea.yaml',
              pointer: '/context/~1moldea~1policy.md/bindings/0',
              range: { start: { line: 2, column: 3 }, end: { line: 2, column: 29 } },
              details: { referencedPath: 'src/policy.ts' },
              retained: { original: true },
            });
            expect(
              await evaluation.getByRole('button', { name: 'Copy code', exact: true }).count(),
            ).toBe(1);
            expect(
              (await new AxeBuilder({ page }).include('#single-missing-evaluation').analyze())
                .violations,
            ).toStrictEqual([]);
            await page.keyboard.press('Escape');
            await expect
              .poll(() => evaluationOpener.evaluate((node) => node === document.activeElement))
              .toBe(true);
            if (captureDirectory)
              await singleDialog.screenshot({
                path: path.join(captureDirectory, `finding-${theme}-${width}.png`),
              });
            await page.keyboard.press('Escape');
            await expect
              .poll(() => cardOpener.evaluate((node) => node === document.activeElement))
              .toBe(true);
            const refused = page.getByRole('region', { name: 'Refused result', exact: true });
            expect(await refused.getByText('INVALID_PAGE_REQUEST', { exact: true }).count()).toBe(
              1,
            );
            expect(await refused.getByRole('article').count()).toBe(0);
            const passed = page.getByRole('region', { name: 'Passed result', exact: true });
            expect(await passed.getByText('Passed', { exact: true }).count()).toBe(1);
            expect(await passed.getByRole('dialog').count()).toBe(0);
            const illustration = page.getByRole('region', {
              name: 'Authored illustration',
              exact: true,
            });
            await illustration
              .getByRole('link', {
                name: 'View finding: Only managers can approve refunds.',
                exact: true,
              })
              .click();
            const behavior = page.getByRole('dialog', { name: 'Behavior finding', exact: true });
            expect(
              await behavior
                .getByRole('button', { name: 'Evaluation details', exact: true })
                .count(),
            ).toBe(0);
            expect(
              await behavior
                .getByText('Only managers can approve refunds.', { exact: true })
                .count(),
            ).toBeGreaterThan(0);
            expect(
              await behavior
                .getByRole('region', { name: 'instruction.md: Before and after', exact: true })
                .count(),
            ).toBe(1);
            expect(
              await behavior.getByRole('button', { name: 'Copy code', exact: true }).count(),
            ).toBe(0);
            await page.keyboard.press('Escape');
            const outerOpener = page.getByRole('button', { name: 'Open case', exact: true });
            await outerOpener.click();
            const outer = page.getByRole('dialog', { name: 'Case details', exact: true });
            expect(
              await outer
                .getByText('3 findings · 1 blocking · 1 warning · 1 accepted', { exact: true })
                .count(),
            ).toBe(1);
            const acceptedDisclosure = outer.getByText('Accepted warnings (1 loaded)', {
              exact: true,
            });
            await acceptedDisclosure.click();
            const acceptedCard = outer
              .getByRole('article', { name: 'Structural finding', exact: true })
              .filter({ hasText: 'Generated files arrive during the release build.' });
            expect(await acceptedCard.locator('[data-status-badge="success"]').count()).toBe(1);
            await acceptedCard.getByRole('link').click();
            const acceptedDialog = page.getByRole('dialog', {
              name: 'Structural finding',
              exact: true,
            });
            expect(
              await acceptedDialog
                .getByRole('region', { name: 'Accepted in moldea.yaml', exact: true })
                .count(),
            ).toBe(1);
            expect(
              await acceptedDialog.getByRole('region', { name: 'How to fix', exact: true }).count(),
            ).toBe(0);
            const nestedEvaluation = acceptedDialog.getByRole('button', {
              name: 'Evaluation details',
              exact: true,
            });
            await nestedEvaluation.click();
            expect(await page.locator('dialog:modal').count()).toBe(3);
            await page.keyboard.press('Escape');
            await expect
              .poll(() => nestedEvaluation.evaluate((node) => node === document.activeElement))
              .toBe(true);
            await page.keyboard.press('Escape');
            const warningCard = outer.getByRole('link', {
              name: 'View finding: An instruction link does not resolve.',
              exact: true,
            });
            await warningCard.click();
            const warningDialog = page.getByRole('dialog', {
              name: 'Structural finding',
              exact: true,
            });
            await warningDialog
              .getByText('Accept this warning in moldea.yaml', { exact: true })
              .click();
            expect(
              await warningDialog
                .getByRole('group', { name: 'Warning acceptance', exact: true })
                .innerText(),
            ).toContain('reason:');
            expect(
              await warningDialog.getByRole('button', { name: 'Copy code', exact: true }).count(),
            ).toBe(1);
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await expect
              .poll(() => outerOpener.evaluate((node) => node === document.activeElement))
              .toBe(true);
            const last = page
              .getByRole('region', { name: 'Many findings', exact: true })
              .getByRole('link', { name: 'View finding: Policy finding 32', exact: true });
            await last.focus();
            await last.press('Enter');
            expect(
              await page
                .getByRole('dialog', { name: 'Behavior finding', exact: true })
                .getByRole('heading', { name: 'Policy finding 32', exact: true })
                .count(),
            ).toBe(1);
            await page.keyboard.press('Escape');
            await expect
              .poll(() => last.evaluate((node) => node === document.activeElement))
              .toBe(true);
            const visibleBindings = page.getByRole('region', {
              name: 'Visible binding outcomes',
              exact: true,
            });
            expect(
              await visibleBindings
                .getByRole('group', { name: 'Binding checks', exact: true })
                .isVisible(),
            ).toBe(true);
            expect(
              await visibleBindings
                .getByRole('article', { name: 'Binding check', exact: true })
                .count(),
            ).toBe(3);
            const bindingRegion = page.getByRole('region', {
              name: 'Binding outcomes',
              exact: true,
            });
            const bindingDisclosure = bindingRegion.getByText('View binding checks', {
              exact: true,
            });
            const bindingGroup = bindingRegion.getByRole('group', {
              name: 'Binding checks',
              exact: true,
            });
            expect(await bindingGroup.isVisible()).toBe(false);
            await bindingDisclosure.click();
            expect(await bindingGroup.isVisible()).toBe(true);
            const bindings = bindingGroup.getByRole('article', {
              name: 'Binding check',
              exact: true,
            });
            expect(await bindings.count()).toBe(3);
            expect(await bindings.nth(0).innerText()).toContain('Export found');
            expect(await bindings.nth(1).innerText()).toContain('Export missing');
            expect(await bindings.nth(2).innerText()).toContain('Not checked');
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
            const standalone = page
              .getByRole('region', { name: 'Standalone finding', exact: true })
              .getByRole('link');
            await standalone.click();
            if (width >= 768) await page.mouse.click(1, 1);
            else await page.keyboard.press('Escape');
            await expect
              .poll(() => standalone.evaluate((node) => node === document.activeElement))
              .toBe(true);
            await page.getByRole('button', { name: 'Inspect evidence', exact: true }).click();
            expect(
              await page
                .locator('#fixture-wide')
                .evaluate((dialog) => Math.round(dialog.getBoundingClientRect().height)),
            ).toBe(width >= 768 ? 512 : 900);
            await page.keyboard.press('Escape');
            await page.getByRole('link', { name: 'Navigate to runtimes', exact: true }).click();
            await page.waitForURL('https://ui-consumer.example/runtimes/');
            expect(await page.locator('dialog:modal').count()).toBe(0);
            await page.goBack();
            await page.waitForSelector('[data-dialog-root][data-enhanced="true"]', {
              state: 'attached',
            });
            await page
              .getByRole('region', { name: 'Single finding result', exact: true })
              .getByRole('link', {
                name: 'View finding: The declared policy file is absent.',
                exact: true,
              })
              .click();
            expect(
              await page
                .getByRole('dialog', { name: 'Structural finding', exact: true })
                .isVisible(),
            ).toBe(true);
            await page.keyboard.press('Escape');
            expect(pageErrors).toStrictEqual([]);
          } finally {
            await context.close();
          }
        }
      }
      const prefixedContext = await browser.newContext({ reducedMotion: 'reduce' });
      try {
        await serveConsumer(prefixedContext);
        const page = await prefixedContext.newPage();
        await page.goto('https://ui-consumer.example/preview/');
        const result = page.getByRole('region', { name: 'Single finding result', exact: true });
        const card = result.getByRole('link', {
          name: 'View finding: The declared policy file is absent.',
          exact: true,
        });
        expect(new URL((await card.getAttribute('href'))!, page.url()).href).toBe(
          'https://ui-consumer.example/preview/#single-missing',
        );
        await card.click();
        const finding = page.getByRole('dialog', { name: 'Structural finding', exact: true });
        expect(
          await finding
            .getByRole('link', {
              name: 'See the Core diagnostics guidance for this finding.',
              exact: true,
            })
            .getAttribute('href'),
        ).toBe('/preview/packages/core/diagnostics/#references-context-and-decisions');
        await page.keyboard.press('Escape');
        await expect
          .poll(() => card.evaluate((node) => node === document.activeElement))
          .toBe(true);
      } finally {
        await prefixedContext.close();
      }
      // presentation and lifecycle permutations stay in the existing full-only consumer boundary
      for (const [theme, width, reducedMotion] of [
        ['light', 320, 'reduce'],
        ['dark', 320, 'reduce'],
        ['light', 768, 'reduce'],
        ['dark', 768, 'reduce'],
        ['light', 1440, 'reduce'],
        ['dark', 1440, 'reduce'],
        ['light', 1440, 'no-preference'],
        ['dark', 320, 'no-preference'],
      ] as const) {
        const context = await browser.newContext({
          colorScheme: theme,
          reducedMotion,
          hasTouch: width === 320,
          viewport: { width, height: width === 320 ? 360 : 900 },
        });
        try {
          const requests: string[] = [];
          context.on('request', (request) => {
            if (new URL(request.url()).origin === 'https://www.youtube-nocookie.com')
              requests.push(request.url());
          });
          await stubYouTube(context);
          await serveConsumer(context);
          await context.addInitScript(() => {
            const state = window;
            state.videoLifecycle = [];
            for (const type of ['website-ui:dialog-open', 'website-ui:dialog-dismiss']) {
              document.addEventListener(type, (event) => {
                const dialog = event.target;
                if (!(dialog instanceof HTMLDialogElement)) return;
                state.videoLifecycle.push({
                  id: dialog.id,
                  type,
                  isOpen: dialog.open,
                  frames: dialog.querySelectorAll('iframe').length,
                  bubbles: event.bubbles,
                  cancelable: event.cancelable,
                });
              });
            }
          });
          const page = await context.newPage();
          if (width === 320) {
            const session = await context.newCDPSession(page);
            await session.send('Emulation.setSafeAreaInsetsOverride', {
              insets: { top: 24, left: 16, right: 16, bottom: 24 },
            });
          }
          await page.goto('https://ui-consumer.example/videos/');
          await page.evaluate((selectedTheme) => {
            document.documentElement.className = selectedTheme;
          }, theme);
          const opener = page.getByRole('button', {
            name: 'Watch installation video',
            exact: true,
          });
          await opener.waitFor({ state: 'visible' });
          const youtubeIcon = opener.locator('svg');
          expect(await youtubeIcon.count()).toBe(1);
          expect(await youtubeIcon.getAttribute('aria-hidden')).toBe('true');
          expect(await youtubeIcon.getAttribute('focusable')).toBe('false');
          expect(await youtubeIcon.locator('path').getAttribute('fill')).toBe('currentColor');
          expect(await youtubeIcon.locator('polygon').count()).toBe(0);
          expect(
            await opener.evaluate(
              (node) =>
                getComputedStyle(node.querySelector('svg path')!).fill ===
                getComputedStyle(node).color,
            ),
          ).toBe(true);
          expect(
            await youtubeIcon.evaluate((node) =>
              [node, ...node.querySelectorAll('*')].some(
                (element) =>
                  ['script', 'foreignObject', 'image', 'use'].includes(element.localName) ||
                  [...element.attributes].some(
                    (attribute) => /^on/iu.test(attribute.name) || /href$/iu.test(attribute.name),
                  ),
              ),
            ),
          ).toBe(false);
          const dialog = page.locator('#video-one');
          const observations = (): Promise<IDialogLifecycleObservation[]> =>
            page.evaluate(() => window.videoLifecycle);
          expect(await observations()).toStrictEqual([]);
          expect(requests).toStrictEqual([]);
          expect(await page.locator('iframe').count()).toBe(0);
          await page.evaluate(() => {
            document.dispatchEvent(new Event('astro:page-load'));
            document.dispatchEvent(new Event('astro:page-load'));
          });
          await opener.focus();
          await page.keyboard.press('Enter');
          expect(
            await page
              .getByRole('dialog', { name: 'Installation "<sample>"', exact: true })
              .count(),
          ).toBe(1);
          expect(
            await dialog.getByText('Install <sample> & initialize.', { exact: true }).count(),
          ).toBe(1);
          const iframe = dialog.getByTitle('Installation "<sample>"', { exact: true });
          await iframe
            .contentFrame()
            .getByRole('button', { name: 'Play fixture' })
            .waitFor({ state: 'visible' });
          await dialog.evaluate(async (node) => {
            await Promise.all(node.getAnimations().map((animation) => animation.finished));
          });
          expect(await dialog.locator('iframe').count()).toBe(1);
          expect(await dialog.getByRole('link', { name: /Watch on YouTube/u }).count()).toBe(0);
          expect(await iframe.getAttribute('src')).toBe(
            'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
          );
          expect(await iframe.getAttribute('allow')).toBe('encrypted-media; picture-in-picture');
          expect((await iframe.boundingBox())?.height).toBeGreaterThanOrEqual(200);
          const close = dialog.getByRole('button', { name: 'Close video', exact: true });
          expect(await close.evaluate((node) => node === document.activeElement)).toBe(true);
          expect(
            await close.evaluate(
              (node) =>
                getComputedStyle(node).boxShadow !== 'none' ||
                getComputedStyle(node).outlineStyle !== 'none',
            ),
          ).toBe(true);
          expect((await close.boundingBox())?.height).toBeGreaterThanOrEqual(24);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          if (width === 320) {
            const safeArea = await dialog.evaluate((node) => {
              const header = node.querySelector('header')!;
              const body = node.querySelector(':scope > div')!;
              return {
                top: getComputedStyle(header).paddingTop,
                left: getComputedStyle(header).paddingLeft,
                bottom: getComputedStyle(body).paddingBottom,
              };
            });
            expect(safeArea).toStrictEqual({ top: '24px', left: '16px', bottom: '24px' });
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
          }
          const accessibility = await new AxeBuilder({ page })
            .include('#video-one')
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(accessibility.violations).toStrictEqual([]);
          const captureDirectory = process.env['WEBSITE_UI_CAPTURE_DIRECTORY'];
          if (captureDirectory)
            await dialog.screenshot({
              path: path.join(captureDirectory, `dialog-${theme}-${width}-${reducedMotion}.png`),
              animations: 'disabled',
            });
          await iframe.evaluate((node) => {
            node.setAttribute('data-old-session', '');
          });
          const immediateClose = await dialog.evaluate((node) => {
            const beforeHeight = (node as HTMLDialogElement).offsetHeight;
            node.querySelector('form')!.requestSubmit();
            node.querySelector('form')!.requestSubmit();
            node.dispatchEvent(new Event('cancel', { cancelable: true }));
            return {
              frames: node.querySelectorAll('iframe').length,
              isOpen: (node as HTMLDialogElement).open,
              beforeHeight,
              afterHeight: (node as HTMLDialogElement).offsetHeight,
            };
          });
          expect(immediateClose.frames).toBe(0);
          if (width >= 768 && reducedMotion === 'no-preference') {
            expect(immediateClose.isOpen).toBe(true);
            expect(immediateClose.afterHeight).toBe(immediateClose.beforeHeight);
          }
          await page.waitForFunction(
            () => !(document.getElementById('video-one') as HTMLDialogElement).open,
          );
          expect(await opener.evaluate((node) => node === document.activeElement)).toBe(true);
          expect(await observations()).toStrictEqual([
            {
              id: 'video-one',
              type: 'website-ui:dialog-open',
              isOpen: true,
              frames: reducedMotion === 'reduce' ? 1 : 0,
              bubbles: true,
              cancelable: false,
            },
            {
              id: 'video-one',
              type: 'website-ui:dialog-dismiss',
              isOpen: true,
              frames: 0,
              bubbles: true,
              cancelable: false,
            },
          ]);
          await opener.click();
          await expect.poll(() => dialog.locator('iframe').count()).toBe(1);
          expect(await dialog.locator('[data-old-session]').count()).toBe(0);
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => !(document.getElementById('video-one') as HTMLDialogElement).open,
          );
          expect(await dialog.locator('iframe').count()).toBe(0);
          expect((await observations()).length).toBe(4);
          const external = page.getByRole('button', {
            name: 'External installation opener',
            exact: true,
          });
          await external.click();
          await expect.poll(() => dialog.locator('iframe').count()).toBe(1);
          expect(
            await dialog.evaluate((node) => {
              (node as HTMLDialogElement).close();
              return node.querySelectorAll('iframe').length;
            }),
          ).toBe(0);
          await page.waitForFunction(
            () => document.activeElement?.textContent?.trim() === 'External installation opener',
          );
          expect(await external.evaluate((node) => node === document.activeElement)).toBe(true);
          expect((await observations()).length).toBe(6);
          if (width >= 768) {
            await opener.click();
            await page.mouse.click(1, 1);
            await page.waitForFunction(
              () => !(document.getElementById('video-one') as HTMLDialogElement).open,
            );
            expect(await dialog.locator('iframe').count()).toBe(0);
          }
          await page.getByRole('button', { name: 'Watch second video', exact: true }).click();
          const second = page.getByRole('dialog', { name: 'YouTube video', exact: true });
          expect(
            await second.getByTitle('YouTube video', { exact: true }).getAttribute('src'),
          ).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1');
          expect(
            await second.getByTitle('YouTube video', { exact: true }).getAttribute('allow'),
          ).toBe('autoplay; encrypted-media; picture-in-picture');
          expect(await dialog.locator('iframe').count()).toBe(0);
          if (width >= 768) {
            await page.mouse.click(1, 1);
            expect(await second.evaluate((node) => (node as HTMLDialogElement).open)).toBe(true);
          }
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => !(document.getElementById('video-two') as HTMLDialogElement).open,
          );
          if (width === 1440 && theme === 'light' && reducedMotion === 'no-preference') {
            await opener.click();
            await expect.poll(() => dialog.locator('iframe').count()).toBe(1);
            expect(
              await dialog.evaluate((node) => {
                const previous = node.querySelector('iframe');
                (node as HTMLDialogElement).close();
                document
                  .querySelector<HTMLButtonElement>(
                    '[aria-controls="video-one"][data-dialog-trigger]',
                  )!
                  .click();
                return {
                  hadPrevious: previous !== null,
                  isPreviousConnected: previous?.isConnected,
                  frames: node.querySelectorAll('iframe').length,
                };
              }),
            ).toStrictEqual({ hadPrevious: true, isPreviousConnected: false, frames: 0 });
            await dialog
              .getByTitle('Installation "<sample>"', { exact: true })
              .contentFrame()
              .getByRole('button', { name: 'Play fixture' })
              .waitFor({ state: 'visible' });
            expect(await dialog.locator('iframe').count()).toBe(1);
            await page.evaluate(() => {
              document
                .querySelector<HTMLButtonElement>(
                  '[data-dialog-trigger][aria-controls="video-two"]',
                )!
                .click();
            });
            expect(await page.locator('#video-one iframe').count()).toBe(1);
            await expect.poll(() => page.locator('#video-two iframe').count()).toBe(1);
            await page.keyboard.press('Escape');
            await page.waitForFunction(
              () => !(document.getElementById('video-two') as HTMLDialogElement).open,
            );
            expect(await dialog.locator('iframe').count()).toBe(1);
            await page.keyboard.press('Escape');
            await page.waitForFunction(
              () => !(document.getElementById('video-one') as HTMLDialogElement).open,
            );
          }
          await opener.click();
          await page.evaluate(() => {
            document.querySelector<HTMLAnchorElement>('a[href="/runtimes/"]')!.click();
          });
          await page.waitForURL('https://ui-consumer.example/runtimes/');
          expect((await observations()).at(-1)).toMatchObject({
            id: 'video-one',
            type: 'website-ui:dialog-dismiss',
            frames: 0,
          });
          const requestsBeforeReturn = requests.length;
          await page.goBack();
          await opener.waitFor({ state: 'visible' });
          expect(await page.locator('iframe').count()).toBe(0);
          expect(requests.length).toBe(requestsBeforeReturn);
          await opener.click();
          await expect.poll(() => dialog.locator('iframe').count()).toBe(1);
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => !(document.getElementById('video-one') as HTMLDialogElement).open,
          );
          if (width === 1440 && reducedMotion === 'no-preference') {
            await page.locator('#generic-session').evaluate((node) => {
              node.addEventListener('beforetoggle', (event) => event.preventDefault(), {
                once: true,
              });
            });
            await page.getByRole('button', { name: 'Open generic dialog', exact: true }).click();
            expect(
              await page
                .locator('#generic-session')
                .evaluate((node) => (node as HTMLDialogElement).open),
            ).toBe(false);
            expect(
              (await observations()).filter((entry) => entry.id === 'generic-session'),
            ).toStrictEqual([]);
          }
          await page.getByRole('button', { name: 'Open generic dialog', exact: true }).click();
          await page
            .getByRole('dialog', { name: 'Generic session', exact: true })
            .getByRole('button', { name: 'Close dialog', exact: true })
            .click();
          await page.waitForFunction(
            () => !(document.getElementById('generic-session') as HTMLDialogElement).open,
          );
          expect(
            (await observations()).filter((entry) => entry.id === 'generic-session'),
          ).toStrictEqual([
            {
              id: 'generic-session',
              type: 'website-ui:dialog-open',
              isOpen: true,
              frames: 0,
              bubbles: true,
              cancelable: false,
            },
            {
              id: 'generic-session',
              type: 'website-ui:dialog-dismiss',
              isOpen: true,
              frames: 0,
              bubbles: true,
              cancelable: false,
            },
          ]);
          const posterOpener = page.getByRole('button', {
            name: 'Open poster video',
            exact: true,
          });
          const requestsBeforePoster = requests.length;
          await posterOpener.click();
          const posterDialog = page.getByRole('dialog', { name: 'Poster tutorial', exact: true });
          await posterDialog.evaluate(async (node) => {
            await Promise.all(node.getAnimations().map((animation) => animation.finished));
          });
          expect(await posterDialog.locator('iframe').count()).toBe(0);
          expect(requests.length).toBe(requestsBeforePoster);
          expect(await posterDialog.locator('img').isVisible()).toBe(true);
          expect(await posterDialog.locator('img').getAttribute('alt')).toBe('');
          const posterAccessibility = await new AxeBuilder({ page })
            .include('#video-poster')
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(posterAccessibility.violations).toStrictEqual([]);
          const play = posterDialog.getByRole('button', {
            name: 'Play Poster tutorial',
            exact: true,
          });
          const restingShadow = await play.evaluate((node) => getComputedStyle(node).boxShadow);
          await page.keyboard.press('Tab');
          expect(await play.evaluate((node) => node === document.activeElement)).toBe(true);
          expect(await play.evaluate((node) => getComputedStyle(node).boxShadow)).not.toBe(
            restingShadow,
          );
          await page.keyboard.press('Enter');
          const posterFrame = posterDialog.getByTitle('Poster tutorial', { exact: true });
          await posterFrame
            .contentFrame()
            .getByRole('button', { name: 'Play fixture', exact: true })
            .waitFor({ state: 'visible' });
          expect(await posterFrame.getAttribute('src')).toBe(
            'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?autoplay=1',
          );
          expect(await posterDialog.evaluate((node) => node === document.activeElement)).toBe(true);
          expect(await play.count()).toBe(0);
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => !(document.getElementById('video-poster') as HTMLDialogElement).open,
          );
          expect(await posterDialog.locator('iframe').count()).toBe(0);
          expect(await posterOpener.evaluate((node) => node === document.activeElement)).toBe(true);
          const requestsBeforePosterReopen = requests.length;
          await posterOpener.click();
          await play.waitFor({ state: 'visible' });
          expect(await posterDialog.locator('iframe').count()).toBe(0);
          expect(requests.length).toBe(requestsBeforePosterReopen);
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => !(document.getElementById('video-poster') as HTMLDialogElement).open,
          );
          await page
            .getByRole('button', { name: 'Open autoplay poster video', exact: true })
            .click();
          const autoplayPoster = page.getByRole('dialog', {
            name: 'Autoplay poster tutorial',
            exact: true,
          });
          const autoplayFrame = autoplayPoster.getByTitle('Autoplay poster tutorial', {
            exact: true,
          });
          await autoplayFrame
            .contentFrame()
            .getByRole('button', { name: 'Play fixture', exact: true })
            .waitFor({ state: 'visible' });
          expect(await autoplayFrame.getAttribute('src')).toBe(
            'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?autoplay=1',
          );
          expect(
            await autoplayPoster
              .getByRole('button', { name: 'Close dialog', exact: true })
              .evaluate((node) => node === document.activeElement),
          ).toBe(true);
          expect(
            await autoplayPoster
              .getByRole('button', { name: 'Play Autoplay poster tutorial', exact: true })
              .count(),
          ).toBe(0);
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => !(document.getElementById('video-poster-auto') as HTMLDialogElement).open,
          );
        } finally {
          await context.close();
        }
      }
      const noScriptContext = await browser.newContext({
        javaScriptEnabled: false,
        hasTouch: true,
        viewport: { width: 320, height: 640 },
      });
      try {
        await stubYouTube(noScriptContext);
        await serveConsumer(noScriptContext);
        await noScriptContext.route('https://www.youtube.com/watch?*', async (route) => {
          await route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><title>YouTube watch fixture</title>',
          });
        });
        const page = await noScriptContext.newPage();
        await page.goto('https://ui-consumer.example/');
        const source = page.getByRole('group', { name: 'Compact scrolling source', exact: true });
        expect(await source.evaluate((pre) => getComputedStyle(pre).paddingBottom)).toBe('4px');
        expect(await source.evaluate((pre) => getComputedStyle(pre).userSelect)).not.toBe('none');
        await source.focus();
        await source.press('ArrowRight');
        await expect.poll(() => source.evaluate((pre) => pre.scrollLeft)).toBeGreaterThan(0);
        expect(await page.locator('#single-missing').isVisible()).toBe(true);
        expect(await page.locator('#single-missing-evaluation').isVisible()).toBe(true);
        expect(await page.locator('[data-runtime-grid] > li:visible').count()).toBe(35);
        expect(await page.locator('#fixture-tabs [data-tabbed-panel]:visible').count()).toBe(2);

        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
        const watchLink = page
          .getByRole('group', { name: 'Inline tutorial', exact: true })
          .getByRole('link', { name: 'Watch on YouTube (opens in a new tab)' });
        const touchBounds = await watchLink.boundingBox();
        expect(touchBounds?.height).toBeGreaterThanOrEqual(24);
        expect(touchBounds?.width).toBeGreaterThanOrEqual(24);
        const opened = noScriptContext.waitForEvent('page');
        await watchLink.click();
        const watchPage = await opened;
        await watchPage.waitForURL('https://www.youtube.com/watch?v=M7lc1UVf-VE');
        await watchPage.close();
        await page.goto('https://ui-consumer.example/videos/');
        expect(await page.locator('iframe').count()).toBe(0);
        expect(
          await page.getByRole('button', { name: 'Watch installation video', exact: true }).count(),
        ).toBe(0);
        const fallback = page.getByRole('link', {
          name: 'Watch installation video',
          exact: true,
        });
        expect(await fallback.isVisible()).toBe(true);
        expect(await fallback.getAttribute('target')).toBeNull();
        await fallback.click();
        await page.waitForURL('https://www.youtube.com/watch?v=M7lc1UVf-VE');
      } finally {
        await noScriptContext.close();
      }
      const unsupportedContext = await browser.newContext({
        viewport: { width: 320, height: 360 },
        colorScheme: 'dark',
      });
      try {
        await stubYouTube(unsupportedContext);
        await serveConsumer(unsupportedContext);
        await unsupportedContext.addInitScript(() => {
          Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: undefined });
        });
        const page = await unsupportedContext.newPage();
        await page.goto('https://ui-consumer.example/videos/');
        expect(await page.locator('iframe').count()).toBe(0);
        expect(
          await page
            .getByRole('link', {
              name: 'Watch installation video',
              exact: true,
            })
            .isVisible(),
        ).toBe(true);
        expect(
          await page.getByRole('button', { name: 'Watch installation video', exact: true }).count(),
        ).toBe(0);
        await page.goto('https://ui-consumer.example/');
        expect(await page.locator('#single-missing').isVisible()).toBe(true);
        expect(await page.locator('#single-missing-evaluation').isVisible()).toBe(true);
        expect(
          await page.locator('#single-missing').getAttribute('data-dialog-fallback-open'),
        ).not.toBeNull();
      } finally {
        await unsupportedContext.close();
      }
    } finally {
      await browser.close();
    }
    expect(fixtureHtml).toContain('language-json');
    expect(fixtureHtml).toContain('language-sh');
    expect(fixtureHtml).toContain('language-text');
    expect(fixtureHtml).toContain('* text=auto');
    expect(fixtureHtml).toContain('role="group" aria-label="Code block"');
    expect(fixtureHtml).toContain('role="group" aria-label="Order status command"');
    expect(fixtureHtml).toContain('data-code-copy-controls-template');
    expect(fixtureHtml).toContain('data-code-copy="false"');
    expect(fixtureHtml).not.toMatch(/<code[^>]*>moldea<\/code>/u);
    expect(fixtureHtml).toContain('data-conversation-message="assistant"');
    expect(fixtureHtml).toContain('rel="author noopener noreferrer"');
    // new-tab actions announce the tab in their text, or in an explicit accessible name
    expect(fixtureHtml).toMatch(
      /External action[\s\S]*?data-external-link-icon[\s\S]*?<span class="sr-only"> \(opens in a new tab\)<\/span>\s*<\/a>/u,
    );
    const sourceLabels = Array.from(
      fixtureHtml.matchAll(/<a\b[^>]*href="https:\/\/example\.com\/source"[^>]*>/gu),
      ([anchor]) => anchor.match(/aria-label="[^"]*"/gu) ?? [],
    );
    expect(sourceLabels).toContainEqual(['aria-label="Fixture source (opens in a new tab)"']);
    expect(sourceLabels.every((labels) => labels.length <= 1)).toBe(true);
    expect(fixtureHtml.match(/\(opens in a new tab\)/gu)?.length).toBeGreaterThanOrEqual(3);
    expect(fixtureHtml).toContain('Linked file');
    expect(fixtureHtml).toContain('Missing from <code class="inline-code">moldea.yaml</code>');
    expect(fixtureHtml).toContain('data-search-focus-on-load="true"');
    expect(fixtureHtml).toContain('aria-labelledby="fixture-result-title"');
    expect(fixtureHtml).toMatch(
      /<h2[^>]*id="fixture-result-title"[^>]*>Fixture result<\/h2>\s*<span[^>]*>\s*Invalid\s*<\/span>/u,
    );
    expect(fixtureHtml).toContain('Details without a badge');
    expect(fixtureHtml).toContain('src/returns/policy.ts');
    expect(fixtureHtml).toContain('Return policy source');
    expect(fixtureHtml).toContain('aria-labelledby="composed-result-title"');
    expect(fixtureHtml).toMatch(
      /<h2[^>]*id="composed-result-title"[^>]*>Reference not found<\/h2>/u,
    );
    expect(fixtureHtml).toContain('Composed result body');
    // icon tiles are decorative by default and carry their named size and tone
    expect(fixtureHtml).toMatch(
      /<span(?=[^>]*data-icon-tile="success")(?=[^>]*data-size="sm")(?=[^>]*aria-hidden="true")[^>]*>1<\/span>/u,
    );
    // unbreakable code keeps its full value and title; breakable code wraps only after separators
    expect(fixtureHtml).toMatch(
      /<code(?=[^>]*data-code-text="unbreakable")(?=[^>]*title="a{64}")[^>]*>a{64}<\/code>/u,
    );
    expect(fixtureHtml).toContain('<code>src/<wbr>answer-<wbr>cache.ts</code>');
    expect(fixtureHtml).toContain('<code title="Recorded digest">sha256-<wbr>digest</code>');
    expect(fixtureHtml).not.toContain('prettier-ignore');
    expect(fixtureHtml).toMatch(
      /<details\b[^>]*id="check-one"[^>]*name="fixture-accordion"(?![^>]*\bopen\b)/u,
    );
    expect(fixtureHtml).toMatch(
      /<details\b[^>]*id="check-two"[^>]*name="fixture-accordion"[^>]*\bopen\b/u,
    );
    expect(fixtureHtml).toMatch(
      /<details\b[^>]*id="closed-check"(?![^>]*\bname=)(?![^>]*\bopen\b)/u,
    );
    expect(fixtureHtml).toContain('aria-describedby="check-one-description"');
    expect(fixtureHtml).toContain('First visual');
    expect(fixtureHtml).toContain('Second visual');
    expect(fixtureHtml).toContain('Repo. Format');
    expect(fixtureHtml).toContain('aria-label="Repository Format"');
    expect(fixtureHtml).toContain('lucide-external-link');
    expect(fixtureHtml).toMatch(/<footer class="border-t border-border">/u);
    expect(fixtureHtml).toMatch(/<h3[^>]*>Metadata available<\/h3>/u);
    expect(fixtureHtml).toMatch(/<dialog\b[^>]*id="fixture-wide"[^>]*sm:max-w-5xl/u);
    expect(fixtureHtml).toContain('aria-describedby="fixture-wide-description"');
    expect(fixtureHtml).toMatch(
      /<button\b[^>]*action-primary action-size-lg[^>]*aria-controls="fixture-wide"/u,
    );
    expect(fixtureHtml).toMatch(
      /<button\b[^>]*action-ghost action-size-icon-xs[^>]*aria-label="Open complete source in a larger view"[^>]*aria-controls="fixture-icon"/u,
    );
    expect(fixtureHtml).toMatch(/<span\b[^>]*class="sr-only"[^>]*>Open complete source<\/span>/u);
    expect(fixtureHtml).toContain('lucide-maximize-2');
    expect(fixtureHtml).toContain('Expanded source content');
    expect(fixtureHtml.match(/data-external-link-icon/gu)).toHaveLength(6 + RUNTIME_CATALOG.length);
    expect(() => consumerRequire.resolve('@moldea.ai/website-ui/youtube-video-model')).toThrow(
      'Package subpath',
    );
    expect(() => consumerRequire.resolve('@moldea.ai/website-ui/dialog-lifecycle')).toThrow(
      'Package subpath',
    );
    for (const component of ['youtube-video', 'youtube-video-dialog']) {
      writeFileSync(
        path.join(pagesDirectory, 'invalid-video.astro'),
        [
          '---',
          `import Video from '@moldea.ai/website-ui/${component}';`,
          '---',
          component === 'youtube-video'
            ? '<Video videoUrl="https://example.com/watch?v=M7lc1UVf-VE" title="Invalid" />'
            : '<Video id="invalid-video" triggerLabel="Invalid" videoUrl="https://example.com/watch?v=M7lc1UVf-VE" title="Invalid" />',
        ].join('\n'),
      );
      writeFileSync(
        path.join(fixtureDirectory, 'verify-invalid.mjs'),
        [
          "import { build } from 'astro';",
          "import { expectToRejectCode } from 'jg-exception/testing';",
          'await expectToRejectCode(build({ logLevel: "silent" }), "INVALID_YOUTUBE_VIDEO_URL", "The YouTube video URL is not supported.");',
        ].join('\n'),
      );
      runPackageManager(process.execPath, ['verify-invalid.mjs'], {
        cwd: fixtureDirectory,
        encoding: 'utf8',
      });
    }
  }, 360_000);
});
