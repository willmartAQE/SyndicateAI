import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..', '..');

function loadTsModule(relPathFromSrc) {
  const absPath = path.join(SRC_ROOT, relPathFromSrc);
  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: absPath,
  });

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier === '../types' || specifier === '../services/tauriBridge') {
      return {};
    }
    if (specifier.startsWith('.')) {
      const resolvedBase = path.resolve(path.dirname(absPath), specifier);
      const candidateTs = resolvedBase.endsWith('.ts')
        ? resolvedBase
        : `${resolvedBase}.ts`;
      if (fs.existsSync(candidateTs)) {
        return loadTsModule(path.relative(SRC_ROOT, candidateTs));
      }
    }
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
    { filename: absPath }
  );
  fn(mod.exports, localRequire, mod, absPath, path.dirname(absPath));
  return mod.exports;
}

const {
  filterFastSwarmWorkers,
  partitionFastAndOffloadModels,
  recommendBestAvailableModelForTask,
  resolveBestFitModelForHardware,
  selectAgentP2pRoute,
} = loadTsModule('utils/modelAvailability.ts');

// Leaderboard mista S/A/B/C: verifica che il routing capability-first non livelli verso il basso.
const MIXED_LEADERBOARD = [
  {
    nodeId: 'tier-c',
    isOnline: true,
    isSharing: true,
    workerReady: true,
    tier: 'C',
    estimatedTflops: 0.5,
    models: ['qwen2.5-coder:3b'],
  },
  {
    nodeId: 'tier-a',
    isOnline: true,
    isSharing: true,
    workerReady: true,
    tier: 'A',
    estimatedTflops: 12,
    gpuVramGb: 12,
    models: ['qwen2.5-coder:14b'],
  },
  {
    nodeId: 'tier-b',
    isOnline: true,
    isSharing: true,
    workerReady: true,
    tier: 'B',
    estimatedTflops: 4,
    gpuVramGb: 8,
    models: ['qwen2.5-coder:7b'],
  },
  {
    nodeId: 'tier-s',
    isOnline: true,
    isSharing: true,
    workerReady: true,
    tier: 'S',
    estimatedTflops: 30,
    gpuVramGb: 64,
    models: ['qwen2.5-coder:32b'],
  },
];

test('filterFastSwarmWorkers ranks capability-first without expelling Tier C', () => {
  const ranked = filterFastSwarmWorkers(MIXED_LEADERBOARD);
  assert.equal(ranked.length, MIXED_LEADERBOARD.length);
  assert.deepEqual(
    ranked.map((w) => w.nodeId),
    ['tier-s', 'tier-a', 'tier-b', 'tier-c']
  );
  assert.ok(ranked.some((w) => w.tier === 'C'));
});

test('filterFastSwarmWorkers keeps a pure Tier C cluster eligible', () => {
  const tierCOnly = [
    {
      nodeId: 'c-slow',
      tier: 'C',
      estimatedTflops: 0.4,
      isOnline: true,
      isSharing: true,
      workerReady: true,
      models: ['qwen2.5-coder:3b'],
    },
    {
      nodeId: 'c-faster',
      tier: 'C',
      estimatedTflops: 1.5,
      isOnline: true,
      isSharing: true,
      workerReady: true,
      models: ['qwen2.5-coder:3b'],
    },
  ];
  const ranked = filterFastSwarmWorkers(tierCOnly);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].nodeId, 'c-faster');
});

