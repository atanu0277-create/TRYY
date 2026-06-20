// server.js
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { customAlphabet } from 'nanoid';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

// Resolve directory paths for static server in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Import board data safely
import { SAFE_CELL_INDICES, PLAYERS_SETUP } from './public/board-data.js';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = 3000;

// Use custom alphabet for 7-character alphanumeric room codes
const generateRoomCode = customAlphabet('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 7);

// Serve static files from /public directory
app.use(express.static(path.join(__dirname, 'public')));

// In-memory Room Management
// Structure:
// rooms[roomCode] = {
//   code: string,
//   host: string (socketId of host),
//   playerCount: number (2, 3, or 4),
//   started: boolean,
//   completed: boolean,
//   players: Array of player objects,
//   spectators: Set of socketId strings,
//   availableColors: Array of color indices [0, 1, 2, 3],
//   turnTimer: setInterval reference,
//   turnTimeRemaining: number,
//   history: Array of chat messages,
//   game: {
//     currentPlayerIndex: number (color index of active turn),
//     diceRoll: null | number,
//     hasRolled: boolean,
//     consecutiveSixes: number,
//     tokens: { '0': [-1,-1,-1,-1], '1': [-1,-1,-1,-1], etc. (each token: -1 = base, 0-50 = track, 51-55 = home stretch, 56 = finished) },
//     rollsHistory: Array of last 10 rolls: { colorIndex, value }
//     winnerOrder: Array of player objects (who finished 1st, 2nd, 3rd)
//   }
// }
const rooms = {};

// Active player lookup map by playerId -> { roomCode, color }
// Helps fast reconnection of refreshed sockets
const sessionStore = {};

// Clean up helper for rooms
function destroyRoom(roomCode) {
  if (rooms[roomCode]) {
    if (rooms[roomCode].turnTimer) {
      clearInterval(rooms[roomCode].turnTimer);
    }
    delete rooms[roomCode];
    console.log(`[Ludo Server] Room ${roomCode} destroyed and cleaned up.`);
  }
}

// Automatically purge inactive rooms after 5 minutes of inactivity or completed state
setInterval(() => {
  const now = Date.now();
  Object.keys(rooms).forEach(code => {
    const r = rooms[code];
    if (r.completed || (r.players.length === 0 && (!r.spectators || r.spectators.size === 0))) {
      destroyRoom(code);
    }
  });
}, 60000); // Check once per minute

/**
 * Server-side game validation and state transition helpers
 */

// Generate random integer 1-6 using strong cryptographically secure RNG
function rollDiceFair() {
  return crypto.randomInt(1, 7);
}

// Get standard grid-level starting indices on the 52-cell track
const START_CELLS_BY_COLOR = {
  0: PLAYERS_SETUP[0].startIndex, // Red: 0
  1: PLAYERS_SETUP[1].startIndex, // Blue: 13
  2: PLAYERS_SETUP[2].startIndex, // Green: 26
  3: PLAYERS_SETUP[3].startIndex  // Yellow: 39
};

// Check if a cell coordinate on track is safe
function isAbsoluteTrackCellSafe(absoluteTrackIndex) {
  return SAFE_CELL_INDICES.includes(absoluteTrackIndex);
}

// Find absolute index on 52-cell track for a given player's relative track step (0-50)
function getAbsoluteTrackIndex(playerColorIndex, relativeStep) {
  if (relativeStep < 0 || relativeStep > 50) return -1;
  const startIdx = START_CELLS_BY_COLOR[playerColorIndex];
  return (startIdx + relativeStep) % 52;
}

// Check player win condition (all 4 tokens reached home step 56)
function hasPlayerFinished(tokensArray) {
  return tokensArray.every(step => step === 56);
}

// Select the next eligible player index clockwise in the room
function getNextPlayerIndex(room) {
  const currentlyConnectedColors = room.players.map(p => p.color);
  if (currentlyConnectedColors.length <= 1) return room.game.currentPlayerIndex;

  let nextColorIndex = room.game.currentPlayerIndex;
  
  // Try up to 4 potential increments to cycle through colors [0, 1, 2, 3]
  for (let i = 1; i <= 4; i++) {
    const candidate = (room.game.currentPlayerIndex + i) % 4;
    // Verify candidate is assigned to a player in this room
    const player = room.players.find(p => p.color === candidate);
    if (player && player.connected) {
      // Check if they haven't finished already
      if (!hasPlayerFinished(room.game.tokens[candidate])) {
        nextColorIndex = candidate;
        break;
      }
    }
  }
  return nextColorIndex;
}

// Main logic to determine if a move is valid
function getMovableTokens(playerColorIndex, diceValue, tokens) {
  const playerTokens = tokens[playerColorIndex];
  const movable = [];

  for (let i = 0; i < 4; i++) {
    const step = playerTokens[i];

    if (step === 56) {
      // Token is already home/finished
      continue;
    }

    if (step === -1) {
      // Token is in base, requires a 6 to release to step index 0
      if (diceValue === 6) {
        // Can move if there is no own token already at step 0
        const ownTokenAtStep0 = playerTokens.some(otherStep => otherStep === 0);
        if (!ownTokenAtStep0) {
          movable.push(i);
        }
      }
    } else {
      // Normal token on path or home stretch
      const targetStep = step + diceValue;
      if (targetStep <= 56) {
        // Must not land on own token
        const ownTokenAtTarget = playerTokens.some(otherStep => otherStep === targetStep);
        if (!ownTokenAtTarget || targetStep === 56) {
          // Own tokens can accumulate in finishing cell
          movable.push(i);
        }
      }
    }
  }

  return movable;
}

// Advance Turn countdown timer
function startTurnCountdown(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  if (room.turnTimer) {
    clearInterval(room.turnTimer);
  }

  room.turnTimeRemaining = 30; // 30 seconds turn timer

  io.to(roomCode).emit('your-turn', {
    playerIndex: room.game.currentPlayerIndex,
    timerSeconds: room.turnTimeRemaining
  });

  room.turnTimer = setInterval(() => {
    if (!rooms[roomCode]) {
      clearInterval(room.turnTimer);
      return;
    }

    room.turnTimeRemaining--;

    // Broadcast tick updates to all clients in the room
    io.to(roomCode).emit('timer-tick', {
      playerIndex: room.game.currentPlayerIndex,
      secondsLeft: room.turnTimeRemaining
    });

    if (room.turnTimeRemaining <= 0) {
      clearInterval(room.turnTimer);
      handleTurnTimeout(roomCode);
    }
  }, 1000);
}

// Timeout auto-skips player turn
function handleTurnTimeout(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  const activeColor = room.game.currentPlayerIndex;
  console.log(`[Ludo Server] Room ${roomCode}: Turn timeout for Player color ${activeColor}`);

  // Reset roll states for turn cycling
  room.game.hasRolled = false;
  room.game.diceRoll = null;
  room.game.consecutiveSixes = 0;

  // Move directly to next player
  room.game.currentPlayerIndex = getNextPlayerIndex(room);
  startTurnCountdown(roomCode);
}

// Send complete room information to room players
function broadcastRoomUpdate(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  const payload = {
    code: room.code,
    host: room.host,
    playerCount: room.playerCount,
    started: room.started,
    completed: room.completed,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      ready: p.ready,
      connected: p.connected,
      rank: p.rank,
      stats: p.stats
    })),
    availableColors: room.availableColors,
    spectatorCount: room.spectators ? room.spectators.size : 0,
    game: room.started ? {
      currentPlayerIndex: room.game.currentPlayerIndex,
      diceRoll: room.game.diceRoll,
      hasRolled: room.game.hasRolled,
      tokens: room.game.tokens,
      rollsHistory: room.game.rollsHistory,
      winnerOrder: room.game.winnerOrder
    } : null,
    chatHistory: room.history.slice(-50) // Send last 50 chat messages
  };

  io.to(roomCode).emit('room-update', payload);
}

