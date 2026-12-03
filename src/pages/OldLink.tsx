import { hrefOf } from '../app/router';
import { ToyButton, ToyCard } from '../ui';
import { PageFrame } from '../ui/Page';

/**
 * Lien d'une ancienne version (Cadavre Exquis, Survivor): jamais une page blanche. Ces jeux n'existent plus et leurs
 * données ont été supprimées; l'application est désormais uniquement Cases Impro.
 */
export function OldLinkPage({ kind }: { kind: 'invite' | 'other' }) {
  return (
    <PageFrame title="Cases Impro" subtitle="Dessiner. Voter. Recommencer." tone="lavender">
      <ToyCard tone="yellow" title={kind === 'invite' ? 'Cette invitation n’est plus valable' : 'Ce lien vient d’une ancienne version'} icon="alert">
        <p className="plain-text">
          {kind === 'invite'
            ? 'Elle date d’une ancienne version de l’application (mode Survivor), qui a été supprimée. Demande un nouveau lien d’invitation à la personne qui t’a invité, ou lance une partie toi-même.'
            : 'Cadavre Exquis et Survivor n’existent plus : l’application s’appelle maintenant Cases Impro, un seul jeu qui se joue de deux façons, chacun à son rythme ou tous ensemble en direct. Les anciens dessins ont été supprimés.'}
        </p>
        <div className="row-buttons">
          <ToyButton variant="primary" icon="play" href={hrefOf({ name: 'home' })}>Ouvrir Cases Impro</ToyButton>
        </div>
      </ToyCard>
    </PageFrame>
  );
}
