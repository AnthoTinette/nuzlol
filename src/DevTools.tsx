import { useState } from "react";
import { lossPenalty } from "./settings";
import { cloudStorage, flush, getSaveStatus, storedKeys, TABLE } from "./storage";

// Outils de développement, affichés seulement avec `npm run dev` (import.meta.env.DEV).
// Ils écrivent dans la table de dev (voir TABLE dans storage.ts), jamais dans les vraies données.

type Champion = { id: string; name: string; title: string; color: string };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function shuffle<T>(items: T[]) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

const plain = ({ id, name, title, color }: Champion): Champion => ({ id, name, title, color });

function lost(
  champion: Champion,
  lostAt: number,
  level: number,
  games: number,
  reason: "removed" | "fled" | "defeat" | "overexposed",
  addedAt?: number,
) {
  return {
    ...plain(champion),
    quantity: 1,
    lostAt,
    level,
    games,
    wins: level - 1,
    reason,
    penalty: lossPenalty(level),
    ...(addedAt ? { addedAt } : {}),
  };
}

// Jeu de données fictif : une run en cours (n° 3) avec une équipe variée, deux runs terminées,
// un historique de parties et une roue prête à lancer.
function buildSeed(catalog: Champion[], now: number): Record<string, unknown> {
  const picked = shuffle(catalog).slice(0, 14);
  const [a, b, c, d, lostA, lostB, oldA, oldB, oldC, oldD, wheelX, wheelY, wheelZ, other] = picked;
  const syncedAt = now - HOUR;
  const runStart = now - 3 * DAY;

  const inventory = [
    // Niveau 4, fatigué : une partie de plus d'affilée et il est épuisé.
    { ...plain(a), quantity: 1, wins: 3, games: 5, boredom: 0, streak: 3, overexposure: 4 },
    // Épuisé : injouable tant que sa fatigue n'est pas retombée à 0.
    { ...plain(b), quantity: 1, wins: 1, games: 3, boredom: 2, streak: 0, overexposure: 3, exhausted: true },
    // Presque à bout d'ennui : il fuit s'il n'est pas joué à la prochaine partie.
    { ...plain(c), quantity: 1, wins: 0, games: 1, boredom: 5, streak: 0, overexposure: 0 },
    // Version shiny, pour voir son rendu.
    { ...plain(d), quantity: 1, wins: 0, games: 0, boredom: 0, streak: 0, overexposure: 0, shiny: true },
  ].map((champion, index) => ({
    ...champion,
    // Starter au début de la run, puis une capture toutes les ~14 h : la timeline s'étale.
    addedAt: runStart + index * 14 * HOUR,
    syncedAt,
  }));

  // Score partie par partie (graphique du dashboard) : 14 parties, 236 points à l'arrivée.
  const deltas = [15, 16, -10, 20, 24, -35, 18, 22, 30, -10, 26, 34, 40, 46];
  const players = [a, lostA, a, b, a, lostA, c, a, b, a, lostB, a, b, a];
  let score = 0;
  const curve = deltas.map((delta, index) => {
    score = Math.max(0, score + delta);
    return {
      at: runStart + (index + 1) * ((3 * DAY - 2 * HOUR) / deltas.length),
      points: score,
      delta,
      champion: players[index].name,
      result: delta > 0 ? "win" : "loss",
    };
  });
  // Paliers de 100 points : la partie qui les a franchis.
  const milestones = [100, 200].map((points) => ({
    points,
    at: curve.find((point) => point.points >= points)?.at ?? now,
  }));

  const runLog = {
    current: {
      startedAt: runStart,
      starter: plain(a),
      lost: [
        lost(lostA, now - 2 * DAY, 3, 6, "defeat", runStart + 5 * HOUR),
        lost(lostB, now - DAY, 2, 3, "fled", runStart + 20 * HOUR),
      ],
      points: 236,
      milestones,
      curve,
      games: 14,
      winStreak: 2, // une victoire de plus déclenche le tirage de récompense
      streakReward: false,
      // sac d'objets de la run
      items: { potion: 2, remedy: 1, tibbers: 1, elixir: 1, superball: 1, masterball: 1, overmegabrokenball: 1, shinypotion: 1, mvp: 1, ballsac: 1, praynspray: 1, dyson: 1, hunterpact: 1, steelheart: 1, cushion: 1, scapehen: 1, greedcoin: 1, cursedblade: 1, guardianangel: 1, luckyclover: 1, prism: 1 },
      // moula et marchand présent, pour tester la boutique
      moula: 320,
      merchantGames: 0,
      merchant: {
        at: now,
        offers: [{ item: "potion" }, { item: "superball" }, { item: "hunterpact" }, { item: "mvp" }, { item: "guardianangel" }],
      },
    },
    history: [
      {
        number: 2,
        startedAt: now - 12 * DAY,
        endedAt: now - 4 * DAY,
        starter: plain(oldC),
        lost: [
          lost(oldC, now - 9 * DAY, 4, 9, "overexposed"),
          lost(oldD, now - 4 * DAY, 3, 7, "defeat"),
        ],
        points: 71,
        games: 19,
      },
      {
        number: 1,
        startedAt: now - 20 * DAY,
        endedAt: now - 15 * DAY,
        starter: plain(oldA),
        lost: [
          lost(oldA, now - 17 * DAY, 2, 4, "fled"),
          lost(oldB, now - 15 * DAY, 3, 8, "defeat"),
        ],
        points: 34,
        games: 12,
      },
    ],
  };

  // Parties de la plus récente à la plus ancienne, toutes avant la dernière synchro.
  const plays: { champion: Champion; win: boolean; kda: [number, number, number] }[] = [
    { champion: a, win: true, kda: [4, 2, 4] },
    { champion: a, win: true, kda: [7, 3, 9] },
    { champion: b, win: false, kda: [2, 6, 5] },
    { champion: a, win: true, kda: [9, 1, 6] },
    { champion: lostB, win: false, kda: [1, 7, 3] },
    { champion: b, win: true, kda: [5, 4, 12] },
    { champion: c, win: false, kda: [3, 5, 2] },
    { champion: other, win: true, kda: [6, 2, 8] },
  ];
  const matches = plays.map(({ champion, win, kda: [kills, deaths, assists] }, index) => ({
    id: `DEV_${index + 1}`,
    championName: champion.id,
    kills,
    deaths,
    assists,
    win,
    remake: false,
    cs: 140 + index * 17,
    durationSec: 1500 + index * 97,
    queueId: 420,
    gameMode: "CLASSIC",
    position: "MIDDLE",
    playedAt: syncedAt - (index + 1) * 3 * HOUR,
    // La dernière victoire a rempli la roue : 2 kills sur X, 1 sur Y et Z, 4 assists.
    victims:
      index === 0
        ? [
            { champion: wheelX.id, count: 2, assists: 2 },
            { champion: wheelY.id, count: 1, assists: 1 },
            { champion: wheelZ.id, count: 1, assists: 1 },
          ]
        : undefined,
    rating: {
      score: win ? 78 - index * 3 : 41 + index,
      scale: 100,
      rank: win ? 1 + (index % 3) : 6 + (index % 4),
      teamRank: win ? 1 + (index % 2) : 3 + (index % 3),
      badge: index === 0 ? "MVP" : undefined,
    },
  }));

  return {
    "rift-vault-inventory": inventory,
    "rift-vault-run": { number: 3, started: true },
    "rift-vault-run-log": runLog,
    "rift-vault-history": {
      riotId: "Testeur#DEV",
      region: "euw1",
      fetchedAt: syncedAt,
      result: { gameName: "Testeur", tagLine: "DEV", matches, fetchedCount: matches.length },
    },
    "rift-vault-last-sync": syncedAt,
    "rift-vault-wheel-seen": matches.map((match) => match.id),
    // 5 % par kill + 4 assists × 3 % partagés entre les 3 champions tués, le reste en « raté ».
    "rift-vault-wheel": [
      { id: wheelX.id, name: wheelX.name, weight: 14, champion: plain(wheelX) },
      { id: wheelY.id, name: wheelY.name, weight: 9, champion: plain(wheelY) },
      { id: wheelZ.id, name: wheelZ.name, weight: 9, champion: plain(wheelZ) },
      { id: "text:miss", name: "Dans le cul", weight: 68 },
    ],
    "rift-vault-wheel-manual": "0",
    // MVP de la dernière victoire : 2 lancers.
    "rift-vault-wheel-spins": { matchId: "DEV_1", allowed: 2, used: 0 },
  };
}

