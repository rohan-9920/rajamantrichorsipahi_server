const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());

const cors = require("cors");

app.use(cors({
  origin: "*",
  methods: ["GET", "POST"]
}));

const clientDir = path.join(__dirname, '..', 'client');
app.use(express.static(clientDir));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const rooms = {};

const ROLES = [
  { key: 'RAJA', name: 'Raja', title: 'King', icon: '👑', points: 1000 },
  { key: 'MANTRI', name: 'Mantri', title: 'Minister', icon: '🎩', points: 800 },
  { key: 'SIPAHI', name: 'Sipahi', title: 'Police', icon: '👮', points: 500 },
  { key: 'CHOR', name: 'Chor', title: 'Thief', icon: '🥷', points: 0 }
];

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms[code] ? generateRoomCode() : code;
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sanitizeAvatar(avatar) {
  if (typeof avatar !== 'string') return '👑';
  // Allow short emoji/preset strings or safe image data URLs (capped to avoid huge payloads)
  if (avatar.startsWith('data:image/') && avatar.length < 350000) return avatar;
  if (avatar.length <= 16) return avatar;
  return '👑';
}

function clearRoomTimers(room) {
  if (room.countdownTimer) clearInterval(room.countdownTimer);
  if (room.mantriTimeout) clearTimeout(room.mantriTimeout);
  room.countdownTimer = null;
  room.mantriTimeout = null;
}

function broadcastRoomState(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  room.players.forEach((player) => {
    const sanitizedPlayers = room.players.map((p) => {
      const canSeeRole =
        p.id === player.id ||
        room.phase === 'ROUND_END' ||
        (p.role && room.revealedRoles.includes(p.role.key));

      return {
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        seat: p.seat,
        score: p.score,
        hasPicked: !!p.role,
        role: canSeeRole ? p.role : null,
        isHost: p.id === room.hostId
      };
    });

    io.to(player.id).emit('roomState', {
      roomCode: room.code,
      phase: room.phase,
      mode: room.mode,
      round: room.round,
      deckRemaining: room.deck.map((_, idx) => idx),
      players: sanitizedPlayers,
      history: room.history,
      lastResult: room.lastResult
    });
  });
}

function startRevealSequence(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  clearRoomTimers(room);
  room.phase = 'COUNTDOWN';
  broadcastRoomState(roomCode);

  let secondsLeft = 5;
  io.to(roomCode).emit('countdown', secondsLeft);

  room.countdownTimer = setInterval(() => {
    secondsLeft--;
    if (secondsLeft > 0) {
      io.to(roomCode).emit('countdown', secondsLeft);
    } else {
      clearInterval(room.countdownTimer);
      room.countdownTimer = null;

      room.phase = 'RAJA_REVEAL';
      room.revealedRoles = ['RAJA'];
      io.to(roomCode).emit('announcement', {
        speaker: 'RAJA',
        text: 'Mera Mantri Kaun?'
      });
      broadcastRoomState(roomCode);

      room.mantriTimeout = setTimeout(() => {
        if (!rooms[roomCode]) return;
        room.phase = 'MANTRI_GUESS';
        room.revealedRoles = ['RAJA', 'MANTRI'];
        io.to(roomCode).emit('announcement', {
          speaker: 'MANTRI',
          text: 'Ji Maharaj! Identify the Chor.'
        });
        broadcastRoomState(roomCode);
      }, 2500);
    }
  }, 1000);
}

