import type { AppState } from './types';

const LS_KEY = 'collab-risk-station:state:v1';

export function loadLocal(): AppState | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as AppState) : null;
  } catch {
    return null;
  }
}

export function saveLocal(state: AppState): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch {
    // 容量或隐私模式写入失败，忽略（内存仍有效）
  }
}

export function clearLocal(): void {
  try {
    localStorage.removeItem(LS_KEY);
  } catch {
    /* noop */
  }
}

// 读取远端（托管库 / 服务端内存）。失败返回 null，调用方回退本地或种子。
export async function fetchRemote(): Promise<AppState | null> {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && Array.isArray(data.tasks)) return data as AppState;
    return null;
  } catch {
    return null;
  }
}

// 写穿服务端 / 托管库（尽力而为，失败不阻断本地一致性）。
export async function pushRemote(state: AppState): Promise<boolean> {
  try {
    const res = await fetch('/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
    return res.ok;
  } catch {
    return false;
  }
}
