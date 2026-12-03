# Cases Impro — documentation technique

Jeu expérimental de Cadavre Exquis (`#/lab/cases-impro`), inspiré de 4コマ妖精DX: **Dessiner. Voter. Recommencer.** Tous les dessinateurs dessinent la prochaine case d'une BD en même temps, les propositions sont révélées ensemble, chacun vote (jamais pour soi), la plus votée devient la « case survivante ». Personne n'est éliminé, seules les cases le sont. Deux modes sur **le même moteur**: asynchrone (matchmaking, délais de 12/24/48 h) et live (animateur, Discord ou vidéoprojecteur).

Le jeu classique et Survivor ne sont pas modifiés. Seules briques partagées: `profiles`, `themes`, le limiteur `survivor_hit`, `forbid_update`, la file `storage_deletions` + l'Edge Function `purge`, `enqueue_notification`, l'éditeur (`EditorWorkspace`) et le cache d'URL signées (paramétré, valeurs par défaut de Survivor inchangées).

## Architecture

| Couche | Fichiers |
|---|---|
| Moteur (SQL, source de vérité) | `supabase/migrations/0019_impro_engine.sql` (tables, états, RPC), `0020_impro_live_timer.sql` (chrono, lecture par révision), `0021_impro_lifecycle.sql` (purge, rappels, orphelins), `0022_impro_async.sql` (matchmaking, limite, notifications, durcissements) |
| Client | `src/impro/` — `api.ts` (RPC et Storage), `types.ts`, `steps.ts` (verbes, chronomètre, regroupement), `useGame.ts` (lecture par révision), `layout.ts` (grilles de l'écran de diffusion), `qr.ts`, `zip.ts`, `exports.ts` |
| Écrans | `ImproPage.tsx` (routes), `Home.tsx`, `Join.tsx`, `Player.tsx` (+ éditeur), `Host.tsx` (régie), `Display.tsx` (diffusion), `ExportPanel.tsx`, `Rounds.tsx`, `impro.css` |
| Notifications push | `supabase/functions/_shared/messages.ts` (types `impro_*`) |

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
| Serveur seul (`service_role`) | `impro_advance_due`, `impro_purge_due`, `impro_enqueue_reminders`, `impro_queue_orphans` |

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

À la fin d'une partie (terminée, annulée ou abandonnée), `expires_at` = fin + 48 h. Un rappel unique est envoyé environ 24 h avant. `impro_purge_due()` met en file **tous** les fichiers (retenus et rejetés) dans la même transaction que la suppression des lignes graphiques; l'Edge Function `purge` (tâche `cl-storage`) les retire ensuite du Storage. La partie passe `expired`; sont conservés le thème, les dates, le mode, les joueurs et des compteurs (`stats`). Dès `expired`, plus aucune API ne sert un dessin, même avant le retrait des fichiers. **Rien n'est supprimé tant que la purge n'est pas armée** (`select enable_expiry_purge(true);`, même garde-fou que le jeu classique).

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
| SQL (PGlite) | `npm run db:impro` | 69 contrôles: moteur, états, votes, secours, live, diffusion, stockage, cycle de vie, async, audit de sécurité |
| SQL (PostgreSQL réel) | `CHECK_PG_URL=… SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test npm run db:impro` | mêmes 69 contrôles sur un vrai serveur de test jetable |
| Concurrence réelle | `npm run db:pg-bootstrap` puis `npm run db:impro-concurrency` (et `db:concurrency` pour Survivor) | envois, votes, échéances, clics de régie, matchmaking à 8 joueurs, purges simultanées sur plusieurs connexions |
| Existant | `npm run db:check` | 201 contrôles du jeu classique et de Survivor, inchangés |
| Client | `npx vitest run` | routes, QR (décodé par un lecteur indépendant), ZIP (relu et `unzip -t`), plan d'export, grilles, rythme de lecture, contrats avec la base |
| Navigateurs | `npm run e2e:impro`, `e2e:impro-async`, `e2e:impro-display`, `node scripts/e2e-pages.mjs` | contextes indépendants (régie, téléphones tactiles, écran de diffusion), parties complètes, exports, purge simulée, 16 joueurs × 16 cases à trois tailles d'écran; `PW_BROWSER=webkit` pour le moteur de Safari |

Les tests de navigateur utilisent la vraie application et le vrai SQL derrière un **faux** serveur HTTP (`scripts/e2e-server.mjs`). Ni Supabase, ni GoTrue, ni PostgREST, ni Storage réels ne sont testés. Playwright et PostgreSQL de test s'installent hors du dépôt (`PW_DIR`, base jetable).

## Mise en service (opérations manuelles)

1. Appliquer les migrations 0019 à 0022 sur le projet Supabase.
2. Déployer les Edge Functions `purge` et `dispatch` (comme pour le jeu classique) et vérifier que la tâche `cl-storage` (`schedule_expiry`, migration 0009) existe.
3. `select schedule_impro();` (tâches `cl-impro-advance` chaque minute, `cl-impro-lifecycle` toutes les 5 min, `cl-impro-orphans` chaque nuit).
4. `select enable_expiry_purge(true);` **seulement** quand les suppressions doivent être effectives.
5. Aucune migration n'est destructive; rien n'est appliqué automatiquement.
