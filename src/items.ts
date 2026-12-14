import { supabase } from "./supabase";

// Objets à trouver après les victoires, modifiables à la main dans Supabase (table game_items, voir
// supabase/schema.sql) : nom, icône, effet, chance d'être tiré, activé ou non.
//
// Le catalogue ci-dessous est celui par défaut. Au démarrage, loadGameItems() le remplace par celui
// de la table. Si la table est absente, vide ou illisible, le catalogue par défaut reste en place.
// Une ligne invalide est ignorée (avertissement dans la console).

// Effets connus du code : ajouter un effet demande de le coder ici.
//   fatigue : retire `amount` de fatigue (null : remet à 0). Un champion épuisé n'est rétabli que
//             si sa fatigue retombe à 0.
//   boredom : retire `amount` d'ennui (null : remet à 0).
export type ItemEffect = "fatigue" | "boredom";
const EFFECTS: ItemEffect[] = ["fatigue", "boredom"];

export type ItemDef = {
  id: string;
  name: string;
  icon: string;
  description: string;
  effect: ItemEffect;
  amount: number | null; // null : remet la jauge à 0
  weight: number; // chance relative d'être l'objet trouvé (0 : ne tombe plus)
};

// Sac d'objets : identifiant de l'objet -> nombre possédé.
export type ItemBag = Record<string, number>;

type Gauges = { overexposure: number; boredom: number; exhausted?: boolean };

export let ITEMS: ItemDef[] = [
  {
    id: "potion",
    name: "Potion de repos",
    icon: "🧪",
    description: "Fatigue −3. Un champion épuisé n'est rétabli que si sa fatigue retombe à 0.",
    effect: "fatigue",
    amount: 3,
    weight: 55,
  },
  {
    id: "remedy",
    name: "Remède anti-ennui",
    icon: "🍬",
    description: "Ennui remis à 0 : le champion ne pense plus à s'enfuir.",
    effect: "boredom",
    amount: null,
    weight: 30,
  },
  {
    id: "elixir",
    name: "Élixir de vigueur",
    icon: "⚗️",
    description: "Fatigue remise à 0 : même épuisé, le champion peut de nouveau être joué.",
    effect: "fatigue",
    amount: null,
    weight: 15,
  },
];

export const itemDef = (id: string) => ITEMS.find((item) => item.id === id);

// L'objet a-t-il un effet sur ce champion ?
export function itemUsable(item: ItemDef, champion: Gauges) {
  return item.effect === "fatigue"
    ? champion.overexposure > 0 || Boolean(champion.exhausted)
    : champion.boredom > 0;
}

export function applyItem<T extends Gauges>(item: ItemDef, champion: T): T {
  const lower = (value: number) => (item.amount === null ? 0 : Math.max(value - item.amount, 0));
  if (item.effect === "boredom") return { ...champion, boredom: lower(champion.boredom) };
  const overexposure = lower(champion.overexposure);
  return { ...champion, overexposure, exhausted: Boolean(champion.exhausted) && overexposure > 0 };
}

type Row = {
  id: string;
  name: string;
  icon: string | null;
  description: string | null;
  effect: string;
  amount: number | string | null;
  weight: number | string;
  enabled: boolean;
};

function parseRow(row: Row): ItemDef | string {
  const weight = Number(row.weight);
  const amount = row.amount === null ? null : Number(row.amount);
  if (!row.id?.trim()) return "identifiant vide";
  if (!row.name?.trim()) return "nom vide";
  if (!EFFECTS.includes(row.effect as ItemEffect))
    return `effet « ${row.effect} » inconnu (attendu : ${EFFECTS.join(", ")})`;
  if (amount !== null && !(Number.isInteger(amount) && amount >= 1 && amount <= 30))
    return "amount attendu entier entre 1 et 30, ou vide pour remettre à 0";
  if (!(Number.isFinite(weight) && weight >= 0)) return "weight attendu positif ou nul";
  return {
    id: row.id.trim(),
    name: row.name.trim(),
    icon: row.icon?.trim() || "🎁",
    description: row.description?.trim() || "",
    effect: row.effect as ItemEffect,
    amount,
    weight,
  };
}

// Lit la table et remplace le catalogue. Ne bloque jamais l'application.
export async function loadGameItems(): Promise<void> {
  try {
    const { data, error } = await supabase
      .from("game_items")
      .select("id, name, icon, description, effect, amount, weight, enabled")
      .order("sort", { ascending: true });
    if (error) throw error;
    const items: ItemDef[] = [];
    for (const row of (data ?? []) as Row[]) {
      if (!row.enabled) continue;
      const parsed = parseRow(row);
      if (typeof parsed === "string") console.warn(`Objet ${row.id} ignoré : ${parsed}.`);
      else items.push(parsed);
    }
    if (items.length) ITEMS = items;
    else if (data?.length) ITEMS = []; // tous désactivés : plus aucun objet ne tombe
  } catch (error) {
    console.warn("Objets du jeu indisponibles, catalogue par défaut utilisé.", error);
  }
}
