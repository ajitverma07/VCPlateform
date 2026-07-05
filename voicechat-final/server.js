try { require('dotenv').config(); } catch (e) { /* dotenv optional in production */ }
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const HOST_EMAIL = (process.env.HOST_EMAIL || 'you@example.com').toLowerCase();

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'rooms.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Persistent shape (saved to disk):
// persisted.rooms[roomId] = { ownerEmail, banned: [emails], channels: { id: { name } } }
// persisted.ownerRooms[email] = roomId
// persisted.accounts[email] = username        (canonical username for that email)
// persisted.usernameOwners[usernameLower] = email   (uniqueness lookup)
let persisted = { rooms: {}, ownerRooms: {}, accounts: {}, usernameOwners: {} };
if (fs.existsSync(DATA_FILE)) {
  try {
    persisted = { ...persisted, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
  } catch (e) {
    console.error('Failed to read rooms.json, starting fresh', e);
  }
}

function savePersisted() {
  fs.writeFile(DATA_FILE, JSON.stringify(persisted, null, 2), (err) => {
    if (err) console.error('Failed to save rooms.json', err);
  });
}

// Live, in-memory-only state (sockets, mute status, voice channel membership).
const live = {}; // live[roomId] = { users: {socketId: {...}}, memberChannel: {socketId: channelId} }

function normEmail(e) { return (e || '').toLowerCase().trim(); }
function normUsername(u) { return (u || '').toLowerCase().trim(); }

function ensureRoomPersisted(roomId, ownerEmail) {
  if (!persisted.rooms[roomId]) {
    persisted.rooms[roomId] = {
      ownerEmail: ownerEmail || null,
      banned: [],
      channels: { general: { name: 'General' } }
    };
    savePersisted();
  }
  return persisted.rooms[roomId];
}

function ensureLive(roomId) {
  if (!live[roomId]) live[roomId] = { users: {}, memberChannel: {} };
  return live[roomId];
}

function makeRoomId() {
  return crypto.randomBytes(4).toString('hex');
}

function roomSummary(roomId) {
  const room = persisted.rooms[roomId];
  if (!room) return null;
  return {
    roomId,
    ownerEmail: room.ownerEmail,
    memberCount: live[roomId] ? Object.keys(live[roomId].users).length : 0,
    channelCount: Object.keys(room.channels).length
  };
}

// --- Accounts ---

app.post('/api/register', (req, res) => {
  const email = normEmail(req.body.email);
  const requested = (req.body.username || '').trim();
  if (!email || !email.includes('@')) return res.status(400).json({ error: 'Valid email required.' });
  if (!requested) return res.status(400).json({ error: 'Username required.' });

  // Returning account: always resolves to the username on file for that email.
  if (persisted.accounts[email]) {
    return res.json({ username: persisted.accounts[email], email });
  }

  const key = normUsername(requested);
  if (persisted.usernameOwners[key] && persisted.usernameOwners[key] !== email) {
    return res.status(409).json({ error: 'That username is already taken. Please choose another.' });
  }

  persisted.accounts[email] = requested;
  persisted.usernameOwners[key] = email;
  savePersisted();
  res.json({ username: requested, email });
});

// --- Rooms ---

app.get('/api/get-or-create-room', (req, res) => {
  const email = normEmail(req.query.email);
  if (!email) return res.status(400).json({ error: 'email required' });

  if (persisted.ownerRooms[email] && persisted.rooms[persisted.ownerRooms[email]]) {
    return res.json({ roomId: persisted.ownerRooms[email] });
  }

  const roomId = makeRoomId();
  ensureRoomPersisted(roomId, email);
  persisted.ownerRooms[email] = roomId;
  savePersisted();
  res.json({ roomId });
});

app.get('/api/my-rooms', (req, res) => {
  const email = normEmail(req.query.email);
  const roomId = persisted.ownerRooms[email];
  if (!roomId || !persisted.rooms[roomId]) return res.json({ rooms: [] });
  res.json({ rooms: [roomSummary(roomId)] });
});

app.get('/api/all-rooms', (req, res) => {
  const email = normEmail(req.query.email);
  if (email !== HOST_EMAIL) return res.status(403).json({ error: 'Not authorized' });
  res.json({ rooms: Object.keys(persisted.rooms).map(roomSummary) });
});

app.post('/api/delete-room', (req, res) => {
  const requester = normEmail(req.body.requesterEmail);
  const { roomId } = req.body;
  if (requester !== HOST_EMAIL) return res.status(403).json({ error: 'Not authorized' });
  if (!persisted.rooms[roomId]) return res.status(404).json({ error: 'Room not found' });

  io.to(roomId).emit('room-deleted');
  delete persisted.rooms[roomId];
  Object.keys(persisted.ownerRooms).forEach(e => {
    if (persisted.ownerRooms[e] === roomId) delete persisted.ownerRooms[e];
  });
  savePersisted();
  delete live[roomId];
  res.json({ ok: true });
});

app.post('/api/ban-user', (req, res) => {
  const requester = normEmail(req.body.requesterEmail);
  const { roomId, targetEmail } = req.body;
  if (requester !== HOST_EMAIL) return res.status(403).json({ error: 'Not authorized' });
  const room = persisted.rooms[roomId];
  if (!room) return res.status(404).json({ error: 'Room not found' });

  const te = normEmail(targetEmail);
  if (!room.banned.includes(te)) room.banned.push(te);
  savePersisted();

  const liveRoom = live[roomId];
  if (liveRoom) {
    Object.entries(liveRoom.users).forEach(([sid, u]) => {
      if (u.email === te) {
        io.to(sid).emit('banned');
        io.sockets.sockets.get(sid)?.leave(roomId);
        delete liveRoom.users[sid];
        delete liveRoom.memberChannel[sid];
      }
    });
    broadcastState(roomId);
  }
  res.json({ ok: true });
});

function broadcastState(roomId) {
  const room = persisted.rooms[roomId];
  const liveRoom = live[roomId];
  if (!room || !liveRoom) return;
  io.to(roomId).emit('state', {
    users: Object.entries(liveRoom.users).map(([id, u]) => ({
      id, username: u.username, isHost: u.isHost,
      channel: liveRoom.memberChannel[id] || null,
      muted: !!u.muted
    })),
    channels: Object.entries(room.channels).map(([id, c]) => ({ id, name: c.name }))
  });
}

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('join-room', ({ roomId, email }) => {
    const normalizedEmail = normEmail(email);
    const username = persisted.accounts[normalizedEmail] || 'Unknown';
    const room = ensureRoomPersisted(roomId, null);
    const liveRoom = ensureLive(roomId);

    if (room.banned.includes(normalizedEmail)) {
      socket.emit('banned');
      return;
    }

    currentRoom = roomId;
    socket.join(roomId);

    const isHost = normalizedEmail === HOST_EMAIL;
    liveRoom.users[socket.id] = { username, email: normalizedEmail, isHost, muted: false };

    socket.emit('joined', { selfId: socket.id, isHost, roomId, isOwner: room.ownerEmail === normalizedEmail });
    broadcastState(roomId);
    socket.to(roomId).emit('chat-system', `${username} joined`);
  });

  socket.on('chat-message', ({ message }) => {
    if (!currentRoom) return;
    const liveRoom = live[currentRoom];
    const user = liveRoom?.users[socket.id];
    if (!user) return;
    io.to(currentRoom).emit('chat-message', { username: user.username, message, ts: Date.now() });
  });

  socket.on('create-channel', ({ name }) => {
    if (!currentRoom) return;
    const room = persisted.rooms[currentRoom];
    const user = live[currentRoom]?.users[socket.id];
    if (!room || !user?.isHost) return;
    const channelId = crypto.randomBytes(3).toString('hex');
    room.channels[channelId] = { name: (name || 'Channel').slice(0, 30) };
    savePersisted();
    broadcastState(currentRoom);
  });

  socket.on('delete-channel', ({ channelId }) => {
    if (!currentRoom || channelId === 'general') return;
    const room = persisted.rooms[currentRoom];
    const liveRoom = live[currentRoom];
    const user = liveRoom?.users[socket.id];
    if (!room || !user?.isHost) return;
    delete room.channels[channelId];
    savePersisted();
    Object.keys(liveRoom.memberChannel).forEach(id => {
      if (liveRoom.memberChannel[id] === channelId) {
        liveRoom.memberChannel[id] = null;
        io.to(id).emit('force-leave-voice');
      }
    });
    broadcastState(currentRoom);
  });

  socket.on('voice-join', ({ channelId }) => {
    if (!currentRoom) return;
    const room = persisted.rooms[currentRoom];
    const liveRoom = live[currentRoom];
    if (!room?.channels[channelId]) return;
    const existingPeers = Object.keys(liveRoom.memberChannel).filter(
      id => liveRoom.memberChannel[id] === channelId && id !== socket.id
    );
    liveRoom.memberChannel[socket.id] = channelId;
    existingPeers.forEach(peerId => io.to(peerId).emit('voice-peer-joined', { id: socket.id }));
    broadcastState(currentRoom);
  });

  socket.on('voice-leave', () => {
    if (!currentRoom) return;
    const liveRoom = live[currentRoom];
    if (!liveRoom) return;
    const channelId = liveRoom.memberChannel[socket.id];
    liveRoom.memberChannel[socket.id] = null;
    if (channelId) {
      Object.keys(liveRoom.memberChannel).forEach(id => {
        if (liveRoom.memberChannel[id] === channelId) {
          io.to(id).emit('voice-peer-left', { id: socket.id });
        }
      });
    }
    broadcastState(currentRoom);
  });

  socket.on('voice-signal', ({ to, data }) => {
    io.to(to).emit('voice-signal', { from: socket.id, data });
  });

  socket.on('voice-mute', ({ muted }) => {
    if (!currentRoom) return;
    const user = live[currentRoom]?.users[socket.id];
    if (!user) return;
    user.muted = muted;
    broadcastState(currentRoom);
  });

  socket.on('kick-user', ({ targetId }) => {
    if (!currentRoom) return;
    const liveRoom = live[currentRoom];
    if (!liveRoom?.users[socket.id]?.isHost) return;
    io.to(targetId).emit('kicked');
    io.sockets.sockets.get(targetId)?.leave(currentRoom);
    delete liveRoom.users[targetId];
    delete liveRoom.memberChannel[targetId];
    broadcastState(currentRoom);
  });

  socket.on('ban-user', ({ targetId }) => {
    if (!currentRoom) return;
    const room = persisted.rooms[currentRoom];
    const liveRoom = live[currentRoom];
    if (!liveRoom?.users[socket.id]?.isHost) return;
    const target = liveRoom.users[targetId];
    if (target && !room.banned.includes(target.email)) {
      room.banned.push(target.email);
      savePersisted();
    }
    io.to(targetId).emit('banned');
    io.sockets.sockets.get(targetId)?.leave(currentRoom);
    delete liveRoom.users[targetId];
    delete liveRoom.memberChannel[targetId];
    broadcastState(currentRoom);
  });

  socket.on('disconnect', () => {
    if (!currentRoom || !live[currentRoom]) return;
    const liveRoom = live[currentRoom];
    const user = liveRoom.users[socket.id];
    const channelId = liveRoom.memberChannel[socket.id];
    delete liveRoom.users[socket.id];
    delete liveRoom.memberChannel[socket.id];

    if (channelId) {
      Object.keys(liveRoom.memberChannel).forEach(id => {
        if (liveRoom.memberChannel[id] === channelId) {
          io.to(id).emit('voice-peer-left', { id: socket.id });
        }
      });
    }

    if (user) socket.to(currentRoom).emit('chat-system', `${user.username} left`);
    broadcastState(currentRoom);
    // Rooms are NEVER auto-deleted here — only via /api/delete-room by the host.
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
