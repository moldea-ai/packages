---
title: Repository validation and inspection
description: Cheap relationship matching, content-free project output, explicit content ranges, and trust boundaries.
order: 20
---

# Repository validation and inspection

## Changed-path preactivation

Use `matchManifestScope` when a caller needs to decide whether known changed paths intersect declared `moldea` relationships.

```typescript
import { matchManifestScope } from '@moldea.ai/core/scope';
import { parseRepositoryPath } from '@moldea.ai/repository';

const result = await matchManifestScope({
  manifest: {
    content: 'version: 1\n',
    path: parseRepositoryPath('/moldea/moldea.yaml'),
  },
  paths: ['/packages/orders/src/service.ts'],
});
```

Core reads only the supplied manifest, validates and deduplicates repository-logical paths, indexes exact targets, and compiles supported globs once. The result contains stable ownership and match metadata. Empty changes and manifests without relationships return valid non-relevant results. Invalid manifests return structural diagnostics and cannot establish relevance.

This operation creates no repository reader, reads no canonical body beyond the supplied manifest, and loads no TypeScript.

## Content-free validation

`validateProject` validates one coherent `IRepositoryReader` snapshot and returns no canonical document body.

```typescript
import { createCore } from '@moldea.ai/core';
import type { IRepositoryReader } from '@moldea.ai/repository';

export const validate = async (repository: IRepositoryReader) => {
  return createCore().validateProject({ repository });
};
```

The result contains source identity, validity, format version, summary counts and digests, diagnostics, binding coverage, and `coverageCounts`. Core internally composes canonical discovery, project and context validation, decision graphs, registered-agent assets, mirrors, references, relationships, syntax-only export inventories, and coding-agent integration checks through one budget-aware reader session.

Coverage reports the actual file and export checks performed. Use application tests to verify runtime wiring. Validity means zero errors; business readiness remains a separate decision. Explicit manifest acceptances retain warning findings and reasons, count them as `acceptedWarnings`, and exclude them from unaccepted `warnings`. See [diagnostics](/packages/core/diagnostics/).

Structural repository errors and proven missing runtime exports return error diagnostics. A declared source too large for a bounded syntax check produces `not-checked` coverage with reason `resource-limit` without reading that source. Reader access failures, inconsistent entry and source sizes, snapshot drift, cancellation, resource exhaustion outside this optional check, and invalid operation input reject the complete operation with typed exceptions. No partial coverage is returned.

## Coding-agent integration

After required repository checks, validation and inspection read `/AGENTS.md`. One complete, ordered `<!-- moldea:start -->` and `<!-- moldea:end -->` region must contain the fixed relevance-gate command. `parseIntegrationBlock(text)`, exported from the main entry, returns `{ kind: 'found', skillPath }` or `{ kind: 'missing', reason }`. The relative installation path allows only `^[A-Za-z0-9._/-]+$` and rejects empty, absolute, and traversal segments.

The installation's `SKILL.md` and `scripts/relevance-gate.mjs` must be regular files. Core reads `assets/managed-agents-block.md`, substitutes `{{skill-path}}`, renders the document's LF or CRLF line ending, and compares the complete managed region including its markers. Missing or non-regular files and drift produce `integration` warnings, with subject `/AGENTS.md` and qualifier `null`. The five integration warning codes may be accepted with a manifest reason; an acceptance of `MOLDEA_INTEGRATION_LINK_UNRESOLVED` names its reason as `qualifier`. See [diagnostics](/packages/core/diagnostics/).

### Instruction reader and linked files

`validateProject`, `createProjectInspection`, and `createNodeProjectInspection` accept an optional `instructions` reader beside `repository`:

```typescript
import { createCore } from '@moldea.ai/core';
import type { IRepositoryReader } from '@moldea.ai/repository';

export const validateWithInstructions = async (
  repository: IRepositoryReader,
  instructions: IRepositoryReader,
) => createCore().validateProject({ instructions, repository });
```

