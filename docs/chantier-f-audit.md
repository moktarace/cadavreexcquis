# Chantier F — audit initial (F1)

Référence : commit `e572dbd` (fin du chantier E). Mesures « avant » : voir le tableau comparatif du README (`docs/bilan-chantier-f.md`).

## Ce que Cases Impro utilisait de l'ancien produit

### Côté client

| Dépendance | Décision |
| --- | --- |
| `survivor/multi/images.tsx` (cache d'URL signées, `CaseImage`) | déplacé dans `src/impro/images.tsx` (+ test) |
| `survivor/survivor.css` (`sv-notice`, `sv-lead`, `sv-lab-title`, `sv-thumb`, `sv-img`) | seules ces règles sont reprises dans `impro.css`, renommées `imp-*` |
| `pages/shared.tsx` (`PageFrame`, `useAsync`…) | `src/ui/Page.tsx` sans dépendance au jeu classique |
| `backend/api.ts` (`ensureSession`, pseudonyme, `ApiError`, `explain`) | à extraire dans un module minimal (F2) ; le reste (cartes, tampons, récompenses, signalements…) disparaît |
| `app/router.ts` | réécrit (F3) |
| `editor/*` | conservé, débarrassé de l'encre, des tampons et des paramètres Survivor (F2) |
| `push/*` | conservé et simplifié (une seule préférence « parties ») |

### Côté SQL (migrations 0019–0022)

Objets hérités dont l'engin Impro dépend : `profiles`, `themes`, `survivor_hit` (limiteur d'appels), `forbid_update`, `notifications`, `push_subscriptions`, `enqueue_notification`, `claim_due_notifications`, `release_notification`, `in_quiet_hours`, `storage_deletions` (+ `claim/complete/fail`), `purge_state`, `purge_log`, `enable_expiry_purge`, `is_admin`, plus `cron` pour la planification. Aucun objet du jeu classique (cartes, contributions, `weekly_games`, récompenses, tampons) ni de Survivor (parties, encre, boutique, arbitre) n'est nécessaire.

## Décisions de périmètre

- **Éditeur** : conservés crayon, gomme, palette de 6 couleurs, annuler/rétablir, pot de peinture, sélection/déplacement, Mimo, texte libre, décor (menu Outils), tactile/Apple Pencil. Ils existaient déjà dans l'éditeur Impro et ne sont ni des tampons ni de l'encre ; aucun outil n'est ajouté. Le moteur de manipulation d'objets (`editor/mimo/gesture.ts`) reste, car Mimo, texte et décor en dépendent.
- **Supprimés** : tampons, encre, paramètres Survivor, brouillons, récompenses, succès, laboratoire, Cadavre Exquis classique, Survivor.
- **Administration** : la modération de dessins publics, les signalements et le nettoyage de contributions n'ont plus d'objet (les dessins sont privés à une partie et supprimés automatiquement). Restent : banque de thèmes (consulter, ajouter, corriger, retirer, importer) et état de la maintenance (purge, file de suppression, journal).
- **Thèmes** : le calendrier hebdomadaire disparaît ; un thème est tiré au hasard dans la banque active.
- **Notifications** : seul le type « parties » subsiste (début, à toi de dessiner/voter, résultat, fin, expiration proche) ; plus de « nouveau thème hebdomadaire ».
