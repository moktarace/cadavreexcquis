# Chantier F — bilan avant / après

Référence « avant » : commit `e572dbd` (fin du chantier E). « Après » : `HEAD` de ce chantier. Mesures par `/tmp/bilan/metrics.mjs` et `dbmetrics.mjs` (lecture du dépôt, build de production sous `/caseludiaue/`, schéma obtenu en appliquant les migrations dans PGlite).

| Mesure | Avant | Après |
| --- | ---: | ---: |
| Fichiers source (`src/`, hors tests) | 137 | 74 |
| Lignes de code (`src/`, hors tests) | 20 151 | 9 892 |
| Fichiers de tests unitaires (`src/`) | 36 | 16 |
| Lignes de tests unitaires (`src/`) | 6 007 | 2 730 |
| Tests Vitest (dépôt entier, y compris Edge et garde-fous) | 644 (40 fichiers) | 321 (21 fichiers) |
| Routes | 18 | 9 (8 écrans + « ancien lien ») |
| Build de production, total | 976 549 o | 714 195 o |
| JS (fichiers / octets / gzip) | 5 / 868 494 / 258 766 | 3 / 641 522 / 191 744 |
| Chunks JS | `index` 684 729 ; `SurvivorPage` 105 584 ; `ImproPage` 62 799 ; `survivor` 9 634 ; `workbox-window` 5 748 | `index` 516 152 ; `GameRoutes` 119 622 ; `workbox-window` 5 748 |
| CSS | 73 685 o | 38 523 o |
| Dépendances npm (production / développement) | 3 / 16 | 3 / 16 (toutes encore utilisées : l'outillage de test, les notifications et le service worker) |
| Migrations SQL | 22 | 6 |
| Lignes de SQL | 6 544 | 1 636 |
| Tables (`public`) | 53 | 15 |
| Vues | 1 | 0 |
| Fonctions SQL (`public`) | 207 | 79 |
| Politiques RLS (`public`) | 37 | 6 |
| Edge Functions | 2 (`purge`, `dispatch`) | 2 (`purge`, `dispatch`), messages réduits à Cases Impro |
| Buckets Storage | 4 (`impro`, `previews`, `projects`, `survivor`) | 1 (`impro`, privé) |
| Tâches `pg_cron` | 8 (`cl-*`) | 5 (`impro-*`) |
| Scripts (`scripts/`) | 19 fichiers | 22 fichiers (+ `reset-db`, `reset-guards`, `check-core`, `check-core-concurrency`, `check-reset`, `e2e-product` ; − classique, Survivor, tampons) |
| Fichiers modifiés par le chantier | | 201 fichiers : +2 931 / −22 851 lignes |

## Tests conservés, supprimés, ajoutés

| | Avant | Après |
| --- | --- | --- |
| SQL (PGlite et PostgreSQL réel) | 201 (classique et Survivor) + 69 (Cases Impro) | **15** (socle : inventaire, profils, administrateurs, limiteur, thèmes, notifications, file de fichiers, maintenance, planification, droits, graine) + **68** (moteur, inchangé sauf la fermeture des tables désormais vérifiée en deux barrières) |
| Concurrence réelle (PostgreSQL) | Duel/Battle de Survivor + Cases Impro | Cases Impro (inchangé : 10 rondes) + **socle** (limiteur, réservation des fichiers, file de notifications, regroupement ; mutation `SKIP LOCKED` retirée détectée) |
| Navigateurs | live, asynchrone, diffusion, Pages (classique + Survivor + Impro) | live (avec ancien lien redirigé), asynchrone, diffusion, Pages (manifeste, service worker, aucune trace des anciens produits), **produit** (accueil, anciens liens, session périmée avant et pendant l'usage, administration) — Chromium et WebKit |
| Remise à zéro | — | **12** contrôles sur PostgreSQL réel de test |
| Supprimés | | tests du jeu classique, de Survivor, des tampons, de l'encre, des récompenses, des pages, des calendriers hebdomadaires ; scripts `check-sql`, `check-concurrency`, `stickers-sql`, `survivor-sql` |
| Aucun test de sécurité ou de concurrence de Cases Impro n'a été supprimé ni affaibli | | Un test d'« isolation avec Survivor » n'avait plus d'objet et est remplacé par la vérification d'un seul bucket privé |

## Ce qui a changé fonctionnellement

- Cases Impro est l'accueil et le seul produit ; trois entrées (Jouer, Mes parties, Réglages) ; nom visible « Cases Impro » partout (titre, manifeste PWA, notifications, invitations, écran de diffusion, aide).
- Éditeur : sans encre, tampons ni paramètres Survivor ; même moteur de manipulation d'objets pour Mimo, texte et décor.
- Backend : socle générique (`rate_hit`, `forbid_update`, profils, administrateurs, banque de thèmes sans calendrier, une seule préférence de notification), aucune dépendance aux anciens objets.
- Robustesse : compte supprimé par une remise à zéro (jeton encore valide) renvoie `NOT_AUTHENTICATED` et non une erreur de clé étrangère ; le client rouvre un compte anonyme (une seule reprise, pas de boucle) ; `ensure_profile` rattrape un compte sans profil ; mise à jour de la PWA redemandée au retour au premier plan et toutes les heures.
- Règles du jeu, A à E : inchangées.

## Ce qui n'a PAS été fait ici

La remise à zéro et le basculement du projet Supabase réel (étape F6) : aucun accès (chaîne de connexion, clé de service) dans l'environnement. La procédure exacte et sa répétition sur une base de test sont fournies (`docs/reset-and-rebuild.md`, `npm run db:reset-check`). Rien n'a été poussé ni déployé.
