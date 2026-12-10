# Nuzlol du pauvre

Nuzlocke pour League of Legends. React + TypeScript + Vite, hébergé sur Netlify.

## Lancer en local

```
npm install
npm run dev      # http://localhost:5173
npm run build    # génère dist/
```

## Structure

- `src/App.tsx` : toute l'application
- `src/index.css` : styles (Tailwind v4 pour le reset, le reste est écrit à la main)
- `worker/riot-history-worker.js` : Worker Cloudflare (proxy Riot + classement). Il n'est PAS déployé
  par Netlify ; il se déploie séparément sur Cloudflare (la clé Riot reste un secret du Worker).
- `netlify.toml` : build `npm run build`, dossier publié `dist`

## Mettre à jour le code

Remplace le contenu de `src/App.tsx` (et `src/index.css` si besoin), puis `git commit` + `git push` :
Netlify redéploie tout seul.

## Si tu changes l'adresse du Worker

Modifie `RIOT_PROXY_URL` dans `src/App.tsx`. Pense à mettre l'URL Netlify dans le secret
`ALLOWED_ORIGIN` du Worker si tu l'utilises.
