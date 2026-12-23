import type { NodeTier } from '../types';
import type { ExecutionLatencyMode } from './nodeCapability';
import { isLowVramTaskCategory } from './nodeRoles';
import type { TaskCategory } from './preRouter';

/**
 * HATR Fase 5 (Pilastro E) — Incentivi per contributo accettato.
 *
 * Risolve la penalizzazione lineare `TF * secondi` sui nodi Tier B/C mantenendo:
 * 1) retrocompatibilita' 100% `TF * durationSec` sui job generici non specializzati
 *    (cosi' `workerTierFactor` resta sempre `<= 0.5`, evitando il backfill legacy del DB);
 * 2) parita' di ruolo per i task low-VRAM specializzati (`lint`, `test_gen`, `embedding`);
 * 3) uplift deterministico per l'offload VRAM+RAM agentico (Pilastro B, es. 14B Q4 su Tier B)
 *    con finestra anti-stall (`MAX_OFFLOAD_UPLIFT_SEC`);
 * 4) bonus deterministico post-oracolo per il **contributo accettato** (candidato verde
 *    vincente nell'Ensemble MoA, patch verificata dall'oracolo CPU+test, o deliverable di ruolo),
 *    con conservazione zero-sum rigorosa (`debito requester === accredito worker`).
 */

export const BASE_TIER_TASK_FACTOR: Readonly<Record<NodeTier, number>> = Object.freeze({
  S: 0.5,
  A: 0.3,
  B: 0.1,
  C: 0.05,
});

export const MIN_TASK_SETTLEMENT_COST = 0.01;

/**
 * Tasso effettivo minimo (SYND/s) riconosciuto ai nodi Tier B/C quando eseguono
 * un ruolo specializzato (`lint`, `test_gen`, `embedding`) a loro destinato.
 */
export const SPECIALIZED_ROLE_RATE_FLOOR = 0.22;

/**
 * Pavimento minimo per deliverable completato su ruolo specializzato,
 * cosi' un modello compatto ultra-rapido (<=3.8B in <0.4s) non viene penalizzato
 * per aver risposto velocemente.
 */
export const SPECIALIZED_ROLE_MIN_CREDITS = 0.08;

/**
 * Tasso effettivo minimo (SYND/s) per nodi che servono modelli 12B+ in modalita'
 * `agentic` tramite offload parziale VRAM+RAM (Pilastro B, es. Tier B 6GB+16GB -> 14B Q4).
 */
export const OFFLOAD_AGENTIC_HEAVY_RATE_FLOOR = 0.24;

/**
 * Tasso effettivo minimo (SYND/s) per nodi che servono modelli <12B comunque oltre
 * il proprio `maxParamsFast` tramite offload VRAM+RAM in modalita' `agentic`.
 */
export const OFFLOAD_AGENTIC_MEDIUM_RATE_FLOOR = 0.16;

/**
 * Finestra massima (secondi) su cui si applica l'uplift di offload VRAM+RAM:
 * oltre questa soglia i secondi aggiuntivi maturano solo al `baseTierFactor`,
 * eliminando qualsiasi incentivo a rallentare artificialmente lo streaming.
 */
export const MAX_OFFLOAD_UPLIFT_SEC = 90;

export type SettlementContributionKind =
  | 'specialized_role'
  | 'offload_agentic'
  | 'ensemble_winning_candidate'
  | 'oracle_verified_patch'
  | 'verified_role_deliverable';

export type AcceptedContributionKind =
  | 'ensemble_winning_candidate'
  | 'oracle_verified_patch'
  | 'verified_role_deliverable';

export const ACCEPTED_CONTRIBUTION_BONUS_BY_KIND: Readonly<
  Record<AcceptedContributionKind, number>
> = Object.freeze({
  ensemble_winning_candidate: 0.45,
  oracle_verified_patch: 0.35,
  verified_role_deliverable: 0.15,
});

export function getBaseTierFactor(tier: string | null | undefined): number {
  const key = String(tier || '').toUpperCase() as NodeTier;
  return BASE_TIER_TASK_FACTOR[key] ?? BASE_TIER_TASK_FACTOR.C;
}

export function isAcceptedContributionKind(value: unknown): value is AcceptedContributionKind {
  return (
    value === 'ensemble_winning_candidate' ||
    value === 'oracle_verified_patch' ||
    value === 'verified_role_deliverable'
  );
}

export interface ComputeJobSettlementIncentiveInput {
  workerTier: NodeTier | string;
  durationSec: number;
  requesterCredits: number;
  taskCategory?: TaskCategory | string | null;
  executionMode?: ExecutionLatencyMode | string | null;
  modelParamB?: number | null;
  nodeMaxParamsFast?: number | null;
  benchmarkAdmin?: boolean;
}

