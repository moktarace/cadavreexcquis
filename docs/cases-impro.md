# Cases Impro — documentation technique

Cases Impro est l'application entière, inspirée de 4コマ妖精DX: **Dessiner. Voter. Recommencer.** Tous les dessinateurs dessinent la prochaine case d'une BD en même temps, les propositions sont révélées ensemble, chacun vote (jamais pour soi), la plus votée devient la « case survivante ». Personne n'est éliminé, seules les cases le sont. Trois façons de jouer : **Solo** (face au Rédacteur en chef, hors ligne et sans compte, voir « Mode Solo »), **Multi asynchrone** (recherche automatique, délais de 12/24/48 h) et **Live** (animateur, Discord ou vidéoprojecteur), les deux derniers sur le même moteur serveur.

Le chantier F a supprimé tout le reste (Cadavre Exquis, Survivor, laboratoire, tampons, récompenses) et reconstruit le backend sur une base vide : voir [reset-and-rebuild.md](reset-and-rebuild.md).

## Architecture

| Couche | Fichiers |
|---|---|
| Base commune (SQL) | `0001_core.sql` (profils, administrateurs, `rate_hit`, `forbid_update`), `0002_themes.sql` (banque de thèmes, sans calendrier) |
| Moteur (SQL, source de vérité) | `0003_impro_engine.sql` : tables, états, RPC, chrono, lecture par révision, matchmaking |
| Stockage et sécurité | `0004_storage.sql` : bucket privé `impro`, politiques, file `storage_deletions` |
| Notifications | `0005_notifications.sql` : abonnements, file, silence, regroupement |
| Cycle de vie | `0006_lifecycle.sql` : purge, rappels, orphelins, maintenance, `schedule_jobs` |
| Asynchrone immédiat | `0007_impro_async_instant.sql` : parties en recrutement (colonne `recruiting`), `impro_matchmake` réécrite, règles `recruit` |
| Présentation des règles (Live) | `0009_impro_rules_deck.sql` : colonne `impro_games.rules_card`, `impro_host_rules`, `impro_view` et `impro_games_guard` réécrites |
| Formats longs | `0010_impro_long_formats.sql` : bornes `total_cases` 2 à 64, options 4/8/16/32/64 dans `impro_rules`, `impro_view` allégée au-delà de 16 cases (et correction du filtre par partie des résultats) |
| Pile ou face | `0008_impro_coin.sql` : colonne `impro_results.coin`, `impro_rules` (défauts 3/2 et 4/2), `impro_resolve`, `impro_close_drawing`, `impro_host_step`, `impro_view` réécrites ; fonctions internes `impro_coin_bit`, `impro_coin_pick`, `impro_toss` |
| Edge Functions | `supabase/functions/dispatch` (envoi Web Push), `supabase/functions/purge` (retrait des fichiers), logique testée dans `_shared/` |
| Client | `src/impro/` : `api.ts` (RPC et Storage), `types.ts`, `steps.ts`, `useGame.ts`, `useGames.tsx`, `images.tsx`, `layout.ts`, `qr.ts`, `zip.ts`, `exports.ts` |
| Écrans | `src/App.tsx` + `src/app/router.ts` (routes) ; `src/impro/` : `Play.tsx` (Jouer), `Games.tsx` (Mes parties), `Join.tsx`, `Player.tsx` (+ éditeur), `Host.tsx` (régie), `Display.tsx` (diffusion) ; `src/pages/` : Réglages, Administration, anciens liens |
| Éditeur | `src/editor/` : stylo, gomme, palette, annuler/rétablir, pot, sélection/déplacement, Mimo, texte, décor, tactile et Apple Pencil |

Routes : `#/` (Jouer), `#/solo[/cases]`, `#/games`, `#/settings`, `#/admin`, `#/join/<jeton>`, `#/game/<id>`, `#/host/<id>`, `#/display/<jeton>`. Les anciens `#/lab/cases-impro/...` sont redirigés ; les liens du jeu classique et de Survivor ouvrent un écran qui explique qu'ils n'existent plus.

Le serveur est l'autorité. **Aucune table n'est lisible ni modifiable par un client** (RLS activée, aucune politique); tout passe par des RPC `SECURITY DEFINER` (`search_path` figé) qui lisent `auth.uid()`. Les vues sont construites par `impro_view`, filtrées par l'étape et par le rôle.

## Machine à états

