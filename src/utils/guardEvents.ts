import type {
  AgentChatMessage,
  AgentGuardEvent,
  AgentGuardKind,
  Language,
} from '../types';

/**
 * Fase 1 (Pilastro 3) — Trasparenza Radicale delle Guardie Deterministiche.
 *
 * Trasforma i blocchi deterministici del Senior Supervisor (`commitWriteToProject`)
 * in eventi strutturati, bilingui (IT/EN), 100% JSON-serializzabili (compatibili
 * con `PresentationSnapshot` dell'estensione VS Code) e coalesciati `×N` per
 * `(planId, kind, filePath)` cosi' da evitare spam durante i retry del modello.
 */

interface GuardCopyEntry {
  titleIt: string;
  titleEn: string;
  hintIt: string;
  hintEn: string;
}

const GUARD_COPY: Readonly<Record<AgentGuardKind, GuardCopyEntry>> = Object.freeze({
  api_contract: {
    titleIt: 'API Contract Guard attivato',
    titleEn: 'API Contract Guard triggered',
    hintIt:
      'Modifica non autorizzata alla firma pubblica bloccata. Nuovo tentativo mantenendo intatta la firma esportata.',
    hintEn:
      'Unauthorized public signature mutation blocked. Retrying while preserving the exported API contract.',
  },
  test_contract: {
    titleIt: 'Test Contract Guard attivato',
    titleEn: 'Test Contract Guard triggered',
    hintIt:
      'Protetto il runner/framework di test del progetto. Il modello deve importare il runner esistente senza globali non dichiarate.',
    hintEn:
      'Protected project test runner contract. Retrying with explicit imports from the project test runner.',
  },
  symptom_masking: {
    titleIt: 'Symptom Masking Guard attivato',
    titleEn: 'Symptom Masking Guard triggered',
    hintIt:
      'Bloccato tentativo di mascherare il bug rifiutando un input valido con un throw. Richiesta correzione del calcolo.',
    hintEn:
      'Blocked attempt to mask the defect by throwing on valid reported input. Requiring root-cause calculation fix.',
  },
  content_diff: {
    titleIt: 'Content & Diff Guard attivato',
    titleEn: 'Content & Diff Guard triggered',
    hintIt:
      'Rilevato unified-diff incollato o manifest JSON invalido. Richiesto il contenuto completo e sintatticamente valido del file.',
    hintEn:
      'Detected pasted unified-diff or invalid JSON manifest. Requiring complete file content with valid syntax.',
  },
  dependency_mutation: {
    titleIt: 'Dependency Guard attivato',
    titleEn: 'Dependency Guard triggered',
    hintIt:
      'Bloccata aggiunta di dipendenze non richieste nel manifest. La correzione deve usare le librerie gia\' presenti.',
    hintEn:
      'Blocked unrequested dependency addition in manifest. Retrying using existing project dependencies.',
  },
  elision_shrink: {
    titleIt: 'Truncation & Elision Guard attivato',
    titleEn: 'Truncation & Elision Guard triggered',
    hintIt:
      'Bloccata scrittura troncata o con segnaposto di elisione che cancellerebbe codice esistente. Richiesta patch chirurgica o file integro.',
    hintEn:
      'Blocked truncated or elided write that would delete existing code. Requiring surgical edit or complete file.',
  },
  read_only: {
    titleIt: 'Read-Only Plan Guard attivato',
    titleEn: 'Read-Only Plan Guard triggered',
    hintIt:
      'Il piano approvato dichiara 0 file modificabili: bloccata scrittura non autorizzata sul disco.',
    hintEn:
      'Approved plan declared 0 mutable files: blocked unauthorized disk write.',
  },
  static_security: {
    titleIt: 'Static Security Guard attivato',
    titleEn: 'Static Security Guard triggered',
    hintIt:
      'Rilevato pattern critico o segreto hardcoded prima del diff. Scrittura respinta.',
    hintEn:
      'Critical static pattern or hardcoded secret detected before diff. Write rejected.',
  },
  locked_test: {
    titleIt: 'Locked Test Guard attivato',
    titleEn: 'Locked Test Guard triggered',
    hintIt:
      'Il test di regressione rosso e\' congelato in sola lettura durante lo Stadio 2: l\'agente deve correggere il codice sorgente, non il test.',
    hintEn:
      'Confirmed failing regression test is locked read-only during Stage 2: agent must fix the source code, not alter the test.',
  },
});

