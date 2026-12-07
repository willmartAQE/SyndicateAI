import React from 'react';
import { AgentChatTerminalPane } from './AgentChatTerminalPane';
import { AgentEditorDiffPane } from './AgentEditorDiffPane';
import { AgentFileExplorer } from './AgentFileExplorer';
import { SandboxTerminalPanel } from './SandboxTerminalPanel';

export const AgentWorkspace: React.FC = () => {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[240px_1fr_340px] xl:grid-cols-[260px_1fr_380px]">
      <div className="min-h-0 overflow-hidden">
        <AgentFileExplorer />
      </div>
      <div className="flex min-h-0 flex-col overflow-hidden">
        <div className="min-h-0 flex-1 overflow-hidden">
          <AgentEditorDiffPane />
        </div>
        <SandboxTerminalPanel />
      </div>
      <div className="min-h-0 overflow-hidden">
        <AgentChatTerminalPane />
      </div>
    </div>
  );
};

