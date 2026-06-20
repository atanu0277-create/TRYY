// public/client.js

/**
 * Ludo Online client-side game controller & rendering engine.
 * Collaborates with board-data.js configuration.
 */

// Connection state variables
let socket = null;
let playerId = localStorage.getItem('ludo_player_id') || null;
let currentRoomCode = localStorage.getItem('ludo_room_code') || null;
let myNickname = localStorage.getItem('ludo_nickname') || '';
let myColorIndex = -1; // -1 = unassigned/spectator, 0=Red, 1=Blue, 2=Green, 3=Yellow
let isSpectator = false;

// Local stats persistence definitions
let localStats = {
  gamesPlayed: 0,
  wins: 0,
  captures: 0,
  totalMoves: 0
};
initLocalStats();

// Match state replication
let roomState = null;
let localMovableTokens = []; // Indices 0-3 of tokens that can move this turn
let diceRollingFrameCount = 0;
let diceAnimationTimer = null;
let finalDiceValue = 1;

// Canvas details
const canvas = document.getElementById('ludoBoard');
const ctx = canvas.getContext('2d');

// Game Audio Context Synthesis Setup
let audioCtx = null;
let soundOn = localStorage.getItem('ludo_sound') !== 'false';
let musicOn = localStorage.getItem('ludo_music') === 'true';
let bgMusicOsc = null;

// Confetti Particle state for victory overlays
let confettiParticles = [];
let confettiActive = false;
let confettiTimer = null;

/**
 * Initialize client connections on boot
 */
window.addEventListener('DOMContentLoaded', () => {
  // Try establishing real-time tunnel
  socket = io();

  // Socket Core Receivers
  socket.on('connect', () => {
    console.log('[Ludo Client] Socket connected:', socket.id);
    document.getElementById('loadingScreen').classList.add('opacity-0', 'pointer-events-none');

    // Attempt automatic reconnect if session data is present in localStorage
    if (playerId && currentRoomCode) {
      console.log(`[Ludo Client] Attempting session recovery: ${playerId} in ${currentRoomCode}`);
      socket.emit('try-reconnect', { playerId, roomCode: currentRoomCode });
    }
  });

  socket.on('disconnect', () => {
    console.log('[Ludo Client] Socket disconnected.');
    showToast('🔴 Disconnected from server. Trying to reconnect...');
  });

  socket.on('session-init', (data) => {
    if (data.isSpectator) {
      isSpectator = true;
      myColorIndex = -1;
      document.getElementById('gameScreen').classList.remove('hidden');
      document.getElementById('entryScreen').classList.add('hidden');
      document.getElementById('lobbyScreen').classList.add('hidden');
    } else {
      playerId = data.playerId;
      currentRoomCode = data.roomCode;
      myColorIndex = data.color;
      isSpectator = false;

      localStorage.setItem('ludo_player_id', playerId);
      localStorage.setItem('ludo_room_code', currentRoomCode);
    }
  });

  socket.on('reconnect-failed', () => {
    console.log('[Ludo Client] Session recovery expired or invalid.');
    // Clear storage cache
    localStorage.removeItem('ludo_player_id');
    localStorage.removeItem('ludo_room_code');
    playerId = null;
    currentRoomCode = null;
    resetUIPanelsToEntry();
  });

  socket.on('error-msg', (msg) => {
    showToast(msg);
  });

  socket.on('room-update', (data) => {
    roomState = data;
    renderLobbyOrGame(data);
  });

  socket.on('game-started', (data) => {
    playFanfare();
    showToast('🚀 Game Started! Roll high and safe!');
    document.getElementById('lobbyScreen').classList.add('hidden');
    document.getElementById('gameScreen').classList.remove('hidden');
    document.getElementById('triggerChatMobileBtn').classList.remove('hidden');
  });

  socket.on('dice-rolled', (data) => {
    // Fire rapid tumbling roll animation
    playDiceRollSound();
    triggerDiceRollAnimation(data.value, data.playerColorIndex);
  });

  socket.on('your-turn', (data) => {
    // Check if it is my turn now
    if (roomState) {
      roomState.game.currentPlayerIndex = data.playerIndex;
      roomState.game.hasRolled = false;
    }
    
    // Evaluate if I should play turn cue sound
    if (data.playerIndex === myColorIndex) {
      playTurnReadyCue();
      showToast('🎲 Your active turn! Roll the dice.');
    }
    updateActionPrompts();
    drawBoard();
  });

  socket.on('timer-tick', (data) => {
    if (!roomState) return;
    updateTimerProgressLine(data.secondsLeft);
  });

  socket.on('game-over', (data) => {
    showGameOverRankList(data.winnerOrder);
    
    // Check if I won 1st, increment stats
    const myRankItem = data.winnerOrder.find(o => o.id === playerId);
    localStats.gamesPlayed++;
    if (myRankItem && myRankItem.rank === 1) {
      localStats.wins++;
      startConfettiCascade();
    }
    // Pull other stats
    if (roomState && myColorIndex !== -1) {
      const activeP = roomState.players.find(p => p.id === playerId);
      if (activeP) {
        localStats.captures += activeP.stats.captures;
        localStats.totalMoves += activeP.stats.totalMoves;
      }
    }
    saveLocalStats();
  });

  socket.on('chat-message', (data) => {
    appendChatMessage(data);
  });

  // Client Interface Triggers
  setupUIEventListeners();
  drawBoard();
});

/**
 * Persisted Local Stat Storage
 */
function initLocalStats() {
  const saved = localStorage.getItem('ludo_offline_stats');
  if (saved) {
    try {
      localStats = JSON.parse(saved);
    } catch(e) {
      console.error(e);
    }
  }
}
function saveLocalStats() {
  localStorage.setItem('ludo_offline_stats', JSON.stringify(localStats));
}

/**
 * Setup elements listeners
 */
