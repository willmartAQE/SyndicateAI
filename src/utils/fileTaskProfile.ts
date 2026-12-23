import type { AgentPlannedFileChange, FileTaskProfileKind } from '../types';
import { isTestFilePath } from './agentActions';
import type { ExecutionLatencyMode } from './nodeCapability';
import type { TaskCategory } from './preRouter';

/**
 * Fase 3 (Pilastro 2) — Per-File Hardware-Aware `FileTaskProfile` Routing.
 *
 * Classifica ogni singolo file del piano in un profilo esplicito di esecuzione,
 * permettendo allo stesso piano multi-file di smistare:
 * - `heavy_generation` -> Tier S/A o offload VRAM+RAM 14B (`coding` + `agentic`)
 * - `test_generation`  -> Tier B/C con modelli compatti veloci 1.5B-3.8B (`test_gen` + `interactive`)
 * - `lint_check`       -> fast-path CPU deterministico a 0 token LLM, con fallback Tier C `<1.5B` (`lint` + `interactive`)
 * - `doc_metadata`     -> generazione rapida documentazione/metadati (`analysis` + `interactive`)
 */

export interface FileTaskProfileSpec {
  kind: FileTaskProfileKind;
  taskCategory: TaskCategory;
  executionMode: ExecutionLatencyMode;
  badgeIt: string;
  badgeEn: string;
  preferDeterministicCpuFirst: boolean;
}

const PROFILE_META: Readonly<Record<FileTaskProfileKind, FileTaskProfileSpec>> = Object.freeze({
  heavy_generation: {
    kind: 'heavy_generation',
    taskCategory: 'coding',
    executionMode: 'agentic',
    badgeIt: 'Heavy · Tier A/S',
    badgeEn: 'Heavy · Tier A/S',
    preferDeterministicCpuFirst: false,
  },
  test_generation: {
    kind: 'test_generation',
    taskCategory: 'test_gen',
    executionMode: 'interactive',
    badgeIt: 'TestGen · Tier B/C',
    badgeEn: 'TestGen · Tier B/C',
    preferDeterministicCpuFirst: false,
  },
  lint_check: {
    kind: 'lint_check',
    taskCategory: 'lint',
    executionMode: 'interactive',
    badgeIt: 'Lint · CPU/Tier C',
    badgeEn: 'Lint · CPU/Tier C',
    preferDeterministicCpuFirst: true,
  },
  doc_metadata: {
    kind: 'doc_metadata',
    taskCategory: 'analysis',
    executionMode: 'interactive',
    badgeIt: 'Doc · Fast',
    badgeEn: 'Doc · Fast',
    preferDeterministicCpuFirst: false,
  },
});

const LINT_CONFIG_PATH_RE =
  /(?:^|\/)(?:\.eslintrc(?:\.[a-z0-9]+)?|eslint\.config\.[cm]?[jt]s|\.prettierrc(?:\.[a-z0-9]+)?|biome\.json|ruff\.toml|\.flake8|rustfmt\.toml|clippy\.toml)$/i;

const LINT_ONLY_SUMMARY_RE =
  /\b(?:lint(?:ing)?|eslint|prettier|clippy|ruff|flake8|format\s+check|syntax\s+format\s+check)\b/i;

const MUTATION_EXCLUSION_RE =
  /\b(?:fix|adjust|add|update|configure|change|enable|disable|remove|rename|implement|refactor|feature|endpoint|algorithm|modifica|correggi|aggiungi|aggiorna|configura|rimuovi|rinomina|implementa|rifattorizza)\b/i;

const DOC_FILE_PATH_RE =
  /(?:^|\/)(?:readme|changelog|contributing|license|outline|notes)(?:\.[a-z0-9]+)?$|\.(?:md|mdx|txt|rst)$/i;

export function getFileTaskProfileMeta(kind: FileTaskProfileKind | undefined): FileTaskProfileSpec {
  return PROFILE_META[kind || 'heavy_generation'] || PROFILE_META.heavy_generation;
}

export function classifyPlannedFileProfile(
  file: { path: string; action: string; summary?: string },
  userPrompt = ''
): FileTaskProfileSpec {
  const normPath = String(file.path || '')
    .trim()
    .replace(/\\/g, '/');
  const summary = String(file.summary || '').trim();
  const combinedHint = `${summary} ${userPrompt}`.trim();

  if (isTestFilePath(normPath)) {
    return PROFILE_META.test_generation;
  }

  if (LINT_CONFIG_PATH_RE.test(normPath)) {
    return {
      ...PROFILE_META.lint_check,
      preferDeterministicCpuFirst: false,
    };
  }

  if (LINT_ONLY_SUMMARY_RE.test(summary) && !MUTATION_EXCLUSION_RE.test(combinedHint)) {
    return PROFILE_META.lint_check;
  }

  if (DOC_FILE_PATH_RE.test(normPath)) {
    return PROFILE_META.doc_metadata;
  }

  return PROFILE_META.heavy_generation;
}

export function annotatePlanFilesWithProfiles(
  files: AgentPlannedFileChange[],
  userPrompt = ''
): AgentPlannedFileChange[] {
  return files.map((file) => {
    const spec = classifyPlannedFileProfile(file, userPrompt);
    return {
      ...file,
      taskProfileKind: spec.kind,
    };
  });
}
