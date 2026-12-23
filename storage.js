/**
 * IndexedDB Storage for multi-project voice datasets.
 * Keeps all recorded 48 kHz WAV blobs 100% private & local inside the user's browser.
 */
(function (global) {
  const DB_NAME = "voice_dataset_studio_db";
  const DB_VERSION = 1;

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains("projects")) {
          db.createObjectStore("projects", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("takes")) {
          const store = db.createObjectStore("takes", { keyPath: "key" });
          store.createIndex("by_project", "projectId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  class VoiceStudioStorage {
    constructor() {
      this.dbPromise = openDb();
    }

    async ensureBuiltinProject(defaultProject) {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("projects", "readwrite");
        const store = tx.objectStore("projects");
        const getReq = store.get(defaultProject.id);
        getReq.onsuccess = () => {
          if (!getReq.result) {
            store.put({ ...defaultProject, createdAt: Date.now() });
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    async listProjects() {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("projects", "readonly");
        const req = tx.objectStore("projects").getAll();
        req.onsuccess = () => {
          const list = req.result || [];
          list.sort((a, b) => (b.builtin ? 1 : 0) - (a.builtin ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    }

    async saveProject(project) {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("projects", "readwrite");
        tx.objectStore("projects").put({ ...project, updatedAt: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    async deleteProject(projectId) {
      const db = await this.dbPromise;
      const takes = await this.listTakes(projectId);
      return new Promise((resolve, reject) => {
        const tx = db.transaction(["projects", "takes"], "readwrite");
        tx.objectStore("projects").delete(projectId);
        const tStore = tx.objectStore("takes");
        takes.forEach((t) => tStore.delete(t.key));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    async saveTake(projectId, lineId, record) {
      const db = await this.dbPromise;
      const key = `${projectId}::${lineId}`;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("takes", "readwrite");
        tx.objectStore("takes").put({
          key,
          projectId,
          lineId,
          ...record,
          recordedAt: Date.now(),
        });
        tx.oncomplete = () => resolve(key);
        tx.onerror = () => reject(tx.error);
      });
    }

    async deleteTake(projectId, lineId) {
      const db = await this.dbPromise;
      const key = `${projectId}::${lineId}`;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("takes", "readwrite");
        tx.objectStore("takes").delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    async listTakes(projectId) {
      const db = await this.dbPromise;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("takes", "readonly");
        const idx = tx.objectStore("takes").index("by_project");
        const req = idx.getAll(projectId);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    }
  }

  global.VoiceStudioStorage = VoiceStudioStorage;
})(window);
