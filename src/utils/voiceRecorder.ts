export interface VoiceRecorderSession {
  stop: () => Promise<Float32Array>;
  cancel: () => void;
}

export interface VoiceRecorderOptions {
  onLevel?: (level: number) => void;
  onSegment?: (audio16k: Float32Array) => void;
}

const TARGET_SAMPLE_RATE = 16000;
const SPEECH_RMS_THRESHOLD = 0.015;

/**
 * Ricampiona un buffer audio mono Float32 al sample rate target (16 kHz per Whisper)
 * usando interpolazione lineare veloce senza dipendenze esterne.
 */
function downsampleTo16kHz(samples: Float32Array, sourceSampleRate: number): Float32Array {
  if (samples.length === 0) return samples;
  if (sourceSampleRate === TARGET_SAMPLE_RATE) return samples;

  const ratio = sourceSampleRate / TARGET_SAMPLE_RATE;
  const targetLength = Math.max(1, Math.round(samples.length / ratio));
  const result = new Float32Array(targetLength);

  for (let i = 0; i < targetLength; i++) {
    const srcIdx = i * ratio;
    const low = Math.floor(srcIdx);
    const high = Math.min(low + 1, samples.length - 1);
    const frac = srcIdx - low;
    result[i] = samples[low] * (1 - frac) + samples[high] * frac;
  }

  return result;
}

function mergeChunks(chunks: Float32Array[]): Float32Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/**
 * Avvia la cattura audio mono dal microfono tramite Web Audio API (PCM diretto)
 * con rilevamento pause VAD per inviare segmenti in tempo reale durante la dettatura.
 */
export async function createVoiceRecorder(
  options: VoiceRecorderOptions = {}
): Promise<VoiceRecorderSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Acquisizione audio non supportata su questo sistema.');
  }

  const { onLevel, onSegment } = options;

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const sampleRate = audioCtx.sampleRate || 48000;
  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const zeroGain = audioCtx.createGain();
  zeroGain.gain.value = 0;

  let segmentChunks: Float32Array[] = [];
  let segmentSamples = 0;
  let hasSpeech = false;
  let silenceMs = 0;
  let finished = false;

  const resetSegment = () => {
    segmentChunks = [];
    segmentSamples = 0;
    hasSpeech = false;
    silenceMs = 0;
  };

  processor.onaudioprocess = (event) => {
    if (finished) return;
    const input = event.inputBuffer.getChannelData(0);
    const frameCopy = new Float32Array(input);

    let sumSq = 0;
    for (let i = 0; i < frameCopy.length; i++) {
      sumSq += frameCopy[i] * frameCopy[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, frameCopy.length));
    onLevel?.(Math.min(1, rms * 6));

    const frameMs = (frameCopy.length / sampleRate) * 1000;
    if (rms >= SPEECH_RMS_THRESHOLD) {
      hasSpeech = true;
      silenceMs = 0;
    } else {
      silenceMs += frameMs;
    }

    // Evita di accumulare lunghi periodi di silenzio prima che l'utente inizi a parlare
    if (!hasSpeech && segmentChunks.length >= 2) {
      segmentChunks.shift();
      segmentSamples = segmentChunks.reduce((acc, c) => acc + c.length, 0);
    }

    segmentChunks.push(frameCopy);
    segmentSamples += frameCopy.length;

    if (onSegment && hasSpeech) {
      const segmentDurationSec = segmentSamples / sampleRate;
      const shouldFlush =
        (silenceMs >= 650 && segmentDurationSec >= 0.7) ||
        (segmentDurationSec >= 3.5 && rms < 0.025) ||
        segmentDurationSec >= 5.5;

      if (shouldFlush) {
        const merged = mergeChunks(segmentChunks);
        resetSegment();
        const pcm16k = downsampleTo16kHz(merged, sampleRate);
        if (pcm16k.length > 0) {
          onSegment(pcm16k);
        }
      }
    }
  };

  source.connect(processor);
  processor.connect(zeroGain);
  zeroGain.connect(audioCtx.destination);

  const cleanup = async () => {
    finished = true;
    try {
      processor.disconnect();
      source.disconnect();
      zeroGain.disconnect();
    } catch {
      // Ignora errori di disconnect
    }
    for (const track of stream.getTracks()) {
      track.stop();
    }
    try {
      await audioCtx.close();
    } catch {
      // Ignora errori chiusura contesto
    }
  };

  return {
    stop: async () => {
      await cleanup();
      const segmentDurationSec = segmentSamples / sampleRate;
      if (!hasSpeech || segmentDurationSec < 0.25) {
        resetSegment();
        return new Float32Array(0);
      }
      const merged = mergeChunks(segmentChunks);
      resetSegment();
      return downsampleTo16kHz(merged, sampleRate);
    },
    cancel: () => {
      resetSegment();
      void cleanup();
    },
  };
}
