# Deterministic Senior Supervisor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Syndicate AI faster and measurably more reliable by turning the Rust/TS engine into an explicit Senior Supervisor with live coalesced Guard UX (Phase 1), universal DAG file-by-file execution with pruned per-file context (Phase 2), per-file HATR `FileTaskProfile` routing (Phase 3), and a two-stage locked-test `Red-Before-Fix` TDD pipeline (Phase 4).

**Architecture:** Extract four focused, pure TypeScript modules (`guardEvents.ts`, `planOrchestrator.ts`, `fileTaskProfile.ts`, `redBeforeFixPipeline.ts`), each verified by standalone Node unit tests before touching `useAppStore.ts`. Store integration uses thin hooks and strictly JSON-serializable state fields (`AgentGuardEvent`, `FileTaskProfileKind`, `AgentTddMilestone`) so both Tauri Desktop and the VS Code extension webview (`PresentationSnapshot`) render identical UI cards in `AgentChatTerminalPane.tsx`.

**Tech Stack:** TypeScript 5, React 18, Zustand (`useAppStore.ts`), Tailwind CSS + Lucide icons (`AgentChatTerminalPane.tsx`), Node `node:test` runner, Rust `syndicate-core` (`verify_regression_test_red_before_fix` & `run_parallel_cpu_validation`).

**Spec:** `docs/superpowers/specs/2026-12-23-deterministic-senior-supervisor-design.md`

## Global Constraints

- Zero lookbehind regular expressions (`(?<=` or `(?<!`) anywhere under `src/` (`node --test src/utils/__tests__/regexCompat.test.mjs` MUST pass).
- Every field stored on `useAppStore` (`AgentChatMessage`, `AgentActionPlan`, `AgentPlannedFileChange`, `AgentTaskStep`) MUST be plain JSON-serializable data (no `Map`, `Set`, or closures) to preserve `extension/src/presentationSlice.ts` (`snapshotPresentation`) compatibility.
- All user-visible strings MUST support both `'it'` and `'en'` (`Language`).
- Do not add extra LLM round-trips between steps: DAG ordering, context pruning, file-profile classification, and test-file write locking MUST run deterministically on CPU in `< 5 ms`.
- Keep all existing baseline suites green at every task boundary: `npx tsc --noEmit -p tsconfig.json`, `node --test src/utils/__tests__/*.test.mjs`, and `cd extension && npm run compile && npm test`.

## Review Focus

