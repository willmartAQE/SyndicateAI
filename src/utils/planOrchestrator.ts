/**
 * Fase 2 (Pilastro 1) — Orchestrazione Rigida DAG ("Plan & Execute") & Contesto Chirurgico.
 *
 * 1) Attiva l'esecuzione file-per-file per TUTTI i piani multi-file (2..20 file) su qualunque
 *    stack (TS, Rust, Python, Go, Web) e qualunque taglia di modello, evitando il crollo di
 *    contesto dei prompt monolitici.
 * 2) Costruisce onde DAG topologiche (`buildExecutionWaves`) rispettando sia `dependsOn`
 *    espliciti sia la stratificazione architetturale (manifest -> contratti/tipi -> moduli -> test),
 *    rompendo eventuali cicli in modo deterministico.
 * 3) Pota il contesto `relatedFiles` per ogni singolo step (`selectRelevantFilesForStep`),
 *    trattenendo solo import diretti, dipendenze esplicite, file compagni (`foo` <-> `foo.test`)
 *    e contratti/manifest entro un budget compatto di caratteri (riduzione 35%-60% prompt-eval).
 */

export function normalizePlanPath(rawPath: string): string {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function isTestLikePath(normPath: string): boolean {
  const lower = normPath.toLowerCase();
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(lower) ||
    /\.(?:test|spec)\.[a-z0-9]+$/.test(lower) ||
    /(?:^|\/)test_[^/]+\.py$/.test(lower)
  );
}

/**
 * Ordine universale di stratificazione architetturale:
 * 0: Manifest / Config / Outline (`package.json`, `Cargo.toml`, `tsconfig.json`, ...)
 * 1: Contratti / Tipi / Modelli core / Backend (`types.ts`, `models.ts`, `lib.rs`, `*.rs`, `*.py`, `*.go`)
 * 2: Markup / Template / Layout (`*.html`, `layout.tsx`, `components/*`)
 * 3: Moduli applicativi JS/TS/JSX/TSX/MD (non di test)
 * 4: Stili CSS / SCSS
 * 5: File di test (`*.test.*`, `tests/*`) e altro — sempre dopo i sorgenti cosi' vedono le firme reali
 */
export function cascadeFileOrderRank(filePath: string): number {
  const norm = normalizePlanPath(filePath);
  const lower = norm.toLowerCase();

  if (
    /(?:^|\/)(?:requirements\.txt|package\.json|tsconfig\.json|next\.config\.[cm]?[jt]s|tailwind\.config\.[cm]?[jt]s|composer\.json|pyproject\.toml|cargo\.toml|go\.mod|outline\.md|readme\.md)$/i.test(
      lower
    )
  ) {
    return 0;
  }

  if (isTestLikePath(lower)) {
    return 5;
  }

  if (
    /(?:^|\/)(?:types|models|schema|contracts|interfaces|constants)\.[cm]?[jt]sx?$/i.test(
      lower
    ) ||
    /\.(?:py|rs|go)$/.test(lower) ||
    /(?:^|\/)(?:app\/api\/|src\/app\/api\/|pages\/api\/|src\/datahub\/|datahub\/|src\/adapters\/|adapters\/|src\/lib\/|lib\/|server\.[jt]s|backend\.[jt]s)/.test(
      lower
    )
  ) {
    return 1;
  }

  if (
    /\.(?:html?|php|phtml)$/.test(lower) ||
    /(?:^|\/)(?:components\/|(?:src\/)?app\/layout\.tsx$)/.test(lower)
  ) {
    return 2;
  }

  if (/\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|md)$/.test(lower)) {
    return 3;
  }

  if (/\.(?:css|scss)$/.test(lower)) {
    return 4;
  }

  return 5;
}

export function shouldUseFileByFileOrchestration(params: {
  plannedWriteCount: number;
  isPdfAssemblyTask: boolean;
  planReadOnly: boolean;
}): boolean {
  if (params.planReadOnly || params.isPdfAssemblyTask) {
    return false;
  }
  return params.plannedWriteCount >= 2 && params.plannedWriteCount <= 20;
}

