export const TARGET_VOICE_SAMPLE_RATE = 16_000;

/**
 * Ricampiona PCM mono Float32 a 16 kHz con interpolazione lineare deterministica.
 */
export function downsampleFloat32To16kHz(
  samples: Float32Array,
  inputSampleRate: number
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  if (inputSampleRate <= TARGET_VOICE_SAMPLE_RATE || !Number.isFinite(inputSampleRate)) {
    return samples;
  }
  const ratio = inputSampleRate / TARGET_VOICE_SAMPLE_RATE;
  const newLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(newLen);
  for (let i = 0; i < newLen; i += 1) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[Math.min(idx + 1, samples.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Codifica il payload binario atteso da `sherpa-onnx-offline-websocket-server`:
 * `[int32 sampleRate LE][int32 byteSize LE][Float32 PCM LE...]`
 */
export function encodeSherpaOfflineFrame(
  samples16k: Float32Array,
  sampleRate = TARGET_VOICE_SAMPLE_RATE
): Uint8Array {
  const byteSize = samples16k.length * 4;
  const buffer = new ArrayBuffer(8 + byteSize);
  const view = new DataView(buffer);
  view.setInt32(0, sampleRate, true);
  view.setInt32(4, byteSize, true);
  for (let i = 0; i < samples16k.length; i += 1) {
    view.setFloat32(8 + i * 4, samples16k[i], true);
  }
  return new Uint8Array(buffer);
}

export function parseSherpaTranscriptPayload(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { text?: unknown };
      if (typeof parsed.text === 'string') {
        return parsed.text.trim();
      }
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

let cachedWsUrl = '';
let cachedWs: WebSocket | null = null;

function openOrReuseVoiceSocket(wsUrl: string): Promise<WebSocket> {
  if (cachedWs && cachedWsUrl === wsUrl && cachedWs.readyState === WebSocket.OPEN) {
    return Promise.resolve(cachedWs);
  }
  if (cachedWs) {
    try {
      cachedWs.close();
    } catch {
      // Ignora chiusura precedente
    }
    cachedWs = null;
  }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    const timer = window.setTimeout(() => {
      try {
        ws.close();
      } catch {
        // Ignora
      }
      reject(new Error('Timeout connessione al server vocale locale.'));
    }, 5000);
    ws.onopen = () => {
      window.clearTimeout(timer);
      cachedWs = ws;
      cachedWsUrl = wsUrl;
      resolve(ws);
    };
    ws.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('Connessione WebSocket vocale fallita.'));
    };
  });
}

export function closeVoiceSocket(): void {
  if (cachedWs) {
    try {
      if (cachedWs.readyState === WebSocket.OPEN) {
        cachedWs.send('Done');
      }
      cachedWs.close();
    } catch {
      // Ignora
    }
    cachedWs = null;
    cachedWsUrl = '';
  }
}

export async function transcribeAudioViaSherpaWs(
  wsUrl: string,
  samples16k: Float32Array,
  timeoutMs = 15_000
): Promise<string> {
  if (samples16k.length < TARGET_VOICE_SAMPLE_RATE * 0.15) {
    return '';
  }
  const ws = await openOrReuseVoiceSocket(wsUrl);
  const frame = encodeSherpaOfflineFrame(samples16k, TARGET_VOICE_SAMPLE_RATE);

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Timeout trascrizione locale Parakeet v3.'));
    }, timeoutMs);

    const onMessage = (event: MessageEvent) => {
      cleanup();
      resolve(parseSherpaTranscriptPayload(String(event.data || '')));
    };

    const onError = () => {
      cleanup();
      reject(new Error('Errore ricezione trascrizione vocale.'));
    };

    const onClose = () => {
      cleanup();
      if (cachedWs === ws) cachedWs = null;
      reject(new Error('Connessione vocale chiusa prima della risposta.'));
    };

    function cleanup() {
      window.clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('error', onError);
      ws.removeEventListener('close', onClose);
    }

    ws.addEventListener('message', onMessage);
    ws.addEventListener('error', onError);
    ws.addEventListener('close', onClose);

    const chunkSize = 262_144;
    if (frame.byteLength <= chunkSize) {
      ws.send(frame.buffer);
    } else {
      for (let offset = 0; offset < frame.byteLength; offset += chunkSize) {
        ws.send(frame.slice(offset, Math.min(offset + chunkSize, frame.byteLength)).buffer);
      }
    }
  });
}

export interface ActiveMicrophoneSession {
  stop: () => Promise<Float32Array>;
  cancel: () => void;
}

export async function startMicrophoneRecording(
  onLevel?: (level: number) => void
): Promise<ActiveMicrophoneSession> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      'Microfono non disponibile in questa WebView. Verifica i permessi Microfono nelle impostazioni di sistema.'
    );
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
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('Web AudioContext non supportato in questo runtime.');
  }

  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let totalSamples = 0;

  processor.onaudioprocess = (ev) => {
    const channelData = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(channelData.length);
    copy.set(channelData);
    chunks.push(copy);
    totalSamples += copy.length;

    if (onLevel) {
      let sumSq = 0;
      for (let i = 0; i < copy.length; i += 4) {
        sumSq += copy[i] * copy[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, copy.length / 4));
      onLevel(Math.min(1, rms * 6));
    }
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  const teardown = () => {
    processor.onaudioprocess = null;
    try {
      source.disconnect();
      processor.disconnect();
      silentGain.disconnect();
    } catch {
      // Ignora disconnect
    }
    stream.getTracks().forEach((t) => t.stop());
    void audioCtx.close().catch(() => {});
  };

  return {
    stop: async () => {
      const sampleRate = audioCtx.sampleRate || TARGET_VOICE_SAMPLE_RATE;
      teardown();
      const merged = new Float32Array(totalSamples);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      return downsampleFloat32To16kHz(merged, sampleRate);
    },
    cancel: () => {
      chunks.length = 0;
      totalSamples = 0;
      teardown();
    },
  };
}