// Même jeu de données, avec le marchand déjà passé (parties 3, 8 et 13 sur 14, une toutes les 5)
// et reparti : il revient dans 4 parties. Montre ses passages et le prochain sur le graphique.
const MERCHANT_EVERY = 5; // voir MERCHANT_EVERY dans App.tsx
function buildMerchantSeed(catalog: Champion[], now: number): Record<string, unknown> {
  const seed = buildSeed(catalog, now);
  const log = seed["rift-vault-run-log"] as {
    current: { curve: { at: number }[]; merchant?: unknown } & Record<string, unknown>;
  };
  const { curve } = log.current;
  const comesIn = 4;
  const done = MERCHANT_EVERY - comesIn; // parties jouées depuis son dernier passage
  const visits = curve
    .map((point, index) => ({ at: point.at, game: index + 1 }))
    .filter(({ game }) => game <= curve.length - done && (curve.length - done - game) % MERCHANT_EVERY === 0)
    .map(({ at }) => at);
  delete log.current.merchant;
  log.current.merchantGames = done;
  log.current.merchantVisits = visits;
  return seed;
}

// Même jeu de données, sac rempli de balls et d'objets qui agissent sur la roue, et aucune roue en
// attente : on active un objet, puis « Simuler une victoire / défaite » remplit la roue avec.
function buildWheelItemsSeed(catalog: Champion[], now: number): Record<string, unknown> {
  const seed = buildSeed(catalog, now);
  const log = seed["rift-vault-run-log"] as { current: Record<string, unknown> };
  log.current.items = {
    superball: 2,
    masterball: 2,
    overmegabrokenball: 1,
    ballsac: 2,
    praynspray: 2,
    shinypotion: 2,
    hunterpact: 2,
    prism: 1,
  };
  delete log.current.merchant;
  log.current.merchantGames = 0;
  seed["rift-vault-wheel"] = [];
  seed["rift-vault-wheel-spins"] = { matchId: "DEV_1", allowed: 2, used: 2 };
  return seed;
}

