/** File helpers: downloads, uploads, plot import (images and PDFs), autosave. */

export function download(filename: string, data: string | Blob, mime = 'application/json') {
  const blob = typeof data === 'string' ? new Blob([data], { type: mime }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export interface PlotImage {
  dataUrl: string;
  width: number;
  height: number;
  pages: number;
}

const MAX_SIDE = 3072;

/** Turn an uploaded image or PDF page into a JPEG data URL no larger than MAX_SIDE. */
export async function loadPlotFile(file: File, page = 1): Promise<PlotImage> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  let pages = 1;
  if (isPdf) {
    const pdfjs = await import('pdfjs-dist');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    const doc = await task.promise;
    pages = doc.numPages;
    const pg = await doc.getPage(Math.min(Math.max(1, page), pages));
    const base = pg.getViewport({ scale: 1 });
    const viewport = pg.getViewport({ scale: MAX_SIDE / Math.max(base.width, base.height) });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pg.render({ canvasContext: ctx, viewport, canvas } as any).promise;
    await task.destroy();
  } else {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    canvas.width = Math.max(1, Math.round(bmp.width * k));
    canvas.height = Math.max(1, Math.round(bmp.height * k));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
  }
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), width: canvas.width, height: canvas.height, pages };
}

/** Shrink a picture for a projector to show. Kept small so it can be saved with the layout. */
export async function loadProjectorImage(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * k));
  canvas.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

// ── Autosave (IndexedDB, because layouts with plots outgrow localStorage) ──

const DB = 'throwcalc', STORE = 'kv', KEY = 'autosave';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAutosave(json: string): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(json, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    /* private browsing etc. — autosave is best-effort */
  }
}

export async function loadAutosave(): Promise<string | null> {
  try {
    const db = await open();
    const value = await new Promise<string | null>((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return value;
  } catch {
    return null;
  }
}

// ── Small key/value helpers on the same database (used for imported 3D files) ──

async function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await open();
    const value = await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return value;
  } catch {
    return null;
  }
}

export const idbGet = (key: string): Promise<unknown> => withStore('readonly', (s) => s.get(key));
export const idbPut = async (key: string, value: unknown): Promise<boolean> => (await withStore('readwrite', (s) => s.put(value, key))) !== null;
export const idbDelete = async (key: string): Promise<void> => { await withStore('readwrite', (s) => s.delete(key)); };
export const idbKeys = async (): Promise<string[]> => ((await withStore('readonly', (s) => s.getAllKeys())) ?? []).filter((k): k is string => typeof k === 'string');
