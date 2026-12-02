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
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'Noki').trim().toLowerCase();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '').trim();
const accounts = new Map();
const sessions = new Map();

function loadAccounts() {
  try {
    const rows = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const row of rows) if (row && row.username && row.salt && row.hash) accounts.set(row.username.toLowerCase(), row);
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

const BASES = [
  { id: 0, x: -58, z: 48, doorZ: 31, dir: -1, defaultName: 'BASE 1', color: '#248f85' },
  { id: 1, x: 58,  z: 48, doorZ: 31, dir: -1, defaultName: 'BASE 2', color: '#8e44ad' },
  { id: 2, x: 58,  z: -48, doorZ: -31, dir: 1, defaultName: 'BASE 3', color: '#d35400' },
  { id: 3, x: -58, z: -48, doorZ: -31, dir: 1, defaultName: 'BASE 4', color: '#27ae60' }
];
const MAX_PLAYERS = BASES.length;
const players = new Map();

// Raretés : rares réduites, secrets très rares, prix & revenus augmentés
const RARITIES = [
  { name: 'Commun',     cost: 120,   inc: 15,    hex: '#39ff14', col: 0x39ff14, weight: 66, maxHp: 100 },
  { name: 'Peu commun', cost: 350,   inc: 45,    hex: '#00aaff', col: 0x00aaff, weight: 20, maxHp: 180 },
  { name: 'Épique',     cost: 1200,  inc: 160,   hex: '#bf00ff', col: 0xbf00ff, weight: 9,  maxHp: 320 },
  { name: 'Légendaire', cost: 4500,  inc: 650,   hex: '#ffe600', col: 0xffe600, weight: 4.4, maxHp: 600 },
  { name: 'Secret',     cost: 18000, inc: 3200,  hex: '#08080c', col: 0x08080c, weight: 0.6, maxHp: 1400 }
];
const VARIANTS = [
  { name: 'Standard', mult: 1,   weight: 78 },
  { name: 'Or',       mult: 2,   weight: 16 },
  { name: 'Diamant',  mult: 4,   weight: 5 },
  { name: 'Abyssal',  mult: 8,   weight: 1 }
];
const ALIEN_NAMES = ['Catalino Pangolino', 'Friezona'];

function weightedPick(list, forcedRarity = null) {
  if (forcedRarity) {
    const found = list.find(r => r.name.toLowerCase() === String(forcedRarity).toLowerCase());
    if (found) return found;
  }
  const total = list.reduce((s, item) => s + item.weight, 0);
  let r = Math.random() * total;
  for (const item of list) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return list[0];
}

const CONV_START = -82;
const CONV_END = 65;
const ALIEN_WALK_SPEED = 8.2;

let nextAlienId = 1;
const stock = [];          // Anomalis sur le convoyeur partagé
const walkingAliens = [];  // Anomalis en marche vers une base ou vers la base ennemie
const baseStates = BASES.map((b, idx) => ({
  index: idx,
  ownerSocketId: null,
  ownerUsername: null,
  laserClosed: true,
  laserTimer: 60.0,
  laserOpenDuration: 60.0,
  pads: Array.from({ length: 6 }, (_, pIdx) => ({ index: pIdx, alien: null, storedCash: 0 }))
}));

function createSharedAlien(forcedRarity = null, forcedName = null, zPos = CONV_START + 3) {
  const r = weightedPick(RARITIES, forcedRarity);
  const v = weightedPick(VARIANTS);
  const nameRoll = Math.random();
  const chosenName = (forcedName === 'Catalino Pangolino' || forcedName === 'Friezona')
    ? forcedName
    : (nameRoll < 0.5 ? 'Catalino Pangolino' : 'Friezona');
  const isPangolino = chosenName === 'Catalino Pangolino';
  const maxHp = Math.round(r.maxHp * v.mult * (isPangolino ? 1.35 : 1));
  return {
    id: 'anom_' + (nextAlienId++),
    name: chosenName,
    isPangolino,
    rarityName: r.name,
    rarityHex: r.hex,
    rarityCol: r.col,
    variantName: v.name,
    variantMult: v.mult,
    baseInc: Math.round(r.inc * v.mult),
    cost: Math.round(r.cost * v.mult),
    hp: maxHp,
    maxHp,
    x: 0,
    y: 0,
    z: zPos,
    buyerBaseIdx: null,
    targetEnemyBase: false,
    phase: 'conveyor' // 'conveyor' | 'walking' | 'enemy_raid'
  };
}

function getPlayerState(socketId) {
  const p = players.get(socketId);
  if (!p) return null;
  if (typeof p.credits !== 'number') p.credits = 1500;
  if (typeof p.cycle !== 'number') p.cycle = 1;
  if (!p.knockback) p.knockback = { vx: 0, vy: 0, vz: 0, stunUntil: 0 };
  return p;
}

function placeAlienInBase(alien, baseIdx) {
  const st = baseStates[baseIdx];
  if (!st) return false;
  const freePad = st.pads.find(p => !p.alien);
  if (!freePad) return false;
  alien.hp = alien.maxHp;
  alien.buyerBaseIdx = baseIdx;
  alien.targetEnemyBase = false;
  alien.phase = 'base';
  freePad.alien = alien;
  return true;
}

function isPointInLaserZone(x, z, baseIdx) {
  const b = BASES[baseIdx];
  const st = baseStates[baseIdx];
  if (!b || !st || !st.laserClosed) return false;
  return Math.abs(x - b.x) <= 4.2 && Math.abs(z - b.doorZ) <= 2.4;
}

function killAlienByLaser(alien, baseIdx, listRef, idxInList) {
  io.emit('game:alert', {
    text: `⚡ Porte laser : ${alien.name} (${alien.rarityName}) a été désintégré !`,
    color: '#ff3b6b'
  });
  if (listRef && typeof idxInList === 'number') {
    listRef.splice(idxInList, 1);
  }
}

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
    if (!ADMIN_PASSWORD) {
      return res.status(503).json({ error: 'ADMIN_PASSWORD non configuré sur le serveur. Ajoute ADMIN_PASSWORD dans les variables d’environnement.' });
    }
    if (!safeEqual(password, ADMIN_PASSWORD)) {
      return res.status(401).json({ error: 'Pseudo ou code administrateur incorrect.' });
    }
    const displayAdmin = cleanName(process.env.ADMIN_DISPLAY_NAME || 'Noki') || 'Noki';
    return res.json({ token: issueSession(displayAdmin, true), username: displayAdmin, admin: true });
  }
  const account = accounts.get(key);
  if (!account || !safeEqual(derive(password, account.salt), account.hash)) {
    return res.status(401).json({ error: 'Pseudo ou code incorrect.' });
  }
  res.json({ token: issueSession(account.username), username: account.username, admin: false, progress: account.progress });
});

