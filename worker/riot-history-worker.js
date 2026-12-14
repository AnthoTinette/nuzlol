// Cloudflare Worker : proxy vers l'API Riot pour l'historique des parties de League of Legends.
//
// Secret requis    : RIOT_API_KEY      (ta clé Riot, jamais dans le code)
// Variable facultative : ALLOWED_ORIGIN (adresses de ton site, séparées par des virgules)
//
// Appel : GET ?riotId=Pseudo%23TAG&region=euw1&count=20
//   Facultatifs, pour économiser le quota Riot :
//   &since=<timestamp ms>  -> seulement les parties commencées après (synchro incrémentale)
//   &puuid=<puuid>         -> PUUID déjà connu du compte : évite la requête Account-V1
//   &start=<n>             -> saute les n parties les plus récentes (pagination, reconstitution)
//   &lite=1                -> sans la timeline (pas de victimes) : deux fois moins de requêtes
//   La réponse contient le puuid, que le site garde pour les synchros suivantes.
//
// Classement des joueurs (facultatif) :
//   Liaison KV requise  : SCORES      (Workers & Pages > ton Worker > Liaisons > KV namespace)
//   Secret facultatif   : SCORE_KEY   (si défini, le site doit envoyer le même en-tête x-score-key)
//   GET  /leaderboard   -> liste des joueurs triés par meilleur score (le site retrie par LoLdex)
//   POST /score         -> enregistre le score et l'équipe actuelle d'un joueur (JSON)

// Serveur de jeu -> routage régional de l'API Riot.
const ROUTING = {
  euw1: "europe",
  eun1: "europe",
  tr1: "europe",
  ru: "europe",
  na1: "americas",
  br1: "americas",
  la1: "americas",
  la2: "americas",
  kr: "asia",
  jp1: "asia",
  oc1: "sea",
};

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

// Files prises en compte par le site (mêmes valeurs que COUNTED_QUEUES dans App.tsx).
const COUNTED_QUEUES = new Set([400, 420, 430, 440, 490]);

// Limites d'une clé personnelle : 20 requêtes / seconde et 100 / 2 minutes.
// Chaque partie coûte 1 requête (détail), plus 1 pour la timeline si elle est dans une file comptée
// (hors remake) : la timeline sert à remplir la roue après la partie, victoire comme défaite. Un lot
// de 5 parties en fait au plus 10, suivi d'une pause.
const MATCH_BATCH_SIZE = 5;
const BATCH_PAUSE_MS = 700;
// En cas de 429, on attend et on réessaie seulement si Riot demande une courte pause.
const MAX_RETRY_WAIT_SECONDS = 5;

// Une partie terminée ne change plus : on la garde pour ne pas la redemander à Riot.
const MATCH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MATCH_CACHE_MAX_ENTRIES = 600;

