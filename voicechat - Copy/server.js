try { require('dotenv').config(); } catch (e) { /* dotenv optional in production */ }
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// The ONLY email that is ever granted host powers. Set this via environment
// variable when you deploy (e.g. HOST_EMAIL=you@example.com). Falls back to
// the value below for local testing.
const HOST_EMAIL = (process.env.HOST_EMAIL || 'you@example.com').toLowerCase();

// rooms[roomId] = {
//   users: { socketId: { username, email, isHost, muted } },
//   banned: Set(emails),
//   channels: { channelId: { name } },
//   memberChannel: { socketId: channelId }   // which voice channel each user is in (or null)
// }
const rooms = {};

function makeRoomId() {
  return crypto.randomBytes(4).toString('hex');
}

function defaultChannels() {
  return { general: { name: 'General' } };
}

function ensureRoom(roomId) {
  if (!rooms[roomId]) {
    rooms[roomId] = {
      users: {},
      banned: new Set(),
      channels: defaultChannels(),
      memberChannel: {}
    };
  }
  return rooms[roomId];
}

app.get('/api/create-room', (req, res) => {
  const roomId = makeRoomId();
  ensureRoom(roomId);
  res.json({ roomId });
});

function broadcastState(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  io.to(roomId).emit('state', {
    users: Object.entries(room.users).map(([id, u]) => ({
      id, username: u.username, isHost: u.isHost,
      channel: room.memberChannel[id] || null,
      muted: !!u.muted
    })),
    channels: Object.entries(room.channels).map(([id, c]) => ({ id, name: c.name }))
  });
}

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('join-room', ({ roomId, username, email }) => {
    const room = ensureRoom(roomId);
    const normalizedEmail = (email || '').toLowerCase();

    if (room.banned.has(normalizedEmail)) {
      socket.emit('banned');
      return;
    }

    currentRoom = roomId;
    socket.join(roomId);

    const isHost = normalizedEmail === HOST_EMAIL;
    room.users[socket.id] = { username, email: normalizedEmail, isHost, muted: false };

    socket.emit('joined', { selfId: socket.id, isHost, roomId });
    broadcastState(roomId);
    socket.to(roomId).emit('chat-system', `${username} joined`);
  });

  socket.on('chat-message', ({ message }) => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    const user = room.users[socket.id];
    if (!user) return;
    io.to(currentRoom).emit('chat-message', { username: user.username, message, ts: Date.now() });
  });

  // --- Voice channels ---
  socket.on('create-channel', ({ name }) => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    const user = room.users[socket.id];
    if (!user || !user.isHost) return; // host only
    const channelId = crypto.randomBytes(3).toString('hex');
    room.channels[channelId] = { name: (name || 'Channel').slice(0, 30) };
    broadcastState(currentRoom);
  });

  socket.on('delete-channel', ({ channelId }) => {
    if (!currentRoom || channelId === 'general') return;
    const room = rooms[currentRoom];
    const user = room.users[socket.id];
    if (!user || !user.isHost) return;
    delete room.channels[channelId];
    Object.keys(room.memberChannel).forEach(id => {
      if (room.memberChannel[id] === channelId) {
        room.memberChannel[id] = null;
        io.to(id).emit('force-leave-voice');
      }
    });
    broadcastState(currentRoom);
  });

  socket.on('voice-join', ({ channelId }) => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    if (!room.channels[channelId]) return;

    const existingPeers = Object.keys(room.memberChannel).filter(
      id => room.memberChannel[id] === channelId && id !== socket.id
    );
    room.memberChannel[socket.id] = channelId;
    existingPeers.forEach(peerId => {
      io.to(peerId).emit('voice-peer-joined', { id: socket.id });
    });
    broadcastState(currentRoom);
  });

  socket.on('voice-leave', () => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    const channelId = room.memberChannel[socket.id];
    room.memberChannel[socket.id] = null;
    if (channelId) {
      Object.keys(room.memberChannel).forEach(id => {
        if (room.memberChannel[id] === channelId) {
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
    const room = rooms[currentRoom];
    const user = room.users[socket.id];
    if (!user) return;
    user.muted = muted;
    broadcastState(currentRoom);
  });

  // --- Host moderation ---
  socket.on('kick-user', ({ targetId }) => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    if (!room.users[socket.id]?.isHost) return;
    io.to(targetId).emit('kicked');
    io.sockets.sockets.get(targetId)?.leave(currentRoom);
    delete room.users[targetId];
    delete room.memberChannel[targetId];
    broadcastState(currentRoom);
  });

  socket.on('ban-user', ({ targetId }) => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    if (!room.users[socket.id]?.isHost) return;
    const target = room.users[targetId];
    if (target) room.banned.add(target.email);
    io.to(targetId).emit('banned');
    io.sockets.sockets.get(targetId)?.leave(currentRoom);
    delete room.users[targetId];
    delete room.memberChannel[targetId];
    broadcastState(currentRoom);
  });

  socket.on('disconnect', () => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    const user = room.users[socket.id];
    const channelId = room.memberChannel[socket.id];
    delete room.users[socket.id];
    delete room.memberChannel[socket.id];

    if (channelId) {
      Object.keys(room.memberChannel).forEach(id => {
        if (room.memberChannel[id] === channelId) {
          io.to(id).emit('voice-peer-left', { id: socket.id });
        }
      });
    }

    if (user) socket.to(currentRoom).emit('chat-system', `${user.username} left`);
    broadcastState(currentRoom);

    if (Object.keys(room.users).length === 0) {
      delete rooms[currentRoom];
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
