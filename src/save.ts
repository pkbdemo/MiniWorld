import { World, type SaveData } from './sim/world';

const KEY = 'miniworld.save.v3';

export function loadSaved(): World | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    return World.deserialize(JSON.parse(raw) as SaveData);
  } catch (err) {
    console.warn('讀取存檔失敗，將開始新星球', err);
    return null;
  }
}

export function saveWorld(world: World): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(world.serialize()));
  } catch (err) {
    console.warn('存檔失敗', err);
  }
}

export function clearSave(): void {
  localStorage.removeItem(KEY);
}

export function exportSave(world: World): void {
  const blob = new Blob([JSON.stringify(world.serialize())], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `miniworld-${world.seed}-day${world.day}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function importSave(file: File): Promise<World> {
  const text = await file.text();
  return World.deserialize(JSON.parse(text) as SaveData);
}