function setupUIEventListeners() {
  // Input tracking
  const nicknameInput = document.getElementById('nicknameInput');
  const storedName = localStorage.getItem('ludo_nickname');
  if (storedName) {
    nicknameInput.value = storedName;
    myNickname = storedName;
  }
  nicknameInput.addEventListener('input', (e) => {
    myNickname = e.target.value.trim().substring(0, 12);
    localStorage.setItem('ludo_nickname', myNickname);
  });

  // Create vs Join Tab Toggling
  const tabCreate = document.getElementById('tabCreate');
  const tabJoin = document.getElementById('tabJoin');
  const panelCreate = document.getElementById('panelCreate');
  const panelJoin = document.getElementById('panelJoin');

  tabCreate.addEventListener('click', () => {
    tabCreate.className = "py-2.5 rounded-xl font-medium text-sm transition bg-purple-600/30 text-purple-400 border border-purple-500/30";
    tabJoin.className = "py-2.5 rounded-xl font-medium text-sm transition text-white/50 hover:text-white";
    panelCreate.classList.remove('hidden');
    panelJoin.classList.add('hidden');
    playClickSound();
  });

  tabJoin.addEventListener('click', () => {
    tabJoin.className = "py-2.5 rounded-xl font-medium text-sm transition bg-purple-600/30 text-purple-400 border border-purple-500/30";
    tabCreate.className = "py-2.5 rounded-xl font-medium text-sm transition text-white/50 hover:text-white";
    panelJoin.classList.remove('hidden');
    panelCreate.classList.add('hidden');
    playClickSound();
  });

  // Player count toggle buttons selection
  let selectedPlayerCount = 4;
  const countBtns = document.querySelectorAll('.player-count-btn');
  countBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      countBtns.forEach(b => {
        b.className = "player-count-btn py-3 rounded-2xl border border-white/10 bg-white/5 transition-all text-sm font-semibold hover:bg-white/10 focus:outline-none";
      });
      btn.className = "player-count-btn py-3 rounded-2xl border-2 border-purple-500 bg-purple-600/20 text-purple-400 font-bold text-sm focus:outline-none";
      selectedPlayerCount = parseInt(btn.getAttribute('data-value'), 10);
      playClickSound();
    });
  });

  // Host Color selecting buttons
  let selectedHostColor = 0;
  const colorBtns = document.querySelectorAll('.host-color-select-btn');
  colorBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      colorBtns.forEach(b => {
        b.className = b.className.replace('scale-110 shadow-lg ring-4 ring-white', 'hover:scale-105');
      });
      btn.className = btn.className.replace('hover:scale-105', 'scale-110 shadow-lg ring-4 ring-white');
      selectedHostColor = parseInt(btn.getAttribute('data-color'), 10);
      playClickSound();
    });
  });

  // Generate Lobby Room Host API
  document.getElementById('hostRoomBtn').addEventListener('click', () => {
    if (!myNickname.trim()) return showToast('⚠️ Enter a nickname first!');
    initAudio();
    socket.emit('create-room', {
      playerName: myNickname,
      color: selectedHostColor,
      playerCount: selectedPlayerCount
    });
    playClickSound();
  });

  // Join Room Button
  document.getElementById('joinRoomBtn').addEventListener('click', () => {
    const rawVal = document.getElementById('roomCodeInput').value;
    if (!myNickname.trim()) return showToast('⚠️ Enter a nickname first!');
    if (!rawVal.trim()) return showToast('⚠️ Enter a 7-character room code!');
    initAudio();
    socket.emit('join-room', {
      roomCode: rawVal,
      playerName: myNickname
    });
    playClickSound();
  });

  // Copy Room Code Clipboard API
  const handleCopyClipboardAction = () => {
    if (roomState && roomState.code) {
      navigator.clipboard.writeText(roomState.code).then(() => {
        showToast('📋 Room Code copied to clipboard!');
      }).catch(err => {
        console.error(err);
      });
    }
    playClickSound();
  };
  document.getElementById('copyCodeBtn').addEventListener('click', handleCopyClipboardAction);
  const copyHeaderBtn = document.getElementById('copyHeaderCodeBtn');
  if (copyHeaderBtn) copyHeaderBtn.addEventListener('click', handleCopyClipboardAction);

  // Lobby Ready Button
  document.getElementById('lobbyReadyBtn').addEventListener('click', () => {
    if (!roomState) return;
    const myPlayerObj = roomState.players.find(p => p.id === playerId);
    if (myPlayerObj) {
      const nextReadyState = !myPlayerObj.ready;
      socket.emit('player-ready', { ready: nextReadyState });
    }
    playClickSound();
  });

  // Color selection in Lobby Pick team
  const pickerBtns = document.querySelectorAll('.color-picker-btn');
  pickerBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const colIdx = parseInt(btn.getAttribute('data-color'), 10);
      socket.emit('change-color', { color: colIdx });
      playClickSound();
    });
  });

  // Host Start Game trigger
  document.getElementById('startGameBtn').addEventListener('click', () => {
    socket.emit('start-game');
    playClickSound();
  });

  // Leave Room Lobby btn
  document.getElementById('leaveLobbyBtn').addEventListener('click', () => {
    socket.emit('leave-room');
    playClickSound();
    // Flush local variables
    localStorage.removeItem('ludo_room_code');
    localStorage.removeItem('ludo_player_id');
    playerId = null;
    currentRoomCode = null;
    resetUIPanelsToEntry();
  });

  // Dynamic board Canvas clicks mapping
  canvas.addEventListener('click', (e) => {
    if (!roomState || !roomState.started) return;
    if (isSpectator || myColorIndex === -1) return;

    // Check if it is my turn
    if (roomState.game.currentPlayerIndex !== myColorIndex) return;
    if (!roomState.game.hasRolled) return showToast('🎲 Roll the dice first!');

    const rect = canvas.getBoundingClientRect();
    const canvasX = (e.clientX - rect.left) * (600 / rect.width);
    const canvasY = (e.clientY - rect.top) * (600 / rect.height);
    
    // Divide into 40x40 grid cells
    const gridX = Math.floor(canvasX / 40);
    const gridY = Math.floor(canvasY / 40);

    handleCanvasGridCoordinatesClick(gridX, gridY);
  });

  // Interactive Dice Actions
  const handleRollDiceAction = () => {
    if (!roomState || !roomState.started) return;
    if (isSpectator || myColorIndex === -1) return;
    if (roomState.game.currentPlayerIndex !== myColorIndex) return;
    if (roomState.game.hasRolled) return;

    // Send server-authoritative roll-dice intent
    socket.emit('roll-dice');
  };
  document.getElementById('diceClickArea').addEventListener('click', handleRollDiceAction);
  const vibrantRollButton = document.getElementById('vibrantRollBtn');
  if (vibrantRollButton) vibrantRollButton.addEventListener('click', handleRollDiceAction);

  // Chat Submissions
  const sendChat = () => {
    const input = document.getElementById('chatInputField');
    const txt = input.value.trim();
    if (!txt) return;
    socket.emit('send-chat', { message: txt });
    input.value = '';
    playClickSound();
  };
  document.getElementById('sendChatBtn').addEventListener('click', sendChat);
  document.getElementById('chatInputField').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') sendChat();
  });

  // Stats Controls
  const statsModal = document.getElementById('statsOverlayModal');
  document.getElementById('viewStatsBtn').addEventListener('click', () => {
    populateStatsInDOM();
    statsModal.classList.remove('opacity-0', 'pointer-events-none');
    playClickSound();
  });
  document.getElementById('closeStatsBtn').addEventListener('click', () => {
    statsModal.classList.add('opacity-0', 'pointer-events-none');
    playClickSound();
  });
  document.getElementById('resetStatsBtn').addEventListener('click', () => {
    localStats = { gamesPlayed: 0, wins: 0, captures: 0, totalMoves: 0 };
    saveLocalStats();
    populateStatsInDOM();
    showToast('🧹 Local statistics cleared');
    playClickSound();
  });

  // Sounds Toggle Button controllers
  document.getElementById('toggleSoundBtn').addEventListener('click', () => {
    soundOn = !soundOn;
    localStorage.setItem('ludo_sound', soundOn);
    document.getElementById('soundIcon').innerText = soundOn ? '🔊' : '🔇';
    showToast(soundOn ? '🔊 Sound Effects: ON' : '🔇 Sound Effects: OFF');
    playClickSound();
  });

  document.getElementById('toggleMusicBtn').addEventListener('click', () => {
    musicOn = !musicOn;
    localStorage.setItem('ludo_music', musicOn);
    document.getElementById('musicIcon').innerText = musicOn ? '🎵' : '🔇';
    showToast(musicOn ? '🎵 Music: ON' : '🔇 Music: OFF');
    handleBgMusicState();
    playClickSound();
  });

  // Play Again after Game Over
  document.getElementById('playAgainBtn').addEventListener('click', () => {
    document.getElementById('gameOverModal').classList.add('opacity-0', 'pointer-events-none');
    confettiActive = false;
    socket.emit('leave-room');
    localStorage.removeItem('ludo_player_id');
    localStorage.removeItem('ludo_room_code');
    playerId = null;
    currentRoomCode = null;
    resetUIPanelsToEntry();
    playClickSound();
  });

  // Collapsible mobile features
  const chatWrapper = document.getElementById('chatSystemWrapper');
  document.getElementById('triggerChatMobileBtn').addEventListener('click', () => {
    chatWrapper.classList.toggle('collapsed-mobile');
    playClickSound();
  });
  document.getElementById('toggleChatMobile').addEventListener('click', () => {
    chatWrapper.classList.add('collapsed-mobile');
    playClickSound();
  });
}

/**
 * Flush interface to fresh landing page
 */
function resetUIPanelsToEntry() {
  document.getElementById('entryScreen').classList.remove('hidden');
  document.getElementById('lobbyScreen').classList.add('hidden');
  document.getElementById('gameScreen').classList.add('hidden');
  document.getElementById('triggerChatMobileBtn').classList.add('hidden');
  document.getElementById('gameOverModal').classList.add('opacity-0', 'pointer-events-none');
  myColorIndex = -1;
  isSpectator = false;
  roomState = null;
}

