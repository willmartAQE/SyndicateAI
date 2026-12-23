import type { LeaderboardEntry, NodeTier } from '../types';
import { buildCapabilityEnvelope, type CapabilityEnvelope } from './nodeCapability';
import type { TaskCategory } from './preRouter';

/**
 * Ruolo di lavoro che un nodo può ricoprire (HATR §3.5 — specializzazione per tier).
 *
 * Oltre al coding generico, i nodi a bassa VRAM lavorano "sopra le proprie potenzialità"
 * su lavoro a contesto piccolo e poco affamato di VRAM: verifica/lint, generazione di test
 * unitari, chunking/embedding e classificazione metadati.
 */
export type NodeTaskRole = 'coding' | 'test_gen' | 'lint' | 'embedding' | 'metadata';

/** Ordine di priorità dei ruoli, dal più esigente (coding) al più leggero (metadata). */
export const ROLE_PRIORITY: NodeTaskRole[] = [
  'coding',
  'test_gen',
  'lint',
  'embedding',
  'metadata',
];

/**
 * Mappa ruolo → categoria di task consumata dal router e dalla selezione modello.
 * `metadata` riusa `analysis` (classificazione/estrazione sono un task di analisi).
 */
export const ROLE_TASK_CATEGORY: Record<NodeTaskRole, TaskCategory> = {
  coding: 'coding',
  test_gen: 'test_gen',
  lint: 'lint',
  embedding: 'embedding',
  metadata: 'analysis',
};

/**
 * Modelli ultra-leggeri di default per ogni ruolo (proposta utente §3.5): un Tier C non deve
 * eseguire `qwen2.5:7b` per fare linting. Tutti i default stanno entro ~3B.
 */
export const ULTRA_LIGHT_MODELS_BY_ROLE: Record<NodeTaskRole, string[]> = {
  coding: ['qwen2.5-coder:3b', 'qwen2.5-coder:1.5b'],
  test_gen: ['qwen2.5-coder:3b', 'qwen2.5:1.5b'],
  lint: ['qwen2.5:1.5b', 'phi3:mini'],
  embedding: ['qwen2.5:1.5b', 'smollm:360m'],
  metadata: ['smollm:135m', 'smollm:360m'],
};

/** Soglie di capacità (miliardi di parametri "fast") che abilitano i ruoli più esigenti. */
const CODING_ROLE_MIN_PARAMS = 6.5;
const TEST_GEN_ROLE_MIN_PARAMS = 3;

/**
 * Dato il tier e l'envelope di capacità di un nodo, restituisce i ruoli che può ricoprire bene.
 *
 * I nodi deboli non vengono esclusi: restano utili per lint/embedding/metadata (e test-gen quando
 * reggono un modello da ~3B), così la rete sfrutta i Tier B/C invece di livellare verso il basso.
 */
export function recommendRolesForNode(
  tier: NodeTier | undefined,
  envelope: CapabilityEnvelope
): NodeTaskRole[] {
  const maxParams = envelope.maxParamsFast;
  const allowed = new Set<NodeTaskRole>(['lint', 'embedding', 'metadata']);
  if (maxParams >= TEST_GEN_ROLE_MIN_PARAMS) allowed.add('test_gen');
  if (maxParams >= CODING_ROLE_MIN_PARAMS || tier === 'S' || tier === 'A') {
    allowed.add('coding');
  }
  return ROLE_PRIORITY.filter((role) => allowed.has(role));
}

/** Modelli ultra-leggeri consigliati per un ruolo. */
export function defaultModelsForRole(role: NodeTaskRole): string[] {
  return [...ULTRA_LIGHT_MODELS_BY_ROLE[role]];
}

/** True se la categoria corrisponde a uno dei ruoli specializzati a bassa VRAM (HATR §3.5). */
export function isLowVramTaskCategory(
  category?: TaskCategory | string | null
): category is 'lint' | 'test_gen' | 'embedding' {
  return category === 'lint' || category === 'test_gen' || category === 'embedding';
}

/** Converte una `TaskCategory` del router nel corrispondente `NodeTaskRole` (o `null` per pura chat/prosa). */
export function taskCategoryToNodeRole(category?: TaskCategory): NodeTaskRole | null {
  if (!category) return null;
  if (category === 'coding') return 'coding';
  if (category === 'test_gen') return 'test_gen';
  if (category === 'lint') return 'lint';
  if (category === 'embedding') return 'embedding';
  if (category === 'analysis') return 'metadata';
  return null;
}

/** Verifica se un worker della rete possiede le risorse per coprire bene la `TaskCategory` richiesta. */
export function workerSupportsTaskCategory(
  worker: Pick<LeaderboardEntry, 'tier'> & {
    gpuVramGb?: number;
    ramGb?: number;
    measuredTokPerSec?: number;
  },
  category?: TaskCategory
): boolean {
  const role = taskCategoryToNodeRole(category);
  if (!role) return true;
  const envelope = buildCapabilityEnvelope({
    gpuVramGb: worker.gpuVramGb,
    ramGb: worker.ramGb,
    measuredTokPerSec: worker.measuredTokPerSec,
  });
  return recommendRolesForNode(worker.tier, envelope).includes(role);
}
