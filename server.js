const express = require('express'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws'), QR = require('qrcode');
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, PUBLIC_ORIGIN } = process.env;
const PORT = process.env.PORT || 3000;
const useR2 = !!(R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);
const s3 = useR2 && new S3Client({
  region: 'auto', endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: 'WHEN_REQUIRED',   // keeps presigned PUT URLs browser-friendly
});

const app = express(), server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
const rooms = new Map(), EXT = /\.(mp4|mkv|webm|mov|m4v)$/i, MAX_ROOMS = 200, MAX_BYTES = 5 * 1024 ** 3;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska' };
const RELAY = new Set(['play', 'pause', 'seek', 'hb', 'askpos', 'chat', 'typing', 'call', 'accept', 'decline', 'hangup', 'sdp', 'ice']);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'couch-'));   // local-mode uploads only
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const newCode = () => { let c; do c = Array.from({ length: 6 }, () => ABC[crypto.randomInt(ABC.length)]).join(''); while (rooms.has(c)); return c; };
const send = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
const bcast = (r, m, except) => r.peers.forEach(p => p.ws !== except && send(p.ws, m));
const roster = r => [...r.peers.values()].map(p => ({ id: p.id, name: p.name, host: p.host }));
const ipOf = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;

// tiny in-memory rate limiter
const hits = new Map();
const tooMany = (k, max, ms) => { const now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < ms); if (a.length >= max) return true; a.push(now); hits.set(k, a); return false; };
const limit = (name, max, ms) => (req, res, next) => tooMany(name + ipOf(req), max, ms) ? res.status(429).send('Too many requests. Try again later.') : next();
setInterval(() => hits.clear(), 3600e3).unref();

async function removeStored(r) {
  for (const k of [r.obj, r.pending].filter(Boolean)) if (useR2) await s3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: k })).catch(() => {});
  if (r.file) fs.unlink(r.file, () => {});
  r.obj = r.pending = r.file = r.video = null;
}
async function destroy(r, why) {
  clearTimeout(r.timer); bcast(r, { t: 'closed', why }); r.peers.forEach(p => p.ws.close()); rooms.delete(r.code);
  await removeStored(r);
}
function hostRoom(req, res) {
  const r = rooms.get(req.params.c);
  if (!r || req.query.key !== r.key) { res.sendStatus(403); return null; }
  return r;
}

app.set('trust proxy', 1);
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()' }); next(); });
const WEB = fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public') : __dirname;
app.get('/', (req, res) => res.sendFile(path.join(WEB, 'index.html')));
app.get('/healthz', (req, res) => res.send('ok'));

app.post('/api/rooms', limit('mk', 15, 3600e3), (req, res) => {
  if (rooms.size >= MAX_ROOMS) return res.status(503).send('Server is busy. Try again soon.');
  const code = newCode(), key = crypto.randomBytes(16).toString('hex');
  rooms.set(code, { code, key, peers: new Map(), file: null, obj: null, pending: null, video: null, timer: null });
  res.json({ code, key });
});
app.get('/api/qr', limit('qr', 60, 3600e3), async (req, res) => res.type('svg').send(await QR.toString(String(req.query.u).slice(0, 300), { type: 'svg', margin: 1 })));

