import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  X,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { useAppStore } from '../../store/useAppStore';
import { AgentPendingChange, ProjectTreeNode } from '../../types';

interface TreeItemProps {
  node: ProjectTreeNode;
  depth: number;
  selectedPath: string | null;
  pendingChanges: Record<string, AgentPendingChange>;
  onSelectFile: (relPath: string) => void;
}

const TreeItem: React.FC<TreeItemProps> = ({
  node,
  depth,
  selectedPath,
  pendingChanges,
  onSelectFile,
}) => {
  const [expanded, setExpanded] = useState(depth < 1);
  const pending = pendingChanges[node.relativePath];
  const isSelected = selectedPath === node.relativePath;

  const statusColor =
    pending?.status === 'pending'
      ? 'text-amber-300'
      : pending?.status === 'accepted'
        ? 'text-emerald-300'
        : pending?.action === 'delete'
          ? 'text-rose-400 line-through'
          : isSelected
            ? 'text-cyan-200'
            : 'text-slate-300';

  if (node.isDir) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs text-slate-300 transition hover:bg-slate-800/70"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
          <span className="truncate font-medium">{node.name}</span>
        </button>
        {expanded && (
          <div>
            {node.children.map((child) => (
              <TreeItem
                key={child.relativePath}
                node={child}
                depth={depth + 1}
                selectedPath={selectedPath}
                pendingChanges={pendingChanges}
                onSelectFile={onSelectFile}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSelectFile(node.relativePath)}
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
      className={`flex w-full items-center justify-between gap-2 rounded py-1 pr-2 text-left text-xs transition ${
        isSelected
          ? 'bg-cyan-500/15 ring-1 ring-cyan-500/40'
          : 'hover:bg-slate-800/60'
      }`}
    >
      <span className={`flex min-w-0 items-center gap-1.5 ${statusColor}`}>
        <FileCode2 className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{node.name}</span>
      </span>
      {pending && (
        <span
          className={`shrink-0 rounded px-1 py-0.2 text-[9px] font-bold uppercase ${
            pending.status === 'pending'
              ? 'bg-amber-500/20 text-amber-300'
              : 'bg-emerald-500/20 text-emerald-300'
          }`}
          title={pending.status}
        >
          {pending.action === 'create' ? 'NEW' : pending.status === 'pending' ? 'DIFF' : 'OK'}
        </span>
      )}
    </button>
  );
};

export const AgentFileExplorer: React.FC = () => {
  const {
    language,
    agentProjectOverview,
    agentSelectedFilePath,
    agentPendingChanges,
    agentIsBusy,
    agentIsRefreshing,
    ollamaStatus,
    ragStatus,
    ragIndexing,
    ragInstallingModel,
    codeBlocks,
    activeCodeBlockId,
    openAgentProject,
    closeAgentProject,
    refreshAgentProjectTree,
    reindexProjectRag,
    installRagEmbeddingModel,
    selectAgentFile,
    setActiveCodeBlock,
    acceptAllAgentChanges,
    rollbackAgentCheckpoint,
  } = useAppStore();

  const [justRefreshed, setJustRefreshed] = useState(false);

  const t = TRANSLATIONS[language].agent;
  const changesList = Object.values(agentPendingChanges);
  const pendingCount = changesList.filter((c) => c.status === 'pending').length;

  const handleManualRefresh = async () => {
    await refreshAgentProjectTree();
    setJustRefreshed(true);
    window.setTimeout(() => setJustRefreshed(false), 1600);
  };

  return (
    <aside className="flex h-full flex-col border-r border-slate-800/90 bg-[#070b14]">
      {/* Header Explorer */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 px-3">
        <div className="min-w-0 flex items-center gap-1.5">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {agentProjectOverview ? agentProjectOverview.projectName : t.explorerTitle}
          </p>
          {agentProjectOverview && (
            <span className="hidden shrink-0 font-mono text-[10px] text-slate-500 xl:inline">
              {agentProjectOverview.totalFiles}f
              {justRefreshed ? ` · ${t.refreshedBadge}` : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => void openAgentProject()}
            disabled={agentIsBusy}
            title={t.openProject}
            className="text-slate-300 hover:text-cyan-300"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </Button>
          {agentProjectOverview && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => void handleManualRefresh()}
                disabled={agentIsRefreshing || agentIsBusy}
                title={t.refreshTree}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${agentIsRefreshing ? 'animate-spin text-cyan-300' : ''}`}
                />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  if (
                    Object.values(agentPendingChanges).some((change) => change.status === 'pending') &&
                    !window.confirm(t.closeProjectPendingConfirm)
                  ) {
                    return;
                  }
                  closeAgentProject();
                }}
                disabled={agentIsBusy || agentIsRefreshing}
                title={t.closeProject}
                aria-label={t.closeProject}
                className="hover:text-rose-300"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Checkpoint & batch actions */}
      {agentProjectOverview && (changesList.length > 0 || agentProjectOverview.checkpointSha) && (
        <div className="space-y-1.5 border-b border-slate-800/70 bg-slate-950/60 px-3 py-2">
          {agentProjectOverview.checkpointSha && (
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span className="inline-flex items-center gap-1 font-mono text-emerald-300">
                <GitBranch className="h-3 w-3" />
                {agentProjectOverview.checkpointSha.slice(0, 7)}
              </span>
              {pendingCount > 0 && (
                <span className="font-semibold text-amber-300">
                  {pendingCount} {t.pendingBadge}
                </span>
              )}
            </div>
          )}

          {changesList.length > 0 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void acceptAllAgentChanges()}
                disabled={agentIsBusy}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-emerald-600/85 px-2 py-1 text-[10px] font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Check className="h-3 w-3" />
                {pendingCount > 0 ? `${t.acceptAll} (${pendingCount})` : t.commitChangesBtn}
              </button>
              <button
                type="button"
                onClick={() => void rollbackAgentCheckpoint()}
                disabled={agentIsBusy}
                className="inline-flex items-center justify-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[10px] font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                title={t.rollbackTooltip}
              >
                <RotateCcw className="h-3 w-3" />
                {t.undoBtn}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Albero file, snippet Scratchpad o stato vuoto */}
      <div className="flex-1 overflow-y-auto px-1.5 py-2">
        {!agentProjectOverview ? (
          <div className="flex h-full flex-col">
            {codeBlocks.length > 0 && (
              <div className="mb-3 space-y-1 border-b border-slate-800/80 pb-3">
                <p className="px-2 text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                  {t.scratchpadSnippetsTitle} ({codeBlocks.length})
                </p>
                {codeBlocks.map((blk, idx) => {
                  const isActive =
                    blk.id === activeCodeBlockId ||
                    (!activeCodeBlockId && idx === codeBlocks.length - 1);
                  const label = blk.filenameHint || `snippet-${idx + 1}.${blk.language || 'txt'}`;
                  return (
                    <button
                      key={blk.id}
                      type="button"
                      onClick={() => setActiveCodeBlock(blk.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs transition ${
                        isActive
                          ? 'bg-cyan-500/15 text-cyan-200 ring-1 ring-cyan-500/40'
                          : 'text-slate-300 hover:bg-slate-800/60'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                        <span className="truncate font-mono">{label}</span>
                      </span>
                      <span className="shrink-0 rounded bg-slate-800 px-1 text-[9px] uppercase text-slate-400">
                        {blk.language}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-1 flex-col items-center justify-center px-4 text-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-cyan-400">
                <FolderOpen className="h-5 w-5" />
              </div>
              <p className="text-xs font-semibold text-slate-200">{t.emptyExplorerTitle}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                {t.emptyExplorerDesc}
              </p>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => void openAgentProject()}
                className="mt-3"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t.openProject}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-0.5">
            {agentProjectOverview.tree.map((node) => (
              <TreeItem
                key={node.relativePath}
                node={node}
                depth={0}
                selectedPath={agentSelectedFilePath}
                pendingChanges={agentPendingChanges}
                onSelectFile={(rel) => void selectAgentFile(rel)}
              />
            ))}
          </div>
        )}
      </div>

      {agentProjectOverview && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-slate-800/90 bg-[#060911] px-2.5 text-[10px]">
          <div className="flex min-w-0 items-center gap-1.5 text-slate-400">
            <Database className="h-3 w-3 shrink-0 text-cyan-400" />
            {ragIndexing ? (
              <span className="truncate text-cyan-300">{t.ragIndexingLabel}</span>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <span className="font-mono text-slate-300">
                  RAG {ragStatus?.totalChunks ?? 0} {t.ragChunksLabel}
                </span>
                <Badge variant={ragStatus?.semanticEnabled ? 'success' : 'muted'}>
                  {ragStatus?.semanticEnabled ? t.ragSemanticBadge : t.ragBm25Badge}
                </Badge>
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {ollamaStatus.running && ragStatus && !ragStatus.semanticEnabled && (
              <button
                type="button"
                onClick={() => void installRagEmbeddingModel()}
                disabled={ragInstallingModel || ragIndexing}
                className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-45"
                title={ragStatus.recommendedModel}
              >
                {ragInstallingModel ? '...' : t.ragInstallEmbedBtn}
              </button>
            )}
            <button
              type="button"
              onClick={() => void reindexProjectRag(true)}
              disabled={ragIndexing}
              className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300 disabled:opacity-45"
              title={t.ragReindexTooltip}
            >
              <RefreshCw className={`h-3 w-3 ${ragIndexing ? 'animate-spin text-cyan-300' : ''}`} />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