function cleanRawGuardReason(rawReason: string): string {
  let text = String(rawReason || '').trim();
  const colonPrefixes = [
    /^Write for "[^"]+" rejected:\s*/i,
    /^Static review blocked write to "[^"]+":\s*/i,
    /^Blocked write to "[^"]+":\s*/i,
  ];
  for (const re of colonPrefixes) {
    text = text.replace(re, '');
  }
  const guidanceTailIdx = text.indexOf(' The tests/runner are the spec:');
  if (guidanceTailIdx > 0) {
    text = text.slice(0, guidanceTailIdx);
  }
  const emitTailIdx = text.indexOf(' Emit the COMPLETE file content');
  if (emitTailIdx > 0) {
    text = text.slice(0, emitTailIdx);
  }
  const doNotAddIdx = text.indexOf(' Do not add dependencies');
  if (doNotAddIdx > 0) {
    text = text.slice(0, doNotAddIdx);
  }
  if (text.length > 260) {
    text = `${text.slice(0, 257).trimEnd()}...`;
  }
  return text || 'Deterministic guard blocked unsafe file mutation.';
}

export function buildGuardInterceptionEvent(params: {
  kind: AgentGuardKind;
  filePath: string;
  rawReason: string;
  language: Language;
  now?: number;
}): AgentGuardEvent {
  const copy = GUARD_COPY[params.kind] || GUARD_COPY.content_diff;
  const isEn = params.language === 'en';
  return {
    kind: params.kind,
    title: isEn ? copy.titleEn : copy.titleIt,
    filePath: String(params.filePath || '').trim() || '(file)',
    detail: cleanRawGuardReason(params.rawReason),
    recoveryHint: isEn ? copy.hintEn : copy.hintIt,
    occurrences: 1,
    timestamp: typeof params.now === 'number' ? params.now : Date.now(),
  };
}

export function formatGuardFallbackSummary(event: AgentGuardEvent): string {
  const suffix = event.occurrences > 1 ? ` (×${event.occurrences})` : '';
  return `🛡️ **${event.title}**${suffix} — \`${event.filePath}\`: ${event.detail}`;
}

/**
 * Inserisce o aggiorna in-place l'evento guardia per la tripla `(planId, kind, filePath)`,
 * incrementando `occurrences` senza inondare `agentMessages` durante i retry automatici.
 */
export function upsertCoalescedGuardMessage(
  messages: AgentChatMessage[],
  event: AgentGuardEvent,
  planId?: string
): AgentChatMessage[] {
  const scopeId = planId || 'active-plan';
  const existingIdx = messages.findIndex(
    (m) =>
      m.guardPlanId === scopeId &&
      m.guardEvent !== undefined &&
      m.guardEvent.kind === event.kind &&
      m.guardEvent.filePath === event.filePath
  );

  if (existingIdx >= 0) {
    const prev = messages[existingIdx];
    const nextOccurrences = (prev.guardEvent?.occurrences || 1) + 1;
    const updatedEvent: AgentGuardEvent = {
      ...event,
      occurrences: nextOccurrences,
    };
    const next = [...messages];
    next[existingIdx] = {
      ...prev,
      content: formatGuardFallbackSummary(updatedEvent),
      timestamp: updatedEvent.timestamp,
      guardEvent: updatedEvent,
    };
    return next;
  }

  const freshMsg: AgentChatMessage = {
    id: `agent-guard-${event.kind}-${event.timestamp}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'system',
    content: formatGuardFallbackSummary(event),
    timestamp: event.timestamp,
    guardEvent: event,
    guardPlanId: scopeId,
  };
  return [...messages, freshMsg];
}
