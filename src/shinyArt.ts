import { useEffect, useState } from "react";

// Portrait shiny, comme un Pokémon shiny : seule la teinte dominante de l'illustration change
// (passée à la couleur opposée sur le cercle chromatique). Le reste garde ses vraies couleurs :
// gris, noirs, blancs, couleurs éloignées de la teinte dominante, et tons chair (peau protégée).
//
// Les images Data Dragon autorisent la lecture des pixels (CORS ouvert) : l'image est recolorée
// dans un canvas, une seule fois par illustration, puis gardée en mémoire (URL de blob).

const HUE_INNER = 22; // écart de teinte (°) entièrement recoloré autour de la teinte dominante
const HUE_OUTER = 45; // au-delà, plus rien ne change ; fondu entre les deux
const HUE_SHIFT = 180; // teinte opposée
const VIBRANCE = 0.35; // part de saturation manquante ajoutée aux zones recolorées
const CONTRAST = 1.1; // contraste des zones recolorées

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hueChannel(p: number, q: number, t: number) {
  t = (t + 1) % 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueChannel(p, q, hue + 1 / 3) * 255, hueChannel(p, q, hue) * 255, hueChannel(p, q, hue - 1 / 3) * 255];
}

const hueDistance = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

// Montée progressive de 0 à 1 entre a et b.
const ramp = (value: number, a: number, b: number) => Math.min(1, Math.max(0, (value - a) / (b - a)));

// Teinte dominante : histogramme des teintes (cases de 10°) pondéré par la saturation, lissé.
// Les tons chair n'y comptent pas, pour ne pas viser la peau.
function dominantHue(data: Uint8ClampedArray) {
  const bins = new Float32Array(36);
  for (let i = 0; i < data.length; i += 16) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.2 || l < 0.12 || l > 0.9) continue;
    bins[Math.floor(h / 10) % 36] += s * (1 - Math.abs(2 * l - 1)) * (1 - skinScore(h, s, l));
  }
  let best = 0;
  let bestValue = -1;
  for (let k = 0; k < 36; k += 1) {
    const value = bins[(k + 35) % 36] + bins[k] * 2 + bins[(k + 1) % 36];
    if (value > bestValue) {
      bestValue = value;
      best = k;
    }
  }
  return best * 10 + 5;
}

// Ton chair (0 à 1) : teinte orangée, saturation modérée, ni trop sombre ni trop clair.
function skinScore(h: number, s: number, l: number) {
  const hue = h < 5 ? 0 : h < 12 ? (h - 5) / 7 : h <= 38 ? 1 : h < 48 ? (48 - h) / 10 : 0;
  const sat = s < 0.12 ? 0 : s < 0.2 ? (s - 0.12) / 0.08 : s <= 0.6 ? 1 : s < 0.75 ? (0.75 - s) / 0.15 : 0;
  const light = l < 0.25 ? 0 : l < 0.35 ? (l - 0.25) / 0.1 : l <= 0.82 ? 1 : l < 0.92 ? (0.92 - l) / 0.1 : 0;
  return hue * sat * light;
}

function recolor(data: Uint8ClampedArray, target: number) {
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    const distance = hueDistance(h, target);
    if (distance >= HUE_OUTER) continue;
    let weight = distance <= HUE_INNER ? 1 : 1 - (distance - HUE_INNER) / (HUE_OUTER - HUE_INNER);
    weight *= ramp(s, 0.12, 0.3); // gris, noirs et blancs gardés
    weight *= 1 - skinScore(h, s, l);
    if (weight <= 0) continue;
    // Nouvelle teinte ravivée : saturation relevée (surtout là où elle était faible) et léger
    // contraste, pour une couleur shiny franche plutôt que délavée.
    const vivid = Math.min(1, s + (1 - s) * VIBRANCE);
    const contrasted = Math.min(1, Math.max(0, 0.5 + (l - 0.5) * CONTRAST));
    const [r, g, b] = hslToRgb(h + HUE_SHIFT, vivid, contrasted);
    data[i] += (r - data[i]) * weight;
    data[i + 1] += (g - data[i + 1]) * weight;
    data[i + 2] += (b - data[i + 2]) * weight;
  }
}

// Charge une image Data Dragon dans un canvas pour en lire les pixels.
function loadPixels(src: string) {
  return new Promise<{ canvas: HTMLCanvasElement; context: CanvasRenderingContext2D; pixels: ImageData }>(
    (resolve, reject) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onerror = () => reject(new Error(`Image introuvable : ${src}`));
      image.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context) throw new Error("Canvas indisponible");
          context.drawImage(image, 0, 0);
          resolve({ canvas, context, pixels: context.getImageData(0, 0, canvas.width, canvas.height) });
        } catch (error) {
          reject(error);
        }
      };
      image.src = src;
    },
  );
}

// En cas d'échec, l'entrée est retirée du cache : on retentera plus tard.
function cached<T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>) {
  let pending = cache.get(key);
  if (!pending) {
    pending = make();
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return pending;
}

const hues = new Map<string, Promise<number>>();
const arts = new Map<string, Promise<string>>();

// Teinte dominante d'une illustration.
const hueOf = (src: string) =>
  cached(hues, src, async () => dominantHue((await loadPixels(src)).pixels.data));

// Illustration recolorée. La teinte visée peut être mesurée sur une autre image (hueSrc) : le
// splash de l'inventaire prend celle de l'illustration du LoLdex, cadrée sur le champion, pour
// que les deux versions shiny d'un champion aient les mêmes couleurs.
function loadShinyArt(src: string, hueSrc: string): Promise<string> {
  return cached(arts, `${src}|${hueSrc}`, async () => {
    const [target, { canvas, context, pixels }] = await Promise.all([hueOf(hueSrc), loadPixels(src)]);
    recolor(pixels.data, target);
    context.putImageData(pixels, 0, 0);
    return new Promise<string>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("Export impossible"))),
        "image/jpeg",
        0.92,
      ),
    );
  });
}

// URL du portrait à afficher : la version recolorée une fois prête si shiny, sinon l'originale
// (qui reste aussi si l'image ne peut pas être traitée).
export function useShinyArt(src: string, shiny: boolean, hueSrc: string = src): string {
  const [recolored, setRecolored] = useState<{ src: string; url: string } | null>(null);
  useEffect(() => {
    if (!shiny) return;
    let alive = true;
    loadShinyArt(src, hueSrc).then(
      (url) => alive && setRecolored({ src, url }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [src, hueSrc, shiny]);
  return shiny && recolored?.src === src ? recolored.url : src;
}
