// Framing JSON-RPC (LSP-style) lato client.
// Deve restare identico a `core/src/protocol.rs`: `Content-Length: N\r\n\r\n<body>`.

export function encodeMessage(payload: unknown): Buffer {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const bodyBuf = Buffer.from(body, 'utf8');
  const header = Buffer.from(`Content-Length: ${bodyBuf.length}\r\n\r\n`, 'ascii');
  return Buffer.concat([header, bodyBuf]);
}

/**
 * Estrae tutti i messaggi completi dal buffer accumulato.
 * Ritorna i payload grezzi e i byte residui (frame incompleto) da tenere per la prossima chunk.
 */
export function decodeMessages(buffer: Buffer): { messages: string[]; rest: Buffer } {
  const messages: string[] = [];
  let offset = 0;

  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n', offset);
    if (headerEnd === -1) break;

    const header = buffer.subarray(offset, headerEnd).toString('ascii');
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    if (!match) {
      // Header non riconosciuto: scarta il blocco e prosegui.
      offset = headerEnd + 4;
      continue;
    }

    const length = Number.parseInt(match[1], 10);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + length) break; // body ancora incompleto

    messages.push(buffer.subarray(bodyStart, bodyStart + length).toString('utf8'));
    offset = bodyStart + length;
  }

  return { messages, rest: buffer.subarray(offset) };
}

export interface RpcRequestMessage {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

export interface RpcResponseMessage {
  jsonrpc: '2.0';
  id: number;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface RpcNotificationMessage {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}
