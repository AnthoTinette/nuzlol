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
//   pick    : ball au choix. S'active pour la prochaine partie comme une ball, mais la roue ne
//             tourne pas : le joueur choisit lui-même le champion à capturer parmi ceux de la roue
//             (`amount` ignoré). Sans kill, elle est consommée sans effet.
//   repel   : répulsif. S'active pour la prochaine partie : avant le premier lancer de sa roue
//             (victoire ou défaite), le joueur peut retirer un champion, dont les chances sont
//             partagées entre les champions restants (`amount` ignoré). Consommé par cette partie.
//   loot    : aspirateur à objets. S'active pour les LOOT_GAMES prochaines parties comptées : la
//             chance de trouver un objet passe à `amount` % (victoire ou défaite) si elle était
//             plus basse (null : objet assuré).
//   bribe   : pot-de-vin. S'active pour la prochaine partie et ajoute `amount` points (sur 100) à
//             la note de fin de partie du joueur, pour tenter de voler le MVP ou l'ACE (null :
//             MVP ou ACE assuré). Consommé par la prochaine partie synchronisée.
//   sacrifice : rien à activer. Tant que l'objet est dans le sac, une défaite qui ferait perdre le
//             champion joué propose d'en sacrifier un autre à sa place (`amount` ignoré). Consommé
//             seulement si le joueur accepte.
//   trinket : se pose sur un champion (un seul par champion), avec toujours un bonus et un malus.
//             Son pouvoir est codé dans TRINKET_POWERS, selon l'identifiant (`amount` ignoré).
export type ItemEffect =
  | "fatigue"
  | "boredom"
  | "capture"
  | "pick"
  | "shiny"
  | "bribe"
  | "repel"
  | "loot"
  | "sacrifice"
  | "trinket";
const EFFECTS: ItemEffect[] = [
  "fatigue",
  "boredom",
  "capture",
  "pick",
  "shiny",
  "bribe",
  "repel",
  "loot",
  "sacrifice",
  "trinket",
];

// Rareté d'un objet : couleur du liseré autour de son image (gris, bleu, violet, doré).
export type ItemRarity = "common" | "rare" | "epic" | "legendary";
const RARITIES: ItemRarity[] = ["common", "rare", "epic", "legendary"];
export const RARITY_LABELS: Record<ItemRarity, string> = {
  common: "Commun",
  rare: "Rare",
  epic: "Épique",
  legendary: "Légendaire",
};

export type ItemDef = {
  id: string;
  name: string;
  icon: string;
  description: string;
  effect: ItemEffect;
  amount: number | null; // null : remet la jauge à 0 (ball : 100 % de capture)
  weight: number; // chance relative d'être l'objet trouvé (0 : ne tombe plus)
  rarity: ItemRarity;
  price: number; // prix chez le marchand, en moula
};

// Prix par défaut d'un objet sans prix (ligne Supabase vide), selon sa rareté.
const RARITY_PRICES: Record<ItemRarity, number> = { common: 25, rare: 50, epic: 90, legendary: 200 };

// Sac d'objets : identifiant de l'objet -> nombre possédé.
export type ItemBag = Record<string, number>;

type Gauges = { overexposure: number; boredom: number; exhausted?: boolean; trinket?: string };

// Pouvoir d'un trinket : toujours un bonus et un malus. Les effets de partie ne valent que pour les
// parties jouées après la pose du trinket ; les maximums de jauges changent dès la pose.
export type TrinketPower = {
  bonus: string;
  malus: string;
  killCapture?: number; // points de % ajoutés par kill sur la roue de la partie
  lostOnMiss?: boolean; // le porteur est perdu si cette roue tombe sur « Dans le cul »
  shinyBonus?: number; // points de % de chance shiny ajoutés sur la roue de la partie
  winPoints?: number; // points de run ajoutés à une victoire (négatif : retirés)
  lossPoints?: number; // points de run perdus en plus sur une défaite
  moulaFactor?: number; // multiplie la moula de la partie
  dropBonus?: number; // points de % de chance de trouver un objet
  survivesDefeat?: boolean; // survit à une défaite, puis le trinket se brise
  fatigueMax?: number; // ajouté à la fatigue maximale
  boredomMax?: number; // ajouté à l'ennui maximal
  fatiguePerGame?: number; // fatigue en plus à chaque partie jouée avec lui
  boredomPerGame?: number; // ennui en plus à chaque partie jouée sans lui
};