1. **Repeated guard triggers across retry attempts:** When a 3B/7B model triggers the same guard (e.g., `api_contract` on `src/format.ts`) 3 times in one plan, `upsertCoalescedGuardMessage` must update the existing message's `occurrences` counter (`×3`) instead of flooding `agentMessages` with 3 duplicate cards (pinned in Task 1).
2. **Cyclic or self-referential file dependencies in LLM plan JSON:** When a model emits a cycle (`a.ts -> b.ts -> a.ts`) or unknown path in `dependsOn`, `buildExecutionWaves` must break cycles deterministically via `cascadeFileOrderRank` without infinite loops or dropped files (pinned in Task 2).
3. **Over-pruning related files needed for type contracts:** When pruning per-file prompt context for speed, `selectRelevantFilesForStep` must always retain direct imports/mentions, manifest/type-contract files (`types.ts`, `package.json`, `Cargo.toml`), and same-stem companions (`foo.ts` ↔ `foo.test.ts`), capping unrelated files (pinned in Task 2).
4. **Bug-fix prompt on a repo WITHOUT a test runner (e.g., static HTML/CSS bug fix):** `shouldActivateTwoStageTdd` must return `false` when no executable test runner (`npm test` without placeholder `"no test specified"`, `Cargo.toml`, or `pytest`) is present, avoiding a guaranteed Stage-1 failure (pinned in Task 4).
5. **Model attempting to modify or delete the regression test during Stage 2 fix:** Once Stage 1 confirms a RED regression test (`test/split.regression.test.ts`), `checkLockedTestWriteViolation` must reject both `write_file`, `edit_file`, and `delete` on that locked test path during Stage 2 while allowing edits to `src/split.ts` (pinned in Task 4).

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `src/types/index.ts` | Modify | Add serializable `AgentGuardKind`, `AgentGuardEvent`, `FileTaskProfileKind`, `AgentTddMilestone`, and optional fields on `AgentPlannedFileChange` & `AgentChatMessage` |
| `src/utils/guardEvents.ts` | Create | Pure formatter + deduplicating coalescer for all deterministic guard interceptions (IT/EN) |
| `src/utils/__tests__/guardEvents.test.mjs` | Create | Unit tests for guard event formatting, detail extraction, and `×N` coalescing |
| `src/utils/planOrchestrator.ts` | Create | Universal multi-file DAG wave builder (`buildExecutionWaves`), cycle breaker, and surgical per-step context pruner (`selectRelevantFilesForStep`) |
| `src/utils/__tests__/planOrchestrator.test.mjs` | Create | Unit tests for topological waves, cycle resilience, universal multi-file activation, and token-saving context pruning |
| `src/utils/fileTaskProfile.ts` | Create | Deterministic per-file `FileTaskProfile` classifier (`heavy_generation`, `test_generation`, `lint_check`, `doc_metadata`) → HATR `TaskCategory` + `ExecutionLatencyMode` + compact badge labels |
| `src/utils/__tests__/fileTaskProfile.test.mjs` | Create | Unit tests mapping source/test/config/doc/lint files to HATR roles, tiers, and model caps |
| `src/utils/redBeforeFixPipeline.ts` | Create | Pure eligibility detector (`shouldActivateTwoStageTdd`), Stage-1/Stage-2 focused prompt builders, and `LockedTestGuard` (`checkLockedTestWriteViolation`) |
| `src/utils/__tests__/redBeforeFixPipeline.test.mjs` | Create | Unit tests for runner detection, static-HTML exclusion, locked-test write protection, and Stage-1 fallback |
| `src/store/useAppStore.ts` | Modify | Wire guard event emission, universal `planOrchestrator` waves + pruned context, per-file HATR `taskCategory`/`executionMode` dispatch, and 2-stage `Red-Before-Fix` loop |
| `src/components/agent/AgentChatTerminalPane.tsx` | Modify | Render `🛡️` Guard Interception cards (`×N` badge), per-file `FileTaskProfile` badges in plan cards, and `🔴 → 🟢` TDD milestone cards |

---

### Task 1 (Phase 1 — Pillar 3): Pure Guard Event Formatter & Coalescer

**Files:**
- Modify: `src/types/index.ts:470-615`
- Create: `src/utils/guardEvents.ts`
- Test: `src/utils/__tests__/guardEvents.test.mjs`

**Interfaces:**
- Produces:
  - `type AgentGuardKind = 'api_contract' | 'test_contract' | 'symptom_masking' | 'content_diff' | 'dependency_mutation' | 'elision_shrink' | 'read_only' | 'static_security' | 'locked_test'`
  - `interface AgentGuardEvent { kind: AgentGuardKind; title: string; filePath: string; detail: string; recoveryHint: string; occurrences: number; timestamp: number }`
  - `buildGuardInterceptionEvent(params: { kind: AgentGuardKind; filePath: string; rawReason: string; language: Language; now?: number }): AgentGuardEvent`
  - `upsertCoalescedGuardMessage(messages: AgentChatMessage[], event: AgentGuardEvent, planId?: string): AgentChatMessage[]`

