// Trasporto RPC del confine nativo: sorgente unica per `invoke`/`listen`.
//
// Nel renderer Tauri si usano le API di `@tauri-apps/api`; nell'**extension host
// Node** l'orchestrazione installa un adattatore (`setNativeRpc`) che parla col
// sidecar `syndicate-core` via JSON-RPC (CoreBridge). Le firme sono 1:1 con Tauri:
//   - `invoke<T>(name, args)` → request/response correlato per id;
//   - `listen<T>(event, cb)`  → notifica push, cb riceve `{ event, payload }`.
//
// Così `tauriBridge.ts` (e quindi `useAppStore.ts`) restano invariati: cambia solo
// il trasporto dietro le quinte (spec §3.4).

import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';

export type { UnlistenFn };

/** Evento consegnato da `listen` (payload + nome), come l'`Event<T>` di Tauri. */
export interface RpcEvent<T = unknown> {
  event: string;
  payload: T;
}

export type NativeInvoke = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
export type NativeListen = <T>(
  event: string,
  handler: (event: RpcEvent<T>) => void
) => Promise<UnlistenFn>;

export interface NativeRpc {
  invoke: NativeInvoke;
  listen: NativeListen;
}

let nativeRpc: NativeRpc | undefined;

/** Installa l'adattatore nativo (extension host). `undefined` ripristina Tauri. */
export function setNativeRpc(rpc: NativeRpc | undefined): void {
  nativeRpc = rpc;
}

/** `true` se un adattatore nativo è stato installato dall'host. */
export function hasNativeRpc(): boolean {
  return nativeRpc !== undefined;
}

/** `invoke` host-agnostico: adattatore nativo se installato, altrimenti Tauri. */
export function invoke<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (nativeRpc) {
    return nativeRpc.invoke<T>(name, args);
  }
  return (tauriInvoke as NativeInvoke)(name, args) as Promise<T>;
}

/** `listen` host-agnostico: adattatore nativo se installato, altrimenti Tauri. */
export function listen<T>(
  event: string,
  handler: (event: RpcEvent<T>) => void
): Promise<UnlistenFn> {
  if (nativeRpc) {
    return nativeRpc.listen<T>(event, handler);
  }
  return (tauriListen as NativeListen)(event, handler);
}

/**
 * `true` se è disponibile un trasporto nativo: il runtime Tauri (renderer) **o**
 * un adattatore installato (extension host). È la condizione usata da
 * `isTauriRuntime()` per scegliere il ramo RPC invece del fallback browser/dev.
 */
export function hasNativeTransport(): boolean {
  return (
    (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) || nativeRpc !== undefined
  );
}