export const TRINKET_POWERS: Record<string, TrinketPower> = {
  hunterpact: {
    bonus: "+2 % de capture par kill sur la roue de ses parties",
    malus: "si cette roue tombe sur « Dans le cul », il est perdu",
    killCapture: 2,
    lostOnMiss: true,
  },
  steelheart: {
    bonus: "fatigue maximale +3",
    malus: "ennui maximal −2",
    fatigueMax: 3,
    boredomMax: -2,
  },
  cushion: {
    bonus: "ennui maximal +2",
    malus: "fatigue maximale −1",
    boredomMax: 2,
    fatigueMax: -1,
  },
  greedcoin: {
    bonus: "moula doublée sur ses parties",
    malus: "ses victoires rapportent 5 points de moins",
    moulaFactor: 2,
    winPoints: -5,
  },
  cursedblade: {
    bonus: "ses victoires rapportent 8 points de plus",
    malus: "ses défaites coûtent 12 points de plus",
    winPoints: 8,
    lossPoints: 12,
  },
  guardianangel: {
    bonus: "il survit à une défaite, puis le trinket se brise",
    malus: "fatigue maximale −2",
    survivesDefeat: true,
    fatigueMax: -2,
  },
  luckyclover: {
    bonus: "+15 % de chance de trouver un objet sur ses parties",
    malus: "+1 ennui de plus à chaque partie jouée sans lui",
    dropBonus: 15,
    boredomPerGame: 1,
  },
  prism: {
    bonus: "+5 % de chance shiny sur la roue de ses parties",
    malus: "+1 fatigue de plus à chaque partie jouée avec lui",
    shinyBonus: 5,
    fatiguePerGame: 1,
  },
};

const trinket = (
  id: string,
  name: string,
  icon: string,
  rarity: ItemRarity,
  weight: number,
  price: number,
): ItemDef => ({
  id,
  name,
  icon,
  description: `Bonus : ${TRINKET_POWERS[id].bonus}. Malus : ${TRINKET_POWERS[id].malus}.`,
  effect: "trinket",
  amount: null,
  weight,
  rarity,
  price,
});

const TRINKETS: ItemDef[] = [
  trinket("hunterpact", "Pacte du chasseur", "🏹", "epic", 5, 90),
  trinket("steelheart", "Cœur d'acier", "🛡️", "rare", 6, 60),
  trinket("cushion", "Coussin moelleux", "🛋️", "rare", 6, 55),
  trinket("greedcoin", "Pièce d'avarice", "👑", "rare", 6, 60),
  trinket("cursedblade", "Lame maudite", "🗡️", "epic", 5, 80),
  trinket("guardianangel", "Ange gardien", "👼", "legendary", 1, 200),
  trinket("luckyclover", "Trèfle capricieux", "🍀", "rare", 6, 55),
  trinket("prism", "Prisme instable", "🔮", "epic", 4, 85),
];

// Objet de sacrifice : à part du reste, car il reste en jeu même sans ligne dans Supabase.
const SCAPEHEN: ItemDef = {
  id: "scapehen",
  name: "La Poule émissaire",
  icon: "🐔",
  description:
    "Courage, sacrifions les autres ! En cas de défaite, choisis un autre champion de l'équipe à perdre à la place de celui qui a joué.",
  effect: "sacrifice",
  amount: null,
  weight: 1,
  rarity: "legendary",
  price: 220,
};

