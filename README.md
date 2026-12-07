# Cases Impro

**Une application. Un jeu. Trois façons d'y jouer. Dessiner. Voter. Recommencer.**

Cases Impro est une BD collective, inspirée de 4コマ妖精DX. À chaque case, tout le monde dessine une proposition dans le même thème (une image de 320 × 240, six couleurs), les propositions sont révélées ensemble, chacun vote pour sa préférée (jamais pour la sienne), et la plus votée devient la **case survivante** (avec seulement deux propositions, pas de vote inutile : un **pile ou face** désigne la case ; en cas d'égalité, la pièce départage aussi) : la BD continue. Personne n'est éliminé, seules les cases le sont. À la fin, on exporte la BD ; les dessins sont ensuite supprimés pour de bon, 48 h après la fin de la partie.

Application web installable (PWA), React + TypeScript, backend Supabase (PostgreSQL, Auth anonyme, Storage privé, Edge Functions). Elle est publiée sur GitHub Pages : <https://moktarace.github.io/cadavreexcquis/> (le nom du dépôt est technique et ne change pas).

## Les trois façons de jouer

### Solo : affronte le Rédacteur en chef

Écran **Jouer**, grande carte « Solo » (« Toi contre la pièce. ») : un appui lance une partie de 4 cases (roue dentée pour les formats longs). Pile est bleu, Face est orange, le Rédacteur en chef est une mascotte en pixel art (SVG, hors ligne) qui réagit à chaque moment de la partie ; la BD terminée (« C’est dans la boîte ! ») se garde en PNG, et quitter sans l’avoir gardée demande confirmation. Chaque étape de dessin s’ouvre sur un **briefing** (thème, case, contexte, contrainte du moment, un seul bouton « Je suis prêt ! », ni chronomètre ni passage automatique) : lancement de la partie, Pile, Face (qui repart de la même dernière case survivante que Pile) et conclusion ; la pièce, elle, suit directement la validation de Face. Une partie de 4 cases démarre aussitôt (aucun écran de réglage, aucun chronomètre, aucune difficulté). Le Rédacteur en chef et le hasard remplacent les autres dessinateurs, jamais la créativité du joueur.

- **Case 1** : thème tiré au hasard dans la banque embarquée, dessin libre, définitif une fois validé.
- **Cases intermédiaires** : le Rédacteur en chef annonce **deux contraintes narratives différentes** avant que tu dessines. Tu dessines la **proposition A (Pile)** puis la **proposition B (Face)** à partir des mêmes cases survivantes ; chacune est définitive dès qu'elle est validée. Les deux s'affichent côte à côte et tu lances la **pièce** (50 / 50, un seul tirage, pas de relance) : la case survivante rejoint la BD, l'autre est supprimée.
- **Dernière case** : « Trouve-moi une bonne fin ! », dessin libre, ni contrainte ni pile ou face.
- **Jokers** (parties de 6 cases et plus) : après le verdict, « Utiliser un Joker » l'**inverse** (jamais de nouveau tirage, un seul par verdict, jamais renouvelé). Aucun Joker, ni mention du Joker, sur 4 cases.
- **Options avancées** (repliées) : 4 cases (6 dessins, 2 pile ou face, 0 Joker), 6 (10, 4, 1), 8 (14, 6, 1), 16 (30, 14, 2).
- À la fin : la BD des cases survivantes, **Exporter ma BD** (PNG, autant de fois que l'écran reste ouvert), **Rejouer**, **Retour à l'accueil**. Ni score, ni classement, ni récompense.
- **Entièrement éphémère et hors ligne** : aucun compte, aucune requête Supabase, rien dans LocalStorage, SessionStorage, IndexedDB ni Cache Storage ; les dessins ne vivent qu'en mémoire vive et sont libérés dès qu'ils sont éliminés ou que la partie se termine. Une fermeture, un rechargement ou un abandon perd la BD (confirmation avant d'abandonner, protection du navigateur à la fermeture ; ni sauvegarde automatique ni reprise). Aucune IA, aucune vérification des dessins : le joueur respecte volontairement les contraintes. Voir [docs/cases-impro.md](docs/cases-impro.md#mode-solo).

### Multi asynchrone : chacun à son rythme (masqué pour l'instant)

> Temporairement masqué de l'interface (`VITE_ASYNC_ENABLED` non défini). Code, moteur, tables, tests et liens directs vers les parties existantes sont conservés. Définir `VITE_ASYNC_ENABLED=true` à la construction pour le réafficher.

Écran **Jouer**, grande carte « Multi asynchrone » (« Ensemble, chacun à son rythme. ») : un appui lance la recherche de partie et ouvre l’éditeur, sans écran de réglage (roue dentée pour les options).

- **Jouer en Multi asynchrone** : un seul bouton, aucun réglage, aucun salon d'attente. Le serveur rejoint ou crée une partie publique « en recrutement » (thème tiré au hasard dans la banque) et l'éditeur s'ouvre aussitôt : quand on a envie de dessiner, on prend son stylet. C'est au jeu de trouver les autres dessinateurs, pas au joueur. Après l'envoi : « Ta proposition est envoyée ! », puis **Dessiner encore** (une autre partie) ou **Mes parties**. Deux joueurs simultanés ne créent jamais deux parties à moitié vides.
- **Options avancées** (repliées par défaut) : nombre de cases (4 par défaut), de dessinateurs (3 par défaut, 2 au minimum), délai ; seules les parties aux réglages identiques sont réunies.
- **Partie privée entre amis** : on envoie le lien d'invitation (salon d'attente, lancement quand les places sont prises ou à l'échéance avec au moins 2 joueurs).
- Le délai de dessin (**12, 24 ou 48 h**, 24 h par défaut) ne démarre qu'à la publication du premier dessin ; on peut rejoindre tant qu'il garantit au nouveau venu au moins la moitié de sa durée. À la fin, avec **3 dessins ou plus** : révélation et vote avec ceux qui ont dessiné ; avec **exactement 2** : le serveur lance le pile ou face tout de suite, sans vote ni attente (on le découvre au retour : « La pièce a parlé ! ») ; avec **un seul**, jamais de vote : la partie reste ouverte jusqu'à l'arrivée d'un deuxième dessinateur (voir [docs/cases-impro.md](docs/cases-impro.md#jeu-asynchrone-immédiat-migration-0007)). On dessine quand on veut, on ferme l'application, on revient plus tard : une notification prévient quand la partie avance (si elle est activée dans Réglages ; sinon l'écran le dit et renvoie vers **Mes parties**).
- Le tour avance seul quand tout le monde a joué ou quand le délai est écoulé. Un joueur qui ne joue pas deux tours de suite est écarté et ne bloque plus personne ; moins de deux joueurs actifs, ou sept jours sans activité : la partie est abandonnée.
- Jusqu'à 6 parties Multi asynchrones en cours par joueur. **Mes parties** montre chaque BD en carte (thème, progression, miniatures des cases survivantes, action attendue, temps réel restant) rangée en **À toi de jouer**, **En attente** et **BD terminées**, avec une pastille sur le menu quand une action est attendue et une pastille « Nouveau » sur les verdicts pas encore découverts (repère local : seuls des identifiants de parties et des nombres sont conservés, jamais un dessin).
- **Premier dessin** : avant l’éditeur, un briefing présente le thème, le vrai nombre de cases et les vraies informations de recrutement, sans salon d’attente ni nouvelle recherche. **Au retour dans une partie**, le dernier verdict passe avant l’éditeur ou le vote (« Ta case a survécu ! », « La pièce a parlé ! », case survivante, auteur, propositions écartées consultables) puis un bouton mène à l’action (« Dessiner la suite » ou « Découvrir les nouvelles propositions »). Une nouvelle partie ouvre l’éditeur tout de suite, et un dessin en cours n’est jamais interrompu.
- **Vote** (« Quelle case doit survivre ? ») : grands dessins anonymes, agrandissement au toucher qui ne vote jamais, choix puis confirmation séparée, son propre dessin consultable mais non choisissable. **Fin** (« Votre BD est née ! ») : la planche, ceux qui l’ont dessinée, « Garder notre BD » (PNG), « Rejouer » et la vraie date de suppression des dessins.

### Multi : tous ensemble, sur Discord ou devant un écran

Écran **Jouer**, carte « Multi » (« Ensemble, case après case. ») → **Ouvrir une salle Multi**. Formats de 2 à 64 cases (options 4, 8, 16, 32 et 64 ; les formats 32 et 64 sont des formats longue durée, avec une durée estimée affichée dans les réglages).

L'animateur ouvre une salle (thème libre ou au hasard, 2 à 64 cases (4 par défaut), 2 à 16 dessinateurs (4 par défaut), durées de dessin et de vote, « je dessine aussi », thème secret), invite avec un QR code ou un lien, et déroule chaque case avec **un seul bouton** : lancer, voir les propositions, ouvrir les votes (ou « Lancer la pièce » quand il n'y a que deux propositions), clore, dévoiler la case survivante, case suivante. Le chronomètre (pause, reprise, temps ajouté) borne les envois et les votes mais ne change jamais d'étape seul. L'**écran de diffusion** (lien séparé, sans aucune commande, 16:9) se partage dans Discord ou se projette.

Aucun bot ni compte Discord : voir [la fiche d'animation d'une jam](docs/cases-impro-jam-discord.md).

### L'éditeur

Image unique de 320 × 240, jamais suréchantillonnée. Stylo (tailles, textures, pression), gomme, palette de 6 couleurs, annuler/rétablir, pot de peinture avec motifs, sélection (rectangle, lasso), déplacement, retournement, rotation, copier/couper/coller, zoom, **Mimo** (petits personnages), texte, décor (lieu tiré au hasard, toujours derrière le dessin), tactile, souris et Apple Pencil (rejet de la paume). Pas de calques, de brouillons ni de sauvegarde : on dessine, on envoie, ou on abandonne. Seul le PNG envoyé est conservé.

## Navigation

Trois entrées : **Jouer** (actions rapides : ce qui t'attend, Solo, Multi asynchrone, partie privée, salle live, rejoindre des amis), **Mes parties**, **Réglages** (pseudonyme, compte, notifications, installation, administration pour les administrateurs).

| Route | Écran |
| --- | --- |
| `#/` | Jouer |
| `#/games` | Mes parties |
| `#/solo`, `#/solo/<cases>` | Solo (4 cases par défaut ; 6, 8 ou 16 via les options avancées) |
| `#/settings`, `#/admin` | Réglages, Administration |
| `#/join/<jeton>` | Invitation |
| `#/game/<id>`, `#/host/<id>` | Joueur, régie de l'animateur |
| `#/display/<jeton>` | Écran de diffusion |

Les anciens liens `#/lab/cases-impro/...` sont redirigés ; ceux du jeu classique (Cadavre Exquis) et de Survivor ouvrent un écran qui explique qu'ils n'existent plus ; une ancienne invitation dont la partie n'existe plus affiche « Si ce lien date d'avant la remise à zéro de Cases Impro… ».

## Installation locale

Prérequis : Node 22+.

```sh
npm ci
cp .env.example .env.local    # puis renseigner VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY
npm run dev                   # http://localhost:5173
npm run typecheck && npm test && npm run build
```

Sans variables Supabase, l'application démarre mais affiche « Serveur non configuré ». Le service worker (installation, notifications) n'est actif que dans la version construite : `npm run build && npm run preview`.

Variables (voir `.env.example`) : `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (clé publique par conception, la sécurité repose sur la RLS et les fonctions), `VITE_VAPID_PUBLIC_KEY` (notifications), `VITE_BASE` (sous-chemin de déploiement, `/` par défaut), `VITE_ASYNC_ENABLED` (`true` pour réafficher le Multi asynchrone, masqué par défaut). Les clés `service_role`, la chaîne de connexion Postgres, `VAPID_PRIVATE_KEY` et `DISPATCH_SECRET` ne vont **jamais** dans le front ni dans git.

## Supabase depuis une base vide

1. Créer un projet Supabase. Authentication > Sign In / Providers : activer **Anonymous sign-ins**. Database > Extensions : activer `pg_cron` et `pg_net`.
2. Renseigner `SUPABASE_DB_URL` (chaîne de connexion Postgres, **uniquement** dans `.env.local`) puis appliquer le schéma et la banque de thèmes :

   ```sh
   npm run db:apply -- --seed
   ```

   Dix migrations dans `supabase/migrations/` : `0001_core` (profils, administrateurs, limiteur d'appels), `0002_themes` (banque de thèmes), `0003_impro_engine` (moteur), `0004_storage` (bucket privé `impro`, politiques, file de suppression), `0005_notifications`, `0006_lifecycle` (purge, rappels, planification), `0007_impro_async_instant` (jeu asynchrone immédiat) `0008_impro_coin` (pile ou face, défauts 3/2 et 4/2) `0009_impro_rules_deck` (présentation des règles en Live) et `0010_impro_long_formats` (formats 32 et 64 cases, vue allégée au-delà de 16 cases) : incrémentales, à appliquer sur une base existante sans rien perdre. Elles ne dépendent d'aucun ancien objet. `supabase/seed.sql` charge 212 thèmes (`supabase/themes.json`, régénérable par `npm run db:themes -- --seed`).
3. Notifications et suppressions : voir les deux sections suivantes.
4. Premier administrateur : ouvrir l'application, copier l'identifiant du compte (Réglages), puis dans l'éditeur SQL `select public.grant_admin('<uuid>');`. Aucun administrateur n'existe dans une base neuve.

Pour **effacer un projet existant** et repartir à zéro : [docs/reset-and-rebuild.md](docs/reset-and-rebuild.md).

## Notifications (Web Push)

Désactivées tant que le joueur ne les active pas (Réglages) ; sur iPhone et iPad, elles n'existent que dans l'application installée. Messages : début de partie, à toi de dessiner, votes ouverts, BD terminée, suppression des dessins le lendemain. Un seul message en attente par joueur et par événement, une période de silence réglable (heure de Paris), jamais à celui qui vient d'agir, jamais pour une partie live (jouée en présence).

```sh
npm run push:setup     # clés VAPID + DISPATCH_SECRET dans .env.local, fichiers locaux ignorés par git
npx supabase login && npx supabase link --project-ref <ref>
npx supabase secrets set --env-file supabase/.env.functions
npx supabase functions deploy dispatch --no-verify-jwt
npx supabase functions deploy purge --no-verify-jwt
```

Puis, dans l'éditeur SQL : `select public.schedule_jobs('https://<ref>.supabase.co/functions/v1', '<DISPATCH_SECRET>');` (contenu de `supabase/schedule.local.sql`, ignoré par git). Cinq tâches `pg_cron` :

| Tâche | Rythme | Rôle |
| --- | --- | --- |
| `impro-advance` | chaque minute | fait avancer les parties asynchrones (délais échus, absents, abandon après 7 jours) |
| `impro-lifecycle` | 5 min | rappel avant suppression, purge des parties échues |
| `impro-orphans` | chaque nuit | met en file les fichiers envoyés mais jamais rattachés |
| `impro-storage` | 5 min | appelle l'Edge Function `purge` s'il y a des fichiers à retirer |
| `impro-dispatch` | chaque minute | appelle l'Edge Function `dispatch` s'il y a des notifications dues |

## Suppression automatique des dessins

À la fin d'une partie (terminée, annulée ou abandonnée), les dessins sont supprimés **48 h plus tard** (lignes et fichiers, dans la même transaction pour la file de suppression) ; un rappel est envoyé environ 24 h avant. Sont conservés la partie (thème, dates, mode), ses joueurs et des compteurs. Dès l'expiration, plus aucune API ne sert un dessin. **Garde-fou : rien n'est supprimé tant que la purge n'est pas armée** (`select public.enable_expiry_purge(true);`, à faire une fois la base vérifiée ; l'écran Administration > Maintenance indique l'état). Limites : fichiers déjà téléchargés, captures d'écran et sauvegardes techniques de Supabase échappent à la suppression ; une adresse signée déjà émise (10 min) reste valable jusqu'à son échéance.

## Administration

Réglages > Administration (réservé aux comptes de la table `admins`, vérifié côté serveur à chaque appel) :

- **Thèmes** : consulter, chercher, ajouter, corriger, retirer, importer une liste (doublons repérés avant import, provenance indiquée). Un thème est tiré au hasard quand le créateur n'en choisit pas ; il est copié dans la partie, donc modifier la banque ne touche jamais une partie existante.
- **Maintenance** : suppression armée ou non, parties en cours, fichiers à supprimer et en erreur, notifications en attente, journal de purge, « supprimer les fichiers maintenant ».

Il n'y a plus de modération de dessins publics : les dessins sont privés à une partie et supprimés automatiquement.

## Déploiement (GitHub Pages)

`.github/workflows/deploy.yml` construit avec `VITE_BASE=/<nom du dépôt>/` et publie sur Pages à chaque push sur `main`. Variables du dépôt (publiques par conception) : `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_VAPID_PUBLIC_KEY`. L'application installée se met à jour seule (service worker `autoUpdate`, vérification au retour au premier plan et toutes les heures). L'URL, le chemin de déploiement et les identifiants techniques de la PWA (`id`, `start_url`, `scope`) ne changent pas ; le nom affiché est « Cases Impro ».

## Tests

| Niveau | Commande |
| --- | --- |
| Types et unitaires (321) | `npm run typecheck`, `npm test` |
| SQL sur PGlite (15 + 90) | `npm run db:check` (`db:core`, `db:impro`) |
| SQL sur PostgreSQL réel de test | `CHECK_PG_URL=postgres://… IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test npm run db:check` |
| Concurrence réelle (plusieurs connexions) | `npm run db:pg-bootstrap` (base de test **vide**) puis `npm run db:impro-concurrency`, `npm run db:core-concurrency` |
| Remise à zéro (répétition sur base de test) | `CHECK_PG_URL=… IMPRO_TEST_DB_CONFIRM=… npm run db:reset-check` |
| Navigateurs (Chromium ; `PW_BROWSER=webkit` pour le moteur de Safari) | `npm run e2e:product`, `e2e:impro`, `e2e:impro-coin`, `e2e:impro-live2`, `e2e:impro-rules`, `e2e:sheets` (vrais PNG d'export 4, 8 et 16 cases), `e2e:impro-async`, `e2e:impro-display`, `e2e:pages` |

Ce que ces tests prouvent, et pas plus : les tests SQL tournent sur le **vrai moteur PostgreSQL** (PGlite, puis un serveur PostgreSQL de test), mais avec un faux schéma `auth`/`storage` et sans PostgREST ; les tests de navigateur jouent la vraie application et le vrai SQL derrière un **faux serveur HTTP** (`scripts/e2e-server.mjs`). Aucun test ne touche un vrai Supabase, un vrai GoTrue, un vrai Storage, de vraies Edge Functions, ni de vrais appareils (installation, notifications push). Les tests qui ont besoin de Playwright ou d'un PostgreSQL de test les attendent hors du dépôt (`PW_DIR`, `CHECK_PG_URL`) ; les scripts de test de base refusent de tourner sans `IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test`.

## Remise à zéro et reprise après incident

[docs/reset-and-rebuild.md](docs/reset-and-rebuild.md) décrit la procédure complète : inventaire en lecture seule avec identité à confirmer, sauvegarde obligatoire, Storage vidé par son API, suppression des comptes et du schéma, reconstruction, Edge Functions, tâches planifiées, recréation d'un administrateur, vérifications, armement de la purge, retour arrière, tableau des incidents courants (aucune notification, dessins non supprimés, parties figées, migration en échec). Le script (`npm run db:reset`) est **inoffensif par défaut** (inventaire seul) et refuse de supprimer sans `--confirm` égal à la référence du projet détectée.

## Sécurité en bref

Comptes anonymes persistants ; tables fermées aux clients (RLS sans politique, aucun privilège), tout passe par des fonctions `SECURITY DEFINER` à `search_path` figé qui lisent `auth.uid()` ; seule l'API publique est exécutable (contrôlé par un test), rien par `anon` ; Storage privé, URL signées de 10 min, dépôt réservé aux joueurs actifs pendant le dessin, chemin strict, 3 fichiers par case et par joueur ; limiteur d'appels ; jetons d'invitation et d'écran de 256 bits, l'écran n'a jamais de commande ; messages de notification : chemins internes uniquement. Détails : [docs/cases-impro.md](docs/cases-impro.md).

## Documentation

- [docs/cases-impro.md](docs/cases-impro.md) : architecture, machine à états, API, règles de secours, sécurité, performances
- [docs/cases-impro-jam-discord.md](docs/cases-impro-jam-discord.md) : animer une jam
- [docs/reset-and-rebuild.md](docs/reset-and-rebuild.md) : remise à zéro, bascule, incidents
- [docs/chantier-f-audit.md](docs/chantier-f-audit.md) et [docs/bilan-chantier-f.md](docs/bilan-chantier-f.md) : audit et bilan avant/après de la simplification radicale
