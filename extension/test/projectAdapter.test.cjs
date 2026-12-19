'use strict';
// Test dell'adattatore "progetto attivo" dell'extension host (Fase 2, affondo 2.5c).
// Il sidecar `syndicate-core` è senza stato: l'adattatore riproduce
// `AgentState.project_root` sintetizzando `open_project_folder` e iniettando
// `projectRoot` nei comandi project-scoped. Puro Node (nessuna dipendenza `vscode`).

const test = require('node:test');
const assert = require('node:assert/strict');
const { ProjectAdapter, PROJECT_SCOPED_COMMANDS } = require('../out/projectAdapter.js');

/** `invoke` finto che registra le chiamate e le rimanda indietro. */
function recordingInvoke() {
  const calls = [];
  const invoke = async (name, args) => {
    calls.push({ name, args });
    return { name, args };
  };
  return { calls, invoke };
}

test('open_project_folder: sintetizza get_project_tree e memorizza la root', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke);

  const result = await adapter.invoke('open_project_folder', { path: '/tmp/p' });

  assert.equal(raw.calls.length, 1);
  assert.deepEqual(raw.calls[0], { name: 'get_project_tree', args: { projectRoot: '/tmp/p' } });
  assert.equal(adapter.getProjectRoot(), '/tmp/p');
  assert.deepEqual(result, { name: 'get_project_tree', args: { projectRoot: '/tmp/p' } });
});

test('inietta projectRoot nei comandi project-scoped', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke);
  await adapter.invoke('open_project_folder', { path: '/tmp/p' });
  raw.calls.length = 0;

  await adapter.invoke('read_file', { path: 'a.ts' });

  assert.deepEqual(raw.calls[0], {
    name: 'read_file',
    args: { path: 'a.ts', projectRoot: '/tmp/p' },
  });
});

test('projectRoot esplicito ha precedenza sulla root attiva', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke);
  await adapter.invoke('open_project_folder', { path: '/tmp/p' });
  raw.calls.length = 0;

  await adapter.invoke('read_file', { path: 'a.ts', projectRoot: '/altro' });

  assert.equal(raw.calls[0].args.projectRoot, '/altro');
});

test('i comandi non project-scoped passano invariati', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke);

  await adapter.invoke('ping', { value: 1 });

  assert.deepEqual(raw.calls[0], { name: 'ping', args: { value: 1 } });
});

test('fallback store: usa la root del progetto attivo senza open esplicito', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke, () => '/tmp/store');

  await adapter.invoke('get_project_tree');

  assert.deepEqual(raw.calls[0], {
    name: 'get_project_tree',
    args: { projectRoot: '/tmp/store' },
  });
  assert.equal(adapter.getProjectRoot(), '/tmp/store');
});

test('senza root, un comando project-scoped fallisce', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke);

  await assert.rejects(
    () => adapter.invoke('read_file', { path: 'a.ts' }),
    /Nessun progetto aperto/
  );
});

test('open_project_folder senza path viene rifiutato', async () => {
  const raw = recordingInvoke();
  const adapter = new ProjectAdapter(raw.invoke);

  await assert.rejects(() => adapter.invoke('open_project_folder', {}), /path/);
});

test('PROJECT_SCOPED_COMMANDS copre i comandi usati dal flusso agente/palette', () => {
  const expected = [
    'read_file',
    'write_file',
    'delete_file',
    'create_directory',
    'get_project_tree',
    'build_project_context',
    'search_in_files',
    'run_terminal_command',
    'init_git_if_needed',
    'create_checkpoint',
    'get_diff_since_checkpoint',
    'rollback_to_checkpoint',
    'accept_changes',
    'index_project_rag',
    'get_project_dataset_stats',
    'run_local_lora_training',
  ];
  for (const name of expected) {
    assert.ok(PROJECT_SCOPED_COMMANDS.has(name), `manca ${name}`);
  }
});
