import { useState } from 'react';
import { ToyButton, ToyDialog } from '../ui';
import { PageNav } from '../ui/LongProgress';
import { isCompact, pageSlice } from './long';
import { ProposalCard, useImproImages } from './parts';
import type { SignedImages } from './images';
import type { ImproProposal, ImproView } from './types';

/** Les tours déjà tranchés: la case retenue en tête, les autres propositions à part (consultables sans encombrer la partie). */
export function roundsOf(view: Pick<ImproView, 'proposals' | 'cases'>): { position: number; winner: ImproProposal | null; others: ImproProposal[] }[] {
  const positions = [...new Set(view.cases.map((c) => c.position))].sort((a, b) => a - b);
  return positions.map((position) => {
    const list = view.proposals.filter((p) => p.position === position && p.label);
    return { position, winner: list.find((p) => p.selected) ?? null, others: list.filter((p) => !p.selected) };
  });
}

type Round = ReturnType<typeof roundsOf>[number];

function RoundsList({ rounds, images }: { rounds: Round[]; images: SignedImages }) {
  return (
    <div className="imp-rounds">
      {rounds.map((r) => (
        <section key={r.position} aria-label={`Case ${r.position}`}>
          <h3 className="imp-title">Case {r.position}</h3>
          {r.winner && <div className="imp-rounds__winner"><ProposalCard p={r.winner} images={images} /></div>}
          {r.others.length > 0 && (
            <details>
              <summary>Les {r.others.length} autres propositions</summary>
              <div className="imp-grid">{r.others.map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}

/** Formats longs: les tours par groupes de 16, les images de la page affichée seulement. */
function PagedRounds({ rounds }: { rounds: Round[] }) {
  const [page, setPage] = useState(() => Math.floor((rounds.length - 1) / 16));
  const { from, to } = pageSlice(page, rounds.length);
  const slice = rounds.slice(from, to);
  const images = useImproImages(slice.flatMap((r) => [r.winner, ...r.others]).filter((p): p is ImproProposal => !!p).map((p) => p.image_path));
  return (
    <>
      <PageNav page={page} total={rounds.length} onPage={setPage} />
      <RoundsList rounds={slice} images={images} />
    </>
  );
}

export function RoundsButton({ view, images }: { view: ImproView; images: SignedImages }) {
  const [open, setOpen] = useState(false);
  const rounds = roundsOf(view);
  if (!rounds.length) return null;
  return (
    <>
      <ToyButton variant="soft" size="s" icon="pages" onClick={() => setOpen(true)}>Toutes les propositions déjà révélées</ToyButton>
      <ToyDialog open={open} title="Propositions déjà révélées" onClose={() => setOpen(false)} actions={<ToyButton variant="primary" onClick={() => setOpen(false)}>Fermer</ToyButton>}>
        {isCompact(view.total_cases) ? open && <PagedRounds rounds={rounds} /> : <RoundsList rounds={rounds} images={images} />}
      </ToyDialog>
    </>
  );
}
