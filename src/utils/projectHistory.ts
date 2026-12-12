import { AgentChatMessage } from '../types';

const PROJECT_HISTORY_PREFIX = 'synd_ai_project_chat_v1_';
const LAST_PROJECT_KEY = 'synd_ai_last_project_root_v1';
const MAX_PERSISTED_MESSAGES = 60;

function hashProjectPath(projectRoot: string): string {
  const normalized = projectRoot.trim().replace(/[\\/]+$/, '');
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function sanitizeMessageForStorage(msg: AgentChatMessage): AgentChatMessage {
  const sanitizedAttachments = msg.attachments?.map((att) => ({
    ...att,
    previewUrl: undefined,
    base64: undefined,
    textContent:
      att.textContent && att.textContent.length > 600
        ? `${att.textContent.slice(0, 600)}...`
        : att.textContent,
  }));

  const sanitizedPlan = msg.plan
    ? {
        ...msg.plan,
        prompt:
          msg.plan.prompt.length > 800
            ? `${msg.plan.prompt.slice(0, 800)}...`
            : msg.plan.prompt,
        status:
          msg.plan.status === 'executing'
            ? ('completed' as const)
            : msg.plan.status,
      }
    : undefined;

  return {
    ...msg,
    content: msg.content.length > 4000 ? `${msg.content.slice(0, 4000)}\n...` : msg.content,
    attachments: sanitizedAttachments,
    plan: sanitizedPlan,
  };
}

export function loadProjectChatHistory(projectRoot: string): AgentChatMessage[] {
  if (!projectRoot.trim()) return [];
  try {
    const raw = localStorage.getItem(`${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is AgentChatMessage =>
        Boolean(item && typeof item.id === 'string' && typeof item.content === 'string')
    );
  } catch {
    return [];
  }
}

export function saveProjectChatHistory(
  projectRoot: string,
  messages: AgentChatMessage[]
): void {
  if (!projectRoot.trim()) return;
  try {
    const compacted = messages
      .slice(-MAX_PERSISTED_MESSAGES)
      .map(sanitizeMessageForStorage);
    localStorage.setItem(
      `${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`,
      JSON.stringify(compacted)
    );
  } catch {
    // Fallback con meno messaggi se localStorage è pieno
    try {
      const minimal = messages.slice(-20).map(sanitizeMessageForStorage);
      localStorage.setItem(
        `${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`,
        JSON.stringify(minimal)
      );
    } catch {
      // Ignora errori quota localStorage
    }
  }
}

export function clearProjectChatHistory(projectRoot: string): void {
  if (!projectRoot.trim()) return;
  try {
    localStorage.removeItem(`${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`);
  } catch {
    // Ignora
  }
}

export function saveLastOpenedProjectPath(projectRoot: string): void {
  if (!projectRoot.trim()) return;
  try {
    localStorage.setItem(LAST_PROJECT_KEY, projectRoot.trim());
  } catch {
    // Ignora
  }
}

export function clearLastOpenedProjectPath(): void {
  try {
    localStorage.removeItem(LAST_PROJECT_KEY);
  } catch {
    // Ignora
  }
}

export function loadLastOpenedProjectPath(): string | null {
  try {
    const val = localStorage.getItem(LAST_PROJECT_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}
