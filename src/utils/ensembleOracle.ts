import type { NodeTier, RoutingMode } from '../types';
import {
  applySurgicalEdits,
  detectElidedOrPlaceholderContent,
  detectInvalidAgentFileContent,
  detectPublicApiSignatureMutation,
  detectSymptomMaskingInBugFix,
  detectTestContractViolation,
  detectUnrequestedDependencyAddition,
  isBugFixRequest,
  isTestFilePath,
  parseAgentToolActions,
  reviewStaticContent,
} from './agentActions';
import { scoreModelForTask } from './modelAvailability';
import { extractModelParamBillions } from './nodeCapability';
import type { TaskCategory } from './preRouter';

export interface EnsembleProposerSlot {
  slotIndex: number;
  temperature: number;
  diversityHint: string;
}

export interface EnsembleProposalInput {
  proposerId: string;
  jobId?: string;
  workerNodeId: string;
  workerName: string;
  workerTier?: NodeTier;
  model: string;
  temperature: number;
  rawResponse: string;
}

export interface BaselineFileSnapshot {
  existed: boolean;
  content: string;
}

export interface EvaluatedEnsembleCandidate {
  proposerId: string;
  jobId?: string;
  workerNodeId: string;
  workerName: string;
  workerTier?: NodeTier;
  model: string;
  temperature: number;
  summaryText: string;
  proposedFiles: Map<string, string>;
  touchedPaths: string[];
  addedTestFile: boolean;
  passedStaticGuards: boolean;
  passedOracle: boolean;
  deduplicated: boolean;
  modelScore: number;
  issues: string[];
}

export interface EnsembleOracleVerificationResult {
  passed: boolean;
  issues: string[];
}

export interface EnsembleVerifierSynthesisResult {
  jobId?: string;
  model: string;
  workerName?: string;
  workerNodeId?: string;
  workerTier?: NodeTier;
  rawResponse: string;
}

export interface EvaluateEnsembleCandidatesParams {
  userRequest: string;
  taskCategory: TaskCategory;
  plannedPaths: string[];
  baselineFiles: Map<string, BaselineFileSnapshot>;
  proposals: EnsembleProposalInput[];
  language?: 'it' | 'en';
  writeWorkspaceFile: (filePath: string, content: string) => Promise<void>;
  deleteWorkspaceFile: (filePath: string) => Promise<void>;
  readWorkspaceFile: (filePath: string) => Promise<string>;
  verifyWorkspace: (touchedPaths: string[]) => Promise<EnsembleOracleVerificationResult>;
  synthesizeGreenCandidates?: (
    winner: EvaluatedEnsembleCandidate,
    allGreen: EvaluatedEnsembleCandidate[]
  ) => Promise<EnsembleVerifierSynthesisResult | null>;
}

export interface EvaluateEnsembleCandidatesOutcome {
  winner: EvaluatedEnsembleCandidate | null;
  bestFallback: EvaluatedEnsembleCandidate | null;
  candidates: EvaluatedEnsembleCandidate[];
  evaluatedCount: number;
  greenCount: number;
  deduplicatedCount: number;
  verifierApplied: boolean;
  verifierRejected: boolean;
}

const DIVERSITY_HINTS_EN = [
  'PROPOSER ANGLE A (SURGICAL): Apply the minimal, most direct root-cause fix while preserving all contracts.',
  'PROPOSER ANGLE B (EDGE-CASE & INVARIANTS): Verify boundary values, sign/zero/empty cases, and ship clean unit/regression coverage.',
  'PROPOSER ANGLE C (CLEAN DATAFLOW): Re-check types, imports, and intermediate invariants step by step before emitting complete blocks.',
];

const DIVERSITY_HINTS_IT = [
  'ANGOLO PROPOSER A (CHIRURGICO): Applica la correzione minima e diretta sulla causa radice preservando tutti i contratti.',
  'ANGOLO PROPOSER B (CASI LIMITE E INVARIANTI): Verifica valori di bordo, segni/zero/vuoto e includi copertura pulita nei test.',
  'ANGOLO PROPOSER C (DATAFLOW PULITO): Ricontrolla tipi, import e invarianti intermedie passo-passo prima di emettere i blocchi.',
];

