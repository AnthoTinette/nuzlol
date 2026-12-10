import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Role = "TOP" | "JUNGLE" | "MID" | "ADC" | "SUPPORT";

type Champion = {
  id: string;
  name: string;
  title: string;
  role: Role;
  color: string;
};

// Suivi de la vie d'un champion dans l'équipe.
type InventoryChampion = Champion & {
  quantity: number;
  wins: number; // victoires depuis son arrivée dans l'équipe
  games: number; // parties jouées avec lui depuis son arrivée
  boredom: number; // ennui de 0 à MAX_BOREDOM : +1 par game sans le jouer
  addedAt: number; // arrivée dans l'équipe (timestamp)
  syncedAt: number; // fin de la dernière partie prise en compte (timestamp)
};

type DdragonChampion = {
  id: string;
  name: string;
  title: string;
  tags: string[];
};

const DDRAGON = "https://ddragon.leagueoflegends.com";
const DEFAULT_COLOR = "#596b68";

// Data Dragon ne fournit ni rôle ni couleur : ces surcharges locales sont prioritaires.
const championOverrides: Record<string, { role: Role; color: string }> = {
  Garen: { role: "TOP", color: "#9D352C" },
  Camille: { role: "TOP", color: "#486572" },
  Ornn: { role: "TOP", color: "#963725" },
  Fiora: { role: "TOP", color: "#78648A" },
  Graves: { role: "JUNGLE", color: "#6F4936" },
  Diana: { role: "JUNGLE", color: "#606E8D" },
  JarvanIV: { role: "JUNGLE", color: "#8B7041" },
  Ekko: { role: "JUNGLE", color: "#547E73" },
  Ahri: { role: "MID", color: "#9A4455" },
  Yasuo: { role: "MID", color: "#516A73" },
  Syndra: { role: "MID", color: "#59446D" },
  Viktor: { role: "MID", color: "#80604B" },
  Jhin: { role: "ADC", color: "#703A40" },
  Kaisa: { role: "ADC", color: "#654A72" },
  Caitlyn: { role: "ADC", color: "#536982" },
  Ezreal: { role: "ADC", color: "#8A7142" },
  Thresh: { role: "SUPPORT", color: "#47766D" },
  Leona: { role: "SUPPORT", color: "#8D6740" },
  Braum: { role: "SUPPORT", color: "#497486" },
  Nami: { role: "SUPPORT", color: "#427B83" },
};

// Rôle par défaut déduit du premier tag Data Dragon quand il n'y a pas de surcharge.
const tagToRole: Record<string, Role> = {
  Fighter: "TOP",
  Tank: "TOP",
  Mage: "MID",
  Assassin: "MID",
  Marksman: "ADC",
  Support: "SUPPORT",
};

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
      const override = championOverrides[champion.id];
      return {
        id: champion.id,
        name: champion.name,
        title: champion.title.charAt(0).toUpperCase() + champion.title.slice(1),
        role: override?.role ?? tagToRole[champion.tags[0]] ?? "MID",
        color: override?.color ?? DEFAULT_COLOR,
      };
    })
    .sort((first, second) => first.name.localeCompare(second.name, "fr"));
}

const roles: Role[] = ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"];
const MAX_INVENTORY_SIZE = 6;
// À ce niveau d'ennui, le champion s'enfuit de l'équipe.
const MAX_BOREDOM = 6;

// Le niveau monte d'un cran à chaque partie gagnée avec le champion.
const levelOf = (champion: { wins: number }) => 1 + champion.wins;

// ---------- Points de run ----------
// Victoire +10, défaite -10. Chaque montée de niveau rapporte des points qui croissent de 50 % par
// niveau (niv. 1 = 0). À chaque victoire, chaque champion de l'équipe rapporte aussi un petit
// bonus qui grandit de la même façon : mieux vaut plusieurs champions montés qu'un seul.
// Perdre un champion coûte la moitié des points que ses niveaux ont rapportés. Le score ne
// descend jamais sous 0.
const WIN_POINTS = 10;
const LOSS_POINTS = 10;
const LEVEL_GROWTH = 1.5;
const levelUpPoints = (level: number) =>
  level < 2 ? 0 : Math.round(5 * LEVEL_GROWTH ** (level - 2));
const teamBonusPoints = (level: number) =>
  level < 2 ? 0 : Math.round(LEVEL_GROWTH ** (level - 2));
const championValue = (level: number) => {
  let total = 0;
  for (let step = 2; step <= level; step += 1) total += levelUpPoints(step);
  return total;
};
const lossPenalty = (level: number) => Math.round(championValue(level) / 2);

const signed = (value: number) => `${value < 0 ? "−" : "+"}${Math.abs(value)}`;
const formatGames = (value: number) => `${value} partie${value > 1 ? "s" : ""}`;
const formatPoints = (value: number) => `${value} point${Math.abs(value) > 1 ? "s" : ""}`;

const roleLabels: Record<Role, string> = {
  TOP: "Voie du haut",
  JUNGLE: "Jungle",
  MID: "Voie du milieu",
  ADC: "Carry AD",
  SUPPORT: "Support",
};

const imageUrl = (id: string) => `${DDRAGON}/cdn/img/champion/splash/${id}_0.jpg`;

function shuffle<T>(items: T[]) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[randomIndex]] = [copy[randomIndex], copy[index]];
  }
  return copy;
}

function drawTeam(catalog: Champion[]) {
  return shuffle(roles)
    .map((role) => catalog.filter((champion) => champion.role === role))
    .filter((pool) => pool.length > 0)
    .slice(0, 3)
    .map((pool) => pool[Math.floor(Math.random() * pool.length)]);
}

type StoredInventoryChampion = Champion & Partial<Omit<InventoryChampion, keyof Champion>>;

