import { AgentChatMessage } from '../types';
import { redactSensitive } from './memoryDefense';
import { getKeyValueStore } from './runtimeEnv';

const PROJECT_HISTORY_PREFIX = 'synd_ai_project_chat_v1_';
const LAST_PROJECT_KEY = 'synd_ai_last_project_root_v1';
const MAX_PERSISTED_MESSAGES = 60;

export function hashProjectPath(projectRoot: string): string {
  const normalized = projectRoot.trim().replace(/[\\/]+$/, '');
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function sanitizeMessageForStorage(msg: AgentChatMessage): AgentChatMessage {
  const sanitizedAttachments = msg.attachments?.map((att) => {
    const cleanAttText = att.textContent
      ? redactSensitive(att.textContent).redacted
      : att.textContent;
    return {
      ...att,
      previewUrl: undefined,
      base64: undefined,
      textContent:
        cleanAttText && cleanAttText.length > 600
          ? `${cleanAttText.slice(0, 600)}...`
          : cleanAttText,
    };
  });

  const cleanPlanPrompt = msg.plan?.prompt
    ? redactSensitive(msg.plan.prompt).redacted
    : '';

  const sanitizedPlan = msg.plan
    ? {
        ...msg.plan,
        prompt:
          cleanPlanPrompt.length > 800
            ? `${cleanPlanPrompt.slice(0, 800)}...`
            : cleanPlanPrompt,
        status:
          msg.plan.status === 'executing'
            ? ('completed' as const)
            : msg.plan.status,
      }
    : undefined;

  const redactedContent = redactSensitive(msg.content).redacted;

  return {
    ...msg,
    content:
      redactedContent.length > 4000
        ? `${redactedContent.slice(0, 4000)}\n...`
        : redactedContent,
    attachments: sanitizedAttachments,
    plan: sanitizedPlan,
  };
}

export function loadProjectChatHistory(projectRoot: string): AgentChatMessage[] {
  if (!projectRoot.trim()) return [];
  try {
    const raw = getKeyValueStore().getItem(`${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`);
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
    getKeyValueStore().setItem(
      `${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`,
      JSON.stringify(compacted)
    );
  } catch {
    // Fallback con meno messaggi se localStorage è pieno
    try {
      const minimal = messages.slice(-20).map(sanitizeMessageForStorage);
      getKeyValueStore().setItem(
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
    getKeyValueStore().removeItem(`${PROJECT_HISTORY_PREFIX}${hashProjectPath(projectRoot)}`);
  } catch {
    // Ignora
  }
}

export function saveLastOpenedProjectPath(projectRoot: string): void {
  if (!projectRoot.trim()) return;
  try {
    getKeyValueStore().setItem(LAST_PROJECT_KEY, projectRoot.trim());
  } catch {
    // Ignora
  }
}

export function clearLastOpenedProjectPath(): void {
  try {
    getKeyValueStore().removeItem(LAST_PROJECT_KEY);
  } catch {
    // Ignora
  }
}

export function loadLastOpenedProjectPath(): string | null {
  try {
    const val = getKeyValueStore().getItem(LAST_PROJECT_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}