/**
 * Costruisce la schedulazione di N proposer (2..4) con temperature scalate e hint di diversità
 * così che anche più nodi Tier B/C con modelli piccoli esplorino traiettorie indipendenti (HATR Pillar D, §3.3).
 */
export function buildEnsembleProposerSchedule(params: {
  baseTemperature: number;
  proposerCount: number;
  language?: 'it' | 'en';
}): EnsembleProposerSlot[] {
  const count = Math.max(1, Math.min(4, Math.round(params.proposerCount)));
  const base = Math.max(0.05, Math.min(0.45, Number(params.baseTemperature) || 0.12));
  const deltas = [0, 0.14, 0.26, 0.34];
  const hints = params.language === 'en' ? DIVERSITY_HINTS_EN : DIVERSITY_HINTS_IT;
  const slots: EnsembleProposerSlot[] = [];

  for (let i = 0; i < count; i += 1) {
    const temp = Number(Math.min(0.55, base + (deltas[i] ?? 0.3)).toFixed(2));
    slots.push({
      slotIndex: i,
      temperature: temp,
      diversityHint: hints[i % hints.length],
    });
  }
  return slots;
}

/**
 * Decide quando attivare il Mixture-of-Agents con oracolo deterministico in Agent Mode (HATR §3.3):
 * richiede >= 2 slot proposer disponibili e un task di codice/verifica (mai piani read-only o prosa).
 */
export function shouldActivateAgentEnsemble(params: {
  planReadOnly: boolean;
  taskCategory: TaskCategory;
  availableProposers: number;
  routingMode: RoutingMode | string;
  deepLoopLevel: 'off' | 'eco' | 'pro' | string;
  attempt: number;
  selectedModel: string;
  userRequest?: string;
}): boolean {
  if (params.planReadOnly) return false;
  if (params.availableProposers < 2) return false;
  if (
    params.taskCategory === 'book_document' ||
    params.taskCategory === 'conversation' ||
    params.taskCategory === 'greeting'
  ) {
    return false;
  }

  // Esplicito Swarm Mode: usa sempre la rete per amplificare tramite ensemble + oracolo
  if (params.routingMode === 'swarm') return true;

  // Retry/repair dopo un errore di compilazione o test: più candidati indipendenti accelerano la convergenza
  if (params.attempt >= 1) return true;

  // Primo tentativo in Auto/Network: attiva l'ensemble quando Deep Loop è attivo e il modello è compatto/medio
  // (<= 8.5B) oppure la richiesta è un bug-fix verificabile dalla test suite.
  if (params.deepLoopLevel !== 'off') {
    const modelB = extractModelParamBillions(params.selectedModel);
    if (modelB <= 8.5 || (params.userRequest && isBugFixRequest(params.userRequest))) {
      return true;
    }
  }
  return false;
}

function buildProposedFilesSignature(files: Map<string, string>): string {
  return Array.from(files.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([filePath, content]) => `${filePath}::${content.replace(/\r\n/g, '\n').trim()}`)
    .join('\n@@FILE@@\n');
}

