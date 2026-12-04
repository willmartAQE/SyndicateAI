export interface VoiceRecorderSession {
  stop: () => Promise<Float32Array>;
  cancel: () => void;
}

const TARGET_SAMPLE_RATE = 16000;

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
 * Avvia la cattura audio mono dal microfono tramite Web Audio API (PCM diretto),
 * evitando incompatibilità di codec MediaRecorder tra macOS WKWebView, Fedora WebKitGTK e Windows WebView2.
 */
export async function createVoiceRecorder(
  onLevel?: (level: number) => void
): Promise<VoiceRecorderSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Acquisizione audio non supportata su questo sistema.');
  }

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

  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const zeroGain = audioCtx.createGain();
  zeroGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let finished = false;

  processor.onaudioprocess = (event) => {
    if (finished) return;
    const input = event.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(input));

    if (onLevel) {
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) {
        sumSq += input[i] * input[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, input.length));
      onLevel(Math.min(1, rms * 6));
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
      const sampleRate = audioCtx.sampleRate || 48000;
      await cleanup();
      const merged = mergeChunks(chunks);
      if (merged.length < sampleRate * 0.25) {
        return new Float32Array(0);
      }
      return downsampleTo16kHz(merged, sampleRate);
    },
    cancel: () => {
      void cleanup();
    },
  };
}