/**
 * Toggle background sound generators
 */
function handleBgMusicState() {
  try {
    initAudio();
    if (musicOn) {
      if (!bgMusicOsc) {
        // Simple ambient synthesizer loop (pulse oscillator playing extremely low quiet chord)
        bgMusicOsc = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();
        bgMusicOsc.type = 'sine';
        bgMusicOsc.frequency.setValueAtTime(110, audioCtx.currentTime); // A2 chord drone
        gainNode.gain.setValueAtTime(0.015, audioCtx.currentTime); // extremely faint ambient drone
        
        bgMusicOsc.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        bgMusicOsc.start();
      }
    } else {
      if (bgMusicOsc) {
        bgMusicOsc.stop();
        bgMusicOsc = null;
      }
    }
  } catch(e) {
    console.error(e);
  }
}

/**
 * Populate offline stats in markup Modal
 */
function populateStatsInDOM() {
  document.getElementById('statGamesPlayed').innerText = localStats.gamesPlayed;
  document.getElementById('statWins').innerText = localStats.wins;
  document.getElementById('statCaptures').innerText = localStats.captures;
  document.getElementById('statMoves').innerText = localStats.totalMoves;

  const rate = localStats.gamesPlayed > 0 ? Math.round((localStats.wins / localStats.gamesPlayed) * 100) : 0;
  document.getElementById('statWinRate').innerText = rate + '%';
  document.getElementById('statWinRateProgressBar').style.width = rate + '%';
}

/**
 * Display toast bar notification in page margins
 */
function showToast(message) {
  const t = document.getElementById('toast');
  t.innerText = message;
  t.className = t.className.replace('opacity-0 scale-90', 'opacity-100 scale-100');
  setTimeout(() => {
    t.className = t.className.replace('opacity-100 scale-100', 'opacity-0 scale-90');
  }, 2800);
}

/**
 * Append chat logs dynamically with scrolling containment
 */
