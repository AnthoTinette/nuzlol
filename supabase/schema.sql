-- Base de données Supabase de Nuzlol du pauvre.
-- À coller une fois dans Supabase > SQL Editor > New query, puis « Run ».
--
-- Chaque joueur (compte Discord) a ses propres données : une ligne par clé
-- (inventaire, run, journal des runs, roue, historique...), la valeur en JSON.
-- La sécurité au niveau des lignes (RLS) garantit qu'un joueur ne lit et n'écrit que ses lignes.

create table if not exists public.user_data (
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  key text not null check (char_length(key) between 1 and 100),
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.user_data enable row level security;

drop policy if exists "user_data_select_own" on public.user_data;
create policy "user_data_select_own" on public.user_data
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "user_data_insert_own" on public.user_data;
create policy "user_data_insert_own" on public.user_data
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "user_data_update_own" on public.user_data;
create policy "user_data_update_own" on public.user_data
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "user_data_delete_own" on public.user_data;
create policy "user_data_delete_own" on public.user_data
  for delete to authenticated using ((select auth.uid()) = user_id);

-- Date de mise à jour tenue par la base.
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_data_touch on public.user_data;
create trigger user_data_touch before update on public.user_data
  for each row execute function public.touch_updated_at();

-- Table de développement : même structure et mêmes règles que user_data.
-- `npm run dev` écrit ici, la version en ligne dans user_data : les tests ne touchent pas aux vraies données.
create table if not exists public.user_data_dev (like public.user_data including all);
alter table public.user_data_dev
  alter column user_id set default auth.uid(),
  drop constraint if exists user_data_dev_user_id_fkey,
  add constraint user_data_dev_user_id_fkey foreign key (user_id) references auth.users (id) on delete cascade;

alter table public.user_data_dev enable row level security;

drop policy if exists "user_data_dev_select_own" on public.user_data_dev;
create policy "user_data_dev_select_own" on public.user_data_dev
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "user_data_dev_insert_own" on public.user_data_dev;
create policy "user_data_dev_insert_own" on public.user_data_dev
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "user_data_dev_update_own" on public.user_data_dev;
create policy "user_data_dev_update_own" on public.user_data_dev
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "user_data_dev_delete_own" on public.user_data_dev;
create policy "user_data_dev_delete_own" on public.user_data_dev
  for delete to authenticated using ((select auth.uid()) = user_id);

drop trigger if exists user_data_dev_touch on public.user_data_dev;
create trigger user_data_dev_touch before update on public.user_data_dev
  for each row execute function public.touch_updated_at();

-- Réglages des règles du jeu, pour équilibrer à la main sans toucher au code.
-- Modifie la colonne `value` dans Supabase > Table Editor > game_settings : la nouvelle valeur
-- s'applique au prochain chargement de l'application. Une valeur hors limites est ignorée
-- (la valeur par défaut du code est utilisée, avec un avertissement dans la console).
-- Lecture pour tous ; aucune règle d'écriture : seuls le tableau de bord Supabase et le
-- SQL Editor peuvent les modifier.
create table if not exists public.game_settings (
  key text primary key,
  value numeric not null,
  description text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.game_settings enable row level security;

drop policy if exists "game_settings_read" on public.game_settings;
create policy "game_settings_read" on public.game_settings
  for select to anon, authenticated using (true);

drop trigger if exists game_settings_touch on public.game_settings;
create trigger game_settings_touch before update on public.game_settings
  for each row execute function public.touch_updated_at();

-- Valeurs par défaut (n'écrase pas une valeur déjà modifiée).
insert into public.game_settings (key, value, description) values
  ('max_inventory_size', 6,    'Places dans l''équipe (entier, 1 à 12). Baisser en cours de run retire les derniers champions arrivés.'),
  ('max_boredom',        6,    'Ennui auquel un champion s''enfuit (entier, 1 à 30).'),
  ('start_boredom',      0,    'Ennui d''un champion à son arrivée dans l''équipe ; plafonné juste sous le maximum (entier, 0 à 30).'),
  ('start_fatigue',      0,    'Fatigue d''un champion à son arrivée dans l''équipe ; plafonnée juste sous le maximum (entier, 0 à 30).'),
  ('boredom_gain',       1,    'Ennui gagné par chaque champion de l''équipe à chaque partie jouée sans lui, remis à 0 quand il est joué (entier, 0 à 10).'),
  ('max_fatigue',        5,    'Fatigue à partir de laquelle un champion est épuisé et injouable jusqu''à 0 (entier, 1 à 30).'),
  ('fatigue_gain',       2,    'Fatigue gagnée par partie jouée d''affilée avec le même champion, dès la 2e (entier, 0 à 10).'),
  ('fatigue_decay',      1,    'Fatigue perdue par partie jouée avec un autre champion (entier, 0 à 10).'),
  ('shiny_limit_bonus',  2,    'Ennui et fatigue maximums en plus pour un champion shiny (entier, 0 à 30).'),
  ('win_points',         10,   'Points gagnés par victoire (entier, 0 à 1000).'),
  ('loss_points',        10,   'Points perdus par défaite (entier, 0 à 1000).'),
  ('level_base_points',  5,    'Points du passage au niveau 2 (0 à 1000).'),
  ('level_growth',       1.25, 'Multiplicateur des points à chaque niveau suivant : 1 = constant, 1.25 = +25 % par niveau (1 à 3).'),
  ('team_bonus_factor',  1,    'Multiplicateur du bonus d''équipe (1, 3, 6, 10… selon les champions niveau 2+) (0 à 20).'),
  ('loss_value_share',   1,    'Part des points de niveaux perdue quand un champion sort : 1 = tout, 0.5 = la moitié (0 à 1).'),
  ('kill_percent',       5,    'Part de la roue par kill sur un adversaire, en % (0 à 100).'),
  ('assist_percent',     3,    'Part de la roue par assist, partagée entre les champions tués, en % (0 à 100).'),
  ('defeat_kill_percent',   2, 'Après une défaite : part de la roue par kill sur un adversaire, en % (0 à 100).'),
  ('defeat_assist_percent', 1, 'Après une défaite : part de la roue par assist, partagée entre les champions tués, en % (0 à 100).'),
  ('surrender_capture_minutes', 16, 'Victoire par abandon adverse avant ce nombre de minutes : 100 % de capture sur la roue ; 0 = règle désactivée (entier, 0 à 60).'),
  ('wheel_spins',        1,    'Lancers de roue après une victoire (entier, 1 à 10).'),
  ('mvp_wheel_spins',    2,    'Lancers de roue après une victoire MVP (entier, 1 à 10).'),
  ('streak_for_reward',  3,    'Victoires d''affilée pour gagner un champion aléatoire (entier, 1 à 50).'),
  ('item_drop_percent',  25,   'Chance de trouver un objet après une victoire, en % ; une victoire MVP ou ACE en donne toujours un (0 à 100).'),
  ('defeat_item_drop_percent', 10, 'Chance de trouver un objet après une défaite, en % (0 à 100).'),
  ('shiny_percent',      1,    'Chance qu''un champion capturé (roue ou série de victoires) soit shiny, en % (0 à 100).')
on conflict (key) do nothing;

-- Objets à trouver après les victoires (sac d'objets de la run), modifiables dans
-- Supabase > Table Editor > game_items. Les changements s'appliquent au prochain chargement de
-- l'application. Une ligne invalide est ignorée (avertissement dans la console) ; si la table est
-- vide ou illisible, le catalogue par défaut du code (src/items.ts) est utilisé.
--   id          : identifiant stable, gardé dans le sac des joueurs : ne pas le renommer.
--   effect      : 'fatigue', 'boredom', 'capture', 'pick', 'shiny', 'bribe', 'repel', 'loot', 'sacrifice' ou 'trinket' (un autre effet
--                 demande d'être codé dans src/items.ts). 'capture' : ball, activée pour la prochaine partie.
--                 'pick' : ball au choix, activée pour la prochaine partie : pas de roue, le joueur
--                 choisit le champion à capturer (amount ignoré).
--                 'shiny' : potion activée pour le prochain champion obtenu.
--                 'bribe' : pot-de-vin activé pour la prochaine partie (note de fin de partie).
--                 'repel' : répulsif activé pour la prochaine partie : un champion peut être
--                 retiré de sa roue avant le premier lancer (amount ignoré).
--                 'loot' : aspirateur activé pour les 3 prochaines parties : chance de trouver un
--                 objet portée à amount % (1 à 100), victoire ou défaite ; vide (null) : objet assuré.
--                 'sacrifice' : proposé après une défaite tant qu'il est dans le sac : un autre
--                 champion est perdu à la place de celui qui a joué (amount ignoré).
--                 'trinket' : se pose sur un champion. Son bonus, son malus et son texte sont codés
--                 dans src/items.ts (TRINKET_POWERS) selon l'id ; amount et description ignorés.
--                 Un trinket (ou scapehen) sans ligne ici reste en jeu : mettre enabled à false pour le retirer.
--   amount      : quantité retirée de la jauge (entier, 1 à 30) ; vide (null) : remet la jauge à 0.
--                 Un champion épuisé n'est rétabli que si sa fatigue retombe à 0.
--                 Ball : % de capture ajouté à la roue de la partie (1 à 100) ; vide (null) : 100 %.
--                 Potion shiny : % de chance shiny ajouté (1 à 100) ; vide (null) : shiny assuré.
--                 Pot-de-vin : points ajoutés à la note sur 100 (1 à 100) ; vide (null) : MVP/ACE assuré.
--   weight      : chance relative d'être l'objet trouvé (0 : ne tombe plus, mais reste utilisable).
--   rarity      : 'common' (liseré gris), 'rare' (bleu), 'epic' (violet) ou 'legendary' (doré).
--   price       : prix chez le marchand, en moula (entier, 0 ou plus) ; vide (null) : prix par
--                 défaut du code (src/items.ts), sinon selon la rareté (25, 50, 90, 200).
--   enabled     : false retire l'objet du jeu, y compris des sacs (sans le supprimer).
--   sort        : ordre d'affichage dans le sac.
-- La chance de trouver un objet est le réglage item_drop_percent de game_settings.
-- Lecture pour tous ; aucune règle d'écriture : seuls le tableau de bord Supabase et le
-- SQL Editor peuvent les modifier.
create table if not exists public.game_items (
  id text primary key check (char_length(id) between 1 and 40),
  name text not null,
  icon text not null default '🎁',
  description text not null default '',
  effect text not null,
  amount integer,
  weight numeric not null default 1 check (weight >= 0),
  rarity text not null default 'common',
  price integer check (price >= 0),
  enabled boolean not null default true,
  sort integer not null default 0,
  updated_at timestamptz not null default now()
);

-- Contraintes refaites à part pour mettre à jour une table déjà créée (ajout des balls).
alter table public.game_items drop constraint if exists game_items_effect_check;
alter table public.game_items add constraint game_items_effect_check
  check (effect in ('fatigue', 'boredom', 'capture', 'pick', 'shiny', 'bribe', 'repel', 'loot', 'sacrifice', 'trinket'));
alter table public.game_items drop constraint if exists game_items_amount_check;
alter table public.game_items add constraint game_items_amount_check
  check (amount between 1 and case when effect in ('capture', 'pick', 'shiny', 'bribe', 'repel', 'loot') then 100 else 30 end);

-- Rareté (ajoutée après coup) : colonne créée sur une table existante, puis valeurs de départ.
alter table public.game_items add column if not exists rarity text not null default 'common';
alter table public.game_items drop constraint if exists game_items_rarity_check;
alter table public.game_items add constraint game_items_rarity_check
  check (rarity in ('common', 'rare', 'epic', 'legendary'));

-- Prix chez le marchand (ajouté après coup).
alter table public.game_items add column if not exists price integer;
alter table public.game_items drop constraint if exists game_items_price_check;
alter table public.game_items add constraint game_items_price_check check (price >= 0);

alter table public.game_items enable row level security;

drop policy if exists "game_items_read" on public.game_items;
create policy "game_items_read" on public.game_items
  for select to anon, authenticated using (true);

drop trigger if exists game_items_touch on public.game_items;
create trigger game_items_touch before update on public.game_items
  for each row execute function public.touch_updated_at();

-- Objets de départ (n'écrase pas un objet déjà modifié).
insert into public.game_items (id, name, icon, description, effect, amount, weight, sort) values
  ('potion', 'Potion de repos',   '🧪', 'Fatigue −3. Un champion épuisé n''est rétabli que si sa fatigue retombe à 0.', 'fatigue', 3,    55, 1),
  ('remedy', 'Remède anti-ennui', '🍬', 'Ennui remis à 0 : le champion ne pense plus à s''enfuir.',                    'boredom', null, 30, 2),
  ('elixir', 'Élixir de vigueur', '⚗️', 'Fatigue remise à 0 : même épuisé, le champion peut de nouveau être joué.',    'fatigue', null, 15, 3),
  ('superball',          'Super Ball',            '🔵', 'Prochaine partie : +10 % de capture sur la roue, victoire ou défaite.',                     'capture', 10,   10, 4),
  ('masterball',         'Master Ball',           '🟣', 'Prochaine partie : +30 % de capture sur la roue, victoire ou défaite.',                     'capture', 30,   4,  5),
  ('overmegabrokenball', 'Over Mega Broken Ball', '🌈', 'Prochaine partie : 100 % de capture, la roue ne peut plus tomber sur « Dans le cul ».', 'capture', null, 1,  6),
  ('shinypotion',        'Potion chromatique',    '🌟', 'Prochain champion obtenu (roue ou série de victoires) : +20 % de chance d''être shiny.',     'shiny',   20,   5,  7),
  ('tibbers',            'Tibbers',               '🧸', 'Ennui −2 : un câlin à l''ourson et le champion reprend goût à l''aventure.',                 'boredom', 2,    25, 8),
  ('mvp',                'MVP',                   '💰', 'Most Valuable Payer. Prochaine partie : +20 points sur ta note de fin de partie, de quoi voler le MVP ou l''ACE.', 'bribe', 20, 5, 9),
  ('ballsac',            'Ball Sac',              '👝', 'Prochaine partie : pas de roue, tu choisis toi-même le champion à capturer parmi ceux de la roue.', 'pick', null, 1, 10),
  ('praynspray',         'Spray n'' Pray',       '🌶️', 'Prochaine partie : avant de lancer la roue, repousse un champion. Ses chances sont partagées entre les champions restants.', 'repel', null, 8, 11),
  ('dyson',              'Dyson',                 '🧹', 'Aspire les objets : 50 % de chance d''en trouver un après chacune de tes 3 prochaines parties, victoire ou défaite.', 'loot', 50, 4, 12)
on conflict (id) do nothing;

-- Trinkets de départ (n'écrase pas une ligne déjà modifiée).
insert into public.game_items (id, name, icon, description, effect, amount, weight, rarity, price, sort) values
  ('hunterpact',    'Pacte du chasseur', '🏹', 'Bonus : +2 % de capture par kill. Malus : perdu si la roue tombe sur « Dans le cul ».', 'trinket', null, 5, 'epic',      90,  20),
  ('steelheart',    'Cœur d''acier',     '🛡️', 'Bonus : fatigue maximale +3. Malus : ennui maximal −2.',                              'trinket', null, 6, 'rare',      60,  21),
  ('greedcoin',     'Pièce d''avarice',  '👑', 'Bonus : moula doublée. Malus : 5 points de moins par victoire.',                       'trinket', null, 6, 'rare',      60,  22),
  ('cursedblade',   'Lame maudite',      '🗡️', 'Bonus : 8 points de plus par victoire. Malus : 12 points perdus de plus par défaite.', 'trinket', null, 5, 'epic',      80,  23),
  ('guardianangel', 'Ange gardien',      '👼', 'Bonus : survit à une défaite, puis se brise. Malus : fatigue maximale −2.',            'trinket', null, 1, 'legendary', 200, 24),
  ('luckyclover',   'Trèfle capricieux', '🍀', 'Bonus : +15 % de chance d''objet. Malus : +1 ennui par partie jouée sans lui.',         'trinket', null, 6, 'rare',      55,  25),
  ('prism',         'Prisme instable',   '🔮', 'Bonus : +5 % de chance shiny sur la roue. Malus : +1 fatigue par partie jouée.',        'trinket', null, 4, 'epic',      85,  26),
  ('cushion',       'Coussin moelleux',  '🛋️', 'Bonus : ennui maximal +2. Malus : fatigue maximale −1.',                               'trinket', null, 6, 'rare',      55,  27)
on conflict (id) do nothing;

-- La Poule émissaire (n'écrase pas une ligne déjà modifiée).
insert into public.game_items (id, name, icon, description, effect, amount, weight, rarity, price, sort) values
  ('scapehen', 'La Poule émissaire', '🐔', 'Courage, sacrifions les autres ! En cas de défaite, choisis un autre champion de l''équipe à perdre à la place de celui qui a joué.', 'sacrifice', null, 1, 'legendary', 220, 13)
on conflict (id) do nothing;

-- Raretés de départ, posées seulement sur les objets encore en « common » (valeur par défaut de
-- la colonne) : une rareté déjà changée à la main n'est pas écrasée.
update public.game_items as items set rarity = defaults.rarity
from (values
  ('elixir', 'rare'),
  ('superball', 'rare'),
  ('praynspray', 'rare'),
  ('masterball', 'epic'),
  ('shinypotion', 'epic'),
  ('mvp', 'epic'),
  ('dyson', 'epic'),
  ('overmegabrokenball', 'legendary'),
  ('ballsac', 'legendary')
) as defaults(id, rarity)
where items.id = defaults.id and items.rarity = 'common';

-- Prix de départ chez le marchand, posés seulement sur les objets encore sans prix.
update public.game_items as items set price = defaults.price
from (values
  ('potion', 25), ('remedy', 30), ('tibbers', 20), ('elixir', 50),
  ('superball', 45), ('masterball', 90), ('overmegabrokenball', 250), ('ballsac', 200),
  ('praynspray', 55), ('dyson', 90), ('shinypotion', 80), ('mvp', 70)
) as defaults(id, price)
where items.id = defaults.id and items.price is null;

-- Renommage : Pray'n'Spray devient Spray n' Pray (même identifiant, le sac des joueurs ne change pas).
update public.game_items set name = 'Spray n'' Pray' where id = 'praynspray' and name = 'Pray''n''Spray';
