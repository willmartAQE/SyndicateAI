export interface VoiceTranscriptionResult {
  text: string;
  language: string | null;
}

export interface EnqueueTranscriptionOptions {
  languageHint?: string | null;
  onProgress?: (percent: number) => void;
  onPhase?: (phase: 'loading-model' | 'transcribing') => void;
}

type WorkerInboundMessage =
  | { type: 'progress'; percent: number; file?: string }
  | { type: 'ready' }
  | { type: 'warmup-error'; error: string }
  | { type: 'transcribing'; id: number }
  | { type: 'result'; id: number; text: string; language: string | null }
  | { type: 'error'; id?: number; error: string };

interface QueuedJob {
  id: number;
  audio: Float32Array;
  options: EnqueueTranscriptionOptions;
  resolve: (res: VoiceTranscriptionResult) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let isModelLoaded = false;
let nextJobId = 1;
let activeJob: QueuedJob | null = null;
const jobQueue: QueuedJob[] = [];
const warmupProgressListeners = new Set<(percent: number) => void>();
let warmupPromise: Promise<void> | null = null;

function dispatchNextJob() {
  if (activeJob || jobQueue.length === 0) return;

  const next = jobQueue.shift()!;
  activeJob = next;
  next.options.onPhase?.(isModelLoaded ? 'transcribing' : 'loading-model');

  const worker = ensureWorker();
  worker.postMessage(
    {
      type: 'transcribe',
      id: next.id,
      audio: next.audio,
      languageHint: next.options.languageHint ?? null,
    },
    [next.audio.buffer]
  );
}

function ensureWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/whisperWorker.ts', import.meta.url), {
      type: 'module',
    });

    workerInstance.addEventListener('message', (event: MessageEvent<WorkerInboundMessage>) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'progress') {
        for (const listener of warmupProgressListeners) {
          listener(msg.percent);
        }
        if (activeJob && !isModelLoaded) {
          activeJob.options.onProgress?.(msg.percent);
        }
        return;
      }

      if (msg.type === 'ready') {
        isModelLoaded = true;
        for (const listener of warmupProgressListeners) {
          listener(100);
        }
        warmupProgressListeners.clear();
        activeJob?.options.onProgress?.(100);
        activeJob?.options.onPhase?.('transcribing');
        return;
      }

      if (msg.type === 'warmup-error') {
        warmupPromise = null;
        return;
      }

      if (msg.type === 'transcribing') {
        isModelLoaded = true;
        if (activeJob && activeJob.id === msg.id) {
          activeJob.options.onPhase?.('transcribing');
        }
        return;
      }

      if (msg.type === 'result') {
        isModelLoaded = true;
        if (activeJob && activeJob.id === msg.id) {
          const finished = activeJob;
          activeJob = null;
          finished.resolve({
            text: msg.text,
            language: msg.language ?? null,
          });
          dispatchNextJob();
        }
        return;
      }

      if (msg.type === 'error') {
        if (activeJob && (msg.id === undefined || activeJob.id === msg.id)) {
          const failed = activeJob;
          activeJob = null;
          failed.reject(new Error(msg.error || 'Errore di trascrizione Whisper.'));
          dispatchNextJob();
        }
      }
    });

    workerInstance.addEventListener('error', (err) => {
      const errorObj = new Error(err.message || 'Errore nel worker Whisper locale.');
      if (activeJob) {
        const failed = activeJob;
        activeJob = null;
        failed.reject(errorObj);
      }
      while (jobQueue.length > 0) {
        jobQueue.shift()!.reject(errorObj);
      }
      warmupPromise = null;
    });
  }

  return workerInstance;
}

export function isVoiceModelReady(): boolean {
  return isModelLoaded;
}

/**
 * Pre-carica Whisper Tiny nel worker locale in parallelo mentre l'utente inizia a parlare.
 */
export function warmupVoiceModel(onProgress?: (percent: number) => void): Promise<void> {
  if (isModelLoaded) {
    onProgress?.(100);
    return Promise.resolve();
  }
  if (onProgress) {
    warmupProgressListeners.add(onProgress);
  }
  if (!warmupPromise) {
    const worker = ensureWorker();
    warmupPromise = new Promise<void>((resolve) => {
      const checkReady = (event: MessageEvent<WorkerInboundMessage>) => {
        const type = event.data?.type;
        if (type === 'ready' || type === 'warmup-error') {
          worker.removeEventListener('message', checkReady);
          resolve();
        }
      };
      worker.addEventListener('message', checkReady);
      worker.postMessage({ type: 'warmup' });
    });
  }
  return warmupPromise;
}

/**
 * Accoda in ordine FIFO un segmento PCM 16 kHz per la trascrizione offline simultanea.
 */
export function enqueueAudioSegment(
  audio: Float32Array,
  options: EnqueueTranscriptionOptions = {}
): Promise<VoiceTranscriptionResult> {
  return new Promise<VoiceTranscriptionResult>((resolve, reject) => {
    jobQueue.push({
      id: nextJobId++,
      audio,
      options,
      resolve,
      reject,
    });
    dispatchNextJob();
  });
}
