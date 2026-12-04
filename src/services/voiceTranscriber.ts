export interface VoiceTranscriptionResult {
  text: string;
  language: string | null;
}

type WorkerInboundMessage =
  | { type: 'progress'; percent: number; file?: string }
  | { type: 'ready' }
  | { type: 'result'; text: string; language: string | null }
  | { type: 'error'; error: string };

let workerInstance: Worker | null = null;
let pendingPromise: {
  resolve: (res: VoiceTranscriptionResult) => void;
  reject: (err: Error) => void;
  onProgress?: (percent: number, file: string) => void;
} | null = null;

function ensureWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/whisperWorker.ts', import.meta.url), {
      type: 'module',
    });

    workerInstance.addEventListener('message', (event: MessageEvent<WorkerInboundMessage>) => {
      const msg = event.data;
      if (!msg || !pendingPromise) return;

      if (msg.type === 'progress') {
        pendingPromise.onProgress?.(msg.percent, msg.file || '');
        return;
      }

      if (msg.type === 'ready') {
        pendingPromise.onProgress?.(100, '');
        return;
      }

      const active = pendingPromise;
      pendingPromise = null;

      if (msg.type === 'result') {
        active.resolve({
          text: msg.text,
          language: msg.language ?? null,
        });
        return;
      }

      if (msg.type === 'error') {
        active.reject(new Error(msg.error || 'Errore di trascrizione Whisper.'));
      }
    });

    workerInstance.addEventListener('error', (err) => {
      if (pendingPromise) {
        const active = pendingPromise;
        pendingPromise = null;
        active.reject(new Error(err.message || 'Errore nel worker Whisper locale.'));
      }
    });
  }
  return workerInstance;
}

/**
 * Trascrive in locale (zero rete esterna dopo il primo download del modello) un buffer PCM a 16 kHz.
 */
export function transcribeAudioBuffer(
  audio: Float32Array,
  onProgress?: (percent: number, file: string) => void
): Promise<VoiceTranscriptionResult> {
  if (pendingPromise) {
    return Promise.reject(new Error('Trascrizione già in corso.'));
  }

  const worker = ensureWorker();
  return new Promise<VoiceTranscriptionResult>((resolve, reject) => {
    pendingPromise = { resolve, reject, onProgress };
    worker.postMessage({ type: 'transcribe', audio }, [audio.buffer]);
  });
}

