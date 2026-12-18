import { SavePayload } from './types';

const STORAGE_KEY = 'miniworld.diorama.save.v1';

export function savePlanetLocal(payload: SavePayload): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or private mode storage restrictions
  }
}

export function loadPlanetLocal(): SavePayload | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavePayload;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.seed === 'string' &&
      Array.isArray(parsed.routes)
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export function clearPlanetLocal(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getSeedFromUrl(): string | null {
  const hash = window.location.hash;
  const match = hash.match(/seed=([A-Za-z0-9_-]{2,24})/);
  return match ? match[1] : null;
}

export function setSeedInUrl(seed: string): void {
  try {
    const nextHash = `#seed=${encodeURIComponent(seed)}`;
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  } catch {
    // ignore
  }
}

export function exportSaveAsFile(payload: SavePayload): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `miniworld-${payload.seed.toLowerCase()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseSaveJson(raw: string): SavePayload | null {
  try {
    const parsed = JSON.parse(raw) as SavePayload;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.seed === 'string' &&
      Array.isArray(parsed.routes) &&
      Array.isArray(parsed.ecoForestCellIds)
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}
