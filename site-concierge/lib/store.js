/**
 * Offline-first localStorage persistence for CarProof Research.
 * Safely no-ops under Node tests where globalThis.localStorage is undefined.
 */

const STORAGE_KEY = "carproof.research.state.v1";

export class OfflineStore {
  static load() {
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  static save(snapshot) {
    try {
      if (typeof localStorage === "undefined") return false;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
      return true;
    } catch {
      return false;
    }
  }

  static clear() {
    try {
      if (typeof localStorage === "undefined") return false;
      localStorage.removeItem(STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  }
}