io.on('connection', (socket) => {
  socket.on('createRoom', ({ playerName, avatar } = {}) => {
    const name = (playerName || 'Player 1').trim().slice(0, 18);
    const roomCode = generateRoomCode();
    rooms[roomCode] = {
      code: roomCode,
      hostId: socket.id,
      phase: 'LOBBY',
      mode: 'PICK',
      round: 0,
      deck: [],
      revealedRoles: [],
      lastResult: null,
      history: [],
      countdownTimer: null,
      mantriTimeout: null,
      players: [
        {
          id: socket.id,
          name,
          avatar: sanitizeAvatar(avatar),
          seat: 0,
          score: 0,
          role: null
        }
      ]
    };

    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.emit('joinedRoom', { roomCode, playerId: socket.id });
    broadcastRoomState(roomCode);
  });

  socket.on('joinRoom', ({ roomCode, playerName, avatar } = {}) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];

    if (!room) return socket.emit('errorMsg', 'Room not found.');
    if (room.players.length >= 4) return socket.emit('errorMsg', 'Room is full (4/4 players).');
    if (room.phase !== 'LOBBY') return socket.emit('errorMsg', 'Game already in progress.');

    const takenSeats = room.players.map((p) => p.seat);
    const nextSeat = [0, 1, 2, 3].find((s) => !takenSeats.includes(s));
    const name = (playerName || `Player ${nextSeat + 1}`).trim().slice(0, 18);

    room.players.push({
      id: socket.id,
      name,
      avatar: sanitizeAvatar(avatar),
      seat: nextSeat,
      score: 0,
      role: null
    });

    socket.join(code);
    socket.data.roomCode = code;
    socket.emit('joinedRoom', { roomCode: code, playerId: socket.id });
    broadcastRoomState(code);
  });

  socket.on('updateProfile', ({ playerName, avatar } = {}) => {
    const room = rooms[socket.data.roomCode];
    if (!room) return;
    const player = room.players.find((p) => p.id === socket.id);
    if (!player) return;

    if (typeof playerName === 'string' && playerName.trim()) {
      player.name = playerName.trim().slice(0, 18);
    }
    if (avatar !== undefined) {
      player.avatar = sanitizeAvatar(avatar);
    }
    broadcastRoomState(room.code);
  });

  socket.on('startRound', ({ mode }) => {
    const room = rooms[socket.data.roomCode];
    if (!room || room.hostId !== socket.id) return;
    if (room.players.length !== 4) {
      return socket.emit('errorMsg', 'Need exactly 4 players to start.');
    }

    clearRoomTimers(room);
    room.round += 1;
    room.mode = mode === 'RANDOM' ? 'RANDOM' : 'PICK';
    room.revealedRoles = [];
    room.lastResult = null;
    room.players.forEach((p) => (p.role = null));

    const shuffledRoles = shuffle(ROLES);

    if (room.mode === 'RANDOM') {
      room.deck = [];
      room.players.forEach((p, idx) => {
        p.role = shuffledRoles[idx];
      });
      startRevealSequence(room.code);
    } else {
      room.deck = shuffledRoles;
      room.phase = 'PICKING';
      broadcastRoomState(room.code);
    }
  });

  socket.on('pickCard', ({ cardIndex }) => {
    const room = rooms[socket.data.roomCode];
    if (!room || room.phase !== 'PICKING') return;

    const player = room.players.find((p) => p.id === socket.id);
    if (!player || player.role) return;
    if (cardIndex < 0 || cardIndex >= room.deck.length) return;

    const [pickedRole] = room.deck.splice(cardIndex, 1);
    player.role = pickedRole;

    io.to(room.code).emit('cardPicked', { playerId: player.id, seat: player.seat });

    if (room.players.every((p) => p.role !== null)) {
      startRevealSequence(room.code);
    } else {
      broadcastRoomState(room.code);
    }
  });

  socket.on('guessChor', ({ targetPlayerId }) => {
    const room = rooms[socket.data.roomCode];
    if (!room || room.phase !== 'MANTRI_GUESS') return;

    const mantri = room.players.find((p) => p.id === socket.id);
    if (!mantri || mantri.role?.key !== 'MANTRI') return;

    const target = room.players.find((p) => p.id === targetPlayerId);
    if (!target || ['RAJA', 'MANTRI'].includes(target.role?.key)) return;

    const isCorrect = target.role.key === 'CHOR';
    const raja = room.players.find((p) => p.role.key === 'RAJA');
    const sipahi = room.players.find((p) => p.role.key === 'SIPAHI');
    const chor = room.players.find((p) => p.role.key === 'CHOR');

    raja.score += 1000;
    sipahi.score += 500;

    if (isCorrect) {
      mantri.score += 800;
    } else {
      chor.score += 800;
    }

    room.lastResult = {
      isCorrect,
      mantriName: mantri.name,
      guessedName: target.name,
      chorName: chor.name,
      pointsSwapped: !isCorrect
    };

    room.history.unshift({
      round: room.round,
      raja: raja.name,
      mantri: mantri.name,
      sipahi: sipahi.name,
      chor: chor.name,
      correct: isCorrect
    });

    room.phase = 'ROUND_END';
    room.revealedRoles = ['RAJA', 'MANTRI', 'SIPAHI', 'CHOR'];
    io.to(room.code).emit('roundResult', room.lastResult);
    broadcastRoomState(room.code);
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    const room = rooms[code];
    if (!room) return;

    room.players = room.players.filter((p) => p.id !== socket.id);

    if (room.players.length === 0) {
      clearRoomTimers(room);
      delete rooms[code];
    } else {
      clearRoomTimers(room);
      if (room.hostId === socket.id) {
        room.hostId = room.players[0].id;
      }
      room.phase = 'LOBBY';
      room.deck = [];
      room.revealedRoles = [];
      broadcastRoomState(code);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
