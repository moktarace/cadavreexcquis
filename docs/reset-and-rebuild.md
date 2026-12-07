# Remise à zéro et reconstruction (chantier F)

Cette procédure efface **toutes** les données d'un projet Supabase (comptes, profils, parties, dessins, fichiers, abonnements aux notifications, anciennes tâches planifiées) et reconstruit une base neuve de Cases Impro. Elle remplace le basculement du produit précédent (Cadavre Exquis, Survivor, laboratoire).

> **État au moment de la rédaction** : la procédure a été **répétée sur un PostgreSQL de test** (`npm run db:reset-check`, voir plus bas) avec un faux Storage HTTP. Elle n'a **pas** été exécutée sur le projet Supabase réel : aucun accès (chaîne de connexion, clé de service) n'était disponible dans l'environnement de développement. Le basculement en production reste donc **à faire** par une personne qui a ces accès, en suivant les étapes ci-dessous.

## Ce qui est conservé, ce qui disparaît

| Conservé | Supprimé |
| --- | --- |
| Le projet Supabase (référence, URL), le dépôt GitHub, l'URL GitHub Pages `https://moktarace.github.io/cadavreexcquis/`, le chemin de déploiement, les identifiants techniques de la PWA (`id`, `start_url`, `scope`) | Tous les comptes (`auth.users`, sessions, identités), tout le schéma `public`, tous les buckets Storage et leurs fichiers, les tâches `pg_cron` (`cl-*`, `impro-*`) |
| Les extensions (`pg_cron`, `pg_net`, `pgcrypto`), les réglages d'authentification, les Edge Functions déjà déployées (à redéployer) | Les abonnements push (les appareils devront se réabonner) |

Aucune récupération n'est possible après l'étape 4 sans la sauvegarde de l'étape 3 (et les fichiers du Storage ne sont **pas** dans cette sauvegarde : les dessins sont éphémères par conception).

## Garde-fous du script

