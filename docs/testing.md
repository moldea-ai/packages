# Testing

## Commands and completion

| Root command                                               | Selection                                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------------- |
| `pnpm test`                                                | Essential unit, integration, installed CLI and focused website E2E. |
| `pnpm test:full`                                           | Every deterministic category, including website browsers.           |
| `pnpm test unit` / `pnpm test:full integration`            | One selected stage. The other supported stage is `e2e`.             |
| `pnpm test:unit`, `pnpm test:integration`, `pnpm test:e2e` | Complete granular categories when `MOLDEA_TEST_SUITE` is unset.     |

Root commands force their mode for children. Only `essential` and `full` are valid explicit `MOLDEA_TEST_SUITE` values. Invalid root modes/stages/extra arguments fail before setup. Missing tests fail; intentionally full-only categories are omitted before invoking their scripts.

Complete ordinary work with essential plus complete focused tests for changed behavior and affected consumers. For example, use `pnpm test:root:integration scripts/test-suite/runner.test-integration.ts` or `pnpm --filter @moldea.ai/website-ui test:unit src/search/index.test-unit.ts` with `MOLDEA_TEST_SUITE` unset. Shared changes broaden affected consumers. [Local development](local-development.md#test-conventions) retains category placement, timeouts, fixtures, and artifact exclusions.

Run full explicitly with a coding agent, normally every 1–4 weeks. No scheduled full run is added. Model/provider evaluations remain separate. Full-only frontend cases still belong in complete focused verification of touched UI, including meaningful keyboard/accessibility, 320px/mobile, light/dark, and motion behavior.

## Classification

| Essential guarantees                                                                                                                                   | Full-only coverage                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Primary Repository, Repository FS, Core, and CLI containment, identity, bounded reads/output, cursors, validation/refusal, and read-only Git behavior. | Additional representation, scale, compatibility, and installed-consumer permutations supported by focused coverage.                        |
| Artifact/package-content integrity, consequential release/CI gates, and a compact installed CLI journey.                                               | Secondary tooling and calibration qualification.                                                                                           |
| Markdown escaping/sanitization/literal-source safety and rejection of unsafe search URLs.                                                              | Ordinary website rendering, search ranking, components, badges, themes, viewports, focus matrices, motion, branding, and SEO presentation. |

Classify each new or materially changed scenario family by its concrete failure consequence. Keep tests co-located and preserve unit/integration/E2E categories. An expensive unique consequential guarantee stays essential. A security/error keyword or a module's CI role alone establishes no importance. Unclassified cases remain essential until assessed; never remove meaningful assertions to improve timing.

Use Vitest's native `{ tags: ['full'] }` options for secondary cases in mixed files. Unsafe-URL refusal stays untagged while search ranking is full-only. Shared configuration registers the tag and skips it only in essential mode.

Use `FULL_ONLY_TEST_FILES` in `scripts/test-suite/constants.ts` for whole secondary files that should not be imported. It covers presentation-only Website UI modules and resource calibration. Root per-stage filters omit the full packages-website categories and Website UI's installed integration. The focused Chromium chip geometry cases are essential coverage for the inspection chip contract. Add no parallel test trees or priority registries. Do not enable `passWithNoTests` to accommodate empty categories.

Primary Repository/Repository FS/Core/CLI families remain essential unless explicitly classified secondary. Compact packed CLI coverage establishes installed commands, safe JSON errors, POSIX SIGINT/SIGTERM shutdown without partial output, and unchanged Git state. These cases share one installed read-only fixture; the larger installed regression corpus remains reachable in full and complete focused runs. Markdown/search retain distinct content-security cases in essential.

## Preparation, cache, and interruption

The runner uses `website:prepare` for full and for essential E2E. Other essential selections prepare the CLI closure. It then runs the selected stages in order. Integration and E2E stay serial. Granular commands retain their existing preparation requirements. Private root `#test-suite` imports share the implementation between native Node TypeScript and workspace configuration typechecking without changing public package configuration.

Turbo hashes `MOLDEA_TEST_SUITE` and shared suite/Vitest inputs for affected test tasks. Essential/full cache entries are distinct. Existing integration/E2E cacheability and ordering remain; unrelated production build inputs are unchanged.

Commands inherit stdio. Interruption waits for bounded owned teardown and fails even if a child returns zero. No later stage starts after failure. Known cleanup failures report the command/root PID and remaining manual action. There is no output buffer/drain or orphan supervisor. On Windows, the installed helper cannot discover every descendant after its parent exits; helper completion is not exhaustive cleanup proof.

Configuration messages are `MOLDEA_TEST_SUITE must be essential or full when set.` and `Expected essential or full and optionally unit, integration, or e2e.` Installed failures propagate, including:

- PACKAGE_MANAGER_NOT_FOUND: The package manager's executable couldn't be found.
- PROCESS_TREE_SURVIVED: The process tree is still running after it was force-stopped

## CI and publication

CI keeps workspace scope (`mode`) independent of correctness priority (`testSuite`). Automatic PR, main, publication, and registry-recovery verification use essential. `CI_RELEASE_BUILD=true` disables dependency caching and retains release-ready artifacts without promoting the suite to full. With `CI_RELEASE_PROJECT=website-ui`, it selects `website-ui-release` mode: Website UI and every current downstream workspace, regardless of changed paths or comparison availability. The source-bound runner validates this complete consumer set against the committed graph. Other releases, including mixed selections, retain all-workspace scope with essential priority. Manual `test_suite: full` selects every workspace without publication. Invalid `CI_TEST_SUITE` values fail before planning. The runner overrides inherited `MOLDEA_TEST_SUITE` from its validated plan.

Essential runs build, lint, types, formatting, root contracts, selected primary package tests, and applicable packed CLI and Repository FS consumers. The compact CLI matrix uses Node.js 22.17.0 and 24.16.0 on Linux, macOS, and Windows. The Repository FS matrix uses Node.js 22.17.0 and 24.15.0. Full priority runs the broader supported Node.js matrices and complete package tests. See [affected CI](local-development.md#affected-ci).

The native Windows lane pins Node 24.16.0 in ordinary and release verification to avoid the upstream Windows TCP crash in 24.15.0. The workflow contract tests cover the ordinary and release setup paths. See [affected CI](local-development.md#affected-ci).

Complete local full includes packages-website browsers. Website UI publication, including mixed releases and trusted recovery, gates on the focused Chromium chip geometry check in the existing CI verification job. Other packages-website browser cases run locally. Use `pnpm --filter @moldea.ai/packages-website test:e2e:chip-geometry` after changes to inspection chips, with WebKit opt-in as documented in the [Website UI README](../projects/website-ui/README.md). Website UI releases retain essential package tests, Linux quality checks, native OS checks, and checksummed release artifacts alongside the focused Chromium check. Runtime releases retain primary package correctness and compact essential packed consumers; the broader Node.js and packed-consumer coverage belongs to explicit full qualification. Browser tests remain available through `pnpm test:full` and complete focused website commands. Pages retains source, quality, production-artifact validation, exact-source and advertised-version gates without frontend test permutations. No local-full attestation, semantic evidence, or approval is required for publication.

Daily Registry Canary uses essential packed consumers with fresh live registry resolution and failure reporting. This provides reduced compatibility assurance. Explicit full live canary qualification remains required before advancing the reviewed registry snapshot; daily essential success alone is insufficient.
