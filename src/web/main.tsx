// Démarrage de l'interface : thème, routes, service worker (hors-ligne).

import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './app.css';
// Chargé dès le démarrage : le navigateur annonce très tôt que l'application est installable.
import './install.ts';

import { Center, createTheme, Loader, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { lazy, StrictMode, Suspense } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { registerSW } from 'virtual:pwa-register';

import { Layout } from './components/Layout.tsx';
import { ForgotPage, LoginPage, RegisterPage, ResetPage } from './pages/Auth.tsx';
import { Home } from './pages/Home.tsx';
import { LocationPage } from './pages/Location.tsx';
import { ScanPage } from './pages/Scan.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { SyncPage } from './pages/Sync.tsx';
import { ToolPage } from './pages/Tool.tsx';
import { AuthProvider, useAuth } from './state/auth.tsx';
import { SyncProvider } from './state/sync.tsx';

// L'administration (calendrier compris) n'est chargée que pour ceux qui l'ouvrent.
const AdminApp = lazy(() => import('./admin/AdminApp.tsx'));

const theme = createTheme({
  primaryColor: 'blue',
  defaultRadius: 'md',
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
});

function FullLoader() {
  return (
    <Center h="100dvh">
      <Loader />
    </Center>
  );
}

function RequireAuth() {
  const { me } = useAuth();
  const location = useLocation();
  // On retient la page demandée : un QR scanné sans être connecté mène à la bonne fiche après connexion.
  if (!me) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  return (
    <SyncProvider userId={me.id}>
      <Outlet />
    </SyncProvider>
  );
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const location = useLocation();
  if (me) {
    const from = (location.state as { from?: unknown } | null)?.from;
    const target = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') ? from : '/';
    return <Navigate to={target} replace />;
  }
  return children;
}

function App() {
  const { ready } = useAuth();
  if (!ready) return <FullLoader />;
  return (
    <Routes>
      <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
      <Route path="/register" element={<GuestOnly><RegisterPage /></GuestOnly>} />
      <Route path="/forgot" element={<GuestOnly><ForgotPage /></GuestOnly>} />
      <Route path="/reset/:token" element={<ResetPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="scan" element={<ScanPage />} />
          <Route path="t/:code" element={<ToolPage />} />
          <Route path="l/:code" element={<LocationPage />} />
          <Route path="sync" element={<SyncPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route
          path="admin/*"
          element={
            <Suspense fallback={<FullLoader />}>
              <AdminApp />
            </Suspense>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

if (import.meta.env.PROD) registerSW({ immediate: true });

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <Notifications position="top-center" limit={3} />
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </MantineProvider>
  </StrictMode>,
);
