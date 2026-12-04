import { env, pipeline } from '@xenova/transformers';

const WHISPER_MODEL_ID = 'Xenova/whisper-base';

function supportsWasmSimd(): boolean {
  try {
    return WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0,
        253, 15, 253, 98, 11,
      ])
    );
  } catch {
    return false;
  }
}

env.allowLocalModels = false;
env.useBrowserCache = true;
if (env.backends.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths = new URL('/ort/', self.location.origin).href;
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.simd = supportsWasmSimd();
  env.backends.onnx.wasm.proxy = false;
}

type WhisperChunk = {
  tokens?: unknown;
};

type AsrPipeline = ((
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string }>) & {
  tokenizer?: { decode: (ids: number[], opts?: Record<string, unknown>) => string };
};

let transcriberPromise: Promise<AsrPipeline> | null = null;

function cleanTranscriptionText(raw: string): string {
  return raw
    .replace(/\[BLANK_AUDIO\]/gi, ' ')
    .replace(/\((?:music|applause|laughter|silence|sighs?|musica|risate|applausi)\)/gi, ' ')
    .replace(/\[(?:music|applause|laughter|silence|inaudible)\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLanguageFromTokens(
  tokenizer: AsrPipeline['tokenizer'],
  tokens: unknown
): string | null {
  if (!tokenizer || !tokens) return null;
  try {
    const rawList =
      (tokens as { tolist?: () => unknown[] })?.tolist?.() ??
      (Array.isArray(tokens) ? tokens : Array.from(tokens as Iterable<unknown>));
    for (const rawId of rawList.slice(0, 6)) {
      const tokenStr = tokenizer.decode([Number(rawId)], {
        skip_special_tokens: false,
      });
      const match = tokenStr.match(/<\|([a-z]{2,3})\|>/);
      if (match && match[1]) {
        return match[1].toLowerCase();
      }
    }
  } catch {
    // Fallback silenzioso
  }
  return null;
}

async function getTranscriber(): Promise<AsrPipeline> {
  if (!transcriberPromise) {
    const createPipeline = pipeline as unknown as (
      task: string,
      model: string,
      opts: Record<string, unknown>
    ) => Promise<AsrPipeline>;

    transcriberPromise = createPipeline('automatic-speech-recognition', WHISPER_MODEL_ID, {
      quantized: true,
      progress_callback: (info: { status?: string; progress?: number; file?: string }) => {
        if (info?.status === 'progress' && typeof info.progress === 'number') {
          self.postMessage({
            type: 'progress',
            percent: Math.max(0, Math.min(100, Math.round(info.progress))),
            file: info.file || '',
          });
        } else if (info?.status === 'ready') {
          self.postMessage({ type: 'ready' });
        }
      },
    }).catch((err) => {
      transcriberPromise = null;
      throw err;
    });
  }
  return transcriberPromise;
}

self.addEventListener(
  'message',
  async (event: MessageEvent<{ type: string; audio?: Float32Array }>) => {
    const { type, audio } = event.data || {};
    if (type !== 'transcribe' || !(audio instanceof Float32Array)) return;

    try {
      const transcriber = await getTranscriber();
      let detectedLanguage: string | null = null;

      const output = await transcriber(audio, {
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
        chunk_callback: (chunk: WhisperChunk) => {
          if (!detectedLanguage && chunk?.tokens) {
            detectedLanguage = extractLanguageFromTokens(transcriber.tokenizer, chunk.tokens);
          }
        },
      });

      const text = cleanTranscriptionText(String(output?.text || ''));
      self.postMessage({
        type: 'result',
        text,
        language: detectedLanguage,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Errore durante la trascrizione vocale con Whisper.';
      self.postMessage({ type: 'error', error: message });
    }
  }
);
