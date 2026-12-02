// Short share links. POST stores a layout and returns a short id; GET ?id= returns it.
// Layouts are kept in a private Vercel Blob store and are only readable through this route.
import { createHash } from 'node:crypto';
import { get, put } from '@vercel/blob';

const MAX_BYTES = 256 * 1024;
const ID = /^[0-9A-Za-z]{8}$/;
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** The id is taken from the content, so sharing the same layout twice gives the same link. */
function idFor(text) {
  let n = BigInt('0x' + createHash('sha256').update(text).digest('hex').slice(0, 16));
  let id = '';
  for (let i = 0; i < 8; i++) { id += ALPHABET[Number(n % 62n)]; n /= 62n; }
  return id;
}

async function readBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return JSON.stringify(req.body);
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BYTES) throw new Error('too big');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const id = String(req.query?.id ?? '');
      if (!ID.test(id)) return res.status(400).json({ error: 'Bad link.' });
      const blob = await get(`s/${id}.json`, { access: 'private' });
      if (!blob || !blob.stream) return res.status(404).json({ error: 'That link was not found.' });
      const text = await new Response(blob.stream).text();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.status(200).send(text);
    }
    if (req.method === 'POST') {
      // Only the app itself may store layouts.
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Not allowed.' });
      let text;
      try { text = await readBody(req); } catch { return res.status(413).json({ error: 'That layout is too big for a short link.' }); }
      if (!text || Buffer.byteLength(text) > MAX_BYTES) return res.status(413).json({ error: 'That layout is too big for a short link.' });
      let scene;
      try { scene = JSON.parse(text); } catch { return res.status(400).json({ error: 'Not a layout.' }); }
      if (!scene || typeof scene !== 'object' || !Array.isArray(scene.items) || scene.items.length > 500) return res.status(400).json({ error: 'Not a layout.' });
      const id = idFor(text);
      await put(`s/${id}.json`, text, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
      return res.status(200).json({ id });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Short links are not available right now.' });
  }
}
