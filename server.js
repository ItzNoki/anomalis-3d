const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 20;
const players = new Map();

app.use(express.static(__dirname));
app.get('/health', (_req, res) => res.json({ ok: true, players: players.size }));

io.on('connection', socket => {
  if (players.size >= MAX_PLAYERS) {
    socket.emit('server-full');
    socket.disconnect(true);
    return;
  }
  const player = { id: socket.id, x: -11, y: 0, z: 8, yaw: 0, running: false };
  players.set(socket.id, player);
  socket.emit('players', [...players.values()]);
  socket.broadcast.emit('player-moved', player);

  socket.on('player-moved', data => {
    if (!data || ![data.x, data.y, data.z, data.yaw].every(Number.isFinite)) return;
    const p = players.get(socket.id);
    if (!p) return;
    p.x = Math.max(-23, Math.min(23, data.x));
    p.y = Math.max(0, Math.min(20, data.y));
    p.z = Math.max(-42, Math.min(29, data.z));
    p.yaw = data.yaw;
    p.running = !!data.running;
    socket.broadcast.emit('player-moved', p);
  });

  socket.on('disconnect', () => {
    players.delete(socket.id);
    socket.broadcast.emit('player-left', socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Anomalis 3D est disponible sur le port ${PORT}`);
});