function appendChatMessage(data) {
  const container = document.getElementById('chatMessageStream');
  const empty = container.querySelector('.italic');
  if (empty) empty.remove();

  const timeStr = new Date(data.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  
  const div = document.createElement('div');
  div.className = 'bg-white/[0.02] border border-white/5 rounded-xl px-3 py-2 flex flex-col gap-0.5 shadow-sm';
  
  // Highlight system messages differently
  if (data.sender === 'System' || data.sender === 'Security-Cam' || data.sender === 'Finisher-Club' || data.sender === 'Champion-Zone') {
    div.style.borderLeft = `3px solid ${data.color}`;
    div.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="font-bold font-mono text-[10px] uppercase tracking-wide" style="color: ${data.color}">${data.sender}</span>
        <span class="text-[9px] font-mono text-white/30">${timeStr}</span>
      </div>
      <p class="text-white/80 font-medium italic text-[11px] leading-relaxed">${data.message}</p>
    `;
  } else {
    // Standard player message
    div.innerHTML = `
      <div class="flex items-center justify-between gap-2 overflow-hidden text-ellipsis">
        <span class="font-bold flex items-center gap-1.5" style="color: ${data.color}">
          <span class="h-2 w-2 rounded-full shadow" style="background-color: ${data.color}"></span>
          ${data.sender}
        </span>
        <span class="text-[8px] font-mono text-white/30 shrink-0">${timeStr}</span>
      </div>
      <p class="text-white/90 break-words mt-0.5 leading-relaxed font-sans">${data.message}</p>
    `;
  }

  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

/**
 * Controller Router for Room Synchronization updates
 */
function renderLobbyOrGame(room) {
  if (!room) return;

  // Sync Room Code Badge in Main Header
  const headerRoomBadge = document.getElementById('headerRoomBadge');
  const headerRoomCode = document.getElementById('headerRoomCode');
  if (headerRoomBadge && headerRoomCode) {
    if (room.code) {
      headerRoomBadge.classList.remove('hidden');
      headerRoomCode.innerText = room.code;
    } else {
      headerRoomBadge.classList.add('hidden');
    }
  }

  // Sync Spectators in Main Header
  const lHeaderSpecsGroup = document.getElementById('headerSpectatorsGroup');
  const lHeaderSpecsCount = document.getElementById('headerSpectatorsCount');
  if (lHeaderSpecsCount) {
    lHeaderSpecsCount.innerText = room.spectatorCount || 0;
  }
  if (lHeaderSpecsGroup) {
    if (room.started && room.spectatorCount > 0) {
      lHeaderSpecsGroup.classList.remove('hidden');
    } else {
      lHeaderSpecsGroup.classList.add('hidden');
    }
  }

  const preGame = !room.started && !room.completed;
  
  if (preGame) {
    // Show Pre-game Waiting room Lobby Interface
    const hTurnBadge = document.getElementById('headerTurnBadge');
    if (hTurnBadge) hTurnBadge.classList.add('hidden');
    document.getElementById('entryScreen').classList.add('hidden');
    document.getElementById('lobbyScreen').classList.remove('hidden');
    document.getElementById('gameScreen').classList.add('hidden');

    document.getElementById('lobbyRoomCode').innerText = room.code;
    document.getElementById('lobbyPlayerCount').innerText = `${room.players.length}/${room.playerCount}`;

    // Show ready toggle or host start trigger
    const myPlayerObj = room.players.find(p => p.id === playerId);
    const hostBtn = document.getElementById('startGameBtn');
    const readyBtn = document.getElementById('lobbyReadyBtn');

    if (room.host === socket.id) {
      hostBtn.classList.remove('hidden');
      readyBtn.classList.add('hidden');
      
      const allReady = room.players.every(p => p.ready || p.socketId === room.host);
      const limitReached = room.players.length === room.playerCount;
      if (allReady && limitReached) {
        hostBtn.disabled = false;
        hostBtn.className = hostBtn.className.replace('disabled:opacity-50', '');
      } else {
        hostBtn.disabled = true;
        if (!hostBtn.className.includes('disabled:opacity-50')) {
          hostBtn.classList.add('disabled:opacity-50');
        }
      }
    } else {
      hostBtn.classList.add('hidden');
      readyBtn.classList.remove('hidden');
      if (myPlayerObj && myPlayerObj.ready) {
        readyBtn.innerText = '✅ MARK UNREADY';
        readyBtn.className = "flex-grow w-full py-4 rounded-2xl bg-teal-600/30 text-teal-400 border border-teal-500/30 transition shadow-inner font-extrabold text-sm tracking-wide";
      } else {
        readyBtn.innerText = '⬜ MARK READY';
        readyBtn.className = "flex-grow w-full py-4 rounded-2xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-400 hover:to-emerald-400 font-extrabold text-sm tracking-wide transition active:scale-[0.98] shadow-lg shadow-teal-900/30 flex items-center justify-center gap-2";
      }
    }

    // Refresh dynamic pick colors button pool disabled states
    const colorPickerBtns = document.querySelectorAll('.color-picker-btn');
    colorPickerBtns.forEach(btn => {
      const colIdx = parseInt(btn.getAttribute('data-color'), 10);
      
      // Select
      if (myPlayerObj && myPlayerObj.color === colIdx) {
        btn.classList.add('selected');
      } else {
        btn.classList.remove('selected');
      }

      // Check occupancy of other players
      const isTaken = room.players.some(p => p.color === colIdx && p.id !== playerId);
      btn.disabled = isTaken;
    });

    // Populate Lobby Joined Players list
    const lobbyList = document.getElementById('lobbyPlayersContainer');
    lobbyList.innerHTML = '';
    room.players.forEach(p => {
      const isMe = (p.id === playerId);
      const isHost = (p.socketId === room.host);
      const colorSetup = PLAYERS_SETUP[p.color];
      
      const card = document.createElement('div');
      card.className = `glass rounded-2xl p-4 flex items-center justify-between gap-4 border transition ${isMe ? 'ring-2 ring-purple-500/40' : 'border-white/5 bg-white/2'}`;
      card.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="h-10 w-10 shrink-0 rounded-full flex items-center justify-center font-bold relative" style="background-color: ${colorSetup.color}30; border: 1.5px solid ${colorSetup.color}; color: ${colorSetup.color}">
            ${p.name.substring(0, 1).toUpperCase()}
            ${isHost ? '<span class="absolute -top-1.5 -right-1.5 text-xs">👑</span>' : ''}
          </span>
          <div>
            <h4 class="font-bold text-sm tracking-wide flex items-center gap-1.5 text-white/90">
              ${p.name} ${isMe ? '<span class="text-[9px] font-mono text-purple-400 bg-purple-500/10 px-1.5 py-0.5 rounded">YOU</span>' : ''}
            </h4>
            <span class="text-[10px] font-mono tracking-wider uppercase opacity-60">Color: ${colorSetup.name}</span>
          </div>
        </div>
        <div class="flex flex-col items-end gap-1 font-mono text-[10px]">
          <span class="${p.connected ? 'text-teal-400' : 'text-red-400'} font-bold">● ${p.connected ? 'ONLINE' : 'OFFLINE'}</span>
          <span class="px-2 py-0.5 rounded font-bold ${p.ready || isHost ? 'bg-teal-500/15 text-teal-400 border border-teal-500/30' : 'bg-red-500/10 text-red-400 border border-red-500/20'}">
            ${isHost || p.ready ? '✅ READY' : '⬜ NOT READY'}
          </span>
        </div>
      `;
      lobbyList.appendChild(card);
    });

  } else {
    // active running gameplay stage replication
    document.getElementById('entryScreen').classList.add('hidden');
    document.getElementById('lobbyScreen').classList.add('hidden');
    document.getElementById('gameScreen').classList.remove('hidden');
    document.getElementById('triggerChatMobileBtn').classList.remove('hidden');

    // Sync spectator labels
    document.getElementById('spectatorValue').innerText = room.spectatorCount;

    // Sync Main Header Turn Tracker (From Design HTML details!)
    const activeHeaderTurnBadge = document.getElementById('headerTurnBadge');
    if (activeHeaderTurnBadge) {
      activeHeaderTurnBadge.classList.remove('hidden');
    }
    const hCurrentPlayerMarker = document.getElementById('headerCurrentPlayerMarker');
    const hTurnText = document.getElementById('headerTurnText');
    const hTurnDot = document.getElementById('headerTurnDot');
    const actColorSetup = PLAYERS_SETUP[room.game.currentPlayerIndex];
    if (actColorSetup) {
      const activePlayerObj = room.players.find(p => p.color === room.game.currentPlayerIndex);
      const activeName = activePlayerObj ? activePlayerObj.name : actColorSetup.name;
      
      if (hCurrentPlayerMarker) {
        hCurrentPlayerMarker.style.backgroundColor = `${actColorSetup.color}25`;
        hCurrentPlayerMarker.style.borderColor = actColorSetup.color;
        hCurrentPlayerMarker.style.color = actColorSetup.color;
      }
      if (hTurnDot) {
        hTurnDot.style.backgroundColor = actColorSetup.color;
      }
      if (hTurnText) {
        hTurnText.innerText = `${activeName}'s Turn`;
      }
    }

    // Refresh dynamic countdown timers
    updateTimerProgressLine(room.game.currentPlayerIndex === myColorIndex ? room.turnTimeRemaining : 30);

    // Refresh active turn header markers
    const headerMarker = document.getElementById('currentPlayerMarker');
    const activeColorSetup = PLAYERS_SETUP[room.game.currentPlayerIndex];
    if (activeColorSetup) {
      headerMarker.style.backgroundColor = `${activeColorSetup.color}25`;
      headerMarker.style.color = activeColorSetup.color;
      headerMarker.style.border = `1.5px solid ${activeColorSetup.color}`;
      
      const activePlayerObj = room.players.find(p => p.color === room.game.currentPlayerIndex);
      headerMarker.querySelector('span:nth-child(2)').innerText = activePlayerObj ? activePlayerObj.name : activeColorSetup.name;
    }

    // Populate Left side active players grid listing
    const cardsContainer = document.getElementById('gamePlayerCards');
    cardsContainer.innerHTML = '';
    room.players.forEach(p => {
      const isMe = (p.id === playerId);
      const isMyTurn = (room.game.currentPlayerIndex === p.color);
      const cSetup = PLAYERS_SETUP[p.color];
      
      const card = document.createElement('div');
      card.className = `glass rounded-xl p-3 flex items-center justify-between gap-3 border transition duration-300 ${isMyTurn ? 'border-teal-500/40 shadow-md ring-2 ring-teal-500/20 bg-teal-500/5 pulse-state' : 'border-white/5 bg-white/2'}`;
      card.innerHTML = `
        <div class="flex items-center gap-2.5 overflow-hidden">
          <span class="h-8 w-8 shrink-0 rounded-full flex items-center justify-center font-bold text-xs" style="background-color: ${cSetup.color}; color: #ffffff">
            ${p.name.substring(0, 1).toUpperCase()}
          </span>
          <div class="overflow-hidden">
            <h4 class="font-bold text-xs tracking-wide truncate ${isMyTurn ? 'text-teal-300' : 'text-white/80'}">
              ${p.name} ${isMe ? '<span class="text-[8px] font-mono text-purple-400 bg-purple-500/10 px-1 py-0.2 rounded">YOU</span>' : ''}
            </h4>
            <span class="text-[9px] font-mono block opacity-50 truncate">Caps: ${p.stats.captures} | Rank: ${p.rank ? `#${p.rank}` : 'Playing'}</span>
          </div>
        </div>
        <div class="flex flex-col items-end gap-1 shrink-0">
          <span class="h-1.5 w-1.5 rounded-full ${p.connected ? 'bg-teal-400 shadow-teal-500/50 shadow' : 'bg-red-400 shadow'}"></span>
          ${p.rank ? `<span class="text-[9px] font-extrabold text-[#f1c40f] bg-[#f1c40f]/10 border border-[#f1c40f]/30 px-1 py-0.1 rounded">🏆 RANK ${p.rank}</span>` : ''}
        </div>
      `;
      cardsContainer.appendChild(card);
    });

    // Populate Dice History entries
    const historyList = document.getElementById('diceHistoryList');
    historyList.innerHTML = '';
    if (room.game.rollsHistory && room.game.rollsHistory.length > 0) {
      room.game.rollsHistory.slice().reverse().forEach(roll => {
        const cS = PLAYERS_SETUP[roll.color];
        const span = document.createElement('span');
        span.className = "flex h-7 w-7 items-center justify-center rounded-lg border font-bold text-xs shadow-sm bg-stone-900/40 shrink-0 transition hover:scale-105";
        span.style.borderColor = cS ? cS.color : '#ffffff';
        span.style.color = cS ? cS.color : '#ffffff';
        span.innerHTML = roll.value;
        historyList.appendChild(span);
      });
    } else {
      historyList.innerHTML = `<p class="text-white/40 italic text-[11px]">No rolls recorded yet.</p>`;
    }

    // Refresh dynamic prompt texts
    updateActionPrompts();

    // Trigger local state validation filters
    if (room.game.currentPlayerIndex === myColorIndex && room.game.hasRolled) {
      // Calculate movable choices on client-side and trigger glows dynamically
      localMovableTokens = evaluateMovableTokensIndices(myColorIndex, room.game.diceRoll, room.game.tokens);
    } else {
      localMovableTokens = [];
    }

    // Update 3D Dice Frame states in DOM
    updateDice3DFaceInDOM(room.game.diceRoll || finalDiceValue, room.game.currentPlayerIndex === myColorIndex, room.game.hasRolled);

    // Redraw Canvas Board
    drawBoard();
  }
}

/**
 * Update Dice face orientations and pointer-effects directly in DOM
 */
function updateDice3DFaceInDOM(numValue, isMyTurnActive, hasRolledAlready) {
  const cube = document.getElementById('cubeDice3D');
  const frameSelect = document.getElementById('diceClickArea');
  const glow = document.getElementById('diceTurnGlow');
  const vibrantBtn = document.getElementById('vibrantRollBtn');

  // Map show face orientations
  cube.className = 'dice-cube';
  cube.classList.add(`show-${numValue}`);

  if (isMyTurnActive && !hasRolledAlready) {
    frameSelect.disabled = false;
    frameSelect.style.cursor = 'pointer';
    glow.classList.remove('opacity-0');
    if (vibrantBtn) vibrantBtn.classList.remove('hidden');
  } else {
    frameSelect.disabled = true;
    frameSelect.style.cursor = 'default';
    glow.classList.add('opacity-0');
    if (vibrantBtn) vibrantBtn.classList.add('hidden');
  }
}

/**
 * Sync turn timer progress count bar on screen
 */
function updateTimerProgressLine(secondsRemaining) {
  const pct = (secondsRemaining / 30) * 100;
  const bar = document.getElementById('timerProgressLine');
  bar.style.width = `${pct}%`;
  
  if (pct > 50) {
    bar.className = "bg-gradient-to-r from-emerald-500 to-teal-500 h-full w-full transition-all duration-1000";
  } else if (pct > 25) {
    bar.className = "bg-gradient-to-r from-orange-500 to-amber-500 h-full w-full transition-all duration-1000 animate-pulse";
  } else {
    bar.className = "bg-gradient-to-r from-red-600 to-rose-600 h-full w-full transition-all duration-1000 animate-pulse";
  }

  // Update Main Header Circular Timer SVG and Dynamic Countdown Text (Circumference radius 15 is 94.2)
  const strokeDashoffset = 94.2 - (secondsRemaining / 30) * 94.2;
  const circle = document.getElementById('headerTimerCircle');
  if (circle) {
    circle.style.strokeDashoffset = strokeDashoffset;
    if (secondsRemaining > 15) {
      circle.className = "text-[#2ecc71] transition-all duration-300";
    } else if (secondsRemaining > 7) {
      circle.className = "text-amber-500 transition-all duration-300";
    } else {
      circle.className = "text-[#e74c3c] transition-all duration-300 animate-pulse";
    }
  }
  const countdownText = document.getElementById('headerCountdownText');
  if (countdownText) {
    countdownText.innerText = `${secondsRemaining}s`;
    if (secondsRemaining <= 7) {
      countdownText.className = "text-[11px] font-bold font-mono text-[#e74c3c] animate-pulse";
    } else {
      countdownText.className = "text-[11px] font-bold font-mono text-white";
    }
  }
}

/**
 * Handle turn notification banners
 */
function updateActionPrompts() {
  const label = document.getElementById('actionPromptText');
  
  if (!roomState || !roomState.started) {
    label.innerText = 'Synchronizing...';
    return;
  }

  const activeColorIndex = roomState.game.currentPlayerIndex;
  const activeColorSetup = PLAYERS_SETUP[activeColorIndex];
  const isMeTurn = (activeColorIndex === myColorIndex);
  const activePlayerObj = roomState.players.find(p => p.color === activeColorIndex);
  const activeName = activePlayerObj ? activePlayerObj.name : activeColorSetup.name;

  if (isMeTurn) {
    if (!roomState.game.hasRolled) {
      label.innerHTML = `⚡ <span class="text-teal-400 font-bold">Your turn!</span> Tap 3D Dice to roll.`;
    } else {
      label.innerHTML = `👉 You rolled a <span class="text-teal-400 font-extrabold text-sm">${roomState.game.diceRoll}</span>! Select glowing token to move.`;
    }
  } else {
    // Opponent turn
    if (!roomState.game.hasRolled) {
      label.innerHTML = `⏱️ Waiting for <span style="color: ${activeColorSetup.color}; font-weight: bold">${activeName}</span> to roll...`;
    } else {
      label.innerHTML = `🎲 <span style="color: ${activeColorSetup.color}; font-weight: bold">${activeName}</span> rolled a <span class="font-bold">${roomState.game.diceRoll}</span> and choosing moves.`;
    }
  }
}

/**
 * Roll animations for Interactive 3D Dice
 */
function triggerDiceRollAnimation(targetValue, activePlayerColorIndex) {
  const cube = document.getElementById('cubeDice3D');
  cube.classList.add('tumble-shaking');

  let frames = 0;
  const maxFrames = 7;
  const intervalTime = 80;

  // Render dummy rotating faces during shake
  function mockFaces() {
    if (frames < maxFrames) {
      const dummyVal = Math.floor(Math.random() * 6) + 1;
      cube.className = 'dice-cube';
      cube.classList.add(`show-${dummyVal}`);
      frames++;
      setTimeout(mockFaces, intervalTime);
    } else {
      // Finalize face coordinates
      cube.classList.remove('tumble-shaking');
      cube.className = 'dice-cube';
      cube.classList.add(`show-${targetValue}`);
      finalDiceValue = targetValue;
      
      // Play landing bounce sound cue
      playMoveClickSound();
      
      // Glow/Pulse final result announcement bounce
      cube.style.transform += ' scale(1.15)';
      setTimeout(() => {
        cube.style.transform = cube.style.transform.replace(' scale(1.15)', '');
        
        // Update room prompt values
        if (roomState) {
          roomState.game.diceRoll = targetValue;
          roomState.game.hasRolled = true;
          
          if (activePlayerColorIndex === myColorIndex) {
            localMovableTokens = evaluateMovableTokensIndices(myColorIndex, targetValue, roomState.game.tokens);
          }
        }
        updateActionPrompts();
        drawBoard();
      }, 200);
    }
  }

  mockFaces();
}

/**
 * Master Board Drawing Engine (Canvas Context 2D)
 */
function drawBoard() {
  ctx.clearRect(0, 0, 600, 600);

  // 1. Draw outer background border lines
  ctx.fillStyle = '#0f172a'; // slate 900 base panel
  ctx.fillRect(0, 0, 600, 600);

  // 2. Draw 4 Corner Bases Squares clockwise
  // Blue base (Top-Left: cols 0-5, rows 0-5)
  drawLudoBaseBox(0, 0, PLAYERS_SETUP[1].color, PLAYERS_SETUP[1].baseSlots);
  // Red base (Top-Right: cols 9-14, rows 0-5)
  drawLudoBaseBox(9, 0, PLAYERS_SETUP[0].color, PLAYERS_SETUP[0].baseSlots);
  // Green base (Bottom-Left: cols 0-5, rows 9-14)
  drawLudoBaseBox(0, 9, PLAYERS_SETUP[2].color, PLAYERS_SETUP[2].baseSlots);
  // Yellow base (Bottom-Right: cols 9-14, rows 9-14)
  drawLudoBaseBox(9, 9, PLAYERS_SETUP[3].color, PLAYERS_SETUP[3].baseSlots);

  // 3. Draw All grid outline cells on 3 middle arms
  drawMiddlePlusTracksAndStreaks();

  // 4. Draw finishing destination Triangles (rows 6-8, cols 6-8)
  drawCenterFinishingHoles();

  // 5. Draw Active Tokens on top (with cluster overlays to handle multiple tokens on one cell)
  if (roomState && roomState.game && roomState.game.tokens) {
    drawAllPlayerTokensClustered();
  }
}

// Drawing helper to render side base box units
function drawLudoBaseBox(colX, rowY, colorHex, baseSlotsArray) {
  const pixelX = colX * 40;
  const pixelY = rowY * 40;
  const width = 6 * 40; // 240px

  // Draw external solid fill matching player color
  ctx.fillStyle = colorHex;
  ctx.fillRect(pixelX, pixelY, width, width);
  
  // Highlight border outline shadow lines
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#0f172a';
  ctx.strokeRect(pixelX, pixelY, width, width);

  // Draw inside white panel
  const inPadding = 40;
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.1)';
  ctx.shadowBlur = 6;
  ctx.fillRect(pixelX + inPadding, pixelY + inPadding, width - (2 * inPadding), width - (2 * inPadding));
  ctx.shadowBlur = 0; // reset shadows

  // Draw seat circular placeholders for the 4 tokens
  baseSlotsArray.forEach(slot => {
    const seatX = slot.x * 40;
    const seatY = slot.y * 40;

    // Draw dark shadow ring
    ctx.beginPath();
    ctx.arc(seatX, seatY, 16, 0, 2 * Math.PI);
    ctx.fillStyle = '#e2e8f0';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = colorHex;
    ctx.stroke();

    // Draw little inner core circle dot
    ctx.beginPath();
    ctx.arc(seatX, seatY, 6, 0, 2 * Math.PI);
    ctx.fillStyle = colorHex;
    ctx.fill();
  });
}

// Draw the middle plus shaped tracks, home stretches, safe cells and star indicators
function drawMiddlePlusTracksAndStreaks() {
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#334155'; // slate-700 grid lines

  // Iterate the 15x15 cell coordinates and evaluate grid-level drawing
  for (let c = 0; c < 15; c++) {
    for (let r = 0; r < 15; r++) {
      // Skip rendering inside the 6x6 base corners
      const inBase1 = (c >= 0 && c <= 5 && r >= 0 && r <= 5);
      const inBase2 = (c >= 9 && c <= 14 && r >= 0 && r <= 5);
      const inBase3 = (c >= 0 && c <= 5 && r >= 9 && r <= 14);
      const inBase4 = (c >= 9 && c <= 14 && r >= 9 && r <= 14);
      if (inBase1 || inBase2 || inBase3 || inBase4) continue;

      // Skip rendering the exact center finisher area (represented separately)
      if (c >= 6 && c <= 8 && r >= 6 && r <= 8) continue;

      const pxX = c * 40;
      const pxY = r * 40;

      // Default background layout
      ctx.fillStyle = '#1e293b'; // slate 800 track cells default
      ctx.fillRect(pxX, pxY, 40, 40);

      // Evaluate custom coloring (Home Streches)
      const isRedHome = (c === 7 && r >= 1 && r <= 5);
      const isGreenHome = (c === 7 && r >= 9 && r <= 13);
      const isYellowHome = (r === 7 && c >= 1 && c <= 5);
      const isBlueHome = (r === 7 && c >= 9 && c <= 13);

      if (isRedHome) {
        ctx.fillStyle = '#ef4444'; // Red high-light
        ctx.fillRect(pxX, pxY, 40, 40);
      } else if (isGreenHome) {
        ctx.fillStyle = '#22c55e'; // Green high-light
        ctx.fillRect(pxX, pxY, 40, 40);
      } else if (isYellowHome) {
        ctx.fillStyle = '#eab308'; // Yellow high-light
        ctx.fillRect(pxX, pxY, 40, 40);
      } else if (isBlueHome) {
        ctx.fillStyle = '#3b82f6'; // Blue high-light
        ctx.fillRect(pxX, pxY, 40, 40);
      }

      // Draw custom icons/starting dots
      // Red Start cell (8,1)
      if (c === 8 && r === 1) {
        ctx.fillStyle = '#e74c3c33';
        ctx.fillRect(pxX, pxY, 40, 40);
        drawStarOnCell(pxX + 20, pxY + 20, 10, 5, '#e74c3c');
      }
      // Blue Start cell (13,8)
      else if (c === 13 && r === 8) {
        ctx.fillStyle = '#3498db33';
        ctx.fillRect(pxX, pxY, 40, 40);
        drawStarOnCell(pxX + 20, pxY + 20, 10, 5, '#3498db');
      }
      // Green Start cell (6,13)
      else if (c === 6 && r === 13) {
        ctx.fillStyle = '#2ecc7133';
        ctx.fillRect(pxX, pxY, 40, 40);
        drawStarOnCell(pxX + 20, pxY + 20, 10, 5, '#2ecc71');
      }
      // Yellow Start cell (1,6)
      else if (c === 1 && r === 6) {
        ctx.fillStyle = '#f1c40f33';
        ctx.fillRect(pxX, pxY, 40, 40);
        drawStarOnCell(pxX + 20, pxY + 20, 10, 5, '#f1c40f');
      }

      // Check remaining safe cells star decals: star cells indices [[8],[21],[34],[47]]
      // Track coordinates:
      // index 8: (12,6)
      // index 21: (8,12)
      // index 34: (2,8)
      // index 47: (6,2)
      const isStarSafe1 = (c === 12 && r === 6);
      const isStarSafe2 = (c === 8 && r === 12);
      const isStarSafe3 = (c === 2 && r === 8);
      const isStarSafe4 = (c === 6 && r === 2);
      if (isStarSafe1 || isStarSafe2 || isStarSafe3 || isStarSafe4) {
        drawStarOnCell(pxX + 20, pxY + 20, 11, 5, '#f39c12');
      }

      // Render cells boundary grids
      ctx.strokeStyle = '#0f172a'; // Deep border contrast lines
      ctx.strokeRect(pxX, pxY, 40, 40);
    }
  }
}

// Draw the finishing center 4 triangles
function drawCenterFinishingHoles() {
  const cX = 300;
  const cY = 300;

  // Red Tri (Top)
  ctx.beginPath();
  ctx.moveTo(6 * 40, 6 * 40);
  ctx.lineTo(9 * 40, 6 * 40);
  ctx.lineTo(cX, cY);
  ctx.closePath();
  ctx.fillStyle = PLAYERS_SETUP[0].color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  // Blue Tri (Right)
  ctx.beginPath();
  ctx.moveTo(9 * 40, 6 * 40);
  ctx.lineTo(9 * 40, 9 * 40);
  ctx.lineTo(cX, cY);
  ctx.closePath();
  ctx.fillStyle = PLAYERS_SETUP[1].color;
  ctx.fill();
  ctx.stroke();

  // Green Tri (Bottom)
  ctx.beginPath();
  ctx.moveTo(9 * 40, 9 * 40);
  ctx.lineTo(6 * 40, 9 * 40);
  ctx.lineTo(cX, cY);
  ctx.closePath();
  ctx.fillStyle = PLAYERS_SETUP[2].color;
  ctx.fill();
  ctx.stroke();

  // Yellow Tri (Left)
  ctx.beginPath();
  ctx.moveTo(6 * 40, 9 * 40);
  ctx.lineTo(6 * 40, 6 * 40);
  ctx.lineTo(cX, cY);
  ctx.closePath();
  ctx.fillStyle = PLAYERS_SETUP[3].color;
  ctx.fill();
  ctx.stroke();

  // Draw a luxurious finishing gold center hub disk inside
  ctx.beginPath();
  ctx.arc(cX, cY, 15, 0, 2 * Math.PI);
  ctx.fillStyle = '#ffd700'; // Pure gold center hub
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = 4;
  ctx.fill();
  ctx.shadowBlur = 0; // reset
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1;
  ctx.stroke();
}

// Canvas star generator layout coordinates
function drawStarOnCell(cx, cy, spikes, outerRadius, innerRadius, color) {
  // If only 5 arguments are supplied, handle default override values
  let cl = color;
  let oR = outerRadius;
  let iR = innerRadius;
  if (!cl) {
    cl = innerRadius;
    iR = outerRadius / 2;
  }

  let rot = Math.PI / 2 * 3;
  let x = cx;
  let y = cy;
  let step = Math.PI / spikes;

  ctx.beginPath();
  ctx.moveTo(cx, cy - oR);
  for (let i = 0; i < spikes; i++) {
    x = cx + Math.cos(rot) * oR;
    y = cy + Math.sin(rot) * oR;
    ctx.lineTo(x, y);
    rot += step;

    x = cx + Math.cos(rot) * iR;
    y = cy + Math.sin(rot) * iR;
    ctx.lineTo(x, y);
    rot += step;
  }
  ctx.lineTo(cx, cy - oR);
  ctx.closePath();
  ctx.fillStyle = cl;
  ctx.fill();
}

/**
 * Advanced Cluster Renderers for multiple overlapping tokens.
 * Maps occurrences of multiple player tokens sharing specific coordinates
 * and draws them symmetrically as smaller orbiting badges within that 40x40 unit!
 */
function drawAllPlayerTokensClustered() {
  // 1. Gather coordinates mappings of ALL active tokens in play
  // Key: "gridX,gridY", Value: array of { playerIndex, tokenIndex, step, isMovable }
  const cellTokensMap = {};

  for (let pIdx = 0; pIdx < 4; pIdx++) {
    const playerTokens = roomState.game.tokens[pIdx];
    if (!playerTokens) continue;

    for (let tIdx = 0; tIdx < 4; tIdx++) {
      const step = playerTokens[tIdx];
      const coords = getTokenBoardCoordinates(pIdx, tIdx, step);
      if (!coords) continue;

      // Round coordinates to nearest integer boundary grids to easily cluster
      const keyIdx = `${Math.floor(coords.x)},${Math.floor(coords.y)}`;
      if (!cellTokensMap[keyIdx]) {
        cellTokensMap[keyIdx] = [];
      }

      const isMovableOpt = (pIdx === myColorIndex && localMovableTokens.includes(tIdx));

      cellTokensMap[keyIdx].push({
        playerIndex: pIdx,
        tokenIndex: tIdx,
        step,
        isMovable: isMovableOpt,
        originalCoords: coords
      });
    }
  }

  // 2. Iterate map groups and render clustered layout offsets where length > 1
  Object.keys(cellTokensMap).forEach(keyStr => {
    const [gx, gy] = keyStr.split(',').map(Number);
    const group = cellTokensMap[keyStr];
    const len = group.length;

    if (len === 1) {
      // Single solitary token occupies this grid space: center aligned (draw large)
      const token = group[0];
      const cX = token.originalCoords.x * 40;
      const cY = token.originalCoords.y * 40;
      drawSingleTokenCounter(cX, cY, token.playerIndex, token.tokenIndex, token.isMovable, 11);
    } else {
      // Multiple tokens clumped inside cell: calculate offsets or smaller concentric slots
      // Distribute them evenly around the central region of the cell
      const cX = (gx + 0.5) * 40;
      const cY = (gy + 0.5) * 40;

      // Base radius of circles: shrink to prevent overflow
      const radius = len > 3 ? 6.5 : len === 2 ? 8.5 : 7.5;
      const offsetVal = len > 3 ? 10 : len === 2 ? 8 : 9;

      group.forEach((token, index) => {
        // Compute circular offset coordinates
        const angle = (index * (2 * Math.PI)) / len - (Math.PI / 2);
        const subX = cX + Math.cos(angle) * offsetVal;
        const subY = cY + Math.sin(angle) * offsetVal;

        drawSingleTokenCounter(subX, subY, token.playerIndex, token.tokenIndex, token.isMovable, radius);
      });
    }
  });
}

// Master Canvas Drawing method for a single token circle
function drawSingleTokenCounter(pxX, pxY, colorIndex, tokenIndex, isMovableGlow, radius) {
  const setupCol = PLAYERS_SETUP[colorIndex];
  if (!setupCol) return;

  const colorHex = setupCol.color;

  // Render a lovely translucent surrounding neon indicator glow ring if movable
  if (isMovableGlow) {
    ctx.beginPath();
    ctx.arc(pxX, pxY, radius + 5, 0, 2 * Math.PI);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#2ddec9'; // Teal glow outline
    ctx.stroke();

    // Soft pulsating shadow layers
    ctx.beginPath();
    ctx.arc(pxX, pxY, radius + 2.5, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(45, 222, 201, 0.15)';
    ctx.fill();
  }

  // Draw Token standard solid outer contrast layer
  ctx.beginPath();
  ctx.arc(pxX, pxY, radius, 0, 2 * Math.PI);
  ctx.fillStyle = '#0f172a'; // Dark core outline contrast
  ctx.fill();

  // Draw colored inside ring
  ctx.beginPath();
  ctx.arc(pxX, pxY, radius - 1.5, 0, 2 * Math.PI);
  ctx.fillStyle = colorHex;
  ctx.fill();

  // Draw elegant core white crown decal circle
  ctx.beginPath();
  ctx.arc(pxX, pxY, radius / 2.5, 0, 2 * Math.PI);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // Core dot
  ctx.beginPath();
  ctx.arc(pxX, pxY, radius / 5, 0, 2 * Math.PI);
  ctx.fillStyle = colorHex;
  ctx.fill();

  // Draw tiny index number label to let player distinguish their 4 tokens
  ctx.fillStyle = '#0f172a';
  ctx.font = `bold ${radius * 0.95}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tokenIndex + 1, pxX, pxY + 0.2);
}

/**
 * Physics Coordinate helper mapping relative step indices to absolute pixel scales
 */
function getTokenBoardCoordinates(playerIndex, tokenIndex, stepValue) {
  const pSetup = PLAYERS_SETUP[playerIndex];
  if (!pSetup) return null;

  if (stepValue === -1) {
    // Return coordinate slot in base slots
    return pSetup.baseSlots[tokenIndex];
  } else if (stepValue === 56) {
    // Returning finishing home triangles. We slightly offset the triangles so multiple finished do not overlap
    const finishOffset = [
      { x: 7.5, y: 6.5 }, // Red finished area slot 0
      { x: 8.5, y: 7.5 }, // Blue finished area slot 1
      { x: 7.5, y: 8.5 }, // Green finished area slot 2
      { x: 6.5, y: 7.5 }  // Yellow finished area slot 3
    ];
    return finishOffset[playerIndex];
    
  } else if (stepValue >= 0 && stepValue <= 50) {
    // Main track absolute coordinate mapping from board-data
    const absIdx = (pSetup.startIndex + stepValue) % 52;
    const rawCell = BOARD_CELLS[absIdx];
    return rawCell ? { x: rawCell.x + 0.5, y: rawCell.y + 0.5 } : null;

  } else if (stepValue >= 51 && stepValue <= 55) {
    // Home Stretch path coordinates relative
    const stretchIdx = stepValue - 51;
    const cell = pSetup.homeStretch[stretchIdx];
    return cell ? { x: cell.x + 0.5, y: cell.y + 0.5 } : null;
  }

  return null;
}

/**
 * Click handler on Ludo Canvas grids
 */
function handleCanvasGridCoordinatesClick(gridX, gridY) {
  if (!roomState || !roomState.game || isSpectator || myColorIndex === -1) return;

  const playerTokens = roomState.game.tokens[myColorIndex];
  if (!playerTokens) return;

  let clickedTokenIndex = -1;

  for (let tIdx = 0; tIdx < 4; tIdx++) {
    const step = playerTokens[tIdx];
    const coords = getTokenBoardCoordinates(myColorIndex, tIdx, step);
    if (!coords) continue;

    // Check boundary distance match
    const diffX = Math.abs(coords.x - (gridX + 0.5));
    const diffY = Math.abs(coords.y - (gridY + 0.5));

    // Cell match within grid bounds
    if (diffX < 0.6 && diffY < 0.6) {
      if (localMovableTokens.includes(tIdx)) {
        clickedTokenIndex = tIdx;
        break;
      }
    }
  }

  if (clickedTokenIndex !== -1) {
    // Valid move click! Emit intention to game server
    console.log(`[Ludo Client] Clicked movable token coordinate index: ${clickedTokenIndex}`);
    playClickSound();
    socket.emit('move-token', { tokenIndex: clickedTokenIndex });
  } else {
    console.log(`[Ludo Client] Invalid click outside active/movable selection: col ${gridX}, row ${gridY}`);
  }
}

/**
 * Client-Side Move Path Validators (Matching Server Authoritative limits)
 */
function evaluateMovableTokensIndices(playerColorIndex, diceValue, tokens) {
  const playerTokens = tokens[playerColorIndex];
  const movable = [];

  for (let i = 0; i < 4; i++) {
    const step = playerTokens[i];

    if (step === 56) {
      continue;
    }

    if (step === -1) {
      if (diceValue === 6) {
        // Can spawn if no own token occupies entrance step 0
        const ownOccupyingEntrance = playerTokens.some(otherStep => otherStep === 0);
        if (!ownOccupyingEntrance) {
          movable.push(i);
        }
      }
    } else {
      const targetStep = step + diceValue;
      if (targetStep <= 56) {
        // Cannot overlay own token except inside Finishing Cell
        const ownOccupantAtTarget = playerTokens.some(otherStep => otherStep === targetStep);
        if (!ownOccupantAtTarget || targetStep === 56) {
          movable.push(i);
        }
      }
    }
  }

  return movable;
}

/**
 * Show Match Ranked Leaderboard modal
 */
function showGameOverRankList(winnerOrder) {
  const container = document.getElementById('rankingListContainer');
  container.innerHTML = '';

  winnerOrder.forEach((winner, index) => {
    let rankBadge = `${index + 1}th`;
    if (index === 0) rankBadge = '🥇 1st PLACE';
    if (index === 1) rankBadge = '🥈 2nd PLACE';
    if (index === 2) rankBadge = '🥉 3rd PLACE';

    const colorS = PLAYERS_SETUP[winner.color];

    const element = document.createElement('div');
    element.className = `flex items-center justify-between p-3 rounded-2xl border bg-white/[0.02] border-white/5`;
    if (index === 0) {
      element.className += ' border-yellow-500/30 bg-yellow-500/5 shadow-md shadow-yellow-950/20';
    }

    element.innerHTML = `
      <div class="flex items-center gap-3">
        <span class="h-8 w-8 rounded-full flex items-center justify-center font-bold text-xs" style="background-color: ${colorS.color}; color: #ffffff">
          ${index + 1}
        </span>
        <span class="font-extrabold text-sm ${index === 0 ? 'text-yellow-400 font-display text-base' : 'text-white/80'}">
          ${winner.name}
        </span>
      </div>
      <span class="font-mono text-[10px] tracking-wide font-bold uppercase py-1 px-2.5 rounded-full ${index === 0 ? 'bg-yellow-500/15 text-yellow-400 border border-yellow-500/30' : 'bg-white/5 text-white/50'}">
        ${rankBadge}
      </span>
    `;
    container.appendChild(element);
  });

  // Display the Victory Modal overlay clearly
  const modal = document.getElementById('gameOverModal');
  modal.className = modal.className.replace('opacity-0 pointer-events-none', 'opacity-100');
  playFanfare();
}

/**
 * ═══════════════════════════════════════
 * CUSTOM WEB AUDIO SYNTHESIZER (GRACEFUL)
 * ═══════════════════════════════════════
 */
function initAudio() {
  if (audioCtx) return;
  try {
    const audioCtxClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new audioCtxClass();
  } catch(e) {
    console.warn('[Ludo Client] Web Audio is not supported by this container framework browser.');
  }
}

function playClickSound() {
  if (!soundOn || !audioCtx) return;
  try {
    initAudio();
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(650, audioCtx.currentTime); // High pitched clean chirp
    osc.frequency.exponentialRampToValueAtTime(100, audioCtx.currentTime + 0.1);
    
    gainNode.gain.setValueAtTime(0.04, audioCtx.currentTime);
    gainNode.gain.linearRampToValueAtTime(0.0001, audioCtx.currentTime + 0.1);

    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.12);
  } catch(e){}
}