`scripts/reset-db.mjs` (aucun secret n'est jamais affiché ni écrit ; il ne lit pas `.env.local`, tout vient du shell) :

- **inventaire d'abord** (par défaut, lecture seule) : identité de la base, nombre de comptes, tables non vides, buckets et fichiers, tâches planifiées ;
- **identité à confirmer** : `--confirm` doit être égal à la référence du projet détectée dans la chaîne de connexion (`db.<ref>.supabase.co` ou utilisateur `postgres.<ref>`). Une base qui n'est pas un projet Supabase a l'identité `local:hôte:port/base` ;
- **`RESET_EXPECT`** (facultatif, recommandé) : la référence que **tu** attends ; si elle diffère de l'identité détectée, refus ;
- **sauvegarde obligatoire** pour un projet Supabase (`--backup-file`, fichier créé par `pg_dump`, de moins de 24 h) ;
- **Storage vidé par son API** (`emptyBucket` puis `deleteBucket`, clé de service), jamais par SQL (qui laisserait des fichiers orphelins) ; l'URL de l'API doit être exactement `https://<ref>.supabase.co`, la même référence que la base ;
- le Storage doit être vide **avant** la moindre suppression en base ; la suppression en base est transactionnelle ;
- la reconstruction est **rejouable** : si une migration échoue, le script s'arrête avec la consigne de relancer la même commande.

## Étapes

### 0. Préparer

- Récupérer **dans le tableau de bord Supabase** (jamais dans le dépôt) : la chaîne de connexion Postgres (Project Settings > Database), la clé `service_role` (Project Settings > API), la référence du projet.
- Vérifier : Authentication > Sign In / Providers > **Anonymous sign-ins activés** ; Database > Extensions : `pg_cron` et `pg_net` activés.
- Poser un repère de retour : `git tag pre-chantier-f e572dbd` (dernier commit de l'ancien produit).
- Choisir un créneau : entre l'étape 4 et le déploiement du nouveau front (étape 6), l'ancien front ne fonctionne plus.

### 1. Inventaire (lecture seule)

```sh
export RESET_DB_URL='postgresql://postgres:<mot-de-passe>@db.<ref>.supabase.co:5432/postgres'
npm run db:reset -- inventory
```

Lire l'identité affichée (`IDENTITÉ À CONFIRMER: <ref>`), le nombre de comptes, les tables, les buckets. **Si ce n'est pas le projet attendu, s'arrêter.**

### 2. Annoncer

Prévenir les joueurs : les parties en cours et tous les dessins seront supprimés, et les appareils devront se réabonner aux notifications.

### 3. Sauvegarde temporaire

```sh
mkdir -p backups && pg_dump -Fc "$RESET_DB_URL" -f backups/avant-chantier-f.dump
ls -l backups/avant-chantier-f.dump        # taille non nulle
```

`backups/` et `*.dump` sont ignorés par git. Conserver le fichier hors dépôt le temps de la vérification, puis le détruire (il contient des données de joueurs).

### 4. Remise à zéro (destructif)

```sh
export RESET_SUPABASE_URL='https://<ref>.supabase.co'
export RESET_SERVICE_KEY='<clé service_role>'      # ne jamais la mettre dans un fichier versionné
export RESET_EXPECT='<ref>'                         # la référence que tu attends
npm run db:reset -- execute --confirm '<ref>' --backup-file backups/avant-chantier-f.dump
```

Le script affiche l'inventaire, vide puis supprime chaque bucket par l'API, supprime comptes et schéma, applique les 10 migrations, charge la banque de thèmes (`supabase/seed.sql`) et affiche l'état final (16 tables dont `_app_migrations`, un seul bucket privé `impro`, aucune tâche planifiée, 0 compte).

En cas d'échec en cours de route : lire l'erreur, corriger la cause, **relancer la même commande** (elle repart d'une base vide).

### 5. Edge Functions, secrets, tâches planifiées

```sh
npm run push:setup                       # génère les clés VAPID et DISPATCH_SECRET dans .env.local (ignoré par git)
npx supabase login && npx supabase link --project-ref <ref>
npx supabase secrets set --env-file supabase/.env.functions
npx supabase functions deploy dispatch --no-verify-jwt
npx supabase functions deploy purge --no-verify-jwt
```

Dans l'éditeur SQL du tableau de bord, exécuter le contenu de `supabase/schedule.local.sql` (généré par `push:setup`, **ignoré par git** : il contient le secret) :

```sql
select public.schedule_jobs('https://<ref>.supabase.co/functions/v1', '<DISPATCH_SECRET>');
```

Cinq tâches sont créées : `impro-advance`, `impro-lifecycle`, `impro-orphans`, `impro-storage`, `impro-dispatch`. Vérifier : `select jobname, schedule from cron.job order by 1;`.

Si les clés VAPID changent, mettre à jour la variable de dépôt GitHub `VITE_VAPID_PUBLIC_KEY` (le front est reconstruit avec).

### 6. Déployer le nouveau front

Fusionner dans `main` (le workflow `.github/workflows/deploy.yml` construit avec `VITE_BASE=/<nom du dépôt>/` et publie sur GitHub Pages ; l'URL ne change pas). Les variables `VITE_SUPABASE_URL` et `VITE_SUPABASE_PUBLISHABLE_KEY` du dépôt n'ont pas à changer (même projet).

Les appareils qui ont l'ancienne PWA installée récupèrent le nouveau service worker à leur prochaine ouverture (et toutes les heures, ou au retour au premier plan) puis se rechargent. Leur ancienne session (compte supprimé) est détectée : l'application ouvre un nouveau compte anonyme et un nouveau profil, sans page blanche ni boucle.

### 7. Créer l'administrateur

1. Ouvrir l'application, aller dans Réglages, copier l'**identifiant du compte**.
2. Dans l'éditeur SQL : `select public.grant_admin('<uuid>');`
3. Recharger Réglages : le bouton « Administration » apparaît (banque de thèmes, maintenance).

### 8. Vérifier

- [ ] `select count(*) from public.themes;` ≈ 212 ; `select count(*) from auth.users;` = comptes créés depuis la réinitialisation seulement.
- [ ] `select id, public from storage.buckets;` → `impro | false` uniquement.
- [ ] `select jobname from cron.job;` → les 5 tâches `impro-*`.
- [ ] Parcours réel : deux ou trois appareils, une partie asynchrone courte (4 cases) et une salle live ; un dessin, un vote, la fin de partie, l'export de la BD.
- [ ] Notifications : activer sur un appareil installé, vérifier la réception au début d'une partie ; `select * from public.notifications order by created_at desc limit 5;`.
- [ ] Administration : l'écran Maintenance affiche « NON armée ».
- [ ] Ancien lien d'invitation : message « n'est plus valable » (pas de page blanche).

### 9. Armer la suppression automatique

Seulement quand tout est vérifié : `select public.enable_expiry_purge(true);` (l'écran Maintenance indique « Armée »). Tant qu'elle n'est pas armée, rien n'est supprimé 48 h après la fin des parties.

### 10. Nettoyer

Détruire `backups/avant-chantier-f.dump` après la période de vérification ; ne laisser aucune clé dans l'historique du shell (`unset RESET_SERVICE_KEY RESET_DB_URL`).

## Retour arrière

- **Avant l'étape 4** : rien n'a changé.
- **Après l'étape 4** : restaurer la sauvegarde (`pg_restore --clean --if-exists --no-owner -d "$RESET_DB_URL" backups/avant-chantier-f.dump`, après avoir recréé les buckets), puis redéployer l'ancien front (`git revert` du merge, ou redéployer le tag `pre-chantier-f`). Les fichiers du Storage ne reviennent pas.

## Reprise après incident

| Symptôme | Cause probable | Action |
| --- | --- | --- |
| Écran « Hors connexion » ou erreurs serveur après la remise à zéro | ancien front en cache | recharger deux fois ; le service worker se met à jour seul |
| « Session expirée » en boucle | impossible (une reprise, puis erreur claire) | vider les données du site ; vérifier que les connexions anonymes sont activées |
| Aucune notification | VAPID non déployés, `impro-dispatch` absente, appareil non réabonné | `npx supabase secrets list`, `select * from cron.job`, réactiver dans Réglages |
| Dessins non supprimés 48 h après | purge non armée, `impro-storage` absente, Edge `purge` en erreur | écran Maintenance ; `select enable_expiry_purge(true)` ; « Supprimer les fichiers maintenant » |
| Fichiers en erreur | Storage indisponible ou droits | écran Maintenance (compteur) ; `select * from storage_deletions where last_error is not null` ; reprise automatique (10 essais) |
| Parties asynchrones figées | `impro-advance` absente | `select public.schedule_jobs(...)` (idempotent) |
| Migration en échec pendant la reconstruction | erreur SQL | corriger, relancer **la même commande** `execute` |

## Répétition réalisée (ce qui est démontré, et ce qui ne l'est pas)

`npm run db:reset-check` (PostgreSQL de test réel, jetable) fabrique une base héritée avec les 22 anciennes migrations (53 tables, 3 comptes, fichiers dans 4 buckets, 8 tâches, une purge armée), puis vérifie : l'inventaire ne modifie rien et n'affiche aucun secret ; refus sans `--confirm`, avec une mauvaise identité, avec `RESET_EXPECT` différent ; reset réel (Storage vidé par un faux serveur HTTP, schéma exact de 16 tables, aucun reste, un bucket privé, purge désarmée, graine chargée) ; privilèges de la base neuve ; **première partie complète** (3 joueurs, 2 cases, thème de la banque) ; création de l'administrateur ; planification ; ancien jeton refusé proprement ; reset **rejouable** ; reprise après une migration défaillante.

Non démontré (nécessite le vrai projet) : le comportement du vrai Storage et de GoTrue lors de la suppression, les privilèges par défaut réels de Supabase (simulés dans le harnais), `pg_dump` et la restauration, les Edge Functions déployées, `pg_cron`/`pg_net` réels, l'installation et les notifications sur de vrais appareils.
