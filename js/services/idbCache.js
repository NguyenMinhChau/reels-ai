/* ==========================================================================
   Persistent IndexedDB Media & Audio Asset Cache
   - Eliminates redundant TTS & AI Image API calls after edits or reloads
   - Safe automatic fallback to in-memory LRU when IndexedDB is unavailable
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});

    const DB_NAME = 'chuyen_gi_cung_ke_assets_v1';
    const STORE_NAME = 'assets';
    const MAX_ENTRIES = 160;
    const memFallback = new Map();

    let dbPromise = null;

    function openDb() {
        if (dbPromise) return dbPromise;
        if (typeof global.indexedDB === 'undefined') {
            return Promise.resolve(null);
        }
        dbPromise = new Promise((resolve) => {
            try {
                const req = global.indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) {
                        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
                        store.createIndex('ts', 'ts', { unique: false });
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
        return dbPromise;
    }

    function memSet(key, val) {
        if (memFallback.has(key)) memFallback.delete(key);
        memFallback.set(key, val);
        if (memFallback.size > MAX_ENTRIES) {
            const oldest = memFallback.keys().next().value;
            memFallback.delete(oldest);
        }
    }

    async function get(key) {
        if (!key) return null;
        if (memFallback.has(key)) return memFallback.get(key);
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readonly');
                const store = tx.objectStore(STORE_NAME);
                const req = store.get(key);
                req.onsuccess = () => {
                    const rec = req.result;
                    if (rec && rec.value !== undefined) {
                        memSet(key, rec.value);
                        resolve(rec.value);
                    } else {
                        resolve(null);
                    }
                };
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function set(key, value) {
        if (!key || value === undefined || value === null) return false;
        memSet(key, value);
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                const store = tx.objectStore(STORE_NAME);
                store.put({ key, value, ts: Date.now() });

                // Evict oldest rows when surpassing MAX_ENTRIES
                const countReq = store.count();
                countReq.onsuccess = () => {
                    const extra = (countReq.result || 0) - MAX_ENTRIES;
                    if (extra > 0) {
                        const idx = store.index('ts');
                        let toDelete = extra;
                        idx.openCursor().onsuccess = (ev) => {
                            const cursor = ev.target.result;
                            if (cursor && toDelete > 0) {
                                cursor.delete();
                                toDelete--;
                                cursor.continue();
                            }
                        };
                    }
                };
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (_) {
                resolve(false);
            }
        });
    }

    async function clearAll() {
        memFallback.clear();
        const db = await openDb();
        if (!db) return true;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                tx.objectStore(STORE_NAME).clear();
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (_) {
                resolve(false);
            }
        });
    }

    App.idbCache = { get, set, clearAll };
})(window);
