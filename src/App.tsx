import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Account } from "./AuthGate";
import { championColors } from "./championColors";
import { useShinyArt } from "./shinyArt";
import { cloudStorage, getSaveStatus, onSaveStatus, type SaveStatus } from "./storage";
import { createPortal } from "react-dom";
import DevTools from "./DevTools";
import { supabase } from "./supabase";
import {
  applyItem,
  isActivable,
  isBall,
  isBribe,
  isPickBall,
  isRepel,
  isSacrifice,
  isLoot,
  lootPercent,
  LOOT_GAMES,
  isShinyPotion,
  itemDef,
  itemUsable,
  RARITY_LABELS,
  ballBonus,
  bribeBonus,
  shinyBonus,
  ITEMS,
  isTrinket,
  TRINKET_POWERS,
  trinketPower,
  type ItemBag,
  type ItemDef,
  type TrinketPower,
} from "./items";
import {
  ASSIST_PERCENT,
  BOREDOM_GAIN,
  DEFEAT_ASSIST_PERCENT,
  DEFEAT_KILL_PERCENT,
  ITEM_DROP_PERCENT,
  DEFEAT_ITEM_DROP_PERCENT,
  KILL_PERCENT,
  LOSS_POINTS,
  MAX_BOREDOM,
  MAX_INVENTORY_SIZE,
  MAX_OVEREXPOSURE,
  MVP_WHEEL_SPINS,
  OVEREXPOSURE_DECAY,
  OVEREXPOSURE_GAIN,
  SHINY_LIMIT_BONUS,
  SHINY_PERCENT,
  START_BOREDOM,
  START_FATIGUE,
  STREAK_FOR_REWARD,
  SURRENDER_CAPTURE_MINUTES,
  WHEEL_SPINS,
  WIN_POINTS,
  boredomAtRisk,
  championValue,
  levelUpPoints,
  lossPenalty,
  overexposureAtRisk,
  teamBonusPoints,
} from "./settings";

type Champion = {
  id: string;
  name: string;
  title: string;
  color: string;
};

// Suivi de la vie d'un champion dans l'équipe.
type InventoryChampion = Champion & {
  quantity: number;
  wins: number; // victoires depuis son arrivée dans l'équipe
  games: number; // parties jouées avec lui depuis son arrivée
  boredom: number; // ennui de 0 à MAX_BOREDOM : +BOREDOM_GAIN par game sans le jouer
  streak: number; // parties jouées d'affilée avec lui, 0 dès qu'un autre est joué
  overexposure: number; // fatigue, épuisé à partir de MAX_OVEREXPOSURE
  exhausted?: boolean; // épuisé : injouable tant que la fatigue n'est pas retombée à 0
  addedAt: number; // arrivée dans l'équipe (timestamp)
  syncedAt: number; // fin de la dernière partie prise en compte (timestamp)
  shiny?: boolean; // version shiny, tirée à la capture (SHINY_PERCENT)
  nickname?: string; // surnom donné par le joueur dans l'inventaire
  trinket?: string; // trinket porté (identifiant de l'objet), un seul à la fois
  trinketAt?: number; // pose du trinket : il n'agit que sur les parties jouées ensuite
};

const MAX_NICKNAME_LENGTH = 20;
// Nom affiché d'un champion de l'équipe : son surnom s'il en a un, sinon son vrai nom.
const displayName = (champion: { name: string; nickname?: string }) =>
  champion.nickname || champion.name;

// Shiny : comme dans Pokémon, un champion capturé a SHINY_PERCENT % de chance d'être une version
// rare aux couleurs différentes. Tiré au moment de la capture (roue, série de victoires) ; le
// starter et les ajouts manuels ne le sont jamais. Purement visuel. `bonus` : points de % ajoutés
// par une potion shiny active.
const rollShiny = (bonus = 0) => Math.random() * 100 < SHINY_PERCENT + bonus;

// Étincelles d'une carte shiny : position (en %), taille (px) et décalage de l'animation (s).
const SHINY_SPARKLES: [number, number, number, number][] = [
  [12, 18, 18, 0],
  [78, 12, 14, 0.7],
  [88, 46, 20, 1.5],
  [20, 52, 12, 2.1],
  [56, 28, 16, 1.1],
  [70, 70, 13, 2.6],
  [36, 8, 11, 1.8],
  [8, 80, 15, 0.4],
];

// Effets brillants d'une illustration shiny (carte d'inventaire, carte du LoLdex) : reflet
// holographique, éclat qui balaie l'image, étincelles et cadre irisé qui tourne (sauf frame={false},
// quand le cadre est posé ailleurs). À placer dans un
// conteneur en position relative.
function ShinyEffects({ frame = true }: { frame?: boolean }) {
  return (
    <>
      <div className="shiny-holo" aria-hidden="true" />
      <div className="shiny-shine" aria-hidden="true" />
      <div className="shiny-sparkles" aria-hidden="true">
        {SHINY_SPARKLES.map(([left, top, size, delay], index) => (
          <i
            key={index}
            style={
              {
                left: `${left}%`,
                top: `${top}%`,
                "--sparkle-size": `${size}px`,
                "--sparkle-delay": `${delay}s`,
              } as React.CSSProperties
            }
          >
            ✦
          </i>
        ))}
      </div>
      {frame && <div className="shiny-frame" aria-hidden="true" />}
    </>
  );
}

type DdragonChampion = {
  id: string;
  name: string;
  title: string;
};

const DDRAGON = "https://ddragon.leagueoflegends.com";
const DEFAULT_COLOR = "#596b68";

// Data Dragon ne fournit pas de couleur : chaque champion a la sienne, calculée depuis son
// illustration (src/championColors.ts, npm run champion-colors). DEFAULT_COLOR ne sert qu'aux
// champions sortis après le dernier calcul.

async function fetchChampions(signal?: AbortSignal): Promise<Champion[]> {
  const versionsResponse = await fetch(`${DDRAGON}/api/versions.json`, { signal });
  if (!versionsResponse.ok) throw new Error(`Data Dragon (versions) : ${versionsResponse.status}`);
  const versions: string[] = await versionsResponse.json();

  const catalogResponse = await fetch(`${DDRAGON}/cdn/${versions[0]}/data/fr_FR/champion.json`, {
    signal,
  });
  if (!catalogResponse.ok) throw new Error(`Data Dragon (champions) : ${catalogResponse.status}`);
  const catalog = await catalogResponse.json();

  return Object.values(catalog.data as Record<string, DdragonChampion>)
    .map((champion) => {
      return {
        id: champion.id,
        name: champion.name,
        title: champion.title.charAt(0).toUpperCase() + champion.title.slice(1),
        color: championColors[champion.id] ?? DEFAULT_COLOR,
      };
    })
    .sort((first, second) => first.name.localeCompare(second.name, "fr"));
}

// Les règles chiffrées (taille d'équipe, ennui, fatigue, points, roue…) sont dans settings.ts et
// se règlent dans Supabase (table game_settings).

// Champions qu'on a le droit de jouer : les non épuisés. Exceptions : le dernier champion de
// l'équipe reste jouable, et si toute l'équipe est épuisée, les moins fatigués le sont.
function playableIds(team: { id: string; overexposure: number; exhausted?: boolean }[]) {
  if (team.length <= 1) return new Set(team.map((champion) => champion.id));
  const rested = team.filter((champion) => !champion.exhausted);
  if (rested.length) return new Set(rested.map((champion) => champion.id));
  const least = Math.min(...team.map((champion) => champion.overexposure));
  return new Set(
    team.filter((champion) => champion.overexposure === least).map((champion) => champion.id),
  );
}

// ---------- Objets ----------
// Trouvés après certaines parties (ITEM_DROP_PERCENT par victoire, toujours en MVP ou ACE ;
// DEFEAT_ITEM_DROP_PERCENT par défaite), gardés dans le sac, qui passe d'une run à l'autre.
// Le catalogue (nom, effet, chance d'être tiré) vient de la table game_items : voir items.ts.

// Objets affichés : sac dans l'onglet Inventaire, annonce des objets trouvés après une synchro et
// règle. À false, ils sont masqués mais continuent de s'ajouter au sac en coulisses.
const SHOW_ITEMS = true;

// Nombre pseudo-aléatoire stable dans [0, 1) tiré d'un texte (FNV-1a) : une même partie donne
// toujours le même résultat, même si elle est recomptée.
function stableRandom(text: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 2 ** 32;
}

// Graine du tirage d'objet d'une partie, propre au joueur : l'identifiant de la partie est le même
// pour les 10 joueurs, on y ajoute donc le champion joué (unique dans une partie).
const dropSeed = (matchId: string, championName: string) =>
  `${matchId}:${championName.trim().toLowerCase()}`;

// Objet trouvé après une partie (un au plus) : toujours sur une victoire MVP ou ACE, sinon
// ITEM_DROP_PERCENT par victoire et DEFEAT_ITEM_DROP_PERCENT par défaite. `boost` : chance
// minimale (en %) donnée par un aspirateur actif (Dyson), victoire ou défaite. `bonus` : points de
// % ajoutés par le trinket du champion joué.
function itemDropOf(match: MatchSummary, boost = 0, bonus = 0): string | null {
  const guaranteed = match.win && Boolean(match.rating?.badge);
  const chance =
    Math.max(match.win ? ITEM_DROP_PERCENT : DEFEAT_ITEM_DROP_PERCENT, boost) + bonus;
  const seed = dropSeed(match.id, match.championName);
  if (!guaranteed && stableRandom(`${seed}:drop`) * 100 >= chance) return null;
  const total = ITEMS.reduce((sum, item) => sum + item.weight, 0);
  if (total <= 0) return null;
  let roll = stableRandom(`${seed}:item`) * total;
  for (const item of ITEMS) {
    roll -= item.weight;
    if (roll < 0) return item.id;
  }
  return null;
}

// ---------- Moula (pièces d'or) ----------
// Gagnée à chaque partie comptée, selon la note de fin de partie (sur 100) : note ÷ 3, arrondie
// au supérieur. Une partie sans note ne rapporte rien. Gardée d'une run à l'autre, comme le sac.
function moulaOf(match: MatchSummary): number {
  const rating = match.rating;
  if (!rating) return 0;
  const score = rating.scale === 100 ? rating.score : rating.score * 10;
  return Math.max(Math.ceil(score / 3), 0);
}

const formatMoula = (value: number) => value.toLocaleString("fr-FR");

// Pièce d'or de la moula : disque doré frappé d'un « M ».
function MoulaCoin({ size = 28 }: { size?: number }) {
  return (
    <svg className="moula-coin" viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id="moula-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff1b0" />
          <stop offset="0.45" stopColor="#f0b93a" />
          <stop offset="1" stopColor="#9a6410" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15" fill="url(#moula-gold)" stroke="#6b4508" strokeWidth="1.2" />
      <circle cx="16" cy="16" r="11.5" fill="none" stroke="#7a520e" strokeWidth="1" strokeDasharray="1.6 1.4" />
      <path
        d="M10 21.5 V 10.5 L 16 17 L 22 10.5 V 21.5"
        fill="none"
        stroke="#6b4508"
        strokeWidth="2.6"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path d="M7 11 A 10 10 0 0 1 13 6.5" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" opacity="0.7" />
    </svg>
  );
}

// ---------- Marchand ----------
// Il apparaît toutes les MERCHANT_EVERY parties comptées et propose MERCHANT_OFFERS objets
// différents, tirés selon leur poids (un objet qui ne tombe plus n'est pas vendu). Chaque offre
// s'achète une fois, en moula. Il repart à la partie comptée suivante.
const MERCHANT_NAME = "Léon le Marchand";
const MERCHANT_EVERY = 5;
const MERCHANT_OFFERS = 5;
// Prix (en moula) pour que le marchand renouvelle toutes ses offres.
const MERCHANT_REROLL_PRICE = 30;
// rolls : nombre de fois où le joueur a payé pour renouveler les offres pendant ce passage.
type Merchant = { at: number; offers: { item: string; sold?: boolean }[]; rolls?: number };

// Le marchand rachète les objets du sac à moindre coût : la moitié de leur prix, au moins 1 moula.
const MERCHANT_BUYBACK = 0.5;
const sellPriceOf = (item: ItemDef) => Math.max(Math.floor(item.price * MERCHANT_BUYBACK), 1);

function drawMerchantOffers(): Merchant["offers"] {
  const pool = ITEMS.filter((item) => item.weight > 0);
  const offers: Merchant["offers"] = [];
  while (offers.length < MERCHANT_OFFERS && pool.length) {
    const total = pool.reduce((sum, item) => sum + item.weight, 0);
    let roll = Math.random() * total;
    const index = Math.max(
      pool.findIndex((item) => (roll -= item.weight) < 0),
      0,
    );
    offers.push({ item: pool[index].id });
    pool.splice(index, 1);
  }
  return offers;
}

function addItems(bag: ItemBag | undefined, items: string[]): ItemBag {
  const next = { ...(bag ?? {}) };
  for (const id of items) next[id] = (next[id] ?? 0) + 1;
  return next;
}

// Niveau d'arrivée d'un champion capturé en version shiny (1 pour un champion normal).
const SHINY_START_LEVEL = 3;

// Le niveau monte d'un cran à chaque partie gagnée avec le champion. Un shiny arrive directement
// au niveau SHINY_START_LEVEL (ses victoires, elles, restent les vraies).
const startLevelOf = (champion: { shiny?: boolean }) => (champion.shiny ? SHINY_START_LEVEL : 1);
const levelOf = (champion: { wins: number; shiny?: boolean }) =>
  startLevelOf(champion) + champion.wins;

// Un shiny supporte mieux l'ennui et la fatigue : ses deux maximums sont plus hauts (SHINY_LIMIT_BONUS).
// Certains trinkets les changent aussi (jamais sous 1).
const maxBoredomOf = (champion: { shiny?: boolean; trinket?: string }) =>
  Math.max(
    MAX_BOREDOM +
      (champion.shiny ? SHINY_LIMIT_BONUS : 0) +
      (trinketPower(champion)?.boredomMax ?? 0),
    1,
  );
const maxFatigueOf = (champion: { shiny?: boolean; trinket?: string }) =>
  Math.max(
    MAX_OVEREXPOSURE +
      (champion.shiny ? SHINY_LIMIT_BONUS : 0) +
      (trinketPower(champion)?.fatigueMax ?? 0),
    1,
  );

// Pouvoir du trinket d'un champion pour une partie : seulement si elle a été jouée après la pose.
const trinketPowerAt = (champion: InventoryChampion | undefined, playedAt: number) =>
  champion && playedAt > (champion.trinketAt ?? 0) ? trinketPower(champion) : undefined;

// Champion joué dans cette partie avec un trinket actif, pour la roue.
type TrinketCarrier = { champion: InventoryChampion; power: TrinketPower };
function trinketCarrierOf(
  match: MatchSummary,
  team: InventoryChampion[],
): TrinketCarrier | undefined {
  const champion = team.find((item) => normalize(item.id) === normalize(match.championName));
  const power = trinketPowerAt(champion, match.playedAt);
  return champion && power ? { champion, power } : undefined;
}

// Points que coûte le départ d'un champion, et ce qu'il vaut : seuls les niveaux vraiment gagnés
// (au-delà de son niveau d'arrivée) comptent.
const penaltyOf = (champion: { wins: number; shiny?: boolean }) =>
  lossPenalty(levelOf(champion), startLevelOf(champion));
const valueOfChampion = (champion: { wins: number; shiny?: boolean }) =>
  championValue(levelOf(champion), startLevelOf(champion));

// ---------- Points de run ----------
// Victoire et défaite rapportent ou coûtent un nombre fixe de points. Chaque montée de niveau
// rapporte un peu plus que la précédente (croissance exponentielle douce). À chaque victoire, le
// bonus d'équipe dépend du nombre de champions montés (niveau 2 ou plus) et grandit plus vite que
// ce nombre : faire tourner l'équipe rapporte bien plus que jouer un ou deux champions. Un champion
// qui sort de l'équipe fait perdre les points que ses niveaux ont rapportés. Le score ne descend
// jamais sous 0. Valeurs et formules : settings.ts.

const signed = (value: number) => `${value < 0 ? "−" : "+"}${Math.abs(value)}`;
const formatGames = (value: number) => `${value} partie${value > 1 ? "s" : ""}`;
const formatPoints = (value: number) => `${value} point${Math.abs(value) > 1 ? "s" : ""}`;

const imageUrl = (id: string) => `${DDRAGON}/cdn/img/champion/splash/${id}_0.jpg`;

function shuffle<T>(items: T[]) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[randomIndex]] = [copy[randomIndex], copy[index]];
  }
  return copy;
}

// Trois starters différents, tirés au hasard parmi tous les champions.
function drawTeam(catalog: Champion[]) {
  return shuffle(catalog).slice(0, 3);
}

type StoredInventoryChampion = Champion & Partial<Omit<InventoryChampion, keyof Champion>>;

// Limite la taille de l'équipe et complète les champions enregistrés avant l'arrivée des niveaux
// (ils démarrent niveau 1, sans ennui, et seules les parties à venir comptent pour eux).
function limitInventory(items: StoredInventoryChampion[]): InventoryChampion[] {
  const now = Date.now();
  let remaining = MAX_INVENTORY_SIZE;
  return items.reduce<InventoryChampion[]>((limited, item) => {
    if (remaining <= 0) return limited;
    // Un champion ne peut être qu'une fois dans l'équipe (les anciens doublons sont ramenés à 1).
    if (limited.some((other) => other.id === item.id)) return limited;
    const quantity = 1;
    const addedAt = item.addedAt ?? now;
    limited.push({
      ...item,
      quantity,
      wins: Math.max(item.wins ?? 0, 0),
      games: Math.max(item.games ?? 0, 0),
      boredom: Math.min(Math.max(item.boredom ?? 0, 0), maxBoredomOf(item) - 1),
      streak: Math.max(item.streak ?? 0, 0),
      // Joué en dernier recours, un champion épuisé peut dépasser MAX_OVEREXPOSURE.
      overexposure: Math.min(Math.max(item.overexposure ?? 0, 0), 99),
      exhausted: item.exhausted ?? (item.overexposure ?? 0) >= maxFatigueOf(item),
      addedAt,
      syncedAt: item.syncedAt ?? addedAt,
    });
    remaining -= quantity;
    return limited;
  }, []);
}

function Icon({
  name,
  size = 20,
}: {
  name:
    | "dice"
    | "archive"
    | "satchel"
    | "spark"
    | "plus"
    | "check"
    | "close"
    | "trash"
    | "pencil"
    | "wheel"
    | "history"
    | "flag"
    | "star"
    | "trophy"
    | "grid"
    | "sync"
    | "book"
    | "sun"
    | "moon";
  size?: number;
}) {
  const paths = {
    pencil: (
      <>
        <path d="M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19 4 20zM14 6.5l3.5 3.5" />
      </>
    ),
    dice: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="4" />
        <path d="M8 8h.01M16 8h.01M12 12h.01M8 16h.01M16 16h.01" />
      </>
    ),
    archive: (
      <>
        <path d="M4 7.5h16v12H4zM3 4.5h18v3H3zM9 11h6" />
      </>
    ),
    // Besace en cuir : rabat à boucle et longue lanière en travers (sac d'objets).
    satchel: (
      <>
        <path d="M4.5 11.5 15.5 2.6c2.4-1.9 4.5-.6 4.5 2.4v6.5" strokeWidth="1.5" />
        <path d="M4 10.5h16a1.5 1.5 0 0 1 1.5 1.5v7a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-7A1.5 1.5 0 0 1 4 10.5Z" />
        <path d="M2.5 12.5v2.2c2.8 2 6.1 2.9 9.5 2.9s6.7-.9 9.5-2.9v-2.2" />
        <path d="M10.6 16.2h2.8v3h-2.8z" />
      </>
    ),
    spark: (
      <path d="m12 3 1.45 4.55L18 9l-4.55 1.45L12 15l-1.45-4.55L6 9l4.55-1.45L12 3Zm6 11 .72 2.28L21 17l-2.28.72L18 20l-.72-2.28L15 17l2.28-.72L18 14Z" />
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    history: (
      <>
        <path d="M3 12a9 9 0 1 0 3-6.7" />
        <path d="M3 4v5h5" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    wheel: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />
      </>
    ),
    flag: <path d="M5 21V4M5 4h11l-2 4 2 4H5" />,
    star: <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z" />,
    trophy: (
      <>
        <path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" />
        <path d="M8 6H4v1a4 4 0 0 0 4 4M16 6h4v1a4 4 0 0 1-4 4" />
        <path d="M12 13v4M8 20h8M10 17h4" />
      </>
    ),
    sync: (
      <>
        <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
        <path d="M4 4v4h4" />
        <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
        <path d="M20 20v-4h-4" />
      </>
    ),
    grid: (
      <>
        <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
      </>
    ),
    book: (
      <>
        <path d="M5 5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2V5Z" />
        <path d="M5 20a2 2 0 0 0 2 2h12v-4" />
        <circle cx="12" cy="10.5" r="3" />
        <path d="M9 10.5h6" />
      </>
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </>
    ),
    moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />,
    check: <path d="m5 12 4 4L19 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    trash: (
      <>
        <path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" />
      </>
    ),
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

type CardProgress = {
  level: number;
  games: number;
  wins: number;
  boredom: number;
  overexposure: number;
  streak: number;
  favorite: boolean;
  exhausted?: boolean;
  playable?: boolean; // faux : épuisé, il ne peut pas être joué
};

// Champ de saisie du surnom, à la place du nom sur la carte. Entrée ou clic ailleurs : enregistre ;
// Échap : annule ; vide : le champion reprend son vrai nom.
function NicknameInput({
  champion,
  onSubmit,
  onCancel,
}: {
  champion: { name: string; nickname?: string };
  onSubmit: (nickname: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(displayName(champion));
  const done = useRef(false); // la fermeture du champ peut déclencher un blur : une seule réponse
  function finish(save: boolean) {
    if (done.current) return;
    done.current = true;
    if (save) onSubmit(value);
    else onCancel();
  }
  return (
    <input
      className="nickname-input"
      value={value}
      maxLength={MAX_NICKNAME_LENGTH}
      placeholder={champion.name}
      aria-label={`Surnom de ${champion.name}`}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") finish(true);
        else if (event.key === "Escape") finish(false);
      }}
    />
  );
}

function ChampionCard({
  champion,
  index,
  compact = false,
  selectable = false,
  locked = false,
  selectionState,
  onSelect,
  progress,
  starter = false,
  shiny = false,
  nameField,
}: {
  champion: Champion & { nickname?: string; trinket?: string };
  nameField?: React.ReactNode; // remplace le nom pendant qu'on renomme le champion
  index: number;
  compact?: boolean;
  starter?: boolean; // premier champion de la run en cours
  shiny?: boolean; // version shiny : couleurs changées et reflets
  selectable?: boolean;
  locked?: boolean; // carte affichée mais non cliquable (une run est déjà en cours)
  selectionState?: "selected" | "ignored";
  onSelect?: () => void;
  progress?: CardProgress;
}) {
  // Shiny : portrait recoloré (teinte dominante passée à l'opposée, peau protégée).
  const portrait = useShinyArt(imageUrl(champion.id), shiny, loadingUrl(champion.id));
  const maxBoredom = maxBoredomOf({ shiny, trinket: champion.trinket });
  const maxFatigue = maxFatigueOf({ shiny, trinket: champion.trinket });

  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (!selectable || locked || selectionState) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect?.();
    }
  }

  return (
    <article
      className={`champion-card reveal-card ${compact ? "compact" : ""} ${
        selectable ? "selectable" : ""
      } ${locked ? "locked" : ""} ${starter ? "starter" : ""} ${shiny ? "shiny" : ""} ${
        progress?.exhausted && progress.playable === false ? "exhausted" : ""
      } ${selectionState ?? ""}`}
      style={{ "--delay": `${index * 90}ms`, "--accent": champion.color } as React.CSSProperties}
      onClick={selectable && !locked && !selectionState ? onSelect : undefined}
      onKeyDown={handleKeyDown}
      role={selectable && !locked ? "button" : undefined}
      tabIndex={selectable && !locked && !selectionState ? 0 : undefined}
      aria-label={
        selectable && !locked ? `Choisir ${champion.name}` : undefined
      }
    >
      <img src={portrait} alt={`Portrait de ${displayName(champion)}${shiny ? " (shiny)" : ""}`} />
      <div className="card-shade" />
      {shiny && (
        <>
          <ShinyEffects />
          <div className="shiny-tag" title={`Version shiny : ${formatPercent(SHINY_PERCENT)} de chance à chaque capture`}>
            ✦ SHINY
          </div>
        </>
      )}
      {starter && (
        <div className="starter-tag" title="Champion starter de la run">
          <Icon name="star" size={11} />
          STARTER
        </div>
      )}
      {progress?.exhausted && (
        <div
          className={`exhausted-tag ${progress.playable ? "allowed" : ""}`}
          title={
            progress.playable
              ? "Épuisé, mais jouable : c'est ton dernier recours"
              : "Épuisé : injouable tant que sa fatigue n'est pas retombée à 0"
          }
        >
          {progress.playable ? "ÉPUISÉ · JOUABLE" : "ÉPUISÉ"}
        </div>
      )}
      <div className="card-copy">
        {nameField ?? <h3>{displayName(champion)}</h3>}
        <span>{champion.nickname ? `${champion.name}, ${champion.title}` : champion.title}</span>
        {progress && (
          <div className="card-progress">
            <b
              className="level-chip"
              title={progress.favorite ? "Champion le plus joué" : undefined}
            >
              {progress.favorite && <Icon name="star" size={11} />}
              Niv. {progress.level}
            </b>
            <em>
              {progress.games} partie{progress.games > 1 ? "s" : ""}
            </em>
            <div
              className={`boredom ${boredomAtRisk(progress.boredom, maxBoredom) ? "high" : ""}`}
              role="img"
              aria-label={`Ennui ${progress.boredom} sur ${maxBoredom}`}
              title={`Ennui ${progress.boredom}/${maxBoredom} : +${BOREDOM_GAIN} par game sans le jouer, il s'enfuit à ${maxBoredom}`}
            >
              <em>Ennui</em>
              {Array.from({ length: maxBoredom }, (_, step) => (
                <i key={step} className={step < progress.boredom ? "on" : ""} />
              ))}
            </div>
            <div
              className={`boredom overexposure ${
                progress.exhausted ||
                (progress.streak > 0 && overexposureAtRisk(progress.overexposure, maxFatigue))
                  ? "high"
                  : ""
              }`}
              role="img"
              aria-label={`Fatigue ${progress.overexposure} sur ${maxFatigue}${progress.exhausted ? ", épuisé" : ""}`}
              title={`Fatigue ${progress.overexposure}/${maxFatigue} : +${OVEREXPOSURE_GAIN} par game jouée avec lui d'affilée (dès la 2e), −${OVEREXPOSURE_DECAY} par game avec un autre champion. À ${maxFatigue} : épuisé, injouable jusqu'à ce que la fatigue retombe à 0`}
            >
              <em>{progress.exhausted ? "Épuisé" : "Fatigue"}</em>
              {Array.from({ length: maxFatigue }, (_, step) => (
                <i key={step} className={step < progress.overexposure ? "on" : ""} />
              ))}
            </div>
          </div>
        )}
      </div>
      {!compact && <div className="card-number">0{index + 1}</div>}
      {selectionState && (
        <div className={`selection-result ${selectionState}`}>
          {selectionState === "selected" ? (
            <>
              <span>
                <Icon name="check" size={18} />
              </span>
              Ajouté à l'inventaire
            </>
          ) : (
            "Ignoré"
          )}
        </div>
      )}
    </article>
  );
}

const WHEEL_STORAGE_KEY = "rift-vault-wheel";
// Lancers autorisés pour la roue générée par une partie : 1, ou plus si le joueur était MVP
// (meilleur joueur d'une victoire) ou ACE (meilleur joueur d'une défaite).
const WHEEL_SPINS_KEY = "rift-vault-wheel-spins";
type SpinBadge = "MVP" | "ACE";
// pick : roue remplie avec une Ball Sac, le joueur choisit le champion au lieu de la lancer.
// pickShiny : shiny tiré au premier choix et gardé, pour qu'en changer ne relance pas le shiny.
type WheelSpins = {
  matchId: string;
  allowed: number;
  used: number;
  badge?: SpinBadge;
  pick?: boolean;
  pickShiny?: boolean;
  // Spray n' Pray : un champion peut encore être retiré de la roue avant le premier lancer.
  repel?: boolean;
  // Trinket du champion joué : celui qui est perdu si la roue tombe sur « Dans le cul », et les
  // points de % de chance shiny ajoutés à cette roue.
  risk?: string;
  shinyBonus?: number;
};
function loadWheelSpins(): WheelSpins | null {
  try {
    const raw = JSON.parse(cloudStorage.getItem(WHEEL_SPINS_KEY) ?? "null");
    if (raw && typeof raw.allowed === "number" && typeof raw.used === "number") {
      const badge = raw.badge === "MVP" || raw.badge === "ACE" ? (raw.badge as SpinBadge) : undefined;
      return {
        matchId: String(raw.matchId ?? ""),
        allowed: raw.allowed,
        used: raw.used,
        badge,
        ...(raw.pick === true ? { pick: true } : {}),
        ...(typeof raw.pickShiny === "boolean" ? { pickShiny: raw.pickShiny } : {}),
        ...(raw.repel === true ? { repel: true } : {}),
        ...(typeof raw.risk === "string" ? { risk: raw.risk } : {}),
        ...(typeof raw.shinyBonus === "number" ? { shinyBonus: raw.shinyBonus } : {}),
      };
    }
  } catch {
    // ignoré
  }
  return null;
}
function saveWheelSpins(spins: WheelSpins) {
  try {
    cloudStorage.setItem(WHEEL_SPINS_KEY, JSON.stringify(spins));
  } catch {
    // ignoré
  }
}
// Champion de remplacement : tiré au hasard parmi tous les champions du jeu quand celui à jouer
// n'est pas disponible. Il n'entre pas dans l'inventaire, mais la prochaine partie jouée avec lui
// (après le tirage) compte pour la capture ; il est consommé par cette partie.
const WHEEL_SUBSTITUTE_KEY = "rift-vault-wheel-substitute";
type WheelSubstitute = { championId: string; drawnAt: number };
function loadSubstitute(): WheelSubstitute | null {
  try {
    const raw = JSON.parse(cloudStorage.getItem(WHEEL_SUBSTITUTE_KEY) ?? "null");
    if (raw && typeof raw.championId === "string" && typeof raw.drawnAt === "number") {
      return { championId: raw.championId, drawnAt: raw.drawnAt };
    }
  } catch {
    // ignoré
  }
  return null;
}
// Parties jouées avec un remplaçant : elles comptent aussi pour les points (±10) et l'ennui.
// Gardées à part, car le remplaçant est retiré dès que la partie est vue (onglet Historique
// compris), parfois avant que la synchronisation ne compte les points.
const SUBSTITUTE_MATCHES_KEY = "rift-vault-substitute-matches";
function loadSubstituteMatches(): string[] {
  try {
    const saved = JSON.parse(cloudStorage.getItem(SUBSTITUTE_MATCHES_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
function addSubstituteMatch(matchId: string) {
  try {
    const ids = [matchId, ...loadSubstituteMatches().filter((id) => id !== matchId)];
    cloudStorage.setItem(SUBSTITUTE_MATCHES_KEY, JSON.stringify(ids.slice(0, 50)));
  } catch {
    // ignoré
  }
}
function saveSubstitute(substitute: WheelSubstitute | null) {
  try {
    if (substitute) cloudStorage.setItem(WHEEL_SUBSTITUTE_KEY, JSON.stringify(substitute));
    else cloudStorage.removeItem(WHEEL_SUBSTITUTE_KEY);
  } catch {
    // ignoré
  }
}

const SPIN_DURATION_MS = 7000;
// Pause sur un champion déjà dans l'équipe avant que la roue se relance toute seule.
const OWNED_REROLL_DELAY_MS = 1800;

// Une entrée de la roue est soit un champion, soit un texte libre (sans `champion`).
// `weight` est un poids relatif : la part affichée est toujours calculée par rapport au total.
type WheelEntry = { id: string; name: string; weight: number; champion?: Champion };
type WheelWinner = {
  id: string;
  name: string;
  champion?: Champion;
  chance: number;
  shiny?: boolean; // tiré dès le résultat de la roue, pour l'annoncer tout de suite
  shinyChance?: number; // chance shiny au moment du tirage (potion shiny comprise)
  potion?: boolean; // potion shiny active comptée dans ce tirage
  picked?: boolean; // choisi à la main grâce à une Ball Sac, sans lancer la roue
  inDex?: boolean; // déjà dans le LoLdex au moment du tirage (l'ajout à l'équipe l'y fait entrer)
  trinketLoss?: string; // nom du champion perdu à cause de son trinket sur ce tirage raté
};
type EntryType = "champion" | "text";

// Couleurs reprises des cartes de l'app, pour rester dans la même palette.
const WHEEL_PALETTE = [
  "#9D352C",
  "#486572",
  "#8B7041",
  "#59446D",
  "#547E73",
  "#9A4455",
  "#6F4936",
  "#497486",
];

// L'entrée « Dans le cul » (non-capture) est toujours rouge pour être repérée d'un coup d'œil,
// dans un ton plus sourd que le rouge pur pour ne pas agresser l'œil.
const MISS_COLOR = "#B8473C";
// Sans les teintes rouges, pour ne pas confondre une autre part avec la non-capture.
const WHEEL_PALETTE_NO_RED = WHEEL_PALETTE.filter((color) => color !== "#9D352C" && color !== "#9A4455");

const isMissEntry = (entry: { id: string; name: string; champion?: Champion }) =>
  entry.id === "text:miss" || (!entry.champion && entry.name === MISS_ENTRY_NAME);

// Nom affiché d'une entrée : la non-capture est toujours suivie de 🖕 (le nom enregistré ne change pas).
const MISS_EMOJI = "🖕";
function wheelLabel(entry: { id: string; name: string; champion?: Champion }, maxLength?: number) {
  const miss = isMissEntry(entry);
  // Pour la non-capture, on raccourcit le nom mais jamais l'emoji.
  const room = maxLength === undefined ? Infinity : miss ? maxLength - 2 : maxLength;
  const name = entry.name.length > room ? `${entry.name.slice(0, room - 1)}…` : entry.name;
  return miss ? `${name} ${MISS_EMOJI}` : name;
}

function wheelColor(entries: WheelEntry[], index: number) {
  if (isMissEntry(entries[index])) return MISS_COLOR;
  // Les autres parts se colorent dans l'ordre, sans compter la non-capture.
  const others = entries.filter((entry) => !isMissEntry(entry));
  const palette = others.length < entries.length ? WHEEL_PALETTE_NO_RED : WHEEL_PALETTE;
  const position = others.indexOf(entries[index]);
  const color = palette[position % palette.length];
  // Évite que la dernière part ait la même couleur que la première.
  if (position === others.length - 1 && position > 0 && color === palette[0]) {
    return palette[3 % palette.length];
  }
  return color;
}

const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const round = (value: number, decimals: number) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const formatPercent = (value: number) => `${round(value, 1).toLocaleString("fr-FR")} %`;

// Un nouvel arrivant démarre avec une part égale à celle d'un participant moyen.
function nextWeight(entries: WheelEntry[]) {
  if (!entries.length) return 1;
  const average = entries.reduce((sum, entry) => sum + entry.weight, 0) / entries.length;
  return Math.max(round(average, 2), 0.01);
}

// Ramène les poids à des pourcentages (1 décimale) dont la somme fait exactement 100.
function normalizeTo100(entries: WheelEntry[]): WheelEntry[] {
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  if (!entries.length || total <= 0) return entries;
  const next = entries.map((entry) => ({
    ...entry,
    weight: Math.max(round((entry.weight / total) * 100, 1), 0.1),
  }));
  // L'écart dû aux arrondis va sur la plus grosse part.
  const gap = round(100 - next.reduce((sum, entry) => sum + entry.weight, 0), 1);
  if (gap !== 0) {
    const biggest = next.reduce((best, entry, index) => (entry.weight > next[best].weight ? index : best), 0);
    next[biggest] = { ...next[biggest], weight: round(next[biggest].weight + gap, 1) };
  }
  return next;
}

// Répartition manuelle : modifier une part ne touche pas aux autres (le total peut différer de 100 %).
const WHEEL_MANUAL_KEY = "rift-vault-wheel-manual";

function loadWheelEntries(): WheelEntry[] {
  try {
    const saved = cloudStorage.getItem(WHEEL_STORAGE_KEY);
    if (!saved) return [];
    const parsed = JSON.parse(saved) as (Partial<Champion> & {
      weight?: number;
      champion?: Champion;
    })[];
    return parsed.flatMap((item) => {
      if (!item.id || !item.name) return [];
      const weight = typeof item.weight === "number" && item.weight > 0 ? item.weight : 1;
      // Ancien format : le champion était stocké à plat dans l'entrée.
      const champion =
        item.champion ??
        (item.title && item.color
          ? { id: item.id, name: item.name, title: item.title, color: item.color }
          : undefined);
      return [{ id: item.id, name: item.name, weight, champion }];
    });
  } catch {
    return [];
  }
}

// Tirage pondéré : un seul nombre aléatoire cryptographique, converti en [0, total),
// puis on parcourt les poids cumulés jusqu'à dépasser cette valeur.
function pickWeighted(entries: WheelEntry[]) {
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const random = crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
  let target = random * total;
  for (let index = 0; index < entries.length; index++) {
    target -= entries[index].weight;
    if (target < 0) return index;
  }
  return entries.length - 1;
}

// Carrousel : chaque entrée est une carte dont la largeur suit sa part (une part moyenne = 120 px),
// bornée pour que les portraits restent lisibles.
const CAROUSEL_GAP = 3;
const CAROUSEL_BASE_WIDTH = 120;
const CAROUSEL_MIN_WIDTH = 84;
const CAROUSEL_MAX_WIDTH = 300;
// Copies de la bande placées avant la position de repos, pour toujours remplir la fenêtre à gauche.
const CAROUSEL_LEAD_PX = 900;
// Courbure de la bande : rayon du cylindre, en largeurs de fenêtre (plus petit = plus incurvé).
const CAROUSEL_CURVE = 0.85;
// La fenêtre est découpée en bandelettes verticales posées sur le cylindre (perspective du
// carrousel) ; chacune montre sa portion de la bande, qui défile dedans. Les portraits sont ainsi
// pliés sur toute leur largeur. Tout est en cqw (largeur du carrousel) : l'angle de chaque
// bandelette ne dépend pas de la taille de l'écran.
// Vu de face, le cylindre est plus étroit que la bande à plat : les bandelettes couvrent donc
// CAROUSEL_STRIP_SPAN fois la largeur de la fenêtre, pour en remplir les bords.
const CAROUSEL_STRIP_COUNT = 22;
const CAROUSEL_STRIP_SPAN = 1.4;
const CAROUSEL_STRIPS = Array.from({ length: CAROUSEL_STRIP_COUNT }, (_, index) => {
  const share = CAROUSEL_STRIP_SPAN / CAROUSEL_STRIP_COUNT;
  // Bord gauche et centre de la bandelette, en fraction de largeur depuis le centre de la fenêtre.
  const from = -CAROUSEL_STRIP_SPAN / 2 + index * share;
  const center = from + share / 2;
  const angle = center / CAROUSEL_CURVE;
  const shiftX = (CAROUSEL_CURVE * Math.sin(angle) - center) * 100;
  const shiftZ = CAROUSEL_CURVE * (Math.cos(angle) - 1) * 100;
  return {
    style: {
      left: `${(from + 0.5) * 100}%`,
      // 1 px de plus : les bandelettes se chevauchent, pas de fente entre deux.
      width: `calc(${share * 100}% + 1px)`,
      transform: `translate3d(${shiftX}cqw, 0, ${shiftZ}cqw) rotateY(${angle}rad)`,
    },
    // La bande garde son origine au centre de la fenêtre, quelle que soit la bandelette.
    trackLeft: `${-from * 100}cqw`,
  };
});
// Distance minimale parcourue par un lancer.
const CAROUSEL_TRAVEL_PX = 7300;

type CarouselRest = { index: number; fraction: number };

// Largeur minimale du portrait agrandi au survol d'une part de la roue (aperçu avant le lancer).
const WHEEL_ZOOM_WIDTH = 190;

function carouselLayout(entries: WheelEntry[]) {
  const average = entries.length
    ? entries.reduce((sum, entry) => sum + entry.weight, 0) / entries.length
    : 1;
  let cursor = 0;
  const tiles = entries.map((entry) => {
    const ratio = average > 0 ? entry.weight / average : 1;
    const width = Math.round(
      Math.min(Math.max(CAROUSEL_BASE_WIDTH * ratio, CAROUSEL_MIN_WIDTH), CAROUSEL_MAX_WIDTH),
    );
    const tile = { entry, start: cursor, width };
    cursor += width + CAROUSEL_GAP;
    return tile;
  });
  const length = Math.max(cursor, 1);
  const lead = Math.ceil(CAROUSEL_LEAD_PX / length);
  const cycles = Math.max(4, Math.ceil(CAROUSEL_TRAVEL_PX / length));
  // Copies : avant le repos, le trajet d'un lancer, puis de quoi remplir la droite à l'arrivée.
  const copies = lead + cycles + lead + 1;
  return { tiles, length, lead, cycles, copies };
}

// ---------- Sons ----------
// Effets sonores de la bibliothèque d'ElevenLabs (public/sounds). Chaque fichier enchaîne plusieurs
// clics séparés par des silences : on ne joue qu'un extrait court autour de l'un d'eux, choisi au
// hasard, avec un fondu de sortie. Tous les sons partagent un seul contexte audio.
let clipAudio: AudioContext | null = null;

// Démarre (ou relance) l'audio. Les navigateurs ne l'autorisent qu'après une action de
// l'utilisateur sur la page : appelé avant cela, il reste muet sans erreur.
function audioContext() {
  try {
    clipAudio ??= new AudioContext();
    if (clipAudio.state === "suspended") void clipAudio.resume();
    return clipAudio;
  } catch {
    return null;
  }
}

function createClipSound({
  file,
  hints,
  length,
  volume,
  minGapMs = 0,
}: {
  file: string;
  // Position approximative (en secondes) des clics à utiliser dans le fichier.
  hints: number[];
  // Durée de l'extrait joué, en secondes.
  length: number;
  volume: number;
  // Écart minimum entre deux lectures, pour ne pas saturer quand les déclenchements s'enchaînent.
  minGapMs?: number;
}) {
  const url = `${import.meta.env.BASE_URL}sounds/${file}`;
  let download: Promise<ArrayBuffer> | null = null;
  let decoding: Promise<void> | null = null;
  let buffer: AudioBuffer | null = null;
  let starts: number[] = [];
  let lastAt = 0;

  // Téléchargement seul (sans audio, donc possible avant tout clic), pour être prêt à temps.
  function preload() {
    download ??= fetch(url).then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.arrayBuffer();
    });
    download.catch(() => {
      download = null;
    });
    return download;
  }

  // Décode le fichier une fois, puis repère le début exact de chaque clic : le premier
  // échantillon qui dépasse 10 % du maximum autour de la position indiquée.
  function decode(audio: AudioContext) {
    decoding ??= preload()
      // decodeAudioData vide le tampon qu'on lui passe : on lui donne une copie.
      .then((data) => audio.decodeAudioData(data.slice(0)))
      .then((decoded) => {
        const samples = decoded.getChannelData(0);
        const rate = decoded.sampleRate;
        starts = hints.map((hint) => {
          const from = Math.max(Math.floor((hint - 0.05) * rate), 0);
          const to = Math.min(Math.floor((hint + 0.05) * rate), samples.length);
          let peak = 0;
          for (let index = from; index < to; index++) peak = Math.max(peak, Math.abs(samples[index]));
          let onset = from;
          while (onset < to && Math.abs(samples[onset]) < peak * 0.1) onset++;
          return Math.max(onset / rate - 0.003, 0);
        });
        buffer = decoded;
      })
      .catch(() => {
        // Son indisponible : silence (on retentera au prochain appel).
        decoding = null;
      });
  }

  // À appeler dans un clic : démarre l'audio et prépare le son pour les lectures suivantes.
  function unlock() {
    const audio = audioContext();
    if (audio) decode(audio);
  }

  function play() {
    const now = performance.now();
    if (now - lastAt < minGapMs) return;
    const audio = audioContext();
    if (!audio) return;
    decode(audio);
    if (!buffer || !starts.length) return;
    lastAt = now;
    try {
      const at = audio.currentTime;
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = 0.97 + Math.random() * 0.06;
      const gain = audio.createGain();
      gain.gain.setValueAtTime(volume, at);
      gain.gain.setValueAtTime(volume, at + length - 0.025);
      gain.gain.linearRampToValueAtTime(0, at + length);
      source.connect(gain).connect(audio.destination);
      source.start(at, starts[Math.floor(Math.random() * starts.length)], length);
    } catch {
      // Audio indisponible : silence.
    }
  }

  return { preload, unlock, play };
}

// « Clic accusé réception notification » : à chaque carte qui passe sous le repère du carrousel.
// Au plus vite, les cartes défilent à plusieurs dizaines par seconde : les tics sont espacés.
const tickSound = createClipSound({
  file: "wheel-tick.mp3",
  hints: [0.42, 1.56, 2.79, 5.27],
  length: 0.09,
  volume: 0.3,
  minGapMs: 28,
});

// « Clic sélection bouton radio » : au survol d'une carte du LoLdex. Le fichier enchaîne plusieurs
// clics ; seul le premier (à 0,24 s, le suivant arrive 200 ms plus tard) est joué. Il est
// enregistré bas, d'où le volume au-dessus de 1.
const dexHoverSound = createClipSound({
  file: "dex-hover.mp3",
  hints: [0.24],
  length: 0.08,
  volume: 0.4,
  minGapMs: 45,
});

// Affichage du tirage choisi par le joueur : carrousel (par défaut) ou roue standard.
type WheelStyle = "carousel" | "wheel";
const WHEEL_STYLE_KEY = "rift-vault-wheel-style";
const loadWheelStyle = (): WheelStyle =>
  cloudStorage.getItem(WHEEL_STYLE_KEY) === "wheel" ? "wheel" : "carousel";

// Carrousel de tirage, partagé par la roue et le tirage du champion remplaçant.
// Au repos, `rest` est sous le repère ; pendant un lancer, la bande glisse jusqu'à `landing`.
function WheelCarousel({
  entries,
  spinning,
  rest,
  landing,
  winnerId,
  showPercent = true,
  overview = false,
  label,
  emptyLabel,
}: SpinnerProps & {
  entries: WheelEntry[];
  spinning: boolean;
  // Avant le lancer : toutes les entrées côte à côte sur toute la largeur, chacune selon sa part.
  // La bande reste montée (cachée) pour que le lancer parte bien de sa position de repos.
  overview?: boolean;
  rest: CarouselRest;
  landing: CarouselRest;
  // Carte mise en avant à l'arrêt (celle sous le repère).
  winnerId?: string | null;
  showPercent?: boolean;
  label: string;
  emptyLabel: string;
}) {
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const percentOf = (weight: number) => (totalWeight ? (weight / totalWeight) * 100 : 0);
  const carousel = carouselLayout(entries);
  // Position (en px depuis le début d'une copie de la bande) d'un point repéré par carte + fraction.
  const pointAt = ({ index, fraction }: CarouselRest) => {
    const tile = carousel.tiles[index] ?? carousel.tiles[0];
    return tile ? tile.start + tile.width * fraction : 0;
  };
  // La bande part du centre de la fenêtre : décaler de -x place le point x sous le repère.
  const offset = spinning
    ? (carousel.lead + carousel.cycles) * carousel.length + pointAt(landing)
    : carousel.lead * carousel.length + pointAt(rest);
  const winnerIndex =
    winnerId && !spinning ? entries.findIndex((entry) => entry.id === winnerId) : -1;

  // Pendant un lancer, on lit à chaque image la position réelle de la bande (l'animation est en
  // CSS) pour savoir quelle carte est sous le repère, et on joue un tic quand elle change.
  const trackRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef(carousel);
  layoutRef.current = carousel;

  useEffect(() => {
    if (!spinning) return;
    let frame = 0;
    let lastIndex = -1;
    const loop = () => {
      const track = trackRef.current;
      const { tiles, length } = layoutRef.current;
      if (track && tiles.length > 1) {
        const shift = new DOMMatrixReadOnly(getComputedStyle(track).transform).m41;
        const within = (((-shift) % length) + length) % length;
        // Carte sous le repère (l'espace entre deux cartes compte pour la précédente).
        let index = tiles.length - 1;
        for (let position = 0; position < tiles.length - 1; position++) {
          if (within < tiles[position + 1].start) {
            index = position;
            break;
          }
        }
        // L'espacement minimum entre deux tics est géré par tickSound.
        if (lastIndex !== -1 && index !== lastIndex) tickSound.play();
        lastIndex = index;
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [spinning]);

  // Contenu d'une carte : portrait, fond de 🖕 ou texte, puis nom et pourcentage en bas.
  const tileBody = (entry: WheelEntry, percent: string, light = false) => {
    const miss = isMissEntry(entry);
    return (
      <>
        {entry.champion ? (
          <img src={loadingUrl(entry.champion.id)} alt="" draggable={false} />
        ) : miss && light ? (
          // Même motif en image de fond : la bande est copiée dans chaque bandelette, des
          // centaines de lignes d'emojis seraient trop lourdes.
          <span className="wheel-tile-miss-bg light" aria-hidden="true" />
        ) : miss ? (
          <span className="wheel-tile-miss-bg" aria-hidden="true">
            {/* Lignes en quinconce : une ligne sur deux est décalée d'un demi-motif. */}
            {Array.from({ length: 28 }, (_, row) => (
              <span key={row}>{MISS_EMOJI.repeat(24)}</span>
            ))}
          </span>
        ) : (
          <span className="wheel-tile-text">{wheelLabel(entry)}</span>
        )}
        <span className="wheel-tile-foot">
          {/* Comme un champion, la non-capture a son nom en bas (sans 🖕, le fond suffit). */}
          {entry.champion && <strong>{entry.champion.name}</strong>}
          {miss && <strong>{entry.name}</strong>}
          {showPercent && <em>{percent}</em>}
        </span>
      </>
    );
  };
  // Cartes de la bande (toutes ses copies), construites une fois et reprises dans chaque bandelette.
  const bandTiles = Array.from({ length: carousel.copies }, (_, copy) =>
    carousel.tiles.map(({ entry, start, width }, index) => {
      const miss = isMissEntry(entry);
      const won = copy === carousel.lead && index === winnerIndex && rest.index === index;
      const percent = formatPercent(percentOf(entry.weight));
      return (
        <div
          key={`${copy}-${entry.id}`}
          className={`wheel-tile${entry.champion ? "" : " text"}${miss ? " miss" : ""}${won ? " won" : ""}`}
          style={{
            left: copy * carousel.length + start,
            width,
            ["--tile-color" as string]: wheelColor(entries, index),
          }}
          title={showPercent ? `${wheelLabel(entry)} — ${percent}` : wheelLabel(entry)}
        >
          {tileBody(entry, percent, true)}
        </div>
      );
    }),
  );
  const showOverview = overview && !spinning && entries.length > 0;
  // Part survolée dans l'aperçu : son portrait s'affiche en grand.
  const [zoomed, setZoomed] = useState<number | null>(null);

  return (
    <div
      className={`wheel-carousel${spinning ? " spinning" : ""}${showOverview ? " overview" : ""}`}
      role="img"
      aria-label={label}
    >
      <div className="wheel-marker" aria-hidden="true" />
      {showOverview && (
        <div className="wheel-overview">
          {entries.map((entry, index) => {
            const share = percentOf(entry.weight);
            const percent = formatPercent(share);
            return (
              <div
                key={entry.id}
                className={`wheel-tile${entry.champion ? "" : " text"}${isMissEntry(entry) ? " miss" : ""}`}
                style={{
                  flexGrow: share,
                  ["--tile-color" as string]: wheelColor(entries, index),
                }}
                title={showPercent ? `${wheelLabel(entry)} — ${percent}` : wheelLabel(entry)}
                onPointerEnter={() => setZoomed(index)}
                onPointerLeave={() => setZoomed((current) => (current === index ? null : current))}
              >
                {tileBody(entry, percent)}
              </div>
            );
          })}
          {/* Portrait agrandi au survol, lisible même pour une part très étroite : centré sur sa
              part, mais jamais au-delà des bords de la roue. */}
          {entries.map((entry, index) => {
            if (!entry.champion) return null;
            const share = percentOf(entry.weight);
            const before = entries
              .slice(0, index)
              .reduce((sum, other) => sum + percentOf(other.weight), 0);
            const width = `max(${share}%, ${WHEEL_ZOOM_WIDTH}px)`;
            return (
              <span
                key={entry.id}
                className={`wheel-tile wheel-tile-zoom${zoomed === index ? " visible" : ""}`}
                aria-hidden="true"
                style={{
                  width,
                  left: `clamp(0px, calc(${before + share / 2}% - ${width} / 2), calc(100% - ${width}))`,
                  ["--tile-color" as string]: wheelColor(entries, index),
                }}
              >
                {tileBody(entry, formatPercent(share))}
              </span>
            );
          })}
        </div>
      )}
      {entries.length === 0 ? (
        <p className="wheel-carousel-empty">{emptyLabel}</p>
      ) : (
        CAROUSEL_STRIPS.map((strip, stripIndex) => (
          <div key={stripIndex} className="wheel-strip" style={strip.style}>
            <div
              ref={stripIndex === 0 ? trackRef : undefined}
              className="wheel-track"
              style={{
                left: strip.trackLeft,
                transform: `translateX(${-offset}px)`,
                transitionDuration: spinning ? `${SPIN_DURATION_MS}ms` : "0ms",
              }}
            >
              {bandTiles}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

// Roue standard : un disque dont chaque part suit son pourcentage, avec le portrait du champion.
// Mêmes propriétés que WheelCarousel (le choix entre les deux se fait dans la page Roue) : la part
// `landing` finit sous le pointeur, en haut. Le disque garde sa position entre deux lancers.
type SpinnerProps = {
  entries: WheelEntry[];
  spinning: boolean;
  rest: CarouselRest;
  landing: CarouselRest;
  winnerId?: string | null;
  showPercent?: boolean;
  overview?: boolean;
  label: string;
  emptyLabel: string;
};

// Tours complets minimum d'un lancer.
const WHEEL_TURNS = 7;
// Rayon du disque (repère SVG de 200 × 200, centre en 100, 100).
const WHEEL_RADIUS = 96;

// Point du cercle à `angle` degrés, comptés dans le sens horaire depuis le haut.
function wheelPoint(angle: number, radius = WHEEL_RADIUS) {
  const radians = (angle * Math.PI) / 180;
  return [100 + radius * Math.sin(radians), 100 - radius * Math.cos(radians)];
}

function wheelSlicePath(start: number, end: number) {
  const [x1, y1] = wheelPoint(start);
  const [x2, y2] = wheelPoint(end);
  const large = end - start > 180 ? 1 : 0;
  return `M100 100 L${x1} ${y1} A${WHEEL_RADIUS} ${WHEEL_RADIUS} 0 ${large} 1 ${x2} ${y2}Z`;
}

// Médaillon du portrait : le plus grand cercle qui tient dans la part, en laissant au-dessus de lui
// (vers le bord) la bande du pourcentage. distance = distance de son centre au centre de la roue.
const WHEEL_MEDAL_MAX = 30;
const WHEEL_MEDAL_MIN = 7;
const WHEEL_MEDAL_MARGIN = 5;
// Bande réservée au pourcentage entre le médaillon et le bord de la roue.
const WHEEL_PERCENT_BAND = 11;
function wheelMedal(span: number, reserve = 0) {
  const outer = WHEEL_RADIUS - WHEEL_MEDAL_MARGIN - reserve;
  const sine = span >= 180 ? 1 : Math.sin((span * Math.PI) / 360);
  const radius = Math.min(WHEEL_MEDAL_MAX, (outer * sine) / (1 + sine));
  return { radius, distance: outer - radius };
}

function SpinWheel({
  entries,
  spinning,
  landing,
  winnerId,
  showPercent = true,
  label,
  emptyLabel,
}: SpinnerProps) {
  const ids = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const percentOf = (weight: number) => (totalWeight ? (weight / totalWeight) * 100 : 0);
  let cursor = 0;
  const slices = entries.map((entry, index) => {
    const span = entries.length === 1 ? 360 : (percentOf(entry.weight) / 100) * 360;
    const slice = { entry, index, start: cursor, span, end: cursor + span };
    cursor += span;
    return slice;
  });

  // Angle du disque. Un lancer ajoute plusieurs tours puis s'arrête pour que le point visé de la
  // part gagnante soit sous le pointeur (le haut du disque est à l'angle 0).
  const [rotation, setRotation] = useState(0);
  const slicesRef = useRef(slices);
  slicesRef.current = slices;
  useEffect(() => {
    if (!spinning) return;
    const target = slicesRef.current[landing.index];
    if (!target) return;
    const angle = target.start + target.span * landing.fraction;
    setRotation((current) => current - (current % 360) + 360 * WHEEL_TURNS + (360 - angle));
    // Le lancer ne dépend que de son départ : landing est fixé en même temps que spinning.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spinning]);

  // Tic à chaque part qui passe sous le pointeur (angle réel lu à chaque image, comme le carrousel).
  const rotorRef = useRef<SVGGElement>(null);
  useEffect(() => {
    if (!spinning) return;
    let frame = 0;
    let lastIndex = -1;
    const loop = () => {
      const rotor = rotorRef.current;
      const list = slicesRef.current;
      if (rotor && list.length > 1) {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(rotor).transform);
        const turned = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
        const under = (((-turned) % 360) + 360) % 360;
        const index = list.findIndex((slice) => under >= slice.start && under < slice.end);
        if (lastIndex !== -1 && index !== lastIndex) tickSound.play();
        lastIndex = index;
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [spinning]);

  const winnerIndex =
    winnerId && !spinning ? entries.findIndex((entry) => entry.id === winnerId) : -1;
  // Part survolée : elle s'agrandit (pas pendant le lancer).
  const [zoomed, setZoomed] = useState<number | null>(null);

  type Slice = (typeof slices)[number];
  const sliceClip = ({ entry }: Slice) =>
    `url(#${ids}-clip-${entry.id.replace(/[^a-zA-Z0-9_-]/g, "")})`;
  // Contenu d'une part : fond, illustration, 🖕 de la non-capture, pourcentage ou libellé.
  const sliceBody = ({ entry, index, start, span }: Slice) => {
    const miss = isMissEntry(entry);
    const mid = start + span / 2;
    // Rectangle de l'illustration, la part tournée vers le haut : du centre jusqu'au bord, aussi
    // large que la part à l'extérieur. L'illustration est calée en haut (visage au bord de la roue).
    const width =
      span >= 180 ? WHEEL_RADIUS * 2 : 2 * WHEEL_RADIUS * Math.sin((span * Math.PI) / 360);
    const height = span > 180 ? WHEEL_RADIUS * 2 : WHEEL_RADIUS;
    const percent = formatPercent(percentOf(entry.weight));
    const found = wheelMedal(span, showPercent ? WHEEL_PERCENT_BAND : 0);
    const medal = found.radius >= WHEEL_MEDAL_MIN ? found : null;
    // Pourcentage dans la bande près du bord, à une taille qui tient dans la largeur de la part.
    const percentRadius = WHEEL_RADIUS - WHEEL_MEDAL_MARGIN - WHEEL_PERCENT_BAND / 2 + 1;
    const chord =
      span >= 180 ? percentRadius * 2 : 2 * percentRadius * Math.sin((span * Math.PI) / 360);
    const percentSize = Math.min(9, (chord * 0.85) / (percent.length * 0.6));
    return (
      <>
        <rect
          x="0"
          y="0"
          width="200"
          height="200"
          fill={miss ? `url(#${ids}-miss)` : wheelColor(entries, index)}
        />
        {entry.champion && (
          <image
            href={loadingUrl(entry.champion.id)}
            x={100 - Math.max(width, 6) / 2}
            y={100 - WHEEL_RADIUS}
            width={Math.max(width, 6)}
            height={height}
            preserveAspectRatio="xMidYMin slice"
            transform={`rotate(${mid} 100 100)`}
          />
        )}
        {/* Non-capture : le 🖕 au centre de sa part. */}
        {miss && medal && (
          <text
            x="100"
            y={100 - medal.distance}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={medal.radius * 1.15}
            transform={`rotate(${mid} 100 100)`}
          >
            {MISS_EMOJI}
          </text>
        )}
        {showPercent && (entry.champion || miss) && percentSize >= 3.5 && (
          <text
            x="100"
            y={100 - percentRadius}
            className="spin-wheel-label spin-wheel-percent"
            textAnchor="middle"
            fontSize={percentSize}
            transform={`rotate(${mid} 100 100)`}
          >
            {percent}
          </text>
        )}
        {!entry.champion && !miss && span >= 8 && (
          <text
            x="100"
            y={100 - WHEEL_RADIUS + 10}
            className="spin-wheel-label"
            fontSize={Math.min(8, Math.max(4.5, span * 0.3))}
            transform={`rotate(${mid} 100 100) rotate(90 100 ${100 - WHEEL_RADIUS + 10})`}
          >
            {wheelLabel(entry, 12)}
            {showPercent && ` · ${percent}`}
          </text>
        )}
      </>
    );
  };

  return (
    <div className={`spin-wheel${spinning ? " spinning" : ""}`} role="img" aria-label={label}>
      <div className="spin-wheel-pointer" aria-hidden="true" />
      <svg viewBox="0 0 200 200">
        <defs>
          {/* Fond de la non-capture : 🖕 en quinconce, comme sur le carrousel. */}
          <pattern
            id={`${ids}-miss`}
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(-18)"
          >
            <rect width="16" height="16" fill={MISS_COLOR} />
            <text x="2" y="7" fontSize="6.5" opacity="0.45">
              {MISS_EMOJI}
            </text>
            <text x="10" y="15" fontSize="6.5" opacity="0.45">
              {MISS_EMOJI}
            </text>
          </pattern>
          {slices.map(({ entry, start, end }) => (
            <clipPath key={entry.id} id={`${ids}-clip-${entry.id.replace(/[^a-zA-Z0-9_-]/g, "")}`}>
              {entries.length === 1 ? (
                <circle cx="100" cy="100" r={WHEEL_RADIUS} />
              ) : (
                <path d={wheelSlicePath(start, end)} />
              )}
            </clipPath>
          ))}
        </defs>
        <circle cx="100" cy="100" r="99" className="spin-wheel-rim" />
        {entries.length === 0 ? (
          <text x="100" y="130" textAnchor="middle" className="spin-wheel-empty">
            {emptyLabel}
          </text>
        ) : (
          <g
            ref={rotorRef}
            className="spin-wheel-rotor"
            style={{
              transform: `rotate(${rotation}deg)`,
              transitionDuration: spinning ? `${SPIN_DURATION_MS}ms` : "0ms",
            }}
          >
            {slices.map((slice) => (
              <g
                key={slice.entry.id}
                clipPath={sliceClip(slice)}
                className={
                  winnerIndex >= 0 && winnerIndex !== slice.index ? "dimmed" : undefined
                }
                onPointerEnter={() => setZoomed(slice.index)}
                onPointerLeave={() =>
                  setZoomed((current) => (current === slice.index ? null : current))
                }
              >
                <title>
                  {showPercent
                    ? `${wheelLabel(slice.entry)} — ${formatPercent(percentOf(slice.entry.weight))}`
                    : wheelLabel(slice.entry)}
                </title>
                {sliceBody(slice)}
                {/* Séparation entre deux parts. */}
                {entries.length > 1 && (
                  <path
                    d={wheelSlicePath(slice.start, slice.end)}
                    className="spin-wheel-edge"
                  />
                )}
              </g>
            ))}
            {/* Survol d'un champion : sa part s'agrandit depuis le centre, par-dessus les autres. */}
            {slices.map((slice) =>
              slice.entry.champion ? (
                <g
                  key={slice.entry.id}
                  aria-hidden="true"
                  className={`spin-wheel-zoom${zoomed === slice.index && !spinning ? " visible" : ""}`}
                >
                  <g clipPath={sliceClip(slice)}>{sliceBody(slice)}</g>
                  {entries.length > 1 && (
                    <path
                      d={wheelSlicePath(slice.start, slice.end)}
                      className="spin-wheel-zoom-edge"
                    />
                  )}
                </g>
              ) : null,
            )}
          </g>
        )}
        <circle cx="100" cy="100" r="8" className="spin-wheel-hub" />
      </svg>
    </div>
  );
}

// Tirage du remplaçant : le champion est choisi au hasard parmi tout le catalogue, puis le
// carrousel n'affiche qu'un échantillon (pour ne pas charger tous les portraits) qui le contient.
const SUBSTITUTE_SAMPLE_SIZE = 20;

// Champ numérique : on tape librement, la valeur est validée à la sortie du champ ou sur Entrée.
function NumberField({
  value,
  min,
  max,
  suffix,
  disabled,
  label,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  suffix?: string;
  disabled?: boolean;
  label: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  function commit() {
    const parsed = parseFloat(draft.replace(",", "."));
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(Math.max(parsed, min), max);
    setDraft(String(clamped));
    onCommit(clamped);
  }

  return (
    <span className={`wheel-field ${suffix ? "has-suffix" : ""}`}>
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      {suffix && <em>{suffix}</em>}
    </span>
  );
}

// Confettis (champion gagné) ou 🖕 qui flottent (« Dans le cul ») : positions tirées une fois à l'ouverture.
const CONFETTI_COLORS = ["#f2c14e", "#547e73", "#486572", "#e5231b", "#59446d", "#f1eee7", "#8b7041"];

function WheelCelebration({ kind }: { kind: "confetti" | "miss" }) {
  const [pieces] = useState(() =>
    Array.from({ length: kind === "confetti" ? 90 : 26 }, (_, index) => ({
      left: Math.random() * 100,
      delay: Math.random() * (kind === "confetti" ? 0.9 : 2.2),
      duration: kind === "confetti" ? 2.6 + Math.random() * 1.8 : 3.8 + Math.random() * 2.6,
      drift: (Math.random() - 0.5) * (kind === "confetti" ? 160 : 90),
      spin: (Math.random() - 0.5) * 1440,
      size: kind === "confetti" ? 6 + Math.random() * 7 : 26 + Math.random() * 30,
      color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
    })),
  );
  return (
    <div className={`wheel-celebration ${kind}`} aria-hidden="true">
      {pieces.map((piece, index) => (
        <i
          key={index}
          style={
            {
              left: `${piece.left}%`,
              animationDelay: `${piece.delay}s`,
              animationDuration: `${piece.duration}s`,
              "--drift": `${piece.drift}px`,
              "--spin": `${piece.spin}deg`,
              "--size": `${piece.size}px`,
              background: kind === "confetti" ? piece.color : undefined,
            } as React.CSSProperties
          }
        >
          {kind === "miss" ? MISS_EMOJI : null}
        </i>
      ))}
    </div>
  );
}

// Popups de capture : dit si le champion était déjà dans le LoLdex avant ce tirage.
function DexStatus({ name, known }: { name: string; known: boolean }) {
  return (
    <p className={`dex-status ${known ? "known" : "new"}`}>
      {known
        ? `${name} est déjà dans ton LoLdex.`
        : `Nouveau ! ${name} n'était pas encore dans ton LoLdex.`}
    </p>
  );
}

function WheelResultDialog({
  winner,
  feedback,
  onAdd,
  onReroll,
  rerollBadge,
  onClose,
  onCancel,
}: {
  winner: WheelWinner;
  feedback: "" | "added" | "full" | "no-run" | "owned";
  onAdd: () => void;
  // Présent seulement si le joueur était MVP ou ACE et n'a pas encore gardé ce tirage.
  onReroll?: () => void;
  rerollBadge?: SpinBadge;
  onClose: () => void;
  onCancel: () => void; // renonce au champion tiré : il ne rejoint pas l'équipe
}) {
  const miss = isMissEntry(winner);
  // Avec une relance en poche, l'ajout passe par une confirmation : il fait perdre la relance.
  const [confirmingAdd, setConfirmingAdd] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const bonus = rerollBadge ?? "bonus";
  // Champion tiré qui peut encore être ajouté : la popup ne se ferme qu'en l'ajoutant, en
  // relançant ou en y renonçant (ni croix, ni Échap, ni clic à côté).
  const locked = Boolean(winner.champion) && feedback === "";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !locked) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, locked]);

  // Floute directement la page (plus propre que backdrop-filter, qui laissait des contours nets).
  useEffect(() => {
    document.body.classList.add("wheel-result-open");
    return () => document.body.classList.remove("wheel-result-open");
  }, []);

  // Rendue hors de #root, pour que la popup elle-même ne soit pas floutée.
  return createPortal(
    <div className="modal-backdrop wheel-backdrop" onMouseDown={locked ? undefined : onClose}>
      <div
        className={`modal wheel-modal${miss ? " miss" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wheel-result-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {!locked && (
          <button className="modal-close" onClick={onClose} aria-label="Fermer">
            <Icon name="close" />
          </button>
        )}
        <div className="eyebrow">
          <Icon name="wheel" size={16} />
          {winner.picked ? "CAPTURE AU CHOIX" : "RÉSULTAT DE LA ROUE"}
        </div>
        <h2 id="wheel-result-title">
          {winner.champion
            ? `${winner.shiny ? "✨ " : ""}${winner.champion.name}${winner.shiny ? " shiny" : ""} !`
            : miss
              ? "Pas de capture"
              : "La roue a parlé"}
        </h2>

        {winner.champion ? (
          <>
            <ChampionCard champion={winner.champion} index={0} compact shiny={winner.shiny} />
            <DexStatus name={winner.champion.name} known={Boolean(winner.inDex)} />
          </>
        ) : (
          <div className="wheel-text-result">
            <strong>{wheelLabel(winner)}</strong>
          </div>
        )}
        {winner.trinketLoss && (
          <p className="trinket-loss" role="alert">
            <strong>{winner.trinketLoss} est perdu</strong> : c'était le prix de son trinket.
          </p>
        )}

        <p className="wheel-hint">
          {winner.picked
            ? feedback === "added"
              ? "Choisi à la main grâce à la Ball Sac."
              : "Choisi à la main grâce à la Ball Sac. Annule pour en prendre un autre."
            : `Chance de sortir : ${formatPercent(winner.chance)}`}
        </p>
        {winner.shiny && (
          <p className="shiny-announce">
            ✨ Version shiny ! Seulement {formatPercent(winner.shinyChance ?? SHINY_PERCENT)} de
            chance{(winner.shinyChance ?? SHINY_PERCENT) > SHINY_PERCENT ? " avec tes bonus" : " à chaque capture"}. Il
            arrive directement niveau {SHINY_START_LEVEL}.
          </p>
        )}

        {onReroll && !confirmingAdd && !confirmingCancel && (
          <div className="wheel-reroll-offer">
            <span className="wheel-reroll-badge">{bonus}</span>
            <p>
              <strong>Tu as droit à une relance.</strong> Ce tirage ne te plaît pas ? Relance la
              roue : ce résultat sera abandonné.
            </p>
            <button className="primary-button wheel-reroll" onClick={onReroll}>
              <Icon name="wheel" />
              Relancer la roue
            </button>
          </div>
        )}
        {winner.champion && feedback !== "added" && !confirmingAdd && !confirmingCancel && (
          <button
            className={onReroll ? "secondary-button" : "primary-button"}
            onClick={() => (onReroll ? setConfirmingAdd(true) : onAdd())}
          >
            <Icon name="check" />
            Ajouter à l'inventaire
          </button>
        )}
        {winner.champion && feedback !== "added" && confirmingAdd && (
          <div className="wheel-add-confirm" role="alertdialog" aria-label="Confirmer l'ajout">
            <p>
              <strong>Garder {winner.champion.name} ?</strong> Ta relance {bonus} sera perdue : tu
              ne pourras plus relancer la roue pour cette partie.
            </p>
            <button
              className="primary-button"
              onClick={() => {
                setConfirmingAdd(false);
                onAdd();
              }}
            >
              <Icon name="check" />
              Oui, ajouter à l'inventaire
            </button>
            <button className="wheel-link" onClick={() => setConfirmingAdd(false)}>
              Retour
            </button>
          </div>
        )}
        {locked && !confirmingAdd && !confirmingCancel && (
          <button className="wheel-link" onClick={() => setConfirmingCancel(true)}>
            Annuler
          </button>
        )}
        {locked && confirmingCancel && (
          <div className="wheel-add-confirm" role="alertdialog" aria-label="Confirmer l'annulation">
            <p>
              <strong>Renoncer à {winner.champion!.name} ?</strong> Il ne rejoindra pas ton équipe
              et ce tirage sera perdu.
            </p>
            <button className="secondary-button" onClick={onCancel}>
              <Icon name="close" />
              Oui, renoncer
            </button>
            <button className="wheel-link" onClick={() => setConfirmingCancel(false)} autoFocus>
              Retour
            </button>
          </div>
        )}
        {feedback === "added" && <p className="wheel-hint">Ajouté à l'inventaire.</p>}
        {feedback === "full" && (
          <p className="inventory-notice">
            Ton équipe est complète. Supprime un champion pour libérer une place.
          </p>
        )}
        {feedback === "owned" && (
          <p className="inventory-notice">
            {winner.champion?.name} est déjà dans ton équipe : pas de capture.
          </p>
        )}
        {feedback === "no-run" && (
          <p className="inventory-notice">
            Aucune run en cours. Choisis d'abord ton starter dans l'onglet Tirage.
          </p>
        )}
        {!locked && (
          <button className="wheel-link" onClick={onClose}>
            Fermer
          </button>
        )}
      </div>
      {winner.champion && <WheelCelebration kind="confetti" />}
      {miss && <WheelCelebration kind="miss" />}
    </div>,
    document.body,
  );
}

function ChampionWheel({
  catalog,
  catalogLoading,
  onAddToInventory,
  team,
  teamFull,
  onRemoveFromTeam,
  lastChance = false,
  onLastChanceLost,
  onTrinketMiss,
  dex,
  shinyBoost: potionBoost = 0,
  onLog,
}: {
  // Trinket à risque : la roue a raté. Renvoie le nom du champion perdu (null : plus dans l'équipe).
  onTrinketMiss?: (championId: string) => string | null;
  // Journal : tirage tombé sur une entrée sans champion, champion repoussé.
  onLog?: (entry: JournalInput) => void;
  catalog: Champion[];
  catalogLoading: boolean;
  dex: Dex;
  // potion : la potion shiny active a compté dans le tirage (elle est alors consommée).
  onAddToInventory: (
    champion: Champion,
    shiny: boolean,
    potion: boolean,
  ) => "added" | "full" | "no-run" | "owned";
  // Points de % de chance shiny ajoutés par une potion shiny active.
  shinyBoost?: number;
  team: InventoryChampion[];
  // Équipe complète : la roue est bloquée tant qu'aucune place n'est libérée.
  teamFull: boolean;
  onRemoveFromTeam: (championId: string) => void;
  // Dernière chance : capturer un champion sauve la run, sinon elle se termine.
  lastChance?: boolean;
  onLastChanceLost?: () => void;
}) {
  const [entries, setEntries] = useState<WheelEntry[]>(loadWheelEntries);
  const [entryType, setEntryType] = useState<EntryType>("champion");
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  // Point de la bande placé sous le repère au repos, et celui visé par le lancer en cours.
  const [rest, setRest] = useState<CarouselRest>({ index: 0, fraction: 0.5 });
  const [landing, setLanding] = useState<CarouselRest>({ index: 0, fraction: 0.5 });
  const [turning, setTurning] = useState(false);
  // Champion déjà dans l'équipe sur lequel la roue vient de tomber : elle se relance toute seule.
  const [ownedHit, setOwnedHit] = useState<WheelWinner | null>(null);
  // La pause avant cette relance compte comme un lancer en cours : tout reste bloqué.
  const spinning = turning || ownedHit !== null;
  const [winner, setWinner] = useState<WheelWinner | null>(null);
  const [feedback, setFeedback] = useState<"" | "added" | "full" | "no-run" | "owned">("");
  const pendingWinner = useRef<WheelWinner | null>(null);
  const [spins, setSpins] = useState<WheelSpins | null>(loadWheelSpins);
  const spinsLeft = spins ? Math.max(spins.allowed - spins.used, 0) : Infinity;
  // Chance shiny ajoutée à cette roue : potion active, et trinket du champion joué.
  const shinyBoost = potionBoost + (spins?.shinyBonus ?? 0);
  // Roue d'une partie à 100 % de capture avec un seul adversaire : elle peut être lancée quand même.
  const enoughEntries =
    entries.length >= 2 || Boolean(spins && entries.length === 1 && entries[0].champion);
  // Champion perdu si cette roue tombe sur « Dans le cul ».
  const atRisk = spins?.risk ? team.find((champion) => champion.id === spins.risk) : undefined;
  // Ball Sac : tant que le champion choisi n'est pas ajouté, on choisit au lieu de lancer.
  const pickMode = Boolean(spins?.pick) && spinsLeft > 0;
  // Spray n' Pray : un champion peut être repoussé tant que la roue n'a pas été lancée.
  const repelMode = Boolean(spins?.repel) && spins!.used === 0 && !spinning && !winner;
  const [manual, setManual] = useState(() => cloudStorage.getItem(WHEEL_MANUAL_KEY) === "1");
  const [substitute, setSubstitute] = useState<WheelSubstitute | null>(loadSubstitute);
  // Le carrousel affiche la roue, ou l'échantillon du tirage du remplaçant jusqu'à la prochaine
  // action sur la roue (lancer, ajout, retrait, réglage des chances).
  const [carouselMode, setCarouselMode] = useState<"wheel" | "substitute">("wheel");
  // Ball Sac ou Spray n' Pray en attente : la roue est cachée, seule la liste des champions compte
  // (le tirage d'un remplaçant, lui, reste visible).
  const hideWheel = (pickMode || repelMode) && carouselMode !== "substitute";
  // Affichage choisi par le joueur : carrousel ou roue standard (gardé sur son compte).
  const [wheelStyle, setWheelStyle] = useState<WheelStyle>(loadWheelStyle);
  useEffect(() => {
    cloudStorage.setItem(WHEEL_STYLE_KEY, wheelStyle);
  }, [wheelStyle]);
  const Spinner = wheelStyle === "wheel" ? SpinWheel : WheelCarousel;
  // Encadré « Ta liste » : caché à l'arrivée, il s'ouvre par-dessus la roue sans la déplacer.
  const [listHidden, setListHidden] = useState(true);
  useEffect(() => {
    if (listHidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setListHidden(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listHidden]);
  const carouselRef = useRef<HTMLDivElement>(null);
  // Échantillon de champions affiché pendant le tirage du remplaçant.
  const [subEntries, setSubEntries] = useState<WheelEntry[]>([]);
  const [subSpinning, setSubSpinning] = useState(false);
  const [subRest, setSubRest] = useState<CarouselRest>({ index: 0, fraction: 0.5 });
  const [subLanding, setSubLanding] = useState<CarouselRest>({ index: 0, fraction: 0.5 });
  // Tirage demandé mais défilement pas encore lancé (bloque les doubles clics entre-temps).
  const subPending = useRef(false);
  const substituteChampion = substitute
    ? catalog.find((champion) => champion.id === substitute.championId)
    : undefined;
  // Popup du résultat : s'ouvre à l'arrêt de la roue ; la clé relance l'animation à chaque tirage.
  const [resultOpen, setResultOpen] = useState(false);
  const [resultKey, setResultKey] = useState(0);

  useEffect(() => {
    cloudStorage.setItem(WHEEL_STORAGE_KEY, JSON.stringify(entries));
  }, [entries]);

  useEffect(() => {
    void tickSound.preload();
  }, []);

  useEffect(() => {
    cloudStorage.setItem(WHEEL_MANUAL_KEY, manual ? "1" : "0");
  }, [manual]);

  useEffect(() => {
    if (!turning) return;
    const timeout = window.setTimeout(() => {
      setTurning(false);
      // La bande revient sans animation sur la copie de repos : même image, même carte sous le repère.
      setRest(landing);
      const won = pendingWinner.current;
      // Champion déjà dans l'équipe : relance gratuite, sauf si la roue ne contient rien d'autre.
      if (won?.champion && spins && isOwned(won) && entries.some((entry) => !isOwned(entry))) {
        // Le lancer est rendu dans la sauvegarde, au cas où la page est quittée avant la relance.
        saveWheelSpins({ ...spins, used: Math.max(spins.used - 1, 0), repel: false });
        onLog?.({
          kind: "wheel",
          champion: won.champion.id,
          text: `La roue tombe sur ${won.name}, déjà dans l'équipe`,
          detail: "Relance gratuite",
        });
        setOwnedHit(won);
        return;
      }
      if (won && !won.champion) {
        onLog?.({
          kind: "wheel",
          text: `La roue tombe sur « ${won.name} »`,
          detail: `${formatPercent(won.chance)} de chance · pas de capture`,
        });
      }
      // Pacte du chasseur : le champion est perdu dès que la roue rate, même s'il reste une relance.
      const trinketLoss =
        won && isMissEntry(won) && spins?.risk ? onTrinketMiss?.(spins.risk) : undefined;
      if (trinketLoss && spins) {
        const cleared = { ...spins, risk: undefined };
        saveWheelSpins(cleared);
        setSpins(cleared);
      }
      setWinner(won && trinketLoss ? { ...won, trinketLoss } : won);
      setResultKey((key) => key + 1);
      setResultOpen(true);
    }, SPIN_DURATION_MS + 100);
    return () => window.clearTimeout(timeout);
  }, [turning, landing]);

  // Laisse le temps de voir le champion déjà possédé, puis relance sans consommer de lancer.
  useEffect(() => {
    if (!ownedHit) return;
    const timeout = window.setTimeout(() => {
      if (spins) saveWheelSpins(spins);
      setOwnedHit(null);
      launch(true);
    }, OWNED_REROLL_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [ownedHit]);

  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const percentOf = (weight: number) => (totalWeight ? (weight / totalWeight) * 100 : 0);
  const totalIsHundred = Math.abs(totalWeight - 100) < 0.05;

  function isOwned(entry: { champion?: Champion }) {
    return Boolean(entry.champion) && team.some((champion) => champion.id === entry.champion!.id);
  }

  function resetResult() {
    setWinner(null);
    setFeedback("");
    setResultOpen(false);
    setCarouselMode("wheel");
  }

  function changeEntryType(type: EntryType) {
    setEntryType(type);
    setError("");
  }

  function addEntries() {
    if (entryType === "text") {
      const name = input.trim();
      if (!name) return;
      const key = name.toLocaleLowerCase("fr");
      if (entries.some((entry) => !entry.champion && entry.name.toLocaleLowerCase("fr") === key)) {
        setError(`Déjà dans la roue : ${name}`);
        return;
      }
      setEntries((current) => [
        ...current,
        {
          id: `text:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name,
          weight: nextWeight(current),
        },
      ]);
      setInput("");
      setError("");
      resetResult();
      return;
    }

    const names = input
      .split(/[,;\n]/)
      .map((name) => name.trim())
      .filter(Boolean);
    const found: Champion[] = [];
    const unknown: string[] = [];

    names.forEach((name) => {
      const key = normalize(name);
      const champion = catalog.find(
        (item) => normalize(item.name) === key || normalize(item.id) === key,
      );
      if (champion) found.push(champion);
      else unknown.push(name);
    });

    setEntries((current) => {
      const ids = new Set(current.map((item) => item.id));
      const next = [...current];
      found.forEach((champion) => {
        if (!ids.has(champion.id)) {
          ids.add(champion.id);
          next.push({
            id: champion.id,
            name: champion.name,
            weight: nextWeight(next),
            champion,
          });
        }
      });
      return next;
    });
    setInput(unknown.join(", "));
    setError(unknown.length ? `Champion introuvable : ${unknown.join(", ")}` : "");
    resetResult();
  }

  function removeEntry(id: string) {
    setEntries((current) => current.filter((item) => item.id !== id));
    resetResult();
  }

  function clearEntries() {
    setEntries([]);
    resetResult();
  }

  function equalizeWeights() {
    setEntries((current) => normalizeTo100(current.map((entry) => ({ ...entry, weight: 1 }))));
    resetResult();
  }

  // En passant en manuel, les poids deviennent des pourcentages lisibles (total 100 %).
  function toggleManual(enabled: boolean) {
    setManual(enabled);
    setEntries((current) => normalizeTo100(current));
    resetResult();
  }

  function adjustTo100() {
    setEntries((current) => normalizeTo100(current));
    resetResult();
  }

  // Mode manuel : la valeur saisie devient la part de l'entrée, sans toucher aux autres.
  function setManualPercent(id: string, percent: number) {
    setEntries((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, weight: round(percent, 1) } : entry)),
    );
    resetResult();
  }

  // Fixe le pourcentage d'une entrée ; les autres se partagent le reste au prorata de leur part.
  function setPercent(id: string, percent: number) {
    setEntries((current) => {
      const target = current.find((entry) => entry.id === id);
      if (!target || current.length < 2) return current;
      const total = current.reduce((sum, entry) => sum + entry.weight, 0);
      const next = Math.min(Math.max(percent, 0.1), 99.9);
      const currentShare = (target.weight / total) * 100;
      const rest = 100 - currentShare;
      return current.map((entry) => {
        if (entry.id === id) return { ...entry, weight: next };
        const share =
          rest > 0.0001 ? ((entry.weight / total) * 100) / rest : 1 / (current.length - 1);
        return { ...entry, weight: Math.max(round(share * (100 - next), 4), 0.01) };
      });
    });
    resetResult();
  }

  function spin() {
    if (spinning || subSpinning || subPending.current || !enoughEntries || spinsLeft <= 0 || teamFull)
      return;
    if (spins) {
      const used = { ...spins, used: spins.used + 1 };
      saveWheelSpins(used);
      setSpins(used);
    }
    launch();
  }

  // skipOwned : relance après un champion déjà possédé ; ceux de l'équipe ne peuvent plus sortir.
  // Les chances sont les mêmes qu'en relançant jusqu'à tomber sur autre chose, sans l'attente.
  function launch(skipOwned = false) {
    tickSound.unlock();
    const index = pickWeighted(
      skipOwned
        ? entries.map((entry) => (isOwned(entry) ? { ...entry, weight: 0 } : entry))
        : entries,
    );
    const { weight, ...picked } = entries[index];
    pendingWinner.current = {
      ...picked,
      chance: (weight / totalWeight) * 100,
      shiny: Boolean(picked.champion) && rollShiny(shinyBoost),
      shinyChance: Math.min(SHINY_PERCENT + shinyBoost, 100),
      potion: potionBoost > 0,
      inDex: Boolean(picked.champion && dex[picked.champion.id]),
    };
    resetResult();
    // Le repère s'arrête à un endroit aléatoire de la carte gagnante (le tirage est déjà fait).
    setLanding({ index, fraction: 0.15 + Math.random() * 0.7 });
    setTurning(true);
  }

  // Ball Sac : le joueur prend lui-même un champion de la roue. Le shiny est tiré au premier choix
  // puis gardé : changer d'avis ne relance pas la chance shiny.
  function pickChampion(entry: WheelEntry) {
    if (!spins?.pick || !entry.champion || spinning || subSpinning || teamFull) return;
    const shiny = spins.pickShiny ?? rollShiny(shinyBoost);
    if (spins.pickShiny === undefined) {
      const next = { ...spins, pickShiny: shiny };
      saveWheelSpins(next);
      setSpins(next);
    }
    const { weight, ...picked } = entry;
    setFeedback("");
    setCarouselMode("wheel");
    setWinner({
      ...picked,
      chance: percentOf(weight),
      shiny,
      shinyChance: Math.min(SHINY_PERCENT + shinyBoost, 100),
      potion: potionBoost > 0,
      inDex: Boolean(dex[entry.champion.id]),
      picked: true,
    });
    setResultKey((key) => key + 1);
    setResultOpen(true);
  }

  // Spray n' Pray : retire un champion de la roue ; ses chances sont partagées entre les champions
  // restants, au prorata de leur part (« Dans le cul » garde la sienne).
  function repelChampion(entry: WheelEntry) {
    if (!spins?.repel || spins.used > 0 || spinning || !entry.champion) return;
    onLog?.({
      kind: "wheel",
      item: "praynspray",
      champion: entry.champion.id,
      text: `${entry.name} repoussé de la roue`,
      detail: `Spray n' Pray · ses ${formatPercent(percentOf(entry.weight))} partagés entre les autres champions`,
    });
    setEntries((current) => {
      const others = current.filter((other) => other.champion && other.id !== entry.id);
      if (!others.length) return current;
      const othersWeight = others.reduce((sum, other) => sum + other.weight, 0);
      return current
        .filter((other) => other.id !== entry.id)
        .map((other) =>
          other.champion
            ? {
                ...other,
                weight: round(
                  other.weight +
                    entry.weight *
                      (othersWeight > 0 ? other.weight / othersWeight : 1 / others.length),
                  4,
                ),
              }
            : other,
        );
    });
    const next = { ...spins, repel: false };
    saveWheelSpins(next);
    setSpins(next);
    resetResult();
  }

  function addWinner() {
    if (!winner?.champion) return;
    const result = onAddToInventory(winner.champion, Boolean(winner.shiny), Boolean(winner.potion));
    setFeedback(result);
    // Garder le tirage consomme les lancers restants : la roue ne peut plus être relancée.
    if (result === "added" && spins && spins.used < spins.allowed) {
      const locked = { ...spins, used: spins.allowed };
      saveWheelSpins(locked);
      setSpins(locked);
    }
  }

  // Tire un champion au hasard parmi tous ceux du jeu, quand celui à jouer n'est pas disponible
  // dans la sélection. Il n'est pas ajouté à l'inventaire.
  function drawSubstitute() {
    if (!catalog.length || spinning || subSpinning || subPending.current) return;
    const pool =
      catalog.length > 1 && substitute
        ? catalog.filter((champion) => champion.id !== substitute.championId)
        : catalog;
    const champion = pool[Math.floor(Math.random() * pool.length)];
    const others = shuffle(pool.filter((item) => item.id !== champion.id)).slice(
      0,
      SUBSTITUTE_SAMPLE_SIZE - 1,
    );
    const sample = shuffle([champion, ...others]).map((item) => ({
      id: item.id,
      name: item.name,
      weight: 1,
      champion: item,
    }));
    tickSound.unlock();
    subPending.current = true;
    setCarouselMode("substitute");
    // Le bouton est sous le carrousel : on le ramène à l'écran pour voir le tirage.
    carouselRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setSubEntries(sample);
    setSubRest({ index: 0, fraction: 0.5 });
    setSubLanding({
      index: sample.findIndex((entry) => entry.id === champion.id),
      fraction: 0.15 + Math.random() * 0.7,
    });
    // Le carrousel doit d'abord être affiché au repos (il peut apparaître à l'instant) : sans ça,
    // le navigateur n'a pas de position de départ à animer et la bande saute direct au résultat.
    // Deux images d'attente garantissent que la position de repos a été peinte.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        subPending.current = false;
        setSubSpinning(true);
      }),
    );
  }

  // Fin du défilement du remplaçant : la carte reste sous le repère et le tirage est enregistré.
  useEffect(() => {
    if (!subSpinning) return;
    const timeout = window.setTimeout(() => {
      setSubSpinning(false);
      setSubRest(subLanding);
      const championId = subEntries[subLanding.index]?.id;
      if (!championId) return;
      const next = { championId, drawnAt: Date.now() };
      saveSubstitute(next);
      setSubstitute(next);
    }, SPIN_DURATION_MS + 100);
    return () => window.clearTimeout(timeout);
  }, [subSpinning, subLanding, subEntries]);

  function clearSubstitute() {
    saveSubstitute(null);
    setSubstitute(null);
    setCarouselMode("wheel");
  }

  // Relance proposée dans le résultat : seulement pour un MVP ou un ACE à qui il reste un lancer.
  const canReroll =
    !!spins &&
    !spins.pick &&
    spins.allowed > 1 &&
    spinsLeft > 0 &&
    feedback !== "added" &&
    entries.length >= 2 &&
    !teamFull;

  const slices = entries.map((entry, index) => ({ entry, index }));

  const inputDisabled = spinning || (entryType === "champion" && catalogLoading);

  return (
    <section className="wheel-page page-enter">
      {lastChance && (
        <div className="last-chance-banner" role="alert">
          <div>
            <strong>Dernière chance</strong>
            <p>
              Ton dernier champion est tombé. Lance la roue : si elle capture un champion, la run
              continue. Sinon, elle est terminée.
            </p>
          </div>
          <button
            className="wheel-link"
            onClick={() => {
              if (window.confirm("Abandonner la dernière chance et terminer la run ?")) {
                onLastChanceLost?.();
              }
            }}
          >
            Abandonner
          </button>
        </div>
      )}
      {atRisk && spinsLeft > 0 && !pickMode && (
        <p className="trinket-loss" role="note">
          <strong>Trinket de {displayName(atRisk)}</strong> : si la roue tombe sur «{" "}
          {MISS_ENTRY_NAME} », {displayName(atRisk)} est perdu.
        </p>
      )}
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="wheel" size={16} />
            TIRAGE AU SORT
          </div>
          <h1>La roue</h1>
          <p>
            Que la chance soit avec toi !
          </p>
        </div>
      </header>

      <div className="wheel-layout">
        <aside className="wheel-panel" hidden={listHidden}>
          <span className="rules-index">02</span>
          <div>
            <div className="eyebrow">TA LISTE</div>
            <h2>Remplis la roue.</h2>
            <p className="wheel-lead">Ajoute les options entre lesquelles tu hésites.</p>

            <div className="wheel-input-head">
              <label htmlFor="wheel-input">Nouvelle entrée</label>
              <div className="wheel-modes" role="group" aria-label="Type d'entrée">
                <button
                  className={entryType === "champion" ? "active" : ""}
                  onClick={() => changeEntryType("champion")}
                  aria-pressed={entryType === "champion"}
                >
                  Champion
                </button>
                <button
                  className={entryType === "text" ? "active" : ""}
                  onClick={() => changeEntryType("text")}
                  aria-pressed={entryType === "text"}
                >
                  Texte libre
                </button>
              </div>
            </div>
            <div className="wheel-input-row">
              <input
                id="wheel-input"
                list={entryType === "champion" ? "wheel-champions" : undefined}
                value={input}
                maxLength={60}
                placeholder={
                  entryType === "champion" ? "Ahri, Garen, Kai'Sa…" : "Ex. : Jouer en duo…"
                }
                disabled={inputDisabled}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") addEntries();
                }}
              />
              <datalist id="wheel-champions">
                {catalog.map((champion) => (
                  <option key={champion.id} value={champion.name} />
                ))}
              </datalist>
              <button
                className="primary-button"
                onClick={addEntries}
                disabled={!input.trim() || inputDisabled}
              >
                <Icon name="plus" size={18} />
                Ajouter
              </button>
            </div>
            <p className="wheel-hint">
              {entryType === "champion"
                ? "Sépare plusieurs noms par des virgules."
                : "Une entrée par ajout, jusqu'à 60 caractères."}
            </p>
            {error && <p className="wheel-error">{error}</p>}

            <div className="wheel-entries">
              <div className="wheel-count">
                <strong>{entries.length}</strong>
                <span>{entries.length > 1 ? "Entrées" : "Entrée"}</span>
              </div>

              {entries.length > 0 && (
                <>
                  <ul className="wheel-list">
                    {slices.map(({ entry, index }) => {
                      const percent = percentOf(entry.weight);
                      // En manuel, on affiche la valeur saisie ; sinon, la part réelle.
                      const shown = round(manual ? entry.weight : percent, 1);
                      return (
                        <li key={entry.id}>
                          <div className="wheel-row">
                            <span className="wheel-row-name" title={wheelLabel(entry)}>
                              {wheelLabel(entry)}
                            </span>
                            <NumberField
                              value={shown}
                              min={0.1}
                              max={manual ? 100 : 99.9}
                              suffix="%"
                              disabled={spinning || entries.length < 2}
                              label={`Pourcentage de ${entry.name}`}
                              onCommit={(value) => {
                                if (Math.abs(value - shown) < 0.05) return;
                                if (manual) setManualPercent(entry.id, value);
                                else setPercent(entry.id, value);
                              }}
                            />
                            <button
                              className="wheel-remove"
                              onClick={() => removeEntry(entry.id)}
                              disabled={spinning}
                              aria-label={`Retirer ${entry.name} de la roue`}
                            >
                              <Icon name="close" size={14} />
                            </button>
                          </div>
                          <span className="wheel-bar">
                            <i
                              style={{
                                width: `${percent}%`,
                                background: wheelColor(entries, index),
                              }}
                            />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  <label className="wheel-manual">
                    <input
                      type="checkbox"
                      checked={manual}
                      disabled={spinning}
                      onChange={(event) => toggleManual(event.target.checked)}
                    />
                    Répartition manuelle
                  </label>
                  {manual ? (
                    <>
                      <div className={`wheel-total ${totalIsHundred ? "ok" : "off"}`}>
                        <span>
                          Total : <strong>{formatPercent(totalWeight)}</strong>
                        </span>
                        {!totalIsHundred && (
                          <button className="wheel-link" onClick={adjustTo100} disabled={spinning}>
                            Ajuster à 100 %
                          </button>
                        )}
                      </div>
                      <p className="wheel-hint">
                        Chaque pourcentage se règle indépendamment.
                        {!totalIsHundred &&
                          " Si le total n'est pas 100 %, la roue tire au prorata des valeurs."}
                      </p>
                    </>
                  ) : (
                    <p className="wheel-hint">
                      Modifier un pourcentage ajuste les autres entrées proportionnellement.
                    </p>
                  )}
                  <div className="wheel-tools">
                    <button className="wheel-link" onClick={equalizeWeights} disabled={spinning}>
                      Équilibrer les chances
                    </button>
                    <button className="wheel-link" onClick={clearEntries} disabled={spinning}>
                      Vider la roue
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </aside>

        <div className="wheel-stage">
          {/* Un seul carrousel : il sert à la roue, et le temps d'un tirage au champion remplaçant. */}
          <div className="wheel-stage-bar">
            <button
              className="wheel-link wheel-list-toggle"
              onClick={() => setListHidden((hidden) => !hidden)}
              aria-expanded={!listHidden}
            >
              {listHidden ? "Afficher les paramètres" : "Masquer les paramètres"}
            </button>
            {!hideWheel && (
            <div className="wheel-modes wheel-style-toggle" role="group" aria-label="Affichage du tirage">
              {(
                [
                  ["carousel", "Carrousel"],
                  ["wheel", "Roue"],
                ] as const
              ).map(([value, text]) => (
                <button
                  key={value}
                  className={wheelStyle === value ? "active" : ""}
                  aria-pressed={wheelStyle === value}
                  disabled={spinning || subSpinning}
                  onClick={() => setWheelStyle(value)}
                >
                  {text}
                </button>
              ))}
            </div>
            )}
          </div>
          <div className={`wheel-carousel-anchor${hideWheel ? " is-hidden" : ""}`} ref={carouselRef}>
            {carouselMode === "substitute" ? (
              <Spinner
                entries={subEntries}
                spinning={subSpinning}
                rest={subRest}
                landing={subLanding}
                winnerId={subSpinning ? null : substitute?.championId}
                showPercent={false}
                label="Carrousel du champion remplaçant"
                emptyLabel=""
              />
            ) : (
              <Spinner
                entries={entries}
                spinning={turning}
                rest={rest}
                landing={landing}
                winnerId={ownedHit?.id ?? winner?.id}
                overview={!winner && !ownedHit}
                label="Carrousel de tirage au sort"
                emptyLabel="Ajoute des entrées"
              />
            )}
          </div>

          {repelMode && (
            <div className="wheel-pick wheel-repel" role="group" aria-label="Repousser un champion">
              <p className="wheel-pick-title">
                <img src={`${import.meta.env.BASE_URL}items/praynspray.svg`} alt="" width={56} height={56} />
                <span>
                  <strong>Spray n' Pray</strong> · repousse un champion : ses chances vont aux autres.
                  Perdu si tu lances la roue sans l'utiliser.
                </span>
              </p>
              <ul className="wheel-pick-list">
                {entries.map((entry) =>
                  entry.champion ? (
                    <li key={entry.id}>
                      <button
                        onClick={() => repelChampion(entry)}
                        disabled={subSpinning || entries.filter((other) => other.champion).length < 2}
                        aria-label={`Repousser ${entry.name}`}
                      >
                        <img src={imageUrl(entry.champion.id)} alt="" loading="lazy" />
                        <span>
                          {entry.name}
                          <small>{formatPercent(percentOf(entry.weight))}</small>
                        </span>
                      </button>
                    </li>
                  ) : null,
                )}
              </ul>
            </div>
          )}
          {pickMode ? (
            <div className="wheel-pick" role="group" aria-label="Capture au choix">
              <p className="wheel-pick-title">
                <img src={`${import.meta.env.BASE_URL}items/ballsac.svg`} alt="" width={56} height={56} />
                <span>
                  <strong>Ball Sac</strong> · pas de roue : choisis le champion à capturer.
                </span>
              </p>
              {entries.some((entry) => entry.champion) ? (
                <ul className="wheel-pick-list">
                  {entries.map((entry) =>
                    entry.champion ? (
                      <li key={entry.id}>
                        <button
                          className={winner?.id === entry.id ? "selected" : ""}
                          onClick={() => pickChampion(entry)}
                          disabled={teamFull || subSpinning}
                          aria-label={`Capturer ${entry.name}`}
                        >
                          <img src={imageUrl(entry.champion.id)} alt="" loading="lazy" />
                          <span>{entry.name}</span>
                        </button>
                      </li>
                    ) : null,
                  )}
                </ul>
              ) : (
                <p className="wheel-hint">Aucun champion dans la roue.</p>
              )}
            </div>
          ) : (
          <button
            className={`primary-button wheel-spin${canReroll && !spinning && spins.used > 0 ? " wheel-reroll" : ""}`}
            onClick={spin}
            disabled={spinning || subSpinning || !enoughEntries || spinsLeft <= 0 || teamFull}
          >
            <Icon name="wheel" />
            {spinning
              ? "La roue tourne..."
              : !enoughEntries
                ? "Ajoute au moins 2 entrées"
                : spinsLeft <= 0
                  ? "Roue bloquée"
                  : teamFull
                    ? "Équipe complète"
                    : spins && spins.used > 0
                      ? "Relancer la roue"
                      : "Lancer la roue"}
          </button>
          )}
          {ownedHit && (
            <p className="inventory-notice" role="status">
              {ownedHit.name} est déjà dans ton équipe : la roue se relance gratuitement.
            </p>
          )}
          {teamFull && !spinning && (
            <div className="wheel-team-full" role="status">
              <p>
                <strong>
                  Équipe complète ({MAX_INVENTORY_SIZE}/{MAX_INVENTORY_SIZE}).
                </strong>{" "}
                Supprime un champion pour libérer une place avant de lancer la roue.
              </p>
              <ul>
                {team.map((champion) => (
                  <li key={champion.id}>
                    <img src={imageUrl(champion.id)} alt="" />
                    <span>
                      <strong>{displayName(champion)}</strong>
                      <em>
                        Niv. {levelOf(champion)}
                        {penaltyOf(champion) > 0 &&
                          ` · ${signed(-penaltyOf(champion))} pts`}
                      </em>
                    </span>
                    <button
                      onClick={() => onRemoveFromTeam(champion.id)}
                      aria-label={`Supprimer ${displayName(champion)} de l'équipe`}
                      title={`Supprimer ${displayName(champion)}`}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {spins && !pickMode && (
            <p className="wheel-hint">
              {spinsLeft > 0
                ? `Lancers restants : ${spinsLeft}/${spins.allowed}${
                    spins.allowed > 1
                      ? ` (${spins.badge ?? "bonus"} : relance possible tant que le 1er tirage n'est pas ajouté)`
                      : ""
                  }`
                : "Plus de lancer : la prochaine partie remplira la roue."}
            </p>
          )}

          {winner && !resultOpen && (
            <button className="wheel-link" onClick={() => setResultOpen(true)}>
              Revoir le résultat
            </button>
          )}

          <div className="wheel-substitute">
            <p className="wheel-substitute-title">Champion indisponible dans la sélection ?</p>
            {subSpinning ? (
              <p className="wheel-hint">Tirage parmi tous les champions du jeu…</p>
            ) : substituteChampion ? (
              <>
                <ChampionCard champion={substituteChampion} index={0} compact />
                <p className="wheel-hint">
                  Joue {substituteChampion.name} à la place : il n'entre pas dans l'inventaire, mais ta
                  prochaine partie avec lui compte pour la capture, l'ennui de l'équipe et les points
                  (+10 en victoire, −10 en défaite).
                </p>
                <div className="wheel-tools">
                  <button className="wheel-link" onClick={drawSubstitute} disabled={catalogLoading}>
                    Tirer un autre champion
                  </button>
                  <button className="wheel-link" onClick={clearSubstitute}>
                    Annuler le remplacement
                  </button>
                </div>
              </>
            ) : (
              <button
                className="secondary-button"
                onClick={drawSubstitute}
                disabled={catalogLoading || !catalog.length}
              >
                <Icon name="wheel" />
                Tirer un champion aléatoire
              </button>
            )}
          </div>

          {winner && resultOpen && (
            <WheelResultDialog
              key={resultKey}
              winner={winner}
              feedback={feedback}
              onAdd={addWinner}
              onReroll={canReroll ? spin : undefined}
              rerollBadge={spins?.badge}
              onClose={() => {
                setResultOpen(false);
                // Dernière chance : plus de lancer et aucun champion ajouté, la run est perdue.
                if (lastChance && feedback !== "added" && spinsLeft <= 0) onLastChanceLost?.();
              }}
              onCancel={() => {
                if (winner.champion) {
                  onLog?.({
                    kind: "wheel",
                    champion: winner.champion.id,
                    text: `${winner.champion.name} relâché`,
                    detail: "Tirage de la roue abandonné, pas de capture",
                  });
                }
                resetResult();
                // Dernière chance : plus de lancer et aucun champion ajouté, la run est perdue.
                if (lastChance && spinsLeft <= 0) onLastChanceLost?.();
              }}
            />
          )}
        </div>
      </div>
    </section>
  );
}

// Adresse du proxy Riot (voir riot-history-worker.js). Ce n'est PAS la clé Riot :
// celle-ci reste dans les secrets du Worker et ne doit jamais apparaître dans ce fichier.
const RIOT_PROXY_URL = "https://riot-history.nuzlol-app.workers.dev/"; // ex. https://riot-history.<ton-compte>.workers.dev
const RIOT_PROXY_KEY = ""; // inutile avec le Worker Cloudflare : laisser vide
const HISTORY_STORAGE_KEY = "rift-vault-history";

// L'application n'est ouverte qu'aux joueurs EUW pour le moment : plus de choix du serveur. Le
// Worker accepte les autres serveurs, il suffira de réintroduire un choix pour les ouvrir.
const REGION = "euw1";

const queueLabels: Record<number, string> = {
  400: "Normale",
  420: "Classée solo/duo",
  430: "Normale (aveugle)",
  440: "Classée flex",
  100: "ARAM",
  450: "ARAM",
  480: "Swiftplay",
  490: "Partie rapide",
  700: "Clash",
  720: "ARAM Clash",
  900: "URF",
  1700: "Arena",
  1900: "URF",
  2400: "ARAM Chaos",
};

// Seules ces files comptent dans toute l'application : normales, flex et solo/duo. Les ARAM ne
// servent qu'à trouver des objets (voir ARAM_QUEUES).
const COUNTED_QUEUES = new Set([400, 420, 430, 440, 490]);
const isCounted = (match: { queueId: number }) => COUNTED_QUEUES.has(match.queueId);
// ARAM (et ses variantes) : ne comptent que pour trouver des objets. Aucun effet sur les niveaux,
// l'ennui, la fatigue, les points, la moula, la roue, le marchand ou les objets actifs.
const ARAM_QUEUES = new Set([100, 450, 720, 2400]);
const isAram = (match: { queueId: number }) => ARAM_QUEUES.has(match.queueId);

const positionLabels: Record<string, string> = {
  TOP: "Top",
  JUNGLE: "Jungle",
  MIDDLE: "Mid",
  BOTTOM: "ADC",
  UTILITY: "Support",
};

type MatchSummary = {
  id: string;
  championName: string;
  kills: number;
  deaths: number;
  assists: number;
  win: boolean;
  remake: boolean;
  // Partie finie par un abandon ; absent sinon, ou avec une ancienne version du Worker.
  surrender?: boolean;
  cs: number;
  durationSec: number;
  queueId: number;
  gameMode: string;
  position: string;
  playedAt: number;
  // Adversaires tués par le joueur, du plus tué au moins tué (absent si la timeline est indisponible).
  victims?: { champion: string; count: number; assists?: number }[];
  // Note maison de la partie et rang parmi les 10 joueurs ; absent si indisponible.
  // scale = 100 : note sur 100 ; absent : ancien Worker, note sur 10.
  rating?: {
    score: number;
    scale?: number;
    rank: number;
    teamRank: number;
    badge?: "MVP" | "ACE";
    mvp?: { champion: string; score: number };
    // Points (sur 100) achetés avec un pot-de-vin (objet MVP) et déjà ajoutés à la note.
    bribe?: number;
    // Note des 10 joueurs (ton équipe d'abord, par poste) ; absent avec l'ancien Worker.
    players?: RatedPlayer[];
  };
};

type RatedPlayer = {
  // Riot ID et K/D/A : absents des parties récupérées avec une ancienne version du Worker.
  name?: string;
  tag?: string;
  kills?: number;
  deaths?: number;
  assists?: number;
  champion: string;
  position: string;
  ally: boolean;
  score: number;
  rank: number;
  me?: boolean;
};

// Tableau des notes des 10 joueurs, une colonne par équipe.
function MatchRatings({
  match,
  championInfo,
}: {
  match: MatchSummary;
  championInfo: (championName: string) => { id: string; name: string };
}) {
  const rating = match.rating;
  if (!rating?.players || rating.players.length === 0) return null;
  const teams = [
    { label: "Ton équipe", won: match.win, players: rating.players.filter((player) => player.ally) },
    { label: "Adversaires", won: !match.win, players: rating.players.filter((player) => !player.ally) },
  ];
  return (
    <div className="history-ratings" aria-label="Note des 10 joueurs">
      {teams.map((team) => {
        const best = Math.max(...team.players.map((player) => player.score));
        return (
          <ol key={team.label} className={team.won ? "won" : "lost"}>
            <li className="history-ratings-head">
              {team.label} · {team.won ? "Victoire" : "Défaite"}
            </li>
            {team.players.map((player) => {
              const info = championInfo(player.champion);
              const score = ratingOutOf100(player.score, rating.scale);
              const badge = player.score === best ? (team.won ? "MVP" : "ACE") : null;
              const riotId = player.name ? `${player.name}${player.tag ? `#${player.tag}` : ""}` : null;
              const kda =
                player.kills !== undefined
                  ? `${player.kills}/${player.deaths ?? 0}/${player.assists ?? 0}`
                  : null;
              return (
                <li
                  key={`${player.champion}-${player.position}`}
                  className={player.me ? "me" : undefined}
                  title={`${riotId ? `${riotId} · ` : ""}${info.name}${kda ? ` · ${kda}` : ""} : ${score}/100 · ${player.rank}${player.rank === 1 ? "er" : "e"} sur 10`}
                >
                  <img src={imageUrl(info.id)} alt="" loading="lazy" />
                  <span className="history-ratings-who">
                    <span>{player.name ?? info.name}</span>
                    {player.name && <small>{info.name}</small>}
                  </span>
                  {/* Case toujours présente, pour que la barre et la note restent alignées. */}
                  <em className="history-ratings-badge">
                    {badge && <b className={`rating-badge ${badge.toLowerCase()}`}>{badge}</b>}
                  </em>
                  <em className="history-ratings-kda">{kda ?? ""}</em>
                  <i className="history-ratings-bar">
                    <i style={{ width: `${Math.min(Math.max(score, 0), 100)}%` }} />
                  </i>
                  <strong>{score}</strong>
                </li>
              );
            })}
          </ol>
        );
      })}
    </div>
  );
}

// Note de la partie ramenée sur 100 (l'ancien Worker l'envoyait sur 10).
function ratingOutOf100(score: number, scale?: number): number {
  return Math.round(scale === 100 ? score : score * 10);
}

// Pot-de-vin (objet MVP) : ajoute `points` (sur 100) à la note du joueur, puis recalcule les
// rangs, le meilleur de la partie et le badge (MVP en victoire, ACE en défaite) comme si la note
// était la vraie. Sans le détail des 10 joueurs, le badge n'est volé que si la note dépasse
// celle du meilleur de la partie.
function bribeMatch(match: MatchSummary, points: number): MatchSummary {
  const rating = match.rating;
  if (!rating) return match;
  const max = rating.scale === 100 ? 100 : 10;
  const score = Math.min(rating.score + (points * max) / 100, max);
  const won: SpinBadge = match.win ? "MVP" : "ACE";
  let { rank, teamRank, badge, mvp } = rating;
  let players = rating.players;
  if (players?.some((player) => player.me)) {
    const raised = players.map((player) => (player.me ? { ...player, score } : player));
    players = raised.map((player) => ({
      ...player,
      rank: 1 + raised.filter((other) => other.score > player.score).length,
    }));
    const me = players.find((player) => player.me)!;
    rank = me.rank;
    teamRank = 1 + players.filter((other) => other.ally && other.score > score).length;
    badge = teamRank === 1 ? won : badge;
    const best = players.reduce((top, player) => (player.score > top.score ? player : top));
    mvp = { champion: best.champion, score: best.score };
  } else if (!mvp || score >= mvp.score) {
    rank = 1;
    teamRank = 1;
    badge = won;
    mvp = { champion: match.championName, score };
  }
  return {
    ...match,
    rating: { ...rating, score, rank, teamRank, badge, mvp, players, bribe: points },
  };
}

type HistoryResult = {
  gameName: string;
  tagLine: string;
  matches: MatchSummary[]; // uniquement les files prises en compte
  // ARAM récupérées par cette synchro, seulement pour les objets : jamais enregistrées.
  arams?: MatchSummary[];
  // Avant filtrage des files : sert à savoir si l'historique de 20 parties a pu être dépassé.
  fetchedCount?: number;
  oldestAt?: number;
  // Fin de la plus récente partie récupérée, toutes files confondues : la synchro suivante ne
  // demande à Riot que les parties commencées après. Absent des historiques plus anciens.
  newestAt?: number;
  // Identifiant Riot du compte, renvoyé par le Worker : évite de le redemander à chaque synchro.
  puuid?: string;
};

// Parties gardées dans l'historique enregistré (nouvelles parties ajoutées aux anciennes).
const HISTORY_LIMIT = 20;

function onlyCounted(result: HistoryResult): HistoryResult {
  return { ...result, matches: result.matches.filter(isCounted) };
}

type StoredHistory = {
  riotId: string;
  region: string;
  fetchedAt: number | null;
  result: HistoryResult | null;
};

class HistoryError extends Error {
  code: string;
  retryAfter?: number;

  constructor(code: string, retryAfter?: number) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function loadStoredHistory(): StoredHistory {
  const empty = { riotId: "", region: "euw1", fetchedAt: null, result: null };
  try {
    const saved = cloudStorage.getItem(HISTORY_STORAGE_KEY);
    if (!saved) return empty;
    const parsed = { ...empty, ...JSON.parse(saved) };
    // Un historique enregistré avant le filtre peut encore contenir des ARAM.
    return parsed.result ? { ...parsed, result: onlyCounted(parsed.result) } : parsed;
  } catch {
    return empty;
  }
}

// ---------- Roue : mise à jour après une victoire ----------

const WHEEL_SEEN_KEY = "rift-vault-wheel-seen";
const MISS_ENTRY_NAME = "Dans le cul";

type WheelNotice = { title: string; lines: string[] };

// Parties déjà vues, pour ne réagir qu'aux nouvelles. Null tant que rien n'a jamais été enregistré.
function loadSeenMatches(): string[] | null {
  try {
    const saved = JSON.parse(cloudStorage.getItem(WHEEL_SEEN_KEY) ?? "null");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : null;
  } catch {
    return null;
  }
}

// Après chaque partie comptée : une entrée par adversaire tué, le reste va à « Dans le cul » (pas
// de capture). Victoire : KILL_PERCENT par kill et ASSIST_PERCENT par assist ; défaite (le champion
// joué est perdu) : DEFEAT_KILL_PERCENT et DEFEAT_ASSIST_PERCENT. Seule la dernière nouvelle
// partie compte. La toute première fois, l'historique existant sert de point de départ.
function updateWheelFromMatches(
  matches: MatchSummary[],
  catalog: Champion[],
  team: InventoryChampion[],
  // Parties jouées avec un champion épuisé et injouable : elles ne remplissent pas la roue.
  excluded: Set<string> = new Set(),
  // Ball active : consommée par la première partie synchronisée jouée après son activation (même
  // sans kill) ; son bonus s'applique si c'est cette partie qui remplit la roue.
  ball?: { def: ItemDef; at: number },
  // Répulsif actif : consommé comme une ball, par la première partie jouée après son activation.
  repel?: { def: ItemDef; at: number },
): {
  notice: WheelNotice | null;
  ballUsed: boolean;
  repelUsed: boolean;
  // Partie qui a consommé la ball / le répulsif (récap de fin de partie).
  ballMatch?: string;
  repelMatch?: string;
} {
  const seen = loadSeenMatches();
  try {
    const ids = [...new Set([...matches.map((match) => match.id), ...(seen ?? [])])];
    cloudStorage.setItem(WHEEL_SEEN_KEY, JSON.stringify(ids.slice(0, 100)));
  } catch {
    // Stockage indisponible : on ne peut pas retenir les parties vues.
  }
  if (seen === null) return { notice: null, ballUsed: false, repelUsed: false };

  const seenIds = new Set(seen);
  const newMatches = matches.filter((match) => !seenIds.has(match.id) && !match.remake);

  // La première partie jouée avec le champion de remplacement après son tirage compte pour la
  // capture, puis le remplaçant est consommé (victoire ou défaite).
  const substitute = loadSubstitute();
  const substituteMatch = substitute
    ? newMatches
        .filter(
          (match) =>
            normalize(match.championName) === normalize(substitute.championId) &&
            match.playedAt > substitute.drawnAt,
        )
        .sort((first, second) => first.playedAt - second.playedAt)[0]
    : undefined;
  if (substituteMatch) {
    addSubstituteMatch(substituteMatch.id);
    saveSubstitute(null);
  }

  const latest = newMatches
    .filter(
      (match) =>
        !excluded.has(match.id) &&
        // Comme pour les points : seules comptent les parties jouées avec un champion de l'équipe,
        // ou la partie jouée avec le champion de remplacement.
        (match === substituteMatch ||
          team.some(
            (champion) =>
              normalize(champion.id) === normalize(match.championName) &&
              match.playedAt > champion.syncedAt,
          )),
    )
    .sort((first, second) => second.playedAt - first.playedAt)[0];
  // Ball : n'importe quelle nouvelle partie jouée après son activation la consomme.
  const ballUsed = Boolean(ball) && newMatches.some((match) => match.playedAt > ball!.at);
  const repelUsed = Boolean(repel) && newMatches.some((match) => match.playedAt > repel!.at);
  // Partie à laquelle l'objet est rattaché : celle dont il remplit la roue, sinon la première
  // jouée après son activation (consommé sans effet).
  const firstAfter = (at: number) =>
    newMatches.filter((match) => match.playedAt > at).sort((a, b) => a.playedAt - b.playedAt)[0]?.id;
  const applied = ball && latest && latest.playedAt > ball.at ? ball.def : undefined;
  const repelApplied = repel && latest && latest.playedAt > repel.at ? repel.def : undefined;
  const ballMatch = ballUsed ? (applied ? latest!.id : firstAfter(ball!.at)) : undefined;
  const repelMatch = repelUsed ? (repelApplied ? latest!.id : firstAfter(repel!.at)) : undefined;
  if (!latest) return { notice: null, ballUsed, repelUsed, ballMatch, repelMatch };

  const notice = fillWheelFromMatch(
    latest,
    catalog,
    applied,
    repelApplied,
    trinketCarrierOf(latest, team),
  );
  if (notice && repelUsed && !repelApplied && repel) {
    notice.lines.unshift(
      `${repel.def.icon} ${repel.def.name} utilisé, mais sans effet : ta dernière partie ne remplit pas la roue.`,
    );
  }
  // Ball consommée par une partie plus récente qui ne remplit pas la roue : sans effet ici.
  if (notice && ballUsed && !applied && ball) {
    notice.lines.unshift(
      `${ball.def.icon} ${ball.def.name} utilisée, mais sans effet : ta dernière partie ne remplit pas la roue.`,
    );
  }
  return { notice, ballUsed, repelUsed, ballMatch, repelMatch };
}

// Remplit la roue avec les stats d'une partie et règle les lancers (bonus si MVP ou ACE). Sert après une
// synchro, et depuis l'historique pour refaire la roue d'une partie choisie à la main.
// MVP ou ACE : le meilleur joueur de la partie a droit aux lancers bonus.
const spinBadgeOf = (match: MatchSummary): SpinBadge | undefined => match.rating?.badge ?? undefined;

// Victoire par abandon adverse assez tôt dans la partie : capture assurée.
const isEarlySurrenderWin = (match: MatchSummary) =>
  match.win &&
  !match.remake &&
  Boolean(match.surrender) &&
  match.durationSec < SURRENDER_CAPTURE_MINUTES * 60;

// Adversaires capturables et leur part avant ajustement. Normalement, seuls les champions tués. Sur
// un abandon éclair sans aucun kill, la capture reste assurée : les adversaires sur lesquels le
// joueur a une assist, sinon toute l'équipe adverse, à parts égales.
function surrenderTargets(match: MatchSummary): string[] {
  const assisted = (match.victims ?? []).map((victim) => victim.champion);
  if (assisted.length) return assisted;
  return (match.rating?.players ?? [])
    .filter((player) => !player.ally)
    .map((player) => player.champion);
}

// Avec une ball (active, et cette partie jouée après son activation) : son bonus de capture
// s'applique à la roue. Elle est consommée par cette partie dans tous les cas, même sans kill.
function fillWheelFromMatch(
  match: MatchSummary,
  catalog: Champion[],
  ball?: ItemDef,
  // Répulsif (Spray n' Pray) : un champion pourra être retiré de cette roue avant le 1er lancer.
  repel?: ItemDef,
  // Champion joué avec un trinket actif : son pouvoir agit sur cette roue.
  carrier?: TrinketCarrier,
): WheelNotice | null {
  const surrenderWin = isEarlySurrenderWin(match);
  const hasKills =
    Boolean(match.victims?.some((victim) => victim.count > 0)) ||
    (surrenderWin && Boolean(match.victims) && surrenderTargets(match).length > 0);
  // Ball Sac : pas de roue à lancer, le joueur choisit parmi les champions tués.
  const pick = Boolean(ball && isPickBall(ball) && hasKills);
  const ballLine = ball
    ? hasKills
      ? isPickBall(ball)
        ? `${ball.icon} ${ball.name} utilisée : pas de roue, choisis toi-même le champion à capturer.`
        : `${ball.icon} ${ball.name} utilisée : ${ball.amount === null ? "capture assurée" : `+${ball.amount} % de capture`} sur cette roue.`
      : `${ball.icon} ${ball.name} utilisée, mais sans effet : aucun kill dans cette partie.`
    : null;
  if (!match.victims) {
    return {
      title: "Roue inchangée",
      lines: [
        ...(ballLine ? [ballLine] : []),
        `${match.win ? "Victoire" : "Défaite"} avec ${match.championName}, mais le détail des kills n'est pas disponible pour cette partie.`,
      ],
    };
  }

  const entries = buildWheelEntries(
    match,
    catalog,
    ball ? ballBonus(ball) : 0,
    carrier?.power.killCapture,
  );
  const trinketDef =
    carrier?.champion.trinket && (carrier.power.killCapture || carrier.power.shinyBonus)
      ? itemDef(carrier.champion.trinket)
      : undefined;
  // Il faut au moins deux champions : en repousser un doit en laisser un autre à capturer.
  const canRepel = Boolean(repel) && entries.filter((entry) => entry.champion).length >= 2;
  const repelLine = repel
    ? canRepel
      ? `${repel.icon} ${repel.name} : sur la page Roue, repousse un champion avant de lancer la roue.`
      : `${repel.icon} ${repel.name} utilisé, mais sans effet : il faut au moins deux champions dans la roue.`
    : null;
  try {
    cloudStorage.setItem(WHEEL_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    return null;
  }
  const badge = spinBadgeOf(match);
  saveWheelSpins({
    matchId: String(match.id),
    allowed: badge ? MVP_WHEEL_SPINS : WHEEL_SPINS,
    used: 0,
    badge,
    ...(pick ? { pick: true } : {}),
    ...(canRepel ? { repel: true } : {}),
    ...(carrier?.power.lostOnMiss ? { risk: carrier.champion.id } : {}),
    ...(carrier?.power.shinyBonus ? { shinyBonus: carrier.power.shinyBonus } : {}),
  });
  return {
    title: "Roue mise à jour",
    lines: [
      ...(ballLine ? [ballLine] : []),
      ...(repelLine ? [repelLine] : []),
      ...(surrenderWin && hasKills
        ? [`🏳️ Abandon adverse avant ${SURRENDER_CAPTURE_MINUTES} minutes : 100 % de capture sur cette roue.`]
        : []),
      ...(carrier && trinketDef
        ? [
            `${trinketDef.icon} ${trinketDef.name} (${displayName(carrier.champion)}) : ${carrier.power.bonus}.`,
          ]
        : []),
      `${match.win ? "Victoire" : "Défaite"} avec ${match.championName} : ${entries
        .map((entry) => `${wheelLabel(entry)} ${formatPercent(entry.weight)}`)
        .join(" · ")}`,
      pick
        ? "Capture au choix : aucun lancer, prends le champion que tu veux sur la page Roue."
        : badge
          ? `${badge} de la partie : ${MVP_WHEEL_SPINS} lancer${MVP_WHEEL_SPINS > 1 ? "s" : ""} de roue.`
          : `${WHEEL_SPINS} lancer${WHEEL_SPINS > 1 ? "s" : ""} de roue.`,
    ],
  };
}

// Entrées de la roue pour une victoire, sans rien enregistrer (sert aussi d'aperçu).
// `ballBonus` : points de % de capture ajoutés par une ball active, pris sur « Dans le cul » et
// répartis entre les champions tués au prorata de leur part (100 : plus de non-capture).
// `killBonus` : points de % ajoutés par kill par le trinket du champion joué.
function buildWheelEntries(
  match: MatchSummary,
  catalog: Champion[],
  ballBonus = 0,
  killBonus = 0,
): WheelEntry[] {
  if (!match.victims) return [];
  // Chaque champion tué reçoit 5 % par kill. Les assists ne comptent pas champion par champion :
  // leur total (3 % chacun) est partagé à parts égales entre les champions tués. Le reste de la
  // roue va à « Dans le cul ».
  const killed = match.victims.filter((victim) => victim.count > 0);
  const totalAssists = match.victims.reduce(
    (total, victim) => total + (victim.assists ?? 0),
    0,
  );
  // Taux plus faibles après une défaite.
  const killPercent = (match.win ? KILL_PERCENT : DEFEAT_KILL_PERCENT) + killBonus;
  const assistPercent = match.win ? ASSIST_PERCENT : DEFEAT_ASSIST_PERCENT;
  const assistShare = killed.length ? (totalAssists * assistPercent) / killed.length : 0;
  const surrenderWin = isEarlySurrenderWin(match);
  const raw =
    surrenderWin && !killed.length
      ? surrenderTargets(match).map((champion) => ({ champion, percent: 1 }))
      : killed.map((victim) => ({
          champion: victim.champion,
          percent: victim.count * killPercent + assistShare,
        }));
  // Plus de 100 % cumulés (très grosse partie) : on ramène l'ensemble à 100 %.
  const sum = raw.reduce((total, victim) => total + victim.percent, 0);
  const capped = Math.min(sum, 100);
  // Ball : la part de capture grandit de ballBonus, sans dépasser 100 %.
  // Abandon adverse éclair : la capture est assurée, chacun gardant sa part relative.
  const boosted =
    surrenderWin && capped > 0
      ? 100
      : ballBonus > 0 && capped > 0
        ? Math.min(capped + ballBonus, 100)
        : capped;
  const scale = sum > 0 ? boosted / sum : 1;

  const entries: WheelEntry[] = raw.map((victim) => {
    const key = normalize(victim.champion);
    const champion = catalog.find((item) => normalize(item.id) === key);
    const weight = round(victim.percent * scale, 2);
    return champion
      ? { id: champion.id, name: champion.name, weight, champion }
      : { id: `text:${key}`, name: victim.champion, weight };
  });
  const missPercent = round(100 - entries.reduce((total, entry) => total + entry.weight, 0), 2);
  if (missPercent >= 0.1) {
    entries.push({ id: "text:miss", name: MISS_ENTRY_NAME, weight: missPercent });
  }
  return entries;
}

// Confirmation avant de remplacer la roue par celle d'une victoire de l'historique.
function FillWheelDialog({
  match,
  catalog,
  team,
  onConfirm,
  onClose,
}: {
  match: MatchSummary;
  catalog: Champion[];
  team: InventoryChampion[]; // pour le trinket du champion joué
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const entries = buildWheelEntries(
    match,
    catalog,
    0,
    trinketCarrierOf(match, team)?.power.killCapture,
  );
  const badge = spinBadgeOf(match);
  const played = catalog.find((item) => normalize(item.id) === normalize(match.championName));

  // Rendue dans <body> : dans la page (animée avec transform), le position: fixed se calerait sur
  // la page au lieu de l'écran et la popup apparaîtrait trop bas.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal wheel-modal fill-wheel-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fill-wheel-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <Icon name="wheel" size={16} />
          REMPLIR LA ROUE
        </div>
        <h2 id="fill-wheel-title">Remplacer la roue ?</h2>
        <p className="wheel-hint">
          {match.win ? "Victoire" : "Défaite"} avec {played?.name ?? match.championName} ·{" "}
          {match.kills} / {match.deaths} /{" "}
          {match.assists} · {formatAgo(match.playedAt)}
        </p>

        {isEarlySurrenderWin(match) && (
          <p className="wheel-hint">
            Abandon adverse avant {SURRENDER_CAPTURE_MINUTES} minutes : 100 % de capture.
          </p>
        )}
        <ul className="fill-wheel-entries">
          {entries.map((entry) => (
            <li key={entry.id} className={isMissEntry(entry) ? "miss" : ""}>
              {entry.champion ? (
                <img src={imageUrl(entry.champion.id)} alt="" loading="lazy" />
              ) : (
                <span className="fill-wheel-dot" />
              )}
              <strong>{wheelLabel(entry)}</strong>
              <em>{formatPercent(entry.weight)}</em>
            </li>
          ))}
        </ul>

        <p className="wheel-hint">
          {badge
            ? `${badge} de la partie : ${MVP_WHEEL_SPINS} lancer${MVP_WHEEL_SPINS > 1 ? "s" : ""}.`
            : `${WHEEL_SPINS} lancer${WHEEL_SPINS > 1 ? "s" : ""}.`} La roue actuelle et ses lancers
          restants seront remplacés.
        </p>
        <button className="primary-button" onClick={onConfirm}>
          <Icon name="check" />
          Remplir la roue
        </button>
        <button className="wheel-link" onClick={onClose}>
          Annuler
        </button>
      </div>
    </div>,
    document.body,
  );
}

function WheelNoticeBanner({
  notice,
  onClose,
  onOpenWheel,
}: {
  notice: WheelNotice;
  onClose: () => void;
  onOpenWheel: () => void;
}) {
  return (
    <aside className="sync-report ok" role="status">
      <div className="sync-report-head">
        <strong>{notice.title}</strong>
        <button onClick={onClose} aria-label="Fermer le message">
          <Icon name="close" size={14} />
        </button>
      </div>
      <ul>
        {notice.lines.map((line, index) => (
          <li key={index} className="info">
            {line}
          </li>
        ))}
      </ul>
      <button className="wheel-link" onClick={onOpenWheel}>
        Ouvrir la roue
      </button>
    </aside>
  );
}

// ---------- Classement ----------

// Si tu définis le secret SCORE_KEY dans le Worker, mets exactement la même valeur ici.
const SCORE_KEY: string = "";

type ScorePayload = {
  riotId: string;
  region: string;
  currentScore: number;
  bestScore: number;
  runsDone: number;
  games: number;
  topLevel: number;
  // Champions différents capturés au moins une fois (LoLdex), toutes runs confondues.
  dex: number;
  // Champions aperçus en partie mais pas encore capturés (LoLdex).
  seen: number;
  team: TeamMember[];
};

// Champion disponible dans l'équipe d'un joueur, tel qu'affiché dans le classement.
type TeamMember = { id: string; level: number; quantity: number };

type RankedPlayer = {
  // Identifiant public (empreinte du compte Discord) ; clé KV pour l'ancien classement par Riot ID.
  id?: string;
  // Pseudo et avatar Discord : absents de l'ancien classement par Riot ID.
  name?: string;
  avatarUrl?: string | null;
  // Compte Riot utilisé en dernier.
  gameName: string;
  tagLine: string;
  region: string;
  currentScore: number;
  bestScore: number;
  runsDone: number;
  games: number;
  topLevel: number;
  dex?: number; // absent tant que le joueur n'a pas renvoyé son score depuis l'ajout du LoLdex
  seen?: number; // idem, depuis l'ajout des champions aperçus
  team?: TeamMember[]; // absent tant que le joueur n'a pas renvoyé son score depuis la mise à jour
  updatedAt: number;
};

const playerKey = (region: string, gameName: string, tagLine: string) =>
  `${region}:${gameName.trim().toLowerCase()}#${tagLine.trim().toLowerCase()}`;

// Le joueur connecté, tel que le classement le connaît : par son compte Discord (empreinte de son
// id, calculée comme dans le Worker), ou par son Riot ID dans l'ancien classement.
type MyPlayer = { id: string | null; riotKey: string | null };

async function publicPlayerId(userId: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`nuzlol-player:${userId}`),
  );
  return [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const isMe = (player: RankedPlayer, me: MyPlayer) =>
  Boolean(
    (me.id && player.id === me.id) ||
      (!player.name &&
        me.riotKey &&
        me.riotKey === playerKey(player.region, player.gameName, player.tagLine)),
  );

const rankedKey = (player: RankedPlayer) =>
  player.id ?? playerKey(player.region, player.gameName, player.tagLine);

// Nom affiché : pseudo Discord et, en dessous, le compte Riot joué en dernier.
function PlayerName({ player }: { player: RankedPlayer }) {
  if (!player.name) {
    return (
      <>
        <strong>{player.gameName}</strong>
        <small>#{player.tagLine}</small>
      </>
    );
  }
  return (
    <>
      <strong className="player-name">
        {player.avatarUrl && <img src={player.avatarUrl} alt="" loading="lazy" />}
        {player.name}
      </strong>
      <small title="Compte Riot joué en dernier">
        {player.gameName}#{player.tagLine}
      </small>
    </>
  );
}

// Trois classements : par meilleur score (ordre du Worker), par score de la run en cours ou par
// LoLdex (le plus de champions capturés). À égalité, le meilleur score départage.
type RankingMode = "score" | "current" | "dex";
const RANKING_TABS: { mode: RankingMode; label: string; title: string }[] = [
  { mode: "score", label: "Record", title: "Meilleur score sur une run" },
  { mode: "current", label: "Actuel", title: "Score de la run en cours" },
  { mode: "dex", label: "LoLdex", title: "Champions capturés, toutes runs confondues" },
];
function rankPlayers(players: RankedPlayer[], mode: RankingMode) {
  if (mode === "score") return players;
  const valueOf = (player: RankedPlayer) =>
    mode === "current" ? player.currentScore : (player.dex ?? 0);
  return [...players].sort(
    (first, second) => valueOf(second) - valueOf(first) || second.bestScore - first.bestScore,
  );
}

function RankingTabs({
  mode,
  onChange,
}: {
  mode: RankingMode;
  onChange: (mode: RankingMode) => void;
}) {
  return (
    <div className="wheel-modes ranking-tabs" role="group" aria-label="Type de classement">
      {RANKING_TABS.map((tab) => (
        <button
          key={tab.mode}
          className={mode === tab.mode ? "active" : ""}
          aria-pressed={mode === tab.mode}
          title={tab.title}
          onClick={() => onChange(tab.mode)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

// Avancement LoLdex d'un joueur : « 42 / 170 » et une barre.
function DexProgress({ caught, total }: { caught: number | undefined; total: number }) {
  if (caught === undefined) return <>–</>;
  const percent = total ? Math.min(Math.round((caught / total) * 100), 100) : 0;
  return (
    <span className="ranking-dex" title={`${caught} champion${caught > 1 ? "s" : ""} capturé${caught > 1 ? "s" : ""}${total ? ` sur ${total}` : ""}`}>
      <strong>
        {caught}
        {total > 0 && <small> / {total}</small>}
      </strong>
      {total > 0 && (
        <i aria-hidden="true">
          <b style={{ width: `${percent}%` }} />
        </i>
      )}
    </span>
  );
}

async function postScore(payload: ScorePayload): Promise<"ok" | "off" | "error"> {
  // En dev, les données sont fictives : rien n'est envoyé au classement public.
  if (import.meta.env.DEV) return "off";
  try {
    // Jeton de session Supabase : le Worker en tire le compte Discord sous lequel ranger le score.
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const response = await fetch(new URL("score", RIOT_PROXY_URL), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(SCORE_KEY ? { "x-score-key": SCORE_KEY } : {}),
        ...(token ? { "x-user-token": token } : {}),
      },
      body: JSON.stringify(payload),
    });
    if (response.status === 501 || response.status === 401) return "off";
    return response.ok ? "ok" : "error";
  } catch {
    return "error";
  }
}

function RankingPage({ me, catalog }: { me: MyPlayer | null; catalog: Champion[] }) {
  const championName = (id: string) => catalog.find((champion) => champion.id === id)?.name ?? id;
  const [players, setPlayers] = useState<RankedPlayer[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [mode, setMode] = useState<RankingMode>("score");

  async function load(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(new URL("leaderboard", RIOT_PROXY_URL), { signal });
      if (response.status === 501) {
        setError(
          "Le classement n'est pas encore activé : il manque la liaison KV « SCORES » dans le Worker Cloudflare.",
        );
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const data: { players: RankedPlayer[] } = await response.json();
      setPlayers(data.players);
      setLoadedAt(Date.now());
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === "AbortError")) {
        setError("Impossible de charger le classement pour l'instant. Réessaie dans un moment.");
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, []);

  const ranked = players ? rankPlayers(players, mode) : null;
  const myIndex = ranked?.findIndex((player) => me !== null && isMe(player, me));

  return (
    <section className="history-page ranking-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="trophy" size={16} />
            CLASSEMENT
          </div>
          <h1>
            {mode === "score"
              ? "Les meilleurs joueurs"
              : mode === "current"
                ? "Les runs en cours"
                : "Les plus grands collectionneurs"}
          </h1>
          <p>
            {mode === "score"
              ? "Classés par meilleur score sur une run."
              : mode === "current"
                ? "Classés par score actuel, sur la run en cours."
                : "Classés par nombre de champions capturés dans le LoLdex, toutes runs confondues."}{" "}
            Tes chiffres sont envoyés automatiquement après chaque synchronisation.
          </p>
          <RankingTabs mode={mode} onChange={setMode} />
        </div>
        <button className="primary-button" onClick={() => load()} disabled={loading}>
          <Icon name="sync" size={18} />
          {loading ? "Chargement..." : "Actualiser"}
        </button>
      </header>

      {error && <p className="history-error">{error}</p>}
      {players && loadedAt && !error && (
        <p className="history-meta">
          {players.length} joueur{players.length > 1 ? "s" : ""}
          {myIndex !== undefined && myIndex >= 0 ? ` · tu es ${myIndex + 1}${myIndex === 0 ? "er" : "e"}` : ""} · mis à
          jour {formatAgo(loadedAt)}
        </p>
      )}
      {players && players.length === 0 && !error && (
        <p className="runlog-empty standalone">
          Personne n'est encore classé. Renseigne ton Riot ID et clique sur « Synchroniser » pour
          apparaître ici.
        </p>
      )}

      {ranked && ranked.length > 0 && (
        <div className="ranking-scroll">
          <table className={`ranking-table by-${mode}`}>
            <thead>
              <tr>
                <th>#</th>
                <th>Joueur</th>
                <th>Meilleur score</th>
                <th>LoLdex</th>
                <th>Score actuel</th>
                <th>Équipe</th>
                <th>Runs</th>
                <th>Parties</th>
                <th>Niv. max</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((player, index) => (
                <tr
                  key={rankedKey(player)}
                  className={index === myIndex ? "me" : undefined}
                >
                  <td className={`rank rank-${index + 1}`}>{index + 1}</td>
                  <td>
                    <PlayerName player={player} />
                  </td>
                  <td className="score">{player.bestScore}</td>
                  <td className="dex">
                    <DexProgress caught={player.dex} total={catalog.length} />
                  </td>
                  <td className="current">{player.currentScore}</td>
                  <td className="ranking-team">
                    {player.team && player.team.length > 0 ? (
                      <ul aria-label={`Équipe de ${player.name ?? player.gameName}`}>
                        {player.team.map((member) => {
                          const name = championName(member.id);
                          return (
                            <li
                              key={member.id}
                              title={`${name} · niveau ${member.level}${member.quantity > 1 ? ` · ×${member.quantity}` : ""}`}
                            >
                              <img src={imageUrl(member.id)} alt={name} loading="lazy" />
                              <b>{member.level}</b>
                              {member.quantity > 1 && <em>×{member.quantity}</em>}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      "–"
                    )}
                  </td>
                  <td>{player.runsDone}</td>
                  <td>{player.games}</td>
                  <td>{player.topLevel > 1 ? player.topLevel : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// Parties enregistrées, seulement si elles sont bien celles de ce Riot ID. On se fie au compte
// renvoyé par Riot (result.gameName / tagLine), pas au champ riotId : celui-ci suit la saisie dès
// qu'elle change, alors que les parties et le PUUID sont encore ceux de l'ancien compte (passage
// sur un smurf).
function storedResultFor(stored: StoredHistory | null, riotId: string, region: string) {
  const result = stored?.result;
  if (!result || stored.region !== region) return null;
  const key = (value: string) => value.replace(/\s+/g, "").toLowerCase();
  return key(`${result.gameName}#${result.tagLine}`) === key(riotId) ? result : null;
}

// Synchro incrémentale : si l'historique enregistré est celui du même compte, on ne demande que
// les parties jouées depuis, puis on les ajoute aux anciennes. Ça économise le quota Riot.
async function fetchHistory(
  riotId: string,
  region: string,
  signal: AbortSignal,
  stored: StoredHistory | null = null,
): Promise<HistoryResult> {
  if (!RIOT_PROXY_URL) throw new HistoryError("not_configured");

  const previous = storedResultFor(stored, riotId, region);
  const incremental = Boolean(previous?.newestAt);
  const query = new URLSearchParams({ riotId, region, count: "20" });
  if (previous?.newestAt) query.set("since", String(previous.newestAt));
  if (previous?.puuid) query.set("puuid", previous.puuid);

  let response: Response;
  try {
    response = await fetch(
      `${RIOT_PROXY_URL}?${query}`,
      {
        signal,
        headers: RIOT_PROXY_KEY
          ? { Authorization: `Bearer ${RIOT_PROXY_KEY}`, apikey: RIOT_PROXY_KEY }
          : undefined,
      },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new HistoryError("network");
  }

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new HistoryError(body.error ?? "upstream_error", body.retryAfter);
  }
  const data: HistoryResult = await response.json();
  const fresh = onlyCounted(data).matches;
  // Un ancien Worker ignore `since` et renvoie tout : les doublons sont retirés ici.
  const freshIds = new Set(fresh.map((match) => match.id));
  // Une partie déjà modifiée par un pot-de-vin garde sa note achetée.
  const bribed = new Map(
    (previous?.matches ?? [])
      .filter((match) => match.rating?.bribe)
      .map((match): [string, MatchSummary] => [match.id, match]),
  );
  const matches =
    incremental && previous
      ? [
          ...fresh.map((match) => bribed.get(match.id) ?? match),
          ...previous.matches.filter((match) => !freshIds.has(match.id)),
        ]
          .sort((first, second) => second.playedAt - first.playedAt)
          .slice(0, HISTORY_LIMIT)
      : fresh;
  const playedAt = data.matches.map((match) => match.playedAt);
  const newest = Math.max(previous?.newestAt ?? 0, ...playedAt);
  return {
    gameName: data.gameName,
    tagLine: data.tagLine,
    puuid: data.puuid ?? previous?.puuid,
    matches,
    // Un ancien Worker ignore `since` : on écarte les ARAM déjà vues à la synchro précédente.
    arams: data.matches.filter(
      (match) => isAram(match) && match.playedAt > (previous?.newestAt ?? 0),
    ),
    // Ce que Riot vient de renvoyer : sert à détecter un trou (20 parties ou plus depuis la
    // dernière synchro), comme avant.
    fetchedCount: data.matches.length,
    oldestAt: playedAt.length ? Math.min(...playedAt) : undefined,
    newestAt: newest > 0 ? newest : undefined,
  };
}

// Reconstitution de la courbe : toutes les parties depuis `since`, page par page (20 à la fois),
// sans timeline. Attend et réessaie quand Riot limite le débit.
const RECONSTRUCT_MAX_PAGES = 25;
async function fetchPage(
  url: string,
  signal: AbortSignal,
): Promise<HistoryResult & { idCount?: number }> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, { signal }).catch((error) => {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new HistoryError("network");
    });
    if (response.ok) return response.json();
    const body = await response.json().catch(() => ({}));
    if (body.error === "rate_limited" && attempt < 6) {
      const wait = Math.min(Math.max(Number(body.retryAfter) || 10, 1), 120);
      await new Promise((resolve) => window.setTimeout(resolve, wait * 1000));
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      continue;
    }
    throw new HistoryError(body.error ?? "upstream_error", body.retryAfter);
  }
}
async function fetchAllMatchesSince(
  riotId: string,
  region: string,
  since: number,
  puuid: string | undefined,
  signal: AbortSignal,
  onProgress: (found: number) => void,
): Promise<MatchSummary[]> {
  if (!RIOT_PROXY_URL) throw new HistoryError("not_configured");
  const all = new Map<string, MatchSummary>();
  let knownPuuid = puuid;
  for (let page = 0; page < RECONSTRUCT_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      riotId,
      region,
      count: "20",
      since: String(since),
      start: String(page * 20),
      lite: "1",
    });
    if (knownPuuid) query.set("puuid", knownPuuid);
    const data = await fetchPage(`${RIOT_PROXY_URL}?${query}`, signal);
    // Un Worker pas encore mis à jour ignore `start` : il renverrait toujours la même page.
    if (data.idCount === undefined) throw new HistoryError("worker_outdated");
    knownPuuid = data.puuid ?? knownPuuid;
    for (const match of data.matches) all.set(match.id, match);
    onProgress([...all.values()].filter(isCounted).length);
    if (data.idCount < 20) break;
  }
  return [...all.values()].filter(isCounted).sort((a, b) => a.playedAt - b.playedAt);
}

// Rejoue les parties de la run pour retrouver le score après chacune, à partir de ce qu'on sait :
// qui était dans l'équipe et quand (arrivées, pertes), et le résultat de chaque partie. Les
// niveaux, bonus d'équipe et pénalités sont recalculés ; le total est ensuite recalé sur le score
// réellement acquis, pour que la suite de la courbe reste exacte. Null si rien n'est retrouvé.
function reconstructCurve(
  current: CurrentRun,
  inventory: InventoryChampion[],
  matches: MatchSummary[],
  substituteIds: Set<string>,
): ScorePoint[] | null {
  // Pas encore de courbe du tout (aucune synchro depuis le suivi) : tout le score est « legacy ».
  const curve =
    current.curve ??
    ((current.points ?? 0) > 0
      ? [{ at: Date.now(), points: current.points, delta: 0, legacy: true }]
      : []);
  const legacyIndex = curve.findIndex((point) => point.legacy);
  if (legacyIndex < 0) return null;
  const legacy = curve[legacyIndex];
  const start = current.startedAt ?? Math.min(...inventory.map((champion) => champion.addedAt));
  if (!Number.isFinite(start)) return null;
  // Parties d'avant le suivi : après le début de la run, avant le premier point réel.
  const until = curve[legacyIndex + 1]?.at ?? legacy.at;
  const games = matches.filter(
    (match) => !match.remake && match.playedAt > start && match.playedAt < until,
  );

  type Member = {
    id: string;
    name: string;
    addedAt: number;
    lostAt?: number;
    reason?: LostChampion["reason"];
    penalty?: number;
    wins: number;
    shiny?: boolean;
  };
  const members: Member[] = [
    ...inventory.map((champion) => ({
      id: champion.id,
      name: champion.name,
      addedAt: champion.addedAt,
      wins: 0,
      shiny: champion.shiny,
    })),
    ...current.lost.map((champion) => ({
      id: champion.id,
      name: champion.name,
      addedAt: champion.addedAt ?? start,
      lostAt: champion.lostAt,
      reason: champion.reason,
      penalty: champion.penalty,
      wins: 0,
      shiny: champion.shiny,
    })),
  ];
  const presentAt = (member: Member, at: number) =>
    member.addedAt <= at && (member.lostAt === undefined || at <= member.lostAt);

  const raw: ScorePoint[] = [];
  let running = 0;
  const push = (point: Omit<ScorePoint, "points">) => {
    running = Math.max(0, running + point.delta);
    raw.push({ ...point, points: running, reconstructed: true });
  };
  // Retraits manuels, sans partie : un point à leur date.
  const manual = members.filter(
    (member) => member.reason === "removed" && member.lostAt! > start && member.lostAt! < until,
  );
  const events: { at: number; match?: MatchSummary; member?: Member }[] = [
    ...games.map((match) => ({ at: match.playedAt, match })),
    ...manual.map((member) => ({ at: member.lostAt!, member })),
  ].sort((a, b) => a.at - b.at);

  for (const event of events) {
    if (event.member) {
      const member = event.member;
      push({
        at: event.at,
        delta: -(member.penalty ?? penaltyOf(member)),
        label: `${member.name} retiré de l'équipe`,
      });
      continue;
    }
    const match = event.match!;
    const team = members.filter((member) => presentAt(member, match.playedAt));
    const played = team.find((member) => normalize(member.id) === normalize(match.championName));
    const substitute = !played && substituteIds.has(match.id) && team.length > 0;
    if (!played && !substitute) continue;
    // Partis à la fin de cette partie (défaite, ennui, épuisement).
    const leaving = team.filter(
      (member) => member.lostAt === match.playedAt && member.reason !== "removed",
    );
    const valueOf = (member: Member) => member.penalty ?? penaltyOf(member);
    if (played && played.reason === "exhausted" && played.lostAt === match.playedAt) {
      push({
        at: match.playedAt,
        delta: -valueOf(played),
        champion: played.name,
        result: "exhausted",
      });
      continue;
    }
    let delta = 0;
    if (match.win) {
      delta += WIN_POINTS;
      if (played) {
        delta += levelUpPoints(levelOf(played));
        played.wins += 1;
      }
    } else {
      delta -= LOSS_POINTS;
    }
    // Un autre champion a été sacrifié à sa place : le champion joué est resté.
    const spared = leaving.some((member) => member.reason === "sacrificed");
    const defeated = !match.win && played && !spared ? [played] : [];
    const out = [...new Set([...defeated, ...leaving])];
    for (const member of out) delta -= valueOf(member);
    if (match.win && !substitute) {
      const remaining = team.filter((member) => !out.includes(member));
      delta += teamBonusPoints(remaining.filter((member) => levelOf(member) >= 2).length);
    }
    push({
      at: match.playedAt,
      delta,
      champion: played?.name ?? match.championName,
      result: match.win ? "win" : "loss",
      ...(substitute ? { substitute: true } : {}),
    });
  }
  if (!raw.length) return null;

  // Recalage : on garde la forme de la courbe, mais elle doit finir sur le score réellement acquis.
  const target = legacy.points;
  const end = raw[raw.length - 1].points;
  const scale = end > 0 ? target / end : 1;
  let previous = 0;
  const fitted = raw.map((point, index) => {
    const points =
      index === raw.length - 1
        ? target
        : end > 0
          ? Math.max(0, Math.round(point.points * scale))
          : Math.round((target * (index + 1)) / raw.length);
    const fittedPoint = { ...point, points, delta: points - previous };
    previous = points;
    return fittedPoint;
  });
  return [...curve.slice(0, legacyIndex), ...fitted, ...curve.slice(legacyIndex + 1)];
}

function historyErrorMessage(error: unknown) {
  const code = error instanceof HistoryError ? error.code : "upstream_error";
  switch (code) {
    case "not_configured":
      return "L'historique n'est pas encore branché : renseigne RIOT_PROXY_URL en haut du fichier.";
    case "not_found":
      return "Riot ID introuvable. Vérifie le pseudo, le tag et le serveur.";
    case "bad_request":
      return "Riot ID invalide. Le format attendu est Pseudo#TAG.";
    case "rate_limited": {
      const seconds = error instanceof HistoryError ? error.retryAfter : undefined;
      return `Trop de requêtes vers Riot, réessaie dans ${seconds ?? 10} secondes.`;
    }
    case "worker_outdated":
      return "Le Worker Riot n'est pas à jour : redéploie-le (npx wrangler deploy) pour reconstituer la courbe.";
    case "server_not_configured":
      return "Le secret RIOT_API_KEY n'est pas configuré côté serveur.";
    case "forbidden_origin":
      return "Ce site n'est pas autorisé à utiliser le proxy (variable ALLOWED_ORIGIN du Worker).";
    case "invalid_key":
      return "La clé Riot du serveur est invalide ou expirée. Il faut la renouveler.";
    case "network":
      return "Impossible de joindre le serveur. Vérifie ta connexion et l'adresse du proxy.";
    default:
      return "Riot ne répond pas correctement pour le moment. Réessaie dans un instant.";
  }
}

function formatAgo(timestamp: number) {
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "à l'instant";
  const formatter = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });
  if (abs < 3600) return formatter.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return formatter.format(Math.round(seconds / 3600), "hour");
  if (abs < 30 * 86400) return formatter.format(Math.round(seconds / 86400), "day");
  return new Date(timestamp).toLocaleDateString("fr-FR");
}

const formatDuration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function MatchHistory({
  catalog,
  team,
  onFillWheel,
}: {
  catalog: Champion[];
  team: InventoryChampion[];
  // Remplit la roue avec les stats d'une partie (secours si la roue ne s'est pas mise à jour).
  onFillWheel: (match: MatchSummary) => void;
}) {
  // Le Riot ID se saisit dans la barre du haut ; la synchronisation y enregistre les parties.
  const [{ riotId, result, fetchedAt }] = useState(loadStoredHistory);
  // Parties dont les détails sont déployés.
  const [openMatches, setOpenMatches] = useState<Set<string>>(() => new Set());
  // Victoire dont on propose de reprendre la roue (popup de confirmation ouverte).
  const [wheelMatch, setWheelMatch] = useState<MatchSummary | null>(null);
  const toggleMatch = (id: string) =>
    setOpenMatches((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Le nom Riot (ex. « FiddleSticks ») peut différer de l'identifiant Data Dragon : on réconcilie.
  function championInfo(championName: string) {
    const key = normalize(championName);
    const champion = catalog.find((item) => normalize(item.id) === key);
    return { id: champion?.id ?? championName, name: champion?.name ?? championName };
  }

  const played = (result?.matches ?? []).filter((match) => !match.remake);
  const wins = played.filter((match) => match.win).length;
  const totals = played.reduce(
    (sum, match) => ({
      kills: sum.kills + match.kills,
      deaths: sum.deaths + match.deaths,
      assists: sum.assists + match.assists,
    }),
    { kills: 0, deaths: 0, assists: 0 },
  );
  const averageKda = played.length
    ? (totals.kills + totals.assists) / Math.max(totals.deaths, 1)
    : 0;
  const topChampions = Object.values(
    played.reduce<Record<string, { name: string; games: number; wins: number }>>((acc, match) => {
      const entry = acc[match.championName] ?? { name: match.championName, games: 0, wins: 0 };
      entry.games += 1;
      if (match.win) entry.wins += 1;
      acc[match.championName] = entry;
      return acc;
    }, {}),
  )
    .sort((first, second) => second.games - first.games || second.wins - first.wins)
    .slice(0, 3);

  return (
    <section className="history-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="history" size={16} />
            HISTORIQUE
          </div>
          <h1>Tes dernières parties</h1>
          <p>
            Tes dernières parties normales, flex ou solo/duo (sur tes 20 dernières games). Saisis
            ton Riot ID dans la barre du haut puis clique sur « Synchroniser » pour les actualiser.
          </p>
        </div>
      </header>

      {!result && (
        <p className="history-meta">
          {riotId.trim()
            ? "Clique sur « Synchroniser » dans la barre du haut pour charger tes parties."
            : "Renseigne ton Riot ID dans la barre du haut pour commencer."}
        </p>
      )}
      {result && fetchedAt && (
        <p className="history-meta">
          {result.gameName}#{result.tagLine} · mis à jour {formatAgo(fetchedAt)}
        </p>
      )}

      {result && result.matches.length === 0 && (
        <p className="history-meta">Aucune partie récente trouvée pour ce compte.</p>
      )}

      {result && result.matches.length > 0 && (
        <>
          <div className="history-summary">
            <div>
              <span>Parties</span>
              <strong>{played.length}</strong>
            </div>
            <div>
              <span>Taux de victoire</span>
              <strong>{played.length ? formatPercent((wins / played.length) * 100) : "–"}</strong>
            </div>
            <div>
              <span>KDA moyen</span>
              <strong>{played.length ? averageKda.toFixed(2) : "–"}</strong>
            </div>
          </div>

          {topChampions.length > 0 && (
            <div className="history-top">
              <span>Les plus joués</span>
              {topChampions.map((entry) => {
                const info = championInfo(entry.name);
                return (
                  <div className="history-chip" key={entry.name}>
                    <img src={imageUrl(info.id)} alt="" loading="lazy" />
                    {info.name}
                    <em>
                      {entry.games} · {Math.round((entry.wins / entry.games) * 100)} %
                    </em>
                  </div>
                );
              })}
            </div>
          )}

          <ul className="history-list">
            {result.matches.map((match) => {
              const info = championInfo(match.championName);
              const outcome = match.remake ? "remake" : match.win ? "win" : "loss";
              const ratio =
                match.deaths === 0
                  ? "Parfait"
                  : `${((match.kills + match.assists) / match.deaths).toFixed(2)} KDA`;
              const csPerMinute = match.durationSec ? match.cs / (match.durationSec / 60) : 0;
              const details = [
                queueLabels[match.queueId] ?? match.gameMode,
                positionLabels[match.position],
                formatDuration(match.durationSec),
              ].filter(Boolean);
              const hasVictims = Boolean(match.victims && match.victims.length > 0);
              const hasRatings = !match.remake && Boolean(match.rating?.players?.length);
              const expandable = hasVictims || hasRatings;
              const open = expandable && openMatches.has(match.id);
              const detailsId = `match-details-${match.id}`;

              return (
                <li key={match.id} className={`history-row ${outcome}${open ? " open" : ""}`}>
                  <div
                    className={`history-row-head${expandable ? " expandable" : ""}`}
                    {...(expandable
                      ? {
                          role: "button",
                          tabIndex: 0,
                          "aria-expanded": open,
                          "aria-controls": detailsId,
                          title: open ? "Masquer les détails" : "Voir les détails de la partie",
                          onClick: () => toggleMatch(match.id),
                          onKeyDown: (event: React.KeyboardEvent) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              toggleMatch(match.id);
                            }
                          },
                        }
                      : {})}
                  >
                    <img className="history-icon" src={imageUrl(info.id)} alt="" loading="lazy" />
                    <div className="history-main">
                      <strong>
                        {info.name}
                        {match.rating?.badge && !match.remake && (
                          <b
                            className={`rating-badge ${match.rating.badge.toLowerCase()}`}
                            title={
                              match.rating.badge === "MVP"
                                ? "Meilleur joueur de l'équipe gagnante"
                                : "Meilleur joueur de l'équipe perdante"
                            }
                          >
                            {match.rating.badge}
                          </b>
                        )}
                      </strong>
                      <span>{details.join(" · ")}</span>
                      {match.rating && !match.remake && (
                        <em
                          className="rating-line"
                          title={
                            match.rating.mvp
                              ? `Meilleur de la partie : ${championInfo(match.rating.mvp.champion).name} (${ratingOutOf100(match.rating.mvp.score, match.rating.scale)}/100)`
                              : undefined
                          }
                        >
                          Note {ratingOutOf100(match.rating.score, match.rating.scale)}/100 · {match.rating.rank}
                          {match.rating.rank === 1 ? "er" : "e"} sur 10
                          {match.rating.bribe ? ` · 💰 dont +${match.rating.bribe} achetés` : ""}
                        </em>
                      )}
                    </div>
                    <div className="history-kda">
                      <strong>
                        {match.kills} / {match.deaths} / {match.assists}
                      </strong>
                      <span>{ratio}</span>
                    </div>
                    <div className="history-cs">
                      <strong>{match.cs} CS</strong>
                      <span>{csPerMinute.toFixed(1)} / min</span>
                    </div>
                    <div className="history-result">
                      <strong>{match.remake ? "Remake" : match.win ? "Victoire" : "Défaite"}</strong>
                      <span>{formatAgo(match.playedAt)}</span>
                      {!match.remake && (
                        <button
                          className="history-wheel-button"
                          disabled={!hasVictims}
                          title={
                            hasVictims
                              ? `Remplace la roue actuelle par celle de cette ${match.win ? "victoire" : "défaite"}`
                              : "Détail des kills indisponible pour cette partie"
                          }
                          onClick={(event) => {
                            // Le clic ne doit pas déplier la ligne.
                            event.stopPropagation();
                            setWheelMatch(match);
                          }}
                          onKeyDown={(event) => event.stopPropagation()}
                        >
                          <Icon name="wheel" size={13} />
                          Remplir la roue
                        </button>
                      )}
                    </div>
                    {expandable ? <i className="history-chevron" aria-hidden="true" /> : <i />}
                  </div>
                  {open && (
                    <div className="history-details" id={detailsId}>
                      {match.victims && match.victims.length > 0 && (
                        <ul className="history-kills" aria-label="Adversaires tués">
                          {match.victims.map((kill) => {
                            const victim = championInfo(kill.champion);
                            return (
                              <li
                                key={kill.champion}
                                title={`${victim.name} : ${kill.count} kill(s), ${kill.assists ?? 0} assist(s)`}
                              >
                                <img src={imageUrl(victim.id)} alt="" loading="lazy" />
                                {victim.name}
                                <b>
                                  {kill.count > 0 ? `×${kill.count}` : ""}
                                  {kill.assists ? ` +${kill.assists} assist` : ""}
                                </b>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {!match.remake && <MatchRatings match={match} championInfo={championInfo} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {wheelMatch && (
        <FillWheelDialog
          match={wheelMatch}
          catalog={catalog}
          team={team}
          onConfirm={() => {
            onFillWheel(wheelMatch);
            setWheelMatch(null);
          }}
          onClose={() => setWheelMatch(null)}
        />
      )}
    </section>
  );
}

const RUN_LOG_STORAGE_KEY = "rift-vault-run-log";

// ---------- Journal ----------
// Tout ce qui se passe dans le jeu, du plus récent au plus ancien : parties terminées, champions
// capturés ou perdus, objets trouvés, activés, utilisés, achetés ou vendus, passages du marchand,
// débuts et fins de run. Gardé d'une run à l'autre (les JOURNAL_MAX derniers événements).
const JOURNAL_STORAGE_KEY = "rift-vault-journal";
const JOURNAL_MAX = 1000;

type JournalKind =
  | "game-win"
  | "game-loss"
  | "level"
  | "capture"
  | "departed"
  | "removed"
  | "exhausted"
  | "rested"
  | "streak"
  | "wheel"
  | "drop"
  | "activate"
  | "use"
  | "consumed"
  | "buy"
  | "sell"
  | "merchant"
  | "run-start"
  | "run-end";

type JournalEntry = {
  id: string;
  at: number; // moment de l'événement (fin de partie pour ce qui en découle)
  kind: JournalKind;
  text: string;
  detail?: string;
  item?: string; // objet concerné (image)
  champion?: string; // champion concerné (image)
  run?: number; // run en cours au moment de l'événement
};

// Ce que fournit l'appelant : l'identifiant, la date et la run sont complétés.
type JournalInput = Omit<JournalEntry, "id" | "at" | "run"> & { at?: number; run?: number };

function loadJournal(): JournalEntry[] {
  try {
    const saved = cloudStorage.getItem(JOURNAL_STORAGE_KEY);
    const parsed = saved ? (JSON.parse(saved) as JournalEntry[]) : [];
    return Array.isArray(parsed)
      ? parsed.filter((entry) => entry && typeof entry.at === "number" && typeof entry.text === "string")
      : [];
  } catch {
    return [];
  }
}

type LostChampion = Champion & {
  quantity: number;
  lostAt: number;
  // Absents des pertes enregistrées avant l'arrivée des niveaux.
  level?: number;
  games?: number;
  wins?: number;
  reason?: "removed" | "fled" | "defeat" | "overexposed" | "exhausted" | "trinket" | "sacrificed";
  penalty?: number; // points perdus avec ce champion
  addedAt?: number; // arrivée dans l'équipe ; absent des pertes plus anciennes (timeline du dashboard)
  shiny?: boolean;
  nickname?: string;
};

function toLost(
  champion: InventoryChampion,
  lostAt: number,
  reason: "removed" | "fled" | "defeat" | "overexposed" | "exhausted" | "trinket" | "sacrificed",
): LostChampion {
  return {
    id: champion.id,
    name: champion.name,
    title: champion.title,
    color: champion.color,
    quantity: champion.quantity,
    lostAt,
    level: levelOf(champion),
    games: champion.games,
    wins: champion.wins,
    reason,
    penalty: penaltyOf(champion),
    addedAt: champion.addedAt,
    ...(champion.shiny ? { shiny: true } : {}),
    ...(champion.nickname ? { nickname: champion.nickname } : {}),
  };
}
type CurrentRun = {
  startedAt: number | null;
  starter: Champion | null;
  lost: LostChampion[];
  points: number;
  games: number; // parties comptabilisées dans la run
  winStreak: number; // victoires d'affilée (parties comptabilisées), remis à 0 par une défaite
  // Tirage gagné par STREAK_FOR_REWARD victoires d'affilée, pas encore utilisé. Il reste acquis
  // même si une défaite remet la série à 0 avant le tirage.
  streakReward: boolean;
  // Paliers de POINTS_MILESTONE atteints pour la première fois, avec leur date (timeline du
  // dashboard). Absent des runs commencées avant cette fonctionnalité.
  milestones?: Milestone[];
  // Dernière chance : le dernier champion a été perdu sur une défaite, mais la roue de cette
  // défaite peut encore capturer un champion. La run ne se termine que si la roue échoue.
  lastChance?: boolean;
  // Score après chaque partie (graphique du dashboard). Absent des runs commencées avant cette
  // fonctionnalité : le premier point reprend alors le score déjà acquis (legacy).
  curve?: ScorePoint[];
  // Sac d'objets de la run (absent tant qu'aucun n'a été trouvé).
  items?: ItemBag;
  // Ball activée pour la prochaine partie (déjà retirée du sac), avec sa date d'activation.
  activeBall?: { item: string; at: number };
  // Potion shiny activée pour le prochain champion obtenu (déjà retirée du sac).
  activeShiny?: { item: string; at: number };
  // Pot-de-vin (objet MVP) activé pour la prochaine partie (déjà retiré du sac).
  activeBribe?: { item: string; at: number };
  // Répulsif (Spray n' Pray) activé pour la prochaine partie (déjà retiré du sac).
  activeRepel?: { item: string; at: number };
  // Aspirateur (Dyson) activé : parties comptées qu'il lui reste.
  activeLoot?: { item: string; at: number; left: number };
  // Moula (pièces d'or) du joueur.
  moula?: number;
  // Parties comptées depuis le dernier passage du marchand, et le marchand présent (s'il y en a un).
  merchantGames?: number;
  merchant?: Merchant;
  // Passages du marchand pendant cette run : date de la partie qui l'a fait venir (graphique).
  merchantVisits?: number[];
  // Ordre des objets dans le sac, rangé par glisser-déposer (absent : ordre du catalogue).
  itemOrder?: string[];
  // Parties qui ont déjà donné leur objet (les plus récentes) : une partie ne donne jamais
  // qu'un objet, même recomptée par une autre synchro.
  droppedMatches?: string[];
};
type Milestone = { points: number; at: number };
// Variation de points d'une partie (ou d'un retrait manuel, sans `game`).
type ScoreStep = {
  at: number;
  delta: number;
  game?: { champion: string; win: boolean; substitute?: boolean; exhausted?: boolean };
  label?: string;
};
type ScorePoint = {
  at: number;
  points: number; // score de la run après ce point
  delta: number;
  champion?: string;
  result?: "win" | "loss" | "exhausted";
  substitute?: boolean;
  label?: string; // point hors partie (retrait manuel…)
  legacy?: boolean; // score acquis avant le suivi partie par partie
  reconstructed?: boolean; // retrouvé après coup depuis l'historique Riot (score approximatif)
};

function addCurvePoints(current: CurrentRun, steps: ScoreStep[]): ScorePoint[] {
  let running = current.points ?? 0;
  const known: ScorePoint[] =
    current.curve ??
    (running > 0 || (current.games ?? 0) > 0
      ? [{ at: steps[0]?.at ?? Date.now(), points: running, delta: 0, legacy: true }]
      : []);
  const added = steps.map((step): ScorePoint => {
    running = Math.max(0, running + step.delta);
    return {
      at: step.at,
      points: running,
      delta: step.delta,
      ...(step.game
        ? {
            champion: step.game.champion,
            result: step.game.exhausted ? "exhausted" : step.game.win ? "win" : "loss",
            ...(step.game.substitute ? { substitute: true } : {}),
          }
        : { label: step.label ?? "Ajustement" }),
    };
  });
  return [...known, ...added];
}
const POINTS_MILESTONE = 100;

// Ajoute les paliers franchis pour la première fois. `steps` : variation de points partie par
// partie. Les paliers d'une run sans historique, déjà dépassés, ne sont pas datés après coup.
function addMilestones(
  current: CurrentRun,
  steps: ScoreStep[],
): Milestone[] {
  const known = current.milestones;
  let reached = known
    ? Math.max(0, ...known.map((milestone) => milestone.points))
    : Math.floor((current.points ?? 0) / POINTS_MILESTONE) * POINTS_MILESTONE;
  const added: Milestone[] = [];
  let running = current.points ?? 0;
  for (const step of steps) {
    running = Math.max(0, running + step.delta);
    while (running >= reached + POINTS_MILESTONE) {
      reached += POINTS_MILESTONE;
      added.push({ points: reached, at: step.at });
    }
  }
  return [...(known ?? []), ...added];
}
type RunRecord = {
  number: number;
  startedAt: number | null;
  endedAt: number;
  starter: Champion | null;
  lost: LostChampion[];
  points?: number; // absent pour les runs terminées avant l'arrivée des points
  games?: number; // idem pour le nombre de parties
};
type RunLog = { current: CurrentRun; history: RunRecord[] };

const emptyCurrentRun = (): CurrentRun => ({
  startedAt: null,
  starter: null,
  lost: [],
  points: 0,
  games: 0,
  winStreak: 0,
  streakReward: false,
  milestones: [],
  curve: [],
});

// Sac d'objets : il suit le joueur d'une run à l'autre, comme le LoLdex. Les objets activés (ball,
// potion shiny) restent actifs eux aussi.
const keepBag = (current: CurrentRun): Partial<CurrentRun> => ({
  items: current.items,
  activeBall: current.activeBall,
  activeShiny: current.activeShiny,
  activeBribe: current.activeBribe,
  activeRepel: current.activeRepel,
  activeLoot: current.activeLoot,
  moula: current.moula,
  merchantGames: current.merchantGames,
  merchant: current.merchant,
  itemOrder: current.itemOrder,
  droppedMatches: current.droppedMatches,
});

// Nombre de parties retenues dans droppedMatches (bien plus qu'une synchro n'en récupère).
const DROPPED_MATCHES_KEPT = 200;


// Run commencée avant le suivi partie par partie : le chargement lui donnait une courbe et des
// paliers vides (valeurs d'une run neuve), si bien que le score déjà acquis n'était plus reconnu.
// On remet le point « legacy » en tête de courbe, et on retire les paliers datés à tort après
// coup (déjà dépassés avant le suivi), que la reconstitution saura dater.
function repairLegacyRun(current: CurrentRun): CurrentRun {
  const curve = current.curve ?? [];
  if (curve.some((point) => point.legacy)) return current;
  const first = curve[0];
  // Score avant le premier point enregistré : non nul, il a été acquis avant le suivi.
  const before = first ? first.points - first.delta : (current.points ?? 0);
  if (before <= 0 || (first && first.points <= 0)) return current;
  const legacyAt = first ? first.at - 1 : Date.now();
  const milestones = (current.milestones ?? []).filter(
    (milestone) => !(milestone.points <= before && milestone.at >= legacyAt),
  );
  return {
    ...current,
    curve: [{ at: legacyAt, points: before, delta: 0, legacy: true }, ...curve],
    // Liste vide : absente, pour que les paliers déjà dépassés ne soient pas redatés plus tard.
    milestones: milestones.length ? milestones : undefined,
  };
}

function loadRunLog(): RunLog {
  const empty = { current: emptyCurrentRun(), history: [] };
  try {
    const saved = cloudStorage.getItem(RUN_LOG_STORAGE_KEY);
    if (!saved) return empty;
    const parsed = JSON.parse(saved);
    return {
      current: repairLegacyRun({ ...emptyCurrentRun(), ...(parsed.current ?? {}) }),
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return empty;
  }
}

const formatDateTime = (timestamp: number) =>
  new Date(timestamp).toLocaleString("fr-FR", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function formatSpan(milliseconds: number) {
  const minutes = Math.round(milliseconds / 60000);
  if (minutes < 1) return "moins d'une minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${String(minutes % 60).padStart(2, "0")}`;
  return `${Math.floor(hours / 24)} j ${hours % 24} h`;
}

function LostList({ lost, finished }: { lost: LostChampion[]; finished: boolean }) {
  if (!lost.length) return <p className="runlog-empty">Aucun champion perdu pour l'instant.</p>;
  return (
    <ol className="runlog-lost">
      {lost.map((champion, index) => (
        <li key={`${champion.id}-${champion.lostAt}-${index}`}>
          <span className="runlog-order">{index + 1}</span>
          <img src={imageUrl(champion.id)} alt="" loading="lazy" />
          <div>
            <strong>
              {displayName(champion)}
              {champion.quantity > 1 && <small> ×{champion.quantity}</small>}
            </strong>
            <span>
              {[
                champion.level ? `Niv. ${champion.level}` : null,
                champion.games ? `${champion.games} partie${champion.games > 1 ? "s" : ""}` : null,
                champion.penalty ? `${signed(-champion.penalty)} pts` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          <em>
            {champion.reason === "fled" ? "S'est enfui · " : ""}
            {champion.reason === "overexposed" ? "Fatigué · " : ""}
            {champion.reason === "exhausted" ? "Mort d'épuisement · " : ""}
            {champion.reason === "trinket" ? "Perdu par son trinket · " : ""}
            {champion.reason === "defeat" ? "Défaite · " : ""}
            {champion.reason === "sacrificed" ? "Sacrifié · " : ""}
            {finished && index === lost.length - 1 ? "Dernier champion · " : ""}
            {formatDateTime(champion.lostAt)}
          </em>
        </li>
      ))}
    </ol>
  );
}

// ---------- Hall of fame ----------
// Records calculés sur toutes les runs (terminées et en cours) à partir des données déjà enregistrées :
// champions perdus de chaque run et équipe actuelle.
type HallOfFameEntry = {
  key: string;
  label: string;
  champion?: { id: string; name: string };
  value: string;
  detail: string;
};

// Passage d'un champion dans une équipe : de son arrivée à son départ (ou jusqu'à maintenant).
type ChampionStint = {
  champion: Champion;
  run: number;
  level: number;
  games: number;
  wins: number;
  lost: boolean;
  reason?: LostChampion["reason"];
};

function computeHallOfFame(
  log: RunLog,
  inventory: InventoryChampion[],
  runNumber: number,
  runStarted: boolean,
): HallOfFameEntry[] {
  const { history, current } = log;
  const stints: ChampionStint[] = [
    ...history.flatMap((record) =>
      record.lost.map((item) => ({
        champion: item,
        run: record.number,
        level: item.level ?? 1,
        games: item.games ?? 0,
        wins: item.wins ?? 0,
        lost: true,
        reason: item.reason,
      })),
    ),
    ...(runStarted
      ? [
          ...current.lost.map((item) => ({
            champion: item as Champion,
            run: runNumber,
            level: item.level ?? 1,
            games: item.games ?? 0,
            wins: item.wins ?? 0,
            lost: true,
            reason: item.reason,
          })),
          ...inventory.map((item) => ({
            champion: item as Champion,
            run: runNumber,
            level: levelOf(item),
            games: item.games,
            wins: item.wins,
            lost: false,
          })),
        ]
      : []),
  ];

  // Totaux par champion, toutes runs confondues.
  const byChampion = new Map<
    string,
    { champion: Champion; games: number; runs: Set<number> }
  >();
  for (const stint of stints) {
    const totals = byChampion.get(stint.champion.id) ?? {
      champion: stint.champion,
      games: 0,
      runs: new Set<number>(),
    };
    totals.games += stint.games;
    totals.runs.add(stint.run);
    byChampion.set(stint.champion.id, totals);
  }
  const champions = [...byChampion.values()];
  const best = <T,>(items: T[], score: (item: T) => number) =>
    items.reduce<T | null>(
      (top, item) => (score(item) > 0 && (!top || score(item) > score(top)) ? item : top),
      null,
    );
  const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;
  const runLabel = (run: number) =>
    runStarted && run === runNumber ? `Run ${run} (en cours)` : `Run ${run}`;
  const entries: HallOfFameEntry[] = [];

  const mostPlayed = best(champions, (item) => item.games);
  if (mostPlayed) {
    entries.push({
      key: "most-played",
      label: "Champion le plus joué",
      champion: mostPlayed.champion,
      value: mostPlayed.champion.name,
      detail: `${plural(mostPlayed.games, "partie")} · ${plural(mostPlayed.runs.size, "run")}`,
    });
  }

  const topLevel = best(stints, (stint) => stint.level);
  if (topLevel) {
    entries.push({
      key: "top-level",
      label: "Niveau max atteint",
      champion: topLevel.champion,
      value: `Niv. ${topLevel.level}`,
      detail: `${topLevel.champion.name} · ${runLabel(topLevel.run)}`,
    });
  }

  // Runs (terminées + en cours) pour les records de score et de durée.
  const runs = [
    ...history.map((record) => ({
      number: record.number,
      points: record.points ?? 0,
      games: record.games ?? 0,
      span: record.startedAt ? record.endedAt - record.startedAt : 0,
    })),
    ...(runStarted
      ? [
          {
            number: runNumber,
            points: current.points ?? 0,
            games: current.games ?? 0,
            span: current.startedAt ? Date.now() - current.startedAt : 0,
          },
        ]
      : []),
  ];

  const bestRun = best(runs, (run) => run.points);
  if (bestRun) {
    entries.push({
      key: "best-run",
      label: "Meilleure run",
      value: formatPoints(bestRun.points),
      detail: `${runLabel(bestRun.number)} · ${plural(bestRun.games, "partie")}`,
    });
  }

  const longestRun = best(runs, (run) => run.games);
  if (longestRun) {
    entries.push({
      key: "longest-run",
      label: "Run la plus longue",
      value: plural(longestRun.games, "partie"),
      detail: `${runLabel(longestRun.number)}${longestRun.span ? ` · ${formatSpan(longestRun.span)}` : ""}`,
    });
  }

  if (champions.length) {
    entries.push({
      key: "roster",
      label: "Champions recrutés",
      value: String(champions.length),
      detail: `${plural(stints.length, "passage")} dans une équipe`,
    });
  }

  return entries;
}

function HallOfFame({ entries }: { entries: HallOfFameEntry[] }) {
  return (
    <section className="hall-of-fame" aria-labelledby="hall-of-fame-title">
      <div className="eyebrow">
        <Icon name="trophy" size={16} />
        RECORDS
      </div>
      <h2 id="hall-of-fame-title">Hall of fame</h2>
      {entries.length === 0 ? (
        <p className="runlog-empty">
          Les records apparaîtront après tes premières parties avec un champion de ton équipe.
        </p>
      ) : (
        <ul className="hof-grid">
          {entries.map((entry) => (
            <li key={entry.key} className={entry.champion ? "with-champion" : undefined}>
              {entry.champion && (
                <img src={imageUrl(entry.champion.id)} alt="" loading="lazy" />
              )}
              <div>
                <span>{entry.label}</span>
                <strong>{entry.value}</strong>
                <em>{entry.detail}</em>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------- Dashboard ----------
// Vue d'ensemble de la run en cours : chiffres clés, timeline des captures et pertes, équipe,
// classement et dernières parties.

type TimelineEvent = {
  at: number;
  kind: "start" | "capture" | "loss";
  champion: Champion;
  detail: string;
  reason?: string; // perte : raison seule, sans niveau ni points
};

const lossReasonLabel: Record<string, string> = {
  defeat: "Perdu sur une défaite",
  fled: "S'est enfui (ennui)",
  overexposed: "Supprimé (fatigue)",
  exhausted: "Mort d'épuisement",
  removed: "Retiré de l'équipe",
  trinket: "Perdu par son trinket",
  sacrificed: "Sacrifié à la place d'un autre",
};

function buildTimeline(current: CurrentRun, inventory: InventoryChampion[]): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const starterId = current.starter?.id;
  if (current.startedAt && current.starter) {
    events.push({
      at: current.startedAt,
      kind: "start",
      champion: current.starter,
      detail: "Starter · début de la run",
    });
  }
  // Le starter arrive en même temps que la run : on ne le compte pas deux fois.
  const isStarter = (id: string, addedAt?: number) =>
    id === starterId &&
    addedAt !== undefined &&
    current.startedAt !== null &&
    Math.abs(addedAt - current.startedAt) < 60_000;
  for (const champion of inventory) {
    if (isStarter(champion.id, champion.addedAt)) continue;
    if (current.startedAt && champion.addedAt < current.startedAt) continue;
    events.push({
      at: champion.addedAt,
      kind: "capture",
      champion,
      detail: champion.quantity > 1 ? `Capturé · ×${champion.quantity}` : "Capturé",
    });
  }
  for (const champion of current.lost) {
    // Pertes enregistrées depuis cette version : on connaît aussi la date de capture.
    if (champion.addedAt && !isStarter(champion.id, champion.addedAt)) {
      events.push({ at: champion.addedAt, kind: "capture", champion, detail: "Capturé" });
    }
    events.push({
      at: champion.lostAt,
      kind: "loss",
      champion,
      reason: lossReasonLabel[champion.reason ?? "removed"],
      detail: [
        lossReasonLabel[champion.reason ?? "removed"],
        champion.level ? `niv. ${champion.level}` : null,
        champion.penalty ? `${signed(-champion.penalty)} pts` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  return events.sort((first, second) => first.at - second.at);
}

// Graphique de la run : une partie par pas en abscisse, le score en ordonnée. Le fond change de
// teinte à chaque centaine de points (du blanc cassé au rouge foncé : la difficulté monte), les
// paliers de 100 sont tracés en pointillés et marqués d'un losange quand la courbe les franchit.
// Les portraits des arrivées sont posés au-dessus du point de la partie concernée, ceux des
// pertes en dessous (ou de l'autre côté quand la place manque). Molette pour zoomer.
const CHART_PAD_X = 30; // marge à chaque bout, en px
const CHART_PAD_TOP = 12;
const CHART_HEIGHT = 220; // hauteur de la zone tracée
const CHART_AXIS = 22; // numéros de partie, sous la courbe
const CHART_ICON = 26; // portrait d'une arrivée ou d'une perte, dans le graphique
const CHART_ICON_GAP = 3;
// Les portraits grossissent avec le zoom jusqu'à ×1,6 : en dessous de leur taille au survol
// (×CHART_ICON_HOVER), pour que le survol les agrandisse toujours.
const CHART_ICON_ZOOM_MAX = 1.6;
const CHART_ICON_HOVER = 3; // taille des portraits de la partie survolée : ×2 la taille de base
const CHART_TIP_DELAY = 600; // ms de survol immobile avant d'afficher le détail de la partie
const CHART_ICON_OFFSET = 9; // écart entre le point et le premier portrait
const CHART_MAX_STEP = 96;
const CHART_MIN_SPAN = 30; // zoom vertical maximal : 30 points sur toute la hauteur
const formatZoom = (zoom: number) =>
  zoom < 10 ? zoom.toFixed(1).replace(".0", "") : String(Math.round(zoom)); // écart maximal entre deux parties (zoom maximal), en px
const CHART_BANDS = ["#f4f1ea", "#f1e4d9", "#edd3c6", "#e4b5a6", "#d38b7a", "#b65a4b", "#8a2e26"];

type ChartPoint = {
  at: number;
  points: number;
  delta: number;
  kind: "start" | "legacy" | "win" | "loss" | "exhausted" | "other";
  title: string;
  game?: number; // numéro de la partie comptée
  substitute?: boolean;
  reconstructed?: boolean;
};

function buildChartPoints(startedAt: number | null, curve: ScorePoint[], score: number) {
  const points: ChartPoint[] = [
    {
      at: startedAt ?? curve[0]?.at ?? Date.now(),
      points: 0,
      delta: 0,
      kind: "start",
      title: "Début de la run",
    },
  ];
  let game = 0;
  for (const point of curve) {
    if (point.legacy) {
      points.push({ ...point, kind: "legacy", title: "Score avant le suivi partie par partie" });
    } else if (point.result === "win" || point.result === "loss") {
      game += 1;
      points.push({
        ...point,
        kind: point.result,
        game,
        title: `Partie ${game} · ${point.champion ?? "?"}`,
      });
    } else if (point.result === "exhausted") {
      points.push({ ...point, kind: "exhausted", title: `${point.champion ?? "?"} · partie non comptée` });
    } else {
      points.push({ ...point, kind: "other", title: point.label ?? "Ajustement" });
    }
  }
  // Run d'avant cette fonctionnalité, sans aucun point enregistré : on montre le score acquis.
  if (points.length === 1 && score > 0) {
    points.push({
      at: Date.now(),
      points: score,
      delta: score,
      kind: "legacy",
      title: "Score avant le suivi partie par partie",
    });
  }
  return points;
}

const chartResultLabel: Record<ChartPoint["kind"], string> = {
  start: "",
  legacy: "",
  win: "Victoire",
  loss: "Défaite",
  exhausted: "Mort d'épuisement",
  other: "",
};

function RunScoreChart({
  startedAt,
  curve,
  events,
  milestones,
  score,
  merchantVisits = [],
  nextMerchantIn,
  merchantHere = false,
}: {
  startedAt: number | null;
  curve: ScorePoint[];
  events: TimelineEvent[];
  milestones: Milestone[];
  score: number; // score actuel, affiché au bout de la courbe
  // Marchand : parties qui l'ont fait venir (dates), parties avant son prochain passage (repère
  // en pointillés au-delà de la dernière partie), et s'il est là en ce moment.
  merchantVisits?: number[];
  nextMerchantIn?: number;
  merchantHere?: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  // Partie dont le détail est affiché : celle survolée depuis CHART_TIP_DELAY ms.
  const [tip, setTip] = useState<number | null>(null);
  useEffect(() => {
    setTip(null);
    if (hover === null) return;
    const timer = window.setTimeout(() => setTip(hover), CHART_TIP_DELAY);
    return () => window.clearTimeout(timer);
  }, [hover]);
  // Bas de la vue verticale (en points), quand le zoom n'affiche qu'une partie de l'échelle.
  const [yLow, setYLow] = useState(0);
  const plot = useRef<SVGSVGElement>(null);
  // Identifiant utilisable dans url(#…) : sans les caractères spéciaux de useId.
  const clipId = `score-clip-${useId().replace(/[^\w-]/g, "")}`;
  const drag = useRef<{
    x: number;
    y: number;
    scroll: number;
    low: number;
    moved: boolean;
  } | null>(null);
  // Partie à garder sous le curseur (ou au centre) pendant un zoom : index et position à l'écran.
  const anchor = useRef<{ index: number; x: number } | null>(null);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  // Plein écran : popup à la taille de la page, le graphique prend toute la hauteur disponible.
  const body = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [bodyHeight, setBodyHeight] = useState(0);
  // Popup ouverte : Échap la ferme, la page derrière ne défile plus.
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [fullscreen]);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || !fullscreen) return;
    const observer = new ResizeObserver(() => setBodyHeight(element.clientHeight));
    observer.observe(element);
    setBodyHeight(element.clientHeight);
    return () => observer.disconnect();
  }, [fullscreen]);
  const chartHeight =
    fullscreen && bodyHeight
      ? Math.max(bodyHeight - CHART_PAD_TOP - CHART_AXIS, CHART_HEIGHT)
      : CHART_HEIGHT;

  const points = buildChartPoints(startedAt, curve, score);
  const last = points.length - 1;
  // Parties à venir montrées après la dernière : jusqu'au prochain passage du marchand.
  const ahead = !merchantHere && nextMerchantIn && last > 0 ? nextMerchantIn : 0;
  const baseStep = Math.max(width - 2 * CHART_PAD_X, 120) / Math.max(last + ahead, 1);
  const maxZoom = Math.max(1, CHART_MAX_STEP / baseStep);
  const step = baseStep * Math.min(zoom, maxZoom);
  const xOf = (index: number) => CHART_PAD_X + index * step;
  const indexOf = (x: number) => (x - CHART_PAD_X) / step;
  const contentWidth = Math.max(width, 2 * CHART_PAD_X + (last + ahead) * step);
  // Passages du marchand : rattachés à la partie qui l'a fait venir.
  const merchantAt = new Set(
    merchantVisits.flatMap((at) => {
      const index = points.findIndex((point, i) => i > 0 && point.at === at);
      return index > 0 ? [index] : [];
    }),
  );
  const merchantMarks = [
    ...[...merchantAt].map((index) => ({
      key: `merchant-${index}`,
      x: xOf(index),
      future: false,
      here: merchantHere && index === Math.max(...merchantAt),
    })),
    ...(ahead ? [{ key: "merchant-next", x: xOf(last + ahead), future: true, here: false }] : []),
  ];
  const merchantSrc = `${import.meta.env.BASE_URL}merchant.png`;

  // Ordonnée : de 0 à la centaine au-dessus du meilleur score.
  const top = Math.max(...points.map((point) => point.points), score);
  const yMax = (Math.floor(top / POINTS_MILESTONE) + 1) * POINTS_MILESTONE;
  const maxYZoom = Math.max(1, yMax / CHART_MIN_SPAN);
  // Un seul zoom pour les deux axes : ils grossissent ensemble, chacun jusqu'à sa propre limite.
  const zoomMax = Math.max(maxZoom, maxYZoom);
  const sharedZoom = Math.min(Math.max(zoom, 1), zoomMax);
  const effectiveYZoom = Math.min(sharedZoom, maxYZoom);
  const span = yMax / effectiveYZoom;
  const low = Math.min(Math.max(yLow, 0), yMax - span);
  const yOf = (value: number) => CHART_PAD_TOP + (1 - (value - low) / span) * chartHeight;
  const hundreds = Array.from({ length: yMax / POINTS_MILESTONE + 1 }, (_, i) => i * POINTS_MILESTONE);
  // Graduations de la vue : pas assez fin quand on zoome, assez large pour rester lisible.
  const tickStep = [5, 10, 25, 50, 100, 200, 500, 1000].find((size) => span / size <= 8) ?? 2000;
  const ticks = Array.from(
    { length: Math.floor((low + span) / tickStep) - Math.ceil(low / tickStep) + 1 },
    (_, i) => (Math.ceil(low / tickStep) + i) * tickStep,
  );
  const clampY = (y: number) => Math.min(Math.max(y, CHART_PAD_TOP), CHART_PAD_TOP + chartHeight);
  const plotHeight = CHART_PAD_TOP + chartHeight + CHART_AXIS;
  const totalHeight = plotHeight;

  // Arrivées et pertes rattachées à la partie qui les a provoquées (la dernière avant elles).
  const eventsAt = new Map<number, TimelineEvent[]>();
  for (const event of events) {
    let index = 0;
    if (event.kind !== "start") {
      for (let i = 1; i <= last; i += 1) if (points[i].at <= event.at) index = i;
    }
    eventsAt.set(index, [...(eventsAt.get(index) ?? []), event]);
  }
  // Losange sur la partie qui a franchi chaque palier.
  const reachedAt = new Map<number, number>();
  for (const milestone of milestones) {
    const index = points.findIndex(
      (point, i) => i > 0 && point.at >= milestone.at && point.points >= milestone.points,
    );
    if (index > 0) reachedAt.set(index, Math.max(reachedAt.get(index) ?? 0, milestone.points));
  }
  // Portraits : arrivées au-dessus du point, pertes en dessous. Si un côté manque de place (point
  // près d'un bord), sa pile passe de l'autre côté. Les points hors de la vue (zoom) n'en ont pas.
  const iconSize = Math.round(CHART_ICON * Math.min(Math.sqrt(sharedZoom), CHART_ICON_ZOOM_MAX));
  const marks = [...eventsAt].flatMap(([index, list]) => {
    const y = yOf(points[index].points);
    if (y < CHART_PAD_TOP - 1 || y > CHART_PAD_TOP + chartHeight + 1) return [];
    const arrivals = list.filter((event) => event.kind !== "loss");
    const losses = list.filter((event) => event.kind === "loss");
    // Survol : taille fixe, quel que soit le zoom.
    const size = index === hover ? CHART_ICON * CHART_ICON_HOVER : iconSize;
    const room = { above: y, below: CHART_PAD_TOP + chartHeight - y };
    const need = (count: number) => CHART_ICON_OFFSET + count * (size + CHART_ICON_GAP);
    const arrivalsAbove = !(need(arrivals.length) > room.above && room.below > room.above);
    const lossesAbove = need(losses.length) > room.below && room.above > room.below;
    const above = [...(arrivalsAbove ? arrivals : []), ...(lossesAbove ? losses : [])];
    const below = [...(arrivalsAbove ? [] : arrivals), ...(lossesAbove ? [] : losses)];
    const place = (event: TimelineEvent, order: number, up: boolean) => ({
      key: `${event.kind}-${event.champion.id}-${event.at}`,
      kind: event.kind,
      champion: event.champion,
      index,
      up,
      x: xOf(index),
      size,
      y: up
        ? y - CHART_ICON_OFFSET - (order + 1) * size - order * CHART_ICON_GAP
        : y + CHART_ICON_OFFSET + order * (size + CHART_ICON_GAP),
    });
    return [
      ...above.map((event, order) => place(event, order, true)),
      ...below.map((event, order) => place(event, order, false)),
    ];
  });
  // Numéros de partie : assez espacés pour rester lisibles.
  const gameEvery = [1, 2, 5, 10, 20, 50, 100].find((every) => every * step >= 34) ?? 200;

  const path = points
    .map((point, index) => `${index ? "L" : "M"}${xOf(index).toFixed(1)},${yOf(point.points).toFixed(1)}`)
    .join(" ");

  // Ouverture sur les parties les plus récentes.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !width || opened.current) return;
    opened.current = true;
    element.scrollLeft = element.scrollWidth;
  }, [width]);

  // Après un zoom, on replace la partie d'ancrage au même endroit de l'écran.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !anchor.current) return;
    element.scrollLeft = xOf(anchor.current.index) - anchor.current.x;
    anchor.current = null;
  });

  const effectiveZoom = Math.min(sharedZoom, maxZoom);
  // Zoom des deux axes autour du curseur (le centre par défaut) : la partie et la valeur de points
  // sous le curseur y restent.
  function zoomTo(next: number, screenX?: number, plotY = CHART_PAD_TOP + chartHeight / 2) {
    const element = viewport.current;
    const clamped = Math.min(Math.max(next, 1), zoomMax);
    if (!element || clamped === sharedZoom) return;
    const x = screenX ?? element.clientWidth / 2;
    if (Math.min(clamped, maxZoom) !== effectiveZoom) {
      anchor.current = { index: indexOf(element.scrollLeft + x), x };
    }
    const above = Math.min(Math.max((plotY - CHART_PAD_TOP) / chartHeight, 0), 1);
    const value = low + (1 - above) * span;
    const nextSpan = yMax / Math.min(clamped, maxYZoom);
    setYLow(Math.min(Math.max(value - (1 - above) * nextSpan, 0), yMax - nextSpan));
    setZoom(clamped);
  }
  function zoomBoth(factor: number, screenX?: number, plotY?: number) {
    zoomTo(sharedZoom * factor, screenX, plotY);
  }
  function resetZoom() {
    zoomTo(1);
    setYLow(0);
  }

  // Molette : zoom horizontal et vertical autour du curseur (pincement sur un pavé tactile aussi,
  // envoyé avec ctrlKey). Un défilement surtout horizontal (pavé tactile, Maj + molette) fait
  // simplement défiler le graphique.
  const wheelRef = useRef<(event: WheelEvent) => void>(() => {});
  wheelRef.current = (event: WheelEvent) => {
    const element = viewport.current;
    if (!element || Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
    const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0015));
    const rect = element.getBoundingClientRect();
    const plotRect = plot.current?.getBoundingClientRect();
    zoomBoth(factor, event.clientX - rect.left, plotRect ? event.clientY - plotRect.top : undefined);
  };
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => wheelRef.current(event);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !viewport.current) return;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      scroll: viewport.current.scrollLeft,
      low,
      moved: false,
    };
  }
  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const element = viewport.current;
    if (!element) return;
    if (!drag.current) {
      // Survol : la partie la plus proche du curseur.
      const rect = element.getBoundingClientRect();
      const index = Math.round(indexOf(event.clientX - rect.left + element.scrollLeft));
      setHover(Math.min(Math.max(index, 0), last));
      return;
    }
    const delta = event.clientX - drag.current.x;
    const deltaY = event.clientY - drag.current.y;
    if (!drag.current.moved && Math.abs(delta) < 4 && Math.abs(deltaY) < 4) return;
    if (!drag.current.moved) {
      drag.current.moved = true;
      setDragging(true);
      setHover(null);
      element.setPointerCapture(event.pointerId);
    }
    element.scrollLeft = drag.current.scroll - delta;
    // Zoomé verticalement : glisser vers le bas fait monter dans les points.
    if (effectiveYZoom > 1) {
      setYLow(
        Math.min(Math.max(drag.current.low + (deltaY * span) / chartHeight, 0), yMax - span),
      );
    }
  }
  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.moved) viewport.current?.releasePointerCapture(event.pointerId);
    drag.current = null;
    setDragging(false);
  }
  // Clavier : flèches pour passer d'une partie à l'autre.
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = Math.min(
      Math.max((hover ?? last) + (event.key === "ArrowRight" ? 1 : -1), 0),
      last,
    );
    setHover(next);
    const element = viewport.current;
    if (element) {
      const x = xOf(next);
      if (x < element.scrollLeft + 40 || x > element.scrollLeft + element.clientWidth - 40) {
        element.scrollLeft = x - element.clientWidth / 2;
      }
    }
  }

  const hovered = tip !== null && tip <= last ? points[tip] : null;
  const hoveredEvents = tip !== null ? (eventsAt.get(tip) ?? []) : [];
  const tipWidth = 210;
  // Détail à côté du point (à droite, ou à gauche s'il sort de la vue) : les portraits de la
  // partie sont empilés au-dessus et en dessous du point, l'infobulle ne les recouvre donc pas.
  const tipStyle = (() => {
    if (tip === null || !hovered) return {};
    const x = xOf(tip);
    const y = clampY(yOf(hovered.points));
    const hasMarks = marks.some((mark) => mark.index === tip);
    const offset = (hasMarks ? (CHART_ICON * CHART_ICON_HOVER) / 2 : 0) + 12;
    const element = viewport.current;
    const viewRight = element ? element.scrollLeft + element.clientWidth : contentWidth;
    const right = x + offset + tipWidth <= Math.min(viewRight, contentWidth) - 4;
    const left = right ? x + offset : Math.max(x - offset - tipWidth, 4);
    // Calée sur le point : vers le bas si le point est haut, vers le haut s'il est bas.
    const vertical =
      y > CHART_PAD_TOP + chartHeight / 2
        ? { bottom: Math.max(totalHeight - y - 12, CHART_AXIS) }
        : { top: Math.max(y - 12, 0) };
    return { left, width: tipWidth, ...vertical };
  })();

  return (
    <>
    {fullscreen && <div className="score-chart-backdrop" onClick={() => setFullscreen(false)} />}
    <div
      className={`score-chart ${fullscreen ? "fullscreen" : ""}`}
      {...(fullscreen ? { role: "dialog", "aria-modal": true, "aria-label": "Score de la run" } : {})}
    >
      <div className="timeline-tools">
        <span>Molette pour zoomer · glisser pour se déplacer · flèches pour parcourir</span>
        <button
          onClick={() => zoomBoth(1 / 1.6)}
          disabled={sharedZoom <= 1}
          aria-label="Dézoomer"
        >
          −
        </button>
        <b title="Zoom des parties et des points, ensemble">×{formatZoom(sharedZoom)}</b>
        <button
          onClick={() => zoomBoth(1.6)}
          disabled={sharedZoom >= zoomMax}
          aria-label="Zoomer"
        >
          +
        </button>
        <button
          className="timeline-fit"
          onClick={resetZoom}
          disabled={sharedZoom === 1}
        >
          Tout voir
        </button>
        <button
          className="timeline-fit"
          onClick={() => setFullscreen((open) => !open)}
          aria-pressed={fullscreen}
          title={fullscreen ? "Fermer (Échap)" : "Agrandir le graphique à la taille de la page"}
        >
          {fullscreen ? "Fermer" : "Plein écran"}
        </button>
      </div>
      <div className="score-chart-body" ref={body}>
        {/* Axe des points, fixe pendant le défilement. */}
        <div className="score-chart-yaxis" style={{ height: totalHeight }} aria-hidden="true">
          {ticks.map((value) => (
            <span
              key={value}
              className={milestones.some((m) => m.points === value) ? "reached" : ""}
              style={{ top: yOf(value) }}
            >
              {value}
            </span>
          ))}
        </div>
        <div
          className={`timeline-viewport score-chart-viewport ${dragging ? "dragging" : ""}`}
          ref={viewport}
          tabIndex={0}
          role="img"
          aria-label={`Score de la run partie par partie : ${points.filter((p) => p.game).length} parties, score actuel ${formatPoints(score)}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => setHover(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setHover(null)}
        >
          <div className="score-chart-content" style={{ width: contentWidth, height: totalHeight }}>
            <svg ref={plot} width={contentWidth} height={plotHeight} aria-hidden="true">
              <defs>
                <clipPath id={clipId}>
                  <rect x={0} y={CHART_PAD_TOP - 7} width={contentWidth} height={chartHeight + 14} />
                </clipPath>
              </defs>
              {/* Tout ce qui suit l'échelle des points est coupé aux bords de la vue. */}
              <g clipPath={`url(#${clipId})`}>
              {hundreds.slice(0, -1).map((value, level) => (
                <rect
                  key={`band-${value}`}
                  x={0}
                  y={yOf(value + POINTS_MILESTONE)}
                  width={contentWidth}
                  height={yOf(value) - yOf(value + POINTS_MILESTONE)}
                  fill={CHART_BANDS[Math.min(level, CHART_BANDS.length - 1)]}
                  className={`score-chart-band level-${Math.min(level, CHART_BANDS.length - 1)}`}
                />
              ))}
              {/* Paliers de 100 en pointillés, graduations plus fines (zoom) en trait léger. */}
              {[...new Set([...hundreds, ...ticks])].map((value) => (
                <line
                  key={`grid-${value}`}
                  x1={0}
                  x2={contentWidth}
                  y1={yOf(value)}
                  y2={yOf(value)}
                  className={
                    value === 0
                      ? "score-chart-baseline"
                      : value % POINTS_MILESTONE === 0
                        ? "score-chart-grid"
                        : "score-chart-subgrid"
                  }
                />
              ))}
              {hover !== null && (
                <line
                  x1={xOf(hover)}
                  x2={xOf(hover)}
                  y1={CHART_PAD_TOP}
                  y2={CHART_PAD_TOP + chartHeight}
                  className="score-chart-crosshair"
                />
              )}
              <path d={path} className="score-chart-line" />
              {points.map((point, index) => (
                <circle
                  key={`dot-${index}`}
                  cx={xOf(index)}
                  cy={yOf(point.points)}
                  r={hover === index ? 6 : step < 9 ? 2.5 : 4}
                  className={`score-chart-dot ${point.kind}`}
                />
              ))}
              {[...reachedAt].map(([index, value]) => (
                <rect
                  key={`milestone-${value}`}
                  x={xOf(index) - 5}
                  y={yOf(value) - 5}
                  width={10}
                  height={10}
                  transform={`rotate(45 ${xOf(index)} ${yOf(value)})`}
                  className="score-chart-milestone"
                />
              ))}
              {/* Passages du marchand : trait doré (pointillés pour le prochain). */}
              {merchantMarks.map((mark) => (
                <line
                  key={`${mark.key}-line`}
                  x1={mark.x}
                  x2={mark.x}
                  y1={CHART_PAD_TOP + 14}
                  y2={CHART_PAD_TOP + chartHeight}
                  className={`score-chart-merchant${mark.future ? " future" : ""}`}
                />
              ))}
              </g>
              <defs>
                <clipPath id={`${clipId}-round`} clipPathUnits="objectBoundingBox">
                  <circle cx={0.5} cy={0.5} r={0.5} />
                </clipPath>
              </defs>
              {merchantMarks.map((mark) => (
                <g
                  key={mark.key}
                  className={`score-chart-merchant-badge${mark.future ? " future" : ""}${mark.here ? " here" : ""}`}
                >
                  <circle cx={mark.x} cy={CHART_PAD_TOP + 12} r={13} />
                  <image
                    href={merchantSrc}
                    x={mark.x - 12}
                    y={CHART_PAD_TOP}
                    width={24}
                    height={24}
                    clipPath={`url(#${clipId}-round)`}
                    preserveAspectRatio="xMidYMin slice"
                  />
                  {mark.future && (
                    <text x={mark.x} y={CHART_PAD_TOP + 38} className="score-chart-merchant-label">
                      dans {ahead} partie{ahead > 1 ? "s" : ""}
                    </text>
                  )}
                  {mark.here && (
                    <text x={mark.x} y={CHART_PAD_TOP + 38} className="score-chart-merchant-label">
                      il est là !
                    </text>
                  )}
                </g>
              ))}
              {points.map((point, index) =>
                point.game && (point.game === 1 || point.game % gameEvery === 0) ? (
                  <text
                    key={`game-${index}`}
                    x={xOf(index)}
                    y={CHART_PAD_TOP + chartHeight + 15}
                    className="score-chart-xlabel"
                  >
                    {point.game}
                  </text>
                ) : null,
              )}
              <text x={xOf(0)} y={CHART_PAD_TOP + chartHeight + 15} className="score-chart-xlabel start">
                Début
              </text>
              {/* Score actuel, au bout de la courbe. */}
              <text
                x={xOf(last) - 8}
                y={Math.max(clampY(yOf(points[last].points)) - 10, CHART_PAD_TOP + 10)}
                className="score-chart-score"
              >
                {formatPoints(score)}
              </text>
            </svg>
            {/* Arrivées et pertes, dans le graphique, à côté du point de leur partie. */}
            <ol
              className="score-chart-marks"
              style={{ width: contentWidth, height: CHART_PAD_TOP + chartHeight }}
              aria-hidden="true"
            >
              {marks.map((mark) => (
                <li
                  key={mark.key}
                  className={`${mark.kind} ${mark.up ? "up" : "down"} ${mark.index === hover ? "active" : ""}`}
                  style={{ left: mark.x - mark.size / 2, top: mark.y, width: mark.size, height: mark.size }}
                >
                  <img src={imageUrl(mark.champion.id)} alt="" loading="lazy" draggable={false} />
                </li>
              ))}
            </ol>
            {hovered && tip !== null && (
              <div
                className="score-chart-tip"
                style={tipStyle}
                aria-hidden="true"
              >
                <strong>{hovered.title}</strong>
                {chartResultLabel[hovered.kind] && (
                  <span className={hovered.kind}>
                    {chartResultLabel[hovered.kind]}
                    {hovered.substitute ? " · remplaçant" : ""}
                  </span>
                )}
                {reachedAt.has(tip) && <span>Palier de {reachedAt.get(tip)} atteint</span>}
                {merchantAt.has(tip) && <span className="merchant">🛒 {MERCHANT_NAME} est passé</span>}
                {hovered.reconstructed && <em>Score reconstitué, approximatif</em>}
                {hoveredEvents.map((event) => (
                  <span
                    key={`${event.kind}-${event.champion.id}-${event.at}`}
                    className={event.kind === "loss" ? "loss" : "capture"}
                  >
                    {event.kind === "start" ? "Starter" : event.kind === "loss" ? "Perdu" : "Capturé"} :{" "}
                    {event.champion.name}
                    {event.kind === "loss" && event.reason ? ` (${event.reason})` : ""}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

function useLeaderboard() {
  const [players, setPlayers] = useState<RankedPlayer[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!RIOT_PROXY_URL) return;
    const controller = new AbortController();
    fetch(new URL("leaderboard", RIOT_PROXY_URL), { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<{ players: RankedPlayer[] }>;
      })
      .then((data) => setPlayers(data.players))
      .catch((caught) => {
        if (!(caught instanceof DOMException && caught.name === "AbortError")) setError(true);
      });
    return () => controller.abort();
  }, []);
  return { players, error };
}

// Règles détaillées, ouvertes depuis le tableau de bord. Les chiffres viennent des constantes du
// jeu : la popup reste juste si on change un réglage.
function RulesDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Rendue dans <body>, comme les autres popups (la page animée décalerait le position: fixed).
  return createPortal(
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal rules-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rules-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <Icon name="flag" size={16} />
          RÈGLES DU CHALLENGE
        </div>
        <h2 id="rules-title">Une seule vie.</h2>

        <div className="rules-body">
          <section>
            <h3>La run</h3>
            <ul>
              <li>
                Tu choisis un <b>starter</b> dans l'onglet Tirage : il lance la run.
              </li>
              <li>
                L'équipe compte <b>{MAX_INVENTORY_SIZE} places</b>, et chaque champion ne peut y
                être qu'une fois.
              </li>
              <li>
                Quand l'équipe est vide, <b>la run est terminée</b> et une nouvelle peut commencer.
              </li>
              <li>
                Seules comptent les parties <b>normales, classées et rapides</b> jouées avec un
                champion de l'équipe (ou avec le remplaçant). Les remakes et les modes spéciaux sont
                ignorés.
              </li>
              <li>
                <b>ARAM</b> : peut faire trouver un objet, avec n'importe quel champion, et ne
                change rien d'autre (ni niveau, ni points, ni ennui, ni roue).
              </li>
            </ul>
          </section>

          <section>
            <h3>Tes champions</h3>
            <ul>
              <li>
                <b>Victoire</b> : le champion joué gagne un niveau.
              </li>
              <li>
                <b>Défaite</b> : le champion joué est perdu.
              </li>
              <li>
                <b>Ennui</b> : +{BOREDOM_GAIN} pour chaque champion de l'équipe à chaque partie jouée sans lui,
                remis à 0 quand tu le joues. À {MAX_BOREDOM}, il s'enfuit.
              </li>
              <li>
                <b>Fatigue</b> : +{OVEREXPOSURE_GAIN} par partie jouée d'affilée avec le même
                champion (dès la 2e), −{OVEREXPOSURE_DECAY} par partie avec un autre.
              </li>
              <li>
                <b>Épuisé</b> : à {MAX_OVEREXPOSURE} de fatigue ou plus, le champion ne peut plus
                être joué jusqu'à ce que sa fatigue retombe à 0, sauf s'il est le dernier de
                l'équipe. Si toute l'équipe est épuisée, c'est le moins fatigué qui peut être joué.
              </li>
              <li>
                <b>Mort d'épuisement</b> : jouer un champion épuisé et injouable le fait mourir. Il
                quitte l'équipe (et coûte ses points de niveaux), la roue ne se met pas à jour, et la
                partie ne compte pour rien d'autre.
              </li>
            </ul>
          </section>

          <section>
            <h3>Capturer des champions</h3>
            <ul>
              <li>
                Après une victoire, la <b>roue</b> se remplit avec les adversaires tués :{" "}
                {KILL_PERCENT} % par kill, plus {ASSIST_PERCENT} % par assist partagés entre eux. Le
                reste va à « {MISS_ENTRY_NAME} » (pas de capture).
              </li>
              {SURRENDER_CAPTURE_MINUTES > 0 && (
                <li>
                  <b>Abandon adverse</b> avant {SURRENDER_CAPTURE_MINUTES} minutes :{" "}
                  <b>100 % de capture</b>, la roue ne contient plus « {MISS_ENTRY_NAME} ». Sans aucun
                  kill, elle se remplit à parts égales avec les adversaires sur lesquels tu as une
                  assist, sinon avec toute l'équipe adverse.
                </li>
              )}
              <li>
                Après une <b>défaite</b>, le champion joué est perdu, mais la roue se remplit aussi,
                avec des taux plus faibles : {DEFEAT_KILL_PERCENT} % par kill et{" "}
                {DEFEAT_ASSIST_PERCENT} % par assist, selon les mêmes règles.
              </li>
              <li>
                <b>Dernière chance</b> : si tu perds ton dernier champion sur une défaite, la run
                n'est pas encore finie. Lance la roue de cette défaite : si elle capture un
                champion, la run continue ; sinon, elle est terminée.
              </li>
              <li>
                <b>
                  {WHEEL_SPINS} lancer{WHEEL_SPINS > 1 ? "s" : ""}
                </b>{" "}
                par partie, <b>{MVP_WHEEL_SPINS}</b> si tu es MVP (meilleur joueur d'une victoire) ou ACE
                (meilleur joueur d'une défaite). Le champion tiré rejoint
                l'équipe. Si la roue tombe sur un champion déjà dans l'équipe, elle se relance
                gratuitement. Équipe complète : pas de lancer.
              </li>
              <li>
                <b>{STREAK_FOR_REWARD} victoires d'affilée</b> : un champion aléatoire rejoint
                l'équipe.
              </li>
              <li>
                <b>Champion indisponible</b> (déjà pris dans la partie) : tire un remplaçant dans
                l'onglet Roue, valable pour une seule partie. Elle rapporte ou coûte{" "}
                {WIN_POINTS} points, fait s'ennuyer l'équipe et compte pour la roue, sans niveau ni
                bonus d'équipe.
              </li>
            </ul>
          </section>

          {SHOW_ITEMS && (
            <section>
              <h3>Les trinkets</h3>
              <ul>
                <li>
                  Trouvés après une partie ou achetés à {MERCHANT_NAME}, ils se posent sur un
                  champion depuis le sac : <b>un seul par champion</b>.
                </li>
                <li>
                  Chaque trinket a toujours <b>un bonus et un malus</b>. Il agit sur les parties
                  jouées après sa pose.
                </li>
                <li>
                  Un trinket posé <b>ne revient pas dans le sac</b> : il est détruit s'il est retiré
                  ou remplacé, et perdu si son champion quitte l'équipe.
                </li>
              </ul>
            </section>
          )}

          <section>
            <h3>Les points</h3>
            <ul>
              <li>
                <b>{signed(WIN_POINTS)}</b> par victoire, <b>{signed(-LOSS_POINTS)}</b> par défaite.
              </li>
              <li>
                <b>Montée de niveau</b> : de plus en plus de points à chaque niveau (niveaux 2 à 8 :{" "}
                {[2, 3, 4, 5, 6, 7, 8].map(levelUpPoints).join(", ")}…).
              </li>
              <li>
                <b>Bonus d'équipe</b> à chaque victoire, selon le nombre de champions de niveau 2
                ou plus :{" "}
                {Array.from({ length: MAX_INVENTORY_SIZE }, (_, index) => index + 1)
                  .map((count) => `${count} → ${signed(teamBonusPoints(count))}`)
                  .join(", ")}
                .
              </li>
              <li>
                <b>Champion qui sort de l'équipe</b> (défaite, fuite, épuisement, suppression) : tu
                perds tous les points que ses niveaux ont rapportés.
              </li>
              <li>Le score d'une run ne descend jamais sous 0.</li>
            </ul>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function DashboardPage({
  run,
  log,
  inventory,
  catalog,
  me,
  historyVersion,
  onNavigate,
  reconstruct,
  onReconstruct,
  dex,
  onOpenMerchant,
}: {
  run: RunState;
  log: RunLog;
  inventory: InventoryChampion[];
  catalog: Champion[];
  me: MyPlayer | null;
  historyVersion: number;
  onNavigate: (
    page: "draw" | "history" | "ranking" | "runs" | "inventory" | "wheel" | "lodex",
  ) => void;
  dex: Dex;
  reconstruct:
    | { status: "running"; found: number }
    | { status: "done" | "error"; message: string }
    | null;
  onReconstruct: () => void;
  onOpenMerchant: () => void;
}) {
  const { current, history } = log;
  // Marchand : parties comptées depuis son dernier passage, et celles qu'il reste avant le suivant.
  const merchantDone = Math.min(current.merchantGames ?? 0, MERCHANT_EVERY - 1);
  const merchantIn = MERCHANT_EVERY - merchantDone;
  const timeline = run.started ? buildTimeline(current, inventory) : [];
  const { players, error: rankingError } = useLeaderboard();
  // L'historique enregistré change à chaque synchro (historyVersion).
  const stored = useMemo(() => loadStoredHistory(), [historyVersion]);
  const since = run.started ? (current.startedAt ?? 0) : Infinity;
  const runMatches = (stored.result?.matches ?? []).filter(
    (match) => !match.remake && match.playedAt >= since,
  );
  const wins = runMatches.filter((match) => match.win).length;
  const bestScore = Math.max(current.points ?? 0, ...history.map((record) => record.points ?? 0));
  const myIndex =
    players?.findIndex(
      (player) => me !== null && isMe(player, me),
    ) ?? -1;
  // Carte « Classement » : par meilleur score, par score actuel ou par LoLdex.
  const [rankingMode, setRankingMode] = useState<RankingMode>("score");
  const ranked = players ? rankPlayers(players, rankingMode) : null;
  const myRankedIndex =
    ranked?.findIndex(
      (player) => me !== null && isMe(player, me),
    ) ?? -1;
  const myDexIndex = players
    ? rankPlayers(players, "dex").findIndex(
        (player) => me !== null && isMe(player, me),
      )
    : -1;
  const findChampion = (id: string) =>
    catalog.find((champion) => normalize(champion.id) === normalize(id));
  const championName = (id: string) => findChampion(id)?.name ?? id;
  const championId = (id: string) => findChampion(id)?.id ?? id;
  const teamSize = inventory.reduce((total, item) => total + item.quantity, 0);
  const playable = playableIds(inventory);
  const arrivals = timeline.filter((event) => event.kind !== "loss").length;
  const dexCaught = catalog.filter((champion) => dex[champion.id]).length;
  const dexPercent = catalog.length ? Math.round((dexCaught / catalog.length) * 100) : 0;
  const [rulesOpen, setRulesOpen] = useState(false);
  // Score acquis avant le suivi partie par partie : la courbe peut être reconstituée.
  const hasLegacyScore = current.curve
    ? current.curve.some((point) => point.legacy)
    : (current.points ?? 0) > 0;

  return (
    <section className="history-page dashboard-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="grid" size={16} />
            TABLEAU DE BORD
          </div>
          <h1>{run.started ? `Run ${run.number}` : "Aucune run en cours"}</h1>
          <p>
            {run.started
              ? `${current.startedAt ? `Lancée le ${formatDateTime(current.startedAt)} (il y a ${formatSpan(Date.now() - current.startedAt)})` : "Date de début inconnue"}${current.starter ? ` · Starter : ${current.starter.name}` : ""}`
              : `Choisis un starter dans l'onglet Tirage pour lancer la run ${run.number}.`}
          </p>
        </div>
        <div className="inventory-actions">
          <button className="secondary-button" onClick={() => setRulesOpen(true)}>
            <Icon name="flag" size={18} />
            Règles
          </button>
          {!run.started && (
            <button className="primary-button" onClick={() => onNavigate("draw")}>
              <Icon name="dice" size={18} />
              Choisir un starter
            </button>
          )}
        </div>
      </header>
      {rulesOpen && <RulesDialog onClose={() => setRulesOpen(false)} />}
      {run.started && current.lastChance && !inventory.length && (
        <div className="last-chance-banner" role="alert">
          <div>
            <strong>Dernière chance</strong>
            <p>Ton équipe est vide, mais la roue de ta dernière défaite peut encore sauver la run.</p>
          </div>
          <button className="primary-button" onClick={() => onNavigate("wheel")}>
            <Icon name="wheel" size={18} />
            Lancer la roue
          </button>
        </div>
      )}

      <section className="dashboard-timeline" aria-label="Score de la run partie par partie">
        <p className="dashboard-timeline-meta">
          <span className="legend win">Victoire</span>
          <span className="legend loss">Défaite</span>
          <span className="legend milestone">Palier de {POINTS_MILESTONE}</span>
          <span className="legend merchant">Marchand</span>
          <span className="legend capture">
            {arrivals} arrivée{arrivals > 1 ? "s" : ""}
          </span>
          <span className="legend lost">
            {current.lost.length} perte{current.lost.length > 1 ? "s" : ""}
          </span>
        </p>
        {run.started && (hasLegacyScore || reconstruct) && (
          <div className="dashboard-reconstruct" role="status">
            <span>
              {reconstruct?.status === "running"
                ? `Récupération des parties auprès de Riot… ${reconstruct.found} trouvée${reconstruct.found > 1 ? "s" : ""}`
                : reconstruct
                  ? reconstruct.message
                  : "Les parties jouées avant le suivi partie par partie sont regroupées en un seul trait."}
            </span>
            {hasLegacyScore && (
              <button
                className="secondary-button"
                onClick={onReconstruct}
                disabled={reconstruct?.status === "running"}
              >
                Reconstituer depuis l'historique Riot
              </button>
            )}
          </div>
        )}
        {timeline.length === 0 ? (
          <p className="runlog-empty">Rien pour l'instant : le graphique démarre avec le starter.</p>
        ) : (
          <RunScoreChart
            startedAt={current.startedAt}
            curve={current.curve ?? []}
            events={timeline}
            milestones={current.milestones ?? []}
            score={current.points ?? 0}
            merchantVisits={current.merchantVisits}
            nextMerchantIn={merchantIn}
            merchantHere={Boolean(current.merchant)}
          />
        )}
      </section>

      <div className="history-summary dashboard-kpis">
        <div>
          <span>Points</span>
          <strong>
            {run.started ? (current.points ?? 0) : "–"}
            <small> · record {bestScore}</small>
          </strong>
        </div>
        <div>
          <span>Classement</span>
          <strong>
            {myIndex >= 0 ? `${myIndex + 1}${myIndex === 0 ? "er" : "e"}` : "–"}
            {players && myIndex >= 0 && <small> / {players.length}</small>}
          </strong>
        </div>
        {/* Avancement du LoLdex : champions capturés au moins une fois, toutes runs confondues. */}
        <button
          className="dashboard-dex"
          onClick={() => onNavigate("lodex")}
          title="Ouvrir le LoLdex"
        >
          <span>LoLdex</span>
          <strong>
            {dexCaught}
            <small> / {catalog.length || "–"}</small>
          </strong>
          <i aria-hidden="true">
            <b style={{ width: `${dexPercent}%` }} />
          </i>
          <em>
            {dexPercent} % capturés
            {myDexIndex >= 0 && ` · ${myDexIndex + 1}${myDexIndex === 0 ? "er" : "e"} au classement`}
          </em>
        </button>
        <div>
          <span>Parties comptées</span>
          <strong>{run.started ? (current.games ?? 0) : "–"}</strong>
        </div>
        {/* Moula du joueur : pièces d'or gagnées à chaque partie (note ÷ 3), gardées entre les runs. */}
        <div
          className="dashboard-moula"
          title="Moula : à chaque partie comptée, ta note de fin de partie ÷ 3 (arrondie au supérieur)"
        >
          <span>Moula</span>
          <strong>
            <MoulaCoin size={26} />
            {formatMoula(current.moula ?? 0)}
          </strong>
        </div>
        {/* Prochain passage du marchand : une case par partie comptée ; cliquable quand il est là. */}
        {current.merchant ? (
          <button
            className="dashboard-dex dashboard-merchant here"
            onClick={onOpenMerchant}
            title={`Ouvrir la boutique de ${MERCHANT_NAME}`}
          >
            <span>Marchand</span>
            <strong>Il est là !</strong>
            <i className="merchant-pips" aria-hidden="true">
              {Array.from({ length: MERCHANT_EVERY }, (_, step) => (
                <b key={step} className="on" />
              ))}
            </i>
          </button>
        ) : (
          <div
            className="dashboard-dex dashboard-merchant"
            title={`${MERCHANT_NAME} passe toutes les ${MERCHANT_EVERY} parties comptées`}
          >
            <span>Marchand</span>
            <strong>
              <small>dans </small>
              {merchantIn}
              <small> partie{merchantIn > 1 ? "s" : ""}</small>
            </strong>
            <i
              className="merchant-pips"
              role="img"
              aria-label={`${merchantDone} partie${merchantDone > 1 ? "s" : ""} sur ${MERCHANT_EVERY}`}
            >
              {Array.from({ length: MERCHANT_EVERY }, (_, step) => (
                <b key={step} className={step < merchantDone ? "on" : ""} />
              ))}
            </i>
            <em>
              {merchantIn === 1 ? "Il arrive après ta prochaine partie" : `${merchantDone}/${MERCHANT_EVERY} parties jouées`}
            </em>
          </div>
        )}
      </div>

      <div className="dashboard-grid">
        <article className="runlog-card live">
          <header>
            <div>
              <span className="runlog-tag">Équipe actuelle</span>
              <h2>
                {teamSize}/{MAX_INVENTORY_SIZE} champions
              </h2>
            </div>
            <button className="wheel-link" onClick={() => onNavigate("inventory")}>
              Inventaire
            </button>
          </header>
          {run.started && inventory.length ? (
            <ul className="dashboard-team">
              {inventory.map((champion) => (
                <li key={champion.id}>
                  <img src={imageUrl(champion.id)} alt="" loading="lazy" />
                  <div>
                    <strong>
                      {displayName(champion)}
                      {champion.quantity > 1 && <small> ×{champion.quantity}</small>}
                    </strong>
                    <span>
                      Niv. {levelOf(champion)} · {formatGames(champion.games)} · valeur{" "}
                      {valueOfChampion(champion)} pts
                      {champion.trinket && itemDef(champion.trinket)
                        ? ` · ${itemDef(champion.trinket)?.icon} ${itemDef(champion.trinket)?.name}`
                        : ""}
                    </span>
                  </div>
                  <div className="dashboard-gauges">
                    <span className={boredomAtRisk(champion.boredom, maxBoredomOf(champion)) ? "danger" : ""}>
                      Ennui {champion.boredom}/{maxBoredomOf(champion)}
                    </span>
                    <span
                      className={
                        champion.exhausted ||
                        overexposureAtRisk(champion.overexposure, maxFatigueOf(champion))
                          ? "danger"
                          : ""
                      }
                    >
                      {champion.exhausted
                        ? playable.has(champion.id)
                          ? `Épuisé ${champion.overexposure}/${maxFatigueOf(champion)} · jouable (dernier recours)`
                          : `Épuisé ${champion.overexposure}/${maxFatigueOf(champion)} · injouable`
                        : `Fatigue ${champion.overexposure}/${maxFatigueOf(champion)}`}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="runlog-empty">Équipe vide.</p>
          )}
        </article>

        <article className="runlog-card">
          <header>
            <div>
              <span className="runlog-tag">Classement</span>
              <h2>
                {rankingMode === "score"
                  ? "Meilleurs scores"
                  : rankingMode === "current"
                    ? "Scores actuels"
                    : "LoLdex"}
              </h2>
            </div>
            <RankingTabs mode={rankingMode} onChange={setRankingMode} />
            <button className="wheel-link" onClick={() => onNavigate("ranking")}>
              Tout voir
            </button>
          </header>
          {rankingError ? (
            <p className="runlog-empty">Classement indisponible pour l'instant.</p>
          ) : !players ? (
            <p className="runlog-empty">Chargement…</p>
          ) : !ranked || ranked.length === 0 ? (
            <p className="runlog-empty">Personne n'est encore classé.</p>
          ) : (
            <ol className="dashboard-ranking">
              {[
                ...ranked.slice(0, 5).map((player, index) => ({ player, index })),
                ...(myRankedIndex >= 5
                  ? [{ player: ranked[myRankedIndex], index: myRankedIndex }]
                  : []),
              ].map(({ player, index }) => (
                <li
                  key={rankedKey(player)}
                  className={index === myRankedIndex ? "me" : ""}
                  tabIndex={0}
                >
                  <b>{index + 1}</b>
                  <span>
                    {player.name ?? player.gameName}
                    <small>{player.name ? `${player.gameName}#${player.tagLine}` : `#${player.tagLine}`}</small>
                  </span>
                  <strong>
                    {rankingMode !== "dex" ? (
                      `${rankingMode === "current" ? player.currentScore : player.bestScore} pts`
                    ) : player.dex === undefined ? (
                      "–"
                    ) : (
                      <>
                        {player.dex}
                        <small> / {catalog.length || "–"}</small>
                      </>
                    )}
                  </strong>
                  {/* Au survol (ou au focus clavier) : avancement du LoLdex en mode LoLdex, sinon
                      l'équipe actuelle du joueur. */}
                  {rankingMode === "dex" ? (
                    <div className="dashboard-ranking-team dex" role="tooltip">
                      <p>
                        {player.dex === undefined
                          ? "LoLdex inconnu"
                          : `${player.dex} capturé${player.dex > 1 ? "s" : ""} et ${player.seen ?? 0} aperçu${(player.seen ?? 0) > 1 ? "s" : ""}`}
                      </p>
                    </div>
                  ) : (
                    <div className="dashboard-ranking-team" role="tooltip">
                      {player.team && player.team.length > 0 ? (
                        <ul aria-label={`Équipe de ${player.name ?? player.gameName}`}>
                          {player.team.map((member) => {
                            const name = championName(member.id);
                            return (
                              <li key={member.id} title={`${name} · niveau ${member.level}`}>
                                <img src={imageUrl(member.id)} alt={name} loading="lazy" />
                                <b>{member.level}</b>
                                {member.quantity > 1 && <em>×{member.quantity}</em>}
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p>Équipe inconnue</p>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </article>
      </div>

      <article className="runlog-card">
        <header>
          <div>
            <span className="runlog-tag">Historique</span>
            <h2>Parties de la run</h2>
          </div>
          <p>
            {runMatches.length
              ? `${wins} victoire${wins > 1 ? "s" : ""} · ${runMatches.length - wins} défaite${runMatches.length - wins > 1 ? "s" : ""}${stored.fetchedAt ? ` · synchro ${formatAgo(stored.fetchedAt)}` : ""}`
              : "Aucune partie synchronisée depuis le début de la run."}
          </p>
          <button className="wheel-link" onClick={() => onNavigate("history")}>
            Historique complet
          </button>
        </header>
        {runMatches.length > 0 && (
          <ul className="dashboard-matches">
            {runMatches.slice(0, 8).map((match) => (
              <li key={match.id} className={match.win ? "win" : "loss"}>
                <img src={imageUrl(championId(match.championName))} alt="" loading="lazy" />
                <div>
                  <strong>{championName(match.championName)}</strong>
                  <span>
                    {match.kills}/{match.deaths}/{match.assists}
                    {match.rating?.badge ? ` · ${match.rating.badge}` : ""}
                  </span>
                </div>
                <b>{match.win ? "Victoire" : "Défaite"}</b>
              </li>
            ))}
          </ul>
        )}
      </article>
    </section>
  );
}

// Journal d'une synchro : chaque partie comptée et ce qui en découle (objets consommés, niveau,
// objet trouvé), puis les départs, la fatigue et le marchand.
function journalOfSync(
  outcome: SyncOutcome,
  extra: { bribeText?: string; merchant?: "arrives" | "leaves"; lastChance?: boolean },
): JournalInput[] {
  const entries: JournalInput[] = [];
  const dropped = new Set(outcome.drops.map((drop) => drop.matchId));
  for (const game of outcome.games) {
    const { match } = game;
    const at = match.playedAt;
    const rating = match.rating
      ? ` · note ${ratingOutOf100(match.rating.score, match.rating.scale)}/100${match.rating.badge ? ` (${match.rating.badge})` : ""}`
      : "";
    entries.push({
      at,
      kind: match.win ? "game-win" : "game-loss",
      champion: game.championId,
      text: `${match.win ? "Victoire" : "Défaite"} avec ${game.championName}${game.substitute ? " (remplaçant)" : ""}`,
      detail: `${signed(game.delta)} pts · ${match.kills}/${match.deaths}/${match.assists}${rating}${game.moula ? ` · +${formatMoula(game.moula)} moula` : ""}`,
    });
    for (const id of game.used ?? []) {
      const def = itemDef(id);
      if (!def) continue;
      entries.push({
        at: at + 1,
        kind: "consumed",
        item: id,
        text: `${def.name} consommé`,
        detail: isBribe(def) && extra.bribeText ? extra.bribeText.replace(/^\S+\s/, "") : usedEffect(def),
      });
    }
    if (game.trinketBroken) {
      entries.push({
        at: at + 2,
        kind: "consumed",
        item: game.trinketBroken,
        champion: game.championId,
        text: `${itemDef(game.trinketBroken)?.name ?? "Trinket"} brisé`,
        detail: `${game.championName} survit à la défaite`,
      });
    }
    if (game.levelTo) {
      entries.push({
        at: at + 2,
        kind: "level",
        champion: game.championId,
        text: `${game.championName} passe au niveau ${game.levelTo}`,
      });
    }
    const def = game.drop && dropped.has(match.id) ? itemDef(game.drop) : undefined;
    if (def) {
      entries.push({
        at: at + 4,
        kind: "drop",
        item: def.id,
        text: `Objet trouvé : ${def.name}`,
        detail: `${RARITY_LABELS[def.rarity]} · ${match.win ? "victoire" : "défaite"}`,
      });
    }
  }
  for (const left of outcome.fled) {
    entries.push({
      at: left.at + 3,
      kind: "departed",
      champion: left.champion.id,
      text: `${displayName(left.champion)} quitte l'équipe`,
      detail: `${DEPARTED_LABEL[left.reason].replace(/^./, (letter) => letter.toUpperCase())}${lostTrinketText(left.champion)}`,
    });
  }
  const after = outcome.games.length
    ? outcome.games[outcome.games.length - 1].match.playedAt + 5
    : Date.now();
  for (const name of outcome.exhausted) {
    entries.push({ at: after, kind: "exhausted", text: `${name} est épuisé`, detail: "Injouable tant que sa fatigue n'est pas retombée à 0" });
  }
  for (const name of outcome.rested) {
    entries.push({ at: after, kind: "rested", text: `${name} n'est plus épuisé` });
  }
  if (outcome.rewardEarned) {
    entries.push({
      at: after + 1,
      kind: "streak",
      text: `Série de ${STREAK_FOR_REWARD} victoires`,
      detail: "Un champion aléatoire à tirer",
    });
  }
  if (extra.merchant === "arrives") {
    entries.push({ at: after + 2, kind: "merchant", text: `${MERCHANT_NAME} est arrivé`, detail: "Il repart après ta prochaine partie" });
  } else if (extra.merchant === "leaves") {
    entries.push({ at: after + 2, kind: "merchant", text: `${MERCHANT_NAME} est reparti` });
  }
  return entries;
}

// Icône et famille de chaque sorte d'événement (filtres de la page Journal).
const JOURNAL_KINDS: Record<JournalKind, { glyph: string; group: JournalGroup }> = {
  "game-win": { glyph: "⚔️", group: "games" },
  "game-loss": { glyph: "💀", group: "games" },
  level: { glyph: "⬆️", group: "champions" },
  capture: { glyph: "🎯", group: "champions" },
  departed: { glyph: "👋", group: "champions" },
  removed: { glyph: "🗑️", group: "champions" },
  exhausted: { glyph: "😵", group: "champions" },
  rested: { glyph: "😌", group: "champions" },
  streak: { glyph: "🔥", group: "champions" },
  wheel: { glyph: "🎡", group: "champions" },
  drop: { glyph: "🎁", group: "items" },
  activate: { glyph: "✨", group: "items" },
  use: { glyph: "🧪", group: "items" },
  consumed: { glyph: "♻️", group: "items" },
  buy: { glyph: "🛒", group: "shop" },
  sell: { glyph: "💰", group: "shop" },
  merchant: { glyph: "🛒", group: "shop" },
  "run-start": { glyph: "🚩", group: "runs" },
  "run-end": { glyph: "🏁", group: "runs" },
};

type JournalGroup = "games" | "champions" | "items" | "shop" | "runs";
const JOURNAL_GROUPS: [JournalGroup | "all", string][] = [
  ["all", "Tout"],
  ["games", "Parties"],
  ["champions", "Champions"],
  ["items", "Objets"],
  ["shop", "Marchand"],
  ["runs", "Runs"],
];

function JournalPage({ entries, onClear }: { entries: JournalEntry[]; onClear: () => void }) {
  const [group, setGroup] = useState<JournalGroup | "all">("all");
  const [shown, setShown] = useState(150);
  const filtered = entries.filter(
    (entry) => group === "all" || JOURNAL_KINDS[entry.kind]?.group === group,
  );
  const visible = filtered.slice(0, shown);
  // Regroupés par jour, du plus récent au plus ancien.
  const days: { key: string; label: string; entries: JournalEntry[] }[] = [];
  for (const entry of visible) {
    const date = new Date(entry.at);
    const key = date.toDateString();
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      const today = new Date().toDateString();
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toDateString();
      const label =
        key === today
          ? "Aujourd'hui"
          : key === yesterday
            ? "Hier"
            : date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
      day = { key, label, entries: [] };
      days.push(day);
    }
    day.entries.push(entry);
  }

  return (
    <section className="runlog-page journal-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="book" size={16} />
            CHRONIQUE
          </div>
          <h1>Journal</h1>
          <p>
            Tout ce qui s'est passé, du plus récent au plus ancien : parties, champions, objets,
            marchand et runs.
          </p>
        </div>
      </header>

      <div className="journal-toolbar">
        <div className="wheel-modes journal-filters" role="group" aria-label="Filtrer le journal">
          {JOURNAL_GROUPS.map(([value, label]) => (
            <button
              key={value}
              className={group === value ? "active" : ""}
              aria-pressed={group === value}
              onClick={() => {
                setGroup(value);
                setShown(150);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {!filtered.length ? (
        <p className="runlog-empty standalone">
          {entries.length
            ? "Rien dans cette catégorie pour l'instant."
            : "Le journal est vide : il se remplira avec tes prochaines parties, captures et objets."}
        </p>
      ) : (
        <>
          {/* Une carte par jour, comme les cartes de run. */}
          {days.map((day, index) => (
            <article key={day.key} className={`runlog-card journal-card${index === 0 ? " live" : ""}`}>
              <header>
                <div>
                  <span className="runlog-tag">{day.label}</span>
                  <h2>
                    {day.entries.length} événement{day.entries.length > 1 ? "s" : ""}
                  </h2>
                </div>
              </header>
              <ol className="journal-list">
                {day.entries.map((entry) => {
                  const def = entry.item ? itemDef(entry.item) : undefined;
                  return (
                    <li key={entry.id} className={`journal-entry kind-${entry.kind}`}>
                      <time dateTime={new Date(entry.at).toISOString()}>
                        {new Date(entry.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                      </time>
                      <span className="journal-art" aria-hidden="true">
                        {def ? (
                          <ItemIcon item={def} size={36} title="" />
                        ) : entry.champion ? (
                          <img src={imageUrl(entry.champion)} alt="" loading="lazy" />
                        ) : (
                          <b>{JOURNAL_KINDS[entry.kind]?.glyph ?? "•"}</b>
                        )}
                      </span>
                      <div>
                        <strong>{entry.text}</strong>
                        {entry.detail && <span>{entry.detail}</span>}
                      </div>
                      {entry.run !== undefined && <small className="journal-run">Run {entry.run}</small>}
                    </li>
                  );
                })}
              </ol>
            </article>
          ))}
          {filtered.length > shown && (
            <button className="secondary-button journal-more" onClick={() => setShown((value) => value + 150)}>
              Afficher plus ({filtered.length - shown} restants)
            </button>
          )}
        </>
      )}
      {entries.length > 0 && (
        <button
          className="wheel-link"
          onClick={() => {
            if (window.confirm("Vider tout le journal ? Les événements effacés ne reviendront pas.")) onClear();
          }}
        >
          Vider le journal
        </button>
      )}
    </section>
  );
}

function RunLogPage({
  log,
  inventory,
  runNumber,
  runStarted,
  onClear,
}: {
  log: RunLog;
  inventory: InventoryChampion[];
  runNumber: number;
  runStarted: boolean;
  onClear: () => void;
}) {
  const { history, current } = log;
  const hallOfFame = computeHallOfFame(log, inventory, runNumber, runStarted);
  const totalLost = history.reduce(
    (sum, record) => sum + record.lost.reduce((count, item) => count + item.quantity, 0),
    0,
  );
  const scores = history.flatMap((record) => (record.points === undefined ? [] : [record.points]));
  const bestScore = scores.length ? Math.max(...scores) : null;
  const totalGames =
    history.reduce((sum, record) => sum + (record.games ?? 0), 0) + (current.games ?? 0);

  return (
    <section className="runlog-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="flag" size={16} />
            PARCOURS
          </div>
          <h1>Historique des runs</h1>
          <p>Chaque run terminée, avec les champions perdus dans l'ordre où tu les as perdus.</p>
        </div>
      </header>

      <details className="score-guide">
        <summary>Comment gagner des points ?</summary>
        <ul>
          <li>
            <b>{signed(WIN_POINTS)}</b> par victoire, <b>{signed(-LOSS_POINTS)}</b> par défaite.
          </li>
          <li>
            <b>Montée de niveau</b> : {[2, 3, 4, 5, 6, 7, 8].map(levelUpPoints).join(", ")}… points
            aux niveaux 2, 3, 4… Le niveau 1 ne rapporte rien.
          </li>
          <li>
            <b>Bonus d'équipe</b> à chaque victoire, selon le nombre de champions de niveau 2 ou plus
            dans l'équipe :{" "}
            {Array.from({ length: MAX_INVENTORY_SIZE }, (_, index) => index + 1)
              .map((count) => `${count} → ${signed(teamBonusPoints(count))}`)
              .join(", ")}
            . Fais tourner ton équipe : plusieurs champions montés rapportent bien plus qu'un seul.
          </li>
          <li>
            <b>Champion qui sort de l'équipe</b> (défaite, fuite, épuisement ou suppression) : tu
            perds tous les points que ses niveaux ont rapportés. Un niveau 1 ne coûte rien.
          </li>
          <li>
            Seules comptent les parties jouées avec un champion de ton inventaire : les autres sont
            ignorées (points, niveaux, ennui et roue).
          </li>
          <li>
            <b>Remplaçant</b> (tiré dans l'onglet Roue) : sa partie rapporte +10 en victoire ou coûte
            −10 en défaite, fait s'ennuyer l'équipe et compte pour la roue, sans niveau ni bonus
            d'équipe.
          </li>
          <li>Le score d'une run ne descend jamais sous 0.</li>
        </ul>
      </details>

      <div className="history-summary">
        <div>
          <span>Runs terminées</span>
          <strong>{history.length}</strong>
        </div>
        <div>
          <span>Champions perdus</span>
          <strong>{totalLost}</strong>
        </div>
        <div>
          <span>Meilleur score</span>
          <strong>{bestScore !== null ? bestScore : "–"}</strong>
        </div>
        <div>
          <span>Nombre de parties jouées</span>
          <strong>{totalGames}</strong>
        </div>
      </div>

      <HallOfFame entries={hallOfFame} />

      {runStarted && (
        <article className="runlog-card live">
          <header>
            <div>
              <span className="runlog-tag">En cours</span>
              <h2>Run {runNumber}</h2>
            </div>
            <p>
              {current.startedAt
                ? `Lancée le ${formatDateTime(current.startedAt)}`
                : "Date inconnue"}
              {current.starter && ` · Starter : ${current.starter.name}`}
            </p>
            <p className="runlog-score">
              {formatPoints(current.points ?? 0)}
              <small>{formatGames(current.games ?? 0)}</small>
            </p>
          </header>
          <LostList lost={current.lost} finished={false} />
        </article>
      )}

      {history.length === 0 ? (
        <p className="runlog-empty standalone">
          Aucune run terminée pour l'instant. Une run se termine quand ton équipe est vide.
        </p>
      ) : (
        <>
          {history.map((record) => (
            <article className="runlog-card" key={`${record.number}-${record.endedAt}`}>
              <header>
                <div>
                  <span className="runlog-tag">Terminée</span>
                  <h2>Run {record.number}</h2>
                </div>
                <p>
                  {record.startedAt
                    ? `${formatDateTime(record.startedAt)} → ${formatDateTime(record.endedAt)} · ${formatSpan(record.endedAt - record.startedAt)}`
                    : `Terminée le ${formatDateTime(record.endedAt)}`}
                  {record.starter && ` · Starter : ${record.starter.name}`}
                </p>
                {record.points !== undefined && (
                  <p className="runlog-score">
                    {formatPoints(record.points)}
                    {record.games !== undefined && <small>{formatGames(record.games)}</small>}
                  </p>
                )}
              </header>
              <LostList lost={record.lost} finished />
            </article>
          ))}
          <button
            className="wheel-link"
            onClick={() => {
              if (window.confirm("Effacer tout l'historique des runs terminées ?")) onClear();
            }}
          >
            Effacer l'historique
          </button>
        </>
      )}
    </section>
  );
}

const RUN_STORAGE_KEY = "rift-vault-run";

type RunState = { number: number; started: boolean };

// `number` est le numéro de la run en cours, ou de la prochaine à lancer tant que `started` est faux.
function loadRun(): RunState {
  try {
    const saved = cloudStorage.getItem(RUN_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Number.isInteger(parsed.number) && parsed.number >= 1) {
        return { number: parsed.number, started: Boolean(parsed.started) };
      }
    }
    // Première visite avec cette fonctionnalité : une équipe déjà constituée vaut une run en cours.
    const inventory = JSON.parse(cloudStorage.getItem("rift-vault-inventory") ?? "[]");
    return { number: 1, started: Array.isArray(inventory) && inventory.length > 0 };
  } catch {
    return { number: 1, started: false };
  }
}

const LAST_SYNC_KEY = "rift-vault-last-sync";

function loadLastSync(): number | null {
  try {
    const saved = Number(cloudStorage.getItem(LAST_SYNC_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

// Un champion qui quitte l'équipe : fuite (ennui) ou défaite avec lui.
type FledChampion = {
  champion: InventoryChampion;
  at: number;
  reason: "fled" | "defeat" | "overexposed" | "exhausted" | "sacrificed";
  insteadOf?: string; // sacrifié : nom du champion sauvé
};

// Objet de sacrifice du sac (La Poule émissaire) pendant une synchro : `left` exemplaires, et le
// choix du joueur pour chaque défaite (champion sacrifié, null : refus).
type SacrificePlan = { item: string; left: number; choices: Map<string, string | null> };
// Défaite qui attend le choix du joueur.
type SacrificeRequest = {
  match: MatchSummary;
  champion: InventoryChampion; // champion joué, perdu en cas de refus
  candidates: InventoryChampion[]; // champions sacrifiables à sa place
};

type PointsBreakdown = {
  wins: number;
  levelUps: number;
  team: number;
  losses: number; // points perdus sur défaites (valeur positive)
  lost: number; // points perdus avec les champions partis (valeur positive)
};
const pointsTotal = (points: PointsBreakdown) =>
  points.wins + points.levelUps + points.team - points.losses - points.lost;

type SyncOutcome = {
  inventory: InventoryChampion[];
  fled: FledChampion[];
  levelUps: { name: string; to: number }[];
  points: PointsBreakdown;
  counted: number; // parties réellement prises en compte pour au moins un champion
  possiblyMissed: boolean; // plus de 20 parties depuis la dernière synchro : certaines sont hors historique
  winStreak: number; // série de victoires après ces parties
  streakReward: boolean; // tirage aléatoire disponible après ces parties
  rewardEarned: boolean; // la série vient d'atteindre STREAK_FOR_REWARD pendant cette synchro
  exhausted: string[]; // champions devenus épuisés pendant cette synchro
  rested: string[]; // champions qui ne sont plus épuisés (fatigue retombée à 0)
  blocked: { id: string; name: string; at: number }[]; // parties non comptées : champion épuisé joué
  steps: ScoreStep[]; // points de chaque partie comptée, dans l'ordre
  drops: { item: string; badge?: SpinBadge; matchId: string; win: boolean }[]; // un objet au plus par partie, dans l'ordre
  games: SyncGame[]; // récap de chaque partie comptée, dans l'ordre
  lootUsed: number; // parties comptées avec l'aspirateur (Dyson) actif
  moula: number; // moula gagnée sur ces parties
  sacrificesUsed: number; // objets de sacrifice consommés
  pendingSacrifice?: SacrificeRequest; // première défaite sans choix : le résultat est provisoire
};

// Une partie comptée par la synchro, pour le récap de fin de synchro.
type SyncGame = {
  match: MatchSummary;
  championId: string; // champion joué (identifiant Data Dragon s'il est dans l'équipe)
  championName: string;
  substitute: boolean;
  delta: number; // points de run gagnés ou perdus sur cette partie
  levelTo?: number; // nouveau niveau du champion joué (victoire)
  departed: { name: string; reason: FledChampion["reason"] }[]; // champions partis à la fin de la partie
  drop?: string; // objet trouvé
  moula: number; // moula gagnée sur cette partie
  trinketBroken?: string; // trinket brisé en sauvant le champion joué d'une défaite
  used?: string[]; // objets activés consommés par cette partie (ball, Spray n' Pray, MVP, Dyson)
};

// Le trinket d'un champion part avec lui : précision ajoutée au journal.
const lostTrinketText = (champion: { trinket?: string }) => {
  const def = champion.trinket ? itemDef(champion.trinket) : undefined;
  return def ? ` · ${def.name} perdu avec lui` : "";
};

// Rejoue les parties dans l'ordre : chaque champion présent à la fin d'une partie qu'il n'a pas
// encore comptée gagne en niveau (victoire) ou s'ennuie (autre champion joué). À MAX_BOREDOM d'ennui, il part.
function applyMatches(
  inventory: InventoryChampion[],
  history: HistoryResult,
  substituteMatchIds: Set<string> = new Set(),
  streakBefore: { winStreak: number; streakReward: boolean } = {
    winStreak: 0,
    streakReward: false,
  },
  // Aspirateur actif (Dyson) : chance d'objet `percent` pour les `left` prochaines parties
  // comptées, jouées après son activation.
  loot?: { at: number; left: number; percent: number; item?: string },
  sacrifice?: SacrificePlan,
): SyncOutcome {
  let sacrificesUsed = 0;
  let pendingSacrifice: SacrificeRequest | undefined;
  let lootUsed = 0;
  let moula = 0;
  let { winStreak, streakReward } = streakBefore;
  let rewardEarned = false;
  const matches = history.matches;
  const ordered = matches
    .filter((match) => !match.remake)
    .sort((first, second) => first.playedAt - second.playedAt);
  const levelBefore = new Map(
    inventory.map((champion): [string, number] => [champion.id, levelOf(champion)]),
  );
  const oldestSynced = Math.min(...inventory.map((champion) => champion.syncedAt));
  const oldestMatch =
    history.oldestAt ??
    (matches.length ? Math.min(...matches.map((match) => match.playedAt)) : Infinity);

  let team = inventory.map((champion) => ({ ...champion }));
  const fled: FledChampion[] = [];
  const points: PointsBreakdown = { wins: 0, levelUps: 0, team: 0, losses: 0, lost: 0 };
  let counted = 0;
  const exhaustedNow = new Set<string>();
  const restedNow = new Set<string>();
  const blocked: { id: string; name: string; at: number }[] = [];
  const steps: ScoreStep[] = [];
  const drops: SyncOutcome["drops"] = [];
  const games: SyncGame[] = [];

  for (const match of ordered) {
    const eligible = team.filter((champion) => match.playedAt > champion.syncedAt);
    // La partie ne compte que si le champion joué fait partie de l'équipe, ou si c'est la partie
    // jouée avec le champion de remplacement : sinon elle est ignorée (ni points, ni ennui, ni niveau).
    const playedKey = normalize(match.championName);
    const playedFromTeam = eligible.some((champion) => normalize(champion.id) === playedKey);
    // Remplaçant : ±10 points et ennui pour toute l'équipe, sans niveau, bonus d'équipe ni perte.
    const isSubstitute = !playedFromTeam && substituteMatchIds.has(match.id);
    if (!playedFromTeam && !(isSubstitute && eligible.length)) continue;

    // Champion épuisé joué alors qu'il ne le pouvait pas : il meurt d'épuisement. Il quitte
    // l'équipe (et coûte sa valeur), mais la partie ne compte pour rien d'autre (ni victoire ou
    // défaite, ni niveau, ni ennui, ni fatigue, ni roue).
    const playable = playableIds(team);
    const forbidden = eligible.find(
      (champion) => normalize(champion.id) === playedKey && !playable.has(champion.id),
    );
    if (forbidden) {
      blocked.push({ id: match.id, name: displayName(forbidden), at: match.playedAt });
      for (const champion of eligible) champion.syncedAt = match.playedAt;
      const penalty = penaltyOf(forbidden);
      points.lost += penalty;
      steps.push({
        at: match.playedAt,
        delta: -penalty,
        game: { champion: forbidden.name, win: match.win, exhausted: true },
      });
      fled.push({ champion: forbidden, at: match.playedAt, reason: "exhausted" });
      team = team.filter((champion) => champion !== forbidden);
      if (!team.length) break;
      continue;
    }
    counted += 1;
    const pointsBefore = pointsTotal(points);
    const boosted = Boolean(loot) && match.playedAt > loot!.at && lootUsed < loot!.left;
    if (boosted) lootUsed += 1;
    // Trinket du champion joué, s'il le portait déjà au moment de la partie.
    const power = trinketPowerAt(
      eligible.find((champion) => normalize(champion.id) === playedKey),
      match.playedAt,
    );
    const drop = itemDropOf(match, boosted ? loot!.percent : 0, power?.dropBonus);
    const earned = moulaOf(match) * (power?.moulaFactor ?? 1);
    moula += earned;
    if (drop && !drops.some((found) => found.matchId === match.id))
      drops.push({
        item: drop,
        badge: match.win ? spinBadgeOf(match) : undefined,
        matchId: match.id,
        win: match.win,
      });

    // Série de victoires : à STREAK_FOR_REWARD, le joueur gagne un tirage aléatoire. La série
    // continue ensuite sans offrir d'autre tirage tant que celui-ci n'a pas été utilisé.
    winStreak = match.win ? winStreak + 1 : 0;
    if (winStreak >= STREAK_FOR_REWARD && !streakReward) {
      streakReward = true;
      rewardEarned = true;
    }

    for (const champion of eligible) {
      champion.syncedAt = match.playedAt;
      if (normalize(champion.id) === playedKey) {
        champion.games += 1;
        if (match.win) {
          champion.wins += 1;
          points.levelUps += levelUpPoints(levelOf(champion));
        }
        champion.boredom = 0; // il a rejoué : l'ennui retombe
        // Dès la 2e partie d'affilée, la fatigue monte.
        if (champion.streak > 0) champion.overexposure += OVEREXPOSURE_GAIN;
        champion.overexposure += power?.fatiguePerGame ?? 0;
        champion.streak += 1;
      } else {
        champion.boredom +=
          BOREDOM_GAIN + (trinketPowerAt(champion, match.playedAt)?.boredomPerGame ?? 0);
        champion.streak = 0; // un autre champion a été joué : la série s'arrête
        champion.overexposure = Math.max(champion.overexposure - OVEREXPOSURE_DECAY, 0);
      }
    }

    if (match.win) points.wins += Math.max(WIN_POINTS + (power?.winPoints ?? 0), 0);
    else points.losses += LOSS_POINTS + (power?.lossPoints ?? 0);

    // Épuisement : à MAX_OVEREXPOSURE, le champion devient injouable ; il récupère à 0.
    for (const champion of eligible) {
      if (!champion.exhausted && champion.overexposure >= maxFatigueOf(champion)) {
        champion.exhausted = true;
        exhaustedNow.add(champion.id);
        restedNow.delete(champion.id);
      } else if (champion.exhausted && champion.overexposure <= 0) {
        champion.exhausted = false;
        restedNow.add(champion.id);
        exhaustedNow.delete(champion.id);
      }
    }

    // Défaite : le champion joué est perdu. Les autres s'ennuient comme d'habitude.
    const played = eligible.filter((champion) => normalize(champion.id) === playedKey);
    // Ange gardien : le champion survit à cette défaite et son trinket se brise.
    const trinketBroken =
      !match.win && power?.survivesDefeat ? played[0]?.trinket : undefined;
    if (trinketBroken) {
      delete played[0].trinket;
      delete played[0].trinketAt;
    }
    const leaving = team.filter((champion) => champion.boredom >= maxBoredomOf(champion));
    // La Poule émissaire : un autre champion, présent pour cette partie et qui ne part pas déjà
    // de lui-même, peut être sacrifié à la place du champion joué.
    let sacrificed: InventoryChampion | undefined;
    if (!match.win && !trinketBroken && played[0] && sacrifice && sacrificesUsed < sacrifice.left) {
      const candidates = eligible.filter(
        (champion) => champion !== played[0] && !leaving.includes(champion),
      );
      const choice = sacrifice.choices.get(match.id);
      if (choice) sacrificed = candidates.find((champion) => champion.id === choice);
      else if (choice === undefined && candidates.length && !pendingSacrifice)
        pendingSacrifice = {
          match,
          champion: { ...played[0] },
          candidates: candidates.map((champion) => ({ ...champion })),
        };
      if (sacrificed) sacrificesUsed += 1;
    }
    const defeated = match.win || trinketBroken || sacrificed ? [] : played;
    const removed = [...defeated, ...(sacrificed ? [sacrificed] : []), ...leaving];
    if (removed.length) {
      defeated.forEach((champion) => fled.push({ champion, at: match.playedAt, reason: "defeat" }));
      if (sacrificed)
        fled.push({
          champion: sacrificed,
          at: match.playedAt,
          reason: "sacrificed",
          insteadOf: displayName(played[0]),
        });
      leaving.forEach((champion) => fled.push({ champion, at: match.playedAt, reason: "fled" }));
      // Chaque champion qui sort coûte toute sa valeur, quelle que soit la raison.
      removed.forEach((champion) => {
        points.lost += penaltyOf(champion);
      });
      team = team.filter((champion) => !removed.includes(champion));
    }

    // Bonus d'équipe : seuls comptent les champions encore là à la fin de la partie.
    if (match.win && !isSubstitute) {
      points.team += teamBonusPoints(team.filter((champion) => levelOf(champion) >= 2).length);
    }
    steps.push({
      at: match.playedAt,
      delta: pointsTotal(points) - pointsBefore,
      game: {
        champion: played[0]?.name ?? match.championName,
        win: match.win,
        ...(isSubstitute ? { substitute: true } : {}),
      },
    });
    games.push({
      match,
      championId: played[0]?.id ?? match.championName,
      championName: played[0] ? displayName(played[0]) : match.championName,
      substitute: isSubstitute,
      delta: pointsTotal(points) - pointsBefore,
      levelTo: match.win && played[0] ? levelOf(played[0]) : undefined,
      departed: fled
        .filter((item) => item.at === match.playedAt)
        .map((item) => ({ name: displayName(item.champion), reason: item.reason })),
      drop: drops.find((found) => found.matchId === match.id)?.item,
      moula: earned,
      ...(trinketBroken ? { trinketBroken } : {}),
      ...((boosted && loot?.item) || sacrificed
        ? {
            used: [
              ...(boosted && loot?.item ? [loot.item] : []),
              ...(sacrificed ? [sacrifice!.item] : []),
            ],
          }
        : {}),
    });
    if (!team.length) break;
  }

  const levelUps = team.flatMap((champion) =>
    levelOf(champion) > (levelBefore.get(champion.id) ?? 1)
      ? [{ name: displayName(champion), to: levelOf(champion) }]
      : [],
  );

  return {
    inventory: team,
    fled,
    levelUps,
    points,
    counted,
    possiblyMissed: (history.fetchedCount ?? matches.length) >= 20 && oldestMatch > oldestSynced,
    winStreak,
    streakReward,
    rewardEarned,
    exhausted: team.filter((champion) => exhaustedNow.has(champion.id)).map(displayName),
    rested: team.filter((champion) => restedNow.has(champion.id)).map(displayName),
    blocked,
    steps,
    drops,
    games,
    lootUsed,
    moula,
    sacrificesUsed,
    pendingSacrifice,
  };
}

type SyncReport = {
  tone: "ok" | "warn" | "error";
  title: string;
  lines: { kind: "fled" | "level" | "points" | "info"; text: string }[];
  goToHistory?: boolean;
};

function buildSyncReport(
  outcome: SyncOutcome,
  scoreAfter: number,
  lastChance = false,
): SyncReport {
  const lines: SyncReport["lines"] = [];

  outcome.fled.forEach(({ champion, reason, insteadOf }) =>
    lines.push({
      kind: "fled",
      text:
        reason === "defeat"
          ? `${displayName(champion)} a perdu la game et quitte l'équipe.`
          : reason === "overexposed"
            ? `${displayName(champion)} a dépassé ${maxFatigueOf(champion)} de fatigue : supprimé.`
            : reason === "exhausted"
              ? `${displayName(champion)} a été joué alors qu'il était épuisé : mort d'épuisement.`
              : reason === "sacrificed"
              ? `${displayName(champion)} est sacrifié à la place de ${insteadOf}, qui reste dans l'équipe.`
              : `Votre champion ${displayName(champion)} s'est enfui car il s'est senti délaissé.`,
    }),
  );
  outcome.games.forEach((game) => {
    const def = game.trinketBroken ? itemDef(game.trinketBroken) : undefined;
    if (!def) return;
    lines.push({
      kind: "level",
      text: `${def.icon} ${def.name} : ${game.championName} survit à la défaite, le trinket est brisé.`,
    });
  });
  outcome.levelUps.forEach(({ name, to }) =>
    lines.push({ kind: "level", text: `${name} passe au niveau ${to}.` }),
  );
  if (SHOW_ITEMS) outcome.drops.forEach(({ item, badge, win }) => {
    const def = itemDef(item);
    if (!def) return;
    lines.push({
      kind: "level",
      text: `Objet trouvé${badge ? ` (victoire ${badge})` : win ? "" : " malgré la défaite"} : ${def.icon} ${def.name}. Utilise-le depuis l'onglet Inventaire.`,
    });
  });
  const delta = pointsTotal(outcome.points);
  if (outcome.counted && (delta !== 0 || scoreAfter !== 0)) {
    const parts = [
      outcome.points.wins ? `victoires ${signed(outcome.points.wins)}` : null,
      outcome.points.levelUps ? `niveaux ${signed(outcome.points.levelUps)}` : null,
      outcome.points.team ? `équipe ${signed(outcome.points.team)}` : null,
      outcome.points.losses ? `défaites ${signed(-outcome.points.losses)}` : null,
      outcome.points.lost ? `champions perdus ${signed(-outcome.points.lost)}` : null,
    ].filter(Boolean);
    lines.push({
      kind: "points",
      text: `${signed(delta)} points (${parts.join(", ")}) · score de la run : ${scoreAfter}`,
    });
  }
  if (!outcome.inventory.length) {
    lines.push(
      lastChance
        ? {
            kind: "fled",
            text: "Ton dernier champion est tombé, mais la roue de cette défaite peut sauver la run : lance-la. Si elle ne capture personne, la run est terminée.",
          }
        : { kind: "info", text: "Ton équipe est vide : la run est terminée." },
    );
  }
  outcome.inventory
    .filter((champion) => boredomAtRisk(champion.boredom, maxBoredomOf(champion)))
    .forEach((champion) =>
      lines.push({
        kind: "info",
        text: `${displayName(champion)} s'ennuie (${champion.boredom}/${maxBoredomOf(champion)}) : joue-le avant qu'il ne s'enfuie.`,
      }),
    );
  outcome.exhausted.forEach((name) =>
    lines.push({
      kind: "fled",
      text: `${name} est épuisé : tu ne peux plus le jouer tant que sa fatigue n'est pas retombée à 0.`,
    }),
  );
  outcome.rested.forEach((name) =>
    lines.push({ kind: "level", text: `${name} s'est reposé : il peut de nouveau être joué.` }),
  );
  outcome.inventory
    .filter(
      (champion) =>
        !champion.exhausted && champion.streak > 0 &&
        overexposureAtRisk(champion.overexposure, maxFatigueOf(champion)),
    )
    .forEach((champion) =>
      lines.push({
        kind: "info",
        text: `${displayName(champion)} est fatigué (${champion.overexposure}/${maxFatigueOf(champion)}) : encore une partie d'affilée avec lui et il sera épuisé.`,
      }),
    );
  // Toute l'équipe épuisée : rappel de qui peut encore être joué.
  if (outcome.inventory.length > 1 && outcome.inventory.every((champion) => champion.exhausted)) {
    const allowed = playableIds(outcome.inventory);
    lines.push({
      kind: "info",
      text: `Toute l'équipe est épuisée : seul${allowed.size > 1 ? "s" : ""} ${outcome.inventory
        .filter((champion) => allowed.has(champion.id))
        .map((champion) => displayName(champion))
        .join(", ")} peu${allowed.size > 1 ? "vent" : "t"} être joué${allowed.size > 1 ? "s" : ""}.`,
    });
  }
  if (outcome.possiblyMissed) {
    lines.push({
      kind: "info",
      text: "Plus de 20 parties se sont écoulées depuis la dernière synchronisation : certaines ont pu être manquées.",
    });
  }

  if (!outcome.counted) {
    return {
      tone: "ok",
      title: "Rien de nouveau",
      lines: [
        {
          kind: "info",
          text: "Aucune nouvelle partie avec un champion de ton équipe depuis la dernière synchronisation.",
        },
        ...lines,
      ],
    };
  }
  return {
    tone: outcome.fled.length || outcome.exhausted.length ? "warn" : "ok",
    title: `${outcome.counted} partie${outcome.counted > 1 ? "s" : ""} prise${outcome.counted > 1 ? "s" : ""} en compte`,
    lines,
  };
}

// Illustrations des objets (public/items/<id>.svg). Un objet sans illustration (ajouté depuis
// Supabase par exemple) garde son emoji.
const ITEM_IMAGES = new Set([
  "potion",
  "remedy",
  "tibbers",
  "elixir",
  "superball",
  "masterball",
  "overmegabrokenball",
  "shinypotion",
  "mvp",
  "ballsac",
  "praynspray",
  "dyson",
  "scapehen",
  ...Object.keys(TRINKET_POWERS),
]);

// Description d'un objet ; pour un trinket, son bonus et son malus sur deux lignes.
function ItemDescription({ item }: { item: ItemDef }) {
  const power = isTrinket(item) ? TRINKET_POWERS[item.id] : undefined;
  if (!power) return <>{item.description}</>;
  return (
    <span className="trinket-text">
      <b className="trinket-bonus">Bonus : {power.bonus}</b>
      <b className="trinket-malus">Malus : {power.malus}</b>
    </span>
  );
}

// Sorte d'objet, pour sa couleur : ball (rouge), potion shiny (irisée), pot-de-vin (or), autre
// potion (vert d'eau).
const itemKind = (item: ItemDef) =>
  isTrinket(item)
    ? "trinket"
    : isBall(item)
    ? "ball"
    : isShinyPotion(item)
      ? "shiny"
      : isBribe(item)
        ? "bribe"
        : isRepel(item)
          ? "repel"
          : isLoot(item)
            ? "loot"
            : isSacrifice(item)
              ? "sacrifice"
              : "potion";

// Effet d'un objet à activer, pour l'annonce d'activation et le bandeau « actif ».
const activeEffect = (item: ItemDef) =>
  isLoot(item)
    ? `${lootPercent(item)} % de chance de trouver un objet à chacune de tes ${LOOT_GAMES} prochaines parties, victoire ou défaite`
    : isRepel(item)
    ? "repousse un champion de la roue de ta prochaine partie, avant de la lancer"
    : isPickBall(item)
    ? "pas de roue à ta prochaine partie : tu choisis toi-même le champion à capturer"
    : isBall(item)
    ? `${item.amount === null ? "capture assurée" : `+${ballBonus(item)} % de capture`} sur la roue de ta prochaine partie, victoire ou défaite`
    : isBribe(item)
      ? `${item.amount === null ? "MVP ou ACE assuré" : `+${bribeBonus(item)} points sur ta note`} à la fin de ta prochaine partie`
      : `${item.amount === null ? "shiny assuré" : `+${shinyBonus(item)} % de chance shiny`} pour le prochain champion obtenu (roue ou série de victoires)`;

// Effet d'un objet activé sur la partie qui l'a consommé (récap de fin de partie).
const usedEffect = (item: ItemDef) =>
  isSacrifice(item)
    ? "un autre champion sacrifié à la place de celui qui a joué"
    : isLoot(item)
    ? `${lootPercent(item)} % de chance de trouver un objet`
    : isRepel(item)
      ? "un champion à repousser de la roue"
      : isPickBall(item)
        ? "capture au choix, sans roue"
        : isBall(item)
          ? item.amount === null
            ? "capture assurée sur la roue"
            : `+${ballBonus(item)} % de capture sur la roue`
          : isBribe(item)
            ? item.amount === null
              ? "MVP ou ACE assuré"
              : `+${bribeBonus(item)} points sur la note`
            : "utilisé";

// Bandeau des objets activés, sur toutes les pages, juste sous l'en-tête : une ligne par effet en
// cours (ball pour la prochaine partie, potion shiny pour le prochain champion).
// Bandeau « actif » du Dyson : sa chance d'objet et les parties qu'il lui reste.
function lootNote(active?: { item: string; left: number }): Record<string, string> | undefined {
  const def = active && itemDef(active.item);
  if (!active || !def) return undefined;
  return {
    [active.item]: `${lootPercent(def)} % de chance de trouver un objet par partie, victoire ou défaite · encore ${active.left} partie${active.left > 1 ? "s" : ""}`,
  };
}

// `notes` : précision ajoutée à l'effet d'un objet actif (parties restantes du Dyson…).
function ActiveItemsStrip({
  ids,
  notes = {},
  children,
}: {
  ids: (string | undefined)[];
  notes?: Record<string, string>;
  children?: React.ReactNode; // autres annonces (marchand)
}) {
  const actives = ids.flatMap((id) => {
    const def = id ? itemDef(id) : undefined;
    return def ? [def] : [];
  });
  if (!actives.length && !children) return null;
  return (
    <div className="active-strip" role="status" aria-label="Objets actifs">
      {/* Objets activés : leurs images sur une seule ligne, le détail au survol. */}
      {actives.length > 0 && (
        <div className="active-chips">
          <small className="active-chips-label">Actifs</small>
          <ul>
            {actives.map((item) => (
              <li key={item.id} className={`active-chip ${itemKind(item)}`}>
                {/* Pas cliquable : seulement le détail au survol (ou au focus clavier). */}
                <span
                  className="active-chip-art"
                  tabIndex={0}
                  aria-label={`${item.name} actif : ${notes[item.id] ?? activeEffect(item)}`}
                >
                  <ItemIcon item={item} size={38} title="" />
                </span>
                <span className="active-chip-tip" role="tooltip">
                  <small className={`item-rarity rarity-${item.rarity}`}>{RARITY_LABELS[item.rarity]}</small>
                  <strong>{item.name}</strong>
                  <span>{notes[item.id] ?? activeEffect(item)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </div>
  );
}

// Sac d'objets ouvert ou replié : préférence de l'appareil (localStorage), comme le thème.
const BAG_OPEN_STORAGE_KEY = "rift-vault-bag-open";

// Glisser-déposer pour ranger une liste de cases (objets du sac), comme les cartes de l'équipe :
// à la souris le glisser commence après quelques pixels, au doigt après un appui long. Chaque case
// porte data-sort-id et reste dans sa liste (son parent) ; `onMove` déplace `id` à la place de
// `overId`. Le clic qui suit un glisser est avalé, pour ne pas utiliser l'objet en le lâchant.
// `order` : ordre affiché, pour animer les autres cases vers leur nouvelle place.
// `drop` : cibles hors de la liste (cartes de l'équipe, pour un trinket). `target` renvoie l'élément
// visé sous le pointeur, mis en avant par data-drop-target ; `onDrop` est appelé au lâcher dessus.
function useDragSort(
  order: string[],
  onMove: (id: string, overId: string) => void,
  drop?: {
    target: (id: string, x: number, y: number) => HTMLElement | null;
    onDrop: (id: string, target: HTMLElement) => void;
  },
) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const drag = useRef<{
    id: string;
    el: HTMLElement;
    list: HTMLElement;
    pointerId: number;
    x: number;
    y: number;
    grabX: number;
    grabY: number;
    pointerX: number;
    pointerY: number;
    touch: boolean;
    active: boolean;
    timer?: number;
  } | null>(null);
  const flip = useRef<Map<string, DOMRect> | null>(null);
  const swallowClick = useRef(false);
  const dropTarget = useRef<HTMLElement | null>(null);
  const SETTLE = "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)";
  const cells = (list: HTMLElement) => [
    ...list.querySelectorAll<HTMLElement>(":scope > [data-sort-id]"),
  ];

  // Place la case saisie sous le pointeur, depuis sa place actuelle dans la liste.
  function place() {
    const current = drag.current;
    if (!current?.active) return;
    const box = current.list.getBoundingClientRect();
    const x = current.pointerX - box.left - current.grabX - current.el.offsetLeft;
    const y = current.pointerY - box.top - current.grabY - current.el.offsetTop;
    current.el.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.08)`;
  }

  // Met en avant la cible sous le pointeur (aucune si null).
  function aim(target: HTMLElement | null) {
    if (dropTarget.current === target) return;
    dropTarget.current?.removeAttribute("data-drop-target");
    target?.setAttribute("data-drop-target", "");
    dropTarget.current = target;
  }

  // Objet à déposer ailleurs : près du haut ou du bas de l'écran, la page défile toute seule.
  function autoScroll() {
    const current = drag.current;
    if (!current?.active || !drop) return;
    const EDGE = 80;
    const y = current.pointerY;
    const depth = y < EDGE ? y - EDGE : Math.max(y - (window.innerHeight - EDGE), 0);
    if (depth) {
      window.scrollBy({ top: depth / 6, behavior: "instant" });
      place();
      aim(drop.target(current.id, current.pointerX, y));
    }
    requestAnimationFrame(autoScroll);
  }

  function start() {
    const current = drag.current;
    if (!current || current.active) return;
    current.active = true;
    // Capture seulement une fois le glisser lancé : un simple clic doit rester un clic.
    current.el.setPointerCapture?.(current.pointerId);
    current.el.style.transition = "none";
    current.el.style.zIndex = "20";
    place();
    setDraggingId(current.id);
    if (current.touch) navigator.vibrate?.(15);
    if (drop) requestAnimationFrame(autoScroll);
  }

  // `cancelled` : geste interrompu par le navigateur, rien n'est déposé.
  function end(cancelled = false) {
    const current = drag.current;
    const target = dropTarget.current;
    aim(null);
    if (current?.timer) window.clearTimeout(current.timer);
    drag.current = null;
    setDraggingId(null);
    if (!current?.active) return;
    if (target && !cancelled) drop?.onDrop(current.id, target);
    swallowClick.current = true;
    window.setTimeout(() => (swallowClick.current = false), 120);
    const el = current.el;
    el.style.transition = SETTLE;
    el.style.transform = "";
    const done = () => {
      el.style.transition = "";
      el.style.zIndex = "";
      el.removeEventListener("transitionend", done);
    };
    el.addEventListener("transitionend", done);
    window.setTimeout(done, 300);
  }

  function onPointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    const el = event.currentTarget;
    const list = el.parentElement;
    if (event.button !== 0 || !list || drag.current) return;
    const touch = event.pointerType === "touch";
    const box = list.getBoundingClientRect();
    drag.current = {
      id,
      el,
      list,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      grabX: event.clientX - box.left - el.offsetLeft,
      grabY: event.clientY - box.top - el.offsetTop,
      pointerX: event.clientX,
      pointerY: event.clientY,
      touch,
      active: false,
      timer: touch ? window.setTimeout(start, 300) : undefined,
    };
  }

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.pointerX = event.clientX;
    current.pointerY = event.clientY;
    if (!current.active) {
      const moved = Math.hypot(event.clientX - current.x, event.clientY - current.y);
      // Doigt qui bouge avant la fin de l'appui long : c'est un défilement, pas un glisser.
      if (current.touch && moved > 8) end();
      else if (!current.touch && moved > 6) start();
      return;
    }
    event.preventDefault();
    place();
    aim(drop?.target(current.id, event.clientX, event.clientY) ?? null);
    // Case survolée, d'après la place des cases dans la liste (sans leurs animations).
    const box = current.list.getBoundingClientRect();
    const px = event.clientX - box.left;
    const py = event.clientY - box.top;
    const over = cells(current.list).find(
      (el) =>
        el !== current.el &&
        px >= el.offsetLeft &&
        px < el.offsetLeft + el.offsetWidth &&
        py >= el.offsetTop &&
        py < el.offsetTop + el.offsetHeight,
    )?.dataset.sortId;
    if (!over) return;
    flip.current = new Map(
      cells(current.list).map((el) => [el.dataset.sortId ?? "", el.getBoundingClientRect()]),
    );
    onMove(current.id, over);
  }

  // Après un déplacement : chaque case repart de son ancienne position et glisse vers la nouvelle.
  const orderKey = order.join("|");
  useLayoutEffect(() => {
    const before = flip.current;
    flip.current = null;
    const current = drag.current;
    if (!before || !current) return;
    for (const el of cells(current.list)) {
      if (el === current.el) continue;
      const from = before.get(el.dataset.sortId ?? "");
      if (!from) continue;
      el.style.transition = "none";
      el.style.transform = "";
      const to = el.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (!dx && !dy) continue;
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      void el.offsetWidth;
      el.style.transition = SETTLE;
      el.style.transform = "";
    }
    place();
  }, [orderKey]);

  // Pendant un glisser au doigt, la page ne doit pas défiler.
  useEffect(() => {
    const block = (event: TouchEvent) => {
      if (drag.current?.active) event.preventDefault();
    };
    document.addEventListener("touchmove", block, { passive: false });
    return () => {
      document.removeEventListener("touchmove", block);
      drag.current = null;
      dropTarget.current?.removeAttribute("data-drop-target");
    };
  }, []);

  const cellProps = (id: string) => ({
    "data-sort-id": id,
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => onPointerDown(event, id),
    onPointerMove,
    onPointerUp: () => end(),
    onPointerCancel: () => end(true),
    onClickCapture: (event: React.MouseEvent) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event: React.MouseEvent) => {
      if (drag.current) event.preventDefault();
    },
  });
  return { draggingId, cellProps };
}

// Image (ou emoji) d'un objet, entourée d'un liseré à la couleur de sa rareté.
// Un trinket a un cadre octogonal épais, pour le distinguer des autres objets (carrés).
// `title` : infobulle native (la rareté par défaut ; "" quand une infobulle maison la remplace).
function ItemIcon({ item, size, title }: { item: ItemDef; size: number; title?: string }) {
  return (
    <span
      className={`item-frame rarity-${item.rarity}${isTrinket(item) ? " trinket-frame" : ""}`}
      title={title ?? RARITY_LABELS[item.rarity]}
    >
      {ITEM_IMAGES.has(item.id) ? (
        <img
          className="item-img"
          src={`${import.meta.env.BASE_URL}items/${item.id}.svg`}
          alt=""
          width={size}
          height={size}
          draggable={false}
        />
      ) : (
        item.icon
      )}
    </span>
  );
}

// Popup de la série de victoires : le joueur tire un champion aléatoire qui rejoint son équipe.
// Sac d'objets de la run, dans l'onglet Inventaire.
function ItemBagPanel({
  items,
  team,
  activeBall,
  activeShiny,
  activeBribe,
  activeRepel,
  activeLoot,
  order,
  onReorder,
  onUse,
  onActivate,
}: {
  items: ItemBag;
  team: InventoryChampion[];
  activeBall?: string;
  activeShiny?: string;
  activeBribe?: string;
  activeRepel?: string;
  activeLoot?: string;
  // Ordre rangé par le joueur (identifiants), et son enregistrement après un glisser-déposer.
  order?: string[];
  onReorder: (order: string[]) => void;
  onUse: (item: string, championId: string) => void;
  onActivate: (item: string) => void;
}) {
  const [using, setUsing] = useState<ItemDef | null>(null);
  const [notice, setNotice] = useState("");
  // Sac ouvert ou fermé : préférence gardée sur l'appareil, ouvert par défaut.
  const [open, setOpen] = useState(() => localStorage.getItem(BAG_OPEN_STORAGE_KEY) !== "0");
  const bodyId = useId();
  // Objet dont la bulle est ouverte par un appui au doigt (le prochain appui l'utilise).
  const [selected, setSelected] = useState<string | null>(null);
  const lastPointer = useRef("");
  const toggleOpen = () => setOpen((current) => !current);
  useEffect(() => {
    localStorage.setItem(BAG_OPEN_STORAGE_KEY, open ? "1" : "0");
  }, [open]);
  // Objets possédés, dans l'ordre rangé par le joueur ; un objet jamais rangé va à la fin.
  const rank = (id: string) => {
    const index = order?.indexOf(id) ?? -1;
    return index < 0 ? Infinity : index;
  };
  const owned = ITEMS.filter((item) => (items[item.id] ?? 0) > 0)
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item.id) - rank(b.item.id) || a.index - b.index)
    .map(({ item }) => item);
  const ownedIds = owned.map((item) => item.id);
  // Trinket glissé sur la carte d'un champion : même validation qu'après un choix dans la liste.
  const championOf = (id: string, card: HTMLElement) => {
    const item = itemDef(id);
    const champion = team.find((other) => other.id === card.dataset.inventoryId);
    return item && isTrinket(item) && champion && itemUsable(item, champion)
      ? { item, champion }
      : null;
  };
  const trinketDrop = {
    target: (id: string, x: number, y: number) => {
      const card = document
        .elementsFromPoint(x, y)
        .map((el) => el.closest<HTMLElement>("[data-inventory-id]"))
        .find((el) => el !== null);
      return card && championOf(id, card) ? card : null;
    },
    onDrop: (id: string, card: HTMLElement) => {
      const choice = championOf(id, card);
      if (!choice) return;
      setNotice("");
      setSelected(null);
      setConfirming(choice);
    },
  };
  const { draggingId, cellProps } = useDragSort(ownedIds, (id, overId) => {
    const next = [...ownedIds];
    const from = next.indexOf(id);
    const to = next.indexOf(overId);
    if (from < 0 || to < 0) return;
    next.splice(to, 0, ...next.splice(from, 1));
    // Les objets plus possédés gardent leur place à la fin, pour la retrouver s'ils reviennent.
    onReorder([...next, ...(order ?? []).filter((other) => !next.includes(other))]);
  }, trinketDrop);
  // Objet à valider avant d'être utilisé : activé, ou utilisé sur le champion choisi.
  const [confirming, setConfirming] = useState<{
    item: ItemDef;
    champion?: InventoryChampion;
  } | null>(null);

  // Trois parties : les balls, les potions (et autres objets à usage unique), puis les trinkets.
  const groups = [
    {
      key: "balls",
      title: "Balls",
      hint: "À activer pour la prochaine partie",
      list: owned.filter(isBall),
      empty: "Aucune ball pour l'instant.",
    },
    {
      key: "potions",
      title: "Potions",
      hint: "Sur un champion, ou pour le prochain obtenu",
      list: owned.filter((item) => !isBall(item) && !isTrinket(item)),
      empty: "Aucune potion pour l'instant.",
    },
    {
      key: "trinkets",
      title: "Trinkets",
      hint: "À glisser sur un champion, un seul chacun",
      list: owned.filter(isTrinket),
      empty: "Aucun trinket pour l'instant.",
    },
  ];
  const total = owned.reduce((sum, item) => sum + (items[item.id] ?? 0), 0);

  // Une case par objet, avec seulement son image et sa quantité. Survol (ou focus clavier) : bulle
  // avec nom, description et action. Clic : active l'objet (ball, potion shiny) ou ouvre le choix
  // du champion. Au doigt, sans survol, un premier appui montre la bulle et le second agit.
  function renderItem(item: ItemDef) {
    const activable = isActivable(item);
    // Rien à faire depuis le sac : l'objet se propose tout seul après une défaite.
    const passive = isSacrifice(item);
    const taken = isBall(item)
      ? activeBall
      : isBribe(item)
        ? activeBribe
        : isRepel(item)
          ? activeRepel
          : isLoot(item)
            ? activeLoot
            : activeShiny;
    const usable = activable ? !taken : team.some((champion) => itemUsable(item, champion));
    const tipId = `${bodyId}-${item.id}`;
    const action = passive
      ? "Garde-la au chaud : elle se propose toute seule après une défaite"
      : !usable
      ? activable
        ? isBall(item)
          ? "Une ball est déjà active pour la prochaine partie"
          : isBribe(item)
            ? "Un pot-de-vin est déjà versé pour la prochaine partie"
            : isRepel(item)
              ? "Un Spray n' Pray est déjà prêt pour la prochaine partie"
              : isLoot(item)
                ? "Un Dyson aspire déjà les objets de tes prochaines parties"
              : "Une potion shiny est déjà active pour le prochain champion"
        : isTrinket(item)
          ? "Aucun champion ne peut le porter"
          : "Aucun champion n'en a besoin pour l'instant"
      : activable
        ? "Clic : activer"
        : isTrinket(item)
          ? "Glisse-le sur un champion, ou clic"
          : "Clic : choisir le champion";
    return (
      <li
        key={item.id}
        className={draggingId === item.id ? "dragging" : undefined}
        title={
          isTrinket(item)
            ? "Glisser sur un champion pour l'équiper"
            : "Glisser pour changer l'ordre"
        }
        {...cellProps(item.id)}
      >
        <button
          type="button"
          className={`item-tile ${itemKind(item)}${usable || passive ? "" : " unusable"}${
            selected === item.id ? " selected" : ""
          }`}
          aria-disabled={!usable && !passive}
          aria-describedby={tipId}
          aria-label={`${item.name}, ${items[item.id]} en stock`}
          onPointerDown={(event) => (lastPointer.current = event.pointerType)}
          onBlur={() => setSelected((current) => (current === item.id ? null : current))}
          onClick={() => {
            if (lastPointer.current === "touch" && selected !== item.id) {
              setSelected(item.id);
              return;
            }
            lastPointer.current = "";
            setSelected(null);
            if (!usable) return;
            setNotice("");
            if (!activable) {
              setUsing(item);
              return;
            }
            setConfirming({ item });
          }}
        >
          <ItemIcon item={item} size={72} />
          <b className="item-tile-count" aria-hidden="true">
            ×{items[item.id]}
          </b>
          <span className="item-tip" role="tooltip" id={tipId}>
            <strong>{item.name}</strong>
            <small className={`item-rarity rarity-${item.rarity}`}>
              {RARITY_LABELS[item.rarity]}
            </small>
            <span>
              <ItemDescription item={item} />
            </span>
            <em>{action}</em>
          </span>
        </button>
      </li>
    );
  }

  return (
    <section className={`item-bag${open ? "" : " closed"}`} aria-label="Sac d'objets">
      {/* Un clic n'importe où sur l'en-tête ouvre ou ferme le sac ; le bouton sert au clavier. */}
      <header className="item-bag-head" onClick={toggleOpen}>
        <button
          type="button"
          className="item-bag-title"
          aria-expanded={open}
          aria-controls={bodyId}
          title={open ? "Cacher le sac" : "Afficher le sac"}
        >
          <span className="item-bag-badge" aria-hidden="true">
            <img src={`${import.meta.env.BASE_URL}satchel.svg`} alt="" width={44} height={44} />
          </span>
          <span>
            <span className="eyebrow">SAC D'OBJETS</span>
            <strong>
              {total ? `${total} objet${total > 1 ? "s" : ""}` : "Vide pour l'instant"}
            </strong>
          </span>
        </button>
        <ul className="item-bag-rules">
          <li>{formatPercent(ITEM_DROP_PERCENT)} par victoire</li>
          <li>{formatPercent(DEFEAT_ITEM_DROP_PERCENT)} par défaite</li>
          <li>Garanti en MVP / ACE</li>
          <li>ARAM comprises</li>
          <li>Gardé entre les runs</li>
        </ul>
        <span className="item-bag-chevron" aria-hidden="true" />
      </header>

      {/* Contenu repliable (les objets actifs restent visibles au-dessus, même sac fermé). */}
      <div className="item-bag-body" id={bodyId} aria-hidden={!open}>
        <div className="item-bag-inner">
          <div className={`item-bag-groups${draggingId ? " is-dragging" : ""}`}>
            {groups.map((group) => (
              <div className={`item-bag-group ${group.key}`} key={group.key}>
                <h3>
                  {group.title}
                  <em>{group.list.reduce((sum, item) => sum + (items[item.id] ?? 0), 0)}</em>
                  <span>{group.hint}</span>
                </h3>
                {group.list.length ? (
                  <ul>{group.list.map(renderItem)}</ul>
                ) : (
                  <div className="item-bag-slot-empty">
                    <span className="item-slot-empty" aria-hidden="true" />
                    <p>{group.empty}</p>
                  </div>
                )}
              </div>
            ))}
          </div>
          {!total && (
            <p className="item-bag-empty">
              Joue des parties pour trouver des objets : {formatPercent(ITEM_DROP_PERCENT)} par
              victoire (garanti en MVP / ACE), {formatPercent(DEFEAT_ITEM_DROP_PERCENT)} par défaite.
            </p>
          )}
          {notice && (
            <p className="item-bag-notice" role="status">
              <Icon name="check" size={15} />
              {notice}
            </p>
          )}
        </div>
      </div>
      {using && (
        <ItemUseDialog
          item={using}
          team={team}
          onPick={(champion) => {
            setConfirming({ item: using, champion });
            setUsing(null);
          }}
          onClose={() => setUsing(null)}
        />
      )}
      {confirming && (
        <ItemConfirmDialog
          item={confirming.item}
          champion={confirming.champion}
          onConfirm={() => {
            const { item, champion } = confirming;
            setConfirming(null);
            if (champion) {
              onUse(item.id, champion.id);
              if (isTrinket(item)) {
                setNotice(`${item.icon} ${item.name} posé sur ${displayName(champion)}.`);
                return;
              }
              const after = applyItem(item, champion);
              setNotice(
                `${item.icon} ${item.name} utilisé sur ${displayName(champion)} : fatigue ${after.overexposure}/${maxFatigueOf(champion)}, ennui ${after.boredom}/${maxBoredomOf(champion)}${champion.exhausted && !after.exhausted ? ", il n'est plus épuisé" : ""}.`,
              );
            } else {
              onActivate(item.id);
              setNotice(`${item.icon} ${item.name} activée : ${activeEffect(item)}.`);
            }
          }}
          onBack={
            confirming.champion
              ? () => {
                  setUsing(confirming.item);
                  setConfirming(null);
                }
              : undefined
          }
          onClose={() => setConfirming(null)}
        />
      )}
    </section>
  );
}

// Répliques du marchand : à son arrivée (une par passage), après un achat, et quand il n'a plus rien.
const MERCHANT_GREETINGS = [
  "Approche, approche ! Que des objets d'origine… presque contrôlée.",
  "Tout est garanti… jusqu'à ce que tu sortes de la boutique.",
  "Ta moula sent bon d'ici. Fais-la tourner !",
  "Je ne reste pas longtemps : une partie, et je reprends la route.",
  "Prix d'ami. Enfin, d'ami de passage.",
];
const MERCHANT_THANKS = [
  "Excellent choix ! Pas de remboursement, évidemment.",
  "Hé hé… tu ne le regretteras pas. Probablement.",
  "Un plaisir de faire affaire avec toi !",
];
const MERCHANT_REROLLS = [
  "Rien ne te plaît ? Attends, j'ai d'autres trésors au fond de la charrette…",
  "Nouvel arrivage ! Tout frais, ou presque.",
  "Léon a toujours un dernier tour dans son sac !",
];

// Boutique du marchand : son portrait et sa réplique, la bourse du joueur, puis ses offres sur
// une étagère (image à la rareté, prix en moula, tampon « Vendu »).
function MerchantDialog({
  merchant,
  moula,
  bag,
  order,
  onBuy,
  onSell,
  onReroll,
  onClose,
}: {
  merchant: Merchant;
  moula: number;
  bag: ItemBag; // sac du joueur, pour l'onglet « Vendre »
  order?: string[]; // ordre rangé du sac
  onBuy: (index: number) => void;
  onSell: (item: string) => void;
  onReroll: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"buy" | "sell">("buy");
  // Objets du sac, dans l'ordre rangé par le joueur.
  const rank = (id: string) => {
    const index = order?.indexOf(id) ?? -1;
    return index < 0 ? Infinity : index;
  };
  const owned = ITEMS.filter((item) => (bag[item.id] ?? 0) > 0)
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item.id) - rank(b.item.id) || a.index - b.index)
    .map(({ item }) => item);
  const ownedCount = owned.reduce((sum, item) => sum + (bag[item.id] ?? 0), 0);
  const [line, setLine] = useState(
    () => MERCHANT_GREETINGS[Math.floor(stableRandom(String(merchant.at)) * MERCHANT_GREETINGS.length)],
  );
  const left = merchant.offers.filter((offer) => !offer.sold).length;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function sell(item: ItemDef) {
    onSell(item.id);
    setLine(
      `${item.name} ? Hmm… je t'en donne ${formatMoula(sellPriceOf(item))}, et c'est déjà généreux.`,
    );
  }

  function reroll() {
    onReroll();
    setLine(MERCHANT_REROLLS[Math.floor(Math.random() * MERCHANT_REROLLS.length)]);
  }

  function buy(index: number) {
    onBuy(index);
    setLine(
      left <= 1
        ? "Tu as tout raflé ! Je n'ai plus qu'à refaire mon stock."
        : MERCHANT_THANKS[Math.floor(Math.random() * MERCHANT_THANKS.length)],
    );
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal merchant-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="merchant-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>

        <header className="merchant-head">
          <div className="merchant-portrait">
            <img src={`${import.meta.env.BASE_URL}merchant.png`} alt={MERCHANT_NAME} />
          </div>
          <div className="merchant-intro">
            <div className="eyebrow">L'ÉCHOPPE DE PASSAGE</div>
            <h2 id="merchant-title">{MERCHANT_NAME}</h2>
            <p className="merchant-bubble" aria-live="polite">
              {line}
            </p>
            <div className="merchant-purse">
              <MoulaCoin size={26} />
              <span>
                <strong>{formatMoula(moula)}</strong> moula
              </span>
              <em>Il repart après ta prochaine partie</em>
            </div>
          </div>
        </header>

        <div className="merchant-tabs" role="tablist" aria-label="Boutique">
          <button
            role="tab"
            aria-selected={tab === "buy"}
            className={tab === "buy" ? "active" : ""}
            onClick={() => setTab("buy")}
          >
            Acheter <em>{left}</em>
          </button>
          <button
            role="tab"
            aria-selected={tab === "sell"}
            className={tab === "sell" ? "active" : ""}
            onClick={() => setTab("sell")}
          >
            Vendre <em>{ownedCount}</em>
          </button>
        </div>

        {tab === "sell" ? (
          owned.length ? (
            <>
              <p className="merchant-sell-hint">
                Il rachète tes objets à {Math.round(MERCHANT_BUYBACK * 100)} % de leur prix, un à la fois.
              </p>
              <ul className="merchant-offers merchant-sell">
                {owned.map((item) => (
                  <li key={item.id} className={`merchant-offer rarity-${item.rarity}`}>
                    <span className="merchant-art">
                      <ItemIcon item={item} size={72} />
                      <b className="merchant-count">×{bag[item.id]}</b>
                    </span>
                    <small className={`item-rarity rarity-${item.rarity}`}>{RARITY_LABELS[item.rarity]}</small>
                    <strong>{item.name}</strong>
                    <p>
                      Prix d'achat {formatMoula(item.price)}
                    </p>
                    <button className="merchant-buy merchant-sell-button" onClick={() => sell(item)}>
                      Vendre <MoulaCoin size={18} />+{formatMoula(sellPriceOf(item))}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="merchant-empty">Ton sac est vide : rien à revendre pour l'instant.</p>
          )
        ) : (
        <>
        <div className="merchant-reroll">
          <span>Ses offres ne te plaisent pas ? Léon peut renouveler tout son étalage.</span>
          <button
            type="button"
            className="merchant-buy merchant-reroll-button"
            onClick={reroll}
            disabled={moula < MERCHANT_REROLL_PRICE}
            title={
              moula < MERCHANT_REROLL_PRICE
                ? `Il te manque ${MERCHANT_REROLL_PRICE - moula} moula`
                : "Remplace toutes les offres (même celles déjà achetées)"
            }
          >
            🎲 Renouveler <MoulaCoin size={18} />
            {formatMoula(MERCHANT_REROLL_PRICE)}
          </button>
        </div>
        <ul className="merchant-offers">
          {merchant.offers.map((offer, index) => {
            const def = itemDef(offer.item);
            if (!def) return null;
            const short = moula < def.price;
            return (
              <li
                key={`${merchant.rolls ?? 0}-${offer.item}-${index}`}
                className={`merchant-offer rarity-${def.rarity}${offer.sold ? " sold" : ""}${
                  !offer.sold && short ? " short" : ""
                }`}
                style={{ animationDelay: `${index * 70}ms` }}
              >
                <span className="merchant-art">
                  <ItemIcon item={def} size={84} />
                  {offer.sold && <b className="merchant-stamp">Vendu</b>}
                </span>
                <small className={`item-rarity rarity-${def.rarity}`}>{RARITY_LABELS[def.rarity]}</small>
                <strong>{def.name}</strong>
                <p>
                  <ItemDescription item={def} />
                </p>
                <button
                  className="merchant-buy"
                  onClick={() => buy(index)}
                  disabled={offer.sold || short}
                  title={short && !offer.sold ? `Il te manque ${def.price - moula} moula` : undefined}
                >
                  {offer.sold ? (
                    "Acheté"
                  ) : (
                    <>
                      <MoulaCoin size={18} />
                      {formatMoula(def.price)}
                    </>
                  )}
                </button>
                {short && !offer.sold && (
                  <em className="merchant-missing">Il manque {formatMoula(def.price - moula)}</em>
                )}
              </li>
            );
          })}
        </ul>
        </>
        )}
        <div className="merchant-shelf" aria-hidden="true" />
      </div>
    </div>
  );
}

// Validation avant d'utiliser un objet : son nom, ce qu'il va faire, puis Activer (objet à effet
// différé) ou Utiliser (sur un champion), à côté d'Annuler. Sur un champion, l'effet est détaillé
// (jauges avant → après).
function ItemConfirmDialog({
  item,
  champion,
  onConfirm,
  onBack,
  onClose,
}: {
  item: ItemDef;
  champion?: InventoryChampion;
  onConfirm: () => void;
  onBack?: () => void; // retour au choix du champion
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const after = champion ? applyItem(item, champion) : undefined;
  const worn = champion?.trinket ? itemDef(champion.trinket) : undefined;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal item-modal item-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="item-confirm-title"
        aria-describedby="item-confirm-effect"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="item-confirm-art">
          <ItemIcon item={item} size={88} />
          {champion && (
            <>
              <span className="item-confirm-arrow" aria-hidden="true">
                →
              </span>
              <img src={imageUrl(champion.id)} alt="" />
            </>
          )}
        </div>
        <h2 id="item-confirm-title">{item.name}</h2>
        <p id="item-confirm-effect">
          {champion && isTrinket(item) ? (
            <>
              Sur <strong>{displayName(champion)}</strong>
              <ItemDescription item={item} />
              {worn && (
                <strong className="trinket-warning">
                  {worn.name}, qu'il porte déjà, sera détruit.
                </strong>
              )}
              Une fois posé, il ne revient plus dans le sac.
            </>
          ) : champion && after ? (
            <>
              Sur <strong>{displayName(champion)}</strong> : fatigue {champion.overexposure} → <strong>{after.overexposure}</strong>/
              {maxFatigueOf(champion)} · Ennui {champion.boredom} → <strong>{after.boredom}</strong>/
              {maxBoredomOf(champion)}
              {champion.exhausted && !after.exhausted ? " · il n'est plus épuisé" : ""}
            </>
          ) : (
            <>
              {activeEffect(item).replace(/^./, (letter) => letter.toUpperCase())}. L'objet quitte
              le sac dès l'activation.
            </>
          )}
        </p>
        <div className="item-confirm-actions">
          <div className="item-confirm-buttons">
            <button className="primary-button" onClick={onConfirm} autoFocus>
              <Icon name="check" />
              {champion ? (isTrinket(item) ? "Poser" : "Utiliser") : "Activer"}
            </button>
            <button className="secondary-button" onClick={onClose}>
              Annuler
            </button>
          </div>
          {onBack && (
            <button className="wheel-link" onClick={onBack}>
              Choisir un autre champion
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ItemUseDialog({
  item,
  team,
  onPick,
  onClose,
}: {
  item: ItemDef;
  team: InventoryChampion[];
  onPick: (champion: InventoryChampion) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal item-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="item-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <ItemIcon item={item} size={22} /> {item.name.toUpperCase()}
        </div>
        <h2 id="item-title">Sur quel champion ?</h2>
        <p>
          <ItemDescription item={item} />
        </p>
        <ul className="item-targets">
          {team.map((champion) => {
            const usable = itemUsable(item, champion);
            return (
              <li key={champion.id}>
                <button
                  onClick={() => onPick(champion)}
                  disabled={!usable}
                  title={
                    usable
                      ? `Utiliser sur ${displayName(champion)}`
                      : isTrinket(item)
                        ? "Le porte déjà"
                        : "N'en a pas besoin"
                  }
                >
                  <img src={imageUrl(champion.id)} alt="" />
                  <span>
                    <strong>{displayName(champion)}</strong>
                    <small>
                      {champion.exhausted ? "Épuisé · " : ""}Fatigue {champion.overexposure}/
                      {maxFatigueOf(champion)} · Ennui {champion.boredom}/{maxBoredomOf(champion)}
                      {isTrinket(item) && champion.trinket && itemDef(champion.trinket)
                        ? ` · porte ${itemDef(champion.trinket)?.name}`
                        : ""}
                    </small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

// Image du trinket porté, sur la carte du champion dans l'inventaire.
function TrinketBadge({
  champion,
  item,
  onOpen,
}: {
  champion: InventoryChampion;
  item: ItemDef;
  onOpen: () => void;
}) {
  return (
    <button
      className="trinket-badge"
      onClick={onOpen}
      aria-label={`Trinket de ${displayName(champion)} : ${item.name}`}
      title={`${item.name}\n${item.description}`}
    >
      <ItemIcon item={item} size={44} title="" />
    </button>
  );
}

// Trinket porté par un champion (clic sur son image dans l'inventaire) : bonus, malus, destruction.
function TrinketDialog({
  champion,
  item,
  onDestroy,
  onClose,
}: {
  champion: InventoryChampion;
  item: ItemDef;
  onDestroy: () => void;
  onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal item-modal item-confirm"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trinket-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="item-confirm-art">
          <ItemIcon item={item} size={88} />
        </div>
        <h2 id="trinket-title">{item.name}</h2>
        <p>
          Porté par <strong>{displayName(champion)}</strong>
          <ItemDescription item={item} />
          Il est perdu si le champion quitte l'équipe.
        </p>
        <div className="item-confirm-buttons">
          <button className="primary-button" onClick={onClose} autoFocus>
            Garder
          </button>
          <button
            className="secondary-button"
            onClick={() => (confirming ? onDestroy() : setConfirming(true))}
          >
            <Icon name="trash" size={16} />
            {confirming ? "Confirmer la destruction" : "Détruire"}
          </button>
        </div>
      </div>
    </div>
  );
}

// inDex : déjà dans le LoLdex avant cette récompense.
type StreakReward = Champion & { shiny?: boolean; shinyChance?: number; inDex?: boolean };

function StreakRewardDialog({
  teamFull,
  onDraw,
  onClose,
}: {
  teamFull: boolean;
  onDraw: () => StreakReward | null;
  onClose: () => void;
}) {
  const [drawn, setDrawn] = useState<StreakReward | null>(
    null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function draw() {
    if (drawn) return;
    const champion = onDraw();
    if (champion) setDrawn(champion);
    else setFailed(true);
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal wheel-modal streak-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="streak-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <Icon name="star" size={16} />
          SÉRIE DE {STREAK_FOR_REWARD} VICTOIRES
        </div>
        <h2 id="streak-title">
          {drawn
            ? `${drawn.shiny ? "✨ " : ""}${drawn.name}${drawn.shiny ? " shiny" : ""} te rejoint !`
            : "Tu es en feu !"}
        </h2>

        {drawn ? (
          <>
            <ChampionCard champion={drawn} index={0} compact shiny={drawn.shiny} />
            <DexStatus name={drawn.name} known={Boolean(drawn.inDex)} />
            {drawn.shiny && (
              <p className="shiny-announce">
                ✨ Version shiny ! Seulement {formatPercent(drawn.shinyChance ?? SHINY_PERCENT)} de
                chance
                {(drawn.shinyChance ?? SHINY_PERCENT) > SHINY_PERCENT
                  ? " avec ta potion"
                  : " à chaque capture"}
                . Il arrive directement niveau {SHINY_START_LEVEL}.
              </p>
            )}
            <p className="wheel-hint">
              Ajouté à l'inventaire. Ta série de victoires repart de 0.
            </p>
            <button className="wheel-link" onClick={onClose}>
              Fermer
            </button>
          </>
        ) : (
          <>
            <p className="wheel-hint">
              {STREAK_FOR_REWARD} victoires d'affilée : tu gagnes le droit de tirer un champion au
              hasard parmi tous les champions du jeu. Il rejoint directement ton équipe.
            </p>
            {teamFull || failed ? (
              <p className="inventory-notice">
                Ton équipe est complète. Supprime un champion pour libérer une place, puis tire ta
                récompense depuis l'inventaire : elle reste disponible.
              </p>
            ) : (
              <button className="primary-button" onClick={draw}>
                <Icon name="dice" />
                Tirer mon champion
              </button>
            )}
            <button className="wheel-link" onClick={onClose}>
              Plus tard
            </button>
          </>
        )}
      </div>
      {drawn && <WheelCelebration kind="confetti" />}
    </div>
  );
}

function FledDialog({ fled, onClose }: { fled: FledChampion[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const plural = fled.length > 1;
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal fled-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="fled-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="eyebrow">
          <Icon name="flag" size={16} />
          {plural ? "DÉPARTS" : "DÉPART"}
        </div>
        <h2 id="fled-title">
          {fled.every((item) => item.reason === "defeat")
            ? plural
              ? "Des champions sont tombés au combat"
              : "Un champion est tombé au combat"
            : fled.every((item) => item.reason === "fled")
              ? plural
                ? "Des champions se sont enfuis"
                : "Un champion s'est enfui"
              : fled.every((item) => item.reason === "overexposed")
                ? plural
                  ? "Des champions sont fatigués"
                  : "Un champion est fatigué"
                : fled.every((item) => item.reason === "sacrificed")
                  ? plural
                    ? "Des champions ont été sacrifiés"
                    : "Un champion a été sacrifié"
                : fled.every((item) => item.reason === "exhausted")
                  ? plural
                    ? "Des champions sont morts d'épuisement"
                    : "Un champion est mort d'épuisement"
                  : "Des champions ont quitté l'équipe"}
        </h2>
        <ul className="fled-list">
          {fled.map(({ champion, reason, insteadOf }) => (
            <li key={champion.id}>
              <img src={imageUrl(champion.id)} alt="" />
              <div>
                <strong>{displayName(champion)}</strong>
                <p>
                  {reason === "defeat"
                    ? "Défaite sur la game : votre champion est perdu."
                    : reason === "overexposed"
                      ? `Fatigue au-delà de ${maxFatigueOf(champion)} : votre champion est supprimé.`
                      : reason === "exhausted"
                        ? "Joué alors qu'il était épuisé : votre champion est mort d'épuisement."
                        : reason === "sacrificed"
                        ? `Sacrifié à la place de ${insteadOf}, qui reste dans l'équipe.`
                        : "Votre champion s'est enfui car il s'est senti délaissé."}
                </p>
                <em>
                  Niv. {levelOf(champion)} · {champion.games} partie{champion.games > 1 ? "s" : ""}
                  {penaltyOf(champion) > 0 &&
                    ` · ${signed(-penaltyOf(champion))} points`}
                </em>
              </div>
            </li>
          ))}
        </ul>
        <button className="primary-button modal-add" onClick={onClose} autoFocus>
          Compris
        </button>
      </div>
    </div>
  );
}

// Récap de fin de synchro : une carte par partie comptée (résultat, stats, note, points, niveau,
// départs) avec l'objet trouvé, puis le total de la synchro.
const DEPARTED_LABEL: Record<FledChampion["reason"], string> = {
  defeat: "perdu au combat",
  fled: "s'est enfui (ennui)",
  overexposed: "trop fatigué",
  exhausted: "mort d'épuisement",
  sacrificed: "sacrifié à la place du champion joué",
};

// La Poule émissaire : après une défaite, choisir qui part à la place du champion joué. Pas de
// fermeture au clavier ni en cliquant à côté : refuser fait perdre le champion pour de bon.
function SacrificeDialog({
  item,
  request,
  onChoose,
}: {
  item: ItemDef;
  request: SacrificeRequest;
  onChoose: (championId: string | null) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const { champion, candidates } = request;
  const victim = candidates.find((candidate) => candidate.id === picked);
  const cost = (target: InventoryChampion) =>
    `Niv. ${levelOf(target)}${penaltyOf(target) > 0 ? ` · ${signed(-penaltyOf(target))} pts` : ""}`;
  const trinketText = (target: InventoryChampion) => {
    const worn = target.trinket ? itemDef(target.trinket) : undefined;
    return worn ? ` · porte ${worn.name}` : "";
  };

  return (
    <div className="modal-backdrop">
      <div
        className="modal item-modal sacrifice-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="sacrifice-title"
        aria-describedby="sacrifice-text"
      >
        <div className="item-confirm-art">
          <ItemIcon item={item} size={88} />
        </div>
        <h2 id="sacrifice-title">Qui sacrifier à la place de {displayName(champion)} ?</h2>
        <p id="sacrifice-text">
          Défaite avec <strong>{displayName(champion)}</strong> ({cost(champion)}
          {trinketText(champion)}). {item.name} peut faire porter le chapeau à un autre champion : il
          quitte l'équipe avec son trinket, et ses points de niveaux sont perdus.
        </p>
        <ul className="item-targets">
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <button
                type="button"
                aria-pressed={picked === candidate.id}
                onClick={() => setPicked(candidate.id)}
              >
                <img src={imageUrl(candidate.id)} alt="" />
                <span>
                  <strong>{displayName(candidate)}</strong>
                  <small>
                    {cost(candidate)}
                    {candidate.exhausted ? " · Épuisé" : ""}
                    {trinketText(candidate)}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="item-confirm-buttons">
          <button className="primary-button" disabled={!victim} onClick={() => onChoose(picked)}>
            {victim ? `Sacrifier ${displayName(victim)}` : "Choisis un champion"}
          </button>
          <button className="secondary-button" onClick={() => onChoose(null)}>
            Perdre {displayName(champion)} et garder l'objet
          </button>
        </div>
      </div>
    </div>
  );
}

function SyncRecapDialog({
  outcome,
  scoreAfter,
  catalog,
  onOpenBag,
  onClose,
}: {
  outcome: SyncOutcome;
  scoreAfter: number;
  catalog: Champion[];
  onOpenBag: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const games = outcome.games;
  if (!games.length) return null;
  const nameOf = (id: string) =>
    catalog.find((champion) => normalize(champion.id) === normalize(id))?.name ?? id;
  const idOf = (id: string) =>
    catalog.find((champion) => normalize(champion.id) === normalize(id))?.id ?? id;
  const delta = pointsTotal(outcome.points);
  const drops = SHOW_ITEMS ? games.filter((game) => game.drop && itemDef(game.drop)).length : 0;
  const single = games.length === 1;
  const won = games.filter((game) => game.match.win).length;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className={`modal recap-modal${single ? (games[0].match.win ? " win" : " loss") : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="recap-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <Icon name="check" size={16} />
          {single ? "RÉCAP DE LA PARTIE" : `RÉCAP DES ${games.length} PARTIES`}
        </div>
        <h2 id="recap-title">
          {single
            ? games[0].match.win
              ? "Victoire !"
              : "Défaite"
            : `${won} victoire${won > 1 ? "s" : ""}, ${games.length - won} défaite${
                games.length - won > 1 ? "s" : ""
              }`}
        </h2>

        <ol className="recap-list">
          {games.map((game) => {
            const { match } = game;
            const def = game.drop ? itemDef(game.drop) : undefined;
            const usedDefs = (game.used ?? []).flatMap((id) => {
              const item = itemDef(id);
              return item ? [item] : [];
            });
            const details = [
              queueLabels[match.queueId] ?? match.gameMode,
              positionLabels[match.position],
              formatDuration(match.durationSec),
            ].filter(Boolean);
            const ratio =
              match.deaths === 0
                ? "Parfait"
                : `${((match.kills + match.assists) / match.deaths).toFixed(2)} KDA`;
            return (
              <li key={match.id} className={`recap-game ${match.win ? "win" : "loss"}`}>
                <div className="recap-head">
                  <img src={imageUrl(idOf(game.championId))} alt="" />
                  <div className="recap-main">
                    <strong>
                      {nameOf(game.championName)}
                      {match.rating?.badge && (
                        <b className={`rating-badge ${match.rating.badge.toLowerCase()}`}>
                          {match.rating.badge}
                        </b>
                      )}
                      {game.substitute && <i className="recap-sub">Remplaçant</i>}
                    </strong>
                    <span>
                      <em className="recap-result">{match.win ? "Victoire" : "Défaite"}</em>
                      {" · "}
                      {details.join(" · ")}
                    </span>
                  </div>
                  <span className={`recap-delta ${game.delta < 0 ? "neg" : "pos"}`}>
                    {signed(game.delta)}
                    <small>pts</small>
                  </span>
                </div>

                <dl className="recap-stats">
                  <div>
                    <dt>K / D / A</dt>
                    <dd>
                      {match.kills} / {match.deaths} / {match.assists}
                      <small>{ratio}</small>
                    </dd>
                  </div>
                  <div>
                    <dt>CS</dt>
                    <dd>
                      {match.cs}
                      <small>
                        {match.durationSec
                          ? `${(match.cs / (match.durationSec / 60)).toFixed(1)}/min`
                          : ""}
                      </small>
                    </dd>
                  </div>
                  {match.rating && (
                    <div>
                      <dt>Note</dt>
                      <dd>
                        {ratingOutOf100(match.rating.score, match.rating.scale)}/100
                        <small>
                          {match.rating.rank}
                          {match.rating.rank === 1 ? "er" : "e"} sur 10
                        </small>
                      </dd>
                    </div>
                  )}
                  {game.moula > 0 && (
                    <div>
                      <dt>Moula</dt>
                      <dd className="recap-moula-value">
                        <MoulaCoin size={18} />+{formatMoula(game.moula)}
                      </dd>
                    </div>
                  )}
                </dl>

                {(game.levelTo || game.trinketBroken || game.departed.length > 0) && (
                  <ul className="recap-events">
                    {game.trinketBroken && (
                      <li className="level">
                        {itemDef(game.trinketBroken)?.name ?? "Trinket"} brisé :{" "}
                        {nameOf(game.championName)} survit à la défaite
                      </li>
                    )}
                    {game.levelTo && (
                      <li className="level">
                        {nameOf(game.championName)} passe au niveau {game.levelTo}
                      </li>
                    )}
                    {game.departed.map((left) => (
                      <li key={`${left.name}-${left.reason}`} className="left">
                        {left.name} : {DEPARTED_LABEL[left.reason]}
                      </li>
                    ))}
                  </ul>
                )}

                {SHOW_ITEMS && usedDefs.length > 0 && (
                  <div className="recap-used">
                    <em>{usedDefs.length > 1 ? "Objets utilisés" : "Objet utilisé"}</em>
                    <ul>
                      {usedDefs.map((item, index) => (
                        <li
                          key={`${item.id}-${index}`}
                          className={`drop-${itemKind(item)}`}
                          tabIndex={0}
                          aria-label={`${item.name} : ${usedEffect(item)}`}
                        >
                          <ItemIcon item={item} size={44} title="" />
                          {/* Détail au survol (ou au focus clavier). */}
                          <span className="recap-used-tip" role="tooltip">
                            <small className={`item-rarity rarity-${item.rarity}`}>
                              {RARITY_LABELS[item.rarity]}
                            </small>
                            <strong>{item.name}</strong>
                            <span>{usedEffect(item)}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {!SHOW_ITEMS ? null : def ? (
                  <div className={`recap-drop drop-${itemKind(def)}`}>
                    <span className="drop-art">
                      <ItemIcon item={def} size={56} />
                    </span>
                    <div>
                      <em>{match.win ? "Objet trouvé" : "Objet trouvé malgré la défaite"}</em>
                      <strong>{def.name}</strong>
                      <p>
                        <ItemDescription item={def} />
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="recap-nodrop">Aucun objet trouvé sur cette partie.</p>
                )}
              </li>
            );
          })}
        </ol>

        <div className="recap-total">
          <span>
            Points de run <b className={delta < 0 ? "neg" : "pos"}>{signed(delta)}</b>
          </span>
          {outcome.moula > 0 && (
            <span className="recap-moula">
              Moula
              <MoulaCoin size={20} />
              <b>+{formatMoula(outcome.moula)}</b>
            </span>
          )}
          <span>
            Score <b>{scoreAfter}</b>
          </span>
          {outcome.winStreak > 0 && (
            <span>
              Série <b>{outcome.winStreak} V</b>
            </span>
          )}
        </div>

        <div className="drop-actions">
          {drops > 0 && (
            <button className="secondary-button" onClick={onOpenBag}>
              Ouvrir le sac
            </button>
          )}
          <button className="primary-button" onClick={onClose} autoFocus>
            Continuer
          </button>
        </div>
      </div>
    </div>
  );
}

// Popup après une synchro qui a détecté des ARAM : pour chacune, l'objet trouvé ou non.
type AramResult = { match: MatchSummary; item?: string };

function AramRecapDialog({
  results,
  catalog,
  onOpenBag,
  onClose,
}: {
  results: AramResult[];
  catalog: Champion[];
  onOpenBag: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const found = results.filter((result) => result.item).length;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal recap-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="aram-recap-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <Icon name="satchel" size={16} />
          {results.length > 1 ? `${results.length} ARAM DÉTECTÉES` : "ARAM DÉTECTÉE"}
        </div>
        <h2 id="aram-recap-title">
          {found > 1 ? `${found} objets trouvés !` : found ? "Objet trouvé !" : "Aucun objet trouvé"}
        </h2>

        <ol className="recap-list">
          {results.map(({ match, item }) => {
            const def = item ? itemDef(item) : undefined;
            const champion = catalog.find(
              (candidate) => normalize(candidate.id) === normalize(match.championName),
            );
            return (
              <li key={match.id} className={`recap-game ${match.win ? "win" : "loss"}`}>
                <div className="recap-head">
                  <img src={imageUrl(champion?.id ?? match.championName)} alt="" />
                  <div className="recap-main">
                    <strong>{champion?.name ?? match.championName}</strong>
                    <span>
                      <em className="recap-result">{match.win ? "Victoire" : "Défaite"}</em>
                      {` · ${queueLabels[match.queueId] ?? "ARAM"} · ${match.kills} / ${match.deaths} / ${match.assists}`}
                    </span>
                  </div>
                </div>
                {def ? (
                  <div className={`recap-drop drop-${itemKind(def)}`}>
                    <span className="drop-art">
                      <ItemIcon item={def} size={56} />
                    </span>
                    <div>
                      <em>{match.win ? "Objet trouvé" : "Objet trouvé malgré la défaite"}</em>
                      <strong>{def.name}</strong>
                      <p>
                        <ItemDescription item={def} />
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="recap-nodrop">Aucun objet trouvé sur cette ARAM.</p>
                )}
              </li>
            );
          })}
        </ol>

        <div className="drop-actions">
          {found > 0 && (
            <button className="secondary-button" onClick={onOpenBag}>
              Ouvrir le sac
            </button>
          )}
          <button className="primary-button" onClick={onClose} autoFocus>
            Continuer
          </button>
        </div>
      </div>
    </div>
  );
}

function SyncReportBanner({
  report,
  onClose,
  onGoToHistory,
}: {
  report: SyncReport;
  onClose: () => void;
  onGoToHistory: () => void;
}) {
  return (
    <aside className={`sync-report ${report.tone}`} role="status">
      <div className="sync-report-head">
        <strong>{report.title}</strong>
        <button onClick={onClose} aria-label="Fermer le message">
          <Icon name="close" size={14} />
        </button>
      </div>
      {report.lines.length > 0 && (
        <ul>
          {report.lines.map((line, index) => (
            <li key={index} className={line.kind}>
              {line.text}
            </li>
          ))}
        </ul>
      )}
      {report.goToHistory && (
        <button className="wheel-link" onClick={onGoToHistory}>
          Ouvrir l'onglet Historique
        </button>
      )}
    </aside>
  );
}

// ---------- LoLdex ----------
// Tous les champions, grisés tant qu'ils n'ont jamais été capturés. Les captures sont gardées à
// part (elles survivent à l'effacement de l'historique des runs) : date de la première, nombre.
// Préférence de thème, gardée sur l'appareil (localStorage) : à défaut, celle du système.
const THEME_STORAGE_KEY = "rift-vault-theme";
type Theme = "light" | "dark";
function currentTheme(): Theme {
  const applied = document.documentElement.dataset.theme;
  if (applied === "light" || applied === "dark") return applied;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

const DEX_STORAGE_KEY = "rift-vault-dex";
// shinyAt : première capture en version shiny (absent tant qu'il n'a jamais été capturé shiny).
type DexEntry = { firstAt: number; lastAt: number; keys: string[]; shinyAt?: number };
type DexCapture = { id: string; at: number; shiny?: boolean };
type Dex = Record<string, DexEntry>;

function loadDex(): Dex {
  try {
    const saved = JSON.parse(cloudStorage.getItem(DEX_STORAGE_KEY) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

// Captures connues : équipe actuelle, champions perdus (run en cours et runs terminées) et
// starters. Une capture est repérée par champion et minute d'arrivée : le starter, présent à la
// fois comme starter et dans l'équipe, n'est compté qu'une fois.
function collectCaptures(log: RunLog, inventory: InventoryChampion[]) {
  const captures: DexCapture[] = [];
  const add = (id: string | undefined, at: number | null | undefined, shiny?: boolean) => {
    if (id && at && Number.isFinite(at)) captures.push({ id, at, shiny });
  };
  for (const champion of inventory) add(champion.id, champion.addedAt, champion.shiny);
  add(log.current.starter?.id, log.current.startedAt);
  for (const champion of log.current.lost) {
    add(champion.id, champion.addedAt ?? log.current.startedAt ?? champion.lostAt, champion.shiny);
  }
  for (const record of log.history) {
    add(record.starter?.id, record.startedAt);
    for (const champion of record.lost) {
      add(champion.id, champion.addedAt ?? record.startedAt ?? champion.lostAt, champion.shiny);
    }
  }
  return captures;
}

function mergeDex(dex: Dex, captures: DexCapture[]): Dex | null {
  let next: Dex | null = null;
  for (const { id, at, shiny } of captures) {
    const key = String(Math.round(at / 60_000));
    const entry = (next ?? dex)[id];
    const known = entry?.keys.includes(key);
    // Capture déjà comptée : seule la date du premier shiny peut encore changer.
    const shinyAt = shiny ? Math.min(entry?.shinyAt ?? at, at) : entry?.shinyAt;
    if (known && shinyAt === entry?.shinyAt) continue;
    next ??= { ...dex };
    next[id] = {
      ...(entry
        ? {
            firstAt: Math.min(entry.firstAt, at),
            lastAt: Math.max(entry.lastAt, at),
            keys: known ? entry.keys : [...entry.keys, key],
          }
        : { firstAt: at, lastAt: at, keys: [key] }),
      ...(shinyAt ? { shinyAt } : {}),
    };
  }
  return next;
}

// Champions aperçus : croisés dans une partie synchronisée (le tien, les 9 autres joueurs, tes
// victimes), capturés ou non. Gardés à part, comme les captures, pour survivre à l'historique
// limité. Clé : identifiant du champion normalisé (Riot et Data Dragon l'écrivent pareil, à la
// casse près, ex. FiddleSticks).
const DEX_SEEN_STORAGE_KEY = "rift-vault-dex-seen";
type DexSeenEntry = { firstAt: number; lastAt: number };
type DexSeen = Record<string, DexSeenEntry>;

function loadDexSeen(): DexSeen {
  try {
    const saved = JSON.parse(cloudStorage.getItem(DEX_SEEN_STORAGE_KEY) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

// Ajoute les champions des parties enregistrées ; null si rien de nouveau.
function mergeDexSeen(seen: DexSeen, matches: MatchSummary[]): DexSeen | null {
  let next: DexSeen | null = null;
  const add = (name: string | undefined, at: number) => {
    const key = name ? normalize(name) : "";
    if (!key || !Number.isFinite(at)) return;
    const entry = (next ?? seen)[key];
    if (entry && entry.firstAt <= at && entry.lastAt >= at) return;
    next ??= { ...seen };
    next[key] = entry
      ? { firstAt: Math.min(entry.firstAt, at), lastAt: Math.max(entry.lastAt, at) }
      : { firstAt: at, lastAt: at };
  };
  for (const match of matches) {
    if (match.remake) continue;
    add(match.championName, match.playedAt);
    for (const player of match.rating?.players ?? []) add(player.champion, match.playedAt);
    for (const victim of match.victims ?? []) add(victim.champion, match.playedAt);
  }
  return next;
}

// Aperçus pas encore capturés : ceux que le LoLdex affiche comme « aperçus ».
function countSeenOnly(seen: DexSeen, dex: Dex) {
  const caught = new Set(Object.keys(dex).map(normalize));
  return Object.keys(seen).filter((key) => !caught.has(key)).length;
}

// Illustration verticale du champion (écran de chargement), au format d'une carte.
const loadingUrl = (id: string) => `${DDRAGON}/cdn/img/champion/loading/${id}_0.jpg`;

// Illustration d'une carte du LoLdex : recolorée, avec un cadre irisé, dès qu'un shiny du
// champion a été capturé (reflet et étincelles : sur toute la carte, voir LolDexPage).
function LodexArt({ id, shiny }: { id: string; shiny: boolean }) {
  const src = useShinyArt(loadingUrl(id), shiny);
  return (
    <>
      <img src={src} alt="" loading="lazy" draggable={false} />
      {shiny && <div className="shiny-frame" aria-hidden="true" />}
    </>
  );
}

// Éclat du contour argenté : durée et décalage propres à chaque carte, pour qu'elles ne
// brillent pas toutes en même temps. Vrai tirage au hasard, fait une fois à l'ouverture de la
// page (voir LolDexPage) : aucune suite régulière, donc aucun alignement entre lignes ou colonnes.
function shineTiming() {
  const duration = 2.6 + Math.random() * 2.8; // 2,6 à 5,4 s
  const phase = Math.random();
  return {
    "--shine-duration": `${duration.toFixed(2)}s`,
    "--shine-delay": `${(-phase * duration).toFixed(2)}s`,
  };
}

// Survol d'une carte : elle s'incline vers le curseur et un reflet suit la souris.
function tiltCard(event: React.PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const card = event.currentTarget;
  const rect = card.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  card.style.setProperty("--tilt-x", `${((0.5 - y) * 30).toFixed(2)}deg`);
  card.style.setProperty("--tilt-y", `${((x - 0.5) * 30).toFixed(2)}deg`);
  card.style.setProperty("--shine-x", `${(x * 100).toFixed(1)}%`);
  card.style.setProperty("--shine-y", `${(y * 100).toFixed(1)}%`);
}
// Entrée sur une carte à la souris : petit clic (pas au doigt, où le survol n'existe pas).
function hoverCardSound(event: React.PointerEvent<HTMLElement>) {
  if (event.pointerType === "mouse") dexHoverSound.play();
}
function resetTilt(event: React.PointerEvent<HTMLElement>) {
  const card = event.currentTarget;
  for (const name of ["--tilt-x", "--tilt-y", "--shine-x", "--shine-y"]) {
    card.style.removeProperty(name);
  }
}

const formatDexDate = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

function LolDexPage({
  catalog,
  catalogLoading,
  dex,
  seen,
}: {
  catalog: Champion[];
  catalogLoading: boolean;
  dex: Dex;
  seen: DexSeen;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "caught" | "shiny" | "seen" | "missing">("all");
  useEffect(() => {
    // Prépare le son dès l'ouverture (on arrive ici par un clic, l'audio est donc autorisé).
    dexHoverSound.unlock();
  }, []);
  // Rythme de l'éclat tiré une fois par champion : il ne change pas pendant la recherche.
  const shineTimings = useMemo(
    () => new Map(catalog.map((champion) => [champion.id, shineTiming()])),
    [catalog],
  );
  // Trois états : capturé (couleur + contour argenté), aperçu en partie (couleur seule) ou
  // inconnu (grisé). Un champion capturé compte comme capturé même s'il a aussi été aperçu.
  const cards = catalog.map((champion, index) => {
    const entry = dex[champion.id];
    const sighting = entry ? undefined : seen[normalize(champion.id)];
    const state = entry ? "caught" : sighting ? "seen" : "missing";
    return { champion, number: index + 1, entry, sighting, state };
  });
  const caught = cards.filter((card) => card.state === "caught").length;
  const spotted = cards.filter((card) => card.state === "seen").length;
  const shinies = cards.filter((card) => card.entry?.shinyAt).length;
  const percent = catalog.length ? Math.round((caught / catalog.length) * 100) : 0;
  const search = normalize(query);
  const shown = cards.filter(
    ({ champion, state, entry }) =>
      (filter === "all" || (filter === "shiny" ? Boolean(entry?.shinyAt) : state === filter)) &&
      (!search || normalize(champion.name).includes(search)),
  );

  return (
    <section className="history-page lodex-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="book" size={16} />
            ENCYCLOPÉDIE
          </div>
          <h1>LoLdex</h1>
          <p>
            Un champion croisé en partie se colore ici ; une fois capturé au fil des runs, sa carte
            reçoit un contour argenté, avec la date de sa première capture.
          </p>
        </div>
        <div className="lodex-progress" aria-label={`${caught} champions capturés sur ${catalog.length}`}>
          <strong>
            {caught}
            <small> / {catalog.length || "–"}</small>
          </strong>
          <span>
            capturés · {percent} %{spotted > 0 && ` · ${spotted} aperçu${spotted > 1 ? "s" : ""}`}
            {shinies > 0 && ` · ✨ ${shinies} shiny`}
          </span>
          <i style={{ width: `${percent}%` }} aria-hidden="true" />
        </div>
      </header>

      <div className="lodex-tools">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Rechercher un champion"
          aria-label="Rechercher un champion"
        />
        <div className="lodex-filters" role="group" aria-label="Filtrer">
          {(
            [
              ["all", `Tous (${catalog.length})`],
              ["caught", `Capturés (${caught})`],
              ["shiny", `✨ Shiny (${shinies})`],
              ["seen", `Aperçus (${spotted})`],
              ["missing", `Inconnus (${catalog.length - caught - spotted})`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              className={filter === value ? "active" : ""}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {catalogLoading && !catalog.length ? (
        <p className="runlog-empty">Chargement des champions…</p>
      ) : shown.length === 0 ? (
        <p className="runlog-empty">Aucun champion ne correspond.</p>
      ) : (
        <ol className="lodex-grid">
          {shown.map(({ champion, number, entry, sighting, state }) => {
            const count = entry?.keys.length ?? 0;
            return (
              <li
                key={champion.id}
                className={`${state}${entry?.shinyAt ? " shiny" : ""}`}
                style={{ "--champion-color": champion.color, ...shineTimings.get(champion.id) } as React.CSSProperties}
                title={
                  entry
                    ? `${champion.name} · capturé ${count > 1 ? `${count} fois, la première le` : "le"} ${formatDexDate(entry.firstAt)}${entry.shinyAt ? ` · ✨ shiny capturé le ${formatDexDate(entry.shinyAt)}` : ""}`
                    : sighting
                      ? `${champion.name} · aperçu en partie le ${formatDexDate(sighting.firstAt)}, pas encore capturé`
                      : `${champion.name} · jamais rencontré`
                }
                onPointerEnter={hoverCardSound}
                onPointerMove={tiltCard}
                onPointerLeave={resetTilt}
              >
                {/* Carte façon TCG : bandeau du nom, illustration encadrée, ligne de type (titre du
                    champion), encart de texte (capture), pied avec extension, rareté et numéro. */}
                <div className="lodex-card">
                  <header className="lodex-head">
                    <strong>
                      {champion.name}
                      {entry?.shinyAt && (
                        <span className="lodex-shiny-mark" aria-label="shiny">
                          {" "}
                          ✨
                        </span>
                      )}
                    </strong>
                    <span>Nº {String(number).padStart(3, "0")}</span>
                  </header>
                  <div className="lodex-art">
                    <LodexArt id={champion.id} shiny={Boolean(entry?.shinyAt)} />
                  </div>
                  <p className="lodex-type">{champion.title}</p>
                  <div className="lodex-text">
                    {entry ? (
                      <>
                        <span>Capturé le</span>
                        <b>{formatDexDate(entry.firstAt)}</b>
                        {count > 1 && <em>Capturé {count} fois</em>}
                        {entry.shinyAt && (
                          <em className="lodex-shiny-date">
                            ✨ Shiny le {formatDexDate(entry.shinyAt)}
                          </em>
                        )}
                      </>
                    ) : sighting ? (
                      <>
                        <span>Aperçu le</span>
                        <b>{formatDexDate(sighting.firstAt)}</b>
                        <em>Pas encore capturé</em>
                      </>
                    ) : (
                      <span>Jamais rencontré</span>
                    )}
                  </div>
                  <footer>
                    <span>
                      {number}/{catalog.length}
                    </span>
                  </footer>
                  <i className="lodex-shine" aria-hidden="true" />
                  {entry?.shinyAt && <ShinyEffects frame={false} />}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default function App({ account }: { account: Account }) {
  const [page, setPage] = useState<
    "dashboard" | "draw" | "inventory" | "wheel" | "history" | "runs" | "ranking" | "lodex" | "journal"
  >(() => (loadRun().started ? "dashboard" : "draw"));
  // État de la sauvegarde dans Supabase, affiché à côté du compte Discord.
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(getSaveStatus);
  useEffect(() => onSaveStatus(setSaveStatus), []);
  const [team, setTeam] = useState<Champion[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [inventoryNotice, setInventoryNotice] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [championCatalog, setChampionCatalog] = useState<Champion[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [inventory, setInventory] = useState<InventoryChampion[]>(() => {
    try {
      const saved = cloudStorage.getItem("rift-vault-inventory");
      return saved ? limitInventory(JSON.parse(saved)) : [];
    } catch {
      return [];
    }
  });

  // Champion dont on modifie le surnom dans l'inventaire.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // Champion dont on regarde le trinket dans l'inventaire.
  const [trinketOf, setTrinketOf] = useState<string | null>(null);

  const [run, setRun] = useState<RunState>(loadRun);
  const [runLog, setRunLog] = useState<RunLog>(loadRunLog);
  const [syncing, setSyncing] = useState(false);
  // Compte avec lequel on a déjà synchronisé : c'est lui qui apparaît au classement.
  const [syncedAccount, setSyncedAccount] = useState<{ riotId: string; region: string } | null>(
    () => {
      const stored = loadStoredHistory();
      return stored.result && stored.riotId.trim()
        ? { riotId: stored.riotId.trim(), region: stored.region }
        : null;
    },
  );
  const scoreboardOff = useRef(false);
  // Identifiant public du joueur dans le classement (empreinte de son compte Discord).
  const [myPublicId, setMyPublicId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    publicPlayerId(account.userId)
      .then((id) => !cancelled && setMyPublicId(id))
      .catch(() => {
        // crypto.subtle indisponible (page hors HTTPS) : on se reconnaît par le Riot ID.
      });
    return () => {
      cancelled = true;
    };
  }, [account.userId]);
  const lastScoreSent = useRef("");
  const [riotId, setRiotId] = useState(() => loadStoredHistory().riotId);
  const region = REGION;
  const [fledAlert, setFledAlert] = useState<FledChampion[] | null>(null);
  // Récap de la dernière synchro (parties et objets trouvés) : popup affichée après celle des départs.
  const [recap, setRecap] = useState<{ outcome: SyncOutcome; scoreAfter: number } | null>(null);

  // Mode dev : ouvre le récap de fin de game avec une victoire et une défaite tirées des vraies
  // parties enregistrées (ou inventées), sans rien modifier aux données.
  // Dev : simule une partie qui vient de se terminer (victoire ou défaite, 3 champions tués) avec
  // le champion le plus reposé de l'équipe, puis lance la synchro. Une victoire donne un objet. Sert à tester les balls et les
  // objets qui agissent sur la roue : activés avant, ils s'appliquent à cette partie.
  function simulateMatch(win: boolean, aram = false) {
    const team = latest.current.inventory.filter((champion) => !champion.exhausted);
    // Un porteur de trinket passe en premier, pour tester son pouvoir.
    const player = [...team].sort(
      (a, b) =>
        Number(Boolean(b.trinket)) - Number(Boolean(a.trinket)) ||
        (a.overexposure ?? 0) - (b.overexposure ?? 0),
    )[0];
    if (!player) {
      window.alert("Aucun champion jouable dans l'équipe : charge d'abord un scénario de test.");
      return;
    }
    const owned = new Set(latest.current.inventory.map((champion) => champion.id));
    const victims = [...latest.current.championCatalog]
      .filter((champion) => !owned.has(champion.id))
      .sort(() => Math.random() - 0.5)
      .slice(0, 3)
      .map((champion, index) => ({ champion: champion.id, count: index === 0 ? 2 : 1, assists: 1 }));
    // Victoire : objet trouvé à coup sûr. Le drop est tiré à partir de l'identifiant de la partie,
    // on en cherche donc un qui fait tomber un objet ; l'objet lui-même suit les poids habituels.
    // ARAM perdue : à l'inverse, jamais d'objet, pour voir les deux versions de la popup.
    let id = `DEV_SIM_${Date.now()}`;
    if (win || aram) {
      for (let attempt = 0; attempt < 1000; attempt += 1) {
        const candidate = `DEV_SIM_${Date.now()}_${attempt}`;
        const roll = stableRandom(`${dropSeed(candidate, player.id)}:drop`) * 100;
        if (win ? roll < ITEM_DROP_PERCENT : roll >= DEFEAT_ITEM_DROP_PERCENT) {
          id = candidate;
          break;
        }
      }
    }
    void syncInventory({
      id,
      championName: player.id,
      kills: 4,
      deaths: win ? 2 : 7,
      assists: 6,
      win,
      remake: false,
      cs: 180,
      durationSec: 1800,
      queueId: aram ? 450 : 420,
      gameMode: aram ? "ARAM" : "CLASSIC",
      position: aram ? "" : "MIDDLE",
      playedAt: Date.now(),
      victims,
      rating: { score: win ? 68 : 44, scale: 100, rank: win ? 3 : 7, teamRank: win ? 2 : 4 },
    });
  }

  function openTestRecap() {
    const stored = (loadStoredHistory().result?.matches ?? []).filter((match) => !match.remake);
    const team = latest.current.inventory;
    const fallback: MatchSummary = {
      id: "dev-test",
      championName: team[0]?.id ?? "Annie",
      kills: 9,
      deaths: 3,
      assists: 11,
      win: true,
      remake: false,
      cs: 182,
      durationSec: 1724,
      queueId: 420,
      gameMode: "CLASSIC",
      position: "MIDDLE",
      playedAt: Date.now(),
      rating: { score: 82, scale: 100, rank: 1, teamRank: 1, badge: "MVP" },
    };
    const win = stored.find((match) => match.win) ?? fallback;
    const loss = stored.find((match) => !match.win) ?? {
      ...fallback,
      id: "dev-test-loss",
      win: false,
      kills: 2,
      deaths: 7,
      assists: 4,
      rating: { score: 41, scale: 100, rank: 8, teamRank: 4 },
    };
    const randomItem = () => ITEMS[Math.floor(Math.random() * ITEMS.length)]?.id;
    const game = (match: MatchSummary, delta: number, extra: Partial<SyncGame>): SyncGame => {
      const member = team.find((champion) => normalize(champion.id) === normalize(match.championName));
      return {
        match,
        championId: member?.id ?? match.championName,
        championName: member?.name ?? match.championName,
        substitute: false,
        delta,
        moula: moulaOf(match),
        departed: [],
        ...extra,
      };
    };
    const games = [
      // Objets activés consommés par la partie (ceux qui existent dans le catalogue).
      game(win, 45, {
        levelTo: 3,
        drop: randomItem(),
        used: ["mvp", "superball", "dyson"].filter((id) => itemDef(id)),
      }),
      game(loss, -18, {
        departed: [{ name: loss.championName, reason: "defeat" }],
        drop: Math.random() < 0.5 ? randomItem() : undefined,
      }),
    ];
    setRecap({
      outcome: {
        inventory: team,
        fled: [],
        levelUps: [],
        points: { wins: 30, levelUps: 12, team: 3, losses: 10, lost: 8 },
        counted: games.length,
        possiblyMissed: false,
        winStreak: 0,
        streakReward: false,
        rewardEarned: false,
        exhausted: [],
        rested: [],
        blocked: [],
        steps: [],
        drops: [],
        games,
        lootUsed: 0,
        sacrificesUsed: 0,
        moula: games.reduce((sum, game) => sum + game.moula, 0),
      },
      scoreAfter: latest.current.runLog.current.points ?? 0,
    });
  }
  // Défaite en attente d'un choix (La Poule émissaire) : la synchro attend la réponse.
  const [sacrificeAsk, setSacrificeAsk] = useState<
    | { item: ItemDef; request: SacrificeRequest; resolve: (championId: string | null) => void }
    | null
  >(null);
  // Popup du tirage gagné par une série de victoires.
  const [rewardOpen, setRewardOpen] = useState(false);
  const [merchantOpen, setMerchantOpen] = useState(false);
  const [wheelNotice, setWheelNotice] = useState<WheelNotice | null>(null);
  // Change quand la roue est réécrite : la page Roue se recharge alors avec les nouvelles entrées.
  const [wheelVersion, setWheelVersion] = useState(0);
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);
  const [aramRecap, setAramRecap] = useState<AramResult[] | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(loadLastSync);
  // Dernier état connu, pour les fonctions asynchrones (la synchro attend le réseau).
  const latest = useRef({ inventory, run, championCatalog, runLog });
  latest.current = { inventory, run, championCatalog, runLog };

  // Journal : chaque événement est ajouté en tête, puis enregistré.
  const [journal, setJournal] = useState<JournalEntry[]>(loadJournal);
  const journalSeq = useRef(0);
  useEffect(() => {
    cloudStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(journal));
  }, [journal]);
  function logJournal(...entries: JournalInput[]) {
    if (!entries.length) return;
    const now = Date.now();
    const runNumber = latest.current.run.number;
    const made: JournalEntry[] = entries.map((entry) => {
      journalSeq.current += 1;
      return {
        ...entry,
        id: `${now.toString(36)}-${journalSeq.current.toString(36)}`,
        at: entry.at ?? now,
        run: entry.run ?? runNumber,
      };
    });
    setJournal((current) =>
      [...made, ...current].sort((a, b) => b.at - a.at).slice(0, JOURNAL_MAX),
    );
  }
  const syncController = useRef<AbortController | null>(null);
  // Change quand la synchro réécrit l'historique : l'onglet Historique se recharge alors.
  const [historyVersion, setHistoryVersion] = useState(0);

  useEffect(() => () => syncController.current?.abort(), []);

  // Thème clair / sombre : appliqué sur <html> (index.html le pose déjà avant le premier rendu).
  const [theme, setTheme] = useState<Theme>(currentTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Stockage indisponible (navigation privée) : le thème vaut pour la session.
    }
  }, [theme]);

  // Menu du compte : se ferme au clic à côté ou avec Échap.
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAccountMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [accountMenuOpen]);

  // L'onglet Tirage disparaît une fois la run lancée : après le choix du starter, on laisse voir la
  // carte choisie un instant, puis on passe au tableau de bord.
  useEffect(() => {
    if (!run.started || page !== "draw") return;
    const timer = window.setTimeout(
      () => setPage((current) => (current === "draw" ? "dashboard" : current)),
      1400,
    );
    return () => window.clearTimeout(timer);
  }, [run.started, page]);

  useEffect(() => {
    document.title = "Nuzlol du pauvre";
  }, []);

  // LoLdex (déclaré ici : l'envoi du score au classement en dépend).
  const [dex, setDex] = useState<Dex>(loadDex);
  const [dexSeen, setDexSeen] = useState<DexSeen>(loadDexSeen);

  // Envoie le score au classement quelques instants après chaque changement.
  useEffect(() => {
    if (!syncedAccount || scoreboardOff.current || !RIOT_PROXY_URL) return;
    const levels = [
      1,
      ...inventory.map(levelOf),
      ...runLog.current.lost.map((item) => item.level ?? 1),
      ...runLog.history.flatMap((record) => record.lost.map((item) => item.level ?? 1)),
    ];
    const payload: ScorePayload = {
      riotId: syncedAccount.riotId,
      region: syncedAccount.region,
      currentScore: run.started ? (runLog.current.points ?? 0) : 0,
      bestScore: Math.max(
        runLog.current.points ?? 0,
        ...runLog.history.map((record) => record.points ?? 0),
      ),
      runsDone: runLog.history.length,
      games:
        (runLog.current.games ?? 0) +
        runLog.history.reduce((sum, record) => sum + (record.games ?? 0), 0),
      topLevel: Math.max(...levels),
      dex: Object.keys(dex).length,
      seen: countSeenOnly(dexSeen, dex),
      // Champions encore disponibles dans l'équipe (vide hors run).
      team: run.started
        ? inventory.map((champion) => ({
            id: champion.id,
            level: levelOf(champion),
            quantity: champion.quantity,
          }))
        : [],
    };
    const signature = JSON.stringify(payload);
    if (signature === lastScoreSent.current) return;

    const timer = window.setTimeout(async () => {
      const outcome = await postScore(payload);
      if (outcome === "off") scoreboardOff.current = true;
      else if (outcome === "ok") lastScoreSent.current = signature;
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [syncedAccount, runLog, inventory, run.started, dex, dexSeen]);

  // Le compte saisi est conservé, avec les dernières parties déjà récupérées.
  useEffect(() => {
    try {
      cloudStorage.setItem(
        HISTORY_STORAGE_KEY,
        JSON.stringify({ ...loadStoredHistory(), riotId, region }),
      );
    } catch {
      // Stockage indisponible.
    }
  }, [riotId, region]);

  useEffect(() => {
    cloudStorage.setItem("rift-vault-inventory", JSON.stringify(inventory));
  }, [inventory]);

  useEffect(() => {
    cloudStorage.setItem(RUN_STORAGE_KEY, JSON.stringify(run));
  }, [run]);

  useEffect(() => {
    cloudStorage.setItem(RUN_LOG_STORAGE_KEY, JSON.stringify(runLog));
  }, [runLog]);

  // LoLdex : chaque nouvelle capture (équipe, pertes, starters) y est ajoutée et enregistrée.
  useEffect(() => {
    const next = mergeDex(dex, collectCaptures(runLog, inventory));
    if (!next) return;
    setDex(next);
    cloudStorage.setItem(DEX_STORAGE_KEY, JSON.stringify(next));
  }, [runLog, inventory, dex]);

  // LoLdex, champions aperçus : relus dans l'historique après chaque synchro et à chaque
  // changement de page (l'onglet Historique peut aussi recharger les parties).
  useEffect(() => {
    setDexSeen((current) => {
      const next = mergeDexSeen(current, loadStoredHistory().result?.matches ?? []);
      if (!next) return current;
      cloudStorage.setItem(DEX_SEEN_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, [historyVersion, page]);

  useEffect(() => {
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError(false);

    fetchChampions(controller.signal)
      .then((catalog) => {
        setChampionCatalog(catalog);
        setTeam((current) => (current.length ? current : drawTeam(catalog)));
        setSelectedId((current) => current || catalog[0]?.id || "");
      })
      .catch((error) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setCatalogError(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false);
      });

    return () => controller.abort();
  }, [reloadKey]);

  // Ajout manuel : seuls les champions absents de l'équipe sont proposés.
  const addableChampions = useMemo(
    () => championCatalog.filter((champion) => !inventory.some((item) => item.id === champion.id)),
    [championCatalog, inventory],
  );
  const selectedChampion = useMemo(
    () => addableChampions.find((champion) => champion.id === selectedId) ?? addableChampions[0],
    [addableChampions, selectedId],
  );

  // `shiny` : identifiants des champions ajoutés en version shiny.
  function addChampions(nextChampions: Champion[], shiny: Set<string> = new Set()) {
    setInventory((current) => {
      const now = Date.now();
      const next = [...current];
      nextChampions.forEach((champion) => {
        const occupiedSlots = next.reduce((total, item) => total + item.quantity, 0);
        if (occupiedSlots >= MAX_INVENTORY_SIZE) return;
        // Pas de doublon : un champion déjà dans l'équipe n'est pas ajouté une seconde fois.
        if (next.some((item) => item.id === champion.id)) return;
        // Ennui et fatigue de départ (réglages), gardés sous les maximums : il n'arrive ni sur le
        // départ, ni épuisé.
        const limits = { shiny: shiny.has(champion.id) };
        next.push({
          ...champion,
          quantity: 1,
          wins: 0,
          games: 0,
          boredom: Math.min(START_BOREDOM, maxBoredomOf(limits) - 1),
          streak: 0,
          overexposure: Math.min(START_FATIGUE, maxFatigueOf(limits) - 1),
          addedAt: now,
          syncedAt: now,
          ...(shiny.has(champion.id) ? { shiny: true } : {}),
        });
      });
      return next;
    });
  }

  function handleDraw() {
    if (isDrawing || !championCatalog.length) return;
    setIsDrawing(true);
    setChosenId(null);
    window.setTimeout(() => {
      const nextTeam = drawTeam(championCatalog);
      setTeam(nextTeam);
      setIsDrawing(false);
    }, 420);
  }

  function chooseChampion(champion: Champion) {
    // Une fois la run lancée, le tirage ne sert plus à choisir un champion.
    if (run.started || chosenId || isDrawing) return;
    if (totalChampions >= MAX_INVENTORY_SIZE) {
      setInventoryNotice("Ton équipe est complète. Supprime un champion pour libérer une place.");
      return;
    }
    setInventoryNotice("");
    setChosenId(champion.id);
    addChampions([champion]);
    // Le premier champion choisi sans run en cours est le starter : il lance la run.
    if (!run.started) {
      setSyncReport(null);
      logJournal({
        kind: "run-start",
        champion: champion.id,
        text: `Run ${run.number} commencée`,
        detail: `Starter : ${champion.name}`,
      });
      setRun((current) => ({ ...current, started: true }));
      setRunLog((current) => ({
        ...current,
        current: { ...emptyCurrentRun(), ...keepBag(current.current), startedAt: Date.now(), starter: champion },
      }));
    }
  }

  function addSelected() {
    if (!selectedChampion) return;
    if (!run.started) {
      setInventoryNotice("Aucune run en cours. Choisis d'abord ton starter dans l'onglet Tirage.");
      setShowAdd(false);
      return;
    }
    if (totalChampions >= MAX_INVENTORY_SIZE) {
      setInventoryNotice("Ton équipe est complète. Supprime un champion pour libérer une place.");
      setShowAdd(false);
      return;
    }
    setInventoryNotice("");
    addChampions([selectedChampion]);
    logJournal({
      kind: "capture",
      champion: selectedChampion.id,
      text: `${selectedChampion.name} ajouté à l'équipe`,
      detail: "Ajout à la main",
    });
    setShowAdd(false);
  }

  // Récompense de série : un champion tiré au hasard parmi tous ceux du jeu (hors équipe actuelle)
  // rejoint l'inventaire, puis la série de victoires repart de 0.
  function drawStreakReward(): StreakReward | null {
    const { run: currentRun, runLog: log, inventory: team, championCatalog: catalog } =
      latest.current;
    if (!currentRun.started || !log.current.streakReward) return null;
    if (team.reduce((total, item) => total + item.quantity, 0) >= MAX_INVENTORY_SIZE) return null;
    const owned = new Set(team.map((champion) => champion.id));
    const pool = catalog.filter((champion) => !owned.has(champion.id));
    if (!pool.length) return null;
    const champion = pool[Math.floor(Math.random() * pool.length)];
    const boost = activeShinyBoost(log);
    const shiny = rollShiny(boost);
    addChampions([champion], new Set(shiny ? [champion.id] : []));
    const potionDef = log.current.activeShiny && itemDef(log.current.activeShiny.item);
    logJournal(
      {
        kind: "capture",
        champion: champion.id,
        text: `${champion.name}${shiny ? " shiny ✨" : ""} rejoint l'équipe`,
        detail: "Récompense de série de victoires",
      },
      ...(potionDef
        ? [
            {
              kind: "consumed" as const,
              item: potionDef.id,
              text: `${potionDef.name} consommée`,
              detail: shiny ? `${champion.name} est shiny` : `${champion.name} n'est pas shiny`,
            },
          ]
        : []),
    );
    setRunLog((current) => ({
      ...current,
      // La potion shiny active est consommée par ce champion.
      current: { ...current.current, winStreak: 0, streakReward: false, activeShiny: undefined },
    }));
    return {
      ...champion,
      shiny,
      shinyChance: Math.min(SHINY_PERCENT + boost, 100),
      inDex: Boolean(dex[champion.id]),
    };
  }

  // Chance shiny ajoutée par la potion shiny active (0 sans potion).
  function activeShinyBoost(log: RunLog) {
    const active = log.current.activeShiny;
    const def = active && itemDef(active.item);
    return def ? shinyBonus(def) : 0;
  }

  function addWinnerToInventory(
    champion: Champion,
    shiny = false,
    potion = false,
  ): "added" | "full" | "no-run" | "owned" {
    if (!run.started) return "no-run";
    if (inventory.some((item) => item.id === champion.id)) return "owned";
    if (totalChampions >= MAX_INVENTORY_SIZE) return "full";
    addChampions([champion], new Set(shiny ? [champion.id] : []));
    const shinyPotion =
      potion && runLog.current.activeShiny ? itemDef(runLog.current.activeShiny.item) : undefined;
    logJournal(
      {
        kind: "capture",
        champion: champion.id,
        text: `${champion.name}${shiny ? " shiny ✨" : ""} capturé`,
        detail: "Roue",
      },
      ...(shinyPotion
        ? [
            {
              kind: "consumed" as const,
              item: shinyPotion.id,
              text: `${shinyPotion.name} consommée`,
              detail: shiny ? `${champion.name} est shiny` : `${champion.name} n'est pas shiny`,
            },
          ]
        : []),
      ...(runLog.current.lastChance
        ? [{ kind: "wheel" as const, text: `Run ${run.number} sauvée !`, detail: `${champion.name} rejoint l'équipe` }]
        : []),
    );
    // La potion shiny est consommée par ce champion (shiny ou non), seulement si elle a compté
    // dans le tirage : activée après le lancer, elle reste pour le prochain.
    if (potion && runLog.current.activeShiny) {
      setRunLog((log) => ({ ...log, current: { ...log.current, activeShiny: undefined } }));
    }
    // Dernière chance réussie : la run est sauvée.
    if (runLog.current.lastChance) {
      setRunLog((log) => ({ ...log, current: { ...log.current, lastChance: false } }));
      setSyncReport({
        tone: "ok",
        title: "Run sauvée !",
        lines: [{ kind: "level", text: `${champion.name} rejoint l'équipe : la run ${run.number} continue.` }],
      });
    }
    return "added";
  }

  // Dernière chance ratée (ou abandonnée) : la run se termine comme si l'équipe s'était vidée.
  function endRunAfterLastChance() {
    const { run: currentRun, runLog: log, championCatalog: catalog, inventory: team } =
      latest.current;
    if (!currentRun.started || !log.current.lastChance || team.length) return;
    const { current } = log;
    const endedAt = current.lost.length
      ? Math.max(...current.lost.map((item) => item.lostAt))
      : Date.now();
    logJournal({
      kind: "run-end",
      text: `Run ${currentRun.number} terminée`,
      detail: `Dernière chance ratée · ${current.points ?? 0} pts · ${formatGames(current.games ?? 0)}`,
    });
    setRunLog({
      current: { ...emptyCurrentRun(), ...keepBag(current) },
      history: [
        {
          number: currentRun.number,
          startedAt: current.startedAt,
          endedAt,
          starter: current.starter,
          lost: current.lost,
          points: current.points,
          games: current.games,
        },
        ...log.history,
      ],
    });
    setRun((state) => ({ number: state.number + 1, started: false }));
    setChosenId(null);
    setTeam(drawTeam(catalog));
    setSyncReport({
      tone: "warn",
      title: `Run ${currentRun.number} terminée`,
      lines: [{ kind: "info", text: "La roue n'a capturé personne : choisis un nouveau starter." }],
    });
    setPage("draw");
  }

  // Applique un nouvel état de l'équipe : consigne les pertes dans le journal et termine la run
  // quand il ne reste plus aucun champion.
  function commitInventory(
    next: InventoryChampion[],
    lost: LostChampion[],
    pointsDelta: number,
    gamesDelta: number,
    steps: ScoreStep[] = [{ at: Date.now(), delta: pointsDelta }],
    lastChance = false,
  ) {
    const { run: currentRun, championCatalog: catalog } = latest.current;
    setInventory(next);
    setInventoryNotice("");
    if (!currentRun.started) return;

    // En dernière chance, l'équipe est vide mais la run continue jusqu'au lancer de la roue.
    const ending = next.length === 0 && !lastChance;
    const finishedNumber = currentRun.number;
    const endedAt = lost.length ? Math.max(...lost.map((item) => item.lostAt)) : Date.now();
    if (ending) {
      const log = latest.current.runLog.current;
      logJournal({
        at: endedAt + 10,
        kind: "run-end",
        text: `Run ${finishedNumber} terminée`,
        detail: `Plus aucun champion · ${Math.max(0, (log.points ?? 0) + pointsDelta)} pts · ${formatGames((log.games ?? 0) + gamesDelta)}`,
      });
    } else if (lastChance) {
      logJournal({
        at: endedAt + 10,
        kind: "wheel",
        text: "Dernière chance",
        detail: "L'équipe est vide : lance la roue pour sauver la run",
      });
    }

    if (lost.length || pointsDelta !== 0 || gamesDelta !== 0) {
      setRunLog((log) => {
        const allLost = [...log.current.lost, ...lost];
        const points = Math.max(0, (log.current.points ?? 0) + pointsDelta);
        const games = (log.current.games ?? 0) + gamesDelta;
        const milestones = addMilestones(log.current, steps);
        const curve = addCurvePoints(log.current, steps);
        if (!ending) {
          return {
            ...log,
            current: {
              ...log.current,
              lost: allLost,
              points,
              games,
              milestones,
              curve,
              ...(lastChance ? { lastChance: true, winStreak: 0 } : {}),
            },
          };
        }
        return {
          current: { ...emptyCurrentRun(), ...keepBag(log.current) },
          history: [
            {
              number: finishedNumber,
              startedAt: log.current.startedAt,
              endedAt,
              starter: log.current.starter,
              lost: allLost,
              points,
              games,
            },
            ...log.history,
          ],
        };
      });
    }

    // Plus aucun champion : la run est terminée. On passe à la suivante et on rouvre un tirage
    // pour que le joueur puisse choisir un nouveau starter.
    if (ending) {
      setRun((current) => ({ number: current.number + 1, started: false }));
      setChosenId(null);
      setTeam(drawTeam(catalog));
      setPage("draw");
    }
  }

  // Surnom d'un champion de l'équipe ; vide ou identique au vrai nom : il reprend son nom.
  function renameChampion(championId: string, value: string) {
    const nickname = value.trim().replace(/\s+/g, " ").slice(0, MAX_NICKNAME_LENGTH);
    setRenamingId(null);
    setInventory((current) =>
      current.map((champion) =>
        champion.id === championId
          ? { ...champion, nickname: nickname && nickname !== champion.name ? nickname : undefined }
          : champion,
      ),
    );
  }

  function removeChampion(championId: string) {
    const removed = latest.current.inventory.find((champion) => champion.id === championId);
    if (!removed) return;
    logJournal({
      kind: "removed",
      champion: removed.id,
      text: `${displayName(removed)} retiré de l'équipe`,
      detail: penaltyOf(removed) ? `${signed(-penaltyOf(removed))} pts` : "Aucun point perdu",
    });
    commitInventory(
      latest.current.inventory.filter((champion) => champion.id !== championId),
      [toLost(removed, Date.now(), "removed")],
      -penaltyOf(removed),
      0,
      [
        {
          at: Date.now(),
          delta: -penaltyOf(removed),
          label: `${displayName(removed)} retiré de l'équipe`,
        },
      ],
    );
  }

  // Récupère les dernières parties du compte enregistré dans l'onglet Historique, puis met à jour
  // niveaux et ennui de chaque champion de l'équipe.
  // Appelée à chaque récupération de l'historique : une nouvelle partie met la roue à jour.
  // Renvoie les objets actifs consommés, par partie (identifiant de partie → objets).
  function handleFetchedMatches(
    matches: MatchSummary[],
    excluded: Set<string> = new Set(),
  ): Record<string, string[]> {
    const hadSubstitute = loadSubstitute() !== null;
    const active = latest.current.runLog.current.activeBall;
    const activeDef = active && itemDef(active.item);
    const repel = latest.current.runLog.current.activeRepel;
    const repelDef = repel && itemDef(repel.item);
    const { notice: wheelUpdate, ballUsed, repelUsed, ballMatch, repelMatch } = updateWheelFromMatches(
      matches,
      latest.current.championCatalog,
      latest.current.inventory,
      excluded,
      activeDef ? { def: activeDef, at: active.at } : undefined,
      repelDef ? { def: repelDef, at: repel.at } : undefined,
    );
    let notice = wheelUpdate;
    // Répulsif actif : consommé par la prochaine partie synchronisée, comme une ball.
    if (repelUsed) {
      setRunLog((log) => ({ ...log, current: { ...log.current, activeRepel: undefined } }));
      if (!notice && repelDef) {
        notice = {
          title: "Spray n' Pray utilisé",
          lines: [
            `${repelDef.icon} ${repelDef.name} utilisé, mais sans effet : ta dernière partie ne remplit pas la roue.`,
          ],
        };
      }
    }
    // Ball active : consommée par la prochaine partie synchronisée, quelle qu'elle soit.
    if (ballUsed) {
      setRunLog((log) => ({ ...log, current: { ...log.current, activeBall: undefined } }));
      // Partie qui ne remplit pas la roue (champion hors équipe ou épuisé) : on le signale.
      if (!notice && activeDef) {
        notice = {
          title: "Ball utilisée",
          lines: [
            `${activeDef.icon} ${activeDef.name} utilisée, mais sans effet : ta dernière partie ne remplit pas la roue.`,
          ],
        };
      }
    }
    const used: Record<string, string[]> = {};
    if (ballUsed && ballMatch && active) (used[ballMatch] ??= []).push(active.item);
    if (repelUsed && repelMatch && repel) (used[repelMatch] ??= []).push(repel.item);
    // Remplaçant consommé par une défaite : la page Roue doit quand même le retirer.
    if (!notice && hadSubstitute && !loadSubstitute()) setWheelVersion((version) => version + 1);
    if (!notice) return used;
    setWheelNotice(notice);
    setWheelVersion((version) => version + 1);
    return used;
  }

  // Historique : refait la roue à partir d'une victoire choisie (si la mise à jour auto a raté).
  function fillWheelFromHistory(match: MatchSummary) {
    const notice = fillWheelFromMatch(
      match,
      latest.current.championCatalog,
      undefined,
      undefined,
      trinketCarrierOf(match, latest.current.inventory),
    );
    if (!notice) return;
    setWheelNotice(notice);
    setWheelVersion((version) => version + 1);
  }

  // Tableau de bord : retrouve le score partie par partie d'une run commencée avant le suivi
  // (point « legacy »), en rejouant toutes ses parties redemandées à Riot.
  const [reconstruct, setReconstruct] = useState<
    { status: "running"; found: number } | { status: "done" | "error"; message: string } | null
  >(null);
  async function reconstructRunCurve() {
    if (reconstruct?.status === "running") return;
    const account = riotId.trim();
    const startedAt = latest.current.runLog.current.startedAt;
    if (!account.includes("#") || !startedAt) {
      setReconstruct({
        status: "error",
        message: !startedAt
          ? "Date de début de la run inconnue : impossible de retrouver ses parties."
          : "Saisis ton Riot ID complet dans la barre du haut.",
      });
      return;
    }
    const controller = new AbortController();
    setReconstruct({ status: "running", found: 0 });
    try {
      const matches = await fetchAllMatchesSince(
        account,
        region,
        startedAt,
        storedResultFor(loadStoredHistory(), account, region)?.puuid,
        controller.signal,
        (found) => setReconstruct({ status: "running", found }),
      );
      const { runLog: log, inventory: team } = latest.current;
      const curve = reconstructCurve(log.current, team, matches, new Set(loadSubstituteMatches()));
      if (!curve) {
        setReconstruct({
          status: "error",
          message: `Aucune partie de la run retrouvée parmi les ${matches.length} parties récupérées.`,
        });
        return;
      }
      const count = curve.filter((point) => point.reconstructed && point.result).length;
      // Paliers franchis pendant ces parties : datés à la première partie qui les atteint.
      const known = new Set((log.current.milestones ?? []).map((milestone) => milestone.points));
      const dated: Milestone[] = [];
      for (const point of curve) {
        if (!point.reconstructed) continue;
        for (let value = POINTS_MILESTONE; value <= point.points; value += POINTS_MILESTONE) {
          if (known.has(value)) continue;
          known.add(value);
          dated.push({ points: value, at: point.at });
        }
      }
      setRunLog((current) => ({
        ...current,
        current: {
          ...current.current,
          curve,
          milestones: [...(current.current.milestones ?? []), ...dated].sort(
            (first, second) => first.points - second.points,
          ),
        },
      }));
      setReconstruct({
        status: "done",
        message: `${count} partie${count > 1 ? "s" : ""} reconstituée${count > 1 ? "s" : ""}.`,
      });
    } catch (error) {
      setReconstruct({ status: "error", message: historyErrorMessage(error) });
    }
  }

  // ARAM jouées pendant la run, avec n'importe quel champion : chacune peut donner un objet, aux
  // mêmes chances qu'une partie comptée (sans Dyson ni trinket). Rien d'autre ne change. Renvoie
  // les lignes du bilan de synchro.
  function collectAramDrops(arams: MatchSummary[]): SyncReport["lines"] {
    const { run: currentRun, runLog: log, inventory: team } = latest.current;
    if (!currentRun.started) return [];
    const since = log.current.startedAt ?? Math.min(...team.map((champion) => champion.addedAt));
    const already = new Set(log.current.droppedMatches ?? []);
    const played = arams
      .filter((match) => !match.remake && match.playedAt > since && !already.has(match.id))
      .sort((first, second) => first.playedAt - second.playedAt);
    if (!played.length) return [];
    const found = played.flatMap((match) => {
      const def = itemDef(itemDropOf(match) ?? "");
      return def ? [{ match, def }] : [];
    });
    if (found.length) {
      setRunLog((state) => ({
        ...state,
        current: {
          ...state.current,
          items: addItems(
            state.current.items,
            found.map(({ def }) => def.id),
          ),
          droppedMatches: [
            ...(state.current.droppedMatches ?? []),
            ...found.map(({ match }) => match.id),
          ].slice(-DROPPED_MATCHES_KEPT),
        },
      }));
      logJournal(
        ...found.map(({ match, def }) => ({
          at: match.playedAt,
          kind: "drop" as const,
          item: def.id,
          text: `Objet trouvé : ${def.name}`,
          detail: `${RARITY_LABELS[def.rarity]} · ARAM, ${match.win ? "victoire" : "défaite"}`,
        })),
      );
    }
    if (!SHOW_ITEMS) return [];
    setAramRecap(
      played.map((match) => ({
        match,
        item: found.find((drop) => drop.match.id === match.id)?.def.id,
      })),
    );
    if (!found.length)
      return [
        {
          kind: "info",
          text: `${played.length > 1 ? `${played.length} ARAM jouées` : "ARAM jouée"} : aucun objet trouvé.`,
        },
      ];
    return found.map(({ def }) => ({
      kind: "level",
      text: `Objet trouvé en ARAM : ${def.icon} ${def.name}. Il est dans ton sac.`,
    }));
  }

  // La Poule émissaire : pour chaque défaite de cette synchro, demande qui sacrifier à la place du
  // champion joué, tant qu'il en reste dans le sac. Rien n'est appliqué à l'équipe ici.
  async function askSacrifices(data: HistoryResult): Promise<SacrificePlan | undefined> {
    const { inventory: team, run: currentRun, runLog: log } = latest.current;
    const stock = log.current.items ?? {};
    const def = ITEMS.find((item) => isSacrifice(item) && (stock[item.id] ?? 0) > 0);
    if (!SHOW_ITEMS || !def || !currentRun.started || !team.length) return undefined;
    const plan: SacrificePlan = { item: def.id, left: stock[def.id], choices: new Map() };
    // La partie du remplaçant en cours n'est enregistrée comme telle que par la mise à jour de la
    // roue, plus tard : on la compte déjà, car elle fait s'ennuyer l'équipe.
    const substitutes = new Set(loadSubstituteMatches());
    const substitute = loadSubstitute();
    const substituteMatch = data.matches
      .filter(
        (match) =>
          substitute &&
          !match.remake &&
          match.playedAt > substitute.drawnAt &&
          normalize(match.championName) === normalize(substitute.championId),
      )
      .sort((first, second) => first.playedAt - second.playedAt)[0];
    if (substituteMatch) substitutes.add(substituteMatch.id);
    for (;;) {
      const request = applyMatches(team, data, substitutes, undefined, undefined, plan)
        .pendingSacrifice;
      if (!request) return plan;
      const choice = await new Promise<string | null>((resolve) =>
        setSacrificeAsk({ item: def, request, resolve }),
      );
      setSacrificeAsk(null);
      plan.choices.set(request.match.id, choice);
    }
  }

  // Bouton « Synchroniser » de la barre du haut : récupère les dernières parties, met à jour
  // l'historique, la roue et, si une run est en cours, niveaux, ennui et points de l'équipe.
  // `simulated` (dev seulement) : partie fictive qui vient de se terminer, ajoutée à l'historique
  // enregistré à la place d'un appel à Riot ; tout le reste de la synchro est le vrai.
  async function syncInventory(simulated?: MatchSummary) {
    if (syncing) return;

    const stored = simulated ? loadStoredHistory() : null;
    const account = simulated ? stored?.riotId || "Testeur#DEV" : riotId.trim();
    if (!account.includes("#") || account.startsWith("#") || account.endsWith("#")) {
      setSyncReport({
        tone: "warn",
        title: "Riot ID manquant",
        lines: [
          {
            kind: "info",
            text: "Saisis ton Riot ID complet (ex. Pseudo#EUW) dans la barre du haut, puis clique sur Synchroniser.",
          },
        ],
      });
      return;
    }

    syncController.current?.abort();
    const controller = new AbortController();
    syncController.current = controller;
    setSyncing(true);
    setSyncReport(null);

    try {
      const fetched: HistoryResult = simulated
        ? {
            gameName: account.split("#")[0],
            tagLine: account.split("#")[1],
            ...stored?.result,
            matches: [
              ...(isAram(simulated) ? [] : [simulated]),
              ...(stored?.result?.matches ?? []),
            ],
            arams: isAram(simulated) ? [simulated] : [],
          }
        : await fetchHistory(account, region, controller.signal, loadStoredHistory());
      // Pot-de-vin actif : la première partie jouée après son versement voit sa note gonflée
      // avant tout le reste (historique, roue, objets trouvés), puis il est consommé.
      const { data, bribeLine, bribed } = applyActiveBribe(fetched);
      const now = Date.now();
      try {
        // L'onglet Historique affiche ainsi les mêmes parties que celles qui viennent d'être comptées.
        cloudStorage.setItem(
          HISTORY_STORAGE_KEY,
          JSON.stringify({
            riotId: account,
            region,
            fetchedAt: now,
            result: { ...data, arams: undefined },
          }),
        );
        cloudStorage.setItem(LAST_SYNC_KEY, String(now));
      } catch {
        // Stockage indisponible : la synchronisation reste valable pour la session.
      }
      setLastSyncAt(now);
      setSyncedAccount({ riotId: account, region });
      setHistoryVersion((version) => version + 1);
      // Tout de suite après l'enregistrement : ces ARAM ne seront plus renvoyées ensuite.
      const aramLines = collectAramDrops(data.arams ?? []);
      const sacrifice = await askSacrifices(data);
      // Parties jouées avec un champion épuisé (mort d'épuisement) : calculées à l'avance pour
      // qu'elles ne remplissent pas la roue.
      const before = latest.current;
      const excluded =
        before.run.started && before.inventory.length
          ? new Set(
              applyMatches(before.inventory, data, new Set(loadSubstituteMatches()), {
                winStreak: before.runLog.current.winStreak ?? 0,
                streakReward: before.runLog.current.streakReward ?? false,
              }, undefined, sacrifice).blocked.map((item) => item.id),
            )
          : new Set<string>();
      const usedByMatch = handleFetchedMatches(data.matches, excluded);
      if (bribed) (usedByMatch[bribed.match] ??= []).unshift(bribed.item);

      // L'équipe a pu changer pendant la requête : on repart de l'état le plus récent.
      const { inventory: current, run: currentRun } = latest.current;
      if (!currentRun.started || !current.length) {
        setSyncReport({
          tone: "ok",
          title: "Historique actualisé",
          lines: [
            ...aramLines,
            ...(bribeLine ? [bribeLine] : []),
            {
              kind: "info",
              text: latest.current.runLog.current.lastChance
                ? "Dernière chance en cours : lance la roue pour sauver la run."
                : "Aucune run en cours : seuls l'historique et la roue ont été mis à jour.",
            },
          ],
        });
        return;
      }

      const currentLog = latest.current.runLog.current;
      const loot = currentLog.activeLoot;
      const lootDef = loot && itemDef(loot.item);
      const outcome = applyMatches(
        current,
        data,
        new Set(loadSubstituteMatches()),
        {
          winStreak: currentLog.winStreak ?? 0,
          streakReward: currentLog.streakReward ?? false,
        },
        loot && lootDef
          ? { at: loot.at, left: loot.left, percent: lootPercent(lootDef), item: loot.item }
          : undefined,
        sacrifice,
      );
      if (sacrifice && outcome.sacrificesUsed > 0) {
        setRunLog((log) => ({
          ...log,
          current: {
            ...log.current,
            items: {
              ...log.current.items,
              [sacrifice.item]: Math.max(
                (log.current.items?.[sacrifice.item] ?? 0) - outcome.sacrificesUsed,
                0,
              ),
            },
          },
        }));
      }
      // Récap : objets activés consommés par chaque partie (MVP, ball, Spray n' Pray, Dyson).
      outcome.games = outcome.games.map((game) => {
        const used = [...(usedByMatch[game.match.id] ?? []), ...(game.used ?? [])];
        return used.length ? { ...game, used } : game;
      });
      // Aspirateur : décompte des parties aspirées, retiré quand il n'en reste plus.
      let lootLine: SyncReport["lines"][number] | undefined;
      if (loot && lootDef && outcome.lootUsed > 0) {
        const left = loot.left - outcome.lootUsed;
        setRunLog((log) => ({
          ...log,
          current: {
            ...log.current,
            activeLoot: left > 0 ? { ...loot, left } : undefined,
          },
        }));
        lootLine = {
          kind: "info",
          text: `${lootDef.icon} ${lootDef.name} : ${lootPercent(lootDef)} % de chance d'objet sur ${outcome.lootUsed} partie${outcome.lootUsed > 1 ? "s" : ""}${left > 0 ? `, encore ${left} partie${left > 1 ? "s" : ""}` : ", il est vide"}.`,
        };
      }
      // Une partie qui a déjà donné son objet n'en redonne pas.
      const alreadyDropped = new Set(currentLog.droppedMatches ?? []);
      outcome.drops = outcome.drops.filter((drop) => !alreadyDropped.has(drop.matchId));
      // Dernier champion perdu sur une défaite dont la roue vient d'être remplie, avec au moins
      // un champion à capturer et un lancer disponible : la run peut encore être sauvée.
      const lastLoss = outcome.fled[outcome.fled.length - 1];
      const lossMatch =
        !outcome.inventory.length && lastLoss?.reason === "defeat"
          ? data.matches.find((match) => match.playedAt === lastLoss.at && !match.win)
          : undefined;
      const wheelSpins = loadWheelSpins();
      const lastChance = Boolean(
        lossMatch &&
          wheelSpins &&
          wheelSpins.matchId === String(lossMatch.id) &&
          wheelSpins.used < wheelSpins.allowed &&
          loadWheelEntries().some((entry) => entry.champion),
      );
      commitInventory(
        outcome.inventory,
        outcome.fled.map(({ champion, at, reason }) => toLost(champion, at, reason)),
        pointsTotal(outcome.points),
        outcome.counted,
        outcome.steps,
        lastChance,
      );
      if (lastChance) setPage("wheel");
      // Série de victoires enregistrée, sauf si cette synchro a terminé la run.
      if (outcome.inventory.length) {
        setRunLog((log) => ({
          ...log,
          current: {
            ...log.current,
            winStreak: outcome.winStreak,
            streakReward: outcome.streakReward,
          },
        }));
        if (outcome.rewardEarned) setRewardOpen(true);
      }
      // Objets trouvés : dans le sac, gardés même si cette synchro termine la run (le sac passe à
      // la run suivante).
      if (outcome.drops.length) {
        setRunLog((log) => ({
          ...log,
          current: {
            ...log.current,
            items: addItems(
              log.current.items,
              outcome.drops.map((drop) => drop.item),
            ),
            droppedMatches: [
              ...(log.current.droppedMatches ?? []),
              ...outcome.drops.map((drop) => drop.matchId),
            ].slice(-DROPPED_MATCHES_KEPT),
          },
        }));
      }
      const scoreAfter = Math.max(
        0,
        (latest.current.runLog.current.points ?? 0) + pointsTotal(outcome.points),
      );
      const report = buildSyncReport(outcome, scoreAfter, lastChance);
      // Marchand : il repart à la première partie comptée, et revient toutes les MERCHANT_EVERY.
      if (outcome.counted > 0) {
        const since = (currentLog.merchantGames ?? 0) + outcome.counted;
        const arrives = since >= MERCHANT_EVERY;
        // Partie qui l'a fait venir : la dernière à boucler un cycle de MERCHANT_EVERY parties.
        const trigger = arrives
          ? outcome.games[outcome.counted - (since % MERCHANT_EVERY) - 1]?.match.playedAt
          : undefined;
        // Run terminée par cette synchro : son passage n'est pas reporté sur la run suivante.
        const visit = trigger && outcome.inventory.length ? [trigger] : [];
        setRunLog((log) => ({
          ...log,
          current: {
            ...log.current,
            merchantGames: since % MERCHANT_EVERY,
            merchant: arrives ? { at: Date.now(), offers: drawMerchantOffers() } : undefined,
            ...(visit.length
              ? { merchantVisits: [...(log.current.merchantVisits ?? []), ...visit] }
              : {}),
          },
        }));
        if (arrives) {
          report.lines.unshift({
            kind: "level",
            text: `🛒 ${MERCHANT_NAME} est là ! Dépense ta moula avant ta prochaine partie : il repartira ensuite.`,
          });
        } else if (currentLog.merchant) {
          report.lines.unshift({ kind: "info", text: `🛒 ${MERCHANT_NAME} est reparti.` });
        }
      }
      if (outcome.moula > 0) {
        setRunLog((log) => ({
          ...log,
          current: { ...log.current, moula: (log.current.moula ?? 0) + outcome.moula },
        }));
        report.lines.unshift({
          kind: "level",
          text: `💰 +${formatMoula(outcome.moula)} moula (note de fin de partie ÷ 3).`,
        });
      }
      if (lootLine) report.lines.unshift(lootLine);
      if (bribeLine) report.lines.unshift(bribeLine);
      if (aramLines.length) {
        report.lines.unshift(...aramLines);
        if (!outcome.counted) report.title = "ARAM prise en compte";
      }
      setSyncReport(report);
      if (outcome.fled.length) setFledAlert(outcome.fled);
      if (outcome.games.length) setRecap({ outcome, scoreAfter });
      logJournal(...journalOfSync(outcome, {
        bribeText: bribeLine?.text,
        merchant: outcome.counted > 0
          ? (currentLog.merchantGames ?? 0) + outcome.counted >= MERCHANT_EVERY
            ? "arrives"
            : currentLog.merchant
              ? "leaves"
              : undefined
          : undefined,
        lastChance,
      }));
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === "AbortError")) {
        setSyncReport({
          tone: "error",
          title: "Synchronisation impossible",
          lines: [{ kind: "info", text: historyErrorMessage(caught) }],
        });
      }
    } finally {
      if (!controller.signal.aborted) setSyncing(false);
    }
  }

  // Pot-de-vin actif (objet MVP) : appliqué à la première partie jouée après son versement, qui
  // le consomme (même si la note achetée ne suffit pas à voler le badge).
  function applyActiveBribe(data: HistoryResult): {
    data: HistoryResult;
    bribeLine?: SyncReport["lines"][number];
    bribed?: { match: string; item: string }; // partie qui a consommé l'objet MVP
  } {
    const active = latest.current.runLog.current.activeBribe;
    const def = active && itemDef(active.item);
    if (!active || !def) return { data };
    const target = data.matches
      .filter((match) => !match.remake && match.playedAt > active.at && !match.rating?.bribe)
      .sort((first, second) => first.playedAt - second.playedAt)[0];
    if (!target) return { data };
    setRunLog((log) => ({ ...log, current: { ...log.current, activeBribe: undefined } }));
    if (!target.rating) {
      return {
        data,
        bribed: { match: target.id, item: active.item },
        bribeLine: {
          kind: "info",
          text: `${def.icon} ${def.name} versé pour rien : pas de note pour ta partie avec ${target.championName}.`,
        },
      };
    }
    const bribed = bribeMatch(target, bribeBonus(def));
    const before = target.rating.badge;
    const after = bribed.rating?.badge;
    const score = ratingOutOf100(bribed.rating!.score, bribed.rating!.scale);
    return {
      data: {
        ...data,
        matches: data.matches.map((match) => (match.id === target.id ? bribed : match)),
      },
      bribed: { match: target.id, item: active.item },
      bribeLine: {
        kind: after && !before ? "level" : "info",
        text:
          after && !before
            ? `${def.icon} ${def.name} (Most Valuable Payer) : note gonflée à ${score}/100, tu voles l'${after} !`
            : before
              ? `${def.icon} ${def.name} versé pour rien : tu étais déjà ${before} (note ${score}/100).`
              : `${def.icon} ${def.name} versé, mais l'arbitre n'a pas tout vu : note ${score}/100, pas de ${target.win ? "MVP" : "ACE"}.`,
      },
    };
  }

  // Achète l'offre `index` du marchand, si le joueur a assez de moula.
  function buyFromMerchant(index: number) {
    const log = latest.current.runLog.current;
    const offer = log.merchant?.offers[index];
    const def = offer && itemDef(offer.item);
    if (!offer || offer.sold || !def || (log.moula ?? 0) < def.price) return;
    logJournal({
      kind: "buy",
      item: def.id,
      text: `Acheté à Léon : ${def.name}`,
      detail: `−${formatMoula(def.price)} moula`,
    });
    setRunLog((state) => {
      const merchant = state.current.merchant;
      if (!merchant || merchant.offers[index]?.sold || (state.current.moula ?? 0) < def.price)
        return state;
      return {
        ...state,
        current: {
          ...state.current,
          moula: (state.current.moula ?? 0) - def.price,
          items: addItems(state.current.items, [def.id]),
          merchant: {
            ...merchant,
            offers: merchant.offers.map((other, at) => (at === index ? { ...other, sold: true } : other)),
          },
        },
      };
    });
  }

  // Paie MERCHANT_REROLL_PRICE moula pour que le marchand renouvelle toutes ses offres.
  function rerollMerchant() {
    const log = latest.current.runLog.current;
    if (!log.merchant || (log.moula ?? 0) < MERCHANT_REROLL_PRICE) return;
    logJournal({
      kind: "merchant",
      text: "Léon a renouvelé son étalage",
      detail: `−${formatMoula(MERCHANT_REROLL_PRICE)} moula`,
    });
    setRunLog((state) => {
      const merchant = state.current.merchant;
      if (!merchant || (state.current.moula ?? 0) < MERCHANT_REROLL_PRICE) return state;
      return {
        ...state,
        current: {
          ...state.current,
          moula: (state.current.moula ?? 0) - MERCHANT_REROLL_PRICE,
          merchant: { ...merchant, offers: drawMerchantOffers(), rolls: (merchant.rolls ?? 0) + 1 },
        },
      };
    });
  }

  // Revend un exemplaire d'un objet du sac au marchand (moitié de son prix).
  function sellToMerchant(item: string) {
    const def = itemDef(item);
    const log = latest.current.runLog.current;
    if (!def || !log.merchant || (log.items?.[item] ?? 0) <= 0) return;
    logJournal({
      kind: "sell",
      item: def.id,
      text: `Vendu à Léon : ${def.name}`,
      detail: `+${formatMoula(sellPriceOf(def))} moula`,
    });
    setRunLog((state) => {
      const count = state.current.items?.[item] ?? 0;
      if (count <= 0) return state;
      return {
        ...state,
        current: {
          ...state.current,
          items: { ...state.current.items, [item]: count - 1 },
          moula: (state.current.moula ?? 0) + sellPriceOf(def),
        },
      };
    });
  }

  // Pose un trinket du sac sur un champion. Celui qu'il portait déjà est détruit : un trinket posé
  // ne revient jamais dans le sac, sinon on pourrait l'ôter juste avant de subir son malus.
  function equipTrinket(def: ItemDef, champion: InventoryChampion) {
    const worn = champion.trinket ? itemDef(champion.trinket) : undefined;
    logJournal({
      kind: "use",
      item: def.id,
      champion: champion.id,
      text: `${def.name} posé sur ${displayName(champion)}`,
      detail: `${def.description}${worn ? ` ${worn.name} est détruit.` : ""}`,
    });
    changeTrinket(champion.id, { trinket: def.id, trinketAt: Date.now() });
    setRunLog((state) => ({
      ...state,
      current: {
        ...state.current,
        items: { ...state.current.items, [def.id]: (state.current.items?.[def.id] ?? 0) - 1 },
      },
    }));
  }

  function changeTrinket(
    championId: string,
    change: { trinket: string | undefined; trinketAt: number | undefined },
  ) {
    setInventory((team) =>
      team.map((item) => {
        if (item.id !== championId) return item;
        const next = { ...item, ...change };
        // Ennui maximal abaissé : le champion reste juste en dessous, sans s'enfuir aussitôt.
        return { ...next, boredom: Math.min(next.boredom, maxBoredomOf(next) - 1) };
      }),
    );
  }

  function destroyTrinket(champion: InventoryChampion, def: ItemDef) {
    setTrinketOf(null);
    logJournal({
      kind: "consumed",
      item: def.id,
      champion: champion.id,
      text: `${def.name} détruit`,
      detail: `Retiré de ${displayName(champion)}`,
    });
    changeTrinket(champion.id, { trinket: undefined, trinketAt: undefined });
  }

  // Trinket à risque : la roue de sa partie est tombée sur « Dans le cul », son porteur est perdu.
  // S'il était le dernier, la run passe en dernière chance : une relance peut encore la sauver,
  // sinon elle se termine à la fermeture du résultat.
  function loseToTrinket(championId: string): string | null {
    const { inventory: team, run: currentRun } = latest.current;
    const champion = team.find((item) => item.id === championId);
    if (!currentRun.started || !champion) return null;
    const at = Date.now();
    const penalty = penaltyOf(champion);
    const name = displayName(champion);
    logJournal({
      at,
      kind: "departed",
      champion: champion.id,
      text: `${name} quitte l'équipe`,
      detail: `Perdu par son trinket${penalty ? ` · ${signed(-penalty)} pts` : ""}${lostTrinketText(champion)}`,
    });
    const next = team.filter((item) => item.id !== championId);
    commitInventory(
      next,
      [toLost(champion, at, "trinket")],
      -penalty,
      0,
      [{ at, delta: -penalty, label: `${name} perdu par son trinket` }],
      next.length === 0,
    );
    return name;
  }

  // Utilise un objet du sac sur un champion de l'équipe.
  function consumeItem(item: string, championId: string) {
    const { inventory: current, runLog: log } = latest.current;
    const count = log.current.items?.[item] ?? 0;
    const champion = current.find((candidate) => candidate.id === championId);
    const def = itemDef(item);
    if (count <= 0 || !champion || !def || !itemUsable(def, champion)) return;
    if (isTrinket(def)) {
      equipTrinket(def, champion);
      return;
    }
    const after = applyItem(def, champion);
    logJournal({
      kind: "use",
      item: def.id,
      champion: champion.id,
      text: `${def.name} utilisé sur ${displayName(champion)}`,
      detail: `Fatigue ${champion.overexposure} → ${after.overexposure} · ennui ${champion.boredom} → ${after.boredom}${champion.exhausted && !after.exhausted ? " · il n'est plus épuisé" : ""}`,
    });
    setInventory(
      current.map((candidate) => (candidate === champion ? applyItem(def, candidate) : candidate)),
    );
    setRunLog((state) => ({
      ...state,
      current: {
        ...state.current,
        items: { ...state.current.items, [item]: (state.current.items?.[item] ?? 0) - 1 },
      },
    }));
  }

  // ---------- Inventaire : glisser-déposer pour ranger les cartes ----------
  // Souris : le glisser commence après quelques pixels. Doigt : après un appui long (sinon le
  // geste fait défiler la page normalement). L'ordre est réorganisé en direct et enregistré avec
  // l'inventaire.
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // Après un premier rangement, l'animation d'apparition des cartes ne doit plus se rejouer.
  const [inventorySorted, setInventorySorted] = useState(false);
  // La carte saisie suit le pointeur (transform posé directement sur l'élément, sans rendu React) ;
  // les autres glissent vers leur nouvelle place (FLIP) ; au lâcher, la carte rejoint sa case.
  const inventoryGrid = useRef<HTMLDivElement>(null);
  const inventoryDrag = useRef<{
    id: string;
    el: HTMLElement;
    pointerId: number;
    x: number; // point de départ (écran)
    y: number;
    grabX: number; // point saisi dans la carte
    grabY: number;
    pointerX: number; // dernière position du pointeur (écran)
    pointerY: number;
    touch: boolean;
    active: boolean;
    timer?: number;
  } | null>(null);
  // Positions à l'écran des cartes juste avant une réorganisation (pour les animer).
  const inventoryFlip = useRef<Map<string, DOMRect> | null>(null);
  const SETTLE = "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)";

  const inventoryItems = () => [
    ...(inventoryGrid.current?.querySelectorAll<HTMLElement>("[data-inventory-id]") ?? []),
  ];

  // Place la carte saisie sous le pointeur, depuis sa case actuelle dans la grille.
  function placeDraggedCard() {
    const drag = inventoryDrag.current;
    const grid = inventoryGrid.current;
    if (!drag?.active || !grid) return;
    const box = grid.getBoundingClientRect();
    const x = drag.pointerX - box.left - drag.grabX - drag.el.offsetLeft;
    const y = drag.pointerY - box.top - drag.grabY - drag.el.offsetTop;
    drag.el.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.04)`;
  }

  function startInventoryDrag() {
    const drag = inventoryDrag.current;
    if (!drag || drag.active) return;
    drag.active = true;
    drag.el.style.transition = "none";
    drag.el.style.zIndex = "20";
    placeDraggedCard();
    setDraggingId(drag.id);
    setInventorySorted(true);
    if (drag.touch) navigator.vibrate?.(15);
  }

  function endInventoryDrag() {
    const drag = inventoryDrag.current;
    if (drag?.timer) window.clearTimeout(drag.timer);
    inventoryDrag.current = null;
    setDraggingId(null);
    if (!drag?.active) return;
    // La carte rejoint sa case en douceur, puis reprend son style normal.
    const el = drag.el;
    el.style.transition = SETTLE;
    el.style.transform = "";
    const done = () => {
      el.style.transition = "";
      el.style.zIndex = "";
      el.removeEventListener("transitionend", done);
    };
    el.addEventListener("transitionend", done);
    window.setTimeout(done, 300);
  }

  function onInventoryPointerDown(event: React.PointerEvent<HTMLDivElement>, id: string) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, input")) return;
    // Le glisser bloque la perte de focus habituelle : on valide ici un surnom en cours de saisie.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    const grid = inventoryGrid.current;
    if (!grid || inventoryDrag.current) return;
    const touch = event.pointerType === "touch";
    // Souris : empêche le glisser natif de l'image et la sélection de texte.
    if (!touch) event.preventDefault();
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    const box = grid.getBoundingClientRect();
    inventoryDrag.current = {
      id,
      el,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      grabX: event.clientX - box.left - el.offsetLeft,
      grabY: event.clientY - box.top - el.offsetTop,
      pointerX: event.clientX,
      pointerY: event.clientY,
      touch,
      active: false,
      timer: touch ? window.setTimeout(startInventoryDrag, 300) : undefined,
    };
  }

  function onInventoryPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = inventoryDrag.current;
    const grid = inventoryGrid.current;
    if (!drag || !grid || drag.pointerId !== event.pointerId) return;
    drag.pointerX = event.clientX;
    drag.pointerY = event.clientY;
    if (!drag.active) {
      const moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
      // Doigt qui bouge avant la fin de l'appui long : c'est un défilement, pas un glisser.
      if (drag.touch && moved > 8) endInventoryDrag();
      else if (!drag.touch && moved > 6) startInventoryDrag();
      return;
    }
    placeDraggedCard();
    // Case survolée, d'après la place des cartes dans la grille (sans leurs animations).
    const box = grid.getBoundingClientRect();
    const px = event.clientX - box.left;
    const py = event.clientY - box.top;
    const over = inventoryItems().find(
      (el) =>
        el !== drag.el &&
        px >= el.offsetLeft &&
        px < el.offsetLeft + el.offsetWidth &&
        py >= el.offsetTop &&
        py < el.offsetTop + el.offsetHeight,
    )?.dataset.inventoryId;
    if (!over) return;
    inventoryFlip.current = new Map(
      inventoryItems().map((el) => [el.dataset.inventoryId ?? "", el.getBoundingClientRect()]),
    );
    setInventory((current) => {
      const from = current.findIndex((champion) => champion.id === drag.id);
      const to = current.findIndex((champion) => champion.id === over);
      if (from < 0 || to < 0) return current;
      const next = [...current];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
  }

  // Après une réorganisation : chaque carte repart de son ancienne position et glisse vers la
  // nouvelle ; la carte saisie est replacée sous le pointeur depuis sa nouvelle case.
  useLayoutEffect(() => {
    const before = inventoryFlip.current;
    inventoryFlip.current = null;
    if (!before) return;
    const dragged = inventoryDrag.current?.el;
    for (const el of inventoryItems()) {
      if (el === dragged) continue;
      const from = before.get(el.dataset.inventoryId ?? "");
      if (!from) continue;
      el.style.transition = "none";
      el.style.transform = "";
      const to = el.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (!dx && !dy) continue;
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      void el.offsetWidth; // applique la position de départ avant l'animation
      el.style.transition = SETTLE;
      el.style.transform = "";
    }
    placeDraggedCard();
  }, [inventory]);

  // Pendant un glisser au doigt, la page ne doit pas défiler.
  useEffect(() => {
    const block = (event: TouchEvent) => {
      if (inventoryDrag.current?.active) event.preventDefault();
    };
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, []);

  // Active un objet du sac : une ball pour la prochaine partie, une potion shiny pour le prochain
  // champion obtenu. Une seule de chaque sorte active à la fois.
  function activateItem(item: string) {
    const log = latest.current.runLog;
    const def = itemDef(item);
    if (!def || !isActivable(def) || (log.current.items?.[item] ?? 0) <= 0) return;
    const slot = isBall(def)
      ? "activeBall"
      : isBribe(def)
        ? "activeBribe"
        : isRepel(def)
          ? "activeRepel"
          : isLoot(def)
            ? "activeLoot"
            : "activeShiny";
    if (log.current[slot]) return;
    logJournal({
      kind: "activate",
      item: def.id,
      text: `Objet activé : ${def.name}`,
      detail: activeEffect(def).replace(/^./, (letter) => letter.toUpperCase()),
    });
    setRunLog((state) => ({
      ...state,
      current: {
        ...state.current,
        items: { ...state.current.items, [item]: (state.current.items?.[item] ?? 0) - 1 },
        // L'aspirateur dure plusieurs parties : on garde le compte de celles qui restent.
        [slot]: { item, at: Date.now(), ...(slot === "activeLoot" ? { left: LOOT_GAMES } : {}) },
      },
    }));
  }

  const totalChampions = inventory.reduce((total, item) => total + item.quantity, 0);
  const playableTeam = playableIds(inventory);
  const trinketChampion = inventory.find((champion) => champion.id === trinketOf);
  const wornTrinket = trinketChampion?.trinket ? itemDef(trinketChampion.trinket) : undefined;
  const saveLabel =
    saveStatus === "error"
      ? "Sauvegarde en échec, nouvel essai automatique"
      : saveStatus === "saving"
        ? "Sauvegarde en cours…"
        : "Données sauvegardées";
  function openFromMenu(target: "history" | "runs" | "ranking" | "journal") {
    setPage(target);
    setAccountMenuOpen(false);
  }
  // Le joueur dans le classement : par son compte Discord, ou par son Riot ID tant que le Worker
  // tient encore l'ancien classement.
  const myPlayer: MyPlayer | null =
    myPublicId || syncedAccount
      ? {
          id: myPublicId,
          riotKey: syncedAccount
            ? (() => {
                const [name, tag = ""] = syncedAccount.riotId.split("#");
                return playerKey(syncedAccount.region, name, tag);
              })()
            : null,
        }
      : null;

  // Le champion le plus joué de l'équipe (aucun s'il y a égalité en tête).
  const mostGames = Math.max(0, ...inventory.map((item) => item.games));
  const leaders = inventory.filter((item) => item.games === mostGames);
  const favorite = mostGames > 0 && leaders.length === 1 ? leaders[0] : null;

  return (
    <main>
      <nav className="topbar">
        <div className="topbar-left">
          <button
            className="brand"
            onClick={() => setPage(run.started ? "dashboard" : "draw")}
            aria-label="Accueil Nuzlol du pauvre"
          >
            <span className="brand-mark">NDP</span>
            <span>NUZLOL DU PAUVRE</span>
          </button>
          <div className="riot-field">
            <input
              aria-label="Riot ID"
              value={riotId}
              placeholder="Pseudo#EUW"
              maxLength={40}
              disabled={syncing}
              onChange={(event) => setRiotId(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") syncInventory();
              }}
            />
            <button
              className="sync-button"
              onClick={() => syncInventory()}
              disabled={syncing}
              title={
                lastSyncAt
                  ? `Récupère tes dernières parties · dernière synchronisation ${formatAgo(lastSyncAt)}`
                  : "Récupère tes dernières parties (niveaux, ennui, points, roue)"
              }
            >
              <span className={syncing ? "spin" : undefined}>
                <Icon name="sync" size={16} />
              </span>
              <span className="sync-label">{syncing ? "Synchronisation..." : "Synchroniser"}</span>
            </button>
          </div>
        </div>
        <div className="topbar-run">
          <button
            className={`run-counter ${run.started ? "live" : "waiting"}`}
            onClick={() => setPage("dashboard")}
            title={
              run.started
                ? `Run ${run.number} en cours · ouvrir le tableau de bord`
                : `Run ${run.number} : choisis ton starter dans l'onglet Tirage`
            }
          >
            <span className="run-dot" aria-hidden="true" />
            <span className="run-label">RUN</span>
            <strong>{run.number}</strong>
            <em>{run.started ? `${runLog.current.points ?? 0} pts` : "Starter à choisir"}</em>
          </button>
        </div>
        <div className="nav-links">
          <button
            className={page === "dashboard" ? "active" : ""}
            onClick={() => setPage("dashboard")}
            title="Dashboard"
          >
            <Icon name="grid" size={18} />
            <span className="nav-label">Dashboard</span>
          </button>
          {/* Le tirage ne sert qu'à choisir le starter : inutile pendant une run. */}
          {!run.started && (
            <button
              className={page === "draw" ? "active" : ""}
              onClick={() => setPage("draw")}
              title="Tirage"
            >
              <Icon name="dice" size={18} />
              <span className="nav-label">Tirage</span>
            </button>
          )}
          <button
            className={page === "wheel" ? "active" : ""}
            onClick={() => setPage("wheel")}
            title="Roue"
          >
            <Icon name="wheel" size={18} />
            <span className="nav-label">Roue</span>
          </button>
          <button
            className={page === "lodex" ? "active" : ""}
            onClick={() => setPage("lodex")}
            title="LoLdex"
          >
            <Icon name="book" size={18} />
            <span className="nav-label">LoLdex</span>
          </button>
          <button
            className={page === "inventory" ? "active" : ""}
            title="Inventaire"
            onClick={() => setPage("inventory")}
          >
            <Icon name="archive" size={18} />
            <span className="nav-label">Inventaire</span>
            {totalChampions > 0 && <b>{totalChampions}</b>}
          </button>
          {/* Compte Discord : menu avec l'historique des parties, les runs et la déconnexion. */}
          <div className="account-menu" ref={accountMenuRef}>
            <button
              className={`account-chip save-${saveStatus} ${
                accountMenuOpen ||
                page === "history" ||
                page === "runs" ||
                page === "ranking" ||
                page === "journal"
                  ? "active"
                  : ""
              }`}
              onClick={() => setAccountMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              title={`${account.name} · ${saveLabel}`}
            >
              {account.avatarUrl ? (
                <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" />
              ) : (
                <span className="account-initial">{account.name.slice(0, 1).toUpperCase()}</span>
              )}
              <span className="save-dot" aria-hidden="true" />
              <span className="nav-label">{account.name}</span>
              <i className="account-caret" aria-hidden="true" />
            </button>
            {accountMenuOpen && (
              <div className="account-dropdown" role="menu">
                <div className="account-dropdown-head">
                  <p className="account-dropdown-name">
                    <strong>{account.name}</strong>
                    <button
                    role="menuitem"
                    className="theme-toggle"
                    onClick={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}
                    title={theme === "dark" ? "Passer en mode clair" : "Passer en mode sombre"}
                    aria-label={theme === "dark" ? "Passer en mode clair" : "Passer en mode sombre"}
                  >
                    <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
                    </button>
                  </p>
                  <span className={`save-${saveStatus}`}>{saveLabel}</span>
                </div>
                <button
                  role="menuitem"
                  className={page === "history" ? "current" : ""}
                  onClick={() => openFromMenu("history")}
                >
                  <Icon name="history" size={17} />
                  Historique des parties
                </button>
                <button
                  role="menuitem"
                  className={page === "runs" ? "current" : ""}
                  onClick={() => openFromMenu("runs")}
                >
                  <Icon name="flag" size={17} />
                  Runs
                </button>
                <button
                  role="menuitem"
                  className={page === "ranking" ? "current" : ""}
                  onClick={() => openFromMenu("ranking")}
                >
                  <Icon name="trophy" size={17} />
                  Classement
                </button>
                <button
                  role="menuitem"
                  className={page === "journal" ? "current" : ""}
                  onClick={() => openFromMenu("journal")}
                >
                  <Icon name="book" size={17} />
                  Journal
                </button>
                <hr />
                <button
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    if (window.confirm(`Connecté en tant que ${account.name}. Se déconnecter ?`)) {
                      void account.signOut();
                    }
                  }}
                >
                  <Icon name="close" size={17} />
                  Se déconnecter
                </button>
              </div>
            )}
          </div>
        </div>
      </nav>

      {/* Objets activés (ball, potion shiny) : rappel sur toutes les pages, sous l'en-tête. */}
      {run.started && SHOW_ITEMS && (
        <ActiveItemsStrip
          ids={[
            runLog.current.activeBall?.item,
            runLog.current.activeShiny?.item,
            runLog.current.activeBribe?.item,
            runLog.current.activeRepel?.item,
            runLog.current.activeLoot?.item,
          ]}
          notes={lootNote(runLog.current.activeLoot)}
        >
          {runLog.current.merchant && (
            <p className="item-active merchant-active">
              <span className="item-active-icon" aria-hidden="true">
                🛒
              </span>
              <span className="item-active-text">
                <small>Marchand</small>
                <strong>{MERCHANT_NAME} est là</strong> ·{" "}
                {runLog.current.merchant.offers.filter((offer) => !offer.sold).length} objet(s) à
                vendre, jusqu'à ta prochaine partie
              </span>
              <button type="button" className="item-active-link" onClick={() => setMerchantOpen(true)}>
                Voir Léon
              </button>
            </p>
          )}
        </ActiveItemsStrip>
      )}

      {merchantOpen && runLog.current.merchant && (
        <MerchantDialog
          merchant={runLog.current.merchant}
          moula={runLog.current.moula ?? 0}
          bag={runLog.current.items ?? {}}
          order={runLog.current.itemOrder}
          onBuy={buyFromMerchant}
          onSell={sellToMerchant}
          onReroll={rerollMerchant}
          onClose={() => setMerchantOpen(false)}
        />
      )}

      {(syncReport || wheelNotice) && (
        <div className="sync-toasts">
          {syncReport && (
            <SyncReportBanner
              report={syncReport}
              onClose={() => setSyncReport(null)}
              onGoToHistory={() => setPage("history")}
            />
          )}
          {wheelNotice && (
            <WheelNoticeBanner
              notice={wheelNotice}
              onClose={() => setWheelNotice(null)}
              onOpenWheel={() => setPage("wheel")}
            />
          )}
        </div>
      )}

      {page === "draw" ? (
        <section className="draw-page page-enter">
          {!run.started && (
            <p className="run-banner">
              {run.number > 1 ? (
                <>
                  <strong>Run {run.number - 1} terminée.</strong> Ton équipe est vide. Choisis un
                  nouveau starter pour lancer la run {run.number}.
                </>
              ) : (
                <>
                  <strong>Run {run.number}.</strong> Choisis ton starter pour commencer l'aventure.
                </>
              )}
            </p>
          )}

          {/* En-tête sur toute la largeur, au-dessus des règles et des cartes. */}
          <header className="hero-copy draw-hero">
            <h1 className="challenge-title">
              Nuzlol challenge
              <br />
              <em>Choisis ton starter</em>
            </h1>
          </header>

          <div className="challenge-intro">
            <aside className="challenge-rules">
              <span className="rules-index">01</span>
              <div>
                <div className="eyebrow">RÈGLES DU CHALLENGE</div>
                <h2>Une seule vie.</h2>
                <p>Chaque champion de ton inventaire est précieux.</p>
                <div className="rule-line">
                  <span>
                    <Icon name="close" size={16} />
                  </span>
                  <div>
                    <strong>Défaite</strong>
                    <p>
                      Suppression du champion, mais capture possible ({DEFEAT_KILL_PERCENT}% / kill,{" "}
                      {DEFEAT_ASSIST_PERCENT}% / assist)
                    </p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="dice" size={16} />
                  </span>
                  <div>
                    <strong>Capture de champion</strong>
                    <p>
                      {KILL_PERCENT}% / kill, {ASSIST_PERCENT}% / assist (partagés) après une victoire
                    </p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="archive" size={16} />
                  </span>
                  <div>
                    <strong>Niveau, défaite, ennui</strong>
                    <p>+1 niveau/victoire · défaite : perdu · ennui +{BOREDOM_GAIN}/game sans lui, max {MAX_BOREDOM}</p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="close" size={16} />
                  </span>
                  <div>
                    <strong>Fatigue</strong>
                    <p>
                      +{OVEREXPOSURE_GAIN}/game d'affilée (dès la 2e), −{OVEREXPOSURE_DECAY}/game
                      avec un autre · à {MAX_OVEREXPOSURE} : épuisé, injouable jusqu'à 0 (sauf
                      dernier champion) · joué quand même : mort d'épuisement
                    </p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="star" size={16} />
                  </span>
                  <div>
                    <strong>Série de victoires</strong>
                    <p>
                      {STREAK_FOR_REWARD} victoires d'affilée : un champion aléatoire rejoint
                      l'équipe
                    </p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>✨</span>
                  <div>
                    <strong>Shiny</strong>
                    <p>
                      {formatPercent(SHINY_PERCENT)} de chance qu'un champion capturé soit shiny :
                      version rare aux couleurs différentes, qui arrive directement niveau{" "}
                      {SHINY_START_LEVEL} et supporte +{SHINY_LIMIT_BONUS} d'ennui et de fatigue
                    </p>
                  </div>
                </div>
                {SHOW_ITEMS && (
                  <div className="rule-line">
                    <span>
                      <Icon name="satchel" size={16} />
                    </span>
                    <div>
                      <strong>Objets</strong>
                      <p>
                        {ITEM_DROP_PERCENT}% de chance par victoire, garanti en MVP/ACE,{" "}
                        {DEFEAT_ITEM_DROP_PERCENT}% par défaite · à utiliser
                        sur ton équipe (fatigue, ennui), balls à activer pour la prochaine partie
                        (+% de capture, ou capture au choix avec la Ball Sac), potion pour le prochain champion (+% de shiny) ou pot-de-vin
                        MVP pour gonfler ta note de fin de partie
                      </p>
                    </div>
                  </div>
                )}
                <div className="rule-line">
                  <span>
                    <Icon name="dice" size={16} />
                  </span>
                  <div>
                    <strong>Champion indisponible</strong>
                    <p>Roll d'un champion seulement pour la game en cours</p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="flag" size={16} />
                  </span>
                  <div>
                    <strong>Équipe vide</strong>
                    <p>Si l'équipe est vide, la run est terminée</p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="check" size={16} />
                  </span>
                  <div>
                    <strong>Équipe</strong>
                    <p>{MAX_INVENTORY_SIZE} places dans l'équipe</p>
                  </div>
                </div>
              </div>
            </aside>

            <div className="draw-main">

              {catalogLoading && !team.length && (
                <p className="inventory-notice">Chargement des champions...</p>
              )}
              {catalogError && (
                <p className="inventory-notice">
                  Impossible de charger les champions depuis Data Dragon.{" "}
                  <button onClick={() => setReloadKey((key) => key + 1)}>Réessayer</button>
                </p>
              )}

              <div className="draw-stage">
                <div className={`cards-grid ${isDrawing ? "is-drawing" : ""}`}>
                  {team.map((champion, index) => (
                    <ChampionCard
                      key={`${champion.id}-${isDrawing}`}
                      champion={champion}
                      index={index}
                      selectable
                      locked={run.started}
                      onSelect={() => chooseChampion(champion)}
                      selectionState={
                        chosenId ? (chosenId === champion.id ? "selected" : "ignored") : undefined
                      }
                    />
                  ))}
                </div>

                <div className="draw-actions">
                  <button
                    className="primary-button"
                    onClick={handleDraw}
                    disabled={isDrawing || !championCatalog.length}
                  >
                    <Icon name="dice" />
                    {isDrawing ? "Le destin choisit..." : "Nouveau tirage"}
                  </button>
                  <p>
                    {chosenId ? (
                      <>Champion conservé. Les deux autres ont été ignorés.</>
                    ) : (
                      <>
                        {run.started
                          ? "Une run est en cours : les champions ne peuvent plus être choisis ici."
                          : "Cliquez sur une carte pour choisir votre starter."}
                      </>
                    )}
                  </p>
                </div>
              </div>
              {inventoryNotice && <p className="inventory-notice">{inventoryNotice}</p>}
            </div>
          </div>
        </section>
      ) : page === "wheel" ? (
        <ChampionWheel
          key={wheelVersion}
          catalog={championCatalog}
          catalogLoading={catalogLoading}
          dex={dex}
          onAddToInventory={addWinnerToInventory}
          team={run.started ? inventory : []}
          teamFull={run.started && totalChampions >= MAX_INVENTORY_SIZE}
          onRemoveFromTeam={removeChampion}
          lastChance={run.started && Boolean(runLog.current.lastChance) && !inventory.length}
          onLastChanceLost={endRunAfterLastChance}
          onTrinketMiss={loseToTrinket}
          shinyBoost={run.started ? activeShinyBoost(runLog) : 0}
          onLog={(entry) => logJournal(entry)}
        />
      ) : page === "history" ? (
        <MatchHistory
          key={historyVersion}
          catalog={championCatalog}
          team={run.started ? inventory : []}
          onFillWheel={fillWheelFromHistory}
        />
      ) : page === "lodex" ? (
        <LolDexPage
          catalog={championCatalog}
          catalogLoading={catalogLoading}
          dex={dex}
          seen={dexSeen}
        />
      ) : page === "ranking" ? (
        <RankingPage
          key={syncedAccount ? syncedAccount.riotId : "none"}
          catalog={championCatalog}
          me={myPlayer}
        />
      ) : page === "dashboard" ? (
        <DashboardPage
          run={run}
          log={runLog}
          inventory={inventory}
          catalog={championCatalog}
          me={myPlayer}
          historyVersion={historyVersion}
          onNavigate={setPage}
          reconstruct={reconstruct}
          onReconstruct={reconstructRunCurve}
          dex={dex}
          onOpenMerchant={() => setMerchantOpen(true)}
        />
      ) : page === "journal" ? (
        <JournalPage
          entries={journal}
          onClear={() => setJournal([])}
        />
      ) : page === "runs" ? (
        <RunLogPage
          log={runLog}
          inventory={inventory}
          runNumber={run.number}
          runStarted={run.started}
          onClear={() => setRunLog((log) => ({ ...log, history: [] }))}
        />
      ) : (
        <section className="inventory-page page-enter">
          <header className="inventory-header">
            <div>
              <div className="eyebrow">
                <Icon name="archive" size={16} />
                VOTRE COLLECTION
              </div>
              <h1>Inventaire</h1>
              <p>Les champions croisés lors de vos tirages, réunis en un seul lieu.</p>
            </div>
            <div className="inventory-actions">
              <button
                className="primary-button"
                onClick={() => setShowAdd(true)}
                disabled={!run.started || totalChampions >= MAX_INVENTORY_SIZE}
                title={
                  !run.started
                    ? "Choisis d'abord ton starter dans l'onglet Tirage"
                    : totalChampions >= MAX_INVENTORY_SIZE
                      ? "L'équipe est limitée à 6 champions"
                      : undefined
                }
              >
                <Icon name="plus" />
                {totalChampions >= MAX_INVENTORY_SIZE ? "Équipe complète" : "Ajouter un champion"}
              </button>
            </div>
          </header>

          {lastSyncAt && (
            <p className="sync-meta">Dernière synchronisation {formatAgo(lastSyncAt)}</p>
          )}

          <div className="inventory-stats">
            <div>
              <strong>
                {totalChampions}/{MAX_INVENTORY_SIZE}
              </strong>
              <span>Places occupées</span>
            </div>
            <div>
              <strong>{favorite ? displayName(favorite) : "–"}</strong>
              <span>
                Le plus joué
                {favorite ? ` · ${favorite.games} partie${favorite.games > 1 ? "s" : ""}` : ""}
              </span>
            </div>
            {run.started && (
              <div>
                <strong>
                  {Math.min(runLog.current.winStreak ?? 0, STREAK_FOR_REWARD)}/{STREAK_FOR_REWARD}
                </strong>
                <span>Victoires d'affilée</span>
              </div>
            )}
            {/* Encart de la moula : pièces d'or gagnées à chaque partie (note ÷ 3). */}
            <div
              className="moula-box"
              title="Moula : à chaque partie comptée, ta note de fin de partie ÷ 3 (arrondie au supérieur)"
            >
              <MoulaCoin size={30} />
              <strong>{formatMoula(runLog.current.moula ?? 0)}</strong>
              <span>Moula</span>
            </div>
          </div>

          {run.started && runLog.current.streakReward && (
            <div className="streak-reward">
              <p>
                <strong>Récompense disponible :</strong> {STREAK_FOR_REWARD} victoires d'affilée, tu
                peux tirer un champion aléatoire pour ton équipe.
              </p>
              <button className="primary-button" onClick={() => setRewardOpen(true)}>
                <Icon name="dice" />
                Tirer mon champion
              </button>
            </div>
          )}

          {run.started && SHOW_ITEMS && (
            <ItemBagPanel
              items={runLog.current.items ?? {}}
              team={inventory}
              activeBall={runLog.current.activeBall?.item}
              activeShiny={runLog.current.activeShiny?.item}
              activeBribe={runLog.current.activeBribe?.item}
              activeRepel={runLog.current.activeRepel?.item}
              activeLoot={runLog.current.activeLoot?.item}
              order={runLog.current.itemOrder}
              onReorder={(itemOrder) =>
                setRunLog((log) => ({ ...log, current: { ...log.current, itemOrder } }))
              }
              onUse={consumeItem}
              onActivate={activateItem}
            />
          )}

          {inventory.length ? (
            <div
              ref={inventoryGrid}
              className={`inventory-grid ${inventorySorted ? "sorted" : ""} ${
                draggingId ? "is-dragging" : ""
              }`}
            >
              {inventory.map((champion, index) => (
                <div
                  className={`inventory-item ${draggingId === champion.id ? "dragging" : ""}`}
                  key={champion.id}
                  data-inventory-id={champion.id}
                  title="Glisser pour changer l'ordre"
                  onPointerDown={(event) => onInventoryPointerDown(event, champion.id)}
                  onPointerMove={onInventoryPointerMove}
                  onPointerUp={endInventoryDrag}
                  onPointerCancel={endInventoryDrag}
                  onContextMenu={(event) => draggingId && event.preventDefault()}
                >
                  <ChampionCard
                    champion={champion}
                    index={index}
                    compact
                    starter={run.started && runLog.current.starter?.id === champion.id}
                    shiny={champion.shiny}
                    nameField={
                      renamingId === champion.id ? (
                        <NicknameInput
                          champion={champion}
                          onSubmit={(nickname) => renameChampion(champion.id, nickname)}
                          onCancel={() => setRenamingId(null)}
                        />
                      ) : undefined
                    }
                    progress={{
                      level: levelOf(champion),
                      games: champion.games,
                      wins: champion.wins,
                      boredom: champion.boredom,
                      overexposure: champion.overexposure,
                      streak: champion.streak,
                      favorite: champion.id === favorite?.id,
                      exhausted: champion.exhausted,
                      playable: playableTeam.has(champion.id),
                    }}
                  />
                  {champion.quantity > 1 && <span className="quantity">×{champion.quantity}</span>}
                  {champion.trinket && itemDef(champion.trinket) ? (
                    <TrinketBadge
                      champion={champion}
                      item={itemDef(champion.trinket)!}
                      onOpen={() => setTrinketOf(champion.id)}
                    />
                  ) : (
                    SHOW_ITEMS && (
                      <span
                        className="trinket-badge empty"
                        role="img"
                        aria-label="Emplacement de trinket vide"
                        title="Emplacement de trinket vide : glisse ici un trinket du sac d'objets"
                      />
                    )
                  )}
                  <button
                    className="delete-champion"
                    onClick={() => removeChampion(champion.id)}
                    aria-label={`Supprimer ${displayName(champion)} de l'inventaire`}
                    title={`Supprimer ${displayName(champion)}`}
                  >
                    <Icon name="trash" size={17} />
                  </button>
                  <button
                    className="delete-champion rename-champion"
                    onClick={() => setRenamingId(champion.id)}
                    aria-label={`Renommer ${displayName(champion)}`}
                    title={`Renommer ${displayName(champion)}`}
                  >
                    <Icon name="pencil" size={17} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <span>
                <Icon name="archive" size={30} />
              </span>
              <h2>Votre collection attend son premier champion.</h2>
              <p>Effectuez un tirage ou ajoutez-en un manuellement.</p>
              <button onClick={() => setPage("draw")}>Commencer un tirage</button>
            </div>
          )}
        </section>
      )}

      {sacrificeAsk && (
        <SacrificeDialog
          key={sacrificeAsk.request.match.id}
          item={sacrificeAsk.item}
          request={sacrificeAsk.request}
          onChoose={sacrificeAsk.resolve}
        />
      )}
      {fledAlert && <FledDialog fled={fledAlert} onClose={() => setFledAlert(null)} />}
      {recap && !fledAlert && (
        <SyncRecapDialog
          outcome={recap.outcome}
          scoreAfter={recap.scoreAfter}
          catalog={championCatalog}
          onClose={() => setRecap(null)}
          onOpenBag={() => {
            localStorage.setItem(BAG_OPEN_STORAGE_KEY, "1");
            setRecap(null);
            setPage("inventory");
          }}
        />
      )}
      {/* Une popup à la fois : les ARAM passent après la synchro et le récap des parties comptées. */}
      {aramRecap && !syncing && !fledAlert && !recap && (
        <AramRecapDialog
          results={aramRecap}
          catalog={championCatalog}
          onClose={() => setAramRecap(null)}
          onOpenBag={() => {
            localStorage.setItem(BAG_OPEN_STORAGE_KEY, "1");
            setAramRecap(null);
            setPage("inventory");
          }}
        />
      )}
      {rewardOpen && !fledAlert && !recap && !aramRecap && (
        <StreakRewardDialog
          teamFull={totalChampions >= MAX_INVENTORY_SIZE}
          onDraw={drawStreakReward}
          onClose={() => setRewardOpen(false)}
        />
      )}

      {trinketChampion && wornTrinket && (
        <TrinketDialog
          champion={trinketChampion}
          item={wornTrinket}
          onDestroy={() => destroyTrinket(trinketChampion, wornTrinket)}
          onClose={() => setTrinketOf(null)}
        />
      )}

      {showAdd && (
        <div className="modal-backdrop" onMouseDown={() => setShowAdd(false)}>
          <div className="modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowAdd(false)} aria-label="Fermer">
              <Icon name="close" />
            </button>
            <div className="eyebrow">
              <Icon name="plus" size={16} />
              AJOUT MANUEL
            </div>
            <h2>Choisir un champion</h2>
            <p>Ajoutez un nouveau combattant à votre collection.</p>
            <label htmlFor="champion-select">Champion</label>
            <select
              id="champion-select"
              value={selectedId}
              onChange={(event) => setSelectedId(event.target.value)}
              disabled={catalogLoading || !championCatalog.length}
            >
              {catalogLoading && <option>Chargement des champions...</option>}
              {!catalogLoading && !addableChampions.length && (
                <option>Aucun champion disponible</option>
              )}
              {!catalogLoading &&
                addableChampions.map((champion) => (
                  <option value={champion.id} key={champion.id}>
                    {champion.name}
                  </option>
                ))}
            </select>
            {selectedChampion && (
              <div className="selected-preview">
                <img src={imageUrl(selectedChampion.id)} alt="" />
                <div>
                  <strong>{selectedChampion.name}</strong>
                  <span>{selectedChampion.title}</span>
                </div>
              </div>
            )}
            <button
              className="primary-button modal-add"
              onClick={addSelected}
              disabled={!selectedChampion}
            >
              <Icon name="check" />
              Ajouter à l'inventaire
            </button>
          </div>
        </div>
      )}
      {import.meta.env.DEV && <DevTools catalog={championCatalog} onTestRecap={openTestRecap} onSimulateMatch={simulateMatch} />}
    </main>
  );
}
