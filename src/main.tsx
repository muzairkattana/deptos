import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { FirebaseProvider } from './context/FirebaseContext.tsx';
import { registerGlobalChunkErrorRecovery } from './utils/lazyWithRetry.ts';
import './index.css';

// Automatically recover once if a stale cached HTML tries to import a replaced Vercel chunk
registerGlobalChunkErrorRecovery();

// Register Service Worker for offline shell caching & Android/Chrome PWA installability
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch(() => {
        // Silently ignore in restricted preview contexts
      });
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <FirebaseProvider>
      <App />
    </FirebaseProvider>
  </ErrorBoundary>
);
