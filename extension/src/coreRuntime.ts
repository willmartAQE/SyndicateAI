// Adattatore dell'extension host per l'orchestrazione (Fase 2, affondi 2.3b/2.5c).
//
// Instrada `invoke`/`listen` del frontend (via il registry `rpcRuntime`) sul
// [`CoreBridge`] che parla col sidecar, e inietta lo storage host-specifico
// (`globalState`). Dopo `installCoreRuntime`, `tauriBridge`/`useAppStore` girano
// invariati nell'extension host (spec §3.4, §4).
//
// `invoke` passa dal [`ProjectAdapter`]: il sidecar è senza stato, quindi la root
// del progetto attivo (in Tauri `AgentState.project_root`) va iniettata nei
// comandi project-scoped e `open_project_folder` va sintetizzato.

import type * as vscode from 'vscode';
import { CoreBridge } from './coreBridge';
import { installOrchestration, getActiveAgentProjectRoot } from './orchestration';
import { ProjectAdapter } from './projectAdapter';

export function installCoreRuntime(
  bridge: CoreBridge,
  context: vscode.ExtensionContext
): ProjectAdapter {
  const projectAdapter = new ProjectAdapter(
    <T>(name: string, args?: Record<string, unknown>) => bridge.invoke<T>(name, args),
    getActiveAgentProjectRoot
  );
  installOrchestration({
    invoke: projectAdapter.invoke,
    listen: <T>(event: string, handler: (e: { event: string; payload: T }) => void) =>
      bridge.listen<T>(event, handler),
    keyValueStore: {
      getItem: (key) => context.globalState.get<string>(key) ?? null,
      setItem: (key, value) => {
        void context.globalState.update(key, value);
      },
      removeItem: (key) => {
        void context.globalState.update(key, undefined);
      },
    },
  });
  return projectAdapter;
}
