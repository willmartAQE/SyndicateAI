// Adattatore "progetto attivo" per l'extension host (Fase 2, affondo 2.5c).
//
// In Tauri il project root viveva nel backend (`AgentState.project_root`) e
// `get_active_project_root` lo iniettava nei comandi project-scoped. Il sidecar
// `syndicate-core` è **senza stato**: ogni comando confinato al progetto riceve
// `projectRoot` nel payload (cfr. `core/src/handlers.rs`). Questo adattatore
// riproduce `AgentState.project_root` davanti all'`invoke` del `CoreBridge`:
//   - `open_project_folder` (che il core non espone) è interpretato come
//     `get_project_tree` con la root scelta e la root resta memorizzata;
//   - `projectRoot` è iniettato nei comandi core project-scoped che ne sono privi.
// Puro Node (nessuna dipendenza da `vscode`), testabile in isolamento.

export type ProjectInvoke = <T = unknown>(
  name: string,
  args?: Record<string, unknown>
) => Promise<T>;

/**
 * Comandi di `syndicate-core` confinati al project root: richiedono `projectRoot`
 * nel payload (cfr. `core/src/handlers.rs`). `open_project_folder` è escluso perché
 * il core non lo espone: lo sintetizza l'adattatore a partire da `path`.
 */
export const PROJECT_SCOPED_COMMANDS: ReadonlySet<string> = new Set([
  'read_file',
  'write_file',
  'delete_file',
  'create_directory',
  'get_project_tree',
  'build_project_context',
  'run_parallel_cpu_validation',
  'run_project_runtime_smoke_test',
  'search_in_files',
  'run_terminal_command',
  'init_git_if_needed',
  'create_checkpoint',
  'get_diff_since_checkpoint',
  'rollback_to_checkpoint',
  'accept_changes',
  'index_project_rag',
  'query_project_rag',
  'get_rag_status',
  'clear_project_rag',
  'get_project_dataset_stats',
  'append_dataset_examples',
  'export_project_dataset',
  'run_local_lora_training',
]);

/**
 * Avvolge l'`invoke` del `CoreBridge` riproducendo lo stato `project_root` che in
 * Tauri viveva nel backend. Se un comando project-scoped non porta con sé una
 * `projectRoot` esplicita, si usa la root aperta o — in subordine — quella fornita
 * da `fallbackRoot` (di norma `getActiveAgentProjectRoot`).
 */
export class ProjectAdapter {
  private activeProjectRoot: string | undefined;

  constructor(
    private readonly rawInvoke: ProjectInvoke,
    private readonly fallbackRoot?: () => string | undefined
  ) {}

  /** Root del progetto attivo: quella aperta, altrimenti quella del fallback. */
  getProjectRoot(): string | undefined {
    return this.activeProjectRoot ?? this.fallbackRoot?.();
  }

  /** `invoke` con iniezione di `projectRoot` e sintesi di `open_project_folder`. */
  readonly invoke: ProjectInvoke = async (name, args) => {
    if (name === 'open_project_folder') {
      const path = typeof args?.path === 'string' ? args.path.trim() : '';
      if (!path) {
        throw new Error('open_project_folder: parametro "path" mancante.');
      }
      this.activeProjectRoot = path;
      return this.rawInvoke('get_project_tree', { projectRoot: path });
    }

    if (PROJECT_SCOPED_COMMANDS.has(name)) {
      const explicit =
        typeof args?.projectRoot === 'string' && args.projectRoot ? args.projectRoot : undefined;
      const projectRoot = explicit ?? this.getProjectRoot();
      if (!projectRoot) {
        throw new Error(`Nessun progetto aperto: impossibile eseguire "${name}".`);
      }
      return this.rawInvoke(name, { ...(args ?? {}), projectRoot });
    }

    return this.rawInvoke(name, args);
  };
}