app.get('/api/me', auth, (req, res) => res.json({ username: req.session.username, admin: req.session.admin }));
app.post('/api/logout', auth, (req, res) => {
  for (const [token, session] of sessions) if (session === req.session) sessions.delete(token);
  res.json({ ok: true });
});

function broadcastWorldState() {
  io.emit('world:state', {
    stock,
    walkingAliens,
    bases: baseStates.map((st, idx) => ({
      index: idx,
      ownerSocketId: st.ownerSocketId,
      ownerUsername: st.ownerUsername,
      laserClosed: st.laserClosed,
      laserTimer: st.laserTimer,
      pads: st.pads.map(p => ({
        index: p.index,
        storedCash: Math.floor(p.storedCash),
        alien: p.alien ? {
          ...p.alien
        } : null
      }))
    }))
  });
}

// Spawn initial sur le convoyeur partagé
for (let i = 0; i < 4; i++) {
  stock.push(createSharedAlien(null, null, CONV_START + 8 + i * 28));
}

let spawnAccumulator = 0;
let syncAccumulator = 0;
const TICK_MS = 50; // 20 Hz serveur autoritaire

setInterval(() => {
  const dt = TICK_MS / 1000;
  spawnAccumulator += dt;
  syncAccumulator += dt;

  if (spawnAccumulator >= 5.0 && stock.length < 12) {
    spawnAccumulator = 0;
    stock.push(createSharedAlien(null, null, CONV_START + 8));
  }

  // Défilement du convoyeur partagé
  for (let i = stock.length - 1; i >= 0; i--) {
    const a = stock[i];
    a.z += dt * 4.4;
    if (a.z > CONV_END) {
      stock.splice(i, 1);
    }
  }

  // Gestion des portes laser (ouverture 60s, mort complète au contact)
  for (let idx = 0; idx < baseStates.length; idx++) {
    const st = baseStates[idx];
    if (st.laserClosed) {
      st.laserTimer -= dt;
      if (st.laserTimer <= 0) {
        st.laserClosed = false;
        st.laserTimer = 60.0; // 60 secondes d'ouverture de porte laser
        io.emit('game:alert', {
          text: `⚠️ La porte laser de ${st.ownerUsername || BASES[idx].defaultName} est ouverte pendant 60s !`,
          color: '#ffd166'
        });
      }
    } else {
      st.laserTimer -= dt;
      if (st.laserTimer <= 0) {
        st.laserClosed = true;
        st.laserTimer = 60.0;
      }
    }

    // Revenus par seconde dans les bases actives
    if (st.ownerSocketId) {
      const owner = players.get(st.ownerSocketId);
      const mult = 1 + ((owner?.cycle || 1) - 1) * 0.5;
      for (const pad of st.pads) {
        if (pad.alien) {
          pad.storedCash += pad.alien.baseInc * mult * dt;
        }
      }
    }
  }

  // Marche des anomalies (vers base acheteur OU vers la base ennemie)
  for (let i = walkingAliens.length - 1; i >= 0; i--) {
    const a = walkingAliens[i];

    // Si l'anomalie est envoyée vers la base ennemie
    if (a.targetEnemyBase) {
      const targetIdx = typeof a.enemyBaseIdx === 'number'
        ? a.enemyBaseIdx
        : baseStates.findIndex((st, idx) => idx !== a.buyerBaseIdx && st.ownerSocketId);
      const destIdx = targetIdx >= 0 ? targetIdx : ((a.buyerBaseIdx + 1) % BASES.length);
      const destBase = BASES[destIdx];
      const destState = baseStates[destIdx];

      const dx = destBase.x - a.x;
      const dz = destBase.doorZ - a.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 1.0) {
        a.x += (dx / dist) * (ALIEN_WALK_SPEED * 1.15) * dt;
        a.z += (dz / dist) * (ALIEN_WALK_SPEED * 1.15) * dt;
      }

      // Porte laser tue complètement si active
      if (isPointInLaserZone(a.x, a.z, destIdx)) {
        killAlienByLaser(a, destIdx, walkingAliens, i);
        continue;
      }

      if (dist <= 2.2) {
        // Impact sur la base ennemie : dégâts ou vol/capture
        const raidDmg = Math.max(45, Math.round(a.baseInc * 0.5));
        a.hp = Math.max(0, a.hp - raidDmg);
        const attacker = players.get(a.attackerSocketId);
        if (attacker) {
          attacker.credits = (attacker.credits || 1500) + Math.round(a.cost * 0.25);
        }
        io.emit('game:alert', {
          text: `⚔️ ${a.name} a attaqué ${destState?.ownerUsername || destBase.defaultName} (HP restant : ${a.hp}/${a.maxHp}) !`,
          color: '#ff9f1c'
        });
        if (a.hp <= 0) {
          walkingAliens.splice(i, 1);
        } else {
          // Repart vers sa propre base après l'attaque
          a.targetEnemyBase = false;
          a.phase = 'walking';
        }
      }
      continue;
    }

    const targetBase = BASES[a.buyerBaseIdx];
    const targetState = baseStates[a.buyerBaseIdx];
    if (!targetBase || !targetState) {
      walkingAliens.splice(i, 1);
      continue;
    }

    // Trajet en deux étapes : atteindre l'extérieur de la porte, s'aligner,
    // puis entrer dans la base par l'ouverture (jamais à travers un mur).
    const dir = targetBase.dir || (targetBase.z >= 0 ? -1 : 1);
    const stagingZ = targetBase.doorZ + dir * 4.2;
    const goalX = targetBase.x;
    const goalZ = a.routeStage === 'enter' ? targetBase.z : stagingZ;
    const dx = goalX - a.x;
    const dz = goalZ - a.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.45) {
      const step = Math.min(dist, ALIEN_WALK_SPEED * dt);
      a.x += (dx / dist) * step;
      a.z += (dz / dist) * step;
    }

    // Une fois parfaitement aligné devant l'ouverture, franchir le seuil.
    if (a.routeStage !== 'enter' &&
        Math.abs(a.x - targetBase.x) <= 0.55 &&
        Math.abs(a.z - stagingZ) <= 0.75) {
      a.x = targetBase.x;
      a.z = stagingZ;
      a.routeStage = 'enter';
    }

    const arrivedInside = a.routeStage === 'enter' &&
      Math.hypot(targetBase.x - a.x, targetBase.z - a.z) <= 0.9;
    if (arrivedInside) {
      a.x = targetBase.x;
      a.z = targetBase.z;
      walkingAliens.splice(i, 1);
      if (!placeAlienInBase(a, a.buyerBaseIdx)) {
        // Si la base est pleine, ne pas laisser l'Anomali disparaître.
      } else {
        const ownerSocket = targetState.ownerSocketId ? io.sockets.sockets.get(targetState.ownerSocketId) : null;
        if (ownerSocket) {
          ownerSocket.emit('game:alert', {
            text: `✅ ${a.name} (${a.rarityName}) est arrivé dans ta base !`,
            color: '#4ade80'
          });
        }
      }
    }
  }

  // Les lasers ennemis éliminent les joueurs qui les traversent.
  for (const [sid, p] of players.entries()) {
    if (p.laserRespawning) continue;
    const hitBase = BASES.findIndex((b, idx) => idx !== p.baseSlot && isPointInLaserZone(p.x, p.z, idx));
    if (hitBase >= 0) {
      p.laserRespawning = true;
      io.to(sid).emit('player:laser-death', { x: p.x, y: p.y, z: p.z });
      setTimeout(() => {
        const live = players.get(sid);
        if (!live) return;
        const home = BASES[live.baseSlot];
        live.x = home.x; live.y = 0; live.z = home.z + 12;
        live.hp = 100; live.maxHp = 100; live.laserRespawning = false;
        live.knockback = { vx: 0, vy: 0, vz: 0, stunUntil: 0 };
        io.to(sid).emit('player:respawn', { x: live.x, y: live.y, z: live.z, hp: 100 });
        io.emit('player:impulse', { id: sid, x: live.x, y: 0, z: live.z, vx: 0, vy: 0, vz: 0, stunUntil: 0 });
      }, 700);
    }
  }

  // Physique / knockback des joueurs côté serveur
  for (const [sid, p] of players.entries()) {
    if (!p.knockback) continue;
    const speedMag = Math.hypot(p.knockback.vx, p.knockback.vy, p.knockback.vz);
    if (speedMag > 0.05) {
      p.x = Math.max(-130, Math.min(130, p.x + p.knockback.vx * dt));
      p.y = Math.max(0, Math.min(45, p.y + p.knockback.vy * dt));
      p.z = Math.max(-135, Math.min(125, p.z + p.knockback.vz * dt));
      p.knockback.vx *= Math.pow(0.04, dt);
      p.knockback.vy = Math.max(0, p.knockback.vy - 28 * dt);
      p.knockback.vz *= Math.pow(0.04, dt);
      if (p.y <= 0.01) {
        p.y = 0;
        p.knockback.vy = 0;
      }
      io.emit('player:impulse', {
        id: sid,
        x: p.x,
        y: p.y,
        z: p.z,
        vx: p.knockback.vx,
        vy: p.knockback.vy,
        vz: p.knockback.vz,
        stunUntil: p.knockback.stunUntil
      });
    }
  }

  if (syncAccumulator >= 0.1) {
    syncAccumulator = 0;
    broadcastWorldState();
  }
}, TICK_MS);

