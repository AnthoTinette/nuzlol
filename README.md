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
- `src/AuthGate.tsx` : écran de connexion Discord, charge les données du joueur avant l'application
- `src/storage.ts` : stockage des données du joueur dans Supabase (remplace localStorage)
- `src/supabase.ts` : client Supabase
- `supabase/schema.sql` : table et règles de sécurité à créer dans Supabase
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

## Base de données (Supabase, offre gratuite)

Les données de chaque joueur (inventaire, runs, roue, historique...) sont dans la table
`user_data` de Supabase : une ligne par joueur et par clé, valeur en JSON. Le joueur se connecte
avec Discord et retrouve sa partie sur tous ses appareils. À la première connexion, les données
déjà présentes dans le navigateur (ancien localStorage) sont reprises automatiquement.

### Mise en place (une seule fois)

1. **Projet Supabase** : sur https://supabase.com, crée un projet (offre Free).
2. **Table** : SQL Editor > New query, colle le contenu de `supabase/schema.sql`, puis Run.
3. **Application Discord** : sur https://discord.com/developers/applications, New Application,
   puis OAuth2 : note le Client ID, génère un Client Secret, et ajoute dans Redirects l'adresse
   `https://<ton-projet>.supabase.co/auth/v1/callback` (affichée par Supabase à l'étape suivante).
4. **Discord dans Supabase** : Authentication > Sign In / Providers > Discord : active-le et
   colle le Client ID et le Client Secret.
5. **Adresses autorisées** : Authentication > URL Configuration : Site URL =
   `https://nuzlol.<ton-compte>.workers.dev`, et dans Redirect URLs ajoute aussi
   `http://localhost:5173/**` pour le développement.
6. **Clés du site** : Project Settings > API : copie la Project URL et la clé publishable
   (ou « anon public », jamais la clé secret / service_role).
   - en local : copie `.env.example` en `.env` et remplis-le ;
   - sur Cloudflare : projet `nuzlol` > Settings > Builds > Variables, ajoute
     `VITE_SUPABASE_URL` et `VITE_SUPABASE_PUBLISHABLE_KEY`, puis redéploie.

La clé publishable est visible dans le site : c'est prévu. Les règles RLS de `schema.sql`
empêchent chaque joueur de lire ou modifier les données des autres.

Limites gratuites : 500 Mo de base, 50 000 utilisateurs actifs par mois. Un projet Free sans
aucune activité pendant 7 jours est mis en pause (il se relance depuis le tableau de bord).
