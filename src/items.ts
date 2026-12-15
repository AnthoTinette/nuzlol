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
//   capture : ball. S'active pour la prochaine partie (victoire ou défaite) et ajoute `amount` % de
//             capture à sa roue, pris sur « Dans le cul » (null : 100 %, capture assurée). Il faut
//             au moins un kill dans la partie : sinon la ball reste active pour la suivante.
//   shiny   : s'active pour le prochain champion obtenu (roue ou série de victoires) et ajoute
//             `amount` % à sa chance d'être shiny (null : shiny assuré). Consommée quand ce
//             champion rejoint l'équipe.
export type ItemEffect = "fatigue" | "boredom" | "capture" | "shiny";
const EFFECTS: ItemEffect[] = ["fatigue", "boredom", "capture", "shiny"];

export type ItemDef = {
  id: string;
  name: string;
  icon: string;
  description: string;
  effect: ItemEffect;
  amount: number | null; // null : remet la jauge à 0 (ball : 100 % de capture)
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
    id: "tibbers",
    name: "Tibbers",
    icon: "🧸",
    description: "Ennui −2 : un câlin à l'ourson et le champion reprend goût à l'aventure.",
    effect: "boredom",
    amount: 2,
    weight: 25,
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
  {
    id: "superball",
    name: "Super Ball",
    icon: "🔵",
    description: "Prochaine partie : +10 % de capture sur la roue, victoire ou défaite.",
    effect: "capture",
    amount: 10,
    weight: 10,
  },
  {
    id: "masterball",
    name: "Master Ball",
    icon: "🟣",
    description: "Prochaine partie : +30 % de capture sur la roue, victoire ou défaite.",
    effect: "capture",
    amount: 30,
    weight: 4,
  },
  {
    id: "overmegabrokenball",
    name: "Over Mega Broken Ball",
    icon: "🌈",
    description: "Prochaine partie : 100 % de capture, la roue ne peut plus tomber sur « Dans le cul ».",
    effect: "capture",
    amount: null,
    weight: 1,
  },
  {
    id: "shinypotion",
    name: "Potion chromatique",
    icon: "🌟",
    description: "Prochain champion obtenu (roue ou série de victoires) : +20 % de chance d'être shiny.",
    effect: "shiny",
    amount: 20,
    weight: 5,
  },
];

export const itemDef = (id: string) => ITEMS.find((item) => item.id === id);

// Ball : s'active pour la prochaine partie au lieu d'être utilisée sur un champion.
export const isBall = (item: ItemDef) => item.effect === "capture";

// Part de capture ajoutée à la roue par une ball, en points de %.
export const ballBonus = (item: ItemDef) => item.amount ?? 100;

// Potion shiny : s'active pour le prochain champion obtenu.
export const isShinyPotion = (item: ItemDef) => item.effect === "shiny";

// Chance shiny ajoutée par une potion shiny, en points de %.
export const shinyBonus = (item: ItemDef) => item.amount ?? 100;

// Objet qu'on active (ball, potion shiny) au lieu de l'utiliser sur un champion.
export const isActivable = (item: ItemDef) => isBall(item) || isShinyPotion(item);

// L'objet a-t-il un effet sur ce champion ? (Jamais pour un objet à activer.)
export function itemUsable(item: ItemDef, champion: Gauges) {
  if (isActivable(item)) return false;
  return item.effect === "fatigue"
    ? champion.overexposure > 0 || Boolean(champion.exhausted)
    : champion.boredom > 0;
}

export function applyItem<T extends Gauges>(item: ItemDef, champion: T): T {
  if (isActivable(item)) return champion;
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
  const percent = row.effect === "capture" || row.effect === "shiny";
  const maxAmount = percent ? 100 : 30;
  if (amount !== null && !(Number.isInteger(amount) && amount >= 1 && amount <= maxAmount))
    return percent
      ? "amount attendu entier entre 1 et 100 (en %), ou vide pour 100 %"
      : "amount attendu entier entre 1 et 30, ou vide pour remettre à 0";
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