test('selectAgentP2pRoute offloads a weak local node to same-level peers when no stronger worker exists', () => {
  const decision = selectAgentP2pRoute({
    leaderboard: [
      {
        nodeId: 'peer-c1',
        isOnline: true,
        isSharing: true,
        workerReady: true,
        tier: 'C',
        estimatedTflops: 1.0,
        models: ['qwen2.5-coder:3b'],
      },
      {
        nodeId: 'peer-c2',
        isOnline: true,
        isSharing: true,
        workerReady: true,
        tier: 'C',
        estimatedTflops: 1.2,
        models: ['qwen2.5-coder:3b'],
      },
    ],
    requesterNodeId: 'weak-laptop',
    selectedModel: 'qwen2.5-coder:3b',
    routingMode: 'auto',
    localAvailable: true,
    localTflops: 0.8,
    localVramGb: 0,
    localRamGb: 8,
    isAppleSiliconLocal: false,
    isLargeProject: false,
  });
  assert.equal(decision.routeViaP2P, true);
  assert.deepEqual(
    decision.eligibleWorkers.map((w) => w.nodeId).sort(),
    ['peer-c1', 'peer-c2']
  );
});

test('selectAgentP2pRoute keeps a capable local Mac local instead of offloading to slow peers', () => {
  const decision = selectAgentP2pRoute({
    leaderboard: [
      {
        nodeId: 'peer-c',
        isOnline: true,
        isSharing: true,
        workerReady: true,
        tier: 'C',
        estimatedTflops: 1.0,
        models: ['qwen2.5-coder:3b'],
      },
    ],
    requesterNodeId: 'local-mac',
    selectedModel: 'qwen2.5-coder:7b',
    routingMode: 'auto',
    localAvailable: true,
    localTflops: 5.5,
    localVramGb: 0,
    localRamGb: 16,
    isAppleSiliconLocal: true,
    isLargeProject: false,
  });
  assert.equal(decision.routeViaP2P, false);
  assert.equal(decision.eligibleWorkers.length, 0);
});

test('filterFastSwarmWorkers prioritizes role-capable Tier B/C nodes for low-VRAM roles while keeping S/A as fallback', () => {
  const lintRanked = filterFastSwarmWorkers(MIXED_LEADERBOARD, 'lint');
  assert.deepEqual(
    lintRanked.map((w) => w.nodeId),
    ['tier-b', 'tier-c', 'tier-s', 'tier-a']
  );

  const codingRanked = filterFastSwarmWorkers(MIXED_LEADERBOARD, 'coding');
  assert.deepEqual(
    codingRanked.map((w) => w.nodeId),
    ['tier-s', 'tier-a', 'tier-b', 'tier-c']
  );
});

test('selectAgentP2pRoute allows explicit network offload to Tier C on low-VRAM roles even from a fast local Mac', () => {
  const tierCOnlyLeaderboard = [
    {
      nodeId: 'peer-c',
      isOnline: true,
      isSharing: true,
      workerReady: true,
      tier: 'C',
      estimatedTflops: 0.12, // CPU-only 120 GFLOPS realistico prima del primo settlement
      gpuVramGb: 0,
      ramGb: 8,
      models: ['qwen2.5:1.5b'],
    },
  ];

  const lintNetworkDecision = selectAgentP2pRoute({
    leaderboard: tierCOnlyLeaderboard,
    requesterNodeId: 'local-mac',
    selectedModel: 'qwen2.5:7b',
    routingMode: 'network',
    localAvailable: true,
    localTflops: 5.5,
    localVramGb: 0,
    localRamGb: 16,
    isAppleSiliconLocal: true,
    isLargeProject: false,
    taskCategory: 'lint',
  });
  assert.equal(lintNetworkDecision.routeViaP2P, true);
  assert.deepEqual(
    lintNetworkDecision.eligibleWorkers.map((w) => w.nodeId),
    ['peer-c']
  );

  // Per il coding pesante su Mac veloce, un solo Tier C lento resta bloccato anche in network mode.
  const codingNetworkDecision = selectAgentP2pRoute({
    leaderboard: tierCOnlyLeaderboard,
    requesterNodeId: 'local-mac',
    selectedModel: 'qwen2.5-coder:7b',
    routingMode: 'network',
    localAvailable: true,
    localTflops: 5.5,
    localVramGb: 0,
    localRamGb: 16,
    isAppleSiliconLocal: true,
    isLargeProject: false,
    taskCategory: 'coding',
  });
  assert.equal(codingNetworkDecision.routeViaP2P, false);
});