```mermaid
stateDiagram-v2
  [*] --> lobby
  [*] --> drawing: async public (recrutement): « Jouer en Multi asynchrone »
  lobby --> drawing: lancement (live: animateur; async: places prises, ou 24 h avec ≥ 3 joueurs)
  lobby --> abandoned: annulation / trop peu de joueurs
  drawing --> reveal: live, animateur (≥ 2 propositions)
  drawing --> voting: async, tous ont dessiné ou délai (≥ 3 propositions)
  drawing --> result: async, exactement 2 propositions: la pièce est lancée par le serveur (pas de vote)
  drawing --> drawing: recrutement, un seul dessin à l'échéance: attente d'un deuxième dessinateur
  drawing --> result: une seule proposition (live)
  drawing --> drawing: aucune proposition (case rejouée)
  reveal --> voting: live, animateur (≥ 3 propositions)
  reveal --> result: live, « Lancer la pièce » (exactement 2 propositions)
  voting --> result: live, animateur (scrutin clos, résultat caché; égalité: pièce en attente)
  voting --> drawing: async, case suivante automatique
  result --> drawing: live, « Case suivante »
  result --> finished: dernière case
  voting --> finished: async, dernière case
  drawing --> abandoned
  finished --> expired: purge (fin + 48 h)
  abandoned --> expired: purge
```

Chaque transition est validée côté serveur (déclencheur `impro_games_guard`) et sérialisée par le verrou de la ligne de partie. En live, `impro_host_step(partie, étape attendue)` renvoie `STALE_STEP` si la vue de l'animateur est périmée (double clic, autre onglet): jamais d'étape sautée. Le minuteur du live borne les envois et les votes (3 s de marge) mais **ne change jamais d'étape seul**.

## Mode Solo

Aucune migration, aucune RPC, aucune table : le Solo n'utilise pas Supabase. Code dans `src/solo/` ; route `#/solo[/cases]` hors des fournisseurs qui interrogent le serveur (`App.tsx` n'ouvre pas de session anonyme sur cette route).