// Caches en mémoire (propres à chaque instance du Worker) pour ménager le quota Riot.
const cache = new Map();
const matchCache = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class RiotError extends Error {
  constructor(status, retryAfter) {
    super(`Riot API ${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expires < Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value) {
  if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
}

function getMatchCached(id, puuid) {
  const entry = matchCache.get(`${id}:${puuid}`);
  if (!entry) return null;
  if (entry.expires < Date.now()) {
    matchCache.delete(`${id}:${puuid}`);
    return null;
  }
  return entry.value;
}

function setMatchCached(id, puuid, value) {
  if (matchCache.size >= MATCH_CACHE_MAX_ENTRIES) matchCache.delete(matchCache.keys().next().value);
  matchCache.set(`${id}:${puuid}`, { expires: Date.now() + MATCH_CACHE_TTL_MS, value });
}

// Sans ALLOWED_ORIGIN, tout le monde peut appeler. Avec, un navigateur venant d'un autre site est refusé.
// Cela ne protège pas contre un appel direct (curl) : c'est un garde-fou, pas une authentification.
function corsFor(request, env) {
  const allowed = (env.ALLOWED_ORIGIN || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const origin = request.headers.get("Origin");
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, x-score-key",
    Vary: "Origin",
  };
  if (!allowed.length) return { headers: { ...headers, "Access-Control-Allow-Origin": "*" }, forbidden: false };
  if (!origin) return { headers: { ...headers, "Access-Control-Allow-Origin": allowed[0] }, forbidden: false };
  if (allowed.includes(origin)) {
    return { headers: { ...headers, "Access-Control-Allow-Origin": origin }, forbidden: false };
  }
  return { headers, forbidden: true };
}

async function riot(url, apiKey, attempt = 0) {
  const response = await fetch(url, { headers: { "X-Riot-Token": apiKey } });
  if (response.status === 429 && attempt < 2) {
    const wait = Number(response.headers.get("Retry-After")) || 1;
    if (wait <= MAX_RETRY_WAIT_SECONDS) {
      await sleep(wait * 1000 + 100);
      return riot(url, apiKey, attempt + 1);
    }
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("Retry-After")) || undefined;
    throw new RiotError(response.status, retryAfter);
  }
  return response.json();
}

// Compte, dans la timeline, les kills et assists du joueur sur chaque adversaire :
// [{ champion, count (kills), assists }], du plus tué au moins tué.
// Renvoie null si la timeline est inutilisable : la partie s'affiche alors sans cette ligne.
function killsByOpponent(match, timeline, me) {
  const frames = timeline?.info?.frames;
  if (!Array.isArray(frames)) return null;
  const champions = new Map(
    match.info.participants.map((participant) => [participant.participantId, participant]),
  );
  const tally = new Map();
  const entryFor = (victim) => {
    if (!tally.has(victim.championName)) tally.set(victim.championName, { count: 0, assists: 0 });
    return tally.get(victim.championName);
  };
  for (const frame of frames) {
    for (const event of frame.events ?? []) {
      if (event.type !== "CHAMPION_KILL") continue;
      const victim = champions.get(event.victimId);
      // Un adversaire uniquement : on ignore les morts accidentelles de l'équipe.
      if (!victim || victim.teamId === me.teamId) continue;
      if (event.killerId === me.participantId) entryFor(victim).count += 1;
      else if ((event.assistingParticipantIds ?? []).includes(me.participantId)) entryFor(victim).assists += 1;
    }
  }
  return [...tally]
    .map(([champion, value]) => ({ champion, ...value }))
    .sort(
      (first, second) =>
        second.count - first.count ||
        second.assists - first.assists ||
        first.champion.localeCompare(second.champion),
    );
}

// ---------- Note de la partie (MVP / ACE) ----------
// Note maison sur 100, calculée pour les 10 joueurs puis comparée entre eux. Ce n'est pas la note
// d'un site en particulier : chaque critère est comparé au meilleur de la partie, avec des poids
// qui dépendent du poste (le support compte surtout sur la vision et la participation aux kills,
// le carry sur les dégâts et l'or, le jungler sur les objectifs).
const RATING_WEIGHTS = {
  TOP: { kda: 0.18, damage: 0.22, kp: 0.12, gold: 0.16, vision: 0.06, objectives: 0.14, survival: 0.12 },
  JUNGLE: { kda: 0.16, damage: 0.14, kp: 0.22, gold: 0.1, vision: 0.1, objectives: 0.18, survival: 0.1 },
  MIDDLE: { kda: 0.18, damage: 0.28, kp: 0.14, gold: 0.16, vision: 0.06, objectives: 0.06, survival: 0.12 },
  BOTTOM: { kda: 0.18, damage: 0.28, kp: 0.12, gold: 0.18, vision: 0.06, objectives: 0.08, survival: 0.1 },
  UTILITY: { kda: 0.2, damage: 0.04, kp: 0.26, gold: 0.04, vision: 0.3, objectives: 0.04, survival: 0.12 },
};
const KDA_CAP = 8;

// Renvoie { score (sur 100), scale, rank, teamRank, badge, mvp: { champion, score } } pour le joueur demandé,
// ou null si les statistiques de la partie sont incomplètes.
function rateMatch(match, me) {
  const players = match.info.participants;
  if (players.length < 10) return null;

  const teamTotals = new Map();
  for (const player of players) {
    const totals = teamTotals.get(player.teamId) ?? { kills: 0, damage: 0 };
    totals.kills += player.kills ?? 0;
    totals.damage += player.totalDamageDealtToChampions ?? 0;
    teamTotals.set(player.teamId, totals);
  }

  const stats = players.map((player) => {
    const team = teamTotals.get(player.teamId);
    return {
      player,
      kda: Math.min(((player.kills ?? 0) + (player.assists ?? 0)) / Math.max(player.deaths ?? 0, 1), KDA_CAP),
      damage: team.damage > 0 ? (player.totalDamageDealtToChampions ?? 0) / team.damage : 0,
      kp: team.kills > 0 ? ((player.kills ?? 0) + (player.assists ?? 0)) / team.kills : 0,
      gold: player.goldEarned ?? 0,
      vision: player.visionScore ?? 0,
      objectives: player.damageDealtToObjectives ?? 0,
      deaths: player.deaths ?? 0,
    };
  });

  const maxOf = (field) => Math.max(...stats.map((entry) => entry[field]), 0);
  const maxima = {
    kda: maxOf("kda"),
    damage: maxOf("damage"),
    kp: maxOf("kp"),
    gold: maxOf("gold"),
    vision: maxOf("vision"),
    objectives: maxOf("objectives"),
  };
  const maxDeaths = maxOf("deaths");
  const relative = (value, max) => (max > 0 ? value / max : 0);

  const rated = stats.map((entry) => {
    const weights = RATING_WEIGHTS[entry.player.teamPosition] ?? RATING_WEIGHTS.MIDDLE;
    const survival = maxDeaths > 0 ? 1 - entry.deaths / maxDeaths : 1;
    const total =
      weights.kda * relative(entry.kda, maxima.kda) +
      weights.damage * relative(entry.damage, maxima.damage) +
      weights.kp * relative(entry.kp, maxima.kp) +
      weights.gold * relative(entry.gold, maxima.gold) +
      weights.vision * relative(entry.vision, maxima.vision) +
      weights.objectives * relative(entry.objectives, maxima.objectives) +
      weights.survival * survival;
    return { player: entry.player, score: Math.round(total * 100) };
  });

  const byScore = [...rated].sort((first, second) => second.score - first.score);
  const mine = rated.find((entry) => entry.player === me);
  if (!mine) return null;
  const rank = byScore.findIndex((entry) => entry.player === me) + 1;
  const teammates = byScore.filter((entry) => entry.player.teamId === me.teamId);
  const teamRank = teammates.findIndex((entry) => entry.player === me) + 1;
  // Un MVP par partie (meilleur de l'équipe gagnante) et un ACE (meilleur de l'équipe perdante).
  const winning = byScore.find((entry) => entry.player.win);
  // Les 10 notes : Riot ID (public en jeu), champion, poste, équipe et K/D/A de chaque joueur.
  const positionOrder = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  const ratings = rated
    .map((entry) => ({
      ...(entry.player.riotIdGameName
        ? { name: entry.player.riotIdGameName, tag: entry.player.riotIdTagline ?? "" }
        : entry.player.summonerName
          ? { name: entry.player.summonerName }
          : {}),
      kills: entry.player.kills ?? 0,
      deaths: entry.player.deaths ?? 0,
      assists: entry.player.assists ?? 0,
      champion: entry.player.championName,
      position: entry.player.teamPosition ?? "",
      ally: entry.player.teamId === me.teamId,
      score: entry.score,
      rank: byScore.indexOf(entry) + 1,
      ...(entry.player === me ? { me: true } : {}),
    }))
    .sort(
      (first, second) =>
        Number(second.ally) - Number(first.ally) ||
        positionOrder.indexOf(first.position) - positionOrder.indexOf(second.position),
    );
  return {
    score: mine.score,
    scale: 100,
    rank,
    teamRank,
    ...(teamRank === 1 ? { badge: me.win ? "MVP" : "ACE" } : {}),
    ...(winning ? { mvp: { champion: winning.player.championName, score: winning.score } } : {}),
    players: ratings,
  };
}

// Stats détaillées du joueur demandé, plus, pour chacun des 10 joueurs, son Riot ID, son champion,
// son K/D/A et sa note (voir rateMatch).
function summarize(match, puuid, timeline) {
  const me = match.info.participants.find((participant) => participant.puuid === puuid);
  if (!me) return null;
  const victims = killsByOpponent(match, timeline, me);
  const rating = rateMatch(match, me);
  // Depuis la mise à jour des durées, gameDuration est en secondes si gameEndTimestamp existe.
  const durationSec = match.info.gameEndTimestamp
    ? match.info.gameDuration
    : Math.round(match.info.gameDuration / 1000);
  return {
    id: match.metadata.matchId,
    championName: me.championName,
    kills: me.kills,
    deaths: me.deaths,
    assists: me.assists,
    win: me.win,
    remake: Boolean(me.gameEndedInEarlySurrender),
    cs: me.totalMinionsKilled + me.neutralMinionsKilled,
    durationSec,
    queueId: match.info.queueId,
    gameMode: match.info.gameMode,
    position: me.teamPosition ?? "",
    playedAt: match.info.gameEndTimestamp ?? match.info.gameCreation,
    ...(victims ? { victims } : {}),
    ...(rating ? { rating } : {}),
  };
}

// ---------- Classement ----------

const MAX_SCORE_VALUE = 1_000_000;
const LEADERBOARD_MAX_PLAYERS = 100;
const scoreNumber = (value) =>
  Math.min(Math.max(Math.floor(Number(value)) || 0, 0), MAX_SCORE_VALUE);

// Équipe actuelle du joueur (champions disponibles) : 6 champions au plus, identifiants Data Dragon.
const MAX_TEAM_SIZE = 6;
function cleanTeam(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && /^[A-Za-z0-9]{1,30}$/.test(String(item.id ?? "")))
    .slice(0, MAX_TEAM_SIZE)
    .map((item) => ({
      id: String(item.id),
      level: Math.min(Math.max(Math.floor(Number(item.level)) || 1, 1), 99),
      quantity: Math.min(Math.max(Math.floor(Number(item.quantity)) || 1, 1), MAX_TEAM_SIZE),
    }));
}

async function handleLeaderboard(request, env, json) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!env.SCORES) return json({ error: "scoreboard_not_configured" }, 501);

  const listed = await env.SCORES.list({ prefix: "player:", limit: LEADERBOARD_MAX_PLAYERS });
  const players = (
    await Promise.all(listed.keys.map((key) => env.SCORES.get(key.name, "json")))
  ).filter(Boolean);
  players.sort(
    (first, second) =>
      second.bestScore - first.bestScore ||
      second.runsDone - first.runsDone ||
      second.games - first.games,
  );
  return json({ players });
}

async function handleScore(request, env, json) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!env.SCORES) return json({ error: "scoreboard_not_configured" }, 501);
  if (env.SCORE_KEY && request.headers.get("x-score-key") !== env.SCORE_KEY) {
    return json({ error: "unauthorized" }, 401);
  }

  const text = await request.text();
  if (text.length > 4000) return json({ error: "bad_request" }, 400);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "bad_request" }, 400);
  }

  const riotId = String(body?.riotId ?? "").trim();
  const region = String(body?.region ?? "").toLowerCase();
  const hash = riotId.lastIndexOf("#");
  const routing = ROUTING[region];
  if (!routing || riotId.length > 40 || hash < 1 || hash === riotId.length - 1) {
    return json({ error: "bad_request" }, 400);
  }
  const gameName = riotId.slice(0, hash).trim();
  const tagLine = riotId.slice(hash + 1).trim();
  const kvKey = `player:${region}:${gameName.toLowerCase()}#${tagLine.toLowerCase()}`;

  const existing = await env.SCORES.get(kvKey, "json");
  let displayName = existing?.gameName ?? gameName;
  let displayTag = existing?.tagLine ?? tagLine;

  // Premier envoi : on vérifie que ce compte Riot existe, pour éviter les noms inventés.
  if (!existing) {
    if (!env.RIOT_API_KEY) return json({ error: "server_not_configured" }, 500);
    try {
      const accountHost = routing === "sea" ? "asia" : routing;
      const account = await riot(
        `https://${accountHost}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`,
        env.RIOT_API_KEY,
      );
      displayName = account.gameName ?? gameName;
      displayTag = account.tagLine ?? tagLine;
    } catch (error) {
      if (error instanceof RiotError && error.status === 404) {
        return json({ error: "not_found" }, 404);
      }
      if (error instanceof RiotError && error.status === 429) {
        return json({ error: "rate_limited", retryAfter: error.retryAfter ?? 10 }, 429);
      }
      console.error(error);
      return json({ error: "upstream_error" }, 502);
    }
  }

  const currentScore = scoreNumber(body.currentScore);
  const record = {
    gameName: displayName,
    tagLine: displayTag,
    region,
    currentScore,
    // Le meilleur score et les totaux ne redescendent jamais (ex. navigateur vidé).
    bestScore: Math.max(existing?.bestScore ?? 0, scoreNumber(body.bestScore), currentScore),
    runsDone: Math.max(existing?.runsDone ?? 0, scoreNumber(body.runsDone)),
    games: Math.max(existing?.games ?? 0, scoreNumber(body.games)),
    topLevel: Math.max(existing?.topLevel ?? 0, scoreNumber(body.topLevel)),
    // LoLdex : nombre de champions différents capturés au moins une fois, toutes runs confondues.
    // Il ne redescend jamais ; un ancien site qui ne l'envoie pas garde la dernière valeur connue.
    dex: Math.max(existing?.dex ?? 0, scoreNumber(body.dex)),
    // Champions aperçus en partie mais pas encore capturés. Peut baisser (un aperçu capturé passe
    // dans `dex`) ; un ancien site qui ne l'envoie pas garde la dernière valeur connue.
    seen: body.seen === undefined ? (existing?.seen ?? 0) : scoreNumber(body.seen),
    // L'équipe reflète l'état actuel : elle peut rétrécir (champion perdu, nouvelle run).
    // Un ancien site qui n'envoie pas d'équipe garde la dernière connue.
    team: Array.isArray(body.team) ? cleanTeam(body.team) : (existing?.team ?? []),
    updatedAt: Date.now(),
  };

  // KV gratuit : 1 000 écritures par jour. On n'écrit que si un chiffre ou l'équipe a changé.
  const unchanged =
    existing &&
    ["currentScore", "bestScore", "runsDone", "games", "topLevel", "dex", "seen"].every(
      (field) => existing[field] === record[field],
    ) &&
    JSON.stringify(existing.team ?? []) === JSON.stringify(record.team);
  if (!unchanged) await env.SCORES.put(kvKey, JSON.stringify(record));
  return json({ ok: true });
}

export default {
  async fetch(request, env) {
    const { headers: corsHeaders, forbidden } = corsFor(request, env);
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
    if (forbidden) return json({ error: "forbidden_origin" }, 403);

    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (path.endsWith("/leaderboard")) return handleLeaderboard(request, env, json);
    if (path.endsWith("/score")) return handleScore(request, env, json);

    if (!env.RIOT_API_KEY) return json({ error: "server_not_configured" }, 500);

    const params = new URL(request.url).searchParams;
    const riotId = (params.get("riotId") ?? "").trim();
    const region = (params.get("region") ?? "euw1").toLowerCase();
    const count = Math.min(Math.max(parseInt(params.get("count") ?? "20", 10) || 20, 1), 20);

    const routing = ROUTING[region];
    const hash = riotId.lastIndexOf("#");
    if (!routing || riotId.length > 40 || hash < 1 || hash === riotId.length - 1) {
      return json({ error: "bad_request" }, 400);
    }
    const gameName = riotId.slice(0, hash).trim();
    const tagLine = riotId.slice(hash + 1).trim();

    // Synchro incrémentale : l'API Riot attend des secondes.
    const sinceMs = Number(params.get("since"));
    const startTime =
      Number.isFinite(sinceMs) && sinceMs > 0 ? Math.floor(sinceMs / 1000) : null;
    const start = Math.min(Math.max(parseInt(params.get("start") ?? "0", 10) || 0, 0), 980);
    const lite = params.get("lite") === "1";
    const knownPuuid = params.get("puuid") ?? "";
    if (knownPuuid && !/^[\w-]{20,100}$/.test(knownPuuid)) return json({ error: "bad_request" }, 400);

    const cacheKey = `${region}:${gameName.toLowerCase()}#${tagLine.toLowerCase()}:${count}:${startTime ?? ""}:${knownPuuid}:${start}:${lite ? 1 : 0}`;
    const hit = getCached(cacheKey);
    if (hit) return json(hit);

    try {
      // PUUID fourni par le site : pas besoin de le redemander à Riot.
      // Account-V1 n'existe que sur americas / asia / europe : les serveurs « sea » passent par asia.
      const accountHost = routing === "sea" ? "asia" : routing;
      const lookupAccount = () =>
        riot(
          `https://${accountHost}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`,
          env.RIOT_API_KEY,
        );
      const listIds = (puuid) =>
        riot(
          `https://${routing}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?start=${start}&count=${count}${
            startTime ? `&startTime=${startTime}` : ""
          }`,
          env.RIOT_API_KEY,
        );

      let account = knownPuuid ? { puuid: knownPuuid, gameName, tagLine } : await lookupAccount();
      let ids;
      try {
        ids = await listIds(account.puuid);
      } catch (error) {
        // Un PUUID est chiffré avec la clé API : après un changement de clé, l'ancien est refusé
        // (400). On le redemande alors à Riot.
        if (!(knownPuuid && error instanceof RiotError && error.status === 400)) throw error;
        account = await lookupAccount();
        ids = await listIds(account.puuid);
      }

      // Lots de 5 requêtes avec une pause, pour respecter la limite de 20 requêtes par seconde.
      // Les parties déjà connues viennent du cache et ne coûtent aucune requête.
      const matches = [];
      for (let index = 0; index < ids.length; index += MATCH_BATCH_SIZE) {
        let riotCalls = 0;
        const batch = await Promise.all(
          ids.slice(index, index + MATCH_BATCH_SIZE).map(async (id) => {
            const known = getMatchCached(id, account.puuid);
            if (known) return known;
            riotCalls += 1;
            const match = await riot(
              `https://${routing}.api.riotgames.com/lol/match/v5/matches/${id}`,
              env.RIOT_API_KEY,
            ).catch((error) => {
              if (error instanceof RiotError && error.status === 404) return null;
              throw error;
            });
            if (!match) return null;
            // La timeline donne qui a tué qui, ce qui sert à remplir la roue après une partie
            // comptée, victoire comme défaite : inutile pour les autres files et les remakes. Si
            // elle est introuvable, la partie reste affichée sans.
            const me = match.info?.participants?.find((participant) => participant.puuid === account.puuid);
            const needsTimeline =
              !lite && me && !me.gameEndedInEarlySurrender && COUNTED_QUEUES.has(match.info.queueId);
            let timeline = null;
            if (needsTimeline) {
              riotCalls += 1;
              try {
                timeline = await riot(
                  `https://${routing}.api.riotgames.com/lol/match/v5/matches/${id}/timeline`,
                  env.RIOT_API_KEY,
                );
              } catch (error) {
                if (!(error instanceof RiotError && error.status === 404)) throw error;
              }
            }
            const summary = summarize(match, account.puuid, timeline);
            // Sans timeline, le résumé est incomplet : on ne le garde pas pour les synchros normales.
            if (summary && !lite) setMatchCached(id, account.puuid, summary);
            return summary;
          }),
        );
        for (const summary of batch) if (summary) matches.push(summary);
        if (riotCalls > 0 && index + MATCH_BATCH_SIZE < ids.length) await sleep(BATCH_PAUSE_MS);
      }

      const result = {
        gameName: account.gameName,
        tagLine: account.tagLine,
        puuid: account.puuid,
        matches,
        // Parties listées par Riot (toutes files) : moins que `count`, il n'y en a plus d'autres.
        idCount: ids.length,
      };
      setCached(cacheKey, result);
      return json(result);
    } catch (error) {
      if (error instanceof RiotError) {
        if (error.status === 404) return json({ error: "not_found" }, 404);
        if (error.status === 429) {
          return json({ error: "rate_limited", retryAfter: error.retryAfter ?? 10 }, 429);
        }
        if (error.status === 401 || error.status === 403) return json({ error: "invalid_key" }, 502);
      }
      console.error(error);
      return json({ error: "upstream_error" }, 502);
    }
  },
};