function clearAll() {
  for (const key of storedKeys()) cloudStorage.removeItem(key);
}

// Envoie tout à Supabase puis recharge la page : l'application relit alors les nouvelles données.
async function saveAndReload() {
  await flush();
  if (getSaveStatus() === "error") {
    window.alert("La sauvegarde dans Supabase a échoué (voir la console). Rien n'a été rechargé.");
    return;
  }
  window.location.reload();
}

export default function DevTools({
  catalog,
  onTestRecap,
  onSimulateMatch,
}: {
  catalog: Champion[];
  // Simule une partie qui vient de se terminer, puis synchronise (sans appel à Riot).
  onSimulateMatch?: (win: boolean, aram?: boolean) => void;
  // Ouvre le récap de fin de game avec des parties de test (aucune donnée modifiée).
  onTestRecap?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // Garde-fou : jamais sur les vraies données, même si VITE_DATA_TABLE force user_data.
  if (TABLE === "user_data") return null;

  async function run(action: () => void) {
    setBusy(true);
    try {
      action();
      await saveAndReload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dev-tools">
      <button className="dev-tools-toggle" onClick={() => setOpen((value) => !value)}>
        DEV · {TABLE}
      </button>
      {open && (
        <div className="dev-tools-panel">
          <button
            disabled={busy || catalog.length < 14}
            title={catalog.length < 14 ? "Catalogue des champions en cours de chargement" : ""}
            onClick={() => {
              if (!window.confirm(`Remplacer toutes les données de ${TABLE} par des données de test ?`))
                return;
              void run(() => {
                clearAll();
                for (const [key, value] of Object.entries(buildSeed(catalog, Date.now()))) {
                  cloudStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
                }
              });
            }}
          >
            Charger des données de test
          </button>
          <button
            disabled={busy || catalog.length < 14}
            title="Données de test, marchand déjà passé 3 fois et de retour dans 4 parties (graphique du dashboard)"
            onClick={() => {
              if (!window.confirm(`Remplacer toutes les données de ${TABLE} par le scénario du marchand ?`))
                return;
              void run(() => {
                clearAll();
                for (const [key, value] of Object.entries(buildMerchantSeed(catalog, Date.now()))) {
                  cloudStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
                }
              });
            }}
          >
            Scénario : marchand dans 4 parties
          </button>
          <button
            disabled={busy || catalog.length < 14}
            title="Sac rempli de balls, Spray n' Pray et potions shiny, sans roue en attente"
            onClick={() => {
              if (!window.confirm(`Remplacer toutes les données de ${TABLE} par le scénario des balls ?`))
                return;
              void run(() => {
                clearAll();
                for (const [key, value] of Object.entries(buildWheelItemsSeed(catalog, Date.now()))) {
                  cloudStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
                }
              });
            }}
          >
            Scénario : balls et objets de roue
          </button>
          {onSimulateMatch && (
            <>
              <button
                title="Partie terminée à l'instant avec le champion le plus reposé, 3 kills ; puis synchro"
                onClick={() => {
                  setOpen(false);
                  onSimulateMatch(true);
                }}
              >
                Simuler une victoire
              </button>
              <button
                title="Partie terminée à l'instant avec le champion le plus reposé, 3 kills ; puis synchro"
                onClick={() => {
                  setOpen(false);
                  onSimulateMatch(false);
                }}
              >
                Simuler une défaite
              </button>
              <button
                title="ARAM gagnée à l'instant : donne un objet, sans rien changer d'autre ; puis synchro"
                onClick={() => {
                  setOpen(false);
                  onSimulateMatch(true, true);
                }}
              >
                Simuler une ARAM gagnée
              </button>
              <button
                title="ARAM perdue à l'instant : aucun objet, sans rien changer d'autre ; puis synchro"
                onClick={() => {
                  setOpen(false);
                  onSimulateMatch(false, true);
                }}
              >
                Simuler une ARAM perdue
              </button>
            </>
          )}
          <button
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Effacer toutes les données de ${TABLE} ?`)) return;
              void run(clearAll);
            }}
          >
            Tout réinitialiser
          </button>
          {onTestRecap && (
            <button
              onClick={() => {
                setOpen(false);
                onTestRecap();
              }}
            >
              Tester le récap de fin de game
            </button>
          )}
        </div>
      )}
    </div>
  );
}
