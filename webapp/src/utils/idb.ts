const DB_NAME = 'sidecar-console';
const STORE = 'kv';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opened: Promise<IDBDatabase> = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    // Guarded so a later version bump can add stores without the existing
    // one throwing a ConstraintError (which failed every open, silently).
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      // A connection the browser closes (Safari in the background, site data
      // cleared) or another tab upgrading was cached for good: every later
      // transaction threw and saving silently stopped until a reload.
      const forget = () => {
        if (dbPromise === opened) dbPromise = null;
      };
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  dbPromise = opened;
  return opened;
}

function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = run(tx.objectStore(STORE));
        // Settled by the transaction, not the request: a put can succeed and
        // its transaction still abort (quota exceeded on a big Blob), and the
        // write was then reported as saved.
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error ?? request.error);
        tx.onerror = () => reject(tx.error ?? request.error);
      }),
  );
}

/**
 * Minimal IndexedDB key-value store for values too large or non-stringifiable
 * for localStorage (Files, Blobs, big results). All operations degrade to
 * no-ops when IndexedDB is unavailable (tests, private browsing).
 */
export async function idbGet<T>(key: string): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  try {
    return await withStore('readonly', (store) => store.get(key) as IDBRequest<T>);
  } catch {
    return undefined;
  }
}

export async function idbSet(key: string, value: unknown): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await withStore('readwrite', (store) => store.put(value, key));
  } catch {
    // quota exceeded or storage unavailable — state still works in memory
  }
}

/** Empties the console's store (the "Reset saved data" recovery path). */
export async function idbClear(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await withStore('readwrite', (store) => store.clear());
  } catch {
    // nothing stored or storage unavailable
  }
}
