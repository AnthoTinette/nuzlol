import { supabase } from "./supabase";

// Stockage des données du joueur dans Supabase (table user_data, une ligne par clé).
//
// L'application lit et écrit de façon synchrone (getItem / setItem, comme l'ancien localStorage) :
// toutes les données du joueur sont chargées en mémoire à la connexion, puis chaque modification
// est envoyée à Supabase peu après (les écritures rapprochées sont regroupées).
// Les valeurs sont gardées en JSON dans la base, donc lisibles et filtrables depuis Supabase.

export type SaveStatus = "saved" | "saving" | "error";

// `npm run dev` travaille sur une table à part, pour tester sans toucher aux vraies données.
// VITE_DATA_TABLE (fichier .env) permet de forcer une table, ex. user_data pour déboguer la prod.
export const TABLE: string =
  import.meta.env.VITE_DATA_TABLE || (import.meta.env.DEV ? "user_data_dev" : "user_data");
const FLUSH_DELAY_MS = 600;
const RETRY_DELAY_MS = 5000;
// Anciennes clés du navigateur, reprises dans Supabase à la première connexion.
const LEGACY_PREFIX = "rift-vault-";

const cache = new Map<string, string>();
const dirty = new Set<string>();
const removed = new Set<string>();
let userId: string | null = null;
let loading: Promise<void> | null = null;
let loadingFor: string | null = null;
let timer: number | null = null;
let flushing: Promise<void> | null = null;
let status: SaveStatus = "saved";
const listeners = new Set<(status: SaveStatus) => void>();

function setStatus(next: SaveStatus) {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener(next);
}

export function getSaveStatus() {
  return status;
}

export function onSaveStatus(listener: (status: SaveStatus) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const hasPendingWrites = () => dirty.size > 0 || removed.size > 0 || flushing !== null;

// Les valeurs écrites par l'application sont du JSON ; une valeur qui n'en est pas reste une chaîne.
function toJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function schedule(delay = FLUSH_DELAY_MS) {
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = null;
    void flush();
  }, delay);
}

// Envoie à Supabase tout ce qui a changé depuis le dernier envoi.
export async function flush(): Promise<void> {
  if (flushing) {
    await flushing;
    if (dirty.size || removed.size) return flush();
    return;
  }
  if (!userId || (!dirty.size && !removed.size)) return;
  const owner = userId;
  const upserts = [...dirty].flatMap((key) => {
    const text = cache.get(key);
    return text === undefined ? [] : [{ user_id: owner, key, value: toJson(text) }];
  });
  const deletes = [...removed];
  dirty.clear();
  removed.clear();
  setStatus("saving");

  flushing = (async () => {
    try {
      if (upserts.length) {
        const { error } = await supabase.from(TABLE).upsert(upserts, { onConflict: "user_id,key" });
        if (error) throw error;
      }
      if (deletes.length) {
        const { error } = await supabase
          .from(TABLE)
          .delete()
          .eq("user_id", owner)
          .in("key", deletes);
        if (error) throw error;
      }
      setStatus(dirty.size || removed.size ? "saving" : "saved");
    } catch (error) {
      console.error("Sauvegarde Supabase impossible", error);
      // On remet ce qui n'est pas parti, sauf si la clé a été réécrite ou supprimée entre-temps.
      for (const row of upserts) if (!removed.has(row.key)) dirty.add(row.key);
      for (const key of deletes) if (!dirty.has(key)) removed.add(key);
      setStatus("error");
      schedule(RETRY_DELAY_MS);
    }
  })();
  try {
    await flushing;
  } finally {
    flushing = null;
  }
  if (dirty.size || removed.size) schedule();
}

async function migrateLegacyData(owner: string) {
  const legacy: { key: string; text: string }[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(LEGACY_PREFIX)) legacy.push({ key, text: localStorage.getItem(key) ?? "" });
    }
  } catch {
    return;
  }
  if (!legacy.length) return;

  const rows = legacy.map(({ key, text }) => ({ user_id: owner, key, value: toJson(text) }));
  const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: "user_id,key" });
  if (error) throw error;
  for (const { key, text } of legacy) cache.set(key, text);
  // Les données sont dans Supabase : on vide le navigateur, pour qu'un autre compte Discord
  // connecté ici plus tard ne les reprenne pas.
  for (const { key } of legacy) localStorage.removeItem(key);
}

// Charge toutes les données du joueur connecté. À la toute première connexion (rien dans
// Supabase), les données déjà présentes dans ce navigateur sont reprises.
export function loadUserData(owner: string): Promise<void> {
  if (loading && loadingFor === owner) return loading;
  loadingFor = owner;
  loading = (async () => {
    const { data, error } = await supabase.from(TABLE).select("key, value").eq("user_id", owner);
    if (error) throw error;
    cache.clear();
    dirty.clear();
    removed.clear();
    for (const row of data ?? []) {
      cache.set(row.key, typeof row.value === "string" ? row.value : JSON.stringify(row.value));
    }
    if (!data?.length) await migrateLegacyData(owner);
    userId = owner;
  })();
  loading.catch(() => {
    loading = null;
    loadingFor = null;
  });
  return loading;
}

export async function clearUserData() {
  await flush().catch(() => undefined);
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  userId = null;
  loading = null;
  loadingFor = null;
  cache.clear();
  dirty.clear();
  removed.clear();
}

// Clés enregistrées pour le joueur connecté (sert aux outils de dev).
export const storedKeys = () => [...cache.keys()];

// Remplace localStorage dans l'application : même interface, mais les données vont dans Supabase.
export const cloudStorage = {
  getItem(key: string): string | null {
    return cache.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    const text = String(value);
    if (cache.get(key) === text) return;
    cache.set(key, text);
    removed.delete(key);
    dirty.add(key);
    schedule();
  },
  removeItem(key: string) {
    if (!cache.has(key)) return;
    cache.delete(key);
    dirty.delete(key);
    removed.add(key);
    schedule();
  },
};

// En quittant la page, on tente d'envoyer les derniers changements et on prévient s'il en reste.
if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flush();
  });
  window.addEventListener("beforeunload", (event) => {
    if (!hasPendingWrites()) return;
    void flush();
    event.preventDefault();
  });
}