/**
 * Socket.IO Real-time network interfaces
 */
io.on('connection', (socket) => {
  console.log(`[Ludo Server] Socket connected: ${socket.id}`);

  // CREATE ROOM
  socket.on('create-room', ({ playerName, color, playerCount }) => {
    // Validate inputs
    const limit = parseInt(playerCount, 10);
    if (![2, 3, 4].includes(limit)) return socket.emit('error-msg', 'Invalid player count');
    const nameStr = (playerName || '').trim().substring(0, 12) || 'Host';
    const chosenColor = parseInt(color, 10);
    if (![0, 1, 2, 3].includes(chosenColor)) return socket.emit('error-msg', 'Invalid color selection');

    const code = generateRoomCode();
    const playerId = 'p_' + crypto.randomBytes(8).toString('hex');

    rooms[code] = {
      code,
      host: socket.id,
      playerCount: limit,
      started: false,
      completed: false,
      players: [
        {
          id: playerId,
          socketId: socket.id,
          name: nameStr,
          color: chosenColor,
          ready: true, // Host is implicitly ready
          connected: true,
          rank: null,
          stats: { captures: 0, totalMoves: 0 }
        }
      ],
      spectators: new Set(),
      availableColors: [0, 1, 2, 3].filter(c => c !== chosenColor),
      history: [],
      game: {
        currentPlayerIndex: chosenColor, // Starts with host or color selection
        diceRoll: null,
        hasRolled: false,
        consecutiveSixes: 0,
        tokens: {
          '0': [-1, -1, -1, -1],
          '1': [-1, -1, -1, -1],
          '2': [-1, -1, -1, -1],
          '3': [-1, -1, -1, -1]
        },
        rollsHistory: [],
        winnerOrder: []
      }
    };

    // Store context for reconnections
    sessionStore[playerId] = { roomCode: code, color: chosenColor, name: nameStr };

    socket.join(code);
    socket.emit('session-init', { playerId, roomCode: code, color: chosenColor });
    console.log(`[Ludo Server] Room ${code} created by ${nameStr} (${socket.id})`);

    // System message
    rooms[code].history.push({
      sender: 'System',
      color: '#8e44ad',
      message: `${nameStr} created the room!`,
      timestamp: Date.now()
    });

    broadcastRoomUpdate(code);
  });

  // JOIN ROOM
  socket.on('join-room', ({ roomCode, playerName }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room) {
      return socket.emit('error-msg', 'Room layout not found. Verify code.');
    }

    const nameStr = (playerName || '').trim().substring(0, 12) || 'Player';

    if (room.started) {
      // Game started, join as spectator
      room.spectators.add(socket.id);
      socket.join(code);
      socket.emit('session-init', { playerId: null, roomCode: code, isSpectator: true });
      socket.emit('chat-message', {
        sender: 'System',
        color: '#ff9f43',
        message: 'You joined as a Spectator because the match has started.',
        timestamp: Date.now()
      });
      broadcastRoomUpdate(code);
      return;
    }

    if (room.players.length >= room.playerCount) {
      // Lobby full, join as spectator
      room.spectators.add(socket.id);
      socket.join(code);
      socket.emit('session-init', { playerId: null, roomCode: code, isSpectator: true });
      socket.emit('chat-message', {
        sender: 'System',
        color: '#ff9f43',
        message: 'Lobby is full. You joined as a Spectator.',
        timestamp: Date.now()
      });
      broadcastRoomUpdate(code);
      return;
    }

    // Join room lobby as interactive player
    const playerId = 'p_' + crypto.randomBytes(8).toString('hex');
    
    // Choose first available color automatically for them
    let assignedColor = -1;
    if (room.availableColors.length > 0) {
      assignedColor = room.availableColors.shift();
    } else {
      return socket.emit('error-msg', 'No coloring slots are available');
    }

    room.players.push({
      id: playerId,
      socketId: socket.id,
      name: nameStr,
      color: assignedColor,
      ready: false,
      connected: true,
      rank: null,
      stats: { captures: 0, totalMoves: 0 }
    });

    sessionStore[playerId] = { roomCode: code, color: assignedColor, name: nameStr };

    socket.join(code);
    socket.emit('session-init', { playerId, roomCode: code, color: assignedColor });

    room.history.push({
      sender: 'System',
      color: '#8e44ad',
      message: `${nameStr} joined the lobby as ${PLAYERS_SETUP[assignedColor].name}!`,
      timestamp: Date.now()
    });

    console.log(`[Ludo Server] ${nameStr} joined Room ${code} as player color ${assignedColor}`);
    broadcastRoomUpdate(code);
  });

  // ATTEMPT RECONNECTION (Page refresh or disconnect recovery)
  socket.on('try-reconnect', ({ playerId, roomCode }) => {
    if (!playerId || !roomCode) return;
    const room = rooms[roomCode];
    if (!room) return socket.emit('reconnect-failed');

    const player = room.players.find(p => p.id === playerId);
    if (!player) return socket.emit('reconnect-failed');

    // Cancel existing disconnect fallback timeouts
    if (player.disconnectTimeout) {
      clearTimeout(player.disconnectTimeout);
      player.disconnectTimeout = null;
    }

    // Rebind connection properties
    player.socketId = socket.id;
    player.connected = true;

    socket.join(roomCode);
    socket.emit('session-init', { playerId, roomCode, color: player.color });

    room.history.push({
      sender: 'System',
      color: '#2ecc71',
      message: `${player.name} reconnected!`,
      timestamp: Date.now()
    });

    console.log(`[Ludo Server] Player ${player.name} reconnected to room ${roomCode}`);

    // If it was their active turn and timer is still running, announce update
    broadcastRoomUpdate(roomCode);
  });

  // TOGGLE READY UP
  socket.on('player-ready', ({ ready }) => {
    const socketId = socket.id;
    // Find room and player
    let targetCode = null;
    let targetPlayer = null;

    for (const code of Object.keys(rooms)) {
      const p = rooms[code].players.find(p => p.socketId === socketId);
      if (p) {
        targetCode = code;
        targetPlayer = p;
        break;
      }
    }

    if (!targetCode || !targetPlayer) return;
    const room = rooms[targetCode];
    if (room.started) return; // Cannot toggle ready if game started

    targetPlayer.ready = !!ready;
    broadcastRoomUpdate(targetCode);
  });

  // CHANGE COLOR SLOT
  socket.on('change-color', ({ color }) => {
    const newColor = parseInt(color, 10);
    if (![0, 1, 2, 3].includes(newColor)) return;

    let targetCode = null;
    let targetPlayer = null;

    for (const code of Object.keys(rooms)) {
      const p = rooms[code].players.find(p => p.socketId === socket.id);
      if (p) {
        targetCode = code;
        targetPlayer = p;
        break;
      }
    }

    if (!targetCode || !targetPlayer) return;
    const room = rooms[targetCode];
    if (room.started) return;

    // Check if the color is available
    if (!room.availableColors.includes(newColor)) {
      return socket.emit('error-msg', 'Color slot already selected by another player');
    }

    const previousColor = targetPlayer.color;

    // Remove new color from available pool, and return previous color to the pool
    room.availableColors = room.availableColors.filter(c => c !== newColor);
    if (previousColor !== -1) {
      room.availableColors.push(previousColor);
      room.availableColors.sort((a, b) => a - b);
    }

    // Update session indexing
    targetPlayer.color = newColor;
    if (sessionStore[targetPlayer.id]) {
      sessionStore[targetPlayer.id].color = newColor;
    }

    room.history.push({
      sender: 'System',
      color: '#8e44ad',
      message: `${targetPlayer.name} switched to ${PLAYERS_SETUP[newColor].name}`,
      timestamp: Date.now()
    });

    // If game starting index was starting with previous color, adjust
    if (room.game.currentPlayerIndex === previousColor) {
      room.game.currentPlayerIndex = newColor;
    }

    broadcastRoomUpdate(targetCode);
  });

  // START GAME (HOST ONLY)
  socket.on('start-game', () => {
    let targetCode = null;
    for (const code of Object.keys(rooms)) {
      if (rooms[code].host === socket.id) {
        targetCode = code;
        break;
      }
    }

    if (!targetCode) return socket.emit('error-msg', 'Only the host can start the match.');
    const room = rooms[targetCode];

    // Validation checks
    const connectedLobbyPlayers = room.players.filter(p => p.connected);
    if (connectedLobbyPlayers.length !== room.playerCount) {
      return socket.emit('error-msg', `Required player count of ${room.playerCount} not reached to start.`);
    }

    const allReady = connectedLobbyPlayers.every(p => p.ready);
    if (!allReady) {
      return socket.emit('error-msg', 'All connected players must toggle Ready before launching.');
    }

    // Launch game!
    room.started = true;
    
    // Sort player order clockwise based on assigned color index to avoid turn jump errors
    room.players.sort((a, b) => a.color - b.color);

    // Initial current player is the first coloring player color index in order
    room.game.currentPlayerIndex = room.players[0].color;
    room.game.hasRolled = false;
    room.game.diceRoll = null;

    room.history.push({
      sender: 'System',
      color: '#2ecc71',
      message: 'GAME LAUNCHED! Good luck to 모두 (all players)!',
      timestamp: Date.now()
    });

    console.log(`[Ludo Server] Game started in Room ${targetCode}`);
    io.to(targetCode).emit('game-started', { currentPlayerIndex: room.game.currentPlayerIndex });
    broadcastRoomUpdate(targetCode);

    // Launch the server authoritative turn countdown clock
    startTurnCountdown(targetCode);
  });

  // ROLL DICE
  socket.on('roll-dice', () => {
    let targetCode = null;
    let targetPlayer = null;

    for (const code of Object.keys(rooms)) {
      const p = rooms[code].players.find(p => p.socketId === socket.id);
      if (p) {
        targetCode = code;
        targetPlayer = p;
        break;
      }
    }

    if (!targetCode || !targetPlayer) return;
    const room = rooms[targetCode];

    if (!room.started || room.completed) return;
    if (room.game.currentPlayerIndex !== targetPlayer.color) {
      return socket.emit('error-msg', "It's not your active turn!");
    }
    if (room.game.hasRolled) {
      return socket.emit('error-msg', 'You have already rolled the dice!');
    }

    // Roll fair server-side Random Number Generator
    const rollValue = rollDiceFair();
    room.game.diceRoll = rollValue;
    room.game.hasRolled = true;

    // Track statistics and history
    room.game.rollsHistory.push({ color: targetPlayer.color, value: rollValue });
    if (room.game.rollsHistory.length > 10) {
      room.game.rollsHistory.shift();
    }

    console.log(`[Ludo Server] Room ${targetCode}: ${targetPlayer.name} rolled a ${rollValue}`);

    // Broadcast the rolled dice event instantly to trigger graphics animations in parallel
    io.to(targetCode).emit('dice-rolled', { value: rollValue, playerColorIndex: targetPlayer.color });

    if (rollValue === 6) {
      room.game.consecutiveSixes++;
      if (room.game.consecutiveSixes >= 3) {
        // Enforce 3 consecutive sixes rule: strip turn on third 6 and pass immediately
        room.history.push({
          sender: 'System',
          color: '#e74c3c',
          message: `${targetPlayer.name} rolled three consecutive 6s! Turn forfeited.`,
          timestamp: Date.now()
        });
        
        room.game.hasRolled = false;
        room.game.consecutiveSixes = 0;
        room.game.diceRoll = null;
        room.game.currentPlayerIndex = getNextPlayerIndex(room);
        
        // Broadcast game state update
        setTimeout(() => {
          broadcastRoomUpdate(targetCode);
          startTurnCountdown(targetCode);
        }, 1200); // Small buffer to let client animations finish
        return;
      }
    } else {
      room.game.consecutiveSixes = 0;
    }

    // Analyze if there are movable token options under this roll
    const movable = getMovableTokens(targetPlayer.color, rollValue, room.game.tokens);

    if (movable.length === 0) {
      // Auto-skip turn after brief delay to let die roll animation finish
      setTimeout(() => {
        if (!rooms[targetCode]) return;
        
        room.history.push({
          sender: 'System',
          color: '#f1c40f',
          message: `${targetPlayer.name} got no valid moves for a roll of ${rollValue}.`,
          timestamp: Date.now()
        });

        room.game.hasRolled = false;
        room.game.diceRoll = null;
        room.game.currentPlayerIndex = getNextPlayerIndex(room);
        
        broadcastRoomUpdate(targetCode);
        startTurnCountdown(targetCode);
      }, 1800);
    } else {
      // Clear interval temporarily so user is not penalized while choosing movable tokens
      // But we maintain a slightly expedited client-side response window
      broadcastRoomUpdate(targetCode);
    }
  });

  // MOVE TOKEN
  socket.on('move-token', ({ tokenIndex }) => {
    const idx = parseInt(tokenIndex, 10);
    if (![0, 1, 2, 3].includes(idx)) return;

    let targetCode = null;
    let targetPlayer = null;

    for (const code of Object.keys(rooms)) {
      const p = rooms[code].players.find(p => p.socketId === socket.id);
      if (p) {
        targetCode = code;
        targetPlayer = p;
        break;
      }
    }

    if (!targetCode || !targetPlayer) return;
    const room = rooms[targetCode];

    if (!room.started || room.completed) return;
    if (room.game.currentPlayerIndex !== targetPlayer.color) return;
    if (!room.game.hasRolled) return socket.emit('error-msg', 'You must roll the dice first!');

    const diceValue = room.game.diceRoll;
    const currentStep = room.game.tokens[targetPlayer.color][idx];

    // Validate that the token can legally move
    const movable = getMovableTokens(targetPlayer.color, diceValue, room.game.tokens);
    if (!movable.includes(idx)) {
      return socket.emit('error-msg', 'This token move is invalid under the current roll!');
    }

    let nextStep = -1;
    let isSpawn = false;

    if (currentStep === -1) {
      if (diceValue === 6) {
        nextStep = 0; // Out of base to start cell
        isSpawn = true;
      } else {
        return;
      }
    } else {
      nextStep = currentStep + diceValue;
    }

    // Apply Move update
    room.game.tokens[targetPlayer.color][idx] = nextStep;
    targetPlayer.stats.totalMoves += diceValue;

    let captureHappened = false;
    let capturePlayerName = '';

    // If token lands on main track, evaluate capturing opportunities
    if (nextStep >= 0 && nextStep <= 50) {
      const landingAbsIdx = getAbsoluteTrackIndex(targetPlayer.color, nextStep);
      
      if (!isAbsoluteTrackCellSafe(landingAbsIdx)) {
        // Safe cell exception does not apply: check all opponents
        const opponentColors = [0, 1, 2, 3].filter(c => c !== targetPlayer.color);
        
        for (const opColor of opponentColors) {
          const opponentTokens = room.game.tokens[opColor];
          for (let ti = 0; ti < 4; ti++) {
            const opStep = opponentTokens[ti];
            if (opStep >= 0 && opStep <= 50) {
              const opAbsIdx = getAbsoluteTrackIndex(opColor, opStep);
              if (opAbsIdx === landingAbsIdx) {
                // CAPTURE! Send them back to base
                room.game.tokens[opColor][ti] = -1;
                captureHappened = true;
                targetPlayer.stats.captures++;
                
                const injuredPlayer = room.players.find(p => p.color === opColor);
                if (injuredPlayer) {
                  capturePlayerName = injuredPlayer.name;
                }
                break;
              }
            }
          }
          if (captureHappened) break;
        }
      }
    }

    // Check if token reached Finish point (step 56)
    const reachedHome = (nextStep === 56);

    // Determine extra turn eligibility
    // Extra turn granted for: rolling a 6, capturing an opponent, or bringing a token home
    const gotExtraTurn = (diceValue === 6 || captureHappened || reachedHome);

    // Announce physical event milestones in chat
    if (isSpawn) {
      room.history.push({
        sender: 'System',
        color: targetPlayer.color === 0 ? '#e74c3c' : targetPlayer.color === 1 ? '#3498db' : targetPlayer.color === 2 ? '#2ecc71' : '#f1c40f',
        message: `${targetPlayer.name} has released a token from base!`,
        timestamp: Date.now()
      });
    }

    if (captureHappened) {
      room.history.push({
        sender: 'Security-Cam',
        color: '#e74c3c',
        message: `⚔️ CAPTURE! ${targetPlayer.name} flattened ${capturePlayerName || 'Opponent'}'s token on the track and gets an Extra Turn!`,
        timestamp: Date.now()
      });
    }

    if (reachedHome) {
      room.history.push({
        sender: 'Finisher-Club',
        color: '#2ecc71',
        message: `🎉 Goal! ${targetPlayer.name} has successfully brought a token home!`,
        timestamp: Date.now()
      });
    }

    // Check if player just fully finished all 4 tokens
    if (hasPlayerFinished(room.game.tokens[targetPlayer.color]) && !targetPlayer.rank) {
      const orderCount = room.game.winnerOrder.length + 1;
      targetPlayer.rank = orderCount; // 1st, 2nd, 3rd, etc.
      room.game.winnerOrder.push({
        name: targetPlayer.name,
        color: targetPlayer.color,
        rank: orderCount,
        id: targetPlayer.id
      });

      room.history.push({
        sender: 'Champion-Zone',
        color: '#f1c40f',
        message: `👑 SPECTACULAR! ${targetPlayer.name} finished the game in rank position #${orderCount}!`,
        timestamp: Date.now()
      });
    }

    // Check if overall match has concluded
    // If we have N active players, game ends when N-1 players have finished the board layout
    const activeAssignedColors = room.players.filter(p => !hasPlayerFinished(room.game.tokens[p.color])).length;
    if (activeAssignedColors <= 1 || (room.players.length === 1 && hasPlayerFinished(room.game.tokens[targetPlayer.color]))) {
      // GAME OVER! Fill remaining rankings
      room.players.forEach(p => {
        if (!p.rank) {
          const rankPos = room.game.winnerOrder.length + 1;
          p.rank = rankPos;
          room.game.winnerOrder.push({
            name: p.name,
            color: p.color,
            rank: rankPos,
            id: p.id
          });
        }
      });

      room.completed = true;
      room.started = false;
      if (room.turnTimer) clearInterval(room.turnTimer);

      room.history.push({
        sender: 'System',
        color: '#9b59b6',
        message: '🏁 Match Completed! Check out player rankings on center stage.',
        timestamp: Date.now()
      });

      console.log(`[Ludo Server] Game completed in Room ${targetCode}`);
      io.to(targetCode).emit('game-over', {
        winnerOrder: room.game.winnerOrder,
        finalStats: room.players.map(p => ({
          name: p.name,
          color: p.color,
          rank: p.rank,
          captures: p.stats.captures,
          totalMoves: p.stats.totalMoves
        }))
      });
      broadcastRoomUpdate(targetCode);
      return;
    }

    // Turn transition state management
    room.game.hasRolled = false;
    room.game.diceRoll = null;

    if (gotExtraTurn) {
      // Keep turn index on same coloring player, reset turn clock
      console.log(`[Ludo Server] Room ${targetCode}: Player color ${targetPlayer.color} gets an extra turn`);
    } else {
      room.game.consecutiveSixes = 0;
      room.game.currentPlayerIndex = getNextPlayerIndex(room);
    }

    broadcastRoomUpdate(targetCode);
    startTurnCountdown(targetCode);
  });

  // REAL-TIME CHAT ROUTER
  socket.on('send-chat', ({ message }) => {
    const rawMsg = (message || '').trim().substring(0, 100);
    if (!rawMsg) return;

    let targetCode = null;
    let senderName = 'Spectator';
    let senderColorIndex = -1;

    // Search player or spectator context
    for (const code of Object.keys(rooms)) {
      const p = rooms[code].players.find(p => p.socketId === socket.id);
      if (p) {
        targetCode = code;
        senderName = p.name;
        senderColorIndex = p.color;
        break;
      }
      if (rooms[code].spectators.has(socket.id)) {
        targetCode = code;
        senderName = 'Spectator';
        senderColorIndex = -2; // Spectator grey
        break;
      }
    }

    if (!targetCode) return;
    const room = rooms[targetCode];

    // Map color HEX safely
    let colorHex = '#bdc3c7'; // Grey for spectators
    if (senderColorIndex >= 0 && senderColorIndex < 4) {
      colorHex = PLAYERS_SETUP[senderColorIndex].color;
    }

    const payload = {
      sender: senderName,
      color: colorHex,
      message: rawMsg,
      timestamp: Date.now()
    };

    // Cache to in-memory room log history
    room.history.push(payload);
    if (room.history.length > 100) room.history.shift();

    io.to(targetCode).emit('chat-message', payload);
  });

  // DISCONNECT / LEAVE ROOM
  socket.on('leave-room', () => {
    handleUserRemoval(socket);
  });

  socket.on('disconnect', () => {
    handleUserRemoval(socket);
  });
});