io.on('connection', socket => {
  const player = {
    id: socket.id, x: 0, y: 0, z: 0, yaw: 0,
    running: false, carrying: false, cloaked: false,
    hp: 100, maxHp: 100,
    baseSlot: null, username: '', admin: false,
    credits: 1500, cycle: 1,
    knockback: { vx: 0, vy: 0, vz: 0, stunUntil: 0 }
  };

  socket.emit('players', [...players.values()]);
  broadcastWorldState();

  socket.on('set-profile', data => {
    if (!data) return;
    const token = String(data.token || '');
    const session = sessions.get(token);
    if (!session) {
      socket.emit('auth-error', 'Session invalide ou expirée. Reconnecte-toi.');
      return;
    }

    const isNewSessionPlayer = !players.has(socket.id);
    if (isNewSessionPlayer) {
      const used = new Set([...players.values()].map(p => p.baseSlot));
      const baseSlot = BASES.findIndex((_, i) => !used.has(i));
      if (baseSlot < 0) {
        socket.emit('server-full');
        socket.disconnect(true);
        return;
      }
      player.baseSlot = baseSlot;
      player.x = BASES[baseSlot].x;
      player.z = BASES[baseSlot].z + 12;
      players.set(socket.id, player);
      baseStates[baseSlot].ownerSocketId = socket.id;
      baseStates[baseSlot].ownerUsername = session.username;

      socket.emit('welcome', {
        baseSlot, x: player.x, y: player.y, z: player.z,
        credits: player.credits, cycle: player.cycle
      });
    }

    player.username = session.username;
    player.admin = !!session.admin;
    baseStates[player.baseSlot].ownerUsername = session.username;
    player.photo = typeof data.photo === 'string' &&
      data.photo.startsWith('data:image/') && data.photo.length < 700000
      ? data.photo : '';

    socket.emit('players', [...players.values()]);
    io.emit('player-profile', player);
    if (isNewSessionPlayer) io.emit('player:joined', { username: player.username });
    // Confirmer explicitement au navigateur que le profil est authentifié.
    // Sans cet événement, l'écran de connexion reste affiché même après succès.
    socket.emit('profile-accepted', { username: session.username, admin: !!session.admin });
    broadcastWorldState();
  });

  socket.on('player-moved', data => {
    if (!players.has(socket.id)) return;
    const p = players.get(socket.id);
    if (p?.laserRespawning) return;
    if (!data || ![data.x, data.y, data.z, data.yaw].every(Number.isFinite)) return;
    if (p.knockback && Date.now() < p.knockback.stunUntil) return;
    p.x = Math.max(-165, Math.min(165, data.x));
    p.y = Math.max(0, Math.min(45, data.y));
    p.z = Math.max(-165, Math.min(165, data.z));
    p.yaw = data.yaw;
    p.running = !!data.running;
    p.carrying = !!data.carrying;
    p.cloaked = !!data.cloaked;
    socket.broadcast.emit('player-moved', {
      id: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw,
      running: p.running, carrying: p.carrying, cloaked: p.cloaked,
      baseSlot: p.baseSlot, username: p.username, hp: p.hp, maxHp: p.maxHp
    });
  });

  // Acheter une anomalie sur le convoyeur partagé
  socket.on('anomaly:buy', ({ alienId }) => {
    const p = getPlayerState(socket.id);
    if (!p || p.baseSlot === null) return;
    const idx = stock.findIndex(a => a.id === alienId);
    if (idx < 0) {
      socket.emit('game:alert', { text: '❌ Cette anomalie n’est plus sur le convoyeur.', color: '#f87171' });
      return;
    }
    const alien = stock[idx];
    const st = baseStates[p.baseSlot];
    const ownedCount = st.pads.filter(pad => pad.alien).length;
    const walkingCount = walkingAliens.filter(w => w.buyerBaseIdx === p.baseSlot).length;
    if (ownedCount + walkingCount >= 6) {
      socket.emit('game:alert', { text: '❌ Ta base est pleine (6/6) !', color: '#f87171' });
      return;
    }
    if ((p.credits || 0) < alien.cost) {
      socket.emit('game:alert', { text: `❌ Pas assez d’argent (${alien.cost.toLocaleString('fr-FR')} $ requis).`, color: '#f87171' });
      return;
    }

    p.credits -= alien.cost;
    stock.splice(idx, 1);
    // Conserver sa position réelle sur le convoyeur pour que tous les joueurs
    // voient le même Anomali partir physiquement vers la base.
    alien.x = 0;
    alien.y = 0;
    alien.buyerBaseIdx = p.baseSlot;
    alien.targetEnemyBase = false;
    alien.phase = 'walking';
    // Départ réel depuis le tapis, puis approche du seuil avant de franchir la porte.
    alien.z = Number.isFinite(alien.z) ? alien.z : CONV_START + 8;
    alien.routeStage = 'approach';
    walkingAliens.push(alien);

    socket.emit('economy:update', { credits: p.credits, cycle: p.cycle });
    socket.emit('game:alert', { text: `✅ ${alien.name} acheté ! Il avance vers ta base.`, color: '#38bdf8' });
    broadcastWorldState();
  });

  // Envoyer une anomalie vers la base ennemie
  socket.on('anomaly:send-enemy', ({ alienId }) => {
    const p = getPlayerState(socket.id);
    if (!p || p.baseSlot === null) return;
    const st = baseStates[p.baseSlot];
    let foundAlien = null;
    let fromPad = null;

    for (const pad of st.pads) {
      if (pad.alien && pad.alien.id === alienId) {
        foundAlien = pad.alien;
        fromPad = pad;
        break;
      }
    }
    if (!foundAlien) {
      const wIdx = walkingAliens.findIndex(w => w.id === alienId && w.buyerBaseIdx === p.baseSlot);
      if (wIdx >= 0) {
        foundAlien = walkingAliens[wIdx];
        walkingAliens.splice(wIdx, 1);
      }
    }
    if (!foundAlien) return;

    if (fromPad) {
      fromPad.alien = null;
      fromPad.storedCash = 0;
    }

    const myBase = BASES[p.baseSlot];
    foundAlien.x = myBase.x;
    foundAlien.z = myBase.doorZ;
    foundAlien.targetEnemyBase = true;
    foundAlien.attackerSocketId = socket.id;
    foundAlien.phase = 'enemy_raid';
    walkingAliens.push(foundAlien);

    io.emit('game:alert', {
      text: `🚀 ${p.username} lance ${foundAlien.name} vers la base ennemie !`,
      color: '#f97316'
    });
    broadcastWorldState();
  });


  socket.on('anomaly:sell', ({ alienId }) => {
    const p = getPlayerState(socket.id);
    if (!p || p.baseSlot === null || typeof alienId !== 'string') return;
    const st = baseStates[p.baseSlot];
    const pad = st.pads.find(slot => slot.alien && slot.alien.id === alienId);
    if (!pad) {
      socket.emit('game:alert', { text: '❌ Cet Anomali ne se trouve pas dans ta base.', color: '#f87171' });
      return;
    }
    const alien = pad.alien;
    const refund = Math.max(1, Math.floor(alien.cost * 0.5));
    pad.alien = null;
    pad.storedCash = 0;
    p.credits = (p.credits || 0) + refund;
    socket.emit('economy:update', { credits: p.credits, cycle: p.cycle });
    socket.emit('game:alert', { text: `💰 ${alien.name} vendu : +${refund.toLocaleString('fr-FR')} $ (50 % du prix).`, color: '#4ade80' });
    broadcastWorldState();
  });

  // Collecter l'argent accumulé sur un socle
  socket.on('base:collect', ({ padIndex }) => {
    const p = getPlayerState(socket.id);
    if (!p || p.baseSlot === null) return;
    const st = baseStates[p.baseSlot];
    const pad = st.pads[padIndex];
    if (!pad || !pad.alien) return;
    const gained = Math.floor(pad.storedCash);
    if (gained <= 0) return;
    pad.storedCash -= gained;
    p.credits = (p.credits || 0) + gained;
    socket.emit('economy:update', { credits: p.credits, cycle: p.cycle });
    broadcastWorldState();
  });

  // Réactiver la porte laser (60s)
  socket.on('laser:reset', () => {
    const p = getPlayerState(socket.id);
    if (!p || p.baseSlot === null) return;
    const st = baseStates[p.baseSlot];
    st.laserClosed = true;
    st.laserTimer = 60.0;
    socket.emit('game:alert', { text: '🔒 Porte laser réactivée pour 60 secondes !', color: '#38bdf8' });
    broadcastWorldState();
  });

  // Frappe avec la batte ou le gant slap sur un joueur en ligne
  socket.on('combat:hit', ({ kind = 'bat', yaw = 0, originX, originZ }) => {
    const attacker = getPlayerState(socket.id);
    if (!attacker || attacker.baseSlot === null) return;
    const ax = Number.isFinite(originX) ? originX : attacker.x;
    const az = Number.isFinite(originZ) ? originZ : attacker.z;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const range = kind === 'slap' ? 11.0 : 8.5;

    let hitCount = 0;
    for (const [targetId, target] of players.entries()) {
      if (targetId === socket.id) continue;
      const dx = target.x - ax;
      const dz = target.z - az;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.001 && dist <= range) {
        const ndx = dx / dist;
        const ndz = dz / dist;
        const dot = ndx * fwdX + ndz * fwdZ;
        if (dot >= -0.25 || dist <= 3.6) {
          const force = kind === 'slap' ? 34 : 24;
          const upForce = kind === 'slap' ? 14 : 8.5;
          target.hp = Math.max(0, (target.hp ?? 100) - (kind === 'slap' ? 35 : 20));
          io.to(targetId).emit('player:health', { hp: target.hp, maxHp: target.maxHp || 100 });
          if (target.hp <= 0) {
            target.hp = 100;
            io.to(targetId).emit('player:health', { hp: 100, maxHp: 100 });
            const home = BASES[target.baseSlot];
            target.x = home.x;
            target.y = 0;
            target.z = home.z + 12;
            io.to(targetId).emit('game:alert', { text: '💫 Tu as été mis K.O. ! Retour à ta base.', color: '#ff6b8a' });
          }
          target.knockback = {
            vx: ndx * force,
            vy: upForce,
            vz: ndz * force,
            stunUntil: Date.now() + (kind === 'slap' ? 1600 : 850)
          };
          hitCount++;
          io.to(targetId).emit('combat:knocked', {
            by: attacker.username,
            kind,
            vx: target.knockback.vx,
            vy: target.knockback.vy,
            vz: target.knockback.vz,
            stunUntil: target.knockback.stunUntil
          });
        }
      }
    }

    socket.emit('game:alert', {
      text: hitCount > 0
        ? `🏏 ${kind === 'slap' ? 'MEGA SLAP' : 'Coup de batte'} réussi sur ${hitCount} joueur(s) !`
        : `🏏 Coup de ${kind === 'slap' ? 'slap' : 'batte'} dans le vide.`,
      color: hitCount > 0 ? '#4ade80' : '#cbd5e1'
    });
  });

  // Commandes Admin sécurisées côté serveur
  socket.on('admin:command', ({ action, rarity, name }) => {
    const p = getPlayerState(socket.id);
    if (!p || !p.admin) {
      socket.emit('game:alert', { text: '⛔ Accès administrateur refusé.', color: '#f87171' });
      return;
    }
    if (action === 'spawn') {
      const a = createSharedAlien(rarity || null, name || null, CONV_START + 6);
      stock.push(a);
      io.emit('game:alert', { text: `👑 Admin ${p.username} a fait apparaître ${a.name} (${a.rarityName}) !`, color: '#facc15' });
      broadcastWorldState();
    } else if (action === 'spawn_pangolino') {
      const a = createSharedAlien(rarity || 'Secret', 'Catalino Pangolino', CONV_START + 6);
      stock.push(a);
      io.emit('game:alert', { text: `👑 Catalino Pangolino invoqué par ${p.username} !`, color: '#facc15' });
      broadcastWorldState();
    } else if (action === 'money') {
      p.credits = (p.credits || 1500) + 50000;
      socket.emit('economy:update', { credits: p.credits, cycle: p.cycle });
      socket.emit('game:alert', { text: '👑 +50 000 $ ajoutés à ton compte Admin.', color: '#facc15' });
    } else if (action === 'open_all_lasers') {
      for (const st of baseStates) {
        st.laserClosed = false;
        st.laserTimer = 60.0;
      }
      io.emit('game:alert', { text: '👑 Toutes les portes lasers ont été ouvertes pour 60s !', color: '#facc15' });
      broadcastWorldState();
    }
  });

  socket.on('disconnect', () => {
    if (players.has(socket.id)) {
      const slot = player.baseSlot;
      if (typeof slot === 'number' && baseStates[slot]) {
        baseStates[slot].ownerSocketId = null;
        baseStates[slot].ownerUsername = null;
      }
      players.delete(socket.id);
      socket.broadcast.emit('player-left', socket.id);
      broadcastWorldState();
    }
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`Anomalis 3D by Noki sur le port ${PORT}`));
