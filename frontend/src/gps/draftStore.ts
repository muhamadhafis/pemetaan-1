import type { CalibrationOffset, CalibrationPresetKey } from "./calibration";
import type { LngLat } from "./geodesy";

export interface AreaSurveyDraft {
  id: string;
  updatedAt: number;
  name: string;
  ownerName: string;
  description: string;
  categoryId: string;
  captureMethod: "gps_walk" | "gps_patok" | "manual_draw" | "hybrid" | "import_file";
  preset: CalibrationPresetKey;
  vertices: LngLat[];
  vertexAccuracies: number[];
  offset: CalibrationOffset | null;
  calibrationDurationSec: number;
}

const DB_NAME = "petapantau_field_drafts";
const STORE_NAME = "area_drafts";
const DRAFT_KEY = "active_area_survey";
const FALLBACK_LS_KEY = "petapantau_active_area_survey";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAreaDraft(draft: Omit<AreaSurveyDraft, "id" | "updatedAt">): Promise<void> {
  const record: AreaSurveyDraft = {
    ...draft,
    id: DRAFT_KEY,
    updatedAt: Date.now(),
  };
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    try {
      localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(record));
    } catch {
      // ignore storage quota errors
    }
  }
}

export async function loadAreaDraft(): Promise<AreaSurveyDraft | null> {
  try {
    const db = await openDB();
    const res = await new Promise<AreaSurveyDraft | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(DRAFT_KEY);
      req.onsuccess = () => resolve((req.result as AreaSurveyDraft | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (res) return res;
  } catch {
    // fallback below
  }

  try {
    const raw = localStorage.getItem(FALLBACK_LS_KEY);
    return raw ? (JSON.parse(raw) as AreaSurveyDraft) : null;
  } catch {
    return null;
  }
}

export async function clearAreaDraft(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(DRAFT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
  try {
    localStorage.removeItem(FALLBACK_LS_KEY);
  } catch {
    // ignore
  }
}