async function extractAndStaticCheckCandidate(params: {
  proposal: EnsembleProposalInput;
  plannedPaths: string[];
  baselineFiles: Map<string, BaselineFileSnapshot>;
  readWorkspaceFile: (filePath: string) => Promise<string>;
  userRequest: string;
  taskCategory: TaskCategory;
}): Promise<{
  proposedFiles: Map<string, string>;
  summaryText: string;
  issues: string[];
}> {
  const {
    proposal,
    plannedPaths,
    baselineFiles,
    readWorkspaceFile,
    userRequest,
  } = params;
  const issues: string[] = [];
  const proposedFiles = new Map<string, string>();

  if (!proposal.rawResponse || !proposal.rawResponse.trim()) {
    return {
      proposedFiles,
      summaryText: '',
      issues: ['Empty response from proposer'],
    };
  }

  const parsed = parseAgentToolActions(proposal.rawResponse, plannedPaths);
  const getBaseline = async (filePath: string): Promise<BaselineFileSnapshot> => {
    const cached = baselineFiles.get(filePath);
    if (cached) return cached;
    try {
      const existing = await readWorkspaceFile(filePath);
      const snap = { existed: true, content: existing ?? '' };
      baselineFiles.set(filePath, snap);
      return snap;
    } catch {
      const snap = { existed: false, content: '' };
      baselineFiles.set(filePath, snap);
      return snap;
    }
  };

  for (const action of parsed.actions) {
    if (action.type !== 'write_file' && action.type !== 'edit_file') {
      continue;
    }
    const baseSnap = await getBaseline(action.path);
    const currentBase = proposedFiles.get(action.path) ?? baseSnap.content;

    let nextContent = '';
    if (action.type === 'write_file') {
      if (action.unclosed && baseSnap.existed && baseSnap.content.length > 200) {
        issues.push(`[${action.path}] Truncated <<<SYND_WRITE>>> block`);
        continue;
      }
      if (
        baseSnap.existed &&
        baseSnap.content.length > 800 &&
        action.content.length < baseSnap.content.length * 0.45
      ) {
        issues.push(`[${action.path}] Destructive shrink (>55% removed)`);
        continue;
      }
      nextContent = action.content;
    } else {
      const patchRes = applySurgicalEdits(currentBase, action.edits);
      if (!patchRes.ok) {
        issues.push(
          `[${action.path}] Surgical <<<SYND_EDIT>>> failed (${patchRes.unmatchedSearches[0] || 'unmatched SEARCH'})`
        );
        continue;
      }
      nextContent = patchRes.nextContent;
    }

    const elision = detectElidedOrPlaceholderContent(nextContent);
    if (elision) {
      issues.push(`[${action.path}] Elision placeholder: ${elision}`);
      continue;
    }

    const invalidContent = detectInvalidAgentFileContent(action.path, nextContent);
    if (invalidContent) {
      issues.push(`[${action.path}] Invalid content: ${invalidContent}`);
      continue;
    }

    if ((baseSnap.existed && baseSnap.content) || (!baseSnap.existed && isTestFilePath(action.path))) {
      const contractViolation = detectTestContractViolation(
        action.path,
        baseSnap.content,
        nextContent
      );
      if (contractViolation) {
        issues.push(`[${action.path}] Test Contract Guard: ${contractViolation}`);
        continue;
      }
    }

    if (baseSnap.existed && baseSnap.content) {
      const depViolation = detectUnrequestedDependencyAddition(
        action.path,
        baseSnap.content,
        nextContent,
        userRequest
      );
      if (depViolation) {
        issues.push(`[${action.path}] Dependency Guard: ${depViolation}`);
        continue;
      }

      const apiViolation = detectPublicApiSignatureMutation(
        action.path,
        baseSnap.content,
        nextContent,
        userRequest
      );
      if (apiViolation) {
        issues.push(`[${action.path}] API Contract Guard: ${apiViolation}`);
        continue;
      }

      const maskingViolation = detectSymptomMaskingInBugFix(
        action.path,
        baseSnap.content,
        nextContent,
        userRequest
      );
      if (maskingViolation) {
        issues.push(`[${action.path}] Symptom Masking Guard: ${maskingViolation}`);
        continue;
      }
    }

    const staticFindings = reviewStaticContent(nextContent).filter((f) => f.severity === 'critical');
    if (staticFindings.length > 0) {
      issues.push(`[${action.path}] Static review critical: ${staticFindings[0].message}`);
      continue;
    }

    proposedFiles.set(action.path, nextContent);
  }

  if (proposedFiles.size === 0 && issues.length === 0) {
    issues.push('No valid <<<SYND_WRITE>>> or <<<SYND_EDIT>>> file mutations produced');
  }

  return {
    proposedFiles,
    summaryText: parsed.summaryText,
    issues,
  };
}

/**
 * Valuta N candidati indipendenti tramite le guardie statiche e l'oracolo deterministico
 * (gate CPU + test suite del progetto), mantenendo isolamento totale sulla baseline (HATR Pillar D, §3.3).
 *
 * - Candidati bloccati dalle guardie statiche non toccano il disco né lanciano la test suite.
 * - Candidati identici vengono deduplicati prima di invocare l'oracolo.
 * - Ogni file creato da un candidato perdente viene rimosso dal disco durante il ripristino baseline.
 * - Se sopravvive >= 1 candidato verde, vince il migliore per copertura regressione + `scoreModelForTask`.
 * - Se è fornito un verifier/synthesizer opzionale, il suo output passa dallo stesso oracolo: se fallisce,
 *   il vincitore verde verificato viene ripristinato senza regressioni.
 */
