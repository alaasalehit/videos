// Stores the custom background image in IndexedDB so it survives reloads.
const DB = 'recorder';
const STORE = 'files';
const KEY = 'background';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const saveBackground = (blob: Blob) => tx('readwrite', (s) => s.put(blob, KEY));
export const clearBackground = () => tx('readwrite', (s) => s.delete(KEY));
export async function loadBackground(): Promise<Blob | null> {
  try {
    const v = await tx<unknown>('readonly', (s) => s.get(KEY));
    return v instanceof Blob ? v : null;
  } catch {
    return null;
  }
}
