import { ChatAttachment } from '../types';
import { readDroppedAttachment } from '../services/tauriBridge';

const MAX_TEXT_CHARS = 24000;
const MAX_IMAGE_DIM = 1440;
const MAX_ATTACHMENTS = 6;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg)$/i;
const BINARY_EXT_RE = /\.(pdf|zip|tar|gz|7z|rar|exe|dmg|pkg|app|bin|mp4|mov|avi|mp3|wav|woff2?|ttf|otf|sqlite|db)$/i;

export function isVisionCapableModel(modelName: string): boolean {
  const lower = modelName.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('qwen3.5') ||
    lower.includes('qwen3-vl') ||
    lower.includes('qwen2.5vl') ||
    lower.includes('qwen2-vl') ||
    lower.includes('gemma4') ||
    lower.includes('gemma3') ||
    lower.includes('llava') ||
    lower.includes('vision') ||
    lower.includes('minicpm-v') ||
    lower.includes('moondream') ||
    lower.includes('pixtral') ||
    lower.includes('-vl')
  );
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Impossibile leggere ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function compressImageDataUrl(
  dataUrl: string,
  mimeType: string
): Promise<{ previewUrl: string; base64: string }> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    const commaIdx = dataUrl.indexOf(',');
    return {
      previewUrl: dataUrl,
      base64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
    };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(w, h, 1));
      const targetW = Math.max(1, Math.round(w * scale));
      const targetH = Math.max(1, Math.round(h * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        const commaIdx = dataUrl.indexOf(',');
        resolve({
          previewUrl: dataUrl,
          base64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
        });
        return;
      }

      ctx.drawImage(img, 0, 0, targetW, targetH);
      const outputMime = mimeType === 'image/png' && dataUrl.length < 700_000 ? 'image/png' : 'image/jpeg';
      const encoded = canvas.toDataURL(outputMime, 0.86);
      const commaIdx = encoded.indexOf(',');
      resolve({
        previewUrl: encoded,
        base64: commaIdx >= 0 ? encoded.slice(commaIdx + 1) : encoded,
      });
    };
    img.onerror = () => {
      const commaIdx = dataUrl.indexOf(',');
      resolve({
        previewUrl: dataUrl,
        base64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
      });
    };
    img.src = dataUrl;
  });
}

/**
 * Legge file di testo/codice o immagini selezionati dall'utente e li prepara
 * come `ChatAttachment` pronti per anteprima e invio a Ollama / P2P Swarm.
 */
export async function readChatAttachments(
  files: FileList | File[],
  existingCount = 0
): Promise<{ attachments: ChatAttachment[]; warnings: string[] }> {
  const list = Array.from(files);
  const remaining = Math.max(0, MAX_ATTACHMENTS - existingCount);
  const selected = list.slice(0, remaining);
  const warnings: string[] = [];

  if (list.length > remaining) {
    warnings.push(`Puoi allegare al massimo ${MAX_ATTACHMENTS} file/immagini per messaggio.`);
  }

  const attachments: ChatAttachment[] = [];

  for (const file of selected) {
    const isImage = file.type.startsWith('image/') || IMAGE_EXT_RE.test(file.name);
    const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (isImage) {
      if (file.size > 15 * 1024 * 1024) {
        warnings.push(`${file.name}: immagine troppo grande (max 15 MB).`);
        continue;
      }
      try {
        const rawUrl = await fileToDataUrl(file);
        const { previewUrl, base64 } = await compressImageDataUrl(rawUrl, file.type || 'image/png');
        attachments.push({
          id,
          name: file.name,
          kind: 'image',
          mimeType: file.type || 'image/png',
          sizeBytes: file.size,
          base64,
          previewUrl,
        });
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : `Errore lettura ${file.name}`);
      }
      continue;
    }

    if (BINARY_EXT_RE.test(file.name)) {
      warnings.push(`${file.name}: formato binario non testuale; usa file di codice, testo, JSON, CSV o immagini.`);
      continue;
    }

    if (file.size > 2 * 1024 * 1024) {
      warnings.push(`${file.name}: file di testo troppo grande (max 2 MB).`);
      continue;
    }

    try {
      const rawText = await file.text();
      if (rawText.includes('\u0000')) {
        warnings.push(`${file.name}: contiene byte binari non leggibili come testo.`);
        continue;
      }
      const truncated = rawText.length > MAX_TEXT_CHARS;
      attachments.push({
        id,
        name: file.name,
        kind: 'text',
        mimeType: file.type || 'text/plain',
        sizeBytes: file.size,
        textContent: truncated ? rawText.slice(0, MAX_TEXT_CHARS) : rawText,
        truncated,
      });
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : `Errore lettura ${file.name}`);
    }
  }

  return { attachments, warnings };
}

