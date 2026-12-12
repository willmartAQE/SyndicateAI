import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runs = parseRuns(process.argv.slice(2));
const compareRef = parseCompareRef(process.argv.slice(2));
const nodeModules = path.join(projectDir, 'node_modules');

if (!fs.existsSync(nodeModules)) {
  throw new Error('node_modules not found; install dependencies before running the build benchmark.');
}

function parseRuns(args) {
  const index = args.indexOf('--runs');
  if (index === -1) return 3;

  const value = Number(args[index + 1]);
  if (!Number.isInteger(value) || value < 2) {
    throw new Error('--runs must be an integer greater than or equal to 2.');
  }
  return value;
}

function parseCompareRef(args) {
  const index = args.indexOf('--compare');
  if (index === -1) return null;

  const ref = args[index + 1];
  if (!ref || ref.startsWith('--')) {
    throw new Error('--compare requires a Git ref, for example v0.1.49.');
  }
  return ref;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `${command} exited with status ${result.status}`);
  }
  return result.stdout.trim();
}

function readVersion(directory) {
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  return pkg.version || path.basename(directory);
}

function benchmarkBuild(label, directory) {
  const start = performance.now();
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: directory,
    encoding: 'utf8',
  });
  const elapsedSeconds = (performance.now() - start) / 1000;

  if (result.error || result.status !== 0) {
    process.stderr.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    throw result.error || new Error(`${label} build failed with status ${result.status}`);
  }

  console.log(`${label}: ${elapsedSeconds.toFixed(2)} s`);
  return elapsedSeconds;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function printStats(label, values) {
  console.log(
    `${label}: median ${median(values).toFixed(2)} s | min ${Math.min(...values).toFixed(2)} s | max ${Math.max(...values).toFixed(2)} s`
  );
}

const current = {
  label: `v${readVersion(projectDir)} (working tree)`,
  directory: projectDir,
  times: [],
};
const benchmarks = [current];
let tempDir;
let comparisonWorktree;
let comparisonWorktreeAdded = false;

try {
  if (compareRef) {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syndai-build-benchmark-'));
    comparisonWorktree = path.join(tempDir, 'comparison');
    run('git', ['worktree', 'add', '--detach', comparisonWorktree, compareRef], { cwd: projectDir });
    comparisonWorktreeAdded = true;
    fs.symlinkSync(nodeModules, path.join(comparisonWorktree, 'node_modules'), 'dir');
    benchmarks.unshift({
      label: `v${readVersion(comparisonWorktree)} (${compareRef})`,
      directory: comparisonWorktree,
      times: [],
    });
  }

  console.log(`Build benchmark: ${runs} run(s) per version; sequential runs, alternating version order.`);
  for (let runIndex = 0; runIndex < runs; runIndex += 1) {
    const order = runIndex % 2 === 0 ? benchmarks : [...benchmarks].reverse();
    console.log(`\nRun ${runIndex + 1}/${runs}`);
    for (const benchmark of order) {
      benchmark.times.push(benchmarkBuild(benchmark.label, benchmark.directory));
    }
  }

  console.log('\nSummary');
  for (const benchmark of benchmarks) {
    printStats(benchmark.label, benchmark.times);
  }
  if (benchmarks.length === 2) {
    const [baseline, measured] = benchmarks;
    const baselineMedian = median(baseline.times);
    const measuredMedian = median(measured.times);
    const delta = measuredMedian - baselineMedian;
    const deltaPercent = (delta / baselineMedian) * 100;
    console.log(
      `Working tree vs ${compareRef}: ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} s (${deltaPercent >= 0 ? '+' : ''}${deltaPercent.toFixed(1)}%)`
    );
  }
} finally {
  try {
    if (comparisonWorktreeAdded) {
      run('git', ['worktree', 'remove', '--force', comparisonWorktree], { cwd: projectDir });
      run('git', ['worktree', 'prune'], { cwd: projectDir });
    }
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
