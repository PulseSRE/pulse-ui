import { Suspense, lazy, useEffect, useMemo } from 'react';
import { useFleetStore } from './store/fleetStore';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Shell } from './components/Shell';
import PulseView from './views/PulseView';

import { LoadingFallback } from './components/LoadingFallback';
import NotFoundView from './views/NotFoundView';
import { SHELL_ROUTES, STANDALONE_ROUTES } from './engine/routeTable';
import { resourceRoutes, domainRoutes } from './routes';

const CustomView = lazy(() => import('./views/CustomView'));
const ClaimView = lazy(() => import('./views/ClaimView'));
const PreviewView = lazy(() => import('./views/PreviewView'));

function createQueryClient(clusterId: string) {
  return new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 30_000,
      meta: { clusterId },
    },
  },
  });
}

function DefaultRedirect() {
  return <Navigate to="/pulse" replace />;
}

export default function OpenshiftPulseApp() {
  const activeClusterId = useFleetStore((s) => s.activeClusterId);
  // Domain/detail queries historically omit cluster IDs. Separate cache and
  // view lifetimes ensure neither cached objects nor pending dialogs cross a
  // switch, including identical resource paths on different clusters.
  const queryClient = useMemo(() => createQueryClient(activeClusterId), [activeClusterId]);
  useEffect(() => () => { queryClient.clear(); }, [queryClient]);
  return (
    <QueryClientProvider key={activeClusterId} client={queryClient}>
      <BrowserRouter>
        <Routes>
          {/* A draft dashboard for the render service: no shell, nothing saved */}
          <Route path={STANDALONE_ROUTES.preview} element={<Suspense fallback={<LoadingFallback />}><PreviewView /></Suspense>} />
          <Route path="/" element={<Shell />}>
            {/* Home */}
            <Route index element={<DefaultRedirect />} />
            <Route path={SHELL_ROUTES.pulse} element={<PulseView />} />

            {/* Resource routes (list, detail, yaml, logs, metrics, create, deps, investigate) */}
            {resourceRoutes()}

            {/* Custom views */}
            <Route path={SHELL_ROUTES.customView} element={<Suspense fallback={<LoadingFallback />}><CustomView /></Suspense>} />
            <Route path={SHELL_ROUTES.share} element={<Suspense fallback={<LoadingFallback />}><ClaimView /></Suspense>} />

            {/* Domain views (workloads, networking, compute, storage, etc.) */}
            {domainRoutes()}

            {/* Unknown paths: say so instead of silently redirecting */}
            <Route path="*" element={<NotFoundView />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