- [ ] **Step 1: Write the failing test in `src/utils/__tests__/guardEvents.test.mjs`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
// Use the standard ts.transpileModule loader pattern from incentives.test.mjs
// Assert:
// 1. buildGuardInterceptionEvent({ kind: 'api_contract', filePath: 'src/format.ts', rawReason: 'Public signature of percent() changed from number to string', language: 'it' })
//    produces title containing 'API Contract Guard', filePath === 'src/format.ts', occurrences === 1, and localized IT recoveryHint.
// 2. buildGuardInterceptionEvent({ kind: 'content_diff', filePath: 'src/app.ts', rawReason: 'Unified diff header @@ detected', language: 'en' })
//    produces English title/hint.
// 3. Calling upsertCoalescedGuardMessage 3 times with the same (planId, kind: 'api_contract', filePath: 'src/format.ts')
//    keeps messages.length === 1 and increments messages[0].guardEvent.occurrences === 3, whereas a different filePath or kind appends a second message.
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/__tests__/guardEvents.test.mjs`
Expected: FAIL with `ENOENT: no such file or directory, open '.../src/utils/guardEvents.ts'`

- [ ] **Step 3: Add `AgentGuardKind`, `AgentGuardEvent`, and `AgentChatMessage.guardEvent?: AgentGuardEvent` & `guardPlanId?: string` in `src/types/index.ts`, then implement `src/utils/guardEvents.ts`**

Keep `AgentGuardEvent` 100% plain JSON. Coalesce in `upsertCoalescedGuardMessage` by matching `m.guardPlanId === planId && m.guardEvent?.kind === event.kind && m.guardEvent?.filePath === event.filePath`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx tsc --noEmit -p tsconfig.json && node --test src/utils/__tests__/guardEvents.test.mjs src/utils/__tests__/regexCompat.test.mjs`
Expected: PASS (all tests green, 0 TS errors)

---

### Task 2 (Phase 1 — Pillar 3): Wire Live Guard Cards in Store & Agent UI

**Files:**
- Modify: `src/store/useAppStore.ts:5340-5635`
- Modify: `src/components/agent/AgentChatTerminalPane.tsx:1010-1080`

**Interfaces:**
- Consumes: `buildGuardInterceptionEvent`, `upsertCoalescedGuardMessage`, `AgentGuardEvent` from Task 1.
- Produces: Live coalesced `🛡️` shield cards in `AgentChatTerminalPane.tsx` whenever any of the deterministic guards in `commitWriteToProject` blocks a bad LLM write.

- [ ] **Step 1: Emit coalesced guard events in `commitWriteToProject` (`src/store/useAppStore.ts`)**

Add helper `emitGuardInterception(kind: AgentGuardKind, filePath: string, rawReason: string)` inside `proceedAgentPlan` calling `upsertCoalescedGuardMessage(state.agentMessages, buildGuardInterceptionEvent({ kind, filePath, rawReason, language }), planId)` and invoke it at each guard block:
- `Read-Only Guard` → `'read_only'`
- `Truncated / Elision / Shrink Guard` → `'elision_shrink'`
- `Content Guard (Fix 3.41)` → `'content_diff'`
- `Test Contract Guard (Fix 3.42 / 3.50)` → `'test_contract'`
- `Dependency Guard (Fix 3.43)` → `'dependency_mutation'`
- `API Contract Guard (Fix 3.44)` → `'api_contract'`
- `Symptom Masking Guard (Fix 3.47)` → `'symptom_masking'`
- `Static Review Critical` → `'static_security'` (replacing the ad-hoc `reportedStaticReviewNotes` message so all guards share one clean UI).

- [ ] **Step 2: Render `msg.guardEvent` in `src/components/agent/AgentChatTerminalPane.tsx`**

When `msg.guardEvent` is present on an `agentMessages` item, render a distinct amber/cyan shield card (`border-amber-500/40 bg-amber-500/10`) with `<Shield className="h-3.5 w-3.5 text-amber-400" />`, `msg.guardEvent.title`, monospace `msg.guardEvent.filePath`, optional `×{msg.guardEvent.occurrences}` badge when `occurrences > 1`, concise `detail`, and `recoveryHint`.

