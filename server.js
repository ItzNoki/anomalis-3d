const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;

// 4 grandes bases bien espacées autour du convoyeur central
const BASES = [
  { x: -38, z: 28 },
  { x: 38, z: 28 },
  { x: 38, z: -28 },
  { x: -38, z: -28 }
];
const MAX_PLAYERS = BASES.length;
const players = new Map();

app.use(express.static(__dirname));
app.get('/health', (_req, res) => res.json({ ok: true, players: players.size, maxPlayers: MAX_PLAYERS }));

io.on('connection', socket => {
  const used = new Set([...players.values()].map(p => p.baseSlot));
  const baseSlot = BASES.findIndex((_, i) => !used.has(i));
  if (baseSlot < 0) {
    socket.emit('server-full');
    socket.disconnect(true);
    return;
  }

  const base = BASES[baseSlot];
  const player = {
    id: socket.id,
    x: base.x,
    y: 0,
    z: base.z + 10,
    yaw: 0,
    running: false,
    carrying: false,
    cloaked: false,
    baseSlot,
    username: 'Joueur ' + (baseSlot + 1)
  };
  players.set(socket.id, player);

  socket.emit('welcome', { baseSlot, x: player.x, y: player.y, z: player.z });
  socket.emit('players', [...players.values()]);
  socket.broadcast.emit('player-moved', player);

  socket.on('set-profile', data => {
    const p = players.get(socket.id);
    if (!p || !data) return;
    p.username = String(data.username || 'Joueur').replace(/[<>]/g, '').slice(0, 20) || 'Joueur';
    p.photo = typeof data.photo === 'string' && data.photo.startsWith('data:image/') && data.photo.length < 700000 ? data.photo : '';
    io.emit('player-profile', p);
  });

  socket.on('player-moved', data => {
    if (!data || ![data.x, data.y, data.z, data.yaw].every(Number.isFinite)) return;
    const p = players.get(socket.id);
    if (!p) return;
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
    players.delete(socket.id);
    socket.broadcast.emit('player-left', socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Anomalis 3D v2.0 by Noki disponible sur le port ${PORT}`);
});
