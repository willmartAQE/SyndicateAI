// Client JSON-RPC verso il sidecar `syndicate-core`.
//
// Confine pulito: `request()` mappa 1:1 l'attuale `invoke()` di Tauri, e
// l'evento `notification` mappa l'attuale `listen()`. Questo file è puro Node
// (nessuna dipendenza da `vscode`), così è testabile in isolamento.

import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  decodeMessages,
  encodeMessage,
  RpcNotificationMessage,
  RpcResponseMessage,
} from './protocol';

export interface CoreRpcOptions {
  binPath: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

/** Emette: `notification` ({method, params}), `exit`, `error`. */
export class CoreRpcClient extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(private readonly options: CoreRpcOptions) {
    super();
  }

  start(): void {
    if (this.child) return;

    const child = spawn(this.options.binPath, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    child.stderr.on('data', (chunk: Buffer) =>
      this.emit('stderr', chunk.toString('utf8'))
    );
    child.on('error', (error) => this.emit('error', error));
    child.on('exit', (code, signal) => {
      this.rejectAll(new Error(`core exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`));
      this.emit('exit', { code, signal });
    });
  }

  /** Invia una richiesta e attende la risposta correlata per id. */
  request<T = unknown>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    const child = this.child;
    if (!child) return Promise.reject(new Error('core not started'));

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`core request timeout: ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });

      child.stdin.write(encodeMessage({ jsonrpc: '2.0', id, method, params }));
    });
  }

  /** Invia una notifica (nessuna risposta attesa). */
  notify(method: string, params?: unknown): void {
    this.child?.stdin.write(encodeMessage({ jsonrpc: '2.0', method, params }));
  }

  dispose(): void {
    this.rejectAll(new Error('core client disposed'));
    this.child?.stdin.end();
    this.child?.kill();
    this.child = undefined;
  }

  private onStdout(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const { messages, rest } = decodeMessages(this.buffer);
    this.buffer = rest;

    for (const raw of messages) {
      let message: RpcResponseMessage | RpcNotificationMessage;
      try {
        message = JSON.parse(raw);
      } catch {
        this.emit('error', new Error(`invalid JSON from core: ${raw.slice(0, 120)}`));
        continue;
      }

      if ('id' in message && message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        const response = message as RpcResponseMessage;
        if (response.error) {
          pending.reject(new RpcError(response.error.code, response.error.message));
        } else {
          pending.resolve(response.result);
        }
      } else if ('method' in message) {
        const notification = message as RpcNotificationMessage;
        this.emit('notification', { method: notification.method, params: notification.params });
      }
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