- [ ] **Step 3: Verify typecheck, frontend suite, and VS Code extension bundle**

Run: `npx tsc --noEmit -p tsconfig.json && node --test src/utils/__tests__/*.test.mjs && (cd extension && npm run compile && npm test)`
Expected: PASS (0 TS errors, all frontend tests + 52/52 extension tests green)

---

### Task 3 (Phase 2 — Pillar 1): Universal DAG Plan Orchestrator & Surgical Context Pruner

**Files:**
- Modify: `src/types/index.ts:470-480`
- Create: `src/utils/planOrchestrator.ts`
- Test: `src/utils/__tests__/planOrchestrator.test.mjs`
- Modify: `src/store/useAppStore.ts:5955-6380`

**Interfaces:**
- Produces:
  - `AgentPlannedFileChange.dependsOn?: string[]` in `src/types/index.ts`
  - `shouldUseFileByFileOrchestration(params: { plannedWriteCount: number; isPdfAssemblyTask: boolean; planReadOnly: boolean }): boolean` (returns `true` for all `2 <= plannedWriteCount <= 20` when `!isPdfAssemblyTask && !planReadOnly`, regardless of stack or model size!)
  - `buildExecutionWaves<T extends { path: string; dependsOn?: string[] }>(targets: T[], maxWaveSize: number): T[][]`
  - `selectRelevantFilesForStep(params: { targetPath: string; targetContent?: string; allFiles: Array<{ path: string; action: string; currentContent?: string }>; explicitDependsOn?: string[]; maxRelatedChars?: number }): Array<{ path: string; action: string; currentContent?: string }>`

- [ ] **Step 1: Write the failing test in `src/utils/__tests__/planOrchestrator.test.mjs`**

Test cases:
1. `shouldUseFileByFileOrchestration` returns `true` for a 4-file Rust/TS backend plan even on a `14B` or `32B` model, and `false` for 0–1 files, `planReadOnly: true`, or `isPdfAssemblyTask: true`.
2. `buildExecutionWaves` orders `package.json` / `src/types.ts` in wave 0, independent modules (`src/a.ts`, `src/b.ts`) together in wave 1 (up to `maxWaveSize`), and `test/a.test.ts` (which `dependsOn: ['src/a.ts']`) in wave 2.
3. **Review Focus #2 (Cycle resilience):** `buildExecutionWaves` on cyclic `a.ts <-> b.ts` terminates cleanly, includes both files once, and orders by dependency rank + lexical tie-breaker.
4. **Review Focus #3 (Context pruning without losing contracts):** Given 10 project files totaling `24,000` chars, `selectRelevantFilesForStep` for `src/cart.ts` (which imports `./money` and `./types`) retains `src/money.ts`, `src/types.ts`, and `package.json`, drops unrelated `src/unrelated_cli.ts`, and cuts total context chars by `> 50%`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/__tests__/planOrchestrator.test.mjs`
Expected: FAIL (`ENOENT` on `src/utils/planOrchestrator.ts`)

- [ ] **Step 3: Implement `src/utils/planOrchestrator.ts` and wire into `proceedAgentPlan` (`src/store/useAppStore.ts`)**

In `useAppStore.ts`:
- Replace `useCascadeOnFirstPass` with `shouldUseFileByFileOrchestration({ plannedWriteCount: plannedWriteTargets.length, isPdfAssemblyTask, planReadOnly })`.
- Use `buildExecutionWaves(targetsForPass, maxParallelWave)` inside `runSequentialTargetPass`.
- Pass `selectRelevantFilesForStep({ targetPath: pf.path, targetContent: curTarget?.currentContent, allFiles: targetFiles, explicitDependsOn: pf.dependsOn })` as `relatedFiles` to `buildAgentSingleFilePrompt` instead of the unpruned `targetFiles` array!

