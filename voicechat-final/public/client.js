const joinScreen = document.getElementById('join-screen');
const homeScreen = document.getElementById('home-screen');
const roomScreen = document.getElementById('room-screen');

const usernameInput = document.getElementById('username');
const emailInput = document.getElementById('email');
const joinBtn = document.getElementById('join-btn');
const joinError = document.getElementById('join-error');

const homeGreeting = document.getElementById('home-greeting');
const logoutBtn = document.getElementById('logout-btn');
const enterMyRoomBtn = document.getElementById('enter-my-room-btn');
const allRoomsSection = document.getElementById('all-rooms-section');
const allRoomsList = document.getElementById('all-rooms-list');

const roomLabel = document.getElementById('room-label');
const shareBtn = document.getElementById('share-btn');
const leaveRoomBtn = document.getElementById('leave-room-btn');
const muteBtn = document.getElementById('mute-btn');
const userListEl = document.getElementById('user-list');
const channelListEl = document.getElementById('channel-list');
const addChannelBtn = document.getElementById('add-channel-btn');
const deleteRoomBtn = document.getElementById('delete-room-btn');
const toggleSidebarBtn = document.getElementById('toggle-sidebar-btn');
const sidebarEl = document.querySelector('.sidebar');
const messagesEl = document.getElementById('messages');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');

const IDENTITY_KEY = 'roomline_identity';

let socket = null;
let selfId = null;
let isHost = false;
let currentRoomId = null;
let currentVoiceChannel = null;
let isMuted = false;
let localStream = null;
let identity = null; // { username, email }
const peerConnections = {};

const STUN_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

function getRoomIdFromUrl() {
  return new URLSearchParams(window.location.search).get('room');
}

function showScreen(el) {
  [joinScreen, homeScreen, roomScreen].forEach(s => s.classList.add('hidden'));
  el.classList.remove('hidden');
}

function saveIdentity(id) {
  identity = id;
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(id));
}

function loadIdentity() {
  try {
    return JSON.parse(localStorage.getItem(IDENTITY_KEY) || 'null');
  } catch (e) {
    return null;
  }
}

function clearIdentity() {
  identity = null;
  localStorage.removeItem(IDENTITY_KEY);
}

// --- Boot sequence ---
(function init() {
  identity = loadIdentity();
  const roomIdFromUrl = getRoomIdFromUrl();

  if (identity) {
    if (roomIdFromUrl) {
      enterRoom(roomIdFromUrl, identity.email);
    } else {
      showHome();
    }
  } else {
    showScreen(joinScreen);
  }
})();

joinBtn.addEventListener('click', async () => {
  const username = usernameInput.value.trim();
  const email = emailInput.value.trim();
  if (!username || !email || !email.includes('@')) {
    joinError.textContent = 'Enter a valid username and email.';
    return;
  }
  joinError.textContent = '';

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email })
    });
    const data = await res.json();
    if (!res.ok) {
      joinError.textContent = data.error || 'Something went wrong.';
      return;
    }
    saveIdentity({ username: data.username, email: data.email });

    const roomIdFromUrl = getRoomIdFromUrl();
    if (roomIdFromUrl) {
      enterRoom(roomIdFromUrl, data.email);
    } else {
      showHome();
    }
  } catch (e) {
    joinError.textContent = 'Could not reach the server. Try again.';
  }
});

// --- Home / dashboard ---
async function showHome() {
  showScreen(homeScreen);
  homeGreeting.textContent = `Welcome, ${identity.username}`;

  const allRes = await fetch(`/api/all-rooms?email=${encodeURIComponent(identity.email)}`);
  if (allRes.ok) {
    const data = await allRes.json();
    allRoomsSection.classList.remove('hidden');
    renderAllRooms(data.rooms);
  } else {
    allRoomsSection.classList.add('hidden');
  }
}

