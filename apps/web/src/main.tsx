import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { RootRecovery, ScreenBoundary } from './recovery.js';
import { App } from './app.js';
import { AppearanceProvider } from './appearance/provider.js';
import { LocaleProvider } from './i18n/provider.js';
import { NavigationGuardProvider } from './routes/navigation-guard.js';
import './styles/base.css';

/**
 * No service worker is registered. Nothing in this release needs an offline shell, and
 * a dormant registration would come with a cache policy nobody owns yet.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The server is the source of truth for a financial surface; a failed read is
      // reported rather than retried behind the person's back.
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 0,
      gcTime: 60_000,
    },
    mutations: { retry: false },
  },
});

const container = document.querySelector('#root');
if (container === null) {
  throw new Error('the application shell has no mount point');
}

// The data router supplies transition blocking for unresolved management writes.
// Providers retain their lifetime across the existing App route tree.
const router = createBrowserRouter([
  {
    path: '*',
    errorElement: <RootRecovery />,
    element: (
      <AppearanceProvider>
        <LocaleProvider>
          <ScreenBoundary>
            <NavigationGuardProvider>
              <App />
            </NavigationGuardProvider>
          </ScreenBoundary>
        </LocaleProvider>
      </AppearanceProvider>
    ),
  },
]);
createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
