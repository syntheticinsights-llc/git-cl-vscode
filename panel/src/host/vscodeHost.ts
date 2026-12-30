interface VsCodeApi {
  postMessage(message: unknown): void;
  getState?(): unknown;
  setState?(state: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

export interface HostApiResponse {
  status: number;
  body: unknown;
}

let cachedApi: VsCodeApi | null | undefined;
const pending = new Map<string, (response: HostApiResponse) => void>();
const refreshListeners = new Set<() => void>();
let requestSequence = 0;
let readySent = false;
let initSettled = false;
let resolveInit: ((repo: string | null) => void) | null = null;
const initPromise = new Promise<string | null>((resolve) => {
  resolveInit = resolve;
});

function hostApi(): VsCodeApi | null {
  if (cachedApi !== undefined) return cachedApi;
  cachedApi = typeof window.acquireVsCodeApi === 'function' ? window.acquireVsCodeApi() : null;
  return cachedApi;
}

function handleIncoming(data: unknown): void {
  if (typeof data !== 'object' || data === null) return;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case 'api-response': {
      if (typeof message.id !== 'string') return;
      const resolve = pending.get(message.id);
      if (resolve === undefined) return;
      pending.delete(message.id);
      resolve({
        status: typeof message.status === 'number' ? message.status : 500,
        body: message.body,
      });
      return;
    }
    case 'init': {
      if (initSettled) return;
      initSettled = true;
      const activeRepo = typeof message.activeRepo === 'string' && message.activeRepo.length > 0
        ? message.activeRepo
        : null;
      resolveInit?.(activeRepo);
      return;
    }
    case 'refresh': {
      for (const listener of refreshListeners) listener();
      return;
    }
    default:
      return;
  }
}

window.addEventListener('message', (event: MessageEvent) => handleIncoming(event.data));

/** True when the bundled page is hosted inside a VS Code workbench Webview. */
export function isVsCodeHost(): boolean {
  return hostApi() !== null;
}

/** Resolves once the VS Code host answers the ready handshake with its active repository. */
export function waitForHostInit(): Promise<string | null> {
  if (!isVsCodeHost()) return Promise.resolve(null);
  if (!readySent) {
    readySent = true;
    hostApi()?.postMessage({ type: 'ready' });
  }
  return initPromise;
}

export function requestHostApi(method: string, path: string, body?: unknown): Promise<HostApiResponse> {
  const api = hostApi();
  if (api === null) return Promise.reject(new Error('VS Code host is unavailable.'));
  const id = `req-${++requestSequence}`;
  return new Promise<HostApiResponse>((resolve, reject) => {
    pending.set(id, resolve);
    try {
      api.postMessage(
        body === undefined
          ? { type: 'api-request', id, method, path }
          : { type: 'api-request', id, method, path, body },
      );
    } catch (caught) {
      pending.delete(id);
      reject(caught instanceof Error ? caught : new Error(String(caught)));
    }
  });
}

export function onHostRefresh(listener: () => void): () => void {
  if (!isVsCodeHost()) return () => undefined;
  refreshListeners.add(listener);
  return () => { refreshListeners.delete(listener); };
}

export function postHostMessage(message: Record<string, unknown>): void {
  hostApi()?.postMessage(message);
}

function stateRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Reads a small UI preference: VS Code Webview state in host mode, localStorage in the browser. */
export function readUiState(key: string): unknown {
  const api = hostApi();
  if (api !== null) {
    try {
      return stateRecord(api.getState?.())[key];
    } catch {
      return undefined;
    }
  }
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Persists a small UI preference without touching the sandboxed localStorage inside VS Code. */
export function writeUiState(key: string, value: unknown): void {
  const api = hostApi();
  if (api !== null) {
    try {
      api.setState?.({ ...stateRecord(api.getState?.()), [key]: value });
    } catch {
      // A rejected state write must never break the workbench interaction.
    }
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable (private mode or quota); column widths still work for the session.
  }
}