export function buildExecutionWaves<T extends { path: string; dependsOn?: string[] }>(
  targets: T[],
  maxWaveSize = 1
): T[][] {
  if (targets.length === 0) return [];
  const safeWaveCap = Math.max(1, Math.floor(maxWaveSize) || 1);

  const byNormPath = new Map<string, T>();
  for (const t of targets) {
    const key = normalizePlanPath(t.path);
    if (!byNormPath.has(key)) {
      byNormPath.set(key, t);
    }
  }

  const remaining = new Set<string>(byNormPath.keys());
  const completed = new Set<string>();
  const waves: T[][] = [];

  const comparePaths = (a: string, b: string): number => {
    const rankDiff = cascadeFileOrderRank(a) - cascadeFileOrderRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.localeCompare(b);
  };

  while (remaining.size > 0) {
    const readyKeys: string[] = [];
    for (const key of remaining) {
      const item = byNormPath.get(key)!;
      const deps = Array.isArray(item.dependsOn) ? item.dependsOn : [];
      const blocked = deps.some((rawDep) => {
        const depKey = normalizePlanPath(rawDep);
        return depKey !== key && byNormPath.has(depKey) && !completed.has(depKey);
      });
      if (!blocked) {
        readyKeys.push(key);
      }
    }

    if (readyKeys.length === 0) {
      // Ciclo di dipendenze nel JSON del modello: sblocca deterministicamente il nodo a rango minimo
      const fallbackOrder = Array.from(remaining).sort(comparePaths);
      const picked = fallbackOrder[0];
      remaining.delete(picked);
      completed.add(picked);
      waves.push([byNormPath.get(picked)!]);
      continue;
    }

    readyKeys.sort(comparePaths);
    const minRank = cascadeFileOrderRank(readyKeys[0]);
    const sameRankReady = readyKeys.filter((k) => cascadeFileOrderRank(k) === minRank);
    // I manifest (rank 0) e i contratti base (rank 1) se singoli chiudono la propria onda prima dei consumer;
    // file indipendenti dello stesso rango >= 1 possono viaggiare in parallelo fino a `safeWaveCap`.
    const capForRank = minRank === 0 ? 1 : safeWaveCap;
    const waveKeys = sameRankReady.slice(0, capForRank);

    const waveItems: T[] = [];
    for (const wk of waveKeys) {
      remaining.delete(wk);
      completed.add(wk);
      waveItems.push(byNormPath.get(wk)!);
    }
    waves.push(waveItems);
  }

  return waves;
}

function stripKnownTestAffixes(baseNameNoExt: string): string {
  return baseNameNoExt
    .replace(/\.(?:test|spec|regression)$/i, '')
    .replace(/\.(?:test|spec)$/i, '')
    .replace(/^test_/i, '');
}

function extractBaseStem(normPath: string): string {
  const fileName = normPath.split('/').pop() || normPath;
  const noExt = fileName.replace(/\.[a-z0-9]+$/i, '');
  return stripKnownTestAffixes(noExt).toLowerCase();
}

function extractImportedSpecifiers(sourceCode: string | undefined): string[] {
  if (!sourceCode) return [];
  const specs: string[] = [];
  const importFromRe = /(?:from|import)\s+['"]([^'"]+)['"]/g;
  const requireRe = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  const rustUseModRe = /\b(?:use|mod)\s+(?:crate::|super::)?([A-Za-z_][A-Za-z0-9_]*)/g;
  const pyFromImportRe = /^\s*(?:from|import)\s+([A-Za-z_][A-Za-z0-9_.]*)/gm;

  for (const m of sourceCode.matchAll(importFromRe)) specs.push(m[1]);
  for (const m of sourceCode.matchAll(requireRe)) specs.push(m[1]);
  for (const m of sourceCode.matchAll(rustUseModRe)) specs.push(m[1]);
  for (const m of sourceCode.matchAll(pyFromImportRe)) specs.push(m[1]);
  return specs;
}

