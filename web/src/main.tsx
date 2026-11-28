import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from './i18n-context.js';
import { UiModeProvider } from './ui-mode-context.js';
// Self-hosted Inter (OFL-licensed, no CDN) — the reference design's typeface.
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import './styles/index.css';

const App = lazy(() => import('./App.js'));
const AcceptInvitePage = lazy(() =>
  import('./pages/EntryPage.js').then((m) => ({ default: m.AcceptInvitePage })),
);
const PublicSharePage = lazy(() =>
  import('./pages/PublicSharePage.js').then((m) => ({ default: m.PublicSharePage })),
);

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found');

// Roadmap Phase 3 & 4: one-time invite/reset URL and public file share links
// are top-level routes that render for anonymous visitors with no session.
const isAcceptRoute = window.location.pathname === '/accept-invite';
const isPublicShareRoute =
  window.location.pathname.startsWith('/s/') && !window.location.pathname.startsWith('/s/d/');

createRoot(container).render(
  <StrictMode>
    <I18nProvider>
      <UiModeProvider>
        <Suspense fallback={<div className="auth-card">Loading…</div>}>
          {isAcceptRoute ? (
            <AcceptInvitePage
              onDone={() => {
                window.history.replaceState({}, '', '/');
                window.location.assign('/');
              }}
            />
          ) : isPublicShareRoute ? (
            <PublicSharePage />
          ) : (
            <App />
          )}
        </Suspense>
      </UiModeProvider>
    </I18nProvider>
  </StrictMode>,
);