Only the integration check uses the instruction reader. It supplies the direct entries at `/AGENTS.md`, `/CLAUDE.md`, `/.claude/CLAUDE.md`, and `/CLAUDE.local.md`, including the stored text when an entry is a link. Every link target, referenced skill file, and managed asset is read from `repository`. Files visible only to the instruction reader are outside reference checks, pattern matching, discovery, coverage, and the inventory.

A symlinked instruction is followed with Repository's `resolveRepositoryLink`. Each hop after the starting link and the bytes of the resolved file come from `repository`, including when the target is another instruction path. A target absent from `repository`, including a Git-ignored local file visible only through the instruction reader, resolves as `missing`. When `/AGENTS.md` leads to a regular file, that file gets every integration check, still reported against `/AGENTS.md`. An unresolved link is reported as `MOLDEA_INTEGRATION_LINK_UNRESOLVED` with its reason (`outside`, `missing`, `loop`, `not-file`, or `unsupported`) as its qualifier and as `details.reason`. Reads stay inside the repository, and diagnostics omit document and link text.

### Claude Code instructions

Core also checks whether Claude Code loads AGENTS.md. When `/CLAUDE.md` or `/.claude/CLAUDE.md` exists, only those shared files count; `/CLAUDE.local.md` counts only when neither exists, and no Claude file means no Claude warning. A file loads AGENTS.md when:

- one line outside fenced code blocks, trimmed of surrounding spaces and tabs, is exactly `@AGENTS.md` or `@./AGENTS.md`, or `@../AGENTS.md` in `/.claude/CLAUDE.md`;
- it is a link whose final target path is AGENTS.md's final target path; or
- AGENTS.md is a link resolving to it.

A linked Claude file with a regular-file target is checked for an import line as if it were at the link's own location. When no counted file loads AGENTS.md, Core reports `MOLDEA_INTEGRATION_LINK_UNRESOLVED` for a counted file whose link doesn't lead to a file in the repository, otherwise `MOLDEA_INTEGRATION_CLAUDE_IMPORT_MISSING` for `/CLAUDE.md` when it exists, else `/.claude/CLAUDE.md`, or `/CLAUDE.local.md` when only it counts. Validation reports at most one Claude warning, and either code may be accepted with a manifest reason.

The complete check reads at most four instruction files, follows at most 32 links for each with one lookup and one link-text read per link, and makes at most five bounded file reads, each limited by `maxFileBytes`. Source bytes, decoded text, and rendering copies are reserved through the operation ledger; only comparison diagnostics survive preparation. No cache is needed because each snapshot is checked once. Access failures, cancellation, snapshot drift, and resource exhaustion reject the whole operation. Manifest-only operations and the standalone scope entry never read this integration.

## Resource limits

These defaults apply independently to each Core operation.

| Limit                 |                     Default | Counted scope                                                                                                           |
| --------------------- | --------------------------: | ----------------------------------------------------------------------------------------------------------------------- |
| `maxFileBytes`        |     8 MiB (`8388608` bytes) | One complete file read, including declared source files                                                                 |
| `maxManifestBytes`    |     2 MiB (`2097152` bytes) | The canonical manifest read                                                                                             |
| `maxEntries`          |                    `100000` | Distinct non-root logical paths encountered or requested during the operation, including absent lookups and directories |
| `maxTotalBytesRead`   | 128 MiB (`134217728` bytes) | Source bytes read through the shared operation session, including source export checks                                  |
| `maxDiagnostics`      |                     `10000` | Diagnostics produced by the operation                                                                                   |
| `maxAcceptedWarnings` |                       `256` | Manifest warning acceptance entries                                                                                     |
| `maxCoverage`         |                     `10000` | Binding coverage records produced by the operation                                                                      |
| `maxRetainedBytes`    | 512 MiB (`536870912` bytes) | Logical retained-byte accounting, including prepared records and indexes                                                |

