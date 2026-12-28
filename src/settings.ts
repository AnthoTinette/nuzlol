import { supabase } from "./supabase";

// Réglages des règles du jeu, modifiables à la main dans Supabase (table game_settings, voir
// supabase/schema.sql) pour équilibrer sans toucher au code.
//
// Les valeurs ci-dessous sont celles par défaut. Au démarrage, loadGameSettings() les remplace par
// celles de la table. Ce sont des `export let` : les modules qui les importent voient toujours la
// valeur à jour. Une valeur absente, invalide ou hors limites garde sa valeur par défaut.

export let MAX_INVENTORY_SIZE = 6;
// Ennui : +BOREDOM_GAIN à chaque partie jouée sans le champion, remis à 0 quand il est joué.
// À MAX_BOREDOM, le champion s'enfuit de l'équipe.
export let MAX_BOREDOM = 6;
export let BOREDOM_GAIN = 1;
// Ennui et fatigue d'un champion à son arrivée dans l'équipe (gardés sous leurs maximums).
export let START_BOREDOM = 0;
export let START_FATIGUE = 0;
// Fatigue : +OVEREXPOSURE_GAIN à chaque partie jouée d'affilée avec le champion (dès la 2e),
// −OVEREXPOSURE_DECAY à chaque partie jouée avec un autre. À MAX_OVEREXPOSURE ou plus, le champion
// est épuisé : injouable jusqu'à ce que sa fatigue retombe à 0, sauf s'il est le dernier de
// l'équipe. Si toute l'équipe est épuisée, seuls les moins fatigués peuvent être joués.
export let MAX_OVEREXPOSURE = 5;
export let OVEREXPOSURE_GAIN = 2;
export let OVEREXPOSURE_DECAY = 1;
// Un shiny supporte mieux l'ennui et la fatigue : ses deux maximums sont plus hauts d'autant.
export let SHINY_LIMIT_BONUS = 2;
// Points par partie gagnée ou perdue.
export let WIN_POINTS = 10;
export let LOSS_POINTS = 10;
// Montées de niveau : LEVEL_BASE_POINTS au niveau 2, puis ×LEVEL_GROWTH à chaque niveau suivant.
export let LEVEL_BASE_POINTS = 5;
export let LEVEL_GROWTH = 1.25;
// Bonus d'équipe à chaque victoire : TEAM_BONUS_FACTOR × (1, 3, 6, 10…) selon le nombre de
// champions de niveau 2 ou plus.
export let TEAM_BONUS_FACTOR = 1;
// Part des points rapportés par ses niveaux qu'on perd quand un champion sort (1 = tout).
export let LOSS_VALUE_SHARE = 1;
// Roue après une victoire : part par kill, et par assist (partagée entre les champions tués).
export let KILL_PERCENT = 5;
export let ASSIST_PERCENT = 3;
// Même chose après une défaite : le champion joué est perdu, mais un adversaire peut être capturé.
export let DEFEAT_KILL_PERCENT = 2;
export let DEFEAT_ASSIST_PERCENT = 1;
// Abandon adverse avant ce nombre de minutes : 100 % de capture sur la roue (0 = règle désactivée).
export let SURRENDER_CAPTURE_MINUTES = 16;
// Lancers de roue après une victoire, et après une victoire MVP.
export let WHEEL_SPINS = 1;
export let MVP_WHEEL_SPINS = 2;
// Victoires d'affilée nécessaires pour gagner le tirage d'un champion aléatoire.
export let STREAK_FOR_REWARD = 3;
// Chance (en %) de trouver un objet après une victoire. Une victoire MVP ou ACE en donne toujours un.
export let ITEM_DROP_PERCENT = 25;
// Chance (en %) de trouver un objet après une défaite.
export let DEFEAT_ITEM_DROP_PERCENT = 10;
// Chance (en %) qu'un champion capturé (roue ou série de victoires) soit shiny.
export let SHINY_PERCENT = 1;

type Spec = { min: number; max: number; integer: boolean; set: (value: number) => void };