export let ITEMS: ItemDef[] = [
  {
    id: "potion",
    name: "Potion de repos",
    icon: "🧪",
    description: "Fatigue −3. Un champion épuisé n'est rétabli que si sa fatigue retombe à 0.",
    effect: "fatigue",
    amount: 3,
    weight: 55,
    rarity: "common",
    price: 25,
  },
  {
    id: "remedy",
    name: "Remède anti-ennui",
    icon: "🍬",
    description: "Ennui remis à 0 : le champion ne pense plus à s'enfuir.",
    effect: "boredom",
    amount: null,
    weight: 30,
    rarity: "common",
    price: 30,
  },
  {
    id: "tibbers",
    name: "Tibbers",
    icon: "🧸",
    description: "Ennui −2 : un câlin à l'ourson et le champion reprend goût à l'aventure.",
    effect: "boredom",
    amount: 2,
    weight: 25,
    rarity: "common",
    price: 20,
  },
  {
    id: "elixir",
    name: "Élixir de vigueur",
    icon: "⚗️",
    description: "Fatigue remise à 0 : même épuisé, le champion peut de nouveau être joué.",
    effect: "fatigue",
    amount: null,
    weight: 15,
    rarity: "rare",
    price: 50,
  },
  {
    id: "superball",
    name: "Super Ball",
    icon: "🔵",
    description: "Prochaine partie : +10 % de capture sur la roue, victoire ou défaite.",
    effect: "capture",
    amount: 10,
    weight: 10,
    rarity: "rare",
    price: 45,
  },
  {
    id: "masterball",
    name: "Master Ball",
    icon: "🟣",
    description: "Prochaine partie : +30 % de capture sur la roue, victoire ou défaite.",
    effect: "capture",
    amount: 30,
    weight: 4,
    rarity: "epic",
    price: 90,
  },
  {
    id: "overmegabrokenball",
    name: "Over Mega Broken Ball",
    icon: "🌈",
    description: "Prochaine partie : 100 % de capture, la roue ne peut plus tomber sur « Dans le cul ».",
    effect: "capture",
    amount: null,
    weight: 1,
    rarity: "legendary",
    price: 250,
  },
  {
    id: "ballsac",
    name: "Ball Sac",
    icon: "👝",
    description:
      "Prochaine partie : pas de roue, tu choisis toi-même le champion à capturer parmi ceux de la roue.",
    effect: "pick",
    amount: null,
    weight: 1,
    rarity: "legendary",
    price: 200,
  },
  {
    id: "shinypotion",
    name: "Potion chromatique",
    icon: "🌟",
    description: "Prochain champion obtenu (roue ou série de victoires) : +20 % de chance d'être shiny.",
    effect: "shiny",
    amount: 20,
    weight: 5,
    rarity: "epic",
    price: 80,
  },
  {
    id: "praynspray",
    name: "Spray n' Pray",
    icon: "🌶️",
    description:
      "Prochaine partie : avant de lancer la roue, repousse un champion. Ses chances sont partagées entre les champions restants.",
    effect: "repel",
    amount: null,
    weight: 8,
    rarity: "rare",
    price: 55,
  },
  {
    id: "dyson",
    name: "Dyson",
    icon: "🧹",
    description:
      "Aspire les objets : 50 % de chance d'en trouver un après chacune de tes 3 prochaines parties, victoire ou défaite.",
    effect: "loot",
    amount: 50,
    weight: 4,
    rarity: "epic",
    price: 90,
  },
  {
    id: "mvp",
    name: "MVP",
    icon: "💰",
    description:
      "Most Valuable Payer. Prochaine partie : +20 points sur ta note de fin de partie, de quoi voler le MVP ou l'ACE.",
    effect: "bribe",
    amount: 20,
    weight: 5,
    rarity: "epic",
    price: 70,
  },
  SCAPEHEN,
  ...TRINKETS,
];

// Catalogue par défaut, gardé pour les raretés des lignes qui n'en donnent pas.
const DEFAULT_ITEMS = ITEMS;

export const itemDef = (id: string) => ITEMS.find((item) => item.id === id);

// Trinket : se pose sur un champion.
export const isTrinket = (item: ItemDef) => item.effect === "trinket";

// Pouvoir du trinket porté par un champion (aucun si le trinket a été désactivé dans Supabase).
export const trinketPower = (champion: { trinket?: string }): TrinketPower | undefined =>
  champion.trinket && itemDef(champion.trinket) ? TRINKET_POWERS[champion.trinket] : undefined;

// Ball : s'active pour la prochaine partie au lieu d'être utilisée sur un champion.
export const isBall = (item: ItemDef) => item.effect === "capture" || item.effect === "pick";

// Ball au choix (Ball Sac) : le joueur choisit le champion au lieu de faire tourner la roue.
export const isPickBall = (item: ItemDef) => item.effect === "pick";

// Part de capture ajoutée à la roue par une ball, en points de % (aucune pour la ball au choix).
export const ballBonus = (item: ItemDef) => (isPickBall(item) ? 0 : (item.amount ?? 100));

// Potion shiny : s'active pour le prochain champion obtenu.
export const isShinyPotion = (item: ItemDef) => item.effect === "shiny";

// Chance shiny ajoutée par une potion shiny, en points de %.
export const shinyBonus = (item: ItemDef) => item.amount ?? 100;

// Pot-de-vin (MVP) : s'active pour la prochaine partie.
export const isBribe = (item: ItemDef) => item.effect === "bribe";

// Points (sur 100) ajoutés à la note de fin de partie par un pot-de-vin.
export const bribeBonus = (item: ItemDef) => item.amount ?? 100;

// Aspirateur à objets (Dyson) : actif pendant LOOT_GAMES parties comptées.
export const LOOT_GAMES = 3;
export const isLoot = (item: ItemDef) => item.effect === "loot";

// Chance (en %) de trouver un objet par partie tant que l'aspirateur est actif.
export const lootPercent = (item: ItemDef) => item.amount ?? 100;

// Répulsif (Spray n' Pray) : s'active pour la prochaine partie.
export const isRepel = (item: ItemDef) => item.effect === "repel";

// Objet de sacrifice (La Poule émissaire) : proposé tout seul après une défaite.
export const isSacrifice = (item: ItemDef) => item.effect === "sacrifice";

// Objet qu'on active (ball, potion shiny, pot-de-vin, répulsif) au lieu de l'utiliser sur un champion.
export const isActivable = (item: ItemDef) =>
  isBall(item) || isShinyPotion(item) || isBribe(item) || isRepel(item) || isLoot(item);