export async function evaluateEnsembleCandidates(
  params: EvaluateEnsembleCandidatesParams
): Promise<EvaluateEnsembleCandidatesOutcome> {
  const {
    userRequest,
    taskCategory,
    plannedPaths,
    baselineFiles,
    proposals,
    writeWorkspaceFile,
    deleteWorkspaceFile,
    readWorkspaceFile,
    verifyWorkspace,
    synthesizeGreenCandidates,
  } = params;

  const bugFixMode = isBugFixRequest(userRequest);
  const allTouchedEver = new Set<string>();
  const restoreBaselineWorkspace = async () => {
    for (const filePath of allTouchedEver) {
      const base = baselineFiles.get(filePath);
      if (base && base.existed) {
        await writeWorkspaceFile(filePath, base.content);
      } else {
        await deleteWorkspaceFile(filePath);
      }
    }
  };

  const applyCandidateFiles = async (files: Map<string, string>) => {
    await restoreBaselineWorkspace();
    for (const [filePath, content] of files.entries()) {
      allTouchedEver.add(filePath);
      await writeWorkspaceFile(filePath, content);
    }
  };

  const seenSignatures = new Map<string, EvaluatedEnsembleCandidate>();
  const candidates: EvaluatedEnsembleCandidate[] = [];
  let deduplicatedCount = 0;

  for (const proposal of proposals) {
    const modelScore = scoreModelForTask(proposal.model, taskCategory);
    const extracted = await extractAndStaticCheckCandidate({
      proposal,
      plannedPaths,
      baselineFiles,
      readWorkspaceFile,
      userRequest,
      taskCategory,
    });

    const touchedPaths = Array.from(extracted.proposedFiles.keys());
    const addedTestFile = touchedPaths.some((p) => isTestFilePath(p));

    // Se una guardia statica ha bocciato almeno un file o non c'è alcuna scrittura valida -> eliminato subito
    if (extracted.issues.length > 0 || extracted.proposedFiles.size === 0) {
      candidates.push({
        proposerId: proposal.proposerId,
        jobId: proposal.jobId,
        workerNodeId: proposal.workerNodeId,
        workerName: proposal.workerName,
        workerTier: proposal.workerTier,
        model: proposal.model,
        temperature: proposal.temperature,
        summaryText: extracted.summaryText,
        proposedFiles: extracted.proposedFiles,
        touchedPaths,
        addedTestFile,
        passedStaticGuards: false,
        passedOracle: false,
        deduplicated: false,
        modelScore,
        issues: extracted.issues,
      });
      continue;
    }

    const signature = buildProposedFilesSignature(extracted.proposedFiles);
    const prior = seenSignatures.get(signature);
    if (prior) {
      deduplicatedCount += 1;
      candidates.push({
        proposerId: proposal.proposerId,
        jobId: proposal.jobId,
        workerNodeId: proposal.workerNodeId,
        workerName: proposal.workerName,
        workerTier: proposal.workerTier,
        model: proposal.model,
        temperature: proposal.temperature,
        summaryText: extracted.summaryText || prior.summaryText,
        proposedFiles: extracted.proposedFiles,
        touchedPaths,
        addedTestFile,
        passedStaticGuards: true,
        passedOracle: prior.passedOracle,
        deduplicated: true,
        modelScore,
        issues: [...prior.issues],
      });
      continue;
    }

    await applyCandidateFiles(extracted.proposedFiles);
    const oracleRes = await verifyWorkspace(touchedPaths);
    const evaluated: EvaluatedEnsembleCandidate = {
      proposerId: proposal.proposerId,
      jobId: proposal.jobId,
      workerNodeId: proposal.workerNodeId,
      workerName: proposal.workerName,
      workerTier: proposal.workerTier,
      model: proposal.model,
      temperature: proposal.temperature,
      summaryText: extracted.summaryText,
      proposedFiles: extracted.proposedFiles,
      touchedPaths,
      addedTestFile,
      passedStaticGuards: true,
      passedOracle: oracleRes.passed,
      deduplicated: false,
      modelScore,
      issues: oracleRes.passed ? [] : oracleRes.issues,
    };
    seenSignatures.set(signature, evaluated);
    candidates.push(evaluated);
  }

  const greenCandidates = candidates.filter((c) => c.passedOracle);
  greenCandidates.sort((a, b) => {
    if (bugFixMode && a.addedTestFile !== b.addedTestFile) {
      return a.addedTestFile ? -1 : 1;
    }
    if (b.modelScore !== a.modelScore) {
      return b.modelScore - a.modelScore;
    }
    if (b.touchedPaths.length !== a.touchedPaths.length) {
      return b.touchedPaths.length - a.touchedPaths.length;
    }
    return a.temperature - b.temperature;
  });

  let winner: EvaluatedEnsembleCandidate | null = greenCandidates[0] || null;
  let verifierApplied = false;
  let verifierRejected = false;

  // Sintesi selettiva opzionale (Spec §3.3 punto 3): se >= 2 candidati verdi distinti esistono
  // e un verifier è disponibile, il merge viene testato con lo STESSO oracolo; se fallisce, si tiene il winner verde.
  const distinctGreen = greenCandidates.filter((c) => !c.deduplicated);
  if (winner && distinctGreen.length >= 2 && synthesizeGreenCandidates) {
    const synth = await synthesizeGreenCandidates(winner, distinctGreen).catch(() => null);
    if (synth && synth.rawResponse) {
      const synthProposal: EnsembleProposalInput = {
        proposerId: 'ensemble-verifier',
        jobId: synth.jobId,
        workerNodeId: synth.workerNodeId || 'verifier',
        workerName: synth.workerName || 'Verifier',
        workerTier: synth.workerTier || 'S',
        model: synth.model,
        temperature: 0.1,
        rawResponse: synth.rawResponse,
      };
      const synthExtracted = await extractAndStaticCheckCandidate({
        proposal: synthProposal,
        plannedPaths,
        baselineFiles,
        readWorkspaceFile,
        userRequest,
        taskCategory,
      });
      if (synthExtracted.issues.length === 0 && synthExtracted.proposedFiles.size > 0) {
        await applyCandidateFiles(synthExtracted.proposedFiles);
        const synthTouched = Array.from(synthExtracted.proposedFiles.keys());
        const synthOracle = await verifyWorkspace(synthTouched);
        if (synthOracle.passed) {
          verifierApplied = true;
          winner = {
            proposerId: synthProposal.proposerId,
            jobId: synthProposal.jobId || winner.jobId,
            workerNodeId: synthProposal.workerNodeId,
            workerName: synthProposal.workerName,
            workerTier: synthProposal.workerTier,
            model: synthProposal.model,
            temperature: synthProposal.temperature,
            summaryText: synthExtracted.summaryText,
            proposedFiles: synthExtracted.proposedFiles,
            touchedPaths: synthTouched,
            addedTestFile: synthTouched.some((p) => isTestFilePath(p)),
            passedStaticGuards: true,
            passedOracle: true,
            deduplicated: false,
            modelScore: scoreModelForTask(synthProposal.model, taskCategory),
            issues: [],
          };
        } else {
          verifierRejected = true;
        }
      } else {
        verifierRejected = true;
      }
    }
  }

  let bestFallback: EvaluatedEnsembleCandidate | null = null;
  if (winner) {
    await applyCandidateFiles(winner.proposedFiles);
  } else {
    const staticValid = candidates.filter((c) => c.passedStaticGuards && c.proposedFiles.size > 0);
    staticValid.sort(
      (a, b) => a.issues.length - b.issues.length || b.modelScore - a.modelScore
    );
    bestFallback = staticValid[0] || candidates[0] || null;
    if (bestFallback && bestFallback.passedStaticGuards && bestFallback.proposedFiles.size > 0) {
      await applyCandidateFiles(bestFallback.proposedFiles);
    } else {
      await restoreBaselineWorkspace();
    }
  }

  return {
    winner,
    bestFallback,
    candidates,
    evaluatedCount: candidates.length,
    greenCount: greenCandidates.length,
    deduplicatedCount,
    verifierApplied,
    verifierRejected,
  };
}