- [ ] **Step 4: Run verification**

Run: `npx tsc --noEmit -p tsconfig.json && node --test src/utils/__tests__/planOrchestrator.test.mjs src/utils/__tests__/regexCompat.test.mjs && node --test src/utils/__tests__/*.test.mjs`
Expected: PASS

---

### Task 4 (Phase 3 — Pillar 2): Per-File `FileTaskProfile` & Heterogeneous HATR Dispatch

**Files:**
- Modify: `src/types/index.ts:470-485`
- Create: `src/utils/fileTaskProfile.ts`
- Test: `src/utils/__tests__/fileTaskProfile.test.mjs`
- Modify: `src/store/useAppStore.ts:4910-4960, 5785-5955, 6040-6175`
- Modify: `src/components/agent/AgentChatTerminalPane.tsx:1075-1155`

**Interfaces:**
- Produces:
  - `type FileTaskProfileKind = 'heavy_generation' | 'test_generation' | 'lint_check' | 'doc_metadata'`
  - `interface FileTaskProfileSpec { kind: FileTaskProfileKind; taskCategory: TaskCategory; executionMode: ExecutionLatencyMode; badgeIt: string; badgeEn: string; preferDeterministicCpuFirst: boolean }`
  - `classifyPlannedFileProfile(file: { path: string; action: string; summary?: string }, userPrompt?: string): FileTaskProfileSpec`
  - `annotatePlanFilesWithProfiles(files: AgentPlannedFileChange[], userPrompt?: string): AgentPlannedFileChange[]` (populates `file.taskProfileKind: FileTaskProfileKind`)

- [ ] **Step 1: Write the failing test in `src/utils/__tests__/fileTaskProfile.test.mjs`**

Assert:
1. `src/engine/router.ts` (`modify`) → `kind: 'heavy_generation'`, `taskCategory: 'coding'`, `executionMode: 'agentic'` (routes to Tier S/A or Tier B 14B offload).
2. `src/utils/__tests__/router.test.mjs` or `tests/integration.rs` → `kind: 'test_generation'`, `taskCategory: 'test_gen'`, `executionMode: 'interactive'` (routes to Tier B/C fast `1.5B–3.8B` models!).
3. `.eslintrc.json` or file summary `"run lint / format check"` → `kind: 'lint_check'`, `taskCategory: 'lint'`, `preferDeterministicCpuFirst: true`.
4. `README.md` / `docs/guide.md` → `kind: 'doc_metadata'`, `taskCategory: 'analysis'`, `executionMode: 'interactive'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/__tests__/fileTaskProfile.test.mjs`
Expected: FAIL (`ENOENT` on `src/utils/fileTaskProfile.ts`)

- [ ] **Step 3: Implement `src/utils/fileTaskProfile.ts`, wire per-file `taskCategory` + `executionMode` into `runExecutionModel` (`src/store/useAppStore.ts`), and render profile badges in `AgentChatTerminalPane.tsx`**

- In `sendAgentPrompt`, call `annotatePlanFilesWithProfiles(parsedPlan.files, planningRequest)` before storing `planObj`.
- Extend `runExecutionModel` to accept optional `stepTaskCategory?: TaskCategory` and `stepExecutionMode?: ExecutionLatencyMode` so `buildTargetStepInput` / `runSequentialTargetPass` dispatches `src/foo.ts` with `('coding', 'agentic')` (Tier S/A/14B) and `test/foo.test.ts` with `('test_gen', 'interactive')` (Tier B/C `1.5B–3.8B`) within the **same** plan!
- Fast-path for `preferDeterministicCpuFirst`: when `profile.kind === 'lint_check'` on an existing file (`pf.action === 'modify'`), run `runParallelCpuValidation([pf.path])` first — if `cpuRes.success` with `0` issues, mark the step done immediately (`0` LLM tokens) and only invoke the Tier C `lint` model if issues exist.
- In `AgentChatTerminalPane.tsx`, display each planned file list row inside `msg.plan` with its compact role pill (`Heavy · Tier A/S`, `TestGen · Tier B/C`, `Lint · CPU/Tier C`, `Doc · Fast`).

