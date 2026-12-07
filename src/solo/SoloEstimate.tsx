import { DurationEstimate } from '../ui/DurationEstimate';
import { isLongFormat } from '../impro/long';
import { SOLO_ESTIMATE, soloEstimate } from './estimate';

const minutes = (s: number) => s / 60;

/** Paramètres du Solo: cases finales, dessins, pile ou face, Jokers et durée estimée (mise à jour dès que le nombre de cases change). */
export function SoloEstimate({ cases }: { cases: number }) {
  const e = soloEstimate(cases);
  const long = isLongFormat(e.cases);
  return (
    <DurationEstimate
      lowSeconds={e.lowSeconds}
      highSeconds={e.highSeconds}
      long={long}
      note={`Estimation : ${minutes(SOLO_ESTIMATE.drawLowSeconds)} à ${minutes(SOLO_ESTIMATE.drawHighSeconds)} min par dessin, ${SOLO_ESTIMATE.flipSeconds} s par pile ou face. Ce n’est pas une limite : le Solo n’a aucun chronomètre.`}
    >
      <ul className="de__facts" data-testid="solo-facts">
        <li>{e.cases} cases</li>
        <li>{e.drawings} dessins</li>
        <li>{e.flips} pile ou face</li>
        <li>{e.jokers ? `${e.jokers} Joker${e.jokers > 1 ? 's' : ''}` : 'aucun Joker'}</li>
      </ul>
      {long && <p className="de__note" data-testid="solo-unsaved">Ta partie Solo n’est pas sauvegardée si tu fermes l’application.</p>}
    </DurationEstimate>
  );
}