// Step 1 of an upload: tell the browser where to send the file.
app.get('/api/rooms/:c/upload-url', limit('up', 30, 3600e3), async (req, res) => {
  const r = hostRoom(req, res); if (!r) return;
  const name = String(req.query.name || ''); if (!EXT.test(name)) return res.status(400).send('Unsupported file type');
  if (!useR2) return res.json({ mode: 'local' });
  if (r.pending) await s3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: r.pending })).catch(() => {});
  r.pending = `${r.code}/${crypto.randomUUID()}${path.extname(name).toLowerCase()}`;
  const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket: R2_BUCKET, Key: r.pending }), { expiresIn: 7200 });
  res.json({ mode: 'r2', url });
});
// Step 2 (R2 only): the browser finished uploading, so verify the object and tell everyone.
app.post('/api/rooms/:c/uploaded', async (req, res) => {
  const r = hostRoom(req, res); if (!r) return; if (!r.pending) return res.sendStatus(400);
  try {
    const h = await s3.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: r.pending }));
    if (h.ContentLength > MAX_BYTES) throw new Error('too big');
  } catch { await removeStored({ pending: r.pending }); r.pending = null; return res.status(400).send('Upload not found or too large'); }
  const old = r.obj; r.obj = r.pending; r.pending = null; r.video = String(req.query.name || 'video').slice(0, 120);
  if (old) s3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: old })).catch(() => {});
  bcast(r, { t: 'video', name: r.video }); res.sendStatus(200);
});
// Local-disk mode (development only).
app.post('/api/rooms/:c/upload', (req, res) => {
  const r = hostRoom(req, res); if (!r || useR2) return res.sendStatus(r ? 404 : 403);
  const name = String(req.query.name || ''); if (!EXT.test(name)) return res.status(400).send('Unsupported file type');
  if (r.file) fs.unlink(r.file, () => {});
  const f = path.join(TMP, r.code + path.extname(name)), out = fs.createWriteStream(f);
  req.pipe(out); out.on('finish', () => { r.file = f; r.video = name; bcast(r, { t: 'video', name }); res.sendStatus(200); });
  req.on('aborted', () => out.destroy());
});
app.get('/api/rooms/:c/video', async (req, res) => {
  const r = rooms.get(req.params.c); if (!r) return res.sendStatus(404);
  res.set('Cache-Control', 'no-store');
  if (r.obj) {   // browsers follow the redirect and stream straight from R2 with Range requests
    const type = MIME[path.extname(r.obj).slice(1)];
    return res.redirect(302, await getSignedUrl(s3, new GetObjectCommand({ Bucket: R2_BUCKET, Key: r.obj, ResponseContentType: type }), { expiresIn: 21600 }));
  }
  if (r.file) return res.sendFile(r.file);
  res.sendStatus(404);
});

wss.on('connection', (ws, req) => {
  const ip = ipOf(req), host = PUBLIC_ORIGIN ? new URL(PUBLIC_ORIGIN).host : req.headers.host;
  if (req.headers.origin && new URL(req.headers.origin).host !== host) return ws.close();
  let r, me;
  ws.on('message', d => {
    let m; try { m = JSON.parse(d); } catch { return; }
    if (m.t === 'join') {
      if (me) return;
      r = rooms.get(String(m.code));
      if (!r) { r = null; return send(ws, { t: 'error', msg: tooMany('join' + ip, 20, 600e3) ? 'Too many attempts. Wait a few minutes.' : 'Room not found' }); }
      if (r.peers.size >= 2) { r = null; return send(ws, { t: 'error', msg: 'This room is full' }); }
      clearTimeout(r.timer);
      me = { ws, id: crypto.randomBytes(3).toString('hex'), name: String(m.name || 'Guest').slice(0, 24), host: m.key === r.key };
      r.peers.set(me.id, me);
      send(ws, { t: 'joined', id: me.id, host: me.host, peers: roster(r), video: r.video });
      bcast(r, { t: 'presence', peers: roster(r), note: me.name + ' joined' }, ws);
      return;
    }
    if (!r || !me) return;
    if (m.t === 'close') return me.host && destroy(r, 'The host closed the room');
    if (!RELAY.has(m.t)) return;                 // clients can't forge server messages
    if (m.t === 'chat') m.text = String(m.text).slice(0, 2000);
    m.from = me.id; m.name = me.name; bcast(r, m, ws);
  });
  ws.on('close', () => {
    if (!r || !me || !rooms.has(r.code)) return;
    r.peers.delete(me.id); bcast(r, { t: 'presence', peers: roster(r), note: me.name + ' left' });
    if (!r.peers.size) r.timer = setTimeout(() => rooms.has(r.code) && destroy(r, 'Room expired'), 10 * 60 * 1000);
  });
});

const bye = async () => { await Promise.all([...rooms.values()].map(r => removeStored(r))); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
server.listen(PORT, () => console.log(`Couch Cinema on :${PORT} (storage: ${useR2 ? 'Cloudflare R2' : 'local disk'})`));
