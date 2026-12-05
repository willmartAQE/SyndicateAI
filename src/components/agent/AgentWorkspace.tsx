import React from 'react';
import { AgentChatTerminalPane } from './AgentChatTerminalPane';
import { AgentEditorDiffPane } from './AgentEditorDiffPane';
import { AgentFileExplorer } from './AgentFileExplorer';

export const AgentWorkspace: React.FC = () => {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[260px_1fr_360px] xl:grid-cols-[290px_1fr_400px]">
      <div className="min-h-0 overflow-hidden">
        <AgentFileExplorer />
      </div>
      <div className="min-h-0 overflow-hidden">
        <AgentEditorDiffPane />
      </div>
      <div className="min-h-0 overflow-hidden">
        <AgentChatTerminalPane />
      </div>
    </div>
  );
};