// L'objet a-t-il un effet sur ce champion ? (Jamais pour un objet à activer.)
export function itemUsable(item: ItemDef, champion: Gauges) {
  if (isActivable(item) || isSacrifice(item)) return false;
  if (isTrinket(item)) return champion.trinket !== item.id;
  return item.effect === "fatigue"
    ? champion.overexposure > 0 || Boolean(champion.exhausted)
    : champion.boredom > 0;
}

export function applyItem<T extends Gauges>(item: ItemDef, champion: T): T {
  if (isActivable(item) || isSacrifice(item) || isTrinket(item)) return champion;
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
  rarity: string | null;
  price?: number | string | null;
  enabled: boolean;
};

function parseRow(row: Row): ItemDef | string {
  const weight = Number(row.weight);
  const amount = row.amount === null ? null : Number(row.amount);
  if (!row.id?.trim()) return "identifiant vide";
  if (!row.name?.trim()) return "nom vide";
  if (!EFFECTS.includes(row.effect as ItemEffect))
    return `effet « ${row.effect} » inconnu (attendu : ${EFFECTS.join(", ")})`;
  if (row.effect === "trinket" && !TRINKET_POWERS[row.id.trim()])
    return `trinket sans pouvoir codé (attendu : ${Object.keys(TRINKET_POWERS).join(", ")})`;
  const percent = ["capture", "pick", "shiny", "bribe", "repel", "loot"].includes(row.effect);
  const maxAmount = percent ? 100 : 30;
  if (amount !== null && !(Number.isInteger(amount) && amount >= 1 && amount <= maxAmount))
    return percent
      ? "amount attendu entier entre 1 et 100, ou vide pour 100"
      : "amount attendu entier entre 1 et 30, ou vide pour remettre à 0";
  if (!(Number.isFinite(weight) && weight >= 0)) return "weight attendu positif ou nul";
  if (row.price !== null && row.price !== undefined && row.price !== "") {
    const price = Number(row.price);
    if (!(Number.isInteger(price) && price >= 0)) return "price attendu entier positif ou nul";
  }
  // Rareté vide (ou colonne absente) : celle du catalogue par défaut pour cet objet, sinon commun.
  const rarity = (row.rarity?.trim() ||
    DEFAULT_ITEMS.find((item) => item.id === row.id.trim())?.rarity ||
    "common") as ItemRarity;
  if (!RARITIES.includes(rarity))
    return `rarity « ${row.rarity} » inconnue (attendu : ${RARITIES.join(", ")})`;
  return {
    id: row.id.trim(),
    name: row.name.trim(),
    icon: row.icon?.trim() || "🎁",
    // Trinket : le texte suit toujours le pouvoir codé.
    description:
      row.effect === "trinket"
        ? (TRINKETS.find((item) => item.id === row.id.trim())?.description ?? "")
        : row.description?.trim() || "",
    effect: row.effect as ItemEffect,
    amount,
    weight,
    rarity,
    // Prix vide (ou colonne absente) : celui du catalogue par défaut, sinon selon la rareté.
    price:
      row.price === null || row.price === undefined || row.price === ""
        ? (DEFAULT_ITEMS.find((item) => item.id === row.id.trim())?.price ?? RARITY_PRICES[rarity])
        : Number(row.price),
  };
}

// Lit la table et remplace le catalogue. Ne bloque jamais l'application.
export async function loadGameItems(): Promise<void> {
  try {
    const columns = "id, name, icon, description, effect, amount, weight, enabled";
    const read = (select: string) =>
      supabase.from("game_items").select(select).order("sort", { ascending: true });
    // Colonnes ajoutées après coup (rarity, price) : si elles manquent encore dans Supabase, on
    // lit ce qui existe.
    let { data, error } = await read(`${columns}, rarity, price`);
    if (error) ({ data, error } = await read(`${columns}, rarity`));
    if (error) ({ data, error } = await read(columns));
    if (error) throw error;
    const items: ItemDef[] = [];
    for (const row of (data ?? []) as unknown as Row[]) {
      if (!row.enabled) continue;
      const parsed = parseRow(row);
      if (typeof parsed === "string") console.warn(`Objet ${row.id} ignoré : ${parsed}.`);
      else items.push(parsed);
    }
    // Un trinket ou La Poule émissaire sans ligne dans la table reste en jeu (une ligne
    // enabled = false le retire).
    const listed = new Set(((data ?? []) as unknown as Row[]).map((row) => row.id));
    if (items.length) ITEMS = [...items, ...[SCAPEHEN, ...TRINKETS].filter((item) => !listed.has(item.id))];
    else if (data?.length) ITEMS = []; // tous désactivés : plus aucun objet ne tombe
  } catch (error) {
    console.warn("Objets du jeu indisponibles, catalogue par défaut utilisé.", error);
  }
}
