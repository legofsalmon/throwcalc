import './style.css';
import { App, initialScene } from './ui/app';

const root = document.getElementById('app')!;
initialScene().then((scene) => {
  (window as any).throwcalc = new App(root, scene);
});

// Cache the app after the first visit so it keeps working with no signal on site.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