function renderAllRooms(rooms) {
  allRoomsList.innerHTML = '';
  if (!rooms.length) {
    const li = document.createElement('li');
    li.textContent = 'No rooms created yet.';
    li.className = 'muted-note';
    allRoomsList.appendChild(li);
    return;
  }
  rooms.forEach(r => {
    const li = document.createElement('li');
    li.className = 'admin-room-row';

    const info = document.createElement('div');
    info.innerHTML = `<strong>${r.ownerEmail || 'unknown'}</strong><br><span class="muted-note">${r.memberCount} online · ${r.channelCount} channel(s)</span>`;
    li.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'admin-actions';

    const enterBtn = document.createElement('button');
    enterBtn.textContent = 'Enter';
    enterBtn.onclick = () => {
      window.history.replaceState({}, '', `${window.location.origin}${window.location.pathname}?room=${r.roomId}`);
      enterRoom(r.roomId, identity.email);
    };

    const banBtn = document.createElement('button');
    banBtn.textContent = 'Ban user';
    banBtn.onclick = async () => {
      const targetEmail = prompt('Email address to ban from this room:');
      if (!targetEmail) return;
      await fetch('/api/ban-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: r.roomId, requesterEmail: identity.email, targetEmail })
      });
      showHome();
    };

    const delBtn = document.createElement('button');
    delBtn.textContent = 'Delete';
    delBtn.className = 'danger-inline';
    delBtn.onclick = async () => {
      if (!confirm(`Permanently delete this room (owner: ${r.ownerEmail})? This cannot be undone.`)) return;
      await fetch('/api/delete-room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: r.roomId, requesterEmail: identity.email })
      });
      showHome();
    };

    actions.appendChild(enterBtn);
    actions.appendChild(banBtn);
    actions.appendChild(delBtn);
    li.appendChild(actions);
    allRoomsList.appendChild(li);
  });
}

enterMyRoomBtn.addEventListener('click', async () => {
  const res = await fetch(`/api/get-or-create-room?email=${encodeURIComponent(identity.email)}`);
  const data = await res.json();
  window.history.replaceState({}, '', `${window.location.origin}${window.location.pathname}?room=${data.roomId}`);
  enterRoom(data.roomId, identity.email);
});

logoutBtn.addEventListener('click', () => {
  clearIdentity();
  window.location.href = window.location.pathname;
});

// --- Room ---
function enterRoom(roomId, email) {
  currentRoomId = roomId;
  socket = io();

  socket.on('joined', ({ selfId: id, isHost: host }) => {
    selfId = id;
    isHost = host;
    showScreen(roomScreen);
    roomLabel.textContent = `Room ${roomId}` + (isHost ? ' (you are host)' : '');
    if (isHost) {
      addChannelBtn.classList.remove('hidden');
      deleteRoomBtn.classList.remove('hidden');
    }
  });

  socket.on('room-deleted', () => {
    alert('This room has been permanently deleted by the host.');
    backToHome();
  });
  socket.on('banned', () => {
    alert('You have been banned from this room.');
    backToHome();
  });
  socket.on('kicked', () => {
    alert('You have been removed from this room.');
    backToHome();
  });
  socket.on('force-leave-voice', () => leaveVoice());

  socket.on('state', (state) => {
    renderChannels(state);
    renderUserList(state);
  });

  socket.on('chat-message', ({ username, message }) => addMessage(username, message));
  socket.on('chat-system', (text) => addSystemMessage(text));

  socket.on('voice-peer-joined', ({ id }) => {
    if (currentVoiceChannel) createPeerConnection(id, true);
  });
  socket.on('voice-peer-left', ({ id }) => {
    if (peerConnections[id]) { peerConnections[id].close(); delete peerConnections[id]; }
    removeAudioEl(id);
  });
  socket.on('voice-signal', async ({ from, data }) => {
    let pc = peerConnections[from];
    if (!pc) pc = createPeerConnection(from, false);
    if (data.type === 'offer') {
      await pc.setRemoteDescription(new RTCSessionDescription(data));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('voice-signal', { to: from, data: pc.localDescription });
    } else if (data.type === 'answer') {
      await pc.setRemoteDescription(new RTCSessionDescription(data));
    } else if (data.candidate) {
      try { await pc.addIceCandidate(data); } catch (e) {}
    }
  });

  socket.emit('join-room', { roomId, email });
}

function backToHome() {
  if (socket) { socket.disconnect(); socket = null; }
  window.history.replaceState({}, '', window.location.pathname);
  showHome();
}

leaveRoomBtn.addEventListener('click', () => {
  leaveVoice();
  backToHome();
});

function renderChannels(state) {
  channelListEl.innerHTML = '';
  state.channels.forEach(ch => {
    const members = state.users.filter(u => u.channel === ch.id);
    const li = document.createElement('li');
    li.className = 'channel-item' + (currentVoiceChannel === ch.id ? ' active-channel' : '');

    const row = document.createElement('div');
    row.className = 'channel-row';
    const label = document.createElement('span');
    label.textContent = `🔊 ${ch.name}`;
    label.className = 'channel-label';
    label.onclick = () => toggleVoiceChannel(ch.id);
    row.appendChild(label);

    if (isHost && ch.id !== 'general') {
      const delBtn = document.createElement('button');
      delBtn.textContent = '✕';
      delBtn.className = 'channel-del';
      delBtn.onclick = () => socket.emit('delete-channel', { channelId: ch.id });
      row.appendChild(delBtn);
    }
    li.appendChild(row);

    if (members.length) {
      const memberList = document.createElement('div');
      memberList.className = 'channel-members';
      memberList.textContent = members.map(m => (m.muted ? '🔇 ' : '') + m.username).join(', ');
      li.appendChild(memberList);
    }
    channelListEl.appendChild(li);
  });
}

