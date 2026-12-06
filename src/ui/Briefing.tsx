import type { ReactNode } from 'react';
import { ToyButton } from './Toy';
import './briefing.css';

/**
 * Écran de briefing: ce qu'on va dessiner, dans quel contexte, avant d'ouvrir l'éditeur. Un seul bouton principal, jamais de chronomètre
 * ni de passage automatique: le joueur commence quand il est prêt.
 */
export function Briefing({ eyebrow, theme, step, lead, children, cta = 'Je suis prêt !', onReady }: {
  eyebrow?: string;
  /** Thème en grand (lancement d'une partie). */
  theme?: string;
  step: string;
  /** Au-dessus du thème (réplique du Rédacteur, bandeau). */
  lead?: ReactNode;
  children?: ReactNode;
  cta?: string;
  onReady: () => void;
}) {
  return (
    <section className="bf" aria-label={step}>
      {eyebrow && <p className="bf-eyebrow">{eyebrow}</p>}
      {lead}
      {theme && (
        <div className="bf-theme">
          <span className="bf-theme__label">Ton thème</span>
          <strong>{theme}</strong>
        </div>
      )}
      <h2 className="bf-step">{step}</h2>
      {children}
      <div className="bf-cta">
        <ToyButton variant="primary" size="xl" icon="pencil" block onClick={onReady}>{cta}</ToyButton>
      </div>
    </section>
  );
}

/** « Précédemment… »: la dernière case survivante en grand, jamais recadrée (4:3 comme tous les dessins). */
export function BriefingRecap({ label = 'Précédemment…', caption, children }: { label?: string; caption?: string; children: ReactNode }) {
  return (
    <figure className="bf-recap">
      <figcaption className="bf-recap__label">{label}</figcaption>
      <div className="bf-recap__frame">{children}</div>
      {caption && <p className="bf-recap__caption">{caption}</p>}
    </figure>
  );
}
