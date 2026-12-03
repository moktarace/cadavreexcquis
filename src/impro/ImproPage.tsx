import { useEffect } from 'react';
import '../survivor/survivor.css';
import './impro.css';
import type { ImproScreen } from '../app/router';
import { DisplayScreen } from './Display';
import { HomeScreen } from './Home';
import { HostScreen } from './Host';
import { JoinScreen } from './Join';
import { PlayerScreen } from './Player';

/** Cases Impro (laboratoire, `#/lab/cases-impro`): hors navigation, hors fournisseurs du jeu classique. */
export default function ImproPage({ screen, arg }: { screen: ImproScreen; arg: string | null }) {
  useEffect(() => {
    const before = document.title;
    document.title = screen === 'display' ? 'Cases Impro · Écran' : 'Cases Impro';
    return () => {
      document.title = before;
    };
  }, [screen]);

  if (screen === 'display' && arg) return <DisplayScreen token={arg} />;
  const body = (() => {
    if (screen === 'join' && arg) return <JoinScreen token={arg} />;
    if (screen === 'game' && arg) return <PlayerScreen id={arg} />;
    if (screen === 'host' && arg) return <HostScreen id={arg} />;
    return <HomeScreen />;
  })();
  return (
    <div className="app-shell imp-shell">
      <main>{body}</main>
    </div>
  );
}
