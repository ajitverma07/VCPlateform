const joinScreen = document.getElementById('join-screen');
const roomScreen = document.getElementById('room-screen');
const usernameInput = document.getElementById('username');
const emailInput = document.getElementById('email');
const joinBtn = document.getElementById('join-btn');
const joinError = document.getElementById('join-error');
const roomLabel = document.getElementById('room-label');
const shareBtn = document.getElementById('share-btn');
const muteBtn = document.getElementById('mute-btn');
const userListEl = document.getElementById('user-list');
const channelListEl = document.getElementById('channel-list');
const addChannelBtn = document.getElementById('add-channel-btn');
const messagesEl = document.getElementById('messages');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');

let socket = null;
let selfId = null;
let isHost = false;
let currentVoiceChannel = null;
let isMuted = false;
let localStream = null;
let lastState = { users: [], channels: [] };
const peerConnections = {}; // id -> RTCPeerConnection

const STUN_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

function getRoomIdFromUrl() {
  return new URLSearchParams(window.location.search).get('room');
}

joinBtn.addEventListener('click', async () => {
  const username = usernameInput.value.trim();
  const email = emailInput.value.trim();
  if (!username || !email || !email.includes('@')) {
    joinError.textContent = 'Enter a valid username and email.';
    return;
  }

  let roomId = getRoomIdFromUrl();
  if (!roomId) {
    const res = await fetch('/api/create-room');
    const data = await res.json();
    roomId = data.roomId;
    window.history.replaceState({}, '', `${window.location.origin}${window.location.pathname}?room=${roomId}`);
  }

  enterRoom(roomId, username, email);
});

function enterRoom(roomId, username, email) {
  socket = io();

  socket.on('joined', ({ selfId: id, isHost: host }) => {
    selfId = id;
    isHost = host;
    joinScreen.classList.add('hidden');
    roomScreen.classList.remove('hidden');
    roomLabel.textContent = `Room ${roomId}` + (isHost ? ' (you are host)' : '');
    if (isHost) addChannelBtn.classList.remove('hidden');
  });

  socket.on('banned', () => {
    alert('You have been banned from this room.');
    window.location.href = window.location.pathname;
  });
  socket.on('kicked', () => {
    alert('You have been removed from this room.');
    window.location.href = window.location.pathname;
  });
  socket.on('force-leave-voice', () => leaveVoice());

  socket.on('state', (state) => {
    lastState = state;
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

  socket.emit('join-room', { roomId, username, email });
}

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
  if (currentVoiceChannel === channelId) {
    leaveVoice();
    return;
  }
  if (currentVoiceChannel) {
    leaveVoiceInternal();
  }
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
  socket.emit('voice-leave');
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

  if (localStream) {
    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  }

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