- [ ] **Step 4: Run verification**

Run: `npx tsc --noEmit -p tsconfig.json && node --test src/utils/__tests__/*.test.mjs`
Expected: PASS

---

### Task 5 (Phase 4 — Pillar 4): Pure Two-Stage Locked-Test `Red-Before-Fix` Engine

**Files:**
- Modify: `src/types/index.ts:560-615`
- Create: `src/utils/redBeforeFixPipeline.ts`
- Test: `src/utils/__tests__/redBeforeFixPipeline.test.mjs`

**Interfaces:**
- Produces:
  - `interface AgentTddMilestone { stage: 'generating_red_test' | 'red_confirmed' | 'green_verified' | 'fallback_standard'; testFilePath: string; summary: string; timestamp: number }`
  - `shouldActivateTwoStageTdd(params: { userRequest: string; planReadOnly: boolean; isPdfAssemblyTask: boolean; existingFilePaths: string[]; packageJsonContent?: string | null }): boolean`
  - `deriveRegressionTestTargetPath(params: { plannedFiles: Array<{ path: string; action: string }>; existingFilePaths: string[] }): string | null`
  - `checkLockedTestWriteViolation(filePath: string, lockedTestPaths: ReadonlySet<string>): string | null`
  - `buildStageOneRedTestPrompt(params: { userRequest: string; testFilePath: string; existingTestContent?: string; sourceFiles: Array<{ path: string; currentContent?: string }>; previousStageError?: string; language: Language }): string`

- [ ] **Step 1: Write the failing test in `src/utils/__tests__/redBeforeFixPipeline.test.mjs`**

