# Cases Impro — documentation technique

Cases Impro est l'application entière, inspirée de 4コマ妖精DX: **Dessiner. Voter. Recommencer.** Tous les dessinateurs dessinent la prochaine case d'une BD en même temps, les propositions sont révélées ensemble, chacun vote (jamais pour soi), la plus votée devient la « case survivante ». Personne n'est éliminé, seules les cases le sont. Deux façons de jouer sur **le même moteur** : asynchrone (matchmaking, délais de 12/24/48 h) et live (animateur, Discord ou vidéoprojecteur).

Le chantier F a supprimé tout le reste (Cadavre Exquis, Survivor, laboratoire, tampons, récompenses) et reconstruit le backend sur une base vide : voir [reset-and-rebuild.md](reset-and-rebuild.md).

## Architecture

| Couche | Fichiers |
|---|---|
| Base commune (SQL) | `0001_core.sql` (profils, administrateurs, `rate_hit`, `forbid_update`), `0002_themes.sql` (banque de thèmes, sans calendrier) |
| Moteur (SQL, source de vérité) | `0003_impro_engine.sql` : tables, états, RPC, chrono, lecture par révision, matchmaking |
| Stockage et sécurité | `0004_storage.sql` : bucket privé `impro`, politiques, file `storage_deletions` |
| Notifications | `0005_notifications.sql` : abonnements, file, silence, regroupement |
| Cycle de vie | `0006_lifecycle.sql` : purge, rappels, orphelins, maintenance, `schedule_jobs` |
| Edge Functions | `supabase/functions/dispatch` (envoi Web Push), `supabase/functions/purge` (retrait des fichiers), logique testée dans `_shared/` |
| Client | `src/impro/` : `api.ts` (RPC et Storage), `types.ts`, `steps.ts`, `useGame.ts`, `useGames.tsx`, `images.tsx`, `layout.ts`, `qr.ts`, `zip.ts`, `exports.ts` |
| Écrans | `src/App.tsx` + `src/app/router.ts` (routes) ; `src/impro/` : `Play.tsx` (Jouer), `Games.tsx` (Mes parties), `Join.tsx`, `Player.tsx` (+ éditeur), `Host.tsx` (régie), `Display.tsx` (diffusion) ; `src/pages/` : Réglages, Administration, anciens liens |
| Éditeur | `src/editor/` : stylo, gomme, palette, annuler/rétablir, pot, sélection/déplacement, Mimo, texte, décor, tactile et Apple Pencil |

Routes : `#/` (Jouer), `#/games`, `#/settings`, `#/admin`, `#/join/<jeton>`, `#/game/<id>`, `#/host/<id>`, `#/display/<jeton>`. Les anciens `#/lab/cases-impro/...` sont redirigés ; les liens du jeu classique et de Survivor ouvrent un écran qui explique qu'ils n'existent plus.

Le serveur est l'autorité. **Aucune table n'est lisible ni modifiable par un client** (RLS activée, aucune politique); tout passe par des RPC `SECURITY DEFINER` (`search_path` figé) qui lisent `auth.uid()`. Les vues sont construites par `impro_view`, filtrées par l'étape et par le rôle.

## Machine à états

```mermaid
stateDiagram-v2
  [*] --> lobby
  lobby --> drawing: lancement (live: animateur; async: places prises, ou 24 h avec ≥ 3 joueurs)
  lobby --> abandoned: annulation / trop peu de joueurs
  drawing --> reveal: live, animateur (≥ 2 propositions)
  drawing --> voting: async, tous ont dessiné ou délai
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
| Lobby async | Lancement quand les places sont prises, ou après 24 h s'il y a ≥ 3 joueurs, sinon abandon. |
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
| SQL (PGlite) | `npm run db:check` | `check-core.mjs` (15 : inventaire du schéma, profils, administrateurs, limiteur, thèmes, notifications, file de fichiers, maintenance, planification, droits) et `check-impro.mjs` (68 : moteur, états, votes, secours, live, diffusion, stockage, cycle de vie, async, audit de sécurité) |
| SQL (PostgreSQL réel) | `CHECK_PG_URL=… IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test npm run db:check` | les mêmes contrôles sur un vrai serveur de test jetable (base `chk_<horodatage>` créée puis supprimée) |
| Concurrence réelle | `npm run db:pg-bootstrap` (base de test vide) puis `npm run db:impro-concurrency` et `npm run db:core-concurrency` | envois, votes, échéances, clics de régie, purges simultanées ; limiteur, réservation des fichiers, file de notifications, regroupement |
| Remise à zéro | `npm run db:reset-check` | répétition complète sur PostgreSQL réel de test (voir [reset-and-rebuild.md](reset-and-rebuild.md)) |
| Navigateurs | `npm run e2e:product`, `e2e:impro`, `e2e:impro-async`, `e2e:impro-display`, `e2e:pages` | produit complet, anciens liens, session périmée, administration, parties live et asynchrone, exports, purge simulée, 16 joueurs × 16 cases, build sous `/<dépôt>/` et manifeste ; `PW_BROWSER=webkit` pour le moteur de Safari |

Les tests de navigateur utilisent la vraie application et le vrai SQL derrière un **faux** serveur HTTP (`scripts/e2e-server.mjs`). Ni Supabase, ni GoTrue, ni PostgREST, ni Storage réels ne sont testés. Playwright et PostgreSQL de test s'installent hors du dépôt (`PW_DIR`, base jetable).

## Mise en service

Voir le README (« Supabase depuis une base vide ») pour un nouveau projet, et [reset-and-rebuild.md](reset-and-rebuild.md) pour effacer un projet existant. En résumé : migrations (`npm run db:apply -- --seed`), Edge Functions `purge` et `dispatch`, `select public.schedule_jobs(...)`, `select public.grant_admin('<uuid>')`, puis `select public.enable_expiry_purge(true)` quand les suppressions doivent être effectives.
