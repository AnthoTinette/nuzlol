# Nuzlol du pauvre

Nuzlocke pour League of Legends. React + TypeScript + Vite, hébergé sur Cloudflare Pages.

## Lancer en local

```
npm install
npm run dev      # http://localhost:5173
npm run build    # génère dist/
```

## Structure

- `src/App.tsx` : toute l'application
- `src/index.css` : styles (Tailwind v4 pour le reset, le reste est écrit à la main)
- `worker/riot-history-worker.js` : Worker Cloudflare « riot-history » (proxy Riot + classement),
  projet Cloudflare séparé du site (la clé Riot reste un secret du Worker).
- `worker/wrangler.jsonc` : configuration de déploiement du Worker

## Déploiement (Cloudflare)

Deux projets, reliés au même dépôt GitHub ; chaque `git push` redéploie les deux.

- **Site** : projet Worker `nuzlol` (fichiers statiques), configuré par `wrangler.jsonc` à la racine.
  Dossier racine vide, commande de déploiement `npx wrangler deploy` (le build `npm run build` est
  lancé par Wrangler). Adresse : `https://nuzlol.<ton-compte>.workers.dev`.
- **Worker** `riot-history` : Workers & Pages > riot-history > Settings > Builds,
  dossier racine `worker`, commande de déploiement `npx wrangler deploy`.

## Si tu changes l'adresse du site ou du Worker

Adresse du Worker : modifie `RIOT_PROXY_URL` dans `src/App.tsx`. Adresse du site : si la variable
`ALLOWED_ORIGIN` du Worker est définie, elle doit contenir l'adresse du site (sinon l'historique
et le classement sont refusés).