// Limite la taille de l'équipe et complète les champions enregistrés avant l'arrivée des niveaux
// (ils démarrent niveau 1, sans ennui, et seules les parties à venir comptent pour eux).
function limitInventory(items: StoredInventoryChampion[]): InventoryChampion[] {
  const now = Date.now();
  let remaining = MAX_INVENTORY_SIZE;
  return items.reduce<InventoryChampion[]>((limited, item) => {
    if (remaining <= 0) return limited;
    const quantity = Math.min(Math.max(item.quantity || 1, 1), remaining);
    const addedAt = item.addedAt ?? now;
    limited.push({
      ...item,
      quantity,
      wins: Math.max(item.wins ?? 0, 0),
      games: Math.max(item.games ?? 0, 0),
      boredom: Math.min(Math.max(item.boredom ?? 0, 0), MAX_BOREDOM - 1),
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
    | "spark"
    | "plus"
    | "check"
    | "close"
    | "trash"
    | "wheel"
    | "history"
    | "flag"
    | "star"
    | "trophy"
    | "sync";
  size?: number;
}) {
  const paths = {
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
  favorite: boolean;
};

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
}: {
  champion: Champion;
  index: number;
  compact?: boolean;
  starter?: boolean; // premier champion de la run en cours
  selectable?: boolean;
  locked?: boolean; // carte affichée mais non cliquable (une run est déjà en cours)
  selectionState?: "selected" | "ignored";
  onSelect?: () => void;
  progress?: CardProgress;
}) {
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
      } ${locked ? "locked" : ""} ${starter ? "starter" : ""} ${selectionState ?? ""}`}
      style={{ "--delay": `${index * 90}ms`, "--accent": champion.color } as React.CSSProperties}
      onClick={selectable && !locked && !selectionState ? onSelect : undefined}
      onKeyDown={handleKeyDown}
      role={selectable && !locked ? "button" : undefined}
      tabIndex={selectable && !locked && !selectionState ? 0 : undefined}
      aria-label={
        selectable && !locked ? `Choisir ${champion.name}, ${roleLabels[champion.role]}` : undefined
      }
    >
      <img src={imageUrl(champion.id)} alt={`Portrait de ${champion.name}`} />
      <div className="card-shade" />
      <div className="role-tag">
        <span />
        {champion.role}
      </div>
      {starter && (
        <div className="starter-tag" title="Champion starter de la run">
          <Icon name="star" size={11} />
          STARTER
        </div>
      )}
      <div className="card-copy">
        {!compact && <p>{roleLabels[champion.role]}</p>}
        <h3>{champion.name}</h3>
        <span>{champion.title}</span>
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
              {progress.games} partie{progress.games > 1 ? "s" : ""} · {progress.wins} victoire
              {progress.wins > 1 ? "s" : ""}
            </em>
            <div
              className={`boredom ${progress.boredom >= MAX_BOREDOM - 1 ? "high" : ""}`}
              role="img"
              aria-label={`Ennui ${progress.boredom} sur ${MAX_BOREDOM}`}
              title={`Ennui ${progress.boredom}/${MAX_BOREDOM} : +1 par game sans le jouer, il s'enfuit à ${MAX_BOREDOM}`}
            >
              <em>Ennui</em>
              {Array.from({ length: MAX_BOREDOM }, (_, step) => (
                <i key={step} className={step < progress.boredom ? "on" : ""} />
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
// Lancers autorisés pour la roue générée par une victoire : 1, ou 2 si le joueur était MVP.
const WHEEL_SPINS_KEY = "rift-vault-wheel-spins";
type WheelSpins = { matchId: string; allowed: number; used: number };
function loadWheelSpins(): WheelSpins | null {
  try {
    const raw = JSON.parse(localStorage.getItem(WHEEL_SPINS_KEY) ?? "null");
    if (raw && typeof raw.allowed === "number" && typeof raw.used === "number") {
      return { matchId: String(raw.matchId ?? ""), allowed: raw.allowed, used: raw.used };
    }
  } catch {
    // ignoré
  }
  return null;
}
function saveWheelSpins(spins: WheelSpins) {
  try {
    localStorage.setItem(WHEEL_SPINS_KEY, JSON.stringify(spins));
  } catch {
    // ignoré
  }
}
const SPIN_DURATION_MS = 5000;

// Une entrée de la roue est soit un champion, soit un texte libre (sans `champion`).
// `weight` est un poids relatif : la part affichée est toujours calculée par rapport au total.
type WheelEntry = { id: string; name: string; weight: number; champion?: Champion };
type WheelWinner = { id: string; name: string; champion?: Champion; chance: number };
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

// L'entrée « Dans le cul » (non-capture) est toujours rouge vif pour être repérée d'un coup d'œil.
const MISS_COLOR = "#E5231B";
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
    const saved = localStorage.getItem(WHEEL_STORAGE_KEY);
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
        (item.title && item.role && item.color
          ? { id: item.id, name: item.name, title: item.title, role: item.role, color: item.color }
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

// Angle mesuré depuis le haut de la roue, dans le sens horaire.
function polar(angle: number, radius: number) {
  const radians = (angle * Math.PI) / 180;
  return { x: 100 + radius * Math.sin(radians), y: 100 - radius * Math.cos(radians) };
}

function slicePath(startAngle: number, endAngle: number) {
  const start = polar(startAngle, 96);
  const end = polar(endAngle, 96);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M100 100 L${start.x} ${start.y} A96 96 0 ${largeArc} 1 ${end.x} ${end.y} Z`;
}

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

function WheelResultDialog({
  winner,
  feedback,
  onAdd,
  onClose,
}: {
  winner: WheelWinner;
  feedback: "" | "added" | "full" | "no-run";
  onAdd: () => void;
  onClose: () => void;
}) {
  const miss = isMissEntry(winner);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Floute directement la page (plus propre que backdrop-filter, qui laissait des contours nets).
  useEffect(() => {
    document.body.classList.add("wheel-result-open");
    return () => document.body.classList.remove("wheel-result-open");
  }, []);

  // Rendue hors de #root, pour que la popup elle-même ne soit pas floutée.
  return createPortal(
    <div className="modal-backdrop wheel-backdrop" onMouseDown={onClose}>
      <div
        className={`modal wheel-modal${miss ? " miss" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wheel-result-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button className="modal-close" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
        <div className="eyebrow">
          <Icon name="wheel" size={16} />
          RÉSULTAT DE LA ROUE
        </div>
        <h2 id="wheel-result-title">
          {winner.champion ? `${winner.champion.name} !` : miss ? "Pas de capture" : "La roue a parlé"}
        </h2>

        {winner.champion ? (
          <ChampionCard champion={winner.champion} index={0} compact />
        ) : (
          <div className="wheel-text-result">
            <strong>{wheelLabel(winner)}</strong>
          </div>
        )}

        <p className="wheel-hint">Chance de sortir : {formatPercent(winner.chance)}</p>

        {winner.champion && feedback !== "added" && (
          <button className="primary-button" onClick={onAdd}>
            <Icon name="check" />
            Ajouter à l'inventaire
          </button>
        )}
        {feedback === "added" && <p className="wheel-hint">Ajouté à l'inventaire.</p>}
        {feedback === "full" && (
          <p className="inventory-notice">
            Ton équipe est complète. Supprime un champion pour libérer une place.
          </p>
        )}
        {feedback === "no-run" && (
          <p className="inventory-notice">
            Aucune run en cours. Choisis d'abord ton starter dans l'onglet Tirage.
          </p>
        )}
        {(!winner.champion || feedback === "added") && (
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
}: {
  catalog: Champion[];
  catalogLoading: boolean;
  onAddToInventory: (champion: Champion) => "added" | "full" | "no-run";
}) {
  const [entries, setEntries] = useState<WheelEntry[]>(loadWheelEntries);
  const [entryType, setEntryType] = useState<EntryType>("champion");
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [winner, setWinner] = useState<WheelWinner | null>(null);
  const [feedback, setFeedback] = useState<"" | "added" | "full" | "no-run">("");
  const pendingWinner = useRef<WheelWinner | null>(null);
  const [spins, setSpins] = useState<WheelSpins | null>(loadWheelSpins);
  const spinsLeft = spins ? Math.max(spins.allowed - spins.used, 0) : Infinity;
  const [manual, setManual] = useState(() => localStorage.getItem(WHEEL_MANUAL_KEY) === "1");
  // Popup du résultat : s'ouvre à l'arrêt de la roue ; la clé relance l'animation à chaque tirage.
  const [resultOpen, setResultOpen] = useState(false);
  const [resultKey, setResultKey] = useState(0);

  useEffect(() => {
    localStorage.setItem(WHEEL_STORAGE_KEY, JSON.stringify(entries));
  }, [entries]);

  useEffect(() => {
    localStorage.setItem(WHEEL_MANUAL_KEY, manual ? "1" : "0");
  }, [manual]);

  useEffect(() => {
    if (!spinning) return;
    const timeout = window.setTimeout(() => {
      setSpinning(false);
      setWinner(pendingWinner.current);
      setResultKey((key) => key + 1);
      setResultOpen(true);
    }, SPIN_DURATION_MS + 100);
    return () => window.clearTimeout(timeout);
  }, [spinning]);

  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const percentOf = (weight: number) => (totalWeight ? (weight / totalWeight) * 100 : 0);
  const totalIsHundred = Math.abs(totalWeight - 100) < 0.05;

  function resetResult() {
    setWinner(null);
    setFeedback("");
    setResultOpen(false);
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
    if (spinning || entries.length < 2 || spinsLeft <= 0) return;
    if (spins) {
      const used = { ...spins, used: spins.used + 1 };
      saveWheelSpins(used);
      setSpins(used);
    }
    const index = pickWeighted(entries);
    const before = entries.slice(0, index).reduce((sum, entry) => sum + entry.weight, 0);
    const startAngle = (before / totalWeight) * 360;
    const span = (entries[index].weight / totalWeight) * 360;
    // Le pointeur s'arrête à un endroit aléatoire à l'intérieur de la part gagnante.
    const landing = startAngle + span * (0.1 + Math.random() * 0.8);
    const { weight, ...rest } = entries[index];
    pendingWinner.current = { ...rest, chance: (weight / totalWeight) * 100 };
    resetResult();
    setSpinning(true);
    setRotation((current) => current - (current % 360) + 360 * 6 + (360 - landing));
  }

  function addWinner() {
    if (!winner?.champion) return;
    setFeedback(onAddToInventory(winner.champion));
  }

  let cursor = 0;
  const slices = entries.map((entry, index) => {
    const span = totalWeight ? (entry.weight / totalWeight) * 360 : 0;
    const slice = { entry, index, start: cursor, end: cursor + span, span };
    cursor += span;
    return slice;
  });

  const inputDisabled = spinning || (entryType === "champion" && catalogLoading);

  return (
    <section className="wheel-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="wheel" size={16} />
            TIRAGE AU SORT
          </div>
          <h1>La roue</h1>
          <p>
            Compose ta liste avec des champions ou du texte libre, règle les chances de chacun, puis
            laisse la roue décider.
          </p>
        </div>
      </header>

      <div className="wheel-layout">
        <aside className="wheel-panel">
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
          <div className="wheel-wrap">
            <div className="wheel-pointer" />
            <div
              className="wheel-rotor"
              style={{
                transform: `rotate(${rotation}deg)`,
                transitionDuration: `${SPIN_DURATION_MS}ms`,
              }}
            >
              <svg viewBox="0 0 200 200" role="img" aria-label="Roue de tirage au sort">
                <circle
                  cx="100"
                  cy="100"
                  r="99"
                  fill="#f1eee7"
                  stroke="#161c1b"
                  strokeWidth="0.8"
                />
                {entries.length === 0 && (
                  <>
                    <circle cx="100" cy="100" r="96" fill="#e6e0d5" />
                    <text x="100" y="100" textAnchor="middle" fill="#77756e" fontSize="7">
                      Ajoute des entrées
                    </text>
                  </>
                )}
                {entries.length === 1 && (
                  <circle cx="100" cy="100" r="96" fill={wheelColor(entries, 0)} />
                )}
                {entries.length > 1 &&
                  slices.map(({ entry, index, start, end }) => (
                    <path
                      key={entry.id}
                      d={slicePath(start, end)}
                      fill={wheelColor(entries, index)}
                      stroke="#f1eee7"
                      strokeWidth="0.8"
                    >
                      <title>{`${wheelLabel(entry)} — ${formatPercent(percentOf(entry.weight))}`}</title>
                    </path>
                  ))}
                {slices.map(({ entry, start, span }) =>
                  span < 6 && entries.length > 1 ? null : (
                    <text
                      key={`label-${entry.id}`}
                      x="186"
                      y="100"
                      textAnchor="end"
                      dominantBaseline="middle"
                      fill="#fff"
                      fontSize={Math.min(9, Math.max(4, span * 0.5))}
                      fontWeight="700"
                      transform={`rotate(${start + span / 2 - 90} 100 100)`}
                    >
                      {/* La non-capture s'affiche toujours en entier (13 caractères, tient dans le rayon). */}
                      {wheelLabel(entry, isMissEntry(entry) ? undefined : 12)}
                    </text>
                  ),
                )}
                <circle cx="100" cy="100" r="7" fill="#161c1b" stroke="#f1eee7" strokeWidth="2" />
              </svg>
            </div>
          </div>

          <button
            className="primary-button wheel-spin"
            onClick={spin}
            disabled={spinning || entries.length < 2 || spinsLeft <= 0}
          >
            <Icon name="wheel" />
            {spinning
              ? "La roue tourne..."
              : entries.length < 2
                ? "Ajoute au moins 2 entrées"
                : spinsLeft <= 0
                  ? "Roue bloquée"
                  : spins && spins.used > 0
                    ? "Relancer la roue"
                    : "Lancer la roue"}
          </button>
          {spins && (
            <p className="wheel-hint">
              {spinsLeft > 0
                ? `Lancers restants : ${spinsLeft}/${spins.allowed}${
                    spins.allowed > 1 ? " (MVP : le 2e lancer remplace le 1er)" : ""
                  }`
                : "Plus de lancer : la prochaine victoire remplira la roue."}
            </p>
          )}

          {winner && !resultOpen && (
            <button className="wheel-link" onClick={() => setResultOpen(true)}>
              Revoir le résultat
            </button>
          )}

          {winner && resultOpen && (
            <WheelResultDialog
              key={resultKey}
              winner={winner}
              feedback={feedback}
              onAdd={addWinner}
              onClose={() => setResultOpen(false)}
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

const regions = [
  { id: "euw1", label: "EUW" },
  { id: "eun1", label: "EUNE" },
  { id: "na1", label: "NA" },
  { id: "br1", label: "BR" },
  { id: "la1", label: "LAN" },
  { id: "la2", label: "LAS" },
  { id: "kr", label: "KR" },
  { id: "jp1", label: "JP" },
  { id: "tr1", label: "TR" },
  { id: "ru", label: "RU" },
  { id: "oc1", label: "OCE" },
];

const queueLabels: Record<number, string> = {
  400: "Normale",
  420: "Classée solo/duo",
  430: "Normale (aveugle)",
  440: "Classée flex",
  450: "ARAM",
  480: "Swiftplay",
  490: "Partie rapide",
  700: "Clash",
  900: "URF",
  1700: "Arena",
  1900: "URF",
};

// Seules ces files comptent dans toute l'application : normales, flex et solo/duo (pas d'ARAM, etc.).
const COUNTED_QUEUES = new Set([400, 420, 430, 440, 490]);
const isCounted = (match: { queueId: number }) => COUNTED_QUEUES.has(match.queueId);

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

type HistoryResult = {
  gameName: string;
  tagLine: string;
  matches: MatchSummary[]; // uniquement les files prises en compte
  // Avant filtrage des files : sert à savoir si l'historique de 20 parties a pu être dépassé.
  fetchedCount?: number;
  oldestAt?: number;
};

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
    const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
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
const KILL_PERCENT = 5;
const ASSIST_PERCENT = 3;
const MISS_ENTRY_NAME = "Dans le cul";

type WheelNotice = { title: string; lines: string[] };

// Parties déjà vues, pour ne réagir qu'aux nouvelles. Null tant que rien n'a jamais été enregistré.
function loadSeenMatches(): string[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(WHEEL_SEEN_KEY) ?? "null");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : null;
  } catch {
    return null;
  }
}

// Après une victoire : une entrée par adversaire tué (5 % par kill, 3 % par assist), le reste va à
// « Dans le cul » (pas de capture). Défaite : la roue ne bouge pas. Seule la dernière nouvelle
// victoire compte. La toute première fois, l'historique existant sert de point de départ.
function updateWheelFromMatches(
  matches: MatchSummary[],
  catalog: Champion[],
  team: InventoryChampion[],
): WheelNotice | null {
  const seen = loadSeenMatches();
  try {
    const ids = [...new Set([...matches.map((match) => match.id), ...(seen ?? [])])];
    localStorage.setItem(WHEEL_SEEN_KEY, JSON.stringify(ids.slice(0, 100)));
  } catch {
    // Stockage indisponible : on ne peut pas retenir les parties vues.
  }
  if (seen === null) return null;

  const seenIds = new Set(seen);
  const latestWin = matches
    .filter(
      (match) =>
        !seenIds.has(match.id) &&
        !match.remake &&
        match.win &&
        // Comme pour les points : seules comptent les parties jouées avec un champion de l'équipe.
        team.some(
          (champion) =>
            normalize(champion.id) === normalize(match.championName) &&
            match.playedAt > champion.syncedAt,
        ),
    )
    .sort((first, second) => second.playedAt - first.playedAt)[0];
  if (!latestWin) return null;

  if (!latestWin.victims) {
    return {
      title: "Roue inchangée",
      lines: [
        `Victoire avec ${latestWin.championName}, mais le détail des kills n'est pas disponible pour cette partie.`,
      ],
    };
  }

  // Chaque champion tué reçoit 5 % par kill. Les assists ne comptent pas champion par champion :
  // leur total (3 % chacun) est partagé à parts égales entre les champions tués. Le reste de la
  // roue va à « Dans le cul ».
  const killed = latestWin.victims.filter((victim) => victim.count > 0);
  const totalAssists = latestWin.victims.reduce(
    (total, victim) => total + (victim.assists ?? 0),
    0,
  );
  const assistShare = killed.length ? (totalAssists * ASSIST_PERCENT) / killed.length : 0;
  const raw = killed.map((victim) => ({
    champion: victim.champion,
    percent: victim.count * KILL_PERCENT + assistShare,
  }));
  // Plus de 100 % cumulés (très grosse partie) : on ramène l'ensemble à 100 %.
  const sum = raw.reduce((total, victim) => total + victim.percent, 0);
  const scale = sum > 100 ? 100 / sum : 1;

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

  try {
    localStorage.setItem(WHEEL_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    return null;
  }
  const isMvp = latestWin.rating?.badge === "MVP";
  saveWheelSpins({ matchId: String(latestWin.id), allowed: isMvp ? 2 : 1, used: 0 });
  return {
    title: "Roue mise à jour",
    lines: [
      `Victoire avec ${latestWin.championName} : ${entries
        .map((entry) => `${wheelLabel(entry)} ${formatPercent(entry.weight)}`)
        .join(" · ")}`,
      isMvp ? "MVP de la partie : 2 lancers de roue." : "1 seul lancer de roue.",
    ],
  };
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
  team: TeamMember[];
};

// Champion disponible dans l'équipe d'un joueur, tel qu'affiché dans le classement.
type TeamMember = { id: string; level: number; quantity: number };

type RankedPlayer = {
  gameName: string;
  tagLine: string;
  region: string;
  currentScore: number;
  bestScore: number;
  runsDone: number;
  games: number;
  topLevel: number;
  team?: TeamMember[]; // absent tant que le joueur n'a pas renvoyé son score depuis la mise à jour
  updatedAt: number;
};

const playerKey = (region: string, gameName: string, tagLine: string) =>
  `${region}:${gameName.trim().toLowerCase()}#${tagLine.trim().toLowerCase()}`;

async function postScore(payload: ScorePayload): Promise<"ok" | "off" | "error"> {
  try {
    const response = await fetch(new URL("score", RIOT_PROXY_URL), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(SCORE_KEY ? { "x-score-key": SCORE_KEY } : {}),
      },
      body: JSON.stringify(payload),
    });
    if (response.status === 501 || response.status === 401) return "off";
    return response.ok ? "ok" : "error";
  } catch {
    return "error";
  }
}

function RankingPage({ myKey, catalog }: { myKey: string | null; catalog: Champion[] }) {
  const championName = (id: string) => catalog.find((champion) => champion.id === id)?.name ?? id;
  const [players, setPlayers] = useState<RankedPlayer[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);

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

  const me = players?.findIndex(
    (player) => myKey === playerKey(player.region, player.gameName, player.tagLine),
  );

  return (
    <section className="history-page ranking-page page-enter">
      <header className="inventory-header">
        <div>
          <div className="eyebrow">
            <Icon name="trophy" size={16} />
            CLASSEMENT
          </div>
          <h1>Les meilleurs joueurs</h1>
          <p>
            Classés par meilleur score sur une run. Ton score est envoyé automatiquement après
            chaque synchronisation.
          </p>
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
          {me !== undefined && me >= 0 ? ` · tu es ${me + 1}${me === 0 ? "er" : "e"}` : ""} · mis à
          jour {formatAgo(loadedAt)}
        </p>
      )}
      {players && players.length === 0 && !error && (
        <p className="runlog-empty standalone">
          Personne n'est encore classé. Renseigne ton Riot ID et clique sur « Synchroniser » pour
          apparaître ici.
        </p>
      )}

      {players && players.length > 0 && (
        <div className="ranking-scroll">
          <table className="ranking-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Joueur</th>
                <th>Meilleur score</th>
                <th>Run en cours</th>
                <th>Équipe</th>
                <th>Runs</th>
                <th>Parties</th>
                <th>Niv. max</th>
              </tr>
            </thead>
            <tbody>
              {players.map((player, index) => (
                <tr
                  key={playerKey(player.region, player.gameName, player.tagLine)}
                  className={index === me ? "me" : undefined}
                >
                  <td className={`rank rank-${index + 1}`}>{index + 1}</td>
                  <td>
                    <strong>{player.gameName}</strong>
                    <small>#{player.tagLine}</small>
                  </td>
                  <td className="score">{player.bestScore}</td>
                  <td>{player.currentScore}</td>
                  <td className="ranking-team">
                    {player.team && player.team.length > 0 ? (
                      <ul aria-label={`Équipe de ${player.gameName}`}>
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

async function fetchHistory(
  riotId: string,
  region: string,
  signal: AbortSignal,
): Promise<HistoryResult> {
  if (!RIOT_PROXY_URL) throw new HistoryError("not_configured");

  let response: Response;
  try {
    response = await fetch(
      `${RIOT_PROXY_URL}?riotId=${encodeURIComponent(riotId)}&region=${region}&count=20`,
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
  return {
    ...onlyCounted(data),
    fetchedCount: data.matches.length,
    oldestAt: data.matches.length
      ? Math.min(...data.matches.map((match) => match.playedAt))
      : undefined,
  };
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

function MatchHistory({ catalog }: { catalog: Champion[] }) {
  // Le Riot ID se saisit dans la barre du haut ; la synchronisation y enregistre les parties.
  const [{ riotId, result, fetchedAt }] = useState(loadStoredHistory);
  // Parties dont les détails sont déployés.
  const [openMatches, setOpenMatches] = useState<Set<string>>(() => new Set());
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
    </section>
  );
}

const RUN_LOG_STORAGE_KEY = "rift-vault-run-log";

type LostChampion = Champion & {
  quantity: number;
  lostAt: number;
  // Absents des pertes enregistrées avant l'arrivée des niveaux.
  level?: number;
  games?: number;
  wins?: number;
  reason?: "removed" | "fled" | "defeat";
  penalty?: number; // points perdus avec ce champion
};

function toLost(
  champion: InventoryChampion,
  lostAt: number,
  reason: "removed" | "fled" | "defeat",
): LostChampion {
  return {
    id: champion.id,
    name: champion.name,
    title: champion.title,
    role: champion.role,
    color: champion.color,
    quantity: champion.quantity,
    lostAt,
    level: levelOf(champion),
    games: champion.games,
    wins: champion.wins,
    reason,
    penalty: lossPenalty(levelOf(champion)),
  };
}
type CurrentRun = {
  startedAt: number | null;
  starter: Champion | null;
  lost: LostChampion[];
  points: number;
  games: number; // parties comptabilisées dans la run
};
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
});

function loadRunLog(): RunLog {
  const empty = { current: emptyCurrentRun(), history: [] };
  try {
    const saved = localStorage.getItem(RUN_LOG_STORAGE_KEY);
    if (!saved) return empty;
    const parsed = JSON.parse(saved);
    return {
      current: { ...emptyCurrentRun(), ...(parsed.current ?? {}) },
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
              {champion.name}
              {champion.quantity > 1 && <small> ×{champion.quantity}</small>}
            </strong>
            <span>
              {[
                roleLabels[champion.role] ?? champion.role,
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
            {champion.reason === "defeat" ? "Défaite · " : ""}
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
    { champion: Champion; games: number; wins: number; runs: Set<number>; lost: number; fled: number }
  >();
  for (const stint of stints) {
    const totals = byChampion.get(stint.champion.id) ?? {
      champion: stint.champion,
      games: 0,
      wins: 0,
      runs: new Set<number>(),
      lost: 0,
      fled: 0,
    };
    totals.games += stint.games;
    totals.wins += stint.wins;
    totals.runs.add(stint.run);
    if (stint.lost) totals.lost += 1;
    if (stint.reason === "fled") totals.fled += 1;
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

  const mostWins = best(champions, (item) => item.wins);
  if (mostWins) {
    entries.push({
      key: "most-wins",
      label: "Le plus victorieux",
      champion: mostWins.champion,
      value: mostWins.champion.name,
      detail: `${plural(mostWins.wins, "victoire")} en ${plural(mostWins.games, "partie")}`,
    });
  }

  // Taux de victoire : au moins 5 parties, pour éviter un 100 % sur une seule partie.
  const bestRate = best(
    champions.filter((item) => item.games >= 5),
    (item) => item.wins / item.games,
  );
  if (bestRate) {
    entries.push({
      key: "best-rate",
      label: "Meilleur taux de victoire",
      champion: bestRate.champion,
      value: `${Math.round((bestRate.wins / bestRate.games) * 100)} %`,
      detail: `${bestRate.champion.name} · ${bestRate.wins}/${bestRate.games} (5 parties min.)`,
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

  const starters = new Map<string, { champion: Champion; count: number }>();
  for (const starter of [
    ...history.map((record) => record.starter),
    ...(runStarted ? [current.starter] : []),
  ]) {
    if (!starter) continue;
    const entry = starters.get(starter.id) ?? { champion: starter, count: 0 };
    entry.count += 1;
    starters.set(starter.id, entry);
  }
  const favoriteStarter = best([...starters.values()], (item) => item.count);
  if (favoriteStarter) {
    entries.push({
      key: "starter",
      label: "Starter fétiche",
      champion: favoriteStarter.champion,
      value: favoriteStarter.champion.name,
      detail: `Starter de ${plural(favoriteStarter.count, "run")}`,
    });
  }

  const mostLost = best(champions, (item) => item.lost);
  if (mostLost) {
    entries.push({
      key: "most-lost",
      label: "Le plus souvent perdu",
      champion: mostLost.champion,
      value: mostLost.champion.name,
      detail: `Perdu ${mostLost.lost} fois`,
    });
  }

  const runaway = best(champions, (item) => item.fled);
  if (runaway) {
    entries.push({
      key: "runaway",
      label: "Le grand fugueur",
      champion: runaway.champion,
      value: runaway.champion.name,
      detail: `S'est enfui ${runaway.fled} fois (ennui)`,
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
            <b>Bonus d'équipe</b> à chaque victoire : chaque champion de niveau 2 ou plus rapporte{" "}
            {[2, 3, 4, 5, 6, 7, 8].map(teamBonusPoints).join(", ")}… point(s) selon son niveau.
          </li>
          <li>
            <b>Champion perdu</b> (défaite, fuite ou suppression) : la moitié des points que ses
            niveaux ont rapportés. Un niveau 1 ne coûte rien.
          </li>
          <li>
            Seules comptent les parties jouées avec un champion de ton inventaire : les autres sont
            ignorées (points, niveaux, ennui et roue).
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
    const saved = localStorage.getItem(RUN_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Number.isInteger(parsed.number) && parsed.number >= 1) {
        return { number: parsed.number, started: Boolean(parsed.started) };
      }
    }
    // Première visite avec cette fonctionnalité : une équipe déjà constituée vaut une run en cours.
    const inventory = JSON.parse(localStorage.getItem("rift-vault-inventory") ?? "[]");
    return { number: 1, started: Array.isArray(inventory) && inventory.length > 0 };
  } catch {
    return { number: 1, started: false };
  }
}

const LAST_SYNC_KEY = "rift-vault-last-sync";

function loadLastSync(): number | null {
  try {
    const saved = Number(localStorage.getItem(LAST_SYNC_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

// Un champion qui quitte l'équipe : fuite (ennui) ou défaite avec lui.
type FledChampion = { champion: InventoryChampion; at: number; reason: "fled" | "defeat" };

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
};

// Rejoue les parties dans l'ordre : chaque champion présent à la fin d'une partie qu'il n'a pas
// encore comptée gagne en niveau (victoire) ou s'ennuie (autre champion joué). À MAX_BOREDOM d'ennui, il part.
function applyMatches(inventory: InventoryChampion[], history: HistoryResult): SyncOutcome {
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

  for (const match of ordered) {
    const eligible = team.filter((champion) => match.playedAt > champion.syncedAt);
    // La partie ne compte que si le champion joué fait partie de l'équipe : sinon elle est
    // ignorée (ni points, ni ennui, ni niveau).
    const playedKey = normalize(match.championName);
    if (!eligible.some((champion) => normalize(champion.id) === playedKey)) continue;
    counted += 1;

    for (const champion of eligible) {
      champion.syncedAt = match.playedAt;
      if (normalize(champion.id) === playedKey) {
        champion.games += 1;
        if (match.win) {
          champion.wins += 1;
          points.levelUps += levelUpPoints(levelOf(champion));
        }
        champion.boredom = 0; // il a rejoué : l'ennui retombe
      } else {
        champion.boredom += 1;
      }
    }

    if (match.win) points.wins += WIN_POINTS;
    else points.losses += LOSS_POINTS;

    // Défaite : le champion joué est perdu. Les autres s'ennuient comme d'habitude.
    const defeated = match.win
      ? []
      : eligible.filter((champion) => normalize(champion.id) === playedKey);
    const leaving = team.filter((champion) => champion.boredom >= MAX_BOREDOM);
    if (defeated.length || leaving.length) {
      defeated.forEach((champion) => fled.push({ champion, at: match.playedAt, reason: "defeat" }));
      leaving.forEach((champion) => fled.push({ champion, at: match.playedAt, reason: "fled" }));
      [...defeated, ...leaving].forEach((champion) => {
        points.lost += lossPenalty(levelOf(champion));
      });
      team = team.filter(
        (champion) => !defeated.includes(champion) && champion.boredom < MAX_BOREDOM,
      );
    }

    // Bonus d'équipe : seuls comptent les champions encore là à la fin de la partie.
    if (match.win) team.forEach((champion) => (points.team += teamBonusPoints(levelOf(champion))));
    if (!team.length) break;
  }

  const levelUps = team.flatMap((champion) =>
    levelOf(champion) > (levelBefore.get(champion.id) ?? 1)
      ? [{ name: champion.name, to: levelOf(champion) }]
      : [],
  );

  return {
    inventory: team,
    fled,
    levelUps,
    points,
    counted,
    possiblyMissed: (history.fetchedCount ?? matches.length) >= 20 && oldestMatch > oldestSynced,
  };
}

type SyncReport = {
  tone: "ok" | "warn" | "error";
  title: string;
  lines: { kind: "fled" | "level" | "points" | "info"; text: string }[];
  goToHistory?: boolean;
};

function buildSyncReport(outcome: SyncOutcome, scoreAfter: number): SyncReport {
  const lines: SyncReport["lines"] = [];

  outcome.fled.forEach(({ champion, reason }) =>
    lines.push({
      kind: "fled",
      text:
        reason === "defeat"
          ? `${champion.name} a perdu la game et quitte l'équipe.`
          : `Votre champion ${champion.name} s'est enfui car il s'est senti délaissé.`,
    }),
  );
  outcome.levelUps.forEach(({ name, to }) =>
    lines.push({ kind: "level", text: `${name} passe au niveau ${to}.` }),
  );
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
    lines.push({ kind: "info", text: "Ton équipe est vide : la run est terminée." });
  }
  outcome.inventory
    .filter((champion) => champion.boredom === MAX_BOREDOM - 1)
    .forEach((champion) =>
      lines.push({
        kind: "info",
        text: `${champion.name} s'ennuie (${champion.boredom}/${MAX_BOREDOM}) : joue-le avant qu'il ne s'enfuie.`,
      }),
    );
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
    tone: outcome.fled.length ? "warn" : "ok",
    title: `${outcome.counted} partie${outcome.counted > 1 ? "s" : ""} prise${outcome.counted > 1 ? "s" : ""} en compte`,
    lines,
  };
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
              : "Des champions ont quitté l'équipe"}
        </h2>
        <ul className="fled-list">
          {fled.map(({ champion, reason }) => (
            <li key={champion.id}>
              <img src={imageUrl(champion.id)} alt="" />
              <div>
                <strong>{champion.name}</strong>
                <p>
                  {reason === "defeat"
                    ? "Défaite sur la game : votre champion est perdu."
                    : "Votre champion s'est enfui car il s'est senti délaissé."}
                </p>
                <em>
                  Niv. {levelOf(champion)} · {champion.games} partie{champion.games > 1 ? "s" : ""}
                  {lossPenalty(levelOf(champion)) > 0 &&
                    ` · ${signed(-lossPenalty(levelOf(champion)))} points`}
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

export default function App() {
  const [page, setPage] = useState<"draw" | "inventory" | "wheel" | "history" | "runs" | "ranking">(
    "draw",
  );
  const [team, setTeam] = useState<Champion[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [inventoryNotice, setInventoryNotice] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [selectedManualRole, setSelectedManualRole] = useState<Role>("TOP");
  const [championCatalog, setChampionCatalog] = useState<Champion[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [inventory, setInventory] = useState<InventoryChampion[]>(() => {
    try {
      const saved = localStorage.getItem("rift-vault-inventory");
      return saved ? limitInventory(JSON.parse(saved)) : [];
    } catch {
      return [];
    }
  });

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
  const lastScoreSent = useRef("");
  const [riotId, setRiotId] = useState(() => loadStoredHistory().riotId);
  const [region, setRegion] = useState(() => loadStoredHistory().region);
  const [fledAlert, setFledAlert] = useState<FledChampion[] | null>(null);
  const [wheelNotice, setWheelNotice] = useState<WheelNotice | null>(null);
  // Change quand la roue est réécrite : la page Roue se recharge alors avec les nouvelles entrées.
  const [wheelVersion, setWheelVersion] = useState(0);
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(loadLastSync);
  // Dernier état connu, pour les fonctions asynchrones (la synchro attend le réseau).
  const latest = useRef({ inventory, run, championCatalog, runLog });
  latest.current = { inventory, run, championCatalog, runLog };
  const syncController = useRef<AbortController | null>(null);
  // Change quand la synchro réécrit l'historique : l'onglet Historique se recharge alors.
  const [historyVersion, setHistoryVersion] = useState(0);

  useEffect(() => () => syncController.current?.abort(), []);

  useEffect(() => {
    document.title = "Nuzlol du pauvre";
  }, []);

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
  }, [syncedAccount, runLog, inventory, run.started]);

  // Le compte saisi est conservé, avec les dernières parties déjà récupérées.
  useEffect(() => {
    try {
      localStorage.setItem(
        HISTORY_STORAGE_KEY,
        JSON.stringify({ ...loadStoredHistory(), riotId, region }),
      );
    } catch {
      // Stockage indisponible.
    }
  }, [riotId, region]);

  useEffect(() => {
    localStorage.setItem("rift-vault-inventory", JSON.stringify(inventory));
  }, [inventory]);

  useEffect(() => {
    localStorage.setItem(RUN_STORAGE_KEY, JSON.stringify(run));
  }, [run]);

  useEffect(() => {
    localStorage.setItem(RUN_LOG_STORAGE_KEY, JSON.stringify(runLog));
  }, [runLog]);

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

  const selectedChampion = useMemo(
    () => championCatalog.find((champion) => champion.id === selectedId) ?? championCatalog[0],
    [championCatalog, selectedId],
  );

  function addChampions(nextChampions: Champion[]) {
    setInventory((current) => {
      const now = Date.now();
      const next = [...current];
      nextChampions.forEach((champion) => {
        const occupiedSlots = next.reduce((total, item) => total + item.quantity, 0);
        if (occupiedSlots >= MAX_INVENTORY_SIZE) return;
        const index = next.findIndex((item) => item.id === champion.id);
        if (index >= 0) {
          next[index] = { ...next[index], quantity: next[index].quantity + 1 };
        } else {
          next.push({
            ...champion,
            quantity: 1,
            wins: 0,
            games: 0,
            boredom: 0,
            addedAt: now,
            syncedAt: now,
          });
        }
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
      setRun((current) => ({ ...current, started: true }));
      setRunLog((current) => ({
        ...current,
        current: { startedAt: Date.now(), starter: champion, lost: [], points: 0, games: 0 },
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
    addChampions([{ ...selectedChampion, role: selectedManualRole }]);
    setShowAdd(false);
  }

  function addWinnerToInventory(champion: Champion): "added" | "full" | "no-run" {
    if (!run.started) return "no-run";
    if (totalChampions >= MAX_INVENTORY_SIZE) return "full";
    addChampions([champion]);
    return "added";
  }

  // Applique un nouvel état de l'équipe : consigne les pertes dans le journal et termine la run
  // quand il ne reste plus aucun champion.
  function commitInventory(
    next: InventoryChampion[],
    lost: LostChampion[],
    pointsDelta: number,
    gamesDelta: number,
  ) {
    const { run: currentRun, championCatalog: catalog } = latest.current;
    setInventory(next);
    setInventoryNotice("");
    if (!currentRun.started) return;

    const ending = next.length === 0;
    const finishedNumber = currentRun.number;
    const endedAt = lost.length ? Math.max(...lost.map((item) => item.lostAt)) : Date.now();

    if (lost.length || pointsDelta !== 0 || gamesDelta !== 0) {
      setRunLog((log) => {
        const allLost = [...log.current.lost, ...lost];
        const points = Math.max(0, (log.current.points ?? 0) + pointsDelta);
        const games = (log.current.games ?? 0) + gamesDelta;
        if (!ending) return { ...log, current: { ...log.current, lost: allLost, points, games } };
        return {
          current: emptyCurrentRun(),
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

  function removeChampion(championId: string) {
    const removed = latest.current.inventory.find((champion) => champion.id === championId);
    if (!removed) return;
    commitInventory(
      latest.current.inventory.filter((champion) => champion.id !== championId),
      [toLost(removed, Date.now(), "removed")],
      -lossPenalty(levelOf(removed)),
      0,
    );
  }

  // Récupère les dernières parties du compte enregistré dans l'onglet Historique, puis met à jour
  // niveaux et ennui de chaque champion de l'équipe.
  // Appelée à chaque récupération de l'historique : une nouvelle victoire met la roue à jour.
  function handleFetchedMatches(matches: MatchSummary[]) {
    const notice = updateWheelFromMatches(
      matches,
      latest.current.championCatalog,
      latest.current.inventory,
    );
    if (!notice) return;
    setWheelNotice(notice);
    setWheelVersion((version) => version + 1);
  }

  // Bouton « Synchroniser » de la barre du haut : récupère les dernières parties, met à jour
  // l'historique, la roue et, si une run est en cours, niveaux, ennui et points de l'équipe.
  async function syncInventory() {
    if (syncing) return;

    const account = riotId.trim();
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
      const data = await fetchHistory(account, region, controller.signal);
      const now = Date.now();
      try {
        // L'onglet Historique affiche ainsi les mêmes parties que celles qui viennent d'être comptées.
        localStorage.setItem(
          HISTORY_STORAGE_KEY,
          JSON.stringify({
            riotId: account,
            region,
            fetchedAt: now,
            result: data,
          }),
        );
        localStorage.setItem(LAST_SYNC_KEY, String(now));
      } catch {
        // Stockage indisponible : la synchronisation reste valable pour la session.
      }
      setLastSyncAt(now);
      setSyncedAccount({ riotId: account, region });
      setHistoryVersion((version) => version + 1);
      handleFetchedMatches(data.matches);

      // L'équipe a pu changer pendant la requête : on repart de l'état le plus récent.
      const { inventory: current, run: currentRun } = latest.current;
      if (!currentRun.started || !current.length) {
        setSyncReport({
          tone: "ok",
          title: "Historique actualisé",
          lines: [
            {
              kind: "info",
              text: "Aucune run en cours : seuls l'historique et la roue ont été mis à jour.",
            },
          ],
        });
        return;
      }

      const outcome = applyMatches(current, data);
      commitInventory(
        outcome.inventory,
        outcome.fled.map(({ champion, at, reason }) => toLost(champion, at, reason)),
        pointsTotal(outcome.points),
        outcome.counted,
      );
      const scoreAfter = Math.max(
        0,
        (latest.current.runLog.current.points ?? 0) + pointsTotal(outcome.points),
      );
      setSyncReport(buildSyncReport(outcome, scoreAfter));
      if (outcome.fled.length) setFledAlert(outcome.fled);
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

  const totalChampions = inventory.reduce((total, item) => total + item.quantity, 0);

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
            onClick={() => setPage("draw")}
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
            <select
              aria-label="Serveur"
              value={region}
              disabled={syncing}
              onChange={(event) => setRegion(event.target.value)}
            >
              {regions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            <button
              className="sync-button"
              onClick={syncInventory}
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
            onClick={() => setPage("runs")}
            title={
              run.started
                ? `Run ${run.number} en cours · voir l'historique des runs`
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
            className={page === "draw" ? "active" : ""}
            onClick={() => setPage("draw")}
            title="Tirage"
          >
            <Icon name="dice" size={18} />
            <span className="nav-label">Tirage</span>
          </button>
          <button
            className={page === "wheel" ? "active" : ""}
            onClick={() => setPage("wheel")}
            title="Roue"
          >
            <Icon name="wheel" size={18} />
            <span className="nav-label">Roue</span>
          </button>
          <button
            className={page === "history" ? "active" : ""}
            onClick={() => setPage("history")}
            title="Historique"
          >
            <Icon name="history" size={18} />
            <span className="nav-label">Historique</span>
          </button>
          <button
            className={page === "ranking" ? "active" : ""}
            onClick={() => setPage("ranking")}
            title="Classement"
          >
            <Icon name="trophy" size={18} />
            <span className="nav-label">Classement</span>
          </button>
          <button
            className={page === "runs" ? "active" : ""}
            onClick={() => setPage("runs")}
            title="Runs"
          >
            <Icon name="flag" size={18} />
            <span className="nav-label">Runs</span>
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
        </div>
      </nav>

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
                    <p>Suppression du champion</p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="dice" size={16} />
                  </span>
                  <div>
                    <strong>Capture de champion</strong>
                    <p>5% / kill, 3% / assist (partagés)</p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="archive" size={16} />
                  </span>
                  <div>
                    <strong>Niveau, défaite, ennui</strong>
                    <p>+1 niveau/victoire · défaite : perdu · ennui max {MAX_BOREDOM}</p>
                  </div>
                </div>
                <div className="rule-line">
                  <span>
                    <Icon name="close" size={16} />
                  </span>
                  <div>
                    <strong>Surexposition</strong>
                    <p>Champion joué plus de 5 fois de suite : supprimé</p>
                  </div>
                </div>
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
                    <p>6 places dans l'équipe</p>
                  </div>
                </div>
              </div>
            </aside>

            <div className="draw-main">
              <header className="hero-copy">
                <h1 className="challenge-title">
                  Nuzlol challenge
                  <br />
                  <em>Choisis ton starter</em>
                </h1>
                <p>
                  Laisse le destin guider tes pas. Trois rôles distincts, puis choisis l'unique
                  champion qui rejoindra ton inventaire.
                </p>
              </header>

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
          onAddToInventory={addWinnerToInventory}
        />
      ) : page === "history" ? (
        <MatchHistory key={historyVersion} catalog={championCatalog} />
      ) : page === "ranking" ? (
        <RankingPage
          key={syncedAccount ? syncedAccount.riotId : "none"}
          catalog={championCatalog}
          myKey={
            syncedAccount
              ? (() => {
                  const [name, tag = ""] = syncedAccount.riotId.split("#");
                  return playerKey(syncedAccount.region, name, tag);
                })()
              : null
          }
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
              <strong>{new Set(inventory.map((item) => item.role)).size}/5</strong>
              <span>Rôles représentés</span>
            </div>
            <div>
              <strong>{favorite ? favorite.name : "–"}</strong>
              <span>
                Le plus joué
                {favorite ? ` · ${favorite.games} partie${favorite.games > 1 ? "s" : ""}` : ""}
              </span>
            </div>
          </div>

          {inventory.length ? (
            <div className="inventory-grid">
              {inventory.map((champion, index) => (
                <div className="inventory-item" key={champion.id}>
                  <ChampionCard
                    champion={champion}
                    index={index}
                    compact
                    starter={run.started && runLog.current.starter?.id === champion.id}
                    progress={{
                      level: levelOf(champion),
                      games: champion.games,
                      wins: champion.wins,
                      boredom: champion.boredom,
                      favorite: champion.id === favorite?.id,
                    }}
                  />
                  {champion.quantity > 1 && <span className="quantity">×{champion.quantity}</span>}
                  <button
                    className="delete-champion"
                    onClick={() => removeChampion(champion.id)}
                    aria-label={`Supprimer ${champion.name} de l'inventaire`}
                    title={`Supprimer ${champion.name}`}
                  >
                    <Icon name="trash" size={17} />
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

      {fledAlert && <FledDialog fled={fledAlert} onClose={() => setFledAlert(null)} />}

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
              {!catalogLoading && !championCatalog.length && (
                <option>Aucun champion disponible</option>
              )}
              {!catalogLoading &&
                championCatalog.map((champion) => (
                  <option value={champion.id} key={champion.id}>
                    {champion.name}
                  </option>
                ))}
            </select>
            <label htmlFor="role-select">Rôle associé</label>
            <select
              id="role-select"
              value={selectedManualRole}
              onChange={(event) => setSelectedManualRole(event.target.value as Role)}
            >
              {roles.map((role) => (
                <option value={role} key={role}>
                  {roleLabels[role]}
                </option>
              ))}
            </select>
            {selectedChampion && (
              <div className="selected-preview">
                <img src={imageUrl(selectedChampion.id)} alt="" />
                <div>
                  <strong>{selectedChampion.name}</strong>
                  <span>
                    {roleLabels[selectedManualRole]} · {selectedChampion.title}
                  </span>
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
    </main>
  );
}