function playMoveClickSound() {
  if (!soundOn || !audioCtx) return;
  try {
    initAudio();
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, audioCtx.currentTime); // Low block clack sound
    gainNode.gain.setValueAtTime(0.08, audioCtx.currentTime);
    gainNode.gain.linearRampToValueAtTime(0.0001, audioCtx.currentTime + 0.08);

    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.1);
  } catch(e){}
}

function playDiceRollSound() {
  if (!soundOn || !audioCtx) return;
  try {
    initAudio();
    const now = audioCtx.currentTime;
    
    // Rapid rattle: Play a succession of short noise bursts
    for (let i = 0; i < 5; i++) {
      const osc = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(150 + (i * 80), now + (i * 0.08));
      
      gainNode.gain.setValueAtTime(0.02, now + (i * 0.08));
      gainNode.gain.linearRampToValueAtTime(0.0001, now + (i * 0.08) + 0.06);
      
      osc.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      osc.start(now + (i * 0.08));
      osc.stop(now + (i * 0.08) + 0.08);
    }
  } catch(e){}
}

function playTurnReadyCue() {
  if (!soundOn || !audioCtx) return;
  try {
    initAudio();
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    osc.type = 'sine';
    const now = audioCtx.currentTime;
    osc.frequency.setValueAtTime(523.25, now); // C5
    osc.frequency.setValueAtTime(659.25, now + 0.1); // E5
    
    gainNode.gain.setValueAtTime(0.03, now);
    gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.25);

    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    osc.start();
    osc.stop(now + 0.28);
  } catch(e){}
}

