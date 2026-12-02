import './style.css';
import { App, initialScene } from './ui/app';
import { notice } from './ui/dom';
import { inject } from '@vercel/analytics';

// Vercel Web Analytics: anonymous page views, no cookies. The script is served by Vercel on the live site.
inject({ mode: import.meta.env.PROD ? 'production' : 'development' });

const root = document.getElementById('app')!;
initialScene().then((scene) => {
  (window as any).throwcalc = new App(root, scene);
});

// Save the whole app for offline use. When a newer version has been downloaded, offer to switch to it.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const sw = navigator.serviceWorker;
  // The first install also changes the controller; only reload for an update.
  let updating = !!sw.controller;
  let reloading = false;
  sw.addEventListener('controllerchange', () => {
    if (!updating || reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    sw.register('./sw.js').then((reg) => {
      const offer = () => {
        if (reg.waiting && sw.controller) {
          notice('A new version of Throw Calc is ready.', 'Reload', () => {
            updating = true;
            reg.waiting?.postMessage('skipWaiting');
          });
        }
      };
      offer();
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        next?.addEventListener('statechange', () => { if (next.state === 'installed') offer(); });
      });
      // A tab left open for days still finds out about new versions.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void reg.update().catch(() => {});
      });
    }).catch(() => {});
  });
}
