import { Suspense, lazy, useEffect } from 'react';
import { hrefOf, useRoute, type Route } from './app/router';
import { useOnline } from './app/hooks';
import { ensureSession } from './backend/api';
import { GamesProvider, useGames } from './impro/useGames';
import { AdminPage } from './pages/Admin';
import { OldLinkPage } from './pages/OldLink';
import { SettingsPage } from './pages/Settings';
import { Dock, type DockItem } from './ui';
import { GamesScreen } from './impro/Games';
import { PlayScreen } from './impro/Play';
import { syncSubscription } from './push/client';

// Les écrans d'une partie (éditeur, régie, écran de diffusion) sont chargés à part: l'accueil reste léger.
const GameRoutes = lazy(() => import('./impro/GameRoutes'));
// Le Solo n'utilise ni compte ni serveur: son écran est hors des fournisseurs qui interrogent Supabase.
const SoloRoute = lazy(() => import('./solo/SoloScreen'));

type GameRoute = Extract<Route, { name: 'join' | 'game' | 'host' | 'display' }>;
const isGameRoute = (r: Route): r is GameRoute => r.name === 'join' || r.name === 'game' || r.name === 'host' || r.name === 'display';

/** Trois entrées: Jouer (au centre, l'action principale), Mes parties, Réglages. */
function Navigation({ route }: { route: Route }) {
  const { hasTodo } = useGames();
  const items: DockItem[] = [
    { id: 'games', label: 'Mes parties', icon: 'archive', href: hrefOf({ name: 'games' }), active: route.name === 'games', badge: hasTodo },
    { id: 'settings', label: 'Réglages', icon: 'gear', href: hrefOf({ name: 'settings' }), active: route.name === 'settings' || route.name === 'admin' },
  ];
  const play: DockItem = { id: 'play', label: 'Jouer', icon: 'pencil', href: hrefOf({ name: 'home' }), active: route.name === 'home' || route.name === 'old' };
  return <Dock items={items} center={play} />;
}

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <PlayScreen />;
    case 'games':
      return <GamesScreen />;
    case 'settings':
      return <SettingsPage />;
    case 'admin':
      return <AdminPage />;
    case 'old':
      return <OldLinkPage kind={route.kind} />;
    default:
      return null;
  }
}

function Screens({ route }: { route: Route }) {
  const online = useOnline();
  return (
    <GamesProvider>
      <div className="app-shell">
        {!online && <p className="offline-banner" role="status">Hors connexion : le Solo reste jouable. Le Multi asynchrone et le Live reprendront au retour du réseau.</p>}
        <main>
          <Page route={route} />
        </main>
        <Navigation route={route} />
      </div>
    </GamesProvider>
  );
}

export function App() {
  const route = useRoute();
  // Garde l'abonnement aux notifications aligné quand le navigateur l'a renouvelé.
  const solo = route.name === 'solo';
  useEffect(() => {
    if (solo) return;
    ensureSession().then((me) => syncSubscription(me.userId), () => undefined);
  }, [solo]);
  useEffect(() => {
    document.title = 'Cases Impro';
  }, [route.name]);
  if (route.name === 'solo') {
    return (
      <Suspense fallback={null}>
        <SoloRoute cases={route.cases} />
      </Suspense>
    );
  }
  if (isGameRoute(route)) {
    return (
      <Suspense fallback={null}>
        <GameRoutes route={route} />
      </Suspense>
    );
  }
  return <Screens route={route} />;
}