Repeated path observations do not increment the distinct-path count. A file’s presence alone does not consume its complete-file read allowance. The manifest has its own smaller ceiling. Metadata pages and canonical text chunks bound individual responses; continuation does not reset operation budgets or turn full source parsing into streaming analysis.

Callers can supply validated Core limits. These are accounting controls, not a sum or guarantee of total process RAM. The isolated Node boundary reserves 48 MiB of the retained-byte allowance for transport before granting the remainder to Core. The CLI derives its allowance separately; see [CLI resource budgets](/packages/cli/output-and-operations/#resource-budgets).

## Bounded inspection views

`createProjectInspection` validates the supplied snapshot once and prepares one immutable content-free record set with these views:

- `metadata`: one agent identity record per canonical agent plus canonical asset paths, kinds, sizes, digests, and agent or decision identity
- `diagnostics`: Core diagnostics with severity, group, and warning acceptance metadata
- `coverage`: file and syntax-only export check records
- `all`: every agent identity, asset metadata, diagnostic, and coverage record in deterministic order

In validation and paged inspection, a binding with `exportCheck: 'passed'` has an `exportLineRange` with one-based, inclusive `startLine` and `endLine` coordinates in the bound file. Core counts physical lines delimited by LF, CRLF, or CR. A local alias uses its unique top-level runtime declaration when identifiable, including a function's implementation for an overloaded function. External re-exports and ambiguous aliases use their authored export statement. A default export assignment such as `export default run` uses the assignment, while `export { run as default }` uses the uniquely identified local declaration when available. A variable declaration uses its containing statement. Ranges include decorators and exclude leading JSDoc. Failed or inconclusive checks omit the field.

Each `agent` identity record in the metadata view contains the canonical `agentId`. It does not contain a path, body, digest, relationship, execution result, or runtime-publication claim. The aggregate `agents` count describes the complete canonical agent collection, while `metadata` continues to count asset-metadata items only. Page totals include every record in the selected view.

The returned inspection exposes synchronous `readPage({ view, maxItems, cursor? })` calls. Those page reads perform no repository access, validation, source analysis, sorting, or digesting. Cursors bind progress to the inspection digest and selected view, so a cursor cannot resume another project state or output shape. Agent identity records contribute to the digest, which invalidates continuation when the agent set changes.

Every inspection and page carries aggregate `coverageCounts`: `bindings`, `exportsPassed`, `exportsFailed`, and `exportsNotChecked`. The counts participate in prepared-memory accounting and the `core7-prepared-inspection` identity. Current cursors use the `core7` domain; cursors from another inspection generation are rejected.

Canonical bodies exist only while the initial validation is being prepared. The returned inspection retains content-free records and indexes only. Its deterministic resource report distinguishes source bytes read, canonical bytes processed, prepared bytes retained after validation, and peak logical retained bytes. Construction fails before exceeding `maxRetainedBytes`; paging remains bounded by `maxItems` and the Core entry limit.

Resource refusals expose the exceeded limit name, configured maximum, observed or projected usage, and the stable `reduce-input-or-increase-limit` next action. Callers can therefore explain a refusal without receiving canonical content or implementation diagnostics.

## Isolated Node inspection

The fixed Node inspection profile is independent of configurable input limits:

| Control                 | Fixed value | Scope                                               |
| ----------------------- | ----------: | --------------------------------------------------- |
| Worker old generation   |     512 MiB | V8 worker setting, not total process RSS            |
| Worker young generation |      24 MiB | V8 worker setting                                   |
| Attempt lifetime        | 120 seconds | Startup, reads, preparation, paging, and disposal   |
| Reader requests         |           4 | Outstanding bridge requests                         |
| File page               |      64 KiB | One bridge file page                                |
| Message                 |       1 MiB | One serialized bridge message                       |
| Captured standard I/O   |      32 KiB | Bounded subprocess output                           |
| Transport reservation   |      48 MiB | Logical allowance for simultaneous transport copies |

The startup-reported `maxAnalysisHeapBytes` is the actual V8 maximum. Increasing input limits does not change these fixed controls. An 8 MiB source allowance does not guarantee that every source shape fits the analysis heap.

`createNodeProjectInspection` from `@moldea.ai/core/node` runs fixed Core code in one analysis worker inside one supervised subprocess. The existing environment-neutral operations and synchronous prepared-inspection API remain available.

The caller supplies an immutable `IRepositoryReader`. Repository declarations never select executable modules. Authentication, provider calls, quotas, accounting, and the real reader stay in the parent. The bridge exposes only entry lookup, entry listing, and file pages, with four outstanding requests, 64 KiB file pages, and 1 MiB messages. It inherits no Node flags, preloads, inspector configuration, or credentials.

The returned handle contains the existing content-free metadata, coverage counts, and the startup-reported `maxAnalysisHeapBytes`. `readPage` is asynchronous and may return fewer records than requested to fit the transport bound. Counts, order, digests, and continuation semantics are preserved. A single oversized record fails explicitly. Dispose the handle in `finally` before publishing success or beginning source post-checks. Disposal waits for actual reader work and IPC deliveries, then releases its reader reference. Retaining disposed metadata handles does not retain their input repositories.

```typescript
import { createNodeProjectInspection } from '@moldea.ai/core/node';

const inspection = await createNodeProjectInspection({
  repository,
  signal,
  maxConcurrentInspections: 2,
});
try {
  const page = await inspection.readPage({ view: 'all', maxItems: 128 });
  // Consume this content-free page and follow its continuation when needed.
} finally {
  await inspection.dispose();
}
```

One installed Core owner shares an active-inspection counter across calls in the process. `maxConcurrentInspections` defaults to `1` when omitted or `undefined`; any other value must be a positive safe integer or the call rejects with `INVALID_ARGUMENT`. A call rejects with `INSPECTION_BUSY` when the active count is at least that call's maximum. Admission is immediate and does not queue work.

Every caller in a process is expected to pass the same maximum. The admitted call's value is the effective limit for that admission; it does not set a process-wide configuration for later calls. For example, while one inspection is active, a call omitting the option is busy, while a call supplying `2` may use the second slot. Separate installed Core owners retain separate counters.

Each admitted inspection owns one child process and an analysis worker with its own fixed 512 MiB old-generation and 24 MiB young-generation heap grants. Two inspections therefore permit two child processes and two independently budgeted workers. The 48 MiB transport reservation also applies to each inspection. Size concurrency for their aggregate memory, CPU, and parent reader/provider load; these controls do not bound total process RSS.

The fixed 120-second lifetime includes startup, reads, preparation, paging, and disposal. A caller may supply an earlier absolute Unix-millisecond `deadline` or cancellation signal. Cancellation reaches each real reader call. A successful preparation or page read retains its admission slot. Cleanup awaits subprocess closure and actual reader settlement before releasing that inspection's slot; reader implementations remain responsible for settling their work after cancellation. Disposal is idempotent and surfaces a terminal failure rather than allowing a late success.

Logical retained-byte accounting reserves 48 MiB for simultaneous transport copies, including UTF-16 storage, before granting Core its remaining budget. File and total-read budgets remain unchanged. This ledger and the worker heap limit are separate from total process RSS. Verified worker heap exhaustion reports the actual V8 maximum with unknown usage; a timeout or unexplained process exit does not establish capacity exhaustion. Fixed bridge limits have no limit-raising next action. No parser file-size cutoff or heap-tuning option is exposed.

## Explicit canonical content

`readCanonicalContentPage` is the only project-level Core operation that returns canonical text. It requires an explicit `/moldea/**` file path, byte offset, and `maxBytes`. It returns no more than the requested limit and adjusts the end boundary so a UTF-8 scalar is never split.

Callers should request canonical content only after a concrete task requires that exact file. Default validation and inspection must remain content-free.

## Security and source neutrality

Core treats repository bytes as untrusted, executes no repository code, follows instruction links only inside the snapshot, receives no host path or source credential, and performs no network access. Results use logical paths and bounded data only.
