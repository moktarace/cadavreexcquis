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
  drawing --> voting: async, tous ont dessiné ou délai (recrutement: ≥ 2 dessins)
  drawing --> drawing: recrutement, un seul dessin à l'échéance: attente d'un deuxième dessinateur
  drawing --> result: une seule proposition (live)
  drawing --> drawing: aucune proposition (case rejouée)
  reveal --> voting: live, animateur
  voting --> result: live, animateur (scrutin clos, résultat caché)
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
| `SoloScreen.tsx`, `solo.css` | Écrans (réutilise l'éditeur partagé `EditorWorkspace`, `previewPng`, `sheetPng`) |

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
| Plusieurs propositions, aucun vote | La proposition A est retenue (`fallback`); l'ordre d'affichage est tiré une fois côté serveur. |
| Égalité | Tirage au sort côté serveur parmi les premières (`tiebreak`), enregistré une seule fois. |
| Résultat | Calculé et enregistré une seule fois (clé primaire), jamais recalculé, identique à chaque rechargement. |
| Joueur absent (async) | Deux tours de suite sans dessiner ni voter → écarté, il ne bloque plus personne. |
| Joueur qui quitte | Ses dessins envoyés restent. Async: pas de retour. Live: retour possible tant qu'il reste de la place. |
| Moins de 2 joueurs actifs (async) | Partie abandonnée. |
| Inactivité | 7 jours sans activité → partie abandonnée. |
| Lobby async (partie privée) | Lancement quand les places sont prises, ou après 24 h s'il y a ≥ 3 joueurs, sinon abandon. |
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
| SQL (PGlite) | `npm run db:check` | `check-core.mjs` (15 : inventaire du schéma, profils, administrateurs, limiteur, thèmes, notifications, file de fichiers, maintenance, planification, droits) et `check-impro.mjs` (74 : recrutement asynchrone, moteur, états, votes, secours, live, diffusion, stockage, cycle de vie, async, audit de sécurité) |
| SQL (PostgreSQL réel) | `CHECK_PG_URL=… IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test npm run db:check` | les mêmes contrôles sur un vrai serveur de test jetable (base `chk_<horodatage>` créée puis supprimée) |
| Concurrence réelle | `npm run db:pg-bootstrap` (base de test vide) puis `npm run db:impro-concurrency` et `npm run db:core-concurrency` | envois, votes, échéances, clics de régie, purges, **recherches de partie simultanées** (9 joueurs → 4 + 4 + 1, jamais deux salons ni un joueur en double, publications simultanées de la table complète, fin de fenêtre concurrente, arrivées simultanées dans une partie en attente) ; limiteur, réservation des fichiers, file de notifications, regroupement |
| Migration 0007 | `npm run db:migration-0007` | 0001–0006 avec des parties réelles (salon ouvert, privée, live), puis 0007 : rien de perdu ni modifié, parties existantes continues, droits |
| Remise à zéro | `npm run db:reset-check` | répétition complète sur PostgreSQL réel de test (voir [reset-and-rebuild.md](reset-and-rebuild.md)) |
| Navigateurs | `npm run e2e:product`, `e2e:impro`, `e2e:impro-async`, `e2e:solo`, `e2e:impro-display`, `e2e:pages` | produit complet, anciens liens, session périmée, administration, parties live et asynchrone, exports, purge simulée, 16 joueurs × 16 cases, build sous `/<dépôt>/` et manifeste ; `PW_BROWSER=webkit` pour le moteur de Safari |

Les tests de navigateur utilisent la vraie application et le vrai SQL derrière un **faux** serveur HTTP (`scripts/e2e-server.mjs`). Ni Supabase, ni GoTrue, ni PostgREST, ni Storage réels ne sont testés. Playwright et PostgreSQL de test s'installent hors du dépôt (`PW_DIR`, base jetable).

## Mise en service

Voir le README (« Supabase depuis une base vide ») pour un nouveau projet (les sept migrations, dans l'ordre), pour un projet **déjà en service** appliquer seulement `0007_impro_async_instant.sql` (éditeur SQL, ou `npm run db:apply` si les précédentes l'ont été par ce même script, qui ne rejoue que les migrations en attente) après sauvegarde, et [reset-and-rebuild.md](reset-and-rebuild.md) pour effacer un projet existant. En résumé : migrations (`npm run db:apply -- --seed`), Edge Functions `purge` et `dispatch`, `select public.schedule_jobs(...)`, `select public.grant_admin('<uuid>')`, puis `select public.enable_expiry_purge(true)` quand les suppressions doivent être effectives.
