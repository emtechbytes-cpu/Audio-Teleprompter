import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import TestPage from './TestPage';

// The playback test page lives at its own /debug address (Prompt 3 keeps it
// there). The ?page=*** form also works when a build is served without
// history fallback.
const path = window.location.pathname.replace(/\/+$/, '');
const isTestPage =
  path === '/debug' ||
  new URLSearchParams(window.location.search).get('page') === 'debug';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isTestPage ? <TestPage /> : <App />}</StrictMode>,
);