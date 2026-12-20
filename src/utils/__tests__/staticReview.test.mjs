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

function loadTsModule(relPathFromSrc, extraMocks = {}) {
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
    if (Object.prototype.hasOwnProperty.call(extraMocks, specifier)) {
      return extraMocks[specifier];
    }
    if (specifier === '../types') return {};
    if (specifier.startsWith('.')) {
      const resolvedBase = path.resolve(path.dirname(absPath), specifier);
      const candidateTs = resolvedBase.endsWith('.ts')
        ? resolvedBase
        : `${resolvedBase}.ts`;
      if (fs.existsSync(candidateTs)) {
        return loadTsModule(path.relative(SRC_ROOT, candidateTs), extraMocks);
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
  reviewStaticContent,
  applySurgicalEdits,
  repairRustSelfImports,
  repairRustIntegrationTestCrateRefs,
  repairRustHashMapGetAssertions,
  repairRustPrivateStructFields,
  repairRustUndeclaredStdTypes,
  stripDanglingCargoTargets,
} = loadTsModule('utils/agentActions.ts');

test('detects real provider secrets as critical findings', () => {
  const openai = reviewStaticContent('export const key = "sk-AbCdEfGhIjKlMnOpQrSt1234";');
  assert.equal(openai.some((f) => f.severity === 'critical'), true);

  const github = reviewStaticContent(
    'const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";'
  );
  assert.equal(github.some((f) => f.severity === 'critical'), true);

  const google = reviewStaticContent(
    'const gKey = "AIzaSyD-9xK3mP2vQ8wR1tL5zN7bC4fH6jK0mN1";'
  );
  assert.equal(google.some((f) => f.severity === 'critical'), true);

  const aws = reviewStaticContent('const awsId = "AKIAIOSFODNN7EXAMPLE";');
  assert.equal(aws.some((f) => f.severity === 'critical'), true);
});

test('detects generic hardcoded secret literals >= 16 chars', () => {
  const findings = reviewStaticContent(
    'const api_key = "prod_live_998877665544332211";'
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'critical');
});

test('excludes common placeholder secret values', () => {
  const placeholders = [
    'const api_key = "your-key-here-123456";',
    'const token = "xxxxxxxxxxxxxxxxxxxx";',
    'const secret = "placeholder-secret-value";',
    'const password = "changeme-local-dev-pass";',
    'const apiKey = "<insert-your-key-here>";',
  ];

  for (const snippet of placeholders) {
    const findings = reviewStaticContent(snippet);
    assert.deepEqual(findings, [], `Unexpected finding for placeholder: ${snippet}`);
  }
});

test('warns on async functions/callbacks without try/catch or .catch()', () => {
  const fnFindings = reviewStaticContent(
    'export async function fetchData() { return await fetch("/api"); }'
  );
  assert.equal(fnFindings.length, 1);
  assert.equal(fnFindings[0].severity, 'warning');

  const arrowFindings = reviewStaticContent(
    'const load = async () => { return await fetch("/api"); };'
  );
  assert.equal(arrowFindings.length, 1);
  assert.equal(arrowFindings[0].severity, 'warning');

  const handledTry = reviewStaticContent(
    'export async function safeFetch() { try { return await fetch("/api"); } catch (e) { return null; } }'
  );
  assert.deepEqual(handledTry, []);

  const handledCatch = reviewStaticContent(
    'export async function safePromise() { return fetch("/api").catch(() => null); }'
  );
  assert.deepEqual(handledCatch, []);
});

test('returns zero findings on safe synchronous code', () => {
  const findings = reviewStaticContent(
    'export function add(a: number, b: number): number { return a + b; }'
  );
  assert.deepEqual(findings, []);
});

test('edit_file surgical patch nextContent triggers static review before commit', () => {
  const baseFile = [
    'export const CONFIG = {',
    '  endpoint: "https://api.example.com",',
    '  api_key: "your-key-here-please",',
    '};',
  ].join('\n');

  const secretPatch = applySurgicalEdits(baseFile, [
    {
      search: '  api_key: "your-key-here-please",',
      replace: '  api_key: "real_production_secret_987654",',
    },
  ]);
  assert.equal(secretPatch.ok, true);
  const criticalFindings = reviewStaticContent(secretPatch.nextContent);
  assert.equal(criticalFindings.some((f) => f.severity === 'critical'), true);

  const asyncPatch = applySurgicalEdits('export function run() {\n  return 1;\n}\n', [
    {
      search: 'export function run() {\n  return 1;\n}',
      replace: 'export async function run() {\n  return await fetch("/status");\n}',
    },
  ]);
  assert.equal(asyncPatch.ok, true);
  const warnFindings = reviewStaticContent(asyncPatch.nextContent);
  assert.equal(warnFindings.some((f) => f.severity === 'warning'), true);
});

test('blocks degenerate prose repetition loops while allowing normal code', () => {
  const repeatedParagraph =
    'Il viaggiatore si propone di riflettere sul suo passato e sul futuro ogni giorno.';
  const loopingBook = [
    '# Introduzione',
    repeatedParagraph,
    repeatedParagraph,
    repeatedParagraph,
    repeatedParagraph,
  ].join('\n\n');
  const findings = reviewStaticContent(loopingBook);
  assert.equal(findings.some((f) => f.severity === 'critical'), true);

  const normalCode = [
    'import { a } from "./a";',
    'import { b } from "./b";',
    'const x = "some long non-secret description string value";',
    'const y = "some long non-secret description string value";',
  ].join('\n');
  assert.deepEqual(reviewStaticContent(normalCode), []);
});

test('repairRustSelfImports rimuove i nomi importati che il file definisce già (E0603)', () => {
  const parser = [
    'use crate::report::{ReportBuilder, Spesa};',
    'use std::io::{BufRead, BufReader};',
    '',
    'pub struct Spesa {',
    '    pub data: String,',
    '}',
  ].join('\n');
  const parserFixed = repairRustSelfImports(parser, 'src/parser.rs');
  assert.ok(parserFixed.includes('use crate::report::ReportBuilder;'), parserFixed);
  assert.ok(!/report::\{[^}]*Spesa/.test(parserFixed), parserFixed);
  // import legittimi (nessun nome definito localmente) restano invariati
  assert.ok(parserFixed.includes('use std::io::{BufRead, BufReader};'));

  const report = ['use crate::parser::{Spesa, ReportBuilder};', '', 'pub struct ReportBuilder;'].join(
    '\n'
  );
  const reportFixed = repairRustSelfImports(report, 'src/report.rs');
  assert.equal(reportFixed, 'use crate::parser::Spesa;\n\npub struct ReportBuilder;');

  // file non-Rust e import dentro `mod { ... }` non vengono toccati
  assert.equal(repairRustSelfImports(parser, 'app.js'), parser);
  const nested = [
    'use crate::a::Thing;',
    '',
    'mod tests {',
    '    use crate::a::Thing;',
    '}',
  ].join('\n');
  assert.equal(repairRustSelfImports(nested, 'src/x.rs'), nested);
});

test('stripDanglingCargoTargets rimuove i target con path inesistente', () => {
  const cargo = [
    '[package]',
    'name = "spesecsv"',
    '',
    '[[bin]]',
    'name = "spesecsv"',
    'path = "src/main.rs"',
    '',
    '[[test]]',
    'name = "spesecsv_tests"',
    'path = "tests/integration.rs"',
  ].join('\n');
  const res = stripDanglingCargoTargets(cargo, (p) => p === 'tests/integration.rs');
  assert.deepEqual(res.removed, ['test:tests/integration.rs']);
  assert.ok(res.content.includes('path = "src/main.rs"'));
  assert.ok(!res.content.includes('tests/integration.rs'));
  assert.ok(!res.content.includes('[[test]]'));
});

test('repairRustIntegrationTestCrateRefs riscrive `crate::` verso il crate del package', () => {
  const test = [
    'use crate::parser::{CsvParser, Spesa};',
    'use std::fs;',
    '',
    'mod helpers;',
    '',
    'fn f() {',
    '    let _ = crate::parser::CsvParser::new();',
    '    crate::helpers::setup();',
    '}',
  ].join('\n');
  const fixed = repairRustIntegrationTestCrateRefs(test, 'tests/integration.rs', 'spesecsv');
  // il crate della libreria sostituisce `crate::` in entrambe le forme (use + path)
  assert.ok(fixed.includes('use spesecsv::parser::{CsvParser, Spesa};'), fixed);
  assert.ok(fixed.includes('let _ = spesecsv::parser::CsvParser::new();'), fixed);
  // `use` std e modulo dichiarato localmente (`mod helpers;`) restano invariati
  assert.ok(fixed.includes('use std::fs;'));
  assert.ok(fixed.includes('crate::helpers::setup();'), fixed);
  assert.ok(!fixed.includes('spesecsv::helpers'), fixed);
  // nomi con trattino normalizzati (`-`→`_`)
  assert.ok(
    repairRustIntegrationTestCrateRefs('use crate::a::B;', 'tests/x.rs', 'my-crate').includes(
      'use my_crate::a::B;'
    )
  );
  // fuori da `tests/` (es. `src/`) nessuna riscrittura: `crate::` è corretto lì
  const src = 'use crate::parser::Spesa;';
  assert.equal(repairRustIntegrationTestCrateRefs(src, 'src/main.rs', 'spesecsv'), src);
  assert.equal(repairRustIntegrationTestCrateRefs(src, 'src/tests/helper.rs', 'spesecsv'), src);
  // file non-Rust invariati
  assert.equal(repairRustIntegrationTestCrateRefs(src, 'tests/x.js', 'spesecsv'), src);
});

test('repairRustHashMapGetAssertions aggiunge `&` al literal confrontato con `get().unwrap()` (E0277)', () => {
  const src = [
    'fn f() {',
    '    assert_eq!(builder.totale_per_categoria.get("Alimentari").unwrap(), 80.0);',
    '    assert_ne!(map.get("x").unwrap(), 3);',
    '    assert_eq!(1.0, map.get("y").expect("missing"));',
    '    assert_eq!(map.get("z").copied().unwrap(), 4.0);',
    '    assert_eq!(a, b);',
    '}',
  ].join('\n');
  const fixed = repairRustHashMapGetAssertions(src, 'src/report.rs');
  assert.ok(
    fixed.includes(
      'assert_eq!(builder.totale_per_categoria.get("Alimentari").unwrap(), &80.0);'
    ),
    fixed
  );
  assert.ok(fixed.includes('assert_ne!(map.get("x").unwrap(), &3);'), fixed);
  assert.ok(fixed.includes('assert_eq!(&1.0, map.get("y").expect("missing"));'), fixed);
  // `.copied()` restituisce un valore (non un riferimento): nessuna `&` aggiunta
  assert.ok(fixed.includes('assert_eq!(map.get("z").copied().unwrap(), 4.0);'), fixed);
  // confronto già omogeneo invariato
  assert.ok(fixed.includes('assert_eq!(a, b);'), fixed);
  // file non-Rust invariato
  assert.equal(repairRustHashMapGetAssertions(src, 'src/report.py'), src);
});

test('repairRustPrivateStructFields rende `pub` i campi letti da altri moduli (E0616)', () => {
  const src = [
    'pub struct ReportBuilder {',
    '    spesa_totale: f64,',
    '    totale_per_categoria: HashMap<String, f64>,',
    '    interno: usize,',
    '}',
  ].join('\n');
  const external = new Set(['spesa_totale', 'totale_per_categoria']);
  const fixed = repairRustPrivateStructFields(src, 'src/report.rs', external);
  assert.ok(fixed.includes('pub spesa_totale: f64,'), fixed);
  assert.ok(fixed.includes('pub totale_per_categoria: HashMap<String, f64>,'), fixed);
  // campo non letto altrove: resta privato
  assert.ok(fixed.includes('    interno: usize,'), fixed);

  // campo già `pub`: nessuna doppia promozione
  const alreadyPub = 'pub struct A {\n    pub x: i32,\n}';
  assert.equal(repairRustPrivateStructFields(alreadyPub, 'src/a.rs', new Set(['x'])), alreadyPub);

  // nessun accesso esterno noto: invariato
  assert.equal(repairRustPrivateStructFields(src, 'src/report.rs', new Set()), src);

  // file non-Rust: invariato
  assert.equal(repairRustPrivateStructFields(src, 'src/report.py', external), src);
});

test('repairRustUndeclaredStdTypes inserisce l’import dei tipi std usati senza `use` (E0433)', () => {
  const src = [
    'use spesecsv::parser::CsvParser;',
    '',
    'fn read(p: &str) -> std::io::Result<()> {',
    '    let f = File::open(p)?;',
    '    let counts: HashMap<String, usize> = HashMap::new();',
    '    let mut reader = BufReader::new(f);',
    '    let _ = (&counts, &mut reader);',
    '    Ok(())',
    '}',
  ].join('\n');
  const fixed = repairRustUndeclaredStdTypes(src, 'tests/integration.rs');
  assert.ok(fixed.includes('use std::fs::File;'), fixed);
  assert.ok(fixed.includes('use std::collections::HashMap;'), fixed);
  assert.ok(fixed.includes('use std::io::BufReader;'), fixed);
  // inserito dopo l'ultimo `use` di primo livello
  assert.ok(fixed.indexOf('use std::fs::File;') > fixed.indexOf('use spesecsv::parser::CsvParser;'));

  // già importato: nessun duplicato
  const already = 'use std::fs::File;\n\nfn f() { let _ = File::open("x"); }';
  assert.equal(repairRustUndeclaredStdTypes(already, 'src/a.rs'), already);

  // tipo definito localmente: non viene importato
  const local = 'pub struct File;\n\nfn f() { let _ = File; }';
  assert.equal(repairRustUndeclaredStdTypes(local, 'src/a.rs'), local);

  // riferimento qualificato (`std::fs::File`) non genera import
  const qualified = 'fn f() -> std::fs::File { std::fs::File::open("x").unwrap() }';
  assert.equal(repairRustUndeclaredStdTypes(qualified, 'src/a.rs'), qualified);

  // modulo sbagliato: `File` importato da `std::io` viene spostato a `std::fs` (E0432)
  const wrongModule = 'use std::io::{Write, File};\n\nfn f() { let _ = File::open("x"); }';
  assert.equal(
    repairRustUndeclaredStdTypes(wrongModule, 'tests/integration.rs'),
    'use std::io::Write;\nuse std::fs::File;\n\nfn f() { let _ = File::open("x"); }'
  );

  // import da crate di terze parti: nessuna riscrittura (nessun falso positivo)
  const thirdParty = 'use mycrate::io::File;\n\nfn f() { let _ = File::open("x"); }';
  assert.equal(repairRustUndeclaredStdTypes(thirdParty, 'src/a.rs'), thirdParty);

  // file non-Rust invariato
  assert.equal(repairRustUndeclaredStdTypes(src, 'tests/integration.py'), src);
});
