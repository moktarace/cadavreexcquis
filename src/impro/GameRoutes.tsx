import { useEffect } from 'react';
import type { Route } from '../app/router';
import { DisplayScreen } from './Display';
import { HostScreen } from './Host';
import { JoinScreen } from './Join';
import { PlayerScreen } from './Player';

type GameRoute = Extract<Route, { name: 'join' | 'game' | 'host' | 'display' }>;

/** Les écrans d'une partie: invitation, joueur (dessin, vote, résultats), régie de l'animateur, écran de diffusion. */
export default function GameRoutes({ route }: { route: GameRoute }) {
  useEffect(() => {
    const before = document.title;
    document.title = route.name === 'display' ? 'Cases Impro · Écran' : 'Cases Impro';
    return () => {
      document.title = before;
    };
  }, [route.name]);

  if (route.name === 'display') return <DisplayScreen token={route.token} />;
  return (
    <div className="app-shell imp-shell">
      <main>
        {route.name === 'join' && <JoinScreen token={route.token} />}
        {route.name === 'game' && <PlayerScreen key={route.id} id={route.id} />}
        {route.name === 'host' && <HostScreen id={route.id} />}
      </main>
    </div>
  );
}
