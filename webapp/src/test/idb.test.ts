import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { idbGet, idbSet } from '../utils/idb';

function deleteDatabase(name: string): Promise<'deleted' | 'blocked'> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve('deleted');
    request.onblocked = () => setTimeout(() => resolve('blocked'), 200);
  });
}

describe('idb', () => {
  it('lets the database go when asked and keeps saving afterwards', async () => {
    // Before, the cached connection ignored versionchange: clearing site data
    // (or another tab) was blocked, and once the browser closed it every
    // later save failed silently until a reload.
    await idbSet('a', 1);
    expect(await idbGet('a')).toBe(1);

    expect(await deleteDatabase('sidecar-console')).toBe('deleted');

    await idbSet('b', 2);
    expect(await idbGet('b')).toBe(2);
    expect(await idbGet('a')).toBeUndefined();
  });
});
