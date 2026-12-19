'use strict';
// Test d'integrazione del gruppo Progetto/FS (Fase 1): operazioni su file
// confinate al project root, albero progetto e contesto System Prompt esposti
// via RPC dal binario `syndicate-core`. Esercita la catena completa contro una
// cartella temporanea reale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CoreRpcClient } = require('../out/coreRpcClient.js');

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-proj-rpc-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"demo"}\n');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'index.js'), "console.log('hi');\n");
  // Rumore che deve essere escluso dalla scansione.
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'junk.js'), 'junk\n');
  fs.writeFileSync(path.join(root, '.syndrules'), 'Always use TypeScript strict mode.\n');
  return root;
}

test('filesystem/FS e contesto progetto via RPC contro syndicate-core', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  const client = new CoreRpcClient({
    binPath: BIN,
    env: { SYNDICATE_HEARTBEAT_MS: '600000' },
  });
  client.on('error', () => {});
  t.after(() => client.dispose());
  client.start();

  const root = makeProject();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  await t.test('write_file/read_file/create_directory/delete_file', async () => {
    const written = await client.request('write_file', {
      projectRoot: root,
      path: 'src/nuovo.txt',
      content: 'ciao\n',
    });
    assert.equal(written.relativePath, 'src/nuovo.txt');
    assert.equal(written.created, true);
    assert.equal(written.bytesWritten, 5);

    const read = await client.request('read_file', {
      projectRoot: root,
      path: 'src/nuovo.txt',
    });
    assert.equal(read.content, 'ciao\n');
    assert.equal(read.relativePath, 'src/nuovo.txt');
    assert.equal(read.lineCount, 1);

    const dir = await client.request('create_directory', {
      projectRoot: root,
      path: 'docs/sub',
    });
    assert.equal(dir, 'docs/sub');
    assert.ok(fs.existsSync(path.join(root, 'docs', 'sub')));

    const deleted = await client.request('delete_file', {
      projectRoot: root,
      path: 'src/nuovo.txt',
    });
    assert.equal(deleted, 'src/nuovo.txt');
    assert.ok(!fs.existsSync(path.join(root, 'src', 'nuovo.txt')));

    // Confinamento: un path con traversal viene rifiutato dalla policy.
    await assert.rejects(
      client.request('read_file', { projectRoot: root, path: '../escape.txt' }),
      /./,
      'il traversal deve essere rifiutato'
    );
    await assert.rejects(
      client.request('read_file', { projectRoot: root, path: '.env' }),
      /./,
      'i file sensibili devono essere rifiutati'
    );
  });

  await t.test('get_project_tree esclude il rumore e conta i file', async () => {
    const tree = await client.request('get_project_tree', { projectRoot: root });
    assert.equal(tree.projectName, path.basename(root));
    assert.equal(tree.isGitRepo, false);
    // package.json + src/index.js + .syndrules (node_modules escluso).
    assert.equal(tree.totalFiles, 3);

    const lines = [];
    const walk = (nodes) => {
      for (const n of nodes) {
        lines.push(n.name);
        if (n.children && n.children.length) walk(n.children);
      }
    };
    walk(tree.tree);
    assert.ok(lines.includes('src'), 'src attesa nell albero');
    assert.ok(!lines.includes('node_modules'), 'node_modules deve essere escluso');
  });

  await t.test('build_project_context costruisce il System Prompt', async () => {
    const ctx = await client.request('build_project_context', { projectRoot: root });
    assert.equal(ctx.projectName, path.basename(root));
    assert.equal(ctx.fileCount, 3);
    assert.ok(ctx.treeText.includes('src'));
    assert.ok(ctx.promptContext.includes('Project structure:'));
    assert.ok(
      ctx.promptContext.includes('--- FILE: package.json ---'),
      'package.json deve comparire tra i main files'
    );
    assert.ok(ctx.projectRules && ctx.projectRules.includes('TypeScript strict mode'));
    assert.ok(ctx.promptContext.includes('Project rules'));
  });
});