function playFanfare() {
  if (!soundOn || !audioCtx) return;
  try {
    initAudio();
    const now = audioCtx.currentTime;
    const notes = [523.25, 587.33, 659.25, 783.99, 1046.50]; // C5, D5, E5, G5, C6
    
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + (idx * 0.12));
      
      gainNode.gain.setValueAtTime(0.05, now + (idx * 0.12));
      gainNode.gain.linearRampToValueAtTime(0.0001, now + (idx * 0.12) + 0.25);
      
      osc.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      osc.start(now + (idx * 0.12));
      osc.stop(now + (idx * 0.12) + 0.28);
    });
  } catch(e){}
}

/**
 * ═══════════════════════════════════════
 * LIGHTWEIGHT CONFETTI Cascade RENDERER
 * ═══════════════════════════════════════
 */
function startConfettiCascade() {
  const cCanvas = document.getElementById('confettiCanvas');
  const cCtx = cCanvas.getContext('2d');
  
  // Set accurate full modal matching sizes
  cCanvas.width = cCanvas.parentElement.clientWidth;
  cCanvas.height = cCanvas.parentElement.clientHeight;

  confettiParticles = [];
  confettiActive = true;

  const colorsList = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22'];

  for (let i = 0; i < 90; i++) {
    confettiParticles.push({
      x: Math.random() * cCanvas.width,
      y: Math.random() * cCanvas.height - cCanvas.height,
      radiusX: Math.random() * 4 + 3,
      radiusY: Math.random() * 8 + 4,
      color: colorsList[Math.floor(Math.random() * colorsList.length)],
      speedY: Math.random() * 3 + 2,
      speedX: Math.random() * 2 - 1,
      rotation: Math.random() * 360,
      rotationSpeed: Math.random() * 4 - 2
    });
  }

  if (confettiTimer) cancelAnimationFrame(confettiTimer);

  function physicsLoop() {
    if (!confettiActive) return;
    cCtx.clearRect(0, 0, cCanvas.width, cCanvas.height);

    confettiParticles.forEach(p => {
      // Advance physics frames
      p.y += p.speedY;
      p.x += p.speedX;
      p.rotation += p.rotationSpeed;

      // Wrap around bounds
      if (p.y > cCanvas.height) {
        p.y = -10;
        p.x = Math.random() * cCanvas.width;
      }

      cCtx.save();
      cCtx.translate(p.x, p.y);
      cCtx.rotate((p.rotation * Math.PI) / 180);
      cCtx.fillStyle = p.color;
      cCtx.fillRect(-p.radiusX, -p.radiusY, p.radiusX * 2, p.radiusY * 2);
      cCtx.restore();
    });

    confettiTimer = requestAnimationFrame(physicsLoop);
  }

  physicsLoop();
}

/**
 * Register Basic PWA Service Worker for offline asset caching compatibility
 */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js').then((reg) => {
      console.log('[PWA SW] Offline caching register success.');
    }).catch((err) => {
      console.warn('[PWA SW] offline register failed:', err);
    });
  });
}