// Process user exit gracefully
function handleUserRemoval(socket) {
  let targetCode = null;
  let targetPlayerIdx = -1;

  for (const code of Object.keys(rooms)) {
    const r = rooms[code];
    // Check if spectator
    if (r.spectators.has(socket.id)) {
      r.spectators.delete(socket.id);
      broadcastRoomUpdate(code);
      socket.leave(code);
      return;
    }

    // Check if player
    const idx = r.players.findIndex(p => p.socketId === socket.id);
    if (idx !== -1) {
      targetCode = code;
      targetPlayerIdx = idx;
      break;
    }
  }

  if (targetCode === null || targetPlayerIdx === -1) return;
  const room = rooms[targetCode];
  const player = room.players[targetPlayerIdx];

  socket.leave(targetCode);

  if (room.started && !room.completed) {
    // If game has actively started, place player on RECONNECTION RESERVATION for 60 seconds
    player.connected = false;
    room.history.push({
      sender: 'System',
      color: '#e74c3c',
      message: `🔴 ${player.name} disconnected! Waiting 60 seconds for reconnect...`,
      timestamp: Date.now()
    });

    console.log(`[Ludo Server] Room ${targetCode}: Player ${player.name} disconnected. Holding slot for 60s...`);
    broadcastRoomUpdate(targetCode);

    player.disconnectTimeout = setTimeout(() => {
      // Purge player permanently after 60 seconds of unresponsiveness
      if (!rooms[targetCode]) return;
      const actualIdx = rooms[targetCode].players.findIndex(p => p.id === player.id);
      if (actualIdx !== -1) {
        rooms[targetCode].players.splice(actualIdx, 1);
        room.history.push({
          sender: 'System',
          color: '#e74c3c',
          message: `🚨 ${player.name} failed to reconnect in time. Tokens forfeited!`,
          timestamp: Date.now()
        });

        // Set forfeited player's tokens to -1 or home finished to prevent turn lockouts
        // The safest pattern is to empty their token tracks so they are skipped in turn rotations
        room.game.tokens[player.color] = [56, 56, 56, 56]; // Automatically mark as finished/inactive

        // Free up room color slot
        room.availableColors.push(player.color);
        room.availableColors.sort((a, b) => a - b);

        // If it was currently their turn, cycle to next player immediately
        if (room.game.currentPlayerIndex === player.color) {
          room.game.hasRolled = false;
          room.game.diceRoll = null;
          room.game.currentPlayerIndex = getNextPlayerIndex(room);
          startTurnCountdown(targetCode);
        }

        console.log(`[Ludo Server] Room ${targetCode}: Player ${player.name} permanently removed.`);
        
        // Check if only one player remaining who hasn't finished, if so, end game
        const remainingPlayersNotFinished = room.players.filter(p => p.connected && !hasPlayerFinished(room.game.tokens[p.color]));
        if (remainingPlayersNotFinished.length <= 1) {
          room.completed = true;
          room.started = false;
          if (room.turnTimer) clearInterval(room.turnTimer);
          io.to(targetCode).emit('chat-message', {
            sender: 'System',
            color: '#e74c3c',
            message: 'Game ended because too many players have disconnected.',
            timestamp: Date.now()
          });
        }

        broadcastRoomUpdate(targetCode);
      }
    }, 60000);

  } else {
    // If game has NOT started, remove from lobby instantly
    room.players.splice(targetPlayerIdx, 1);
    
    // Free color slot
    if (player.color !== -1) {
      room.availableColors.push(player.color);
      room.availableColors.sort((a, b) => a - b);
    }

    room.history.push({
      sender: 'System',
      color: '#e74c3c',
      message: `${player.name} left the lobby.`,
      timestamp: Date.now()
    });

    console.log(`[Ludo Server] Player ${player.name} left lobby Room ${targetCode}`);

    // If host leaves, assign host state to the oldest player in the list
    if (room.host === socket.id) {
      if (room.players.length > 0) {
        room.host = room.players[0].socketId;
        room.players[0].ready = true; // Host is always ready
        room.history.push({
          sender: 'System',
          color: '#8e44ad',
          message: `${room.players[0].name} is now the host of this Room 👑`,
          timestamp: Date.now()
        });
        console.log(`[Ludo Server] Room ${targetCode}: Host role transferred to ${room.players[0].name}`);
      } else {
        // Destroy room if absolutely empty lobby
        destroyRoom(targetCode);
        return;
      }
    }

    broadcastRoomUpdate(targetCode);
  }
}

// REST Client fallback ping routes
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'healthy', activeRooms: Object.keys(rooms).length });
});

// Run server
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Ludo Server] Server fully booted. Listening on entry point http://localhost:${PORT}`);
});