function candidateMatchesSpecifier(
  targetDir: string,
  candidateNormPath: string,
  specifier: string
): boolean {
  const cleanSpec = specifier.trim();
  if (!cleanSpec) return false;

  if (cleanSpec.startsWith('.')) {
    const baseParts = targetDir ? targetDir.split('/').filter(Boolean) : [];
    for (const seg of cleanSpec.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') baseParts.pop();
      else baseParts.push(seg);
    }
    const resolvedNoExt = baseParts.join('/').replace(/\.[a-z0-9]+$/i, '').toLowerCase();
    const candNoExt = candidateNormPath.replace(/\.[a-z0-9]+$/i, '').toLowerCase();
    return (
      candNoExt === resolvedNoExt ||
      candNoExt === `${resolvedNoExt}/index` ||
      candNoExt === `${resolvedNoExt}/mod`
    );
  }

  const lastToken = cleanSpec
    .split(/[/.:]/)
    .filter(Boolean)
    .pop()
    ?.toLowerCase();
  if (!lastToken || lastToken.length < 2) return false;
  const candStem = extractBaseStem(candidateNormPath);
  return candStem === lastToken;
}

export interface RelatedFileEntry {
  path: string;
  action: string;
  currentContent?: string;
}

export function selectRelevantFilesForStep(params: {
  targetPath: string;
  targetContent?: string;
  allFiles: RelatedFileEntry[];
  explicitDependsOn?: string[];
  maxRelatedChars?: number;
  maxFiles?: number;
}): RelatedFileEntry[] {
  const targetNorm = normalizePlanPath(params.targetPath);
  const targetDir = targetNorm.includes('/')
    ? targetNorm.slice(0, targetNorm.lastIndexOf('/'))
    : '';
  const targetStem = extractBaseStem(targetNorm);
  const explicitSet = new Set(
    (params.explicitDependsOn || []).map((d) => normalizePlanPath(d))
  );
  const importSpecs = extractImportedSpecifiers(params.targetContent);
  const maxChars = Math.max(1200, params.maxRelatedChars ?? 7500);
  const maxFiles = Math.max(1, params.maxFiles ?? 4);

  const scored: Array<{ entry: RelatedFileEntry; score: number; norm: string }> = [];

  for (const entry of params.allFiles) {
    const norm = normalizePlanPath(entry.path);
    if (!norm || norm === targetNorm || typeof entry.currentContent !== 'string') {
      continue;
    }

    let score = 0;
    if (explicitSet.has(norm)) {
      score += 100;
    }
    if (importSpecs.some((sp) => candidateMatchesSpecifier(targetDir, norm, sp))) {
      score += 85;
    }
    const candStem = extractBaseStem(norm);
    if (candStem && candStem === targetStem) {
      score += 75;
    }
    const lower = norm.toLowerCase();
    if (
      /(?:^|\/)(?:types|models|schema|contracts|interfaces)\.[cm]?[jt]sx?$/i.test(lower) ||
      /(?:^|\/)lib\.rs$/i.test(lower)
    ) {
      score += 45;
    }
    if (
      /(?:^|\/)(?:package\.json|cargo\.toml|pyproject\.toml|tsconfig\.json|go\.mod)$/i.test(lower)
    ) {
      score += 35;
    }
    // Un altro file modificato/creato nello stesso piano (ma non reference generico) ha priorita' moderata
    if (entry.action === 'create' || entry.action === 'modify') {
      score += 15;
    }

    if (score > 0) {
      scored.push({ entry, score, norm });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.norm.localeCompare(b.norm));

  const picked: RelatedFileEntry[] = [];
  let usedChars = 0;

  for (const item of scored) {
    if (picked.length >= maxFiles) break;
    const content = item.entry.currentContent || '';
    if (usedChars >= maxChars) break;
    const remaining = maxChars - usedChars;
    if (content.length <= remaining) {
      picked.push(item.entry);
      usedChars += content.length;
    } else if (remaining >= 600) {
      picked.push({
        ...item.entry,
        currentContent: `${content.slice(0, remaining)}\n... [pruned for step focus]`,
      });
      usedChars += remaining;
    }
  }

  return picked;
}
