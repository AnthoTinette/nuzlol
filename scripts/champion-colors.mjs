// Calcule une couleur par champion à partir de son illustration (écran de chargement, celle du
// LoLdex) et l'écrit dans src/championColors.ts.
//
// Usage : npm run champion-colors
// À relancer quand de nouveaux champions sortent (ils prennent la couleur par défaut en attendant).
//
// Le calcul se fait dans Chrome sans interface (lecture des pixels via un canvas) : aucune
// dépendance à installer. Chemin de Chrome : variable CHROME_PATH, sinon les emplacements habituels.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DDRAGON = "https://ddragon.leagueoflegends.com";
const OUTPUT = new URL("../src/championColors.ts", import.meta.url);
const PORT = 9399;

const chromePath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
if (!chromePath) {
  console.error("Chrome introuvable : définis CHROME_PATH.");
  process.exit(1);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Exécuté dans la page : pour chaque champion, la teinte dominante de l'illustration.
// Les pixels presque noirs, presque blancs ou gris sont ignorés. Chaque pixel vote pour sa teinte
// (36 secteurs de 10°) avec un poids égal à sa saturation visible ; le secteur gagnant (lissé avec
// ses voisins) donne la teinte. La saturation et la luminosité sont ensuite ramenées dans la plage
// des couleurs choisies à la main (tons sourds, assez sombres pour le texte blanc).
async function computeColors(ids, ddragon) {
  const toHsl = (r, g, b) => {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [(h * 60 + 360) % 360, s, l];
  };
  const toHex = (h, s, l) => {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] =
      h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
      : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return `#${[r, g, b]
      .map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0"))
      .join("")}`.toUpperCase();
  };
  const load = (id) =>
    new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(id));
      image.src = `${ddragon}/cdn/img/champion/loading/${id}_0.jpg`;
    });

  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 87;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const result = {};
  const failed = [];

  for (let start = 0; start < ids.length; start += 12) {
    const batch = ids.slice(start, start + 12);
    const images = await Promise.allSettled(batch.map(load));
    images.forEach((outcome, index) => {
      const id = batch[index];
      if (outcome.status !== "fulfilled") {
        failed.push(id);
        return;
      }
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(outcome.value, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const bins = new Array(36).fill(0);
      const sums = Array.from({ length: 36 }, () => ({ x: 0, y: 0, s: 0, w: 0 }));
      for (let p = 0; p < data.length; p += 4) {
        const [h, s, l] = toHsl(data[p], data[p + 1], data[p + 2]);
        if (l < 0.1 || l > 0.92 || s < 0.15) continue;
        const weight = s * (1 - Math.abs(2 * l - 1));
        const bin = Math.floor(h / 10) % 36;
        bins[bin] += weight;
        const angle = (h * Math.PI) / 180;
        sums[bin].x += Math.cos(angle) * weight;
        sums[bin].y += Math.sin(angle) * weight;
        sums[bin].s += s * weight;
        sums[bin].w += weight;
      }
      let best = -1;
      let bestScore = 0;
      for (let bin = 0; bin < 36; bin++) {
        const score = bins[(bin + 35) % 36] * 0.5 + bins[bin] + bins[(bin + 1) % 36] * 0.5;
        if (score > bestScore) {
          bestScore = score;
          best = bin;
        }
      }
      if (best < 0) return; // illustration sans couleur franche : couleur par défaut
      let x = 0;
      let y = 0;
      let sat = 0;
      let w = 0;
      for (const bin of [(best + 35) % 36, best, (best + 1) % 36]) {
        x += sums[bin].x;
        y += sums[bin].y;
        sat += sums[bin].s;
        w += sums[bin].w;
      }
      const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
      const saturation = Math.min(Math.max((sat / w) * 0.6, 0.24), 0.46);
      result[id] = toHex(hue, saturation, 0.4);
    });
  }
  return { result, failed };
}

const versions = await (await fetch(`${DDRAGON}/api/versions.json`)).json();
const catalog = await (await fetch(`${DDRAGON}/cdn/${versions[0]}/data/fr_FR/champion.json`)).json();
const ids = Object.keys(catalog.data).sort();
console.log(`${ids.length} champions (Data Dragon ${versions[0]})`);

const profile = mkdtempSync(join(tmpdir(), "champion-colors-"));
const chrome = spawn(chromePath, [
  "--headless=new",
  "--disable-gpu",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  "about:blank",
]);
try {
  let targets;
  for (let attempt = 0; attempt < 50 && !targets; attempt++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    } catch {
      await wait(200);
    }
  }
  const socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve));
  let lastId = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
  });
  const send = (method, params) =>
    new Promise((resolve) => {
      const id = ++lastId;
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });

  const response = await send("Runtime.evaluate", {
    expression: `(${computeColors})(${JSON.stringify(ids)}, ${JSON.stringify(DDRAGON)})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.result.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails));
  const { result, failed } = response.result.result.value;
  if (failed.length) console.warn(`Images introuvables : ${failed.join(", ")}`);

  const lines = Object.keys(result)
    .sort()
    .map((id) => `  ${/^[A-Za-z_$][\w$]*$/.test(id) ? id : JSON.stringify(id)}: "${result[id]}",`);
  writeFileSync(
    OUTPUT,
    `// Généré par scripts/champion-colors.mjs (npm run champion-colors) : ne pas modifier à la main.
// Couleur de chaque champion, tirée de la teinte dominante de son illustration (Data Dragon ${versions[0]}).
export const championColors: Record<string, string> = {
${lines.join("\n")}
};
`,
  );
  console.log(`${Object.keys(result).length} couleurs écrites dans src/championColors.ts`);
  socket.close();
} finally {
  chrome.kill();
  await wait(300);
  rmSync(profile, { recursive: true, force: true });
}