Test cases:
1. `shouldActivateTwoStageTdd` returns `true` for a bug-fix request on an existing TS/Node repo (`package.json` with `"test": "tsc && node --test"`) or Rust crate (`Cargo.toml`) or Python repo (`tests/test_app.py`), and `false` for feature/greenfield/read-only prompts.
2. **Review Focus #4 (No test runner exclusion):** `shouldActivateTwoStageTdd` returns `false` when `package.json` has npm's default `"Error: no test specified"` or on a pure static HTML/CSS folder without tests.
3. `deriveRegressionTestTargetPath` reuses a planned test file if present, otherwise maps `src/split.ts` + existing `test/split.test.ts` → `test/split.test.ts` (matching the repo's real test directory & extension!).
4. **Review Focus #5 (Locked Test Guard):** `checkLockedTestWriteViolation('test/split.test.ts', new Set(['test/split.test.ts']))` returns a non-null blocking reason, while `'src/split.ts'` returns `null`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/__tests__/redBeforeFixPipeline.test.mjs`
Expected: FAIL (`ENOENT` on `src/utils/redBeforeFixPipeline.ts`)

- [ ] **Step 3: Add `AgentTddMilestone` & `AgentChatMessage.tddMilestone?: AgentTddMilestone` in `src/types/index.ts`, then implement `src/utils/redBeforeFixPipeline.ts`**

Ensure `checkLockedTestWriteViolation` normalizes Windows/POSIX slashes (`\` → `/`) and leading `./`.

- [ ] **Step 4: Run verification**

Run: `npx tsc --noEmit -p tsconfig.json && node --test src/utils/__tests__/redBeforeFixPipeline.test.mjs src/utils/__tests__/regexCompat.test.mjs`
Expected: PASS

---

### Task 6 (Phase 4 — Pillar 4): Integrate Two-Stage `Red-Before-Fix` Loop & `🔴 → 🟢` UI Milestones + Full Green Gate

**Files:**
- Modify: `src/store/useAppStore.ts:5340-5375, 6280-6340, 7670-7765`
- Modify: `src/components/agent/AgentChatTerminalPane.tsx:1015-1085`

**Interfaces:**
- Consumes: `shouldActivateTwoStageTdd`, `deriveRegressionTestTargetPath`, `checkLockedTestWriteViolation`, `buildStageOneRedTestPrompt`, `AgentTddMilestone` from Task 5; `emitGuardInterception('locked_test', ...)` from Task 1–2; `classifyPlannedFileProfile` (`'test_generation'`) from Task 4.

- [ ] **Step 1: Enforce `lockedTestPaths` in `commitWriteToProject` and run Stage 1 (`🔴`) before the source-fix loop in `proceedAgentPlan` (`src/store/useAppStore.ts`)**

1. In `commitWriteToProject`: when `lockedTestPaths.size > 0`, call `checkLockedTestWriteViolation(filePath, lockedTestPaths)`. If non-null, emit `emitGuardInterception('locked_test', filePath, violation)`, set `patchErrorThisPass`, and return `false` without touching disk!
2. Before the main source-fix `attempt` loop in `proceedAgentPlan`, when `shouldActivateTwoStageTdd(...)` is `true`:
   - Emit milestone `'generating_red_test'` (`🔴 Generazione test di regressione...`).
   - Up to `MAX_RED_STAGE_ATTEMPTS = 2`, run `runExecutionModel` with `stepTaskCategory: 'test_gen'` on `buildStageOneRedTestPrompt(...)`, commit *only* `testTargetPath` (blocking any premature source write), and run `runParallelCpuValidation([testTargetPath])`:
     - Notice: because the source files are still **untouched (pre-fix)**, if `cpuCheck` fails specifically in tool `'project-tests'` (while TS/syntax compile passed!), the bug is **reproduced RED on pre-fix code**!
     - Add `testTargetPath` to `lockedTestPaths`, remove `testTargetPath` from `plannedWriteTargets` so Stage 2 focuses 100% on the source fix, mark `preVerifiedRedBeforeFix = true` (skipping redundant post-hoc overlay re-run in 3.49!), and emit milestone `'red_confirmed'` (`🔴 Test su codice pre-fix: FALLITO (come previsto). Bug confermato — test congelato in sola lettura.`).
     - If Stage 1 does not achieve a clean RED test in 2 tries, restore `testTargetPath` to baseline and degrade gracefully (`'fallback_standard'`) to the existing loop + 3.48/3.49 gate.
3. When the main loop passes verification (`!lastCommandFailed && !pendingVerificationError`) with `preVerifiedRedBeforeFix === true`, emit milestone `'green_verified'` (`🟢 Fix applicato e riesecuzione test: SUPERATO.`).

- [ ] **Step 2: Render `msg.tddMilestone` cards in `src/components/agent/AgentChatTerminalPane.tsx`**

Render crisp milestone banners:
- `'generating_red_test'` / `'red_confirmed'`: rose-tinted badge (`🔴`) showing the confirmed failing test path and `"Test locked read-only / Test congelato"`.
- `'green_verified'`: emerald badge (`🟢`) showing `"Regression test & full suite PASSED / Fix verificato"`.

- [ ] **Step 3: Run the complete Syndicate AI Green Gate**

Run:
```bash
(cd core && cargo test --lib && cargo build) && \
(cd src-tauri && cargo check --message-format short && cargo test) && \
npx tsc --noEmit -p tsconfig.json && \
node --test src/utils/__tests__/*.test.mjs && \
node --check server/index.js && \
node server/test-task-routing.mjs && \
node server/test-swarm-and-auth.mjs && \
node server/test-dynamic-swarm.mjs && \
(cd extension && npm run compile && npm test)
```
Expected: All suites PASS with `0` warnings in `src-tauri`, `0` TS errors, `0` lookbehind regexes, and all new unit tests green.