// Clé dans la table -> limites acceptées et variable à mettre à jour.
const SPECS: Record<string, Spec> = {
  max_inventory_size: { min: 1, max: 12, integer: true, set: (v) => (MAX_INVENTORY_SIZE = v) },
  max_boredom: { min: 1, max: 30, integer: true, set: (v) => (MAX_BOREDOM = v) },
  boredom_gain: { min: 0, max: 10, integer: true, set: (v) => (BOREDOM_GAIN = v) },
  start_boredom: { min: 0, max: 30, integer: true, set: (v) => (START_BOREDOM = v) },
  start_fatigue: { min: 0, max: 30, integer: true, set: (v) => (START_FATIGUE = v) },
  max_fatigue: { min: 1, max: 30, integer: true, set: (v) => (MAX_OVEREXPOSURE = v) },
  fatigue_gain: { min: 0, max: 10, integer: true, set: (v) => (OVEREXPOSURE_GAIN = v) },
  fatigue_decay: { min: 0, max: 10, integer: true, set: (v) => (OVEREXPOSURE_DECAY = v) },
  shiny_limit_bonus: { min: 0, max: 30, integer: true, set: (v) => (SHINY_LIMIT_BONUS = v) },
  win_points: { min: 0, max: 1000, integer: true, set: (v) => (WIN_POINTS = v) },
  loss_points: { min: 0, max: 1000, integer: true, set: (v) => (LOSS_POINTS = v) },
  level_base_points: { min: 0, max: 1000, integer: false, set: (v) => (LEVEL_BASE_POINTS = v) },
  level_growth: { min: 1, max: 3, integer: false, set: (v) => (LEVEL_GROWTH = v) },
  team_bonus_factor: { min: 0, max: 20, integer: false, set: (v) => (TEAM_BONUS_FACTOR = v) },
  loss_value_share: { min: 0, max: 1, integer: false, set: (v) => (LOSS_VALUE_SHARE = v) },
  kill_percent: { min: 0, max: 100, integer: false, set: (v) => (KILL_PERCENT = v) },
  assist_percent: { min: 0, max: 100, integer: false, set: (v) => (ASSIST_PERCENT = v) },
  defeat_kill_percent: { min: 0, max: 100, integer: false, set: (v) => (DEFEAT_KILL_PERCENT = v) },
  defeat_assist_percent: { min: 0, max: 100, integer: false, set: (v) => (DEFEAT_ASSIST_PERCENT = v) },
  surrender_capture_minutes: { min: 0, max: 60, integer: true, set: (v) => (SURRENDER_CAPTURE_MINUTES = v) },
  wheel_spins: { min: 1, max: 10, integer: true, set: (v) => (WHEEL_SPINS = v) },
  mvp_wheel_spins: { min: 1, max: 10, integer: true, set: (v) => (MVP_WHEEL_SPINS = v) },
  streak_for_reward: { min: 1, max: 50, integer: true, set: (v) => (STREAK_FOR_REWARD = v) },
  item_drop_percent: { min: 0, max: 100, integer: false, set: (v) => (ITEM_DROP_PERCENT = v) },
  defeat_item_drop_percent: { min: 0, max: 100, integer: false, set: (v) => (DEFEAT_ITEM_DROP_PERCENT = v) },
  shiny_percent: { min: 0, max: 100, integer: false, set: (v) => (SHINY_PERCENT = v) },
};

// Lit la table et applique les valeurs valides. Ne bloque jamais l'application : en cas d'erreur
// (table absente, réseau), les valeurs par défaut restent en place.
export async function loadGameSettings(): Promise<void> {
  try {
    const { data, error } = await supabase.from("game_settings").select("key, value");
    if (error) throw error;
    for (const row of data ?? []) {
      const spec = SPECS[row.key];
      const value = Number(row.value);
      if (!spec) {
        console.warn(`Réglage inconnu ignoré : ${row.key}`);
        continue;
      }
      const valid =
        Number.isFinite(value) &&
        value >= spec.min &&
        value <= spec.max &&
        (!spec.integer || Number.isInteger(value));
      if (valid) spec.set(value);
      else
        console.warn(
          `Réglage ${row.key} = ${row.value} ignoré : attendu ${spec.integer ? "un entier " : ""}entre ${spec.min} et ${spec.max}.`,
        );
    }
  } catch (error) {
    console.warn("Réglages du jeu indisponibles, valeurs par défaut utilisées.", error);
  }
}

// ---------- Calculs dérivés des réglages ----------

// La prochaine partie d'affilée épuiserait le champion.
// `max` : fatigue maximale du champion (plus haute pour un shiny).
export const overexposureAtRisk = (overexposure: number, max = MAX_OVEREXPOSURE) =>
  overexposure + OVEREXPOSURE_GAIN >= max;

// La prochaine partie jouée sans lui ferait fuir le champion.
// `max` : ennui maximal du champion (plus haut pour un shiny).
export const boredomAtRisk = (boredom: number, max = MAX_BOREDOM) =>
  BOREDOM_GAIN > 0 && boredom + BOREDOM_GAIN >= max;

export const levelUpPoints = (level: number) =>
  level < 2 ? 0 : Math.round(LEVEL_BASE_POINTS * LEVEL_GROWTH ** (level - 2));

export const teamBonusPoints = (leveledChampions: number) =>
  Math.round((TEAM_BONUS_FACTOR * (leveledChampions * (leveledChampions + 1))) / 2);

// Points rapportés par les niveaux d'un champion. `startLevel` : niveau auquel il est arrivé dans
// l'équipe (un shiny arrive plus haut) ; seuls les niveaux gagnés au-delà comptent.
export const championValue = (level: number, startLevel = 1) => {
  let total = 0;
  for (let step = Math.max(startLevel + 1, 2); step <= level; step += 1) total += levelUpPoints(step);
  return total;
};

export const lossPenalty = (level: number, startLevel = 1) =>
  Math.round(championValue(level, startLevel) * LOSS_VALUE_SHARE);
