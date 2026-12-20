/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './index.css';
import { BrowserRouter } from './router.tsx';
import { App } from './App.tsx';
import { ErrorBoundary } from './error-screen.tsx';
import { install } from './install-guide.ts';
import { followDeviceBar, paintBar } from './bar-colour.ts';
import { forgetWhenLeft } from './log-out.ts';

install.listen(window);
forgetWhenLeft(window); // Back must never show a page from before a log out
paintBar(document, document.documentElement.dataset.theme); // the saved choice, applied by theme.js
followDeviceBar(document, matchMedia('(prefers-color-scheme: dark)'));

const root = createRoot(document.getElementById('root')!);
const draw = () => root.render(
  <StrictMode><BrowserRouter><ErrorBoundary><App /></ErrorBoundary></BrowserRouter></StrictMode>,
);
// Words shared from another app (web/public/sw.js) are picked up before anything is drawn, so every screen can read them.
if (new URLSearchParams(location.search).get('from') === 'share') import('./share-slot.ts').then((m) => { void m.pickUp(); }).catch(() => {}).finally(draw);
else draw();

// Lets the installed app open without a connection (web/public/sw.js). Only in real builds: during
// development it would keep old files around. Browsers allow it only over HTTPS or on localhost.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
