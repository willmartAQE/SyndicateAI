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
  BASE_TIER_TASK_FACTOR,
  MIN_TASK_SETTLEMENT_COST,
  SPECIALIZED_ROLE_RATE_FLOOR,
  SPECIALIZED_ROLE_MIN_CREDITS,
  MAX_OFFLOAD_UPLIFT_SEC,
  ACCEPTED_CONTRIBUTION_BONUS_BY_KIND,
  getBaseTierFactor,
  isAcceptedContributionKind,
  computeJobSettlementIncentive,
  computeAcceptedContributionBonus,
} = loadTsModule('utils/incentives.ts');

test('HATR Pillar E — baseline unspecialized job preserves exact TF * durationSec across S/A/B/C', () => {
  assert.deepEqual(BASE_TIER_TASK_FACTOR, {
    S: 0.5,
    A: 0.3,
    B: 0.1,
    C: 0.05,
  });

  for (const [tier, tf] of Object.entries(BASE_TIER_TASK_FACTOR)) {
    const res = computeJobSettlementIncentive({
      workerTier: tier,
      durationSec: 4.0,
      requesterCredits: 100,
      taskCategory: 'coding',
      executionMode: 'interactive',
      modelParamB: 7,
      nodeMaxParamsFast: 8.5,
    });
    assert.equal(res.workerTierFactor, tf);
    assert.ok(
      res.workerTierFactor <= 0.5,
      'workerTierFactor must never exceed 0.5 (legacy settlement backfill invariant)'
    );
    assert.equal(res.capabilityUpliftCredits, 0);
    assert.equal(res.contributionKind, null);
    assert.equal(res.computeUnits, Number((tf * 4.0).toFixed(4)));
    assert.equal(res.creditsTransferred, Number((tf * 4.0).toFixed(6)));
  }
});

test('HATR Pillar E — specialized low-VRAM roles (lint/test_gen/embedding) lift Tier C/B remuneration fairly', () => {
  // Fast 0.30s lint on Tier C: raw TF * sec would be 0.05 * 0.30 = 0.015 SYND.
  // Role parity lifts rate to SPECIALIZED_ROLE_RATE_FLOOR (0.22/s) and enforces SPECIALIZED_ROLE_MIN_CREDITS (0.08 SYND).
  const lintC = computeJobSettlementIncentive({
    workerTier: 'C',
    durationSec: 0.3,
    requesterCredits: 50,
    taskCategory: 'lint',
    executionMode: 'interactive',
    modelParamB: 1.5,
    nodeMaxParamsFast: 4.2,
  });
  assert.equal(lintC.workerTierFactor, 0.05);
  assert.equal(lintC.contributionKind, 'specialized_role');
  assert.equal(lintC.creditsTransferred, SPECIALIZED_ROLE_MIN_CREDITS);
  assert.ok(lintC.capabilityUpliftCredits > 0.06);

  // Longer 2.0s test_gen on Tier C: 0.22 * 2.0 = 0.44 SYND (vs 0.10 raw)
  const testGenC = computeJobSettlementIncentive({
    workerTier: 'C',
    durationSec: 2.0,
    requesterCredits: 50,
    taskCategory: 'test_gen',
    executionMode: 'interactive',
    modelParamB: 3.0,
    nodeMaxParamsFast: 4.2,
  });
  assert.equal(testGenC.workerTierFactor, 0.05);
  assert.equal(testGenC.contributionKind, 'specialized_role');
  assert.equal(
    testGenC.creditsTransferred,
    Number((SPECIALIZED_ROLE_RATE_FLOOR * 2.0).toFixed(6))
  );
  assert.equal(
    testGenC.capabilityUpliftCredits,
    Number(((SPECIALIZED_ROLE_RATE_FLOOR - 0.05) * 2.0).toFixed(6))
  );

  // Tier S executing lint fallback for 2.0s already has base TF 0.50 > 0.22 -> zero artificial uplift
  const lintS = computeJobSettlementIncentive({
    workerTier: 'S',
    durationSec: 2.0,
    requesterCredits: 50,
    taskCategory: 'lint',
    executionMode: 'interactive',
    modelParamB: 1.5,
    nodeMaxParamsFast: 35,
  });
  assert.equal(lintS.workerTierFactor, 0.5);
  assert.equal(lintS.capabilityUpliftCredits, 0);
  assert.equal(lintS.creditsTransferred, 1.0);
});

test('HATR Pillar E — Pillar B agentic VRAM+RAM offload uplift rewards Tier B serving 14B Q4 with anti-stall cap', () => {
  // Tier B (6GB VRAM + 16GB RAM, maxParamsFast=8.5) running 14B Q4 in agentic mode for 10s
  const offloadB = computeJobSettlementIncentive({
    workerTier: 'B',
    durationSec: 10.0,
    requesterCredits: 100,
    taskCategory: 'coding',
    executionMode: 'agentic',
    modelParamB: 14,
    nodeMaxParamsFast: 8.5,
  });
  assert.equal(offloadB.workerTierFactor, 0.1);
  assert.equal(offloadB.contributionKind, 'offload_agentic');
  // 14B class uplift lifts effective rate from 0.10 to 0.24/s -> 2.40 SYND over 10s (+1.40 uplift)
  assert.equal(offloadB.creditsTransferred, 2.4);
  assert.equal(offloadB.capabilityUpliftCredits, 1.4);

  // Same Tier B running 7B (fits in fast VRAM <= 8.5B) in agentic mode -> no offload uplift
  const fastB = computeJobSettlementIncentive({
    workerTier: 'B',
    durationSec: 10.0,
    requesterCredits: 100,
    taskCategory: 'coding',
    executionMode: 'agentic',
    modelParamB: 7,
    nodeMaxParamsFast: 8.5,
  });
  assert.equal(fastB.capabilityUpliftCredits, 0);
  assert.equal(fastB.creditsTransferred, 1.0);

  // Anti-stall cap: beyond MAX_OFFLOAD_UPLIFT_SEC (90s), additional seconds only accrue base TF (0.10/s)
  const longOffloadB = computeJobSettlementIncentive({
    workerTier: 'B',
    durationSec: MAX_OFFLOAD_UPLIFT_SEC + 20,
    requesterCredits: 100,
    taskCategory: 'coding',
    executionMode: 'agentic',
    modelParamB: 14,
    nodeMaxParamsFast: 8.5,
  });
  const expectedMaxUplift = Number(((0.24 - 0.1) * MAX_OFFLOAD_UPLIFT_SEC).toFixed(6));
  assert.equal(longOffloadB.capabilityUpliftCredits, expectedMaxUplift);
  assert.equal(
    longOffloadB.creditsTransferred,
    Number((0.1 * (MAX_OFFLOAD_UPLIFT_SEC + 20) + expectedMaxUplift).toFixed(6))
  );
});

test('HATR Pillar E — accepted contribution bonus rewards winning Tier C proposer over slower unaccepted proposers', () => {
  assert.equal(isAcceptedContributionKind('ensemble_winning_candidate'), true);
  assert.equal(isAcceptedContributionKind('oracle_verified_patch'), true);
  assert.equal(isAcceptedContributionKind('verified_role_deliverable'), true);
  assert.equal(isAcceptedContributionKind('unknown_kind'), false);

  // Ensemble scenario:
  // - Tier B proposer runs 3.0s (0.30 SYND) and FAILS test oracle
  // - Tier C proposer runs 2.0s (0.10 SYND) and PASSES test oracle (winner!)
  const tierBBase = computeJobSettlementIncentive({
    workerTier: 'B',
    durationSec: 3.0,
    requesterCredits: 50,
    taskCategory: 'coding',
  });
  const tierCBase = computeJobSettlementIncentive({
    workerTier: 'C',
    durationSec: 2.0,
    requesterCredits: 50,
    taskCategory: 'coding',
  });
  const tierCBonus = computeAcceptedContributionBonus({
    kind: 'ensemble_winning_candidate',
    requesterCredits: 50,
    alreadyAccepted: false,
    benchmarkAdmin: false,
  });

  assert.equal(
    tierCBonus.bonusCreditsTransferred,
    ACCEPTED_CONTRIBUTION_BONUS_BY_KIND.ensemble_winning_candidate
  );
  const tierCTotalEarned = Number(
    (tierCBase.creditsTransferred + tierCBonus.bonusCreditsTransferred).toFixed(6)
  );
  assert.ok(
    tierCTotalEarned > tierBBase.creditsTransferred,
    `Winning Tier C (${tierCTotalEarned} SYND) must earn more than unaccepted Tier B (${tierBBase.creditsTransferred} SYND)`
  );
});

test('HATR Pillar E — conservation invariants: requester balance cap, benchmarkAdmin=0, and idempotency', () => {
  // Requester only has 0.12 SYND left -> settlement and bonus never mint unbacked SYND
  const cappedJob = computeJobSettlementIncentive({
    workerTier: 'C',
    durationSec: 3.0,
    requesterCredits: 0.12,
    taskCategory: 'embedding',
  });
  assert.equal(cappedJob.creditsTransferred, 0.12);

  const cappedBonus = computeAcceptedContributionBonus({
    kind: 'oracle_verified_patch',
    requesterCredits: 0.09,
    alreadyAccepted: false,
    benchmarkAdmin: false,
  });
  assert.equal(cappedBonus.bonusCreditsTransferred, 0.09);

  // Idempotent duplicate claim -> 0 transferred
  const duplicateBonus = computeAcceptedContributionBonus({
    kind: 'oracle_verified_patch',
    requesterCredits: 50,
    alreadyAccepted: true,
    benchmarkAdmin: false,
  });
  assert.equal(duplicateBonus.bonusCreditsTransferred, 0);
  assert.equal(duplicateBonus.alreadyAccepted, true);

  // Benchmark admin -> 0 transferred
  const adminJob = computeJobSettlementIncentive({
    workerTier: 'B',
    durationSec: 5.0,
    requesterCredits: 50,
    taskCategory: 'lint',
    benchmarkAdmin: true,
  });
  assert.equal(adminJob.creditsTransferred, 0);
  assert.equal(getBaseTierFactor('Z'), MIN_TASK_SETTLEMENT_COST * 5);
});
