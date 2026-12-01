const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;

// Four visible plots are built into the current map: one personal base per player.
const BASES = [
  { x: -11, z: 5 },
  { x: 11, z: 5 },
  { x: 11, z: -7 },
  { x: -11, z: -7 }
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
    z: base.z + 7,
    yaw: 0,
    running: false,
    baseSlot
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
    p.x = Math.max(-23, Math.min(23, data.x));
    p.y = Math.max(0, Math.min(20, data.y));
    p.z = Math.max(-42, Math.min(29, data.z));
    p.yaw = data.yaw;
    p.running = !!data.running;
    socket.broadcast.emit('player-moved', { id: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw, running: p.running, baseSlot: p.baseSlot, username: p.username });
  });

  socket.on('disconnect', () => {
    players.delete(socket.id);
    socket.broadcast.emit('player-left', socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Anomalis 3D est disponible sur le port ${PORT}`);
});