export interface JobSettlementIncentiveResult {
  workerTierFactor: number;
  billedDurationSec: number;
  baseComputeUnits: number;
  capabilityUpliftCredits: number;
  computeUnits: number;
  rawCreditsCost: number;
  creditsTransferred: number;
  contributionKind: 'specialized_role' | 'offload_agentic' | null;
}

export function computeJobSettlementIncentive(
  input: ComputeJobSettlementIncentiveInput
): JobSettlementIncentiveResult {
  const safeDuration = Math.max(Number(input.durationSec) || 0, 0.1);
  const billedDurationSec = Number(safeDuration.toFixed(2));
  const workerTierFactor = getBaseTierFactor(input.workerTier);
  const baseRaw = workerTierFactor * billedDurationSec;
  const baseComputeUnits = Number(baseRaw.toFixed(4));

  let contributionKind: 'specialized_role' | 'offload_agentic' | null = null;
  let upliftRaw = 0;

  const isSpecializedRole = isLowVramTaskCategory(input.taskCategory);
  const mode = input.executionMode === 'agentic' ? 'agentic' : 'interactive';
  const modelB = Number(input.modelParamB) || 0;
  const maxFastB = Number(input.nodeMaxParamsFast) || 0;
  const isAgenticOffload =
    mode === 'agentic' && modelB > 0 && maxFastB > 0 && modelB > maxFastB + 0.1;

  if (isSpecializedRole) {
    const effectiveRate = Math.max(workerTierFactor, SPECIALIZED_ROLE_RATE_FLOOR);
    const roleTarget = Math.max(
      SPECIALIZED_ROLE_MIN_CREDITS,
      effectiveRate * billedDurationSec
    );
    if (roleTarget > baseRaw + 1e-9) {
      upliftRaw = roleTarget - baseRaw;
      contributionKind = 'specialized_role';
    }
  } else if (isAgenticOffload) {
    const offloadFloor =
      modelB >= 12 ? OFFLOAD_AGENTIC_HEAVY_RATE_FLOOR : OFFLOAD_AGENTIC_MEDIUM_RATE_FLOOR;
    if (offloadFloor > workerTierFactor) {
      const upliftedSec = Math.min(billedDurationSec, MAX_OFFLOAD_UPLIFT_SEC);
      upliftRaw = (offloadFloor - workerTierFactor) * upliftedSec;
      if (upliftRaw > 1e-9) {
        contributionKind = 'offload_agentic';
      }
    }
  }

  const capabilityUpliftCredits = Number(Math.max(0, upliftRaw).toFixed(6));
  const totalUnitsRaw = baseRaw + capabilityUpliftCredits;
  const computeUnits = Number(totalUnitsRaw.toFixed(4));
  const rawCreditsCost = Number(
    Math.max(MIN_TASK_SETTLEMENT_COST, totalUnitsRaw).toFixed(6)
  );
  const availableCredits = Math.max(0, Number(input.requesterCredits) || 0);
  const creditsTransferred = input.benchmarkAdmin
    ? 0
    : Number(Math.min(rawCreditsCost, availableCredits).toFixed(6));

  return {
    workerTierFactor,
    billedDurationSec,
    baseComputeUnits,
    capabilityUpliftCredits,
    computeUnits,
    rawCreditsCost,
    creditsTransferred,
    contributionKind,
  };
}

export interface ComputeAcceptedContributionBonusInput {
  kind: AcceptedContributionKind | string;
  requesterCredits: number;
  alreadyAccepted?: boolean;
  benchmarkAdmin?: boolean;
}

export interface AcceptedContributionBonusResult {
  kind: AcceptedContributionKind;
  alreadyAccepted: boolean;
  targetBonusCredits: number;
  bonusComputeUnits: number;
  bonusCreditsTransferred: number;
}

export function computeAcceptedContributionBonus(
  input: ComputeAcceptedContributionBonusInput
): AcceptedContributionBonusResult {
  const normalizedKind: AcceptedContributionKind = isAcceptedContributionKind(input.kind)
    ? input.kind
    : 'oracle_verified_patch';
  const targetBonusCredits = ACCEPTED_CONTRIBUTION_BONUS_BY_KIND[normalizedKind];

  if (input.alreadyAccepted) {
    return {
      kind: normalizedKind,
      alreadyAccepted: true,
      targetBonusCredits,
      bonusComputeUnits: 0,
      bonusCreditsTransferred: 0,
    };
  }

  const availableCredits = Math.max(0, Number(input.requesterCredits) || 0);
  const bonusCreditsTransferred = input.benchmarkAdmin
    ? 0
    : Number(Math.min(targetBonusCredits, availableCredits).toFixed(6));
  const bonusComputeUnits = Number(bonusCreditsTransferred.toFixed(4));

  return {
    kind: normalizedKind,
    alreadyAccepted: false,
    targetBonusCredits,
    bonusComputeUnits,
    bonusCreditsTransferred,
  };
}