| Fichier | Rôle |
|---|---|
| `config.ts` | Formats (cases, dessins, pile ou face, Jokers), centralisés |
| `engine.ts` | Moteur pur, sans React ni réseau ni stockage : `draw_intro → [constraints → draw_a → draw_b → flip → verdict]* → draw_final → done` (ou `abandoned`). Chaque action renvoie un nouvel état ou lève `SoloError` (`ILLEGAL_PHASE`, `NO_JOKER`, `JOKER_ALREADY_USED`, `GAME_OVER`) |
| `random.ts` | Générateur injectable (`Rng`), `crypto.getRandomValues` par défaut |
| `constraints.ts` | Banque de 50 contraintes en 9 familles et tirage de deux contraintes distinctes |
| `themes.ts` | Banque de thèmes `supabase/themes.json` embarquée dans l'application |
| `drawing.ts` | Dessin validé en mémoire (PNG + adresse `blob:` révoquée à la libération) |
| `SoloScreen.tsx`, `solo.css` | Écrans (réutilise l'éditeur partagé `EditorWorkspace`, `previewPng`, `sheetPng`) : cartes de contraintes, progression de la BD, verdict, Jokers, fin « C'est dans la boîte ! ». Styles limités à `.solo` |
| `briefings.ts` | Briefings (états de présentation, jamais enregistrés): `stepId` identifie l'étape de dessin (type + case) et la confirmation « Je suis prêt ! » ne vaut que pour elle ; le moteur n'a aucune phase de plus |
| `art.tsx` | Pixel art SVG : le Rédacteur en chef (5 expressions), une icône par famille de contrainte, petites scènes de l'accueil |

**Garanties du moteur** : une proposition validée ne peut plus être modifiée ni remplacée ; la pièce ne se lance qu'après validation de A **et** B, une seule fois ; Pile = A, Face = B (`rng() < 0.5`) ; un Joker n'existe que si la partie en a (0, 1, 1, 2), un seul par verdict, il inverse le résultat sans nouveau tirage ; après confirmation du verdict la proposition perdante n'est plus référencée par l'état ; abandonner vide l'état.

**Tirage des contraintes** : pioche **avec remise entre les cases, sans remise au sein d'une case**. Premier tirage équiprobable parmi les contraintes éligibles à la progression (`from` / `to` : pas de « nouveau personnage » tard, pas de retour d'un personnage à la case 2), second tirage équiprobable parmi les mêmes sauf la première : Pile et Face ont toujours deux contraintes différentes. Aucun historique d'exclusion, aucune pondération : une contrainte peut revenir dès la case suivante, aussi souvent que le hasard le veut (running gag voulu), et une partie de 16 cases ne peut pas épuiser la pioche. L'état garde en mémoire vive les identifiants déjà vus, uniquement pour que le Rédacteur en chef lance une courte réplique quand une contrainte revient (5 formulations, choisies d'après le numéro de la case, sans écran de plus ni influence sur le tirage). Les familles de `constraints.ts` ne servent qu'au classement éditorial. Aucune notion de difficulté, d'encre ou de récompense.

**Provenance des contraintes** : l'ancienne banque de Survivor (`src/survivor/constraints.ts`, commit `46596b5`) était la **traduction** française de la table « demandes déraisonnables de l'éditeur » (annexe 2 de *Manga Relay*). Le droit de réutiliser ces formulations n'étant pas établi, **elles n'ont pas été reprises** : les 50 consignes sont originales (seuls les principes d'improvisation narrative sont communs). Survivor n'est pas restauré.

**Éphémère** : état en mémoire (`useState`/`useRef`), jamais sérialisé. Seules les préférences de l'éditeur existantes (`cl.editorPrefs.v1`, `cl.mimoHint.v1`) peuvent exister dans LocalStorage ; le Solo n'y écrit rien. L'abandon et la sortie de l'écran libèrent les dessins (`SoloDrawing.release`). Limites : un rechargement, une fermeture brutale ou la suspension du navigateur perdent la partie sans pouvoir toujours être interceptés (`beforeunload` n'est qu'une demande) ; le bouton Retour du navigateur demande confirmation via une entrée d'historique « sentinelle ».

## Jeu asynchrone immédiat (migration 0007)

Principe : quand un joueur ouvre Cases Impro parce qu'il a envie de dessiner, il prend son stylet immédiatement ; c'est au jeu de gérer l'organisation de la partie.

**Parcours** : Jouer → « Jouer en Multi asynchrone » → l'éditeur s'ouvre (thème tiré au hasard, aucun réglage, aucun salon d'attente) → « Envoyer ma case » → « Ta proposition est envoyée ! On s'occupe de trouver les autres dessinateurs » (+ « Tu seras prévenu quand la partie avancera » seulement si les notifications sont actives sur l'appareil, sinon renvoi vers Mes parties) → **Dessiner encore** ou **Mes parties**. Les options avancées (cases, dessinateurs, délai) sont repliées ; la partie privée garde son lobby.

**Moteur** : `impro_matchmake(p_total, p_max, p_hours)` (tous facultatifs, défauts de `impro_rules()`), sous verrou consultatif par configuration :
1. si l'appelant a une partie en recrutement qu'il n'a pas encore publiée → on la lui rend (`searching`, aucun salon vide en plus) ; une partie vide ouverte avec une autre configuration est supprimée ;
2. sinon on rejoint (`joined`) la partie ouverte de même configuration, en préférant celle qui a déjà un dessin, puis la plus remplie, puis la plus ancienne ;
3. sinon on en crée une (`created`) : `status = drawing`, case 1, `recruiting = true`, `min_players = 2`, visibilité `open`, thème aléatoire de la banque (« Thème libre » si elle est vide), sans échéance.

**Règles de recrutement** (`impro_rules() -> 'recruit'`, source unique) :

| Situation | Règle |
|---|---|
| Début de la fenêtre | À la **publication du premier dessin** (durée complète : 24 h par défaut). Avant, aucun chronomètre. |
| Rejoindre | Case 1 en dessin, place libre, et fenêtre restante ≥ moitié de la durée de dessin (`join_min_ratio` 0,5). Salon sans aucun dessin : plus proposé après 24 h (`empty_join_hours`), abandonné après 48 h (`empty_abandon_hours`) par la tâche planifiée. Même règle pour le lien d'invitation et son aperçu. |
| Table complète, tous ont dessiné | Révélation immédiate puis vote (règles habituelles). |
| Fin de fenêtre, ≥ 2 dessins | Révélation et vote avec ceux qui ont dessiné ; `recruiting` passe à faux (plus personne ne rejoint) ; un inscrit sans dessin peut voter. |
| Fin de fenêtre, 1 seul dessin | **Jamais de vote, jamais de participant inventé** : la partie reste ouverte au recrutement, sans échéance (abandon après 7 jours d'inactivité, règle existante). Quand un deuxième dessin est publié, une fenêtre de reprise plus courte (`resume_ratio` 0,5, soit 12 h) laisse finir ceux qui dessinent déjà. Au plus deux fenêtres : pas de prolongation indéfinie. |
| Une publication ne change jamais la fenêtre d'un autre | Les nouveaux venus ne repoussent pas l'échéance. |
| Notifications | Aucune au départ (personne n'attend un « début de partie ») ; « votes ouverts » à tous par la tâche planifiée ou, si la table complète ferme la case, à tous sauf à celui qui vient de publier ; « nouvelle case » et « fin » comme avant. |
| Après la première case survivante | Fonctionnement asynchrone habituel (`recruiting = false` pour toujours, garde-fou : ne repasse jamais à vrai). |
| Limites | 6 parties asynchrones en cours par joueur (`ASYNC_LIMIT`) ; une partie en recrutement dont on est déjà membre n'est jamais rejointe deux fois. |

Les parties privées (lobby), le live, l'éditeur, la suppression à 48 h et les protections d'idempotence (un dessin et un vote par joueur et par case, résultat calculé une seule fois) sont inchangés. Les salons « à l'ancienne » déjà ouverts au moment de la migration continuent (lancement ou abandon à l'échéance) et ne sont plus proposés par la recherche.

**Migration** : `0007_impro_async_instant.sql` est incrémentale (une colonne, un index, des fonctions remplacées par `create or replace`, trois fonctions internes) : aucun `DROP`, aucune donnée modifiée ; vérifiée sur une base 0001–0006 contenant des parties réelles (`npm run db:migration-0007`). Elle n'est appliquée à aucun projet Supabase par le dépôt : voir « Mise en service ».

## Présentation des règles en Live (migration 0009)

Dans le lobby Live, la régie propose un bouton secondaire **« Expliquer les règles du jeu »**, facultatif et distinct de « Lancer la partie ». Six cartons de pixel art (même petite histoire, « Un boulanger jaloux ») s'affichent **en même temps** sur l'écran de diffusion (16:9, lecture seule), sur l'écran de chaque dessinateur (portrait, paysage, tablette) et, en aperçu avec les commandes (Précédent, Suivant, Quitter la présentation, Terminer la présentation au dernier carton), dans la régie. Aucun défilement automatique, aucun compte à rebours, aucun son.

**Synchronisation.** La présentation est un état *auxiliaire du lobby*, indépendant de la machine d'états du jeu : une colonne `impro_games.rules_card` (`NULL` = pas de présentation, 0 à 5 = carton affiché). Seule la régie l'écrit, par `impro_host_rules(p_game, p_card)` (animateur de la partie, Live, lobby seulement). `impro_view` la renvoie au lobby, donc à la régie, aux joueurs **et** à l'écran de diffusion ; chaque changement incrémente `rev` (déclencheur existant) et les clients la relisent par le sondage habituel (`impro_poll`, 1,5 s en Live). Un joueur qui arrive en retard, une actualisation ou une reconnexion retrouvent donc le carton réellement affiché. Il n'y a pas de seconde source de vérité côté client.

**Garde-fous.** Tant qu'une présentation est ouverte, le lobby ne peut pas passer à `drawing` (erreur `RULES_OPEN`, déclencheur `impro_games_guard`, quel que soit le chemin : `impro_host_step`, `impro_start`…). Elle ne crée ni chronomètre, ni proposition, ni vote, ni résultat. Annuler la partie reste possible. Au démarrage, la colonne est remise à `NULL`.

**Adaptation aux réglages réels.** Le client ne lit que les réglages (`max_players`, `total_cases`, `draw_seconds`, `vote_seconds`, `theme_secret`), jamais le thème. Carton 5 : `max_players = 2` → « La pièce décide ! », sinon « Votez pour la suite ! » avec les règles de départage (propositions reçues, pas inscrits). Carton 3 : durée réelle. Cartons 1 et 6 : nombre de cases réel (2 à 16). Carton 2 : exemple de thème clairement marqué, et « Le vrai thème sera dévoilé au lancement » si le thème est secret.

**Client.** `src/impro/rules/` : `cards.ts` (contenu, pur et testé), `scenes.ts` (pixel art 40 × 30 en code, sans image externe), `RulesDeck.tsx` + `rules.css` (une seule carte dimensionnée sur la largeur de son conteneur : écran de diffusion, téléphone, aperçu de la régie), `prefers-reduced-motion` respecté. Un serveur sans la migration 0009 est détecté (`rules_card` absent) : la régie désactive le bouton et l'explique.

**Migration.** `0009_impro_rules_deck.sql` est additive (une colonne, une fonction, `impro_view` et `impro_games_guard` remplacées par leur version précédente plus quelques lignes) : aucun `DROP`, aucune donnée modifiée, aucun paramètre ajouté, vérifiée sur une base déjà en service par `npm run db:migration-0009`. Elle n'est appliquée à aucun projet Supabase par le dépôt.

## Formats longs : 32 et 64 cases (migration 0010)

**Formats.** 4, 6 (Solo), 8, 16, **32** et **64** cases. Solo : 32 → 62 dessins, 30 pile ou face, 4 Jokers ; 64 → 126 dessins, 62 pile ou face, 8 Jokers (`src/solo/config.ts`). Multi (Live) et Multi asynchrone : `total_cases` de 2 à 64, options 4, 8, 16, 32, 64 servies par `impro_rules()`. Les durées, le nombre de joueurs et les règles de sélection sont inchangés.

**Migration 0010** (additive, jamais appliquée automatiquement) : contraintes `total_cases` et `position` étendues à 64, `impro_rules()` et `impro_view()` remplacées par `create or replace`. Au-delà de 16 cases, `impro_view` ne renvoie que les propositions de la case en cours, celles des cases retenues et ses propres dessins (taille de la vue à 64 cases : 106 Ko → 46 Ko à deux dessinateurs, 256 Ko → 44 Ko à quatre). Conséquence assumée : dans un format long, les exports ZIP « toutes les propositions » et « déjà révélées » couvrent la case en cours et les cases retenues. La migration corrige aussi un défaut présent depuis 0003 : la CTE des résultats n'était pas filtrée par partie (`r.game_id = g.id`). Vérifiée sur une base déjà en service : `npm run db:migration-0010`.

**Interface.** `src/impro/long.ts` (seuil `COMPACT_ABOVE = 16`, pages de 16, quatre dernières cases) et `src/ui/LongProgress.tsx` : compteur « Case 37/64 », barre, dernières cases survivantes, accès à la planche par groupes de 16. Jamais 64 miniatures d'un coup (Solo, régie, téléphone, écran de diffusion 16:9, fin de partie, Multi asynchrone). Les images ne sont demandées et montées que pour les pages affichées (`viewImagePaths`, `CasesPager`). Exports : 32 cases → 8 images, 64 → 16 images, récupérées une à une ; les bitmaps sont libérés après composition. Solo : aucune sauvegarde ; les propositions éliminées ne sont jamais conservées.

**Durée estimée.** `src/ui/DurationEstimate.tsx` (composant compact, icône d'horloge) ; Solo : `src/solo/estimate.ts`, bornes `(2N−2) × 120 + (N−2) × 30` et `(2N−2) × 180 + (N−2) × 30` secondes ; Multi : `src/impro/estimate.ts`, `N × (dessin + vote + 1 à 2 min d'échanges)` à trois dessinateurs ou plus, sans vote à deux. Hypothèses centralisées dans ces deux fichiers, à ajuster d'après les retours de bêta-test.

**Multi asynchrone masqué, pas supprimé.** `src/app/features.ts` : `ASYNC_ENABLED = import.meta.env.VITE_ASYNC_ENABLED === 'true'` (absent par défaut = masqué). Quand il est faux : plus de carte ni de réglages asynchrones à l'accueil, plus de parties asynchrones dans « Mes parties » ; les liens directs vers une partie existante, le moteur, les tables, les tests et la configuration par défaut restent. Pour le réactiver : définir `VITE_ASYNC_ENABLED=true` à la construction. Le mode « Discord / Live » est renommé **Multi** (sous-titre « Ensemble, case après case. ») ; l'identifiant interne `live` ne change pas.

## Pile ou face (migration 0008)

**Sélection de la case survivante**, identique en Multi asynchrone et en Live, d'après les propositions **réellement reçues** (pas le nombre d'inscrits) :

| Propositions | Résultat |
|---|---|
| 0 | Règles d'inactivité existantes (case rejouée, abandon après deux tours vides). |
| 1 | Retenue d'office. En recrutement asynchrone, le premier dessin isolé continue d'attendre les autres. |
| 2 | Pile ou face : A = Pile, B = Face, 50/50, sans vote. |
| ≥ 3 | Vote. Plus votée = survivante ; égalité ou aucun vote = pièce entre les finalistes. |

**Valeurs par défaut** (`impro_rules()`, source unique) : Multi asynchrone 4 cases, 3 dessinateurs (2 au minimum), 24 h ; recherche de partie sur 3 dessinateurs ; Live 4 cases, 4 dessinateurs (2 au minimum). Les parties existantes gardent leurs réglages. Le Solo n'est pas touché.

**Équité** : `impro_coin_pick(ids, script)`. Pour *k* finalistes, chaque tentative lance *m* = ⌈log₂ *k*⌉ pièces lues comme un nombre binaire *v* ; si *v* ≥ *k* la tentative est rejetée et refaite (plafond 200, sinon exception `COIN_FAILURE` plutôt qu'un biais), sinon le gagnant est le finaliste numéro *v*. Chaque finaliste a exactement 1/*k* de chances, sans tournoi à élimination (qui avantagerait certaines positions). Les bits viennent de `gen_random_uuid()` (CSPRNG). Tous les tours, rejetés compris, sont enregistrés. `p_script` ne sert qu'aux tests (fonction fermée aux clients).

**Stockage** : `impro_results.coin = {reason: 'two'|'tie'|'no_votes', finalists: [propositions dans l'ordre d'affichage], rounds: [[bits]…]}` ; le verdict garde `method = 'tiebreak'` en base (la contrainte `CHECK` existante n'est pas modifiée, aucun `DROP`) et `impro_view` expose `method = 'coin'` avec `coin.reason`, `coin.rounds`, `coin.finalists` (lettres). Avec la raison `two`, aucun nombre de voix n'est exposé. Les anciens `tiebreak` (sans `coin`) et `fallback` restent lisibles.

**Live** : avec 2 propositions la régie voit « Lancer la pièce » à la place de « Ouvrir les votes » (`impro_open_voting` refuse alors avec `ILLEGAL_PHASE`) ; un seul clic lance toute la suite de pièces côté serveur (`impro_toss`), le résultat est identique pour l'écran de diffusion, la régie et les joueurs, le chronomètre ne lance jamais la pièce et un second clic est refusé (`STALE_STEP`). Après un vote à égalité, le résultat reste caché (`coin_pending`) jusqu'à « Lancer la pièce » (`result_hidden`). `phase_at` synchronise les animations des appareils.

**Asynchrone** : quand la phase de dessin se termine avec exactement 2 propositions, le serveur lance la pièce tout de suite (aucune attente, aucun joueur connecté requis). Le joueur qui revient voit « La pièce a parlé ! » et la case survivante, et peut consulter les propositions écartées ; l'animation ne fait que rejouer le résultat stocké (« Revoir le lancer »). Aucune notification « À toi de voter » ni tâche de vote ne sont créées quand la pièce remplace le vote ; ne pas voter n'est jamais de l'inactivité.

**Client** : composant partagé `src/ui/Coin.tsx` (le même qu'en Solo), `src/impro/CoinVerdict.tsx` (rejeu des lancers enregistrés, synchronisé sur `phase_at`), `prefers-reduced-motion` respecté, aucun son. Textes : « Pile ou face ! », « La pièce va décider. », « La pièce a parlé ! », « Égalité ! Place au pile ou face. », « Voici la case survivante. ».

**Migration** : `0008_impro_coin.sql` est incrémentale (une colonne, fonctions remplacées par `create or replace`, trois fonctions internes) : aucun `DROP`, aucune donnée modifiée, vérifiée par `npm run db:migration-0008`. Elle n'est appliquée à aucun projet Supabase par le dépôt.

## Interface du Multi asynchrone (chantier UI/UX)

Écrans propres au Multi asynchrone, isolés du Live (le chemin des joueurs Live dans `Player.tsx` n'a pas changé) : `src/impro/async/`.

| Fichier | Rôle |
|---|---|
| `Screens.tsx` | Écrans d'une partie asynchrone : découverte du verdict au retour (`Discover`), dessin envoyé (`Published`), vote (`Vote`), fin (`Ended`) |
| `Board.tsx` | Progression de la BD en miniatures, agrandissement (`ImageZoom`, `ZoomableImage`: le bouton d'agrandissement ne vote jamais) |
| `GameCards.tsx` | Cartes de « Mes parties » ; les miniatures sont lues **à la demande** (carte visible), une lecture de partie par carte, mises en cache 5 min en mémoire |
| `progress.ts` | Logique pure testée : sections, texte d'état, pastille « nouveau », découverte du verdict, durée avant suppression |
| `seen.ts` | Repère local `cl.improSeen.v1` : `{ identifiant de partie: nombre de verdicts découverts }`, rien d'autre ; non synchronisé entre appareils |
| `actions.tsx` | « Rejouer / Dessiner encore » (nouvelle recherche selon les règles actuelles) et repli « Jouer en Solo en attendant » |

**Briefings** : `Briefing` (`src/ui/Briefing.tsx`) présente une étape de dessin avant l'éditeur. En Multi asynchrone, `drawBrief` (première case, case suivante déjà découverte, conclusion de la BD collective) s'affiche tant que la confirmation n'est pas donnée pour `partie:case`, sans aucun appel réseau ; la découverte d'un verdict remplit déjà ce rôle (son bouton ouvre l'éditeur directement, « Dessiner la fin » pour la dernière case). Si la partie avance pendant un briefing, l'écran suit l'état réel du serveur et aucun éditeur ne s'ouvre pour une case expirée.

Règle de découverte : au retour dans une partie (`my_action` = dessiner ou voter), si `cases.length` dépasse le repère local, le dernier verdict s'affiche d'abord ; l'éditeur ne s'ouvre qu'ensuite, et jamais pendant qu'un dessin est en cours. Les écrans d'attente et de fin marquent les verdicts comme découverts. Le serveur reste la source de vérité de l'état de la partie.

**Limite connue** : `impro_my_games` ne renvoie pas les chemins des dessins ; les miniatures de « Mes parties » passent donc par une lecture de la partie par carte visible (aucune modification SQL n'a été faite pour une amélioration visuelle).

## API (RPC publiques)

| Domaine | RPC |
|---|---|
| Règles | `impro_rules` (toutes les durées et limites, source unique) |
| Parties | `impro_create_game`, `impro_update_config` (lobby), `impro_peek_invite`, `impro_join`, `impro_leave`, `impro_start`, `impro_cancel`, `impro_matchmake` |
| Régie live | `impro_host_step`, `impro_host_timer` (pause, reprise, temps ajouté) |
| Jeu | `impro_submit_proposal`, `impro_vote` |
| Lecture | `impro_get_game`, `impro_poll` (par révision), `impro_my_games` |
| Diffusion | `impro_display_join` (jeton d'affichage), `impro_get_display`, `impro_poll(…, public)` |
| Storage | politiques `impro_can_upload` / `impro_can_read_file` (bucket privé `impro`, PNG ≤ 256 Ko) |
| Serveur seul (`service_role`) | `impro_advance_due`, `impro_purge_due`, `impro_enqueue_reminders`, `impro_queue_orphans`, `schedule_jobs` |

## Règles et règles de secours

Décisions prises sans spécification préalable (toutes centralisées dans `impro_rules()` quand ce sont des durées ou limites):

| Situation | Règle |
|---|---|
| Aucune proposition | La case est rejouée avec un nouveau délai; deux tours vides de suite → partie abandonnée. Jamais de case vide. |
| Une seule proposition | Retenue d'office (`sole`). |
| Exactement deux propositions | **Pas de vote** : pile ou face côté serveur (A = Pile, B = Face), même avec trois inscrits ou plus. |
| Trois propositions ou plus | Vote inchangé (révélation simultanée, un vote définitif et secret, jamais pour soi, la plus votée l'emporte). |
| Égalité (2, 3, 4 finalistes ou plus) ou aucun vote | Suite de pile ou face **entre les seuls finalistes**, exactement équitable (voir « Pile ou face »). L'ancienne règle « la proposition A est retenue » n'existe plus. |
| Résultat | Calculé et enregistré une seule fois (clé primaire), jamais recalculé, identique à chaque rechargement. |
| Joueur absent (async) | Deux tours de suite sans dessiner ni voter → écarté, il ne bloque plus personne. |
| Joueur qui quitte | Ses dessins envoyés restent. Async: pas de retour. Live: retour possible tant qu'il reste de la place. |
| Moins de 2 joueurs actifs (async) | Partie abandonnée. |
| Inactivité | 7 jours sans activité → partie abandonnée. |
| Lobby async (partie privée) | Lancement quand les places sont prises, ou après 24 h s'il y a ≥ 2 joueurs, sinon abandon. |
| Partie async publique | Recrutement sans lobby : voir « Jeu asynchrone immédiat ». |
| Animateur live | Peut dessiner (sans voix en plus) ou non; thème secret possible jusqu'au lancement. |
| Délais async | Un seul délai par tour (12/24/48 h), commun à tous. **Pas de réservation exclusive ni de session de 45 min**: un éditeur ouvert ne bloque personne. |
| Parties simultanées | 6 parties asynchrones en cours au plus par joueur (`ASYNC_LIMIT`). |
| Éditeur | Éphémère: un dessin non envoyé n'est jamais conservé ni restauré. |

## Données éphémères

À la fin d'une partie (terminée, annulée ou abandonnée), `expires_at` = fin + 48 h. Un rappel unique est envoyé environ 24 h avant. `impro_purge_due()` met en file **tous** les fichiers (retenus et rejetés) dans la même transaction que la suppression des lignes graphiques; l'Edge Function `purge` (tâche `impro-storage`) les retire ensuite du Storage. La partie passe `expired`; sont conservés le thème, les dates, le mode, les joueurs et des compteurs (`stats`). Dès `expired`, plus aucune API ne sert un dessin, même avant le retrait des fichiers. **Rien n'est supprimé tant que la purge n'est pas armée** (`select enable_expiry_purge(true);`, garde-fou `purge_state`).

Limites: fichiers déjà téléchargés, captures d'écran et sauvegardes techniques de Supabase échappent à la suppression; une adresse de lecture déjà émise (10 min) reste valable jusqu'à son échéance tant que le fichier n'est pas retiré. Aucun export n'est généré côté serveur (PNG et ZIP sont produits sur l'appareil).

## Sécurité (audit du chantier E)

- Tables fermées (RLS sans politique); seules les 20 fonctions de l'API publique sont exécutables par `authenticated`, aucune par `anon`; toutes les fonctions `SECURITY DEFINER` ont un `search_path` figé (contrôlé par un test).
- Un dessin et un vote par joueur et par case, définitifs; auto-vote refusé par la RPC **et** par un déclencheur; rejeu idempotent; propositions invisibles avant la révélation (sauf la sienne), auteurs et voix invisibles avant le résultat; parties privées isolées (`GAME_NOT_FOUND`).
- Écran de diffusion: jeton distinct (`display_token`, visible de l'animateur seul, vérifié absent de toutes les autres réponses), lecture publique seulement, 20 écrans au plus.
- Storage: dépôt par un joueur actif pendant le dessin seulement, chemin strict `<uuid>/<uuid>/<uuid>.png`, 3 fichiers par case et par joueur au plus, taille et type vérifiés à l'envoi de la proposition; lecture de ses propres fichiers ou des propositions révélées; aucune modification ni suppression par un client.
- Limiteurs par joueur (envois, votes, créations, jonctions, lectures, régie, aperçus). Limite connue: un appel qui échoue annule sa transaction et n'est donc pas compté; la sécurité des liens repose sur l'entropie des jetons (256 bits).
- Aucune clé `service_role` côté client; aucun `innerHTML`/`eval`; `npm audit --omit=dev`: 0 vulnérabilité.

## Performances (mesurées, `npm run perf:impro`)

Partie de 16 joueurs × 16 cases (256 propositions), PostgreSQL réel: `impro_poll` sans changement ≈ 0,8 ms et 77 octets; vue complète ≈ 2 ms et ≈ 74 Ko (téléchargée seulement si la partie a changé); `impro_my_games` ≈ 0,5 ms. Lecture toutes les 1,5 s en live (6 s onglet caché), 8 s en asynchrone (60 s caché).

## Tests

| Niveau | Commande | Contenu |
|---|---|---|
| Unitaires | `npm test` | routes et anciens liens, session (compte supprimé, hors connexion), appels serveur, QR, ZIP, exports, grilles, éditeur, Mimo, texte, décor, push, Edge (`_shared`), garde-fous de la remise à zéro |
| SQL (PGlite) | `npm run db:check` | `check-core.mjs` (15 : inventaire du schéma, profils, administrateurs, limiteur, thèmes, notifications, file de fichiers, maintenance, planification, droits) et `check-impro.mjs` (90 : recrutement asynchrone, moteur, états, votes, secours, live, diffusion, stockage, cycle de vie, async, audit de sécurité) |
| SQL (PostgreSQL réel) | `CHECK_PG_URL=… IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test npm run db:check` | les mêmes contrôles sur un vrai serveur de test jetable (base `chk_<horodatage>` créée puis supprimée) |
| Concurrence réelle | `npm run db:pg-bootstrap` (base de test vide) puis `npm run db:impro-concurrency` et `npm run db:core-concurrency` | envois, votes, échéances, clics de régie, purges, **recherches de partie simultanées** (9 joueurs → 4 + 4 + 1, jamais deux salons ni un joueur en double, publications simultanées de la table complète, fin de fenêtre concurrente, arrivées simultanées dans une partie en attente) ; limiteur, réservation des fichiers, file de notifications, regroupement |
| Migration 0007 | `npm run db:migration-0007` | 0001–0006 avec des parties réelles (salon ouvert, privée, live), puis 0007 : rien de perdu ni modifié, parties existantes continues, droits |
| Migration 0010 | `npm run db:migration-0010` | 0001–0009 avec des parties réelles (terminée, en cours, au lobby, asynchrone), puis 0010 : rien de perdu ni modifié, vues des parties existantes identiques, 32 et 64 cases acceptés (65 refusé), parties de 32 et 16 cases terminées, droits inchangés |
| Migration 0009 | `npm run db:migration-0009` | 0001–0008 avec des parties réelles, puis 0009 : données et vues intactes, présentation ouverte sur un lobby existant, démarrage bloqué pendant la présentation, refus hors Live |
| Migration 0008 | `npm run db:migration-0008` | 0001–0007 avec des parties réelles, puis 0008 : données intactes, anciens verdicts `tiebreak`/`fallback` lisibles, partie à 2 propositions déjà en vote terminée par les voix, révélation live à 2 propositions → pièce, défauts 3/2 et 4/2 (anciennes parties inchangées), fonctions internes fermées |
| Remise à zéro | `npm run db:reset-check` | répétition complète sur PostgreSQL réel de test (voir [reset-and-rebuild.md](reset-and-rebuild.md)) |
| Navigateurs | `npm run e2e:product`, `e2e:impro`, `e2e:impro-coin`, `e2e:impro-live2` (partie Live complète à deux dessinateurs, sans vote, export en 2 images ; `LIVE_CASES=32` ou `64` pour les formats longs), `e2e:impro-long` (création Multi avec estimation, partie Live de 64 cases à quatre dessinateurs avec régie, écran 16:9 et téléphone, export en 16 images), `e2e:impro-rules` (présentation des règles : régie, écran de diffusion et plusieurs dessinateurs synchronisés), `e2e:sheets` (vrais PNG 1080 × 1350 de 4, 8 et 16 cases), `e2e:impro-async`, `e2e:solo`, `e2e:impro-display`, `e2e:pages` | produit complet, anciens liens, session périmée, administration, parties live et asynchrone, pile ou face (régie, écran de diffusion et téléphones synchronisés, égalité, mouvement réduit), exports, purge simulée, 16 joueurs × 16 cases, build sous `/<dépôt>/` et manifeste ; `PW_BROWSER=webkit` pour le moteur de Safari |

Les tests de navigateur utilisent la vraie application et le vrai SQL derrière un **faux** serveur HTTP (`scripts/e2e-server.mjs`). Ni Supabase, ni GoTrue, ni PostgREST, ni Storage réels ne sont testés. Playwright et PostgreSQL de test s'installent hors du dépôt (`PW_DIR`, base jetable).

## Mise en service

Voir le README (« Supabase depuis une base vide ») pour un nouveau projet (les dix migrations, dans l'ordre), pour un projet **déjà en service** appliquer seulement `0009_impro_rules_deck.sql` (après `0007` et `0008` si elles manquent) (éditeur SQL, ou `npm run db:apply` si les précédentes l'ont été par ce même script, qui ne rejoue que les migrations en attente) après sauvegarde, et [reset-and-rebuild.md](reset-and-rebuild.md) pour effacer un projet existant. En résumé : migrations (`npm run db:apply -- --seed`), Edge Functions `purge` et `dispatch`, `select public.schedule_jobs(...)`, `select public.grant_admin('<uuid>')`, puis `select public.enable_expiry_purge(true)` quand les suppressions doivent être effectives.