/**
 * Arricchisce il prompt destinato al modello con il contenuto dei file allegati
 * e i riferimenti alle immagini inviate.
 */
export function buildPromptWithAttachments(
  userPrompt: string,
  attachments: ChatAttachment[] = []
): { promptForModel: string; images: string[] } {
  const images = attachments
    .filter((a) => a.kind === 'image' && Boolean(a.base64))
    .map((a) => a.base64 as string);

  const textFiles = attachments.filter((a) => a.kind === 'text' && typeof a.textContent === 'string');
  if (textFiles.length === 0 && images.length === 0) {
    return { promptForModel: userPrompt, images: [] };
  }

  const parts: string[] = [];
  if (userPrompt.trim()) {
    parts.push(userPrompt.trim());
  }

  if (textFiles.length > 0) {
    parts.push(
      textFiles
        .map((file) => {
          const ext = file.name.split('.').pop()?.toLowerCase() || 'text';
          const truncNote = file.truncated ? ' [troncato]' : '';
          return `[File allegato: ${file.name} (${file.sizeBytes} bytes)${truncNote}]\n\`\`\`${ext}\n${file.textContent}\n\`\`\``;
        })
        .join('\n\n')
    );
  }

  if (images.length > 0) {
    const names = attachments
      .filter((a) => a.kind === 'image')
      .map((a) => a.name)
      .join(', ');
    parts.push(`[Immagini allegate per analisi visiva: ${names}]`);
  }

  return {
    promptForModel: parts.join('\n\n'),
    images,
  };
}

/**
 * Legge una lista di percorsi locali trascinati dal Finder/Explorer tramite Tauri
 * e li converte in `ChatAttachment` (con compressione automatica delle immagini).
 */
export async function readDroppedAttachmentPaths(
  paths: string[],
  existingCount = 0
): Promise<{ attachments: ChatAttachment[]; warnings: string[] }> {
  const remaining = Math.max(0, MAX_ATTACHMENTS - existingCount);
  const selected = paths.slice(0, remaining);
  const warnings: string[] = [];

  if (paths.length > remaining) {
    warnings.push(`Puoi allegare al massimo ${MAX_ATTACHMENTS} file/immagini per messaggio.`);
  }

  const attachments: ChatAttachment[] = [];

  for (const filePath of selected) {
    try {
      const payload = await readDroppedAttachment(filePath);
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      if (payload.kind === 'image' && payload.base64) {
        const rawUrl = `data:${payload.mimeType};base64,${payload.base64}`;
        const { previewUrl, base64 } = await compressImageDataUrl(
          rawUrl,
          payload.mimeType || 'image/png'
        );
        attachments.push({
          id,
          name: payload.name,
          kind: 'image',
          mimeType: payload.mimeType || 'image/png',
          sizeBytes: payload.sizeBytes,
          base64,
          previewUrl,
        });
      } else if (typeof payload.textContent === 'string') {
        attachments.push({
          id,
          name: payload.name,
          kind: 'text',
          mimeType: payload.mimeType || 'text/plain',
          sizeBytes: payload.sizeBytes,
          textContent: payload.textContent,
          truncated: payload.truncated,
        });
      }
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { attachments, warnings };
}