test('Pillar B task-aware model selection: Tier B (6GB VRAM + 16GB RAM) keeps 7B in interactive chat and unlocks 14B Q4 in agentic mode', () => {
  const tierBInstalled = ['qwen2.5:1.5b', 'qwen2.5-coder:7b', 'qwen2.5-coder:14b'];

  // Chat interattiva (default): pretende maxParamsFast (8.5B) -> sceglie 7B
  const interactiveFit = resolveBestFitModelForHardware({
    installedModels: tierBInstalled,
    gpuVramGb: 6,
    ramGb: 16,
    taskCategory: 'coding',
    executionMode: 'interactive',
  });
  assert.equal(interactiveFit, 'qwen2.5-coder:7b');

  // Task batch/agentico: accetta maxParamsUsable (16B) con offload VRAM+RAM -> sblocca 14B Q4!
  const agenticFit = resolveBestFitModelForHardware({
    installedModels: tierBInstalled,
    gpuVramGb: 6,
    ramGb: 16,
    taskCategory: 'coding',
    executionMode: 'agentic',
    measuredTokPerSec: 18,
  });
  assert.equal(agenticFit, 'qwen2.5-coder:14b');

  // Tolleranza velocità (§7.3): se il nodo misura già solo 3 tok/s in VRAM, lo spill su RAM scenderebbe
  // sotto MIN_AGENTIC_OFFLOAD_TOK_PER_SEC (2.5 tok/s) -> rifiuta l'offload 14B e resta sul 7B veloce
  const tooSlowForOffload = resolveBestFitModelForHardware({
    installedModels: tierBInstalled,
    gpuVramGb: 6,
    ramGb: 16,
    taskCategory: 'coding',
    executionMode: 'agentic',
    measuredTokPerSec: 3.0,
  });
  assert.equal(tooSlowForOffload, 'qwen2.5-coder:7b');

  // Ruolo specializzato a bassa VRAM ('lint'): anche in agentic continua a preferire 1.5B
  const agenticLint = resolveBestFitModelForHardware({
    installedModels: tierBInstalled,
    gpuVramGb: 6,
    ramGb: 16,
    preferredModel: 'qwen2.5-coder:14b',
    taskCategory: 'lint',
    executionMode: 'agentic',
  });
  assert.equal(agenticLint, 'qwen2.5:1.5b');
});

test('Pillar B recommendBestAvailableModelForTask and partitionFastAndOffloadModels separate fast vs offload tiers', () => {
  const interactiveAdvice = recommendBestAvailableModelForTask({
    taskCategory: 'coding',
    installedModels: ['yi:6b-200k', 'qwen2.5-coder:14b'],
    selectedModel: 'yi:6b-200k',
    gpuVramGb: 6,
    ramGb: 16,
    executionMode: 'interactive',
  });
  assert.equal(interactiveAdvice.recommendedModel, null);

  const agenticAdvice = recommendBestAvailableModelForTask({
    taskCategory: 'coding',
    installedModels: ['yi:6b-200k', 'qwen2.5-coder:14b'],
    selectedModel: 'yi:6b-200k',
    gpuVramGb: 6,
    ramGb: 16,
    executionMode: 'agentic',
  });
  assert.equal(agenticAdvice.recommendedModel, 'qwen2.5-coder:14b');

  const partitioned = partitionFastAndOffloadModels({
    installedModels: [
      'qwen2.5:1.5b',
      'qwen2.5-coder:7b',
      'qwen2.5-coder:14b',
      'qwen2.5-coder:32b',
    ],
    gpuVramGb: 6,
    ramGb: 16,
  });
  assert.deepEqual(partitioned.fastModels, ['qwen2.5:1.5b', 'qwen2.5-coder:7b']);
  assert.deepEqual(partitioned.offloadModels, ['qwen2.5-coder:14b']);
});
