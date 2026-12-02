const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data', 'accounts.json');
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'Noki').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const accounts = new Map();
const sessions = new Map();

function loadAccounts() {
  try {
    const rows = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const row of rows) if (row && row.username && row.salt && row.hash) accounts.set(row.username, row);
  } catch (e) { if (e.code !== 'ENOENT') console.error('Lecture comptes impossible:', e.message); }
}
function saveAccounts() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify([...accounts.values()], null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}
function cleanName(value) {
  return String(value || '').trim().replace(/[<>]/g, '').slice(0, 20);
}
function derive(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function issueSession(username, admin = false) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { username, admin, createdAt: Date.now() });
  return token;
}
function auth(req, res, next) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const session = sessions.get(token);
  if (!session) return res.status(401).json({ error: 'Session expirée. Reconnecte-toi.' });
  req.session = session; next();
}
loadAccounts();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(__dirname));
app.get('/health', (_req, res) => res.json({ ok: true, players: players.size, maxPlayers: MAX_PLAYERS }));

app.post('/api/register', (req, res) => {
  const username = cleanName(req.body?.username);
  const password = String(req.body?.password || '');
  if (username.length < 3 || password.length < 6) return res.status(400).json({ error: 'Pseudo : 3 caractères minimum. Code : 6 caractères minimum.' });
  const key = username.toLowerCase();
  if (key === ADMIN_USERNAME) return res.status(403).json({ error: 'Ce nom est réservé.' });
  if (accounts.has(key)) return res.status(409).json({ error: 'Ce nom est déjà utilisé. Connecte-toi.' });
  const salt = crypto.randomBytes(16).toString('hex');
  accounts.set(key, { username, salt, hash: derive(password, salt), createdAt: new Date().toISOString(), progress: null });
  saveAccounts();
  res.json({ token: issueSession(username), username, admin: false });
});
app.post('/api/login', (req, res) => {
  const username = cleanName(req.body?.username);
  const password = String(req.body?.password || '');
  const key = username.toLowerCase();
  if (key === ADMIN_USERNAME) {
    if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Compte administrateur non configuré sur le serveur.' });
    if (!safeEqual(password, ADMIN_PASSWORD)) return res.status(401).json({ error: 'Pseudo ou code incorrect.' });
    return res.json({ token: issueSession('Noki', true), username: 'Noki', admin: true });
  }
  const account = accounts.get(key);
  if (!account || !safeEqual(derive(password, account.salt), account.hash)) return res.status(401).json({ error: 'Pseudo ou code incorrect.' });
  res.json({ token: issueSession(account.username), username: account.username, admin: false, progress: account.progress });
});
app.get('/api/me', auth, (req, res) => res.json({ username: req.session.username, admin: req.session.admin }));
app.post('/api/logout', auth, (req, res) => {
  for (const [token, session] of sessions) if (session === req.session) sessions.delete(token);
  res.json({ ok: true });
});

const BASES = [
  { x: -38, z: 28 }, { x: 38, z: 28 },
  { x: 38, z: -28 }, { x: -38, z: -28 }
];
const MAX_PLAYERS = BASES.length;
const players = new Map();

io.on('connection', socket => {
  // Un socket non authentifié n'occupe aucune base et n'est pas visible en jeu.
  const player = {
    id: socket.id, x: 0, y: 0, z: 0, yaw: 0,
    running: false, carrying: false, cloaked: false,
    baseSlot: null, username: '', admin: false
  };

  socket.emit('players', [...players.values()]);

  socket.on('set-profile', data => {
    if (!data) return;
    const token = String(data.token || '');
    const session = sessions.get(token);
    if (!session) {
      socket.emit('auth-error', 'Session invalide ou expirée. Reconnecte-toi.');
      return;
    }

    if (!players.has(socket.id)) {
      const used = new Set([...players.values()].map(p => p.baseSlot));
      const baseSlot = BASES.findIndex((_, i) => !used.has(i));
      if (baseSlot < 0) {
        socket.emit('server-full');
        socket.disconnect(true);
        return;
      }
      player.baseSlot = baseSlot;
      player.x = BASES[baseSlot].x;
      player.z = BASES[baseSlot].z + 10;
      players.set(socket.id, player);
      socket.emit('welcome', {
        baseSlot, x: player.x, y: player.y, z: player.z
      });
    }

    player.username = session.username;
    player.admin = session.admin;
    player.photo = typeof data.photo === 'string' &&
      data.photo.startsWith('data:image/') && data.photo.length < 700000
      ? data.photo : '';

    socket.emit('players', [...players.values()]);
    socket.broadcast.emit('player-profile', player);
    socket.emit('player-profile', player);
  });

  socket.on('player-moved', data => {
    if (!players.has(socket.id)) return;
    if (!data || ![data.x, data.y, data.z, data.yaw].every(Number.isFinite)) return;
    const p = players.get(socket.id);
    p.x = Math.max(-85, Math.min(85, data.x));
    p.y = Math.max(0, Math.min(30, data.y));
    p.z = Math.max(-95, Math.min(85, data.z));
    p.yaw = data.yaw;
    p.running = !!data.running;
    p.carrying = !!data.carrying;
    p.cloaked = !!data.cloaked;
    socket.broadcast.emit('player-moved', {
      id: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw,
      running: p.running, carrying: p.carrying, cloaked: p.cloaked,
      baseSlot: p.baseSlot, username: p.username
    });
  });

  socket.on('disconnect', () => {
    if (players.has(socket.id)) {
      players.delete(socket.id);
      socket.broadcast.emit('player-left', socket.id);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`Anomalis 3D by Noki sur le port ${PORT}`));
