import { env, pipeline } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;

const WHISPER_MODEL_ID = 'onnx-community/whisper-base';

type AsrPipeline = ((
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string }>) & {
  processor?: (a: Float32Array) => Promise<{ input_features?: unknown }>;
  model?: { generate: (opts: Record<string, unknown>) => Promise<unknown> };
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

async function detectSpokenLanguage(
  transcriber: AsrPipeline,
  audio: Float32Array
): Promise<string | null> {
  try {
    if (!transcriber.processor || !transcriber.model || !transcriber.tokenizer) {
      return null;
    }

    const sample = audio.length > 16000 * 30 ? audio.subarray(0, 16000 * 30) : audio;
    const processed = await transcriber.processor(sample);
    if (!processed?.input_features) return null;

    const generated = await transcriber.model.generate({
      inputs: processed.input_features,
      max_new_tokens: 2,
      return_dict_in_generate: false,
    });

    const seq = (generated as { tolist?: () => number[][] })?.tolist?.()?.[0];
    if (!Array.isArray(seq)) return null;

    for (const rawId of seq) {
      const tokenStr = transcriber.tokenizer.decode([Number(rawId)], {
        skip_special_tokens: false,
      });
      const match = tokenStr.match(/<\|([a-z]{2,3})\|>/);
      if (match && match[1]) {
        return match[1].toLowerCase();
      }
    }
  } catch {
    // Fallback silenzioso alla trascrizione multilingua automatica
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
      dtype: 'q8',
      device: 'wasm',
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

self.addEventListener('message', async (event: MessageEvent<{ type: string; audio?: Float32Array }>) => {
  const { type, audio } = event.data || {};
  if (type !== 'transcribe' || !(audio instanceof Float32Array)) return;

  try {
    const transcriber = await getTranscriber();
    const detectedLanguage = await detectSpokenLanguage(transcriber, audio);

    const output = await transcriber(audio, {
      task: 'transcribe',
      ...(detectedLanguage ? { language: detectedLanguage } : {}),
      chunk_length_s: 30,
      stride_length_s: 5,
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
});