async function toggleVoiceChannel(channelId) {
  if (currentVoiceChannel === channelId) { leaveVoice(); return; }
  if (currentVoiceChannel) leaveVoiceInternal();
  if (!localStream) {
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      alert('Microphone permission denied.');
      return;
    }
  }
  currentVoiceChannel = channelId;
  muteBtn.classList.remove('hidden');
  socket.emit('voice-join', { channelId });
}

function leaveVoiceInternal() {
  Object.keys(peerConnections).forEach(id => {
    peerConnections[id].close();
    delete peerConnections[id];
    removeAudioEl(id);
  });
  if (socket) socket.emit('voice-leave');
  currentVoiceChannel = null;
}

function leaveVoice() {
  leaveVoiceInternal();
  muteBtn.classList.add('hidden');
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }
  isMuted = false;
  muteBtn.textContent = '🎤 Mute';
}

muteBtn.addEventListener('click', () => {
  if (!localStream) return;
  isMuted = !isMuted;
  localStream.getAudioTracks().forEach(t => t.enabled = !isMuted);
  muteBtn.textContent = isMuted ? '🔇 Unmute' : '🎤 Mute';
  socket.emit('voice-mute', { muted: isMuted });
});

addChannelBtn.addEventListener('click', () => {
  const name = prompt('Channel name?');
  if (name && name.trim()) socket.emit('create-channel', { name: name.trim() });
});

deleteRoomBtn.addEventListener('click', async () => {
  if (!confirm('Permanently delete this room? Everyone will be disconnected and the link will stop working. This cannot be undone.')) return;
  await fetch('/api/delete-room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId: currentRoomId, requesterEmail: identity.email })
  });
});

toggleSidebarBtn.addEventListener('click', () => {
  sidebarEl.classList.toggle('sidebar-open');
});

function renderUserList(state) {
  userListEl.innerHTML = '';
  state.users.forEach(u => {
    const li = document.createElement('li');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = u.username + (u.muted && u.channel ? ' 🔇' : '');
    li.appendChild(nameSpan);

    if (u.isHost) {
      const badge = document.createElement('span');
      badge.className = 'host-badge';
      badge.textContent = 'HOST';
      li.appendChild(badge);
    }

    if (isHost && u.id !== selfId) {
      const modDiv = document.createElement('div');
      modDiv.className = 'mod-btns';
      const kickBtn = document.createElement('button');
      kickBtn.textContent = 'Kick';
      kickBtn.onclick = () => socket.emit('kick-user', { targetId: u.id });
      const banBtn = document.createElement('button');
      banBtn.textContent = 'Ban';
      banBtn.onclick = () => socket.emit('ban-user', { targetId: u.id });
      modDiv.appendChild(kickBtn);
      modDiv.appendChild(banBtn);
      li.appendChild(modDiv);
    }
    userListEl.appendChild(li);
  });
}

function addMessage(username, message) {
  const div = document.createElement('div');
  div.className = 'msg';
  const author = document.createElement('span');
  author.className = 'author';
  author.textContent = username + ':';
  div.appendChild(author);
  div.appendChild(document.createTextNode(message));
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function addSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'msg system';
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const message = chatInput.value.trim();
  if (!message) return;
  socket.emit('chat-message', { message });
  chatInput.value = '';
});

shareBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(window.location.href);
  shareBtn.textContent = 'Copied!';
  setTimeout(() => shareBtn.textContent = 'Copy invite link', 1500);
});

function createPeerConnection(peerId, isInitiator) {
  const pc = new RTCPeerConnection(STUN_SERVERS);
  peerConnections[peerId] = pc;
  if (localStream) localStream.getTracks().forEach(track => pc.addTrack(track, localStream));

  pc.onicecandidate = (e) => {
    if (e.candidate) socket.emit('voice-signal', { to: peerId, data: e.candidate });
  };
  pc.ontrack = (e) => addAudioEl(peerId, e.streams[0]);

  if (isInitiator) {
    pc.onnegotiationneeded = async () => {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('voice-signal', { to: peerId, data: pc.localDescription });
    };
  }
  return pc;
}

function addAudioEl(id, stream) {
  removeAudioEl(id);
  const audio = document.createElement('audio');
  audio.id = `audio-${id}`;
  audio.autoplay = true;
  audio.srcObject = stream;
  document.body.appendChild(audio);
}

function removeAudioEl(id) {
  const el = document.getElementById(`audio-${id}`);
  if (el) el.remove();
}
