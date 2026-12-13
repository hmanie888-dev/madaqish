import {
  createPlayer,
  evaluateHand,
  MadaqishGame,
  MIN_STEP
} from './engine.js';
import {
  assignBotPersonas,
  decideBotBet,
  decideBotMusharrihResponse,
  decideBotTashriyahResponse,
  maybeBotInitiateTashriyahRequest,
  maybeBotUsePowerCard,
  runBotMusharrihInitialOffers
} from './network.js';
import { AVATARS, getAvatarByIndex, getAvatarSvg } from './avatars.js';
import { getAllCardsWithImg, RARITY_LABELS } from './powerCards.js';

const STORAGE_KEY = 'madaqish_profile_v1';
const ACTIVE_ROOM_KEY = 'madaqish_active_room_v1';
const OFFLINE_GAME_KEY = 'madaqish_offline_game_v1';
const LOG_HIDDEN_KEY = 'madaqish_hide_log_v1';

let profile = loadLocalProfile();
let selectedAvatarId = profile ? profile.avatar : AVATARS[0].id;
let game = null;
let isOnlineMode = false;
let ws = null;
let myPlayerId = profile ? profile.playerId : 'p0';
let onlineHost = null;
let botTimer = null;
let offlineTurnTimeout = null;
let lastOfflineTimerKey = null;
let toastTimer = null;
let soundEnabled = true;
let isLogHidden = (() => {
  try { return localStorage.getItem(LOG_HIDDEN_KEY) === '1'; } catch { return false; }
})();
let audioCtx = null;
let lastNotifiedPhase = null;
let lastNotifiedTurn = null;
let lastAutoBetKey = '';
let justRevealedCards = false;
let offlineRewardedRound = 0;
let draftOfferAmounts = {};
let dealtCardCount = 4;
let isDealing = false;
let dealTimers = [];
let lastDealtRoundNum = 0;
let lastPublicCardSeq = 0;
let lastYellowCardSeq = 0;
let yellowCardTimer = null;
let seenPublicSeqs = new Set();
let cinematicQueue = [];
let isPlayingCinematic = false;
let seenPrivateSeqs = new Set();
let newlyDroppedUids = new Set();
let fxTimer = null;
let shownPrizeChoiceKey = '';
let prizeChoiceTimer = null;

// DOM Elements
const elGameScreen = document.getElementById('game-screen');
const elOverlay = document.getElementById('auth-lobby-overlay');

function showGameScreen() {
  elOverlay.classList.add('hidden');
  elGameScreen.classList.remove('hidden');
}

function showMenuScreen() {
  elGameScreen.classList.add('hidden');
  elOverlay.classList.remove('hidden');
}

function saveActiveRoomCode(code) {
  try {
    if (code) localStorage.setItem(ACTIVE_ROOM_KEY, code);
    else localStorage.removeItem(ACTIVE_ROOM_KEY);
  } catch { /* ignore */ }
}

function getActiveRoomCode() {
  try { return localStorage.getItem(ACTIVE_ROOM_KEY); } catch { return null; }
}

function saveOfflineGameState() {
  if (isOnlineMode || !game) return;
  try {
    const snap = {
      settings: game.settings,
      players: game.players,
      dealerIndex: game.dealerIndex,
      roundNumber: game.roundNumber,
      phase: game.phase,
      currentTurnIndex: game.currentTurnIndex,
      highestBet: game.highestBet,
      musharrihId: game.musharrihId,
      tashriyahOffers: game.tashriyahOffers,
      roundLog: game.roundLog,
      lastResults: game.lastResults,
      offlineRewardedRound
    };
    localStorage.setItem(OFFLINE_GAME_KEY, JSON.stringify(snap));
  } catch { /* ignore */ }
}

function clearOfflineGameState() {
  try { localStorage.removeItem(OFFLINE_GAME_KEY); } catch { /* ignore */ }
}

function restoreOfflineGameState() {
  try {
    const raw = localStorage.getItem(OFFLINE_GAME_KEY);
    if (!raw) return false;
    const snap = JSON.parse(raw);
    if (!snap || !Array.isArray(snap.players) || snap.players.length < 2) return false;

    isOnlineMode = false;
    myPlayerId = profile ? profile.playerId : snap.players[0].id;
    offlineRewardedRound = snap.offlineRewardedRound || 0;
    assignBotPersonas(snap.players);
    const restored = new MadaqishGame(snap.players, snap.settings || {});
    restored.dealerIndex = snap.dealerIndex;
    restored.roundNumber = snap.roundNumber;
    restored.phase = snap.phase;
    restored.currentTurnIndex = snap.currentTurnIndex;
    restored.highestBet = snap.highestBet;
    restored.musharrihId = snap.musharrihId;
    restored.tashriyahOffers = snap.tashriyahOffers || {};
    restored.roundLog = snap.roundLog || [];
    restored.lastResults = snap.lastResults || null;
    game = restored;
    lastNotifiedPhase = game.phase;
    lastNotifiedTurn = `${game.roundNumber}-${game.phase}-${game.currentTurnIndex}`;
    showGameScreen();
    render();
    scheduleBotTurnIfNeeded();
    return true;
  } catch {
    return false;
  }
}
const elSetupSection = document.getElementById('setup-section');
const elHubSection = document.getElementById('hub-section');
const elRoomSection = document.getElementById('room-section');
const elProfileNameInput = document.getElementById('profile-name-input');
const elAvatarPicker = document.getElementById('avatar-picker');
const elSetupError = document.getElementById('setup-error');
const elLobbyError = document.getElementById('lobby-error');
const elHubAvatar = document.getElementById('hub-avatar');
const elHubUsername = document.getElementById('hub-username');
const elHubCoins = document.getElementById('hub-coins');
const elHubPoints = document.getElementById('hub-points');
const elTopAvatar = document.getElementById('top-avatar');
const elTopCoins = document.getElementById('top-coins');
const elTopPoints = document.getElementById('top-points');
const elLeaderboardList = document.getElementById('leaderboard-list');
const elDisplayRoomCode = document.getElementById('display-room-code');
const elRoomMembersList = document.getElementById('room-members-list');
const elBtnStartOnline = document.getElementById('btn-start-online');
const elWaitingHostMsg = document.getElementById('waiting-host-msg');

const elRoundBadge = document.getElementById('round-badge');
const elPhaseBadge = document.getElementById('phase-badge');
const elTimerBadge = document.getElementById('timer-badge');
const elHighestBet = document.getElementById('highest-bet');

function getStep() {
  return (game && game.settings && game.settings.minStep) ? game.settings.minStep : MIN_STEP;
}

let timerTickInterval = null;
function updateTurnTimerDisplay() {
  if (!game || game.phase !== 'BETTING' || !game.turnDeadline || isDealing) {
    elTimerBadge.classList.add('hidden');
    return;
  }
  const leftMs = game.turnDeadline - Date.now();
  const leftSec = Math.max(0, Math.ceil(leftMs / 1000));
  elTimerBadge.textContent = `⏱ ${leftSec} ث`;
  elTimerBadge.classList.remove('hidden');
  elTimerBadge.classList.toggle('urgent', leftSec <= 5);
}
timerTickInterval = setInterval(updateTurnTimerDisplay, 250);
const elRichestBanner = document.getElementById('richest-banner');
const elMusharrihBanner = document.getElementById('musharrih-banner');
const elTashriyahDrawer = document.getElementById('tashriyah-drawer');
const elTashriyahBudget = document.getElementById('tashriyah-budget');
const elTashriyahList = document.getElementById('tashriyah-list');
const elBtnTriggerMadaqish = document.getElementById('btn-trigger-madaqish');
const elMyOfferBox = document.getElementById('my-offer-box');
const elMyOfferStatus = document.getElementById('my-offer-status');
const elMyOfferIncoming = document.getElementById('my-offer-incoming');
const elMyOfferInput = document.getElementById('my-offer-input');
const elBtnMyAccept = document.getElementById('btn-my-accept');
const elBtnMyReject = document.getElementById('btn-my-reject');
const elBtnMySendOffer = document.getElementById('btn-my-send-offer');
const elMadaqishSpread = document.getElementById('madaqish-spread');
const elWinnerEmblem = document.getElementById('winner-emblem');
const elSpreadGrid = document.getElementById('spread-grid');
const elResultsPanel = document.getElementById('results-panel');
const elResultsTitle = document.getElementById('results-title');
const elResultsList = document.getElementById('results-list');
const elRoundLog = document.getElementById('round-log');
const elBettingControls = document.getElementById('betting-controls');
const elBetRuleHint = document.getElementById('bet-rule-hint');
const elBetRaiseWrap = document.getElementById('bet-raise-wrap');
const elBtnBet = document.getElementById('btn-bet');
const elBetInput = document.getElementById('bet-amount-input');
const elTurnToast = document.getElementById('turn-toast');
const elCelebrationLayer = document.getElementById('celebration-layer');
const elBtnSound = document.getElementById('btn-sound');
const elBtnToggleLog = document.getElementById('btn-toggle-log');
const elBtnHostKickMenu = document.getElementById('btn-host-kick-menu');
const elBtnHostPunishMenu = document.getElementById('btn-host-punish-menu');
const elBtnVoteCancel = document.getElementById('btn-vote-cancel');

function applyLogVisibility() {
  if (elRoundLog) {
    elRoundLog.classList.toggle('log-user-hidden', isLogHidden);
  }
  if (elBtnToggleLog) {
    elBtnToggleLog.textContent = isLogHidden ? '📜 الأحداث' : '📜 إخفاء الأحداث';
  }
}

function scheduleOfflineTurnTimeout() {
  if (isOnlineMode || !game) return;
  const sec = Number(game.settings?.turnTimerSeconds || 0);
  if (game.phase !== 'BETTING' || sec <= 0 || isDealing) {
    clearTimeout(offlineTurnTimeout);
    if (!isDealing && game) game.turnDeadline = null;
    if (game.phase !== 'BETTING') lastOfflineTimerKey = null;
    return;
  }
  const current = game.players[game.currentTurnIndex];
  if (!current || current.eliminated) {
    clearTimeout(offlineTurnTimeout);
    game.turnDeadline = null;
    return;
  }
  const key = `${game.roundNumber}-${game.currentTurnIndex}`;
  if (key === lastOfflineTimerKey && game.turnDeadline) return;

  lastOfflineTimerKey = key;
  clearTimeout(offlineTurnTimeout);
  game.turnDeadline = Date.now() + sec * 1000;
  offlineTurnTimeout = setTimeout(() => {
    if (!isOnlineMode && game && game.phase === 'BETTING') {
      const stillCurrent = game.players[game.currentTurnIndex];
      if (stillCurrent && stillCurrent.id === current.id) {
        game.roundLog.push(`⏱ انتهى وقت ${stillCurrent.name} — تم انسحابه تلقائياً`);
        game.placeBet(stillCurrent.id, 'fold');
        playSound('turn');
        render();
        scheduleBotTurnIfNeeded();
      }
    }
  }, sec * 1000);
}

const elViewMainMenu = document.getElementById('view-main-menu');
const elViewCreateRoom = document.getElementById('view-create-room');
const elViewJoinRoom = document.getElementById('view-join-room');
const elViewStatsLb = document.getElementById('view-stats-lb');

function showMenuView(viewName) {
  elViewMainMenu.classList.toggle('hidden', viewName !== 'main');
  elViewCreateRoom.classList.toggle('hidden', viewName !== 'create');
  elViewJoinRoom.classList.toggle('hidden', viewName !== 'join');
  elViewStatsLb.classList.toggle('hidden', viewName !== 'stats');
  const hubCard = document.querySelector('.auth-card.hub-card');
  if (hubCard) {
    hubCard.classList.toggle('settings-wide-mode', viewName === 'create');
  }
  if (viewName === 'stats') {
    renderProfileUI();
    sendWs('get_leaderboard');
  }
}

// --- Local Profile Auto-Session ---
function loadLocalProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.playerId && parsed.name) return parsed;
    }
  } catch { /* ignore */ }
  return null;
}

function saveLocalProfile(p) {
  profile = p;
  myPlayerId = p.playerId;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch { /* ignore */ }
  renderProfileUI();
}

function generatePlayerId() {
  return 'pl_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function renderAvatarPicker() {
  elAvatarPicker.innerHTML = AVATARS.map(a => `
    <button type="button" class="avatar-option ${a.id === selectedAvatarId ? 'selected' : ''}" data-avatar-id="${a.id}">
      <div class="avatar-circle pick">${a.svg}</div>
      <span>${a.label}</span>
    </button>
  `).join('');

  elAvatarPicker.querySelectorAll('.avatar-option').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedAvatarId = btn.getAttribute('data-avatar-id');
      renderAvatarPicker();
    });
  });
}

function renderProfileUI() {
  if (!profile) return;
  const svg = getAvatarSvg(profile.avatar);
  elHubAvatar.innerHTML = svg;
  elHubUsername.textContent = profile.name;
  elHubCoins.textContent = (profile.coins || 0).toLocaleString();
  elHubPoints.textContent = (profile.points || 0).toLocaleString();

  elTopAvatar.innerHTML = svg;
  elTopCoins.textContent = `💰 ${(profile.coins || 0).toLocaleString()}`;
  elTopPoints.textContent = `⭐ ${(profile.points || 0).toLocaleString()}`;

  // Stats tab values
  document.getElementById('stat-coins').textContent = (profile.coins || 0).toLocaleString();
  document.getElementById('stat-points').textContent = (profile.points || 0).toLocaleString();
  document.getElementById('stat-rounds-won').textContent = (profile.roundsWon || 0).toLocaleString();
  document.getElementById('stat-games-won').textContent = (profile.gamesWon || 0).toLocaleString();
  document.getElementById('stat-best-win').textContent = (profile.bestRoundWin || 0).toLocaleString();
  document.getElementById('stat-games-played').textContent = (profile.gamesPlayed || 0).toLocaleString();
}

function renderLeaderboard(list) {
  if (!list || list.length === 0) {
    elLeaderboardList.innerHTML = `<div class="auth-sub">لا يوجد متصدرون بعد — ابدأ اللعب لتتصدر القائمة!</div>`;
    return;
  }
  const medals = ['🥇', '🥈', '🥉'];
  elLeaderboardList.innerHTML = list.map((entry, idx) => {
    const isMe = profile && entry.playerId === profile.playerId;
    const rankLabel = medals[idx] || `#${idx + 1}`;
    return `
      <div class="lb-row ${isMe ? 'lb-me' : ''}">
        <div class="lb-left">
          <span class="lb-rank">${rankLabel}</span>
          <div class="avatar-circle sm">${getAvatarSvg(entry.avatar)}</div>
          <span class="lb-name">${entry.name}${isMe ? ' (أنت)' : ''}</span>
        </div>
        <div class="lb-right">
          <span class="currency-pill points">⭐ ${entry.points.toLocaleString()}</span>
          <span class="currency-pill coins">💰 ${entry.coins.toLocaleString()}</span>
        </div>
      </div>
    `;
  }).join('');
}

// --- WebSocket Connection & Auto-Sync ---
function connectWebSocket() {
  if (ws && ws.readyState <= 1) return ws;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}`);

  ws.addEventListener('open', () => {
    if (profile) {
      sendWs('sync_profile', {
        playerId: profile.playerId,
        name: profile.name,
        avatar: profile.avatar
      });
      const savedRoom = getActiveRoomCode();
      if (savedRoom) {
        sendWs('rejoin_room', { code: savedRoom });
      }
    }
  });

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'profile_updated' && msg.profile) {
      const merged = {
        ...msg.profile,
        coins: Math.max(msg.profile.coins || 0, profile?.coins || 0),
        points: Math.max(msg.profile.points || 0, profile?.points || 0)
      };
      saveLocalProfile(merged);
    } else if (msg.type === 'rejoin_failed') {
      saveActiveRoomCode(null);
      if (!restoreOfflineGameState()) {
        showMenuScreen();
        elSetupSection.classList.add('hidden');
        elRoomSection.classList.add('hidden');
        elHubSection.classList.remove('hidden');
        showMenuView('main');
      }
    } else if (msg.type === 'leaderboard_data') {
      renderLeaderboard(msg.leaderboard);
    } else if (msg.type === 'room_error') {
      elLobbyError.textContent = msg.error;
      elLobbyError.classList.remove('hidden');
    } else if (msg.type === 'room_updated') {
      clearOfflineGameState();
      saveActiveRoomCode(msg.room.code);
      elLobbyError.classList.add('hidden');
      elHubSection.classList.add('hidden');
      elRoomSection.classList.remove('hidden');
      showMenuScreen();
      onlineHost = msg.room.host;
      const isHost = msg.room.host === myPlayerId;
      elDisplayRoomCode.textContent = msg.room.code;
      elRoomMembersList.innerHTML = msg.room.members
        .map(m => `
          <div class="room-member-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              <div class="avatar-circle sm">${getAvatarSvg(m.avatar)}</div>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${m.name}${m.id === msg.room.host ? ' (المضيف)' : ''}</span>
            </div>
            ${isHost && m.id !== myPlayerId ? `<button type="button" class="btn btn-danger btn-xs" data-kick-lobby="${m.id}">🚫 طرد</button>` : ''}
          </div>
        `).join('');
      elRoomMembersList.querySelectorAll('[data-kick-lobby]').forEach(btn => {
        btn.addEventListener('click', () => {
          const targetId = btn.getAttribute('data-kick-lobby');
          sendWs('kick_player', { targetId });
        });
      });
      elBtnStartOnline.classList.toggle('hidden', !isHost);
      elWaitingHostMsg.classList.toggle('hidden', isHost);
    } else if (msg.type === 'kicked_from_room') {
      clearTimeout(botTimer);
      clearTimeout(offlineTurnTimeout);
      saveActiveRoomCode(null);
      isOnlineMode = false;
      game = null;
      showMenuScreen();
      elSetupSection.classList.add('hidden');
      elRoomSection.classList.add('hidden');
      elHubSection.classList.remove('hidden');
      showMenuView('main');
      alert(msg.message || 'تم طردك من الغرفة بواسطة المضيف');
    } else if (msg.type === 'game_state') {
      clearOfflineGameState();
      showGameScreen();
      isOnlineMode = true;
      applyOnlineState(msg.state);
      render();
    } else if (msg.type === 'game_error') {
      alert(msg.error);
    }
  });

  return ws;
}

function sendWs(type, payload = {}) {
  const socket = connectWebSocket();
  const sendNow = () => {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify({ type, ...payload }));
    }
  };
  if (socket.readyState === 1) sendNow();
  else socket.addEventListener('open', sendNow, { once: true });
}

function applyOnlineState(state) {
  if (state.hostId) onlineHost = state.hostId;
  const myIdx = state.players.findIndex(p => p.id === state.myId);
  const rotated = myIdx > 0
    ? [...state.players.slice(myIdx), ...state.players.slice(0, myIdx)]
    : state.players;

  const shiftIndex = (idx) => (myIdx > 0 ? (idx - myIdx + state.players.length) % state.players.length : idx);

  game = {
    ...state,
    players: rotated,
    dealerIndex: shiftIndex(state.dealerIndex),
    currentTurnIndex: shiftIndex(state.currentTurnIndex),
    getMusharrih: () => rotated.find(p => p.id === state.musharrihId),
    getInRoundPlayers: () => rotated.filter(p => !p.eliminated && !p.folded),
    getRichestPlayer: () => {
      const act = rotated.filter(p => !p.eliminated);
      return act.length ? [...act].sort((a, b) => (b.balance + b.currentBet) - (a.balance + a.currentBet))[0] : null;
    },
    getRemainingTashriyahBudget: () => {
      const m = rotated.find(p => p.id === state.musharrihId);
      if (!m) return 0;
      const paid = rotated.filter(p => p.settled).reduce((s, p) => s + p.tashriyahAmount, 0);
      return Math.max(0, m.currentBet - paid);
    }
  };
}

// --- Synthesized Sound Effects (Web Audio API) ---
function playSound(type) {
  if (!soundEnabled) return;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const now = audioCtx.currentTime;
    const playTone = (freq, start, dur, wave = 'sine', gainVal = 0.12) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(gainVal, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + dur);
    };

    const playCardFlick = (startTime, pitch = 1400, dur = 0.055) => {
      const bufferSize = Math.floor(audioCtx.sampleRate * dur);
      const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.35));
      }
      const noise = audioCtx.createBufferSource();
      noise.buffer = buffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(pitch, startTime);
      filter.Q.setValueAtTime(1.4, startTime);
      const gain = audioCtx.createGain();
      gain.gain.setValueAtTime(0.24, startTime);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + dur);
      noise.connect(filter);
      filter.connect(gain);
      gain.connect(audioCtx.destination);
      noise.start(startTime);
    };

    if (type === 'deal') {
      playCardFlick(now, 1600, 0.06);
    } else if (type === 'shuffle') {
      playCardFlick(now, 1200, 0.05);
      playCardFlick(now + 0.07, 1350, 0.05);
      playCardFlick(now + 0.14, 1500, 0.05);
      playCardFlick(now + 0.21, 1400, 0.05);
    } else if (type === 'turn') {
      playTone(520, now, 0.1, 'triangle', 0.1);
      playTone(660, now + 0.08, 0.12, 'triangle', 0.1);
    } else if (type === 'bet') {
      playTone(440, now, 0.08, 'sine', 0.12);
      playTone(587, now + 0.06, 0.11, 'sine', 0.12);
    } else if (type === 'tashriyah') {
      playTone(587, now, 0.12, 'triangle', 0.12);
      playTone(740, now + 0.1, 0.16, 'triangle', 0.12);
    } else if (type === 'madaqish') {
      playTone(220, now, 0.18, 'sawtooth', 0.09);
      playTone(330, now + 0.14, 0.25, 'triangle', 0.12);
    } else if (type === 'win') {
      playTone(523.25, now, 0.15, 'triangle', 0.14);
      playTone(659.25, now + 0.12, 0.15, 'triangle', 0.14);
      playTone(783.99, now + 0.24, 0.2, 'triangle', 0.14);
      playTone(1046.5, now + 0.36, 0.4, 'triangle', 0.16);
    } else if (type === 'reward') {
      playCardFlick(now, 1750, 0.06);
      playTone(587.33, now + 0.06, 0.14, 'triangle', 0.14);
      playTone(783.99, now + 0.16, 0.14, 'triangle', 0.15);
      playTone(987.77, now + 0.26, 0.16, 'triangle', 0.16);
      playTone(1174.66, now + 0.36, 0.38, 'triangle', 0.18);
    } else if (type === 'shield') {
      playCardFlick(now, 1500, 0.06);
      playTone(330, now + 0.42, 0.28, 'sine', 0.16);
      playTone(495, now + 0.48, 0.34, 'triangle', 0.15);
      playTone(660, now + 0.54, 0.42, 'sine', 0.16);
      playTone(990, now + 0.62, 0.45, 'triangle', 0.12);
    } else if (type === 'double') {
      playCardFlick(now, 1800, 0.06);
      playTone(523.25, now + 0.42, 0.12, 'triangle', 0.15);
      playTone(659.25, now + 0.5, 0.12, 'triangle', 0.15);
      playTone(783.99, now + 0.58, 0.14, 'triangle', 0.16);
      playTone(1046.5, now + 0.66, 0.42, 'triangle', 0.18);
      playTone(1318.5, now + 0.72, 0.38, 'sine', 0.13);
    } else if (type === 'sabotage') {
      playCardFlick(now, 1300, 0.06);
      playTone(185, now + 0.42, 0.24, 'sawtooth', 0.14);
      playTone(130, now + 0.52, 0.32, 'sawtooth', 0.15);
      playTone(92, now + 0.64, 0.38, 'triangle', 0.16);
    } else if (type === 'spy') {
      playCardFlick(now, 1900, 0.05);
      playTone(880, now + 0.15, 0.12, 'sine', 0.11);
      playTone(659.25, now + 0.26, 0.18, 'sine', 0.12);
      playTone(987.77, now + 0.4, 0.24, 'triangle', 0.11);
    } else if (type === 'escape' || type === 'friends') {
      playCardFlick(now, 1650, 0.06);
      playTone(523.25, now + 0.42, 0.15, 'triangle', 0.14);
      playTone(659.25, now + 0.52, 0.18, 'triangle', 0.15);
      playTone(880, now + 0.64, 0.35, 'sine', 0.16);
    } else if (type === 'lose') {
      playTone(392, now, 0.18, 'sine', 0.11);
      playTone(311, now + 0.16, 0.28, 'sine', 0.11);
    } else if (type === 'whistle') {
      // Realistic Referee Whistle Trill
      const osc = audioCtx.createOscillator();
      const lfo = audioCtx.createOscillator();
      const lfoGain = audioCtx.createGain();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2850, now);
      osc.frequency.linearRampToValueAtTime(3020, now + 0.18);
      osc.frequency.linearRampToValueAtTime(2780, now + 0.65);
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(36, now);
      lfoGain.gain.setValueAtTime(140, now);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.04);
      gain.gain.setValueAtTime(0.17, now + 0.52);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.78);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      lfo.start(now);
      osc.stop(now + 0.8);
      lfo.stop(now + 0.8);
    }
  } catch { /* ignore */ }
}

function showTurnToast(message, isEnd = false) {
  clearTimeout(toastTimer);
  elTurnToast.textContent = message;
  elTurnToast.className = `turn-toast ${isEnd ? 'toast-end' : ''}`;
  void elTurnToast.offsetWidth;
  toastTimer = setTimeout(() => {
    elTurnToast.classList.add('hidden');
  }, isEnd ? 3400 : 1800);
}

function clearDealTimers() {
  dealTimers.forEach(t => clearTimeout(t));
  dealTimers = [];
  isDealing = false;
}

function triggerCardByCardDeal(onComplete) {
  clearDealTimers();
  isDealing = true;
  dealtCardCount = 0;
  playSound('shuffle');
  showTurnToast(`🃏 الجولة ${game.roundNumber} — جاري توزيع الأوراق...`);
  renderSeats();
  renderControls();

  // Pause briefly after shuffle, then deal 1 card at a time (4 cards)
  const initialPause = 520;
  const stepMs = 240;

  for (let c = 1; c <= 4; c++) {
    const t = setTimeout(() => {
      dealtCardCount = c;
      playSound('deal');
      renderSeats();
    }, initialPause + (c - 1) * stepMs);
    dealTimers.push(t);
  }

  // Calm breathing pause after the 4th card lands before betting starts
  const doneTimer = setTimeout(() => {
    isDealing = false;
    dealtCardCount = 4;
    renderSeats();
    renderControls();
    notifyTransitions();
    if (onComplete) onComplete();
  }, initialPause + 4 * stepMs + 480);
  dealTimers.push(doneTimer);
}

function showSeatPop(seatIdx, text) {
  const seatEl = document.getElementById(`seat-sq-${seatIdx}`) || document.getElementById(`seat-${seatIdx}`);
  if (!seatEl) return;
  const pop = document.createElement('div');
  pop.className = 'action-pop';
  pop.textContent = text;
  seatEl.appendChild(pop);
  setTimeout(() => pop.remove(), 1500);
}

function triggerConfetti() {
  elCelebrationLayer.innerHTML = '';
  const colors = ['#f3c669', '#ffd54f', '#ef5350', '#66bb6a', '#fff8e7', '#ab47bc'];
  for (let i = 0; i < 48; i++) {
    const piece = document.createElement('div');
    piece.className = 'confetti-piece';
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.backgroundColor = colors[i % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.45}s`;
    piece.style.width = `${7 + Math.random() * 6}px`;
    piece.style.height = `${11 + Math.random() * 8}px`;
    elCelebrationLayer.appendChild(piece);
  }
  setTimeout(() => {
    elCelebrationLayer.innerHTML = '';
  }, 3000);
}

function applyOfflineRewardsIfNeeded() {
  if (isOnlineMode || !profile || !game) return;
  if (game.phase !== 'PAYOUT' && game.phase !== 'GAME_OVER') return;
  if (offlineRewardedRound === game.roundNumber) return;
  offlineRewardedRound = game.roundNumber;

  const myDetail = (game.lastResults?.details || []).find(d => d.id === myPlayerId);
  let coinsDelta = 0;
  let pointsDelta = 0;
  let wonRound = false;
  let wonGame = false;
  let playedGame = false;

  if (myDetail && myDetail.net > 0) {
    coinsDelta = myDetail.net;
    wonRound = true;
    profile.coins = (profile.coins || 50000) + coinsDelta;
    profile.roundsWon = (profile.roundsWon || 0) + 1;
    if (coinsDelta > (profile.bestRoundWin || 0)) {
      profile.bestRoundWin = coinsDelta;
    }
  }

  if (game.phase === 'GAME_OVER') {
    playedGame = true;
    profile.gamesPlayed = (profile.gamesPlayed || 0) + 1;
    const matchWinnerId = game.lastResults?.matchWinnerId || game.getActivePlayers()[0]?.id;
    if (matchWinnerId === myPlayerId) {
      pointsDelta = 100;
      wonGame = true;
      profile.points = (profile.points || 0) + 100;
      profile.gamesWon = (profile.gamesWon || 0) + 1;
    }
  }

  saveLocalProfile(profile);
  sendWs('sync_offline_stats', { coinsDelta, pointsDelta, wonRound, wonGame, playedGame });
}

function notifyTransitions() {
  if (game.phase === 'BETTING') {
    const turnKey = `${game.roundNumber}-${game.phase}-${game.currentTurnIndex}`;
    if (turnKey !== lastNotifiedTurn) {
      lastNotifiedTurn = turnKey;
      const current = game.players[game.currentTurnIndex];
      if (current) {
        playSound('turn');
        showTurnToast(current.id === myPlayerId ? '🎯 دورك الآن في المزايدة!' : `⏳ انتقل الدور إلى ${current.name}`);
      }
    }
  } else if (game.phase !== lastNotifiedPhase) {
    if (game.phase === 'TASHRIYAH') {
      draftOfferAmounts = {};
      const m = game.getMusharrih();
      playSound('tashriyah');
      showTurnToast(`🔔 بدأ التفاوض (التشريه) — المشرّه: ${m ? m.name : ''}`);
    } else if (game.phase === 'MADAQISH_CHOICE') {
      justRevealedCards = true;
      for (let k = 0; k < 4; k++) {
        setTimeout(() => playSound('deal'), k * 90);
      }
      const winnerName = game.pendingMadaqishChoice?.winnerName || '';
      showTurnToast(`🃏 فرش الأوراق (مداقش) — الفائز: ${winnerName}!`);
    } else if (game.phase === 'PAYOUT' || game.phase === 'GAME_OVER') {
      if (lastNotifiedPhase !== 'MADAQISH_CHOICE') {
        justRevealedCards = true;
        if ((game.lastResults?.showdownHands || []).length > 0) {
          for (let k = 0; k < 4; k++) {
            setTimeout(() => playSound('deal'), k * 90);
          }
        }
      }
      applyOfflineRewardsIfNeeded();
      const winners = game.lastResults ? game.lastResults.winners : [];
      const humanWon = winners.includes(myPlayerId);
      const winnerNames = winners
        .map(id => game.players.find(p => p.id === id)?.name)
        .filter(Boolean)
        .join(' و ');

      playSound(humanWon ? 'win' : 'lose');
      triggerConfetti();

      let msg = humanWon ? '🏆 مبروك! فزت بالجولة وزادت فلوسك!' : `🏆 انتهت الجولة — الفائز: ${winnerNames}`;
      if (game.phase === 'GAME_OVER' && humanWon) {
        msg = '🎉 بطل القيم! حصلت على +100 نقطة! ⭐';
      }
      showTurnToast(msg, true);
    }
  }
  lastNotifiedPhase = game.phase;
}

function renderCardConfigEditor() {
  const listEl = document.getElementById('card-config-list');
  if (!listEl) return;
  const allCards = getAllCardsWithImg();
  listEl.innerHTML = allCards.map(c => `
    <div class="card-cfg-row">
      <label class="card-cfg-left">
        <input type="checkbox" checked data-cfg-enable="${c.key}" />
        <img src="${c.img}" alt="${c.name}" class="card-cfg-thumb" />
        <span>${c.name} (${RARITY_LABELS[c.rarity]})</span>
      </label>
      <select class="card-cfg-select" data-cfg-rarity="${c.key}">
        <option value="silver" ${c.rarity === 'silver' ? 'selected' : ''}>فضي</option>
        <option value="gold" ${c.rarity === 'gold' ? 'selected' : ''}>ذهبي</option>
        <option value="epic" ${c.rarity === 'epic' ? 'selected' : ''}>إيبك</option>
      </select>
    </div>
  `).join('');
}

function collectRoomSettings() {
  const enhancedMode = document.getElementById('set-enhanced-mode').checked;
  const cardConfig = {};
  document.querySelectorAll('[data-cfg-enable]').forEach(cb => {
    const key = cb.getAttribute('data-cfg-enable');
    const sel = document.querySelector(`[data-cfg-rarity="${key}"]`);
    cardConfig[key] = {
      enabled: cb.checked,
      rarity: sel ? sel.value : 'silver'
    };
  });

  return {
    startingBalance: Number(document.getElementById('set-starting-balance').value) || 50000,
    minStep: Number(document.getElementById('set-min-step').value) || 1000,
    showBalances: document.getElementById('set-show-balances').checked,
    showRankingBoard: document.getElementById('set-show-ranking').checked,
    enhancedMode,
    allowPrizeChoice: document.getElementById('set-allow-prize-choice')?.checked ?? true,
    powerCardRevealTiming: document.getElementById('set-card-reveal-timing')?.value || 'madaqish',
    tieRule: document.getElementById('set-tie-rule')?.value || 'win_all',
    noChallengerRule: document.getElementById('set-no-challenger')?.value || 'win',
    allowCancelVote: document.getElementById('set-allow-cancel-vote')?.checked ?? true,
    cardConfig: enhancedMode ? cardConfig : null,
    turnTimerSeconds: Number(document.getElementById('set-turn-timer').value) || 0,
    winTargetBalance: Number(document.getElementById('set-win-target').value) || 0,
    secondChanceEnabled: document.getElementById('set-second-chance').checked,
    maxRounds: Number(document.getElementById('set-max-rounds').value) || 0
  };
}

let rewardFlyTimer1 = null;
let rewardFlyTimer2 = null;

function triggerCardRewardFly(card, title, reason) {
  const elFly = document.getElementById('card-reward-fly');
  const elImg = document.getElementById('reward-fly-img');
  const elLabel = document.getElementById('reward-fly-label');
  const elDesc = document.getElementById('reward-fly-desc');
  const elDock = document.getElementById('power-cards-dock');
  if (!elFly || !elImg || !elLabel) return;

  clearTimeout(rewardFlyTimer1);
  clearTimeout(rewardFlyTimer2);

  // Reset inline position to dead center before pop-in
  elFly.style.top = '50%';
  elFly.style.left = '50%';
  elFly.style.transform = 'translate(-50%, -50%) scale(1)';
  elFly.style.opacity = '1';

  elImg.src = card.img || `assets/cards/${card.key}.png`;
  elLabel.textContent = `${title}${reason ? ' • ' + reason : ''}`;
  if (elDesc) {
    elDesc.textContent = card.desc || '';
  }

  elFly.className = 'card-reward-fly fly-enter';
  void elFly.offsetWidth;

  // Hold big in center for 1.45s so player reads card & explanation, then fly directly into wallet!
  rewardFlyTimer1 = setTimeout(() => {
    elFly.classList.remove('fly-enter');
    if (elDock && !elDock.classList.contains('hidden')) {
      const rect = elDock.getBoundingClientRect();
      const targetX = rect.left + rect.width * 0.5;
      const targetY = rect.top + rect.height * 0.5;
      elFly.style.left = `${targetX}px`;
      elFly.style.top = `${targetY}px`;
      elFly.style.transform = 'translate(-50%, -50%) scale(0.24) rotate(-8deg)';
      elFly.style.opacity = '0.12';
    } else {
      elFly.classList.add('fly-to-wallet');
    }
  }, 1450);

  rewardFlyTimer2 = setTimeout(() => {
    elFly.classList.add('hidden');
    elFly.classList.remove('fly-to-wallet');
    elFly.style.top = '';
    elFly.style.left = '';
    elFly.style.transform = '';
    elFly.style.opacity = '';
    if (elDock && !elDock.classList.contains('hidden')) {
      elDock.classList.remove('dock-catch-pulse');
      void elDock.offsetWidth;
      elDock.classList.add('dock-catch-pulse');
      playSound('deal');
    }
  }, 2220);
}

function showCinematicCardActivation(pub) {
  const stage = document.getElementById('card-fx-stage');
  if (!stage) return;
  clearTimeout(fxTimer);

  const cardObj = pub.card || {};
  const theme = pub.type || cardObj.type || 'shield';
  const rarityLabel = RARITY_LABELS[pub.rarity || cardObj.rarity] || '';
  const imgSrc = cardObj.img || (cardObj.key ? `assets/cards/${cardObj.key}.png` : 'assets/cards/shield_gold.png');

  const actorEl = document.getElementById('cinema-actor-pill');
  const imgEl = document.getElementById('cinema-card-img');
  const crestEl = document.getElementById('cinema-power-crest');
  const titleEl = document.getElementById('cinema-card-title');
  const descEl = document.getElementById('cinema-card-desc');
  const particlesEl = document.getElementById('cinema-particles');

  const avatarHtml = getAvatarSvg(pub.actorAvatar || 'av1');
  const targetChunk = pub.targetName ? ` <span style="color:#ffd54f;">🎯 ضد ${pub.targetName}</span>` : '';
  actorEl.innerHTML = `
    <span class="avatar-circle sm" style="width:28px;height:28px;">${avatarHtml}</span>
    <span>⚡ ${pub.actorName || 'لاعب'} فعّل كرت القوى!${targetChunk}</span>
  `;

  imgEl.src = imgSrc;
  const crestIcons = {
    shield: '🛡️ حماية!',
    double: '✨ 2X دبل!',
    sabotage: '💥 تخريب!',
    escape: '🪂 نجاة!',
    friends: '🤝 +5,000'
  };
  crestEl.textContent = crestIcons[theme] || `${cardObj.icon || '⚡'}`;

  titleEl.textContent = `كرت ${cardObj.name || 'القوى'}${rarityLabel ? ' • ' + rarityLabel : ''}`;
  descEl.textContent = pub.subtitle || cardObj.desc || pub.title || '';

  // Spawn 20 radial glowing sparks for the 0.46s ignition burst
  if (particlesEl) {
    let sparksHtml = '';
    const count = 20;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (Math.random() * 0.2);
      const dist = 135 + Math.random() * 95;
      const tx = Math.round(Math.cos(angle) * dist);
      const ty = Math.round(Math.sin(angle) * dist);
      const delay = (0.44 + Math.random() * 0.14).toFixed(2);
      sparksHtml += `<span class="cinema-spark" style="--tx:${tx}px;--ty:${ty}px;--delay:${delay}s;"></span>`;
    }
    particlesEl.innerHTML = sparksHtml;
  }

  // Restart full 3D CSS choreography cleanly
  stage.className = 'card-cinema-overlay hidden';
  void stage.offsetWidth;
  stage.className = `card-cinema-overlay theme-${theme}`;

  fxTimer = setTimeout(() => {
    stage.classList.add('hidden');
  }, 3100);
}

function openPowerModal(title, bodyHtml, actionsHtml) {
  const modal = document.getElementById('power-modal');
  document.getElementById('power-modal-title').textContent = title;
  document.getElementById('power-modal-body').innerHTML = bodyHtml;
  document.getElementById('power-modal-actions').innerHTML = actionsHtml;
  modal.classList.remove('hidden');
}

function closePowerModal() {
  document.getElementById('power-modal').classList.add('hidden');
}

function triggerUsePowerCard(cardUid, targetId = null) {
  closePowerModal();
  if (isOnlineMode) {
    sendWs('use_power_card', { cardUid, targetId });
    return;
  }
  const res = game.usePowerCard(myPlayerId, cardUid, targetId);
  if (!res.ok) {
    alert(res.error);
    return;
  }
  render();
  scheduleBotTurnIfNeeded();
}

function openTargetPickerForCard(card) {
  const candidates = game.players.filter(p => !p.eliminated && p.id !== myPlayerId);
  if (candidates.length === 0) {
    alert('لا يوجد خصوم متاحون حالياً');
    return;
  }
  const listHtml = `
    <p style="color:#d7c7b2;font-size:0.86rem;">${card.desc}</p>
    <div class="target-btn-list">
      ${candidates.map(c => `
        <button class="target-pick-btn" data-pick-target="${c.id}">
          <span style="display:flex;align-items:center;gap:8px;">
            <span class="avatar-circle sm">${getAvatarSvg(c.avatar || 'av1')}</span>
            <span>${c.name}</span>
          </span>
          <span style="font-size:0.8rem;color:#ffd54f;">رهانه: ${c.currentBet.toLocaleString()}</span>
        </button>
      `).join('')}
    </div>
  `;
  openPowerModal(
    `${card.icon} اختر الخصم لكرت ${card.name}`,
    listHtml,
    `<button class="btn btn-secondary" id="btn-cancel-power-modal">إلغاء</button>`
  );
  document.getElementById('btn-cancel-power-modal').addEventListener('click', closePowerModal);
  document.querySelectorAll('[data-pick-target]').forEach(btn => {
    btn.addEventListener('click', () => {
      triggerUsePowerCard(card.uid, btn.getAttribute('data-pick-target'));
    });
  });
}

function drainCinematicQueue() {
  if (isPlayingCinematic || cinematicQueue.length === 0) return;
  isPlayingCinematic = true;
  const pub = cinematicQueue.shift();
  playSound(pub.type || 'reward');
  showCinematicCardActivation(pub);
  setTimeout(() => {
    isPlayingCinematic = false;
    drainCinematicQueue();
  }, 2950);
}

function processPowerCardEvents() {
  if (!game || !game.settings?.enhancedMode) return;

  // 1. Queued Madaqish Card Events — ALL players' Power Cards appear right when Madaqish begins!
  const batch = Array.isArray(game.madaqishCardEvents) && game.madaqishCardEvents.length > 0
    ? game.madaqishCardEvents
    : ((game.phase === 'MADAQISH' || game.phase === 'MADAQISH_CHOICE' || game.phase === 'PAYOUT' || game.phase === 'GAME_OVER') && game.lastCardEvent
      ? [game.lastCardEvent]
      : []);

  let addedToQueue = false;
  for (const pub of batch) {
    if (!pub || !pub.seq || seenPublicSeqs.has(pub.seq)) continue;
    seenPublicSeqs.add(pub.seq);
    lastPublicCardSeq = Math.max(lastPublicCardSeq, pub.seq);
    cinematicQueue.push(pub);
    addedToQueue = true;
  }
  if (addedToQueue) {
    drainCinematicQueue();
  }

  // 2. Private Events (Card drop reward, Armed confirmation, Secret Spy win %, Secret Spy reveal — target is NEVER notified!)
  const privList = isOnlineMode
    ? (game.myPrivateEvents || [])
    : ((game.privateCardEvents && game.privateCardEvents[myPlayerId]) || []);

  for (const ev of privList) {
    if (!ev.seq || seenPrivateSeqs.has(ev.seq)) continue;
    seenPrivateSeqs.add(ev.seq);

    if (ev.kind === 'card_drop' && ev.card) {
      newlyDroppedUids.add(ev.card.uid);
      playSound('reward');
      triggerCardRewardFly(ev.card, ev.title, ev.reason);
      setTimeout(() => newlyDroppedUids.delete(ev.card.uid), 2350);
    } else if (ev.kind === 'card_armed') {
      playSound('turn');
      showTurnToast(ev.title || '⚡ تم تفعيل الكرت — سيظهر للجميع عند المداقش!');
    } else if (ev.kind === 'spy_prob') {
      playSound('spy');
      const spyImg = ev.card?.img || 'assets/cards/spy_silver.png';
      const spyDesc = ev.card?.desc || 'يكشف لك نسبة احتمال فوزك التقريبية بالجولة';
      openPowerModal(
        ev.title,
        `<div class="spy-modal-card-art">
           <img src="${spyImg}" alt="التجسس" />
           <div class="cinema-foil-sheen"></div>
         </div>
         <div style="font-size:0.84rem;color:#e1bee7;">${spyDesc}</div>
         <div style="font-size:1.35rem;font-weight:900;color:#80deea;margin-top:4px;">${ev.message}</div>
         <p style="font-size:0.8rem;color:#d7c7b2;">هذه المعلومة سرية وظاهرة لك وحدك فقط 🤫</p>`,
        `<button class="btn btn-primary" id="btn-close-spy">تمام</button>`
      );
      document.getElementById('btn-close-spy').addEventListener('click', closePowerModal);
    } else if (ev.kind === 'spy_reveal') {
      playSound('spy');
      const spyImg = ev.card?.img || 'assets/cards/spy_gold.png';
      const spyDesc = ev.card?.desc || '';
      const cardsHtml = (ev.cards || []).map(c => renderCard(c, false, true)).join('');
      openPowerModal(
        ev.title,
        `<div class="spy-modal-card-art">
           <img src="${spyImg}" alt="التجسس" />
           <div class="cinema-foil-sheen"></div>
         </div>
         ${spyDesc ? `<div style="font-size:0.82rem;color:#e1bee7;">${spyDesc}</div>` : ''}
         <p style="font-weight:800;color:#ffe082;">${ev.message}</p>
         <div class="cards-row" style="margin-top:8px;">${cardsHtml}</div>`,
        `<button class="btn btn-primary" id="btn-close-spy">فهمت</button>`
      );
      document.getElementById('btn-close-spy').addEventListener('click', closePowerModal);
    }
  }
}

function renderPowerCardsDock() {
  const dock = document.getElementById('power-cards-dock');
  const listEl = document.getElementById('power-cards-list');
  const countEl = document.getElementById('dock-count');
  if (!dock || !listEl || !game) return;

  if (!game.settings?.enhancedMode) {
    dock.classList.add('hidden');
    return;
  }
  dock.classList.remove('hidden');

  const me = game.players.find(p => p.id === myPlayerId);
  const cards = (me && me.powerCards) ? me.powerCards : [];
  countEl.textContent = cards.length;

  const canUseNow = me && !me.eliminated && !me.usedPowerCardThisRound &&
    (game.phase === 'BETTING' || game.phase === 'TASHRIYAH') && !isDealing;

  if (cards.length === 0) {
    listEl.innerHTML = `<div style="font-size:0.78rem;color:#c9b8d8;text-align:center;padding:8px 0;">لا تملك كروت قوى حالياً — اربح الجولات لتحصل على كروت!</div>`;
    return;
  }

  listEl.innerHTML = cards.map(c => {
    const imgSrc = c.img || `assets/cards/${c.key}.png`;
    return `
      <div class="pcard pcard-art rarity-${c.rarity} ${!canUseNow ? 'pcard-disabled' : ''} ${newlyDroppedUids.has(c.uid) ? 'just-dropped' : ''}" data-use-card="${c.uid}" title="${c.name} — ${c.desc}">
        <img src="${imgSrc}" alt="${c.name}" class="pcard-art-img" />
        <span class="pcard-art-badge">${RARITY_LABELS[c.rarity] || c.rarity}</span>
      </div>
    `;
  }).join('');

  if (canUseNow) {
    listEl.querySelectorAll('[data-use-card]').forEach(el => {
      el.addEventListener('click', () => {
        const uid = el.getAttribute('data-use-card');
        const card = cards.find(x => x.uid === uid);
        if (!card) return;
        if (card.needsTarget) {
          openTargetPickerForCard(card);
        } else {
          triggerUsePowerCard(card.uid, null);
        }
      });
    });
  }
}

function renderMadaqishPrizeChoiceIfNeeded() {
  if (!game || game.phase !== 'MADAQISH_CHOICE' || !game.pendingMadaqishChoice) {
    clearTimeout(prizeChoiceTimer);
    if (!game || game.phase !== 'MADAQISH_CHOICE') shownPrizeChoiceKey = '';
    return;
  }
  const pending = game.pendingMadaqishChoice;
  if (pending.winnerId !== myPlayerId) return;

  const choiceKey = `${game.roundNumber}-${pending.winnerId}`;
  if (shownPrizeChoiceKey === choiceKey) return;
  shownPrizeChoiceKey = choiceKey;

  const showModalNow = () => {
    if (!game || game.phase !== 'MADAQISH_CHOICE' || !game.pendingMadaqishChoice) return;
    const loserButtons = pending.losers.map(l => `
      <button class="btn btn-warning" data-choose-loser="${l.id}">
        🔥 أخذ فلوس ${l.name} (+${l.bet.toLocaleString()})
      </button>
    `).join('');

    openPowerModal(
      '🏆 فزت بالمداقش! اختر جائزتك',
      `<p>تم كشف الأوراق — اختر هل تأخذ مبلغ دخولك أو مبلغ رهان الخصم الخاسر:</p>`,
      `
        <button class="btn btn-primary" id="btn-choose-own-prize">💰 أخذ ربحي (+${pending.ownBet.toLocaleString()})</button>
        ${loserButtons}
      `
    );

    document.getElementById('btn-choose-own-prize').addEventListener('click', () => {
      closePowerModal();
      if (isOnlineMode) {
        sendWs('choose_madaqish_prize', { choiceType: 'own' });
      } else {
        game.chooseMadaqishPrize(myPlayerId, 'own');
        render();
      }
    });

    document.querySelectorAll('[data-choose-loser]').forEach(btn => {
      btn.addEventListener('click', () => {
        const loserId = btn.getAttribute('data-choose-loser');
        closePowerModal();
        if (isOnlineMode) {
          sendWs('choose_madaqish_prize', { choiceType: 'opponent', targetLoserId: loserId });
        } else {
          game.chooseMadaqishPrize(myPlayerId, 'opponent', loserId);
          render();
        }
      });
    });
  };

  // Let all Madaqish cards & any queued 3D Power Card animations reveal first before popping prize modal!
  const cardFxWait = (isPlayingCinematic ? 2700 : 0) + cinematicQueue.length * 2950;
  const delayMs = Math.max(950, cardFxWait + 250);
  clearTimeout(prizeChoiceTimer);
  prizeChoiceTimer = setTimeout(showModalNow, delayMs);
}

function initOfflineGame(customSettings = {}, playerCount = 4) {
  clearTimeout(botTimer);
  clearTimeout(offlineTurnTimeout);
  clearTimeout(prizeChoiceTimer);
  clearDealTimers();
  isOnlineMode = false;
  offlineRewardedRound = 0;
  lastPublicCardSeq = 0;
  seenPublicSeqs = new Set();
  cinematicQueue = [];
  isPlayingCinematic = false;
  seenPrivateSeqs = new Set();
  shownPrizeChoiceKey = '';
  lastOfflineTimerKey = null;
  lastAutoBetKey = '';
  myPlayerId = profile ? profile.playerId : 'p0';
  lastNotifiedPhase = null;
  lastNotifiedTurn = null;
  justRevealedCards = false;
  draftOfferAmounts = {};

  const startBal = customSettings.startingBalance || 50000;
  const me = createPlayer(myPlayerId, profile ? profile.name : 'أنت', false, startBal);
  me.avatar = profile ? profile.avatar : AVATARS[0].id;

  const botNames = ['أبو فهد', 'سعد', 'خالد', 'فهد', 'سلطان', 'نايف', 'تركي', 'بندر', 'ماجد', 'عمر', 'طلال', 'ياسر'];
  const total = Math.min(13, Math.max(2, Number(playerCount) || 4));
  const players = [me];
  for (let i = 0; i < total - 1; i++) {
    const b = createPlayer(`bot_${i + 1}`, botNames[i % botNames.length], true, startBal);
    b.avatar = getAvatarByIndex(i + 1).id;
    players.push(b);
  }

  assignBotPersonas(players);
  game = new MadaqishGame(players, customSettings);
  lastDealtRoundNum = 0;
  game.startRound();
  render();
}

function getPhaseLabel(phase) {
  const map = {
    IDLE: 'جاهز',
    BETTING: 'المزايدة (لفة واحدة)',
    TASHRIYAH: 'التفاوض (التشريه)',
    MADAQISH: 'المداقش',
    MADAQISH_CHOICE: 'المداقش (اختيار الجائزة)',
    PAYOUT: 'نهاية الجولة',
    GAME_OVER: 'انتهت اللعبة'
  };
  return map[phase] || phase;
}

function renderCard(card, hidden = false, animateReveal = false, animateDeal = false, delaySec = 0) {
  const delayAttr = delaySec > 0 ? ` style="animation-delay:${delaySec.toFixed(2)}s"` : '';
  if (hidden || card.hidden) {
    return `<div class="card back ${animateDeal ? 'deal-in' : ''}"${delayAttr}>★</div>`;
  }
  const isRed = card.suit === '♥' || card.suit === '♦';
  return `<div class="card ${isRed ? 'red' : ''} ${animateReveal ? 'reveal-anim' : ''} ${animateDeal ? 'deal-in' : ''}"${delayAttr}>
    <span>${card.rank}</span>
    <span>${card.suit}</span>
  </div>`;
}

function buildSeatInnerHtml(p, idx, { isCurrentTurn, isMusharrih, isWinner, reveal, animateReveal }) {
  const visibleCount = isDealing ? Math.min(dealtCardCount, p.hand.length) : p.hand.length;
  const visibleCards = p.hand.slice(0, visibleCount);
  const cardsHtml = visibleCards
    .map((c, cIdx) => renderCard(c, !reveal, animateReveal, isDealing && cIdx === visibleCount - 1))
    .join('');

  const isRoundEnd = game.phase === 'PAYOUT' || game.phase === 'GAME_OVER';
  const musharrihLost = isRoundEnd &&
    game.lastResults?.type !== 'ALL_SETTLED' &&
    !(game.lastResults?.winners || []).includes(game.musharrihId);

  let pillHtml = '';
  if (isWinner) {
    pillHtml = `<div class="winner-pill">🏆 الفائز بالجولة!</div>`;
  } else if (p.settled) {
    if (musharrihLost) {
      pillHtml = `<div class="accepted-pill lost-tashriyah-pill">❌ راح التشريه (0)</div>`;
    } else {
      pillHtml = `<div class="accepted-pill">✅ قبل: ${p.tashriyahAmount.toLocaleString()}</div>`;
    }
  } else if (isCurrentTurn && !isDealing) {
    pillHtml = `<div class="turn-pill">◄ دوره الآن</div>`;
  }

  const avatarSvg = getAvatarSvg(p.avatar || getAvatarByIndex(idx).id);
  const balanceText = (p.balanceHidden || p.balance === null)
    ? '🔒 مخفي'
    : p.balance.toLocaleString();
  const entryText = p.eliminated
    ? 'مُقصى'
    : (p.suspendedRounds > 0
      ? `موقوف (${p.suspendedRounds})`
      : (p.folded && p.currentBet === 0 ? 'انسحب' : `دخل: ${p.currentBet.toLocaleString()}`));

  const yellowBadgeHtml = (p.yellowCards || 0) >= 2
    ? `<span class="yellow-card-badge" title="كرت أحمر — موقوف 3 جولات">🟥</span>`
    : ((p.yellowCards || 0) === 1
      ? `<span class="yellow-card-badge" title="كرت أصفر">🟨</span>`
      : '');

  return `
    ${pillHtml}
    <div class="seat-header">
      <div class="seat-player-id">
        <div class="avatar-wrap">
          ${isMusharrih ? '<span class="mob-crown-badge" title="المشرّه">👑</span>' : ''}
          <div class="avatar-circle sm">${avatarSvg}</div>
        </div>
        <span class="player-name">${p.name}${yellowBadgeHtml}</span>
      </div>
      <span class="player-balance">${balanceText}</span>
      <span class="mob-entry-bet">${entryText}</span>
    </div>
    <div class="player-meta">
      <span>${entryText}</span>
    </div>
    <div class="cards-row">${cardsHtml}</div>
  `;
}

function renderLiveRankingBoard() {
  const elPanel = document.getElementById('live-ranking-panel');
  const elList = document.getElementById('live-ranking-list');
  if (!elPanel || !elList || !game) return;

  const enabled = game.settings?.showRankingBoard !== false;
  if (!enabled) {
    elPanel.classList.add('hidden');
    return;
  }
  elPanel.classList.remove('hidden');

  const showBalances = game.settings?.showBalances !== false || game.phase === 'GAME_OVER';
  const sorted = [...game.players].sort((a, b) => {
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    const wa = (a.balance ?? 0) + (a.currentBet || 0);
    const wb = (b.balance ?? 0) + (b.currentBet || 0);
    return wb - wa;
  });

  const medals = ['🥇', '🥈', '🥉'];
  elList.innerHTML = sorted.map((p, i) => {
    const isMe = p.id === myPlayerId;
    const total = (p.balance ?? 0) + (p.currentBet || 0);
    const moneyText = (!showBalances && !isMe) ? '🔒' : total.toLocaleString();
    return `
      <div class="rank-item ${isMe ? 'rank-me' : ''} ${p.eliminated ? 'rank-out' : ''}">
        <div class="rank-left">
          <span class="rank-pos">${medals[i] || (i + 1)}</span>
          <div class="avatar-circle sm" style="width:22px;height:22px;">${getAvatarSvg(p.avatar || getAvatarByIndex(i).id)}</div>
          <span class="rank-name">${p.name}</span>
        </div>
        <span class="rank-money">${moneyText}</span>
      </div>
    `;
  }).join('');
}

function renderSeats() {
  const showAllCards = game.phase === 'MADAQISH' || game.phase === 'MADAQISH_CHOICE' || game.phase === 'PAYOUT' || game.phase === 'GAME_OVER';
  const winners = (showAllCards && game.lastResults) ? game.lastResults.winners : [];
  const richest = game.getRichestPlayer ? game.getRichestPlayer() : null;

  const elZoneTop = document.getElementById('zone-top');
  const elZoneRight = document.getElementById('zone-right');
  const elZoneLeft = document.getElementById('zone-left');
  const elMiddleRow = document.getElementById('middle-row');

  elZoneTop.innerHTML = '';
  elZoneRight.innerHTML = '';
  elZoneLeft.innerHTML = '';

  const totalPlayers = game.players.length;

  game.players.forEach((p, idx) => {
    const isCurrentTurn = game.phase === 'BETTING' && game.currentTurnIndex === idx && !isDealing;
    const isDealer = game.dealerIndex === idx;
    const isMusharrih = game.musharrihId === p.id;
    const isRichest = richest && richest.id === p.id;
    const isWinner = winners.includes(p.id);
    const reveal = idx === 0 || (showAllCards && !p.eliminated);
    const animateReveal = justRevealedCards && idx !== 0 && reveal;

    const applyClasses = (el, baseClass) => {
      el.className = `seat ${baseClass}`;
      if (isCurrentTurn) el.classList.add('active-turn');
      if (isMusharrih && !isWinner) el.classList.add('musharrih-seat');
      if (isMusharrih) el.classList.add('is-musharrih');
      if (isWinner) el.classList.add('winner-seat');
      if (p.settled) el.classList.add('settled-seat');
      if (p.folded) el.classList.add('folded');
      if (p.eliminated) el.classList.add('eliminated');
    };

    const innerHtml = buildSeatInnerHtml(p, idx, {
      isCurrentTurn, isDealer, isMusharrih, isRichest, isWinner, reveal, animateReveal
    });

    if (idx === 0) {
      const seat0 = document.getElementById('seat-0');
      applyClasses(seat0, 'seat-bottom');
      seat0.innerHTML = innerHtml;
    } else {
      const cardEl = document.createElement('div');
      cardEl.id = `seat-sq-${idx}`;
      // Square Majlis distribution:
      // 2 players -> Top; 3+ players -> cycle Right -> Top -> Left
      let zone = elZoneTop;
      let baseClass = 'seat-top-item';
      if (totalPlayers > 2) {
        const mod = (idx - 1) % 3;
        if (mod === 0) {
          zone = elZoneRight;
          baseClass = 'seat-side-item';
        } else if (mod === 1) {
          zone = elZoneTop;
          baseClass = 'seat-top-item';
        } else {
          zone = elZoneLeft;
          baseClass = 'seat-side-item';
        }
      }
      applyClasses(cardEl, baseClass);
      cardEl.innerHTML = innerHtml;
      zone.appendChild(cardEl);
    }
  });

  // Hide empty side zones cleanly
  const rightEmpty = elZoneRight.children.length === 0;
  const leftEmpty = elZoneLeft.children.length === 0;
  elZoneRight.classList.toggle('empty-zone', rightEmpty);
  elZoneLeft.classList.toggle('empty-zone', leftEmpty);
  elMiddleRow.classList.toggle('no-sides', rightEmpty && leftEmpty);
  elMiddleRow.classList.toggle('no-left', !rightEmpty && leftEmpty);

  justRevealedCards = false;
}

function renderTashriyahDrawer() {
  if (game.phase !== 'TASHRIYAH') {
    elTashriyahDrawer.classList.add('hidden');
    elMyOfferBox.classList.add('hidden');
    return;
  }
  elTashriyahDrawer.classList.remove('hidden');

  const musharrih = game.getMusharrih();
  const remaining = game.getRemainingTashriyahBudget();
  const isHumanMusharrih = musharrih && musharrih.id === myPlayerId;
  const me = game.players.find(p => p.id === myPlayerId);

  elTashriyahBudget.textContent = `ميزانية التشريه المتبقية: ${remaining.toLocaleString()}`;
  elBtnTriggerMadaqish.classList.toggle('hidden', !isHumanMusharrih);

  // Bottom-Right My-Offer Box (ONLY when YOU are NOT the Musharrih and still in round & unsettled)
  const showMyBottomBox = !isHumanMusharrih && me && !me.folded && !me.settled && !me.eliminated;
  elMyOfferBox.classList.toggle('hidden', !showMyBottomBox);
  elTashriyahDrawer.classList.toggle('with-bottom-box', showMyBottomBox);

  if (showMyBottomBox) {
    const myOffer = game.tashriyahOffers[myPlayerId];
    const incomingFromMusharrih = myOffer && myOffer.from === 'musharrih';

    if (incomingFromMusharrih) {
      elMyOfferStatus.textContent = `عرض المشرّه لك: ${myOffer.amount.toLocaleString()}`;
      elMyOfferIncoming.classList.remove('hidden');
      elBtnMyAccept.textContent = `✅ قبول (${myOffer.amount.toLocaleString()})`;
    } else if (myOffer && myOffer.from === 'player') {
      elMyOfferStatus.textContent = `عرضك القائم: ${myOffer.amount.toLocaleString()} (بانتظار المشرّه)`;
      elMyOfferIncoming.classList.add('hidden');
    } else if (me.lastRejectedOffer) {
      elMyOfferStatus.textContent = `تم رفض ${me.lastRejectedOffer.amount.toLocaleString()} — عدّل عرضك`;
      elMyOfferIncoming.classList.add('hidden');
    } else {
      elMyOfferStatus.textContent = `المتاح للتشريه: ${remaining.toLocaleString()}`;
      elMyOfferIncoming.classList.add('hidden');
    }

    const step = getStep();
    elMyOfferInput.step = step;
    elMyOfferInput.min = step;
    elMyOfferInput.max = Math.max(step, remaining);
    if (Number(elMyOfferInput.value) > remaining || Number(elMyOfferInput.value) < step) {
      elMyOfferInput.value = Math.min(step, Math.max(step, remaining));
    }
    document.getElementById('btn-my-dec').textContent = `-${step.toLocaleString()}`;
    document.getElementById('btn-my-inc').textContent = `+${step.toLocaleString()}`;
    elBtnMySendOffer.disabled = remaining < step || Boolean(game.tashriyahBlocked);
    const elForceBtn = document.getElementById('btn-my-force-madaqish');
    if (elForceBtn) {
      elForceBtn.classList.toggle('hidden', !(musharrih && musharrih.isBot));
    }
  }

  // Right-Side Live Offers Feed (shows ALL players' offers & how much they reached!)
  const opponents = game.getInRoundPlayers().filter(p => p.id !== musharrih.id);
  elTashriyahList.innerHTML = '';

  for (const opp of opponents) {
    const offer = game.tashriyahOffers[opp.id];
    const hasIncomingForHumanMusharrih = isHumanMusharrih && offer && offer.from === 'player';

    const card = document.createElement('div');
    card.className = `notif-card ${opp.settled ? 'notif-settled' : ''} ${hasIncomingForHumanMusharrih ? 'notif-incoming' : ''}`;

    const reachedVal = Math.max(opp.highestOfferReached || 0, offer ? offer.amount : 0, opp.tashriyahAmount || 0);
    const reachedBadge = reachedVal > 0 ? ` • وصل إلى: ${reachedVal.toLocaleString()}` : '';

    let statusText = '';
    if (opp.settled) {
      statusText = `✅ قبل التشريه بمبلغ ${opp.tashriyahAmount.toLocaleString()}`;
    } else if (offer) {
      if (offer.from === 'musharrih') {
        statusText = `🔔 عرض المشرّه: ${offer.amount.toLocaleString()}`;
      } else {
        statusText = `🔔 ${opp.name} يطلب: ${offer.amount.toLocaleString()}`;
      }
    } else if (opp.tashriyahStatus === 'rejected' && opp.lastRejectedOffer) {
      statusText = `❌ رفض ${opp.lastRejectedOffer.amount.toLocaleString()} — يتفاوض`;
    } else {
      statusText = '⏳ بانتظار العرض...';
    }

    if (!draftOfferAmounts[opp.id] || draftOfferAmounts[opp.id] > remaining) {
      const base = offer ? offer.amount : (opp.lastRejectedOffer ? opp.lastRejectedOffer.amount : MIN_STEP);
      draftOfferAmounts[opp.id] = Math.min(Math.max(MIN_STEP, base), Math.max(MIN_STEP, remaining));
    }

    // Only Musharrih gets inline controls inside each opponent's notification card
    let controlsHtml = '';
    if (!opp.settled && isHumanMusharrih) {
      const canSendNewOffer = remaining >= MIN_STEP && (!offer || hasIncomingForHumanMusharrih);

      const acceptRejectHtml = hasIncomingForHumanMusharrih ? `
        <div class="notif-btn-row">
          <button class="btn btn-primary" data-accept="${opp.id}">✅ قبول (${offer.amount.toLocaleString()})</button>
          <button class="btn btn-danger" data-reject="${opp.id}">❌ رفض</button>
        </div>
      ` : '';

      const stepperHtml = canSendNewOffer ? `
        <div class="notif-stepper">
          <button class="btn btn-step btn-sm" data-dec="${opp.id}">-1,000</button>
          <input type="number" step="1000" min="1000" max="${remaining}" value="${draftOfferAmounts[opp.id]}" id="draft-${opp.id}" />
          <button class="btn btn-step btn-sm" data-inc="${opp.id}">+1,000</button>
        </div>
        <div class="notif-btn-row">
          <button class="btn btn-warning" data-send="${opp.id}">
            ${hasIncomingForHumanMusharrih ? '🔄 عرض مضاد' : (opp.lastRejectedOffer ? '🔄 عرض معدل' : '📤 إرسال عرض')}
          </button>
        </div>
      ` : '';

      controlsHtml = acceptRejectHtml + stepperHtml;
    }

    card.innerHTML = `
      <div class="notif-top">
        <span class="notif-name">🔔 ${opp.name}${opp.id === myPlayerId ? ' (أنت)' : ''}</span>
        <span class="notif-bet">رهانه: ${opp.currentBet.toLocaleString()}${reachedBadge}</span>
      </div>
      <div class="notif-status">${statusText}</div>
      ${controlsHtml}
    `;
    elTashriyahList.appendChild(card);
  }

  elTashriyahList.querySelectorAll('[data-dec]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-dec');
      const input = document.getElementById(`draft-${id}`);
      const next = Math.max(MIN_STEP, Number(input.value) - MIN_STEP);
      input.value = next;
      draftOfferAmounts[id] = next;
    });
  });

  elTashriyahList.querySelectorAll('[data-inc]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-inc');
      const input = document.getElementById(`draft-${id}`);
      const next = Math.min(remaining, Number(input.value) + MIN_STEP);
      input.value = next;
      draftOfferAmounts[id] = next;
    });
  });

  elTashriyahList.querySelectorAll('[data-send]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-send');
      const val = Number(document.getElementById(`draft-${targetId}`).value);
      draftOfferAmounts[targetId] = val;
      if (isOnlineMode) {
        sendWs('tashriyah_offer', { targetId, amount: val });
        playSound('tashriyah');
        return;
      }
      const res = game.sendTashriyahOffer(myPlayerId, targetId, val);
      if (!res.ok) {
        alert(res.error);
        return;
      }
      playSound('tashriyah');
      render();
      scheduleBotTurnIfNeeded();
    });
  });

  elTashriyahList.querySelectorAll('[data-accept]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-accept');
      if (isOnlineMode) {
        sendWs('tashriyah_respond', { targetId, accept: true });
        playSound('bet');
        return;
      }
      const res = game.respondTashriyah(targetId, true);
      if (!res.ok) {
        alert(res.error);
        return;
      }
      playSound('bet');
      const idx = game.players.findIndex(p => p.id === targetId);
      if (idx >= 0) showSeatPop(idx, `قبل +${game.players[idx].tashriyahAmount.toLocaleString()}`);
      render();
      scheduleBotTurnIfNeeded();
    });
  });

  elTashriyahList.querySelectorAll('[data-reject]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-reject');
      if (isOnlineMode) {
        sendWs('tashriyah_respond', { targetId, accept: false });
        playSound('turn');
        return;
      }
      game.respondTashriyah(targetId, false);
      playSound('turn');
      render();
      scheduleBotTurnIfNeeded();
    });
  });
}

function renderMadaqishSpreadAndResults() {
  const isMadaqishActive = game.phase === 'MADAQISH' || game.phase === 'MADAQISH_CHOICE' || game.phase === 'PAYOUT' || game.phase === 'GAME_OVER';
  if (!isMadaqishActive) {
    elMadaqishSpread.classList.add('hidden');
    elResultsPanel.classList.add('hidden');
    return;
  }

  const winners = game.lastResults ? game.lastResults.winners : [];
  const winnerNames = winners
    .map(id => game.players.find(p => p.id === id)?.name)
    .filter(Boolean)
    .join(' و ');

  const showdownHands = game.lastResults?.showdownHands || [];
  if (showdownHands.length > 0) {
    elMadaqishSpread.classList.remove('hidden');
    elWinnerEmblem.textContent = game.phase === 'MADAQISH_CHOICE'
      ? `🏆 الفائز بالمداقش: ${winnerNames} — يختار الجائزة...`
      : `🏆 الفائز بالمداقش: ${winnerNames} 🎉`;
    elSpreadGrid.innerHTML = showdownHands.map((h, hIdx) => `
      <div class="spread-hand-card ${h.isWinner ? 'spread-winner' : ''}">
        <div class="spread-player-title">${h.isWinner ? '👑 ' : ''}${h.name}</div>
        <div class="cards-row">
          ${h.cards.map((c, cIdx) => renderCard(c, false, true, true, hIdx * 0.1 + cIdx * 0.06)).join('')}
        </div>
        <div class="spread-hand-name">${h.handName}</div>
      </div>
    `).join('');
  } else {
    elMadaqishSpread.classList.remove('hidden');
    elWinnerEmblem.textContent = `🤝 تراضى الجميع بالتشريه — الفائز: ${winnerNames}`;
    elSpreadGrid.innerHTML = '';
  }

  if (game.phase === 'MADAQISH' || game.phase === 'MADAQISH_CHOICE') {
    elResultsPanel.classList.add('hidden');
    return;
  }

  elResultsPanel.classList.remove('hidden');
  elResultsTitle.textContent = game.phase === 'GAME_OVER' ? 'انتهى القيم بالكامل! (+100 نقطة للفائز ⭐)' : 'تفاصيل الأرباح والخسائر';

  const details = game.lastResults ? game.lastResults.details : [];
  elResultsList.innerHTML = details.map(d => `
    <div class="result-row">
      <span><strong>${d.name}</strong> (${d.status}${d.handName ? ' — ' + d.handName : ''})</span>
      <span style="color: ${d.net >= 0 ? '#7ee081' : '#ef9a9a'}; font-weight: 800;">
        ${d.net >= 0 ? '+' : ''}${d.net.toLocaleString()}
      </span>
    </div>
  `).join('');

  const nextBtn = document.getElementById('btn-next-round');
  nextBtn.textContent = game.phase === 'GAME_OVER' ? 'بدء قيم جديد ◄' : 'الجولة التالية ◄';
}

function renderControls() {
  const isHumanTurn = !isDealing && game.phase === 'BETTING' && game.currentTurnIndex === 0;
  elBettingControls.classList.toggle('hidden', !isHumanTurn);
  if (isHumanTurn) {
    const step = getStep();
    const human = game.players[0];
    const minRaise = game.highestBet + step;
    const canRaise = human.balance >= minRaise;

    document.getElementById('btn-step-down').textContent = `-${step.toLocaleString()}`;
    document.getElementById('btn-step-up').textContent = `+${step.toLocaleString()}`;
    elBetInput.step = step;

    elBetRaiseWrap.classList.toggle('hidden', !canRaise);
    elBtnBet.classList.toggle('hidden', !canRaise);

    if (canRaise) {
      elBetRuleHint.textContent = `للدخول لازم تزيد عن ${game.highestBet.toLocaleString()} (أقل زيادة: ${minRaise.toLocaleString()}) أو تنسحب`;
      elBetInput.min = minRaise;
      elBetInput.max = human.balance;
      const autoDefault = Math.min(human.balance, Math.max(minRaise, game.highestBet + 1000));
      const autoKey = `${game.roundNumber}-${game.highestBet}-${game.currentTurnIndex}`;
      if (autoKey !== lastAutoBetKey || Number(elBetInput.value) < minRaise || Number(elBetInput.value) > human.balance) {
        elBetInput.value = autoDefault;
        lastAutoBetKey = autoKey;
      }
    } else {
      elBetRuleHint.textContent = `رصيدك (${human.balance.toLocaleString()}) أقل من المطلوب — لازم تدخل All-in بجميع فلوسك أو تنسحب!`;
    }
  }
}

function render() {
  if (!game) return;
  if (!isDealing) {
    notifyTransitions();
  }

  // Trigger card-by-card deal animation & shuffle pause whenever a brand new round begins (or after cancel-vote restart)!
  const dealKey = `${game.roundNumber}-${(game.roundLog && game.roundLog[0]) || ''}`;
  if (game.phase === 'BETTING' && game.highestBet === 0 && dealKey !== lastDealtRoundNum) {
    lastDealtRoundNum = dealKey;
    triggerCardByCardDeal(() => {
      if (!isOnlineMode) scheduleBotTurnIfNeeded();
    });
  }

  elRoundBadge.textContent = `الجولة ${game.roundNumber}`;
  elPhaseBadge.textContent = getPhaseLabel(game.phase);
  elHighestBet.textContent = game.highestBet.toLocaleString();
  elGameScreen.classList.toggle('phase-tashriyah', game.phase === 'TASHRIYAH');
  updateTurnTimerDisplay();

  const showBalances = game.settings?.showBalances !== false || game.phase === 'GAME_OVER';
  if (!showBalances) {
    elRichestBanner.textContent = '🔒 الأرصدة مخفية';
  } else {
    const richest = game.getRichestPlayer ? game.getRichestPlayer() : null;
    if (richest && richest.balance !== null) {
      const totalWorth = richest.balance + richest.currentBet;
      elRichestBanner.textContent = `💎 أعلى فلوس: ${richest.name} (${totalWorth.toLocaleString()})`;
    }
  }

  const musharrih = game.getMusharrih();
  if (musharrih && game.highestBet > 0) {
    elMusharrihBanner.textContent = `👑 المشرّه: ${musharrih.name} (${musharrih.currentBet.toLocaleString()})`;
  } else {
    elMusharrihBanner.textContent = '👑 المشرّه: بانتظار أول مزايدة';
  }

  const elTargetBanner = document.getElementById('target-banner');
  const winTarget = game.settings?.winTargetBalance || 0;
  if (elTargetBanner) {
    if (winTarget > 0) {
      elTargetBanner.textContent = `🎯 هدف الفوز: ${winTarget.toLocaleString()}`;
      elTargetBanner.classList.remove('hidden');
    } else {
      elTargetBanner.classList.add('hidden');
    }
  }

  elRoundLog.innerHTML = game.roundLog.slice(-6).map(line => `<div>• ${line}</div>`).join('');
  elRoundLog.scrollTop = elRoundLog.scrollHeight;
  applyLogVisibility();

  // Show Leader Kick & Admin Punish (Yellow Card) buttons during gameplay
  const isLeader = isOnlineMode ? (onlineHost === myPlayerId) : true;
  const hasActiveTargets = game.players.some(p => p.id !== myPlayerId && !p.eliminated);
  if (elBtnHostKickMenu) {
    elBtnHostKickMenu.classList.toggle('hidden', !(isLeader && hasActiveTargets));
  }
  if (elBtnHostPunishMenu) {
    elBtnHostPunishMenu.classList.toggle('hidden', !(isLeader && hasActiveTargets));
  }

  // Show Round Cancel Vote button when enabled in settings (allowed during play AND after Madaqish!)
  if (elBtnVoteCancel) {
    const me = game.players.find(p => p.id === myPlayerId);
    const canVotePhase = game.phase === 'BETTING' || game.phase === 'TASHRIYAH' || game.phase === 'MADAQISH_CHOICE' || game.phase === 'PAYOUT';
    const allowVote = game.settings?.allowCancelVote !== false && canVotePhase && me && !me.eliminated && !isDealing;
    elBtnVoteCancel.classList.toggle('hidden', !allowVote);
    if (allowVote) {
      const votes = game.cancelVotes || [];
      const req = isOnlineMode
        ? (game.cancelVotesRequired || 1)
        : Math.max(1, Math.floor(game.players.filter(p => !p.eliminated && !p.isBot).length / 2) + 1);
      const votedByMe = votes.includes(myPlayerId);
      elBtnVoteCancel.textContent = votedByMe
        ? `🗳️ صوّتّ (${votes.length}/${req})`
        : (votes.length > 0 ? `🗳️ إلغاء (${votes.length}/${req})` : '🗳️ إلغاء الجولة');
      elBtnVoteCancel.classList.toggle('btn-warning', votedByMe || votes.length > 0);
      elBtnVoteCancel.classList.toggle('btn-secondary', !votedByMe && votes.length === 0);
    }
  }

  scheduleOfflineTurnTimeout();
  renderSeats();
  renderLiveRankingBoard();
  renderPowerCardsDock();
  renderTashriyahDrawer();
  renderMadaqishSpreadAndResults();
  renderControls();
  processPowerCardEvents();
  renderMadaqishPrizeChoiceIfNeeded();
  processYellowCardEvent();
  saveOfflineGameState();
}

function processYellowCardEvent() {
  if (!game || !game.lastYellowCardEvent) return;
  const ev = game.lastYellowCardEvent;
  if (!ev.seq || ev.seq <= lastYellowCardSeq) return;
  lastYellowCardSeq = ev.seq;

  playSound('whistle');
  const stage = document.getElementById('yellow-card-stage');
  const actorEl = document.getElementById('yellow-card-actor');
  const detailEl = document.getElementById('yellow-card-detail');
  if (!stage || !actorEl || !detailEl) return;

  const isRed = Boolean(ev.isRed || ev.count >= 2);
  const boxEl = stage.querySelector('.yellow-card-box');
  if (boxEl) boxEl.classList.toggle('is-red-card', isRed);

  actorEl.innerHTML = `
    <span class="avatar-circle sm">${getAvatarSvg(ev.targetAvatar || 'av1')}</span>
    <span>${isRed ? '🟥 كرت أحمر على' : '🟨 كرت أصفر على'} ${ev.targetName}</span>
  `;
  detailEl.textContent = ev.detail || '';

  clearTimeout(yellowCardTimer);
  stage.classList.remove('hidden');
  // Whistle plays first (~450ms), then card pops smoothly on screen!
  yellowCardTimer = setTimeout(() => {
    stage.classList.add('hidden');
  }, 3100);
}

function scheduleBotTurnIfNeeded() {
  if (isOnlineMode) return;
  clearTimeout(botTimer);

  if (game.phase === 'BETTING') {
    const current = game.players[game.currentTurnIndex];
    if (current && current.isBot) {
      const sec = Number(game.settings?.turnTimerSeconds || 0);
      const baseDelay = sec > 0 ? Math.min(1350, Math.max(650, sec * 1000 - 500)) : 950;
      botTimer = setTimeout(() => {
        maybeBotUsePowerCard(game, current);
        if (game.phase === 'BETTING' && game.players[game.currentTurnIndex]?.id === current.id) {
          const seatIdx = game.currentTurnIndex;
          const decision = decideBotBet(game, current);
          game.placeBet(current.id, decision.action, decision.amount || 0);
          if (decision.flavor && current.lastAction) {
            current.lastAction = `${current.lastAction} • ${decision.flavor}`;
          }
          playSound('bet');
          showSeatPop(seatIdx, current.lastAction);
        }
        render();
        scheduleBotTurnIfNeeded();
      }, baseDelay);
    }
  } else if (game.phase === 'TASHRIYAH') {
    botTimer = setTimeout(() => {
      // 1. Bots smartly arm earned Power Cards (revealed when Madaqish begins!)
      for (const p of game.getInRoundPlayers()) {
        if (p.isBot && maybeBotUsePowerCard(game, p)) {
          render();
          botTimer = setTimeout(() => scheduleBotTurnIfNeeded(), 550);
          return;
        }
      }

      const musharrih = game.getMusharrih();

      // 2. If Tashriyah is blocked and Musharrih is a bot -> go straight to Madaqish!
      if (musharrih && musharrih.isBot && game.tashriyahBlocked && game.tashriyahBlockedBy !== musharrih.id) {
        playSound('madaqish');
        game.triggerMadaqish();
        render();
        return;
      }

      // 3. Bot Musharrih responds to human or bot counter-offers
      if (musharrih && musharrih.isBot) {
        for (let i = 0; i < game.players.length; i++) {
          const p = game.players[i];
          const offer = game.tashriyahOffers[p.id];
          if (!p.eliminated && p.id !== musharrih.id && offer && offer.from === 'player') {
            const reqAmt = offer.amount;
            const decision = decideBotMusharrihResponse(game, musharrih, reqAmt, p.id);
            game.respondTashriyah(p.id, decision.accept);
            if (decision.accept) {
              playSound('bet');
              showSeatPop(i, `قبل +${reqAmt.toLocaleString()}`);
            } else {
              playSound('turn');
              if (decision.counterAmount) {
                game.sendTashriyahOffer(musharrih.id, p.id, decision.counterAmount);
              }
            }
            render();
            scheduleBotTurnIfNeeded();
            return;
          }
        }

        const beforeOffers = Object.keys(game.tashriyahOffers).length;
        runBotMusharrihInitialOffers(game, musharrih);
        if (Object.keys(game.tashriyahOffers).length > beforeOffers) {
          playSound('tashriyah');
        }
      }

      // 4. Bot opponents respond to Musharrih offers (and counter-offer!)
      for (let i = 0; i < game.players.length; i++) {
        const p = game.players[i];
        const offer = game.tashriyahOffers[p.id];
        if (!p.eliminated && p.isBot && offer && offer.from === 'musharrih') {
          const decision = decideBotTashriyahResponse(game, p, offer);
          game.respondTashriyah(p.id, decision.accept);
          if (decision.accept) {
            playSound('bet');
            showSeatPop(i, `قبل +${p.tashriyahAmount.toLocaleString()}`);
          } else {
            playSound('turn');
            showSeatPop(i, `رفض ${offer.amount.toLocaleString()}`);
            if (decision.counterAmount) {
              game.sendTashriyahOffer(p.id, p.id, decision.counterAmount);
            }
          }
          render();
          scheduleBotTurnIfNeeded();
          return;
        }
      }

      // 5. If human is Musharrih, waiting bots may proactively demand Tashriyah!
      if (musharrih && !musharrih.isBot && !game.tashriyahBlocked) {
        for (const p of game.getInRoundPlayers()) {
          if (p.isBot && maybeBotInitiateTashriyahRequest(game, p)) {
            playSound('tashriyah');
            render();
            return;
          }
        }
      }

      // 6. If Musharrih is a bot and no unsettled human opponent remains (and no pending offers), trigger Madaqish!
      if (musharrih && musharrih.isBot && game.phase === 'TASHRIYAH') {
        const unsettled = game.getInRoundPlayers().filter(p => p.id !== musharrih.id && !p.settled);
        const anyPendingOffer = unsettled.some(p => Boolean(game.tashriyahOffers[p.id]));
        const anyUnsettledHuman = unsettled.some(p => !p.isBot);
        if (!anyPendingOffer && !anyUnsettledHuman && unsettled.length > 0) {
          playSound('madaqish');
          game.triggerMadaqish();
        }
      }

      render();
    }, 950);
  }
}

// --- Event Listeners ---
elBtnSound.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  elBtnSound.textContent = soundEnabled ? '🔊 الصوت' : '🔇 صامت';
});

if (elBtnToggleLog) {
  elBtnToggleLog.addEventListener('click', () => {
    isLogHidden = !isLogHidden;
    try { localStorage.setItem(LOG_HIDDEN_KEY, isLogHidden ? '1' : '0'); } catch { /* ignore */ }
    applyLogVisibility();
  });
}

function openHostKickModal() {
  if (!game) return;
  const kickables = game.players.filter(p => p.id !== myPlayerId && !p.eliminated);
  if (kickables.length === 0) {
    alert('لا يوجد لاعبون يمكن طردهم حالياً');
    return;
  }
  const listHtml = `
    <p style="color:#d7c7b2;font-size:0.82rem;">اختر اللاعب لطرده فوراً من الجلسة:</p>
    <div class="target-btn-list">
      ${kickables.map(c => `
        <div class="target-pick-btn" style="cursor:default;">
          <span style="display:flex;align-items:center;gap:8px;min-width:0;">
            <span class="avatar-circle sm">${getAvatarSvg(c.avatar || 'av1')}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${c.name}${c.isBot ? ' (بوت)' : ''}</span>
          </span>
          <button type="button" class="btn btn-danger btn-xs" data-kick-ingame="${c.id}">🚫 طرد</button>
        </div>
      `).join('')}
    </div>
  `;
  openPowerModal(
    '🚫 طرد لاعب من الجلسة',
    listHtml,
    `<button class="btn btn-secondary" id="btn-close-kick-modal">إغلاق</button>`
  );
  document.getElementById('btn-close-kick-modal').addEventListener('click', closePowerModal);
  document.querySelectorAll('[data-kick-ingame]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-kick-ingame');
      closePowerModal();
      if (isOnlineMode) {
        sendWs('kick_player', { targetId });
      } else {
        const res = game.kickPlayer(targetId);
        if (!res.ok) {
          alert(res.error);
          return;
        }
        render();
        scheduleBotTurnIfNeeded();
      }
    });
  });
}

if (elBtnHostKickMenu) {
  elBtnHostKickMenu.addEventListener('click', openHostKickModal);
}

function openHostPunishModal() {
  if (!game) return;
  const targets = game.players.filter(p => p.id !== myPlayerId && !p.eliminated);
  if (targets.length === 0) {
    alert('لا يوجد لاعبون متاحون حالياً');
    return;
  }
  const listHtml = `
    <p style="color:#d7c7b2;font-size:0.8rem;">الكرت الأول: يسحب كرت قوى (أو القادم لاحقاً) ويزول بعد 10 جولات. الكرت الثاني خلال أقل من 10 جولات: كرت أحمر يسحب كل الكروت ويمنع 3 جولات:</p>
    <div class="target-btn-list">
      ${targets.map(c => `
        <div class="target-pick-btn" style="cursor:default;">
          <span style="display:flex;align-items:center;gap:8px;min-width:0;">
            <span class="avatar-circle sm">${getAvatarSvg(c.avatar || 'av1')}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${c.name} ${c.yellowCards >= 2 ? '🟥' : (c.yellowCards === 1 ? '🟨' : '')}</span>
          </span>
          <button type="button" class="btn ${c.yellowCards >= 1 ? 'btn-danger' : 'btn-warning'} btn-xs" data-punish-yellow="${c.id}">${c.yellowCards >= 1 ? '🟥 كرت أحمر' : '🟨 كرت أصفر'}</button>
        </div>
      `).join('')}
    </div>
  `;
  openPowerModal(
    '🟨 معاقبة: كرت أصفر',
    listHtml,
    `<button class="btn btn-secondary" id="btn-close-punish-modal">إغلاق</button>`
  );
  document.getElementById('btn-close-punish-modal').addEventListener('click', closePowerModal);
  document.querySelectorAll('[data-punish-yellow]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-punish-yellow');
      closePowerModal();
      if (isOnlineMode) {
        sendWs('issue_yellow_card', { targetId });
      } else {
        const res = game.issueYellowCard(targetId);
        if (!res.ok) {
          alert(res.error);
          return;
        }
        render();
      }
    });
  });
}

if (elBtnHostPunishMenu) {
  elBtnHostPunishMenu.addEventListener('click', openHostPunishModal);
}

if (elBtnVoteCancel) {
  elBtnVoteCancel.addEventListener('click', () => {
    if (!game) return;
    if (isOnlineMode) {
      sendWs('vote_cancel_round');
      return;
    }
    const res = game.voteCancelRound(myPlayerId);
    if (!res.ok) {
      alert(res.error);
      return;
    }
    if (res.cancelled) {
      clearTimeout(botTimer);
      clearTimeout(offlineTurnTimeout);
      lastDealtRoundNum = 0;
      lastNotifiedPhase = null;
      lastNotifiedTurn = null;
      draftOfferAmounts = {};
      showTurnToast('🗳️ تم إلغاء الجولة وإرجاع كل شيء لقبلها!');
    }
    render();
    scheduleBotTurnIfNeeded();
  });
}

document.getElementById('btn-open-menu').addEventListener('click', () => {
  clearTimeout(botTimer);
  if (isOnlineMode) {
    sendWs('leave_room');
    saveActiveRoomCode(null);
    isOnlineMode = false;
  } else {
    clearOfflineGameState();
  }
  renderProfileUI();
  elSetupSection.classList.add('hidden');
  elRoomSection.classList.add('hidden');
  elHubSection.classList.remove('hidden');
  showMenuView('main');
  showMenuScreen();
});

document.getElementById('btn-menu-create').addEventListener('click', () => showMenuView('create'));
document.getElementById('btn-menu-join').addEventListener('click', () => showMenuView('join'));
document.getElementById('btn-menu-stats').addEventListener('click', () => showMenuView('stats'));
document.querySelectorAll('.btn-back-menu').forEach(btn => {
  btn.addEventListener('click', () => showMenuView('main'));
});

document.getElementById('btn-new-game').addEventListener('click', () => {
  if (isOnlineMode) {
    elOverlay.classList.remove('hidden');
    elHubSection.classList.remove('hidden');
    elRoomSection.classList.add('hidden');
    showMenuView('main');
  } else {
    initOfflineGame();
  }
});

// Profile Setup / Edit
document.getElementById('btn-save-profile').addEventListener('click', () => {
  const name = elProfileNameInput.value.trim();
  if (name.length < 2) {
    elSetupError.textContent = 'اكتب اسماً من حرفين على الأقل';
    elSetupError.classList.remove('hidden');
    return;
  }
  elSetupError.classList.add('hidden');

  const updated = profile
    ? { ...profile, name, avatar: selectedAvatarId }
    : {
        playerId: generatePlayerId(),
        name,
        avatar: selectedAvatarId,
        coins: 50000,
        points: 0,
        roundsWon: 0,
        gamesWon: 0,
        gamesPlayed: 0,
        bestRoundWin: 0
      };

  saveLocalProfile(updated);
  sendWs('sync_profile', { playerId: updated.playerId, name: updated.name, avatar: updated.avatar });

  elSetupSection.classList.add('hidden');
  elHubSection.classList.remove('hidden');
  showMenuView('main');
});

document.getElementById('btn-edit-profile').addEventListener('click', () => {
  if (profile) {
    elProfileNameInput.value = profile.name;
    selectedAvatarId = profile.avatar;
  }
  renderAvatarPicker();
  elHubSection.classList.add('hidden');
  elSetupSection.classList.remove('hidden');
});

// Hub Menu Tabs
document.querySelectorAll('.hub-tab').forEach(tabBtn => {
  tabBtn.addEventListener('click', () => {
    const target = tabBtn.getAttribute('data-tab');
    document.querySelectorAll('.hub-tab').forEach(b => b.classList.remove('active'));
    tabBtn.classList.add('active');
    document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
    document.getElementById(`tab-${target}`).classList.remove('hidden');
    if (target === 'leaderboard') {
      sendWs('get_leaderboard');
    } else if (target === 'stats') {
      renderProfileUI();
    }
  });
});

document.getElementById('set-enhanced-mode').addEventListener('change', (e) => {
  document.getElementById('card-config-section').classList.toggle('hidden', !e.target.checked);
});

document.getElementById('btn-play-enhanced').addEventListener('click', () => {
  const cb = document.getElementById('set-enhanced-mode');
  cb.checked = true;
  document.getElementById('card-config-section').classList.remove('hidden');
  showMenuView('create');
});

document.getElementById('btn-play-offline').addEventListener('click', () => {
  saveActiveRoomCode(null);
  showGameScreen();
  initOfflineGame({ enhancedMode: false }, 4);
});

document.getElementById('btn-start-custom-offline').addEventListener('click', () => {
  saveActiveRoomCode(null);
  const maxPlayers = Number(document.getElementById('room-max-players').value) || 4;
  const settings = collectRoomSettings();
  showGameScreen();
  initOfflineGame(settings, maxPlayers);
});

document.getElementById('btn-create-room').addEventListener('click', () => {
  const maxPlayers = Number(document.getElementById('room-max-players').value) || 4;
  const fillWithBots = document.getElementById('room-fill-bots').checked;
  const settings = collectRoomSettings();
  sendWs('create_room', { maxPlayers, fillWithBots, settings });
});

document.getElementById('btn-join-room').addEventListener('click', () => {
  const code = document.getElementById('join-room-code').value;
  sendWs('join_room', { code });
});

document.getElementById('btn-leave-room').addEventListener('click', () => {
  sendWs('leave_room');
  saveActiveRoomCode(null);
  elRoomSection.classList.add('hidden');
  elHubSection.classList.remove('hidden');
  showMenuView('main');
});

elBtnStartOnline.addEventListener('click', () => {
  sendWs('start_game');
});

// Bottom-Right My Offer Box Listeners (for non-Musharrih)
document.getElementById('btn-my-dec').addEventListener('click', () => {
  const step = getStep();
  elMyOfferInput.value = Math.max(step, Number(elMyOfferInput.value) - step);
});

document.getElementById('btn-my-inc').addEventListener('click', () => {
  const step = getStep();
  const maxVal = game.getRemainingTashriyahBudget();
  elMyOfferInput.value = Math.min(maxVal, Number(elMyOfferInput.value) + step);
});

document.getElementById('btn-my-force-madaqish')?.addEventListener('click', () => {
  playSound('madaqish');
  if (isOnlineMode) {
    sendWs('trigger_madaqish');
    return;
  }
  game.triggerMadaqish();
  render();
});

elBtnMySendOffer.addEventListener('click', () => {
  const val = Number(elMyOfferInput.value);
  if (isOnlineMode) {
    sendWs('tashriyah_offer', { targetId: myPlayerId, amount: val });
    playSound('tashriyah');
    return;
  }
  const res = game.sendTashriyahOffer(myPlayerId, myPlayerId, val);
  if (!res.ok) {
    alert(res.error);
    return;
  }
  playSound('tashriyah');
  render();
  scheduleBotTurnIfNeeded();
});

elBtnMyAccept.addEventListener('click', () => {
  if (isOnlineMode) {
    sendWs('tashriyah_respond', { accept: true });
    playSound('bet');
    return;
  }
  const res = game.respondTashriyah(myPlayerId, true);
  if (!res.ok) {
    alert(res.error);
    return;
  }
  playSound('bet');
  showSeatPop(0, `قبل +${game.players[0].tashriyahAmount.toLocaleString()}`);
  render();
  scheduleBotTurnIfNeeded();
});

elBtnMyReject.addEventListener('click', () => {
  if (isOnlineMode) {
    sendWs('tashriyah_respond', { accept: false });
    playSound('turn');
    return;
  }
  game.respondTashriyah(myPlayerId, false);
  playSound('turn');
  render();
  scheduleBotTurnIfNeeded();
});

// Betting & Madaqish Controls
document.getElementById('btn-step-down').addEventListener('click', () => {
  const step = getStep();
  const minVal = game.highestBet + step;
  elBetInput.value = Math.max(minVal, Number(elBetInput.value) - step);
});

document.getElementById('btn-step-up').addEventListener('click', () => {
  const step = getStep();
  const maxVal = game.players[0].balance;
  elBetInput.value = Math.min(maxVal, Number(elBetInput.value) + step);
});

document.getElementById('btn-step-up-5k')?.addEventListener('click', () => {
  const maxVal = game.players[0].balance;
  elBetInput.value = Math.min(maxVal, Number(elBetInput.value) + 5000);
});

document.getElementById('btn-step-up-10k')?.addEventListener('click', () => {
  const maxVal = game.players[0].balance;
  elBetInput.value = Math.min(maxVal, Number(elBetInput.value) + 10000);
});

document.getElementById('btn-bet').addEventListener('click', () => {
  const val = Number(elBetInput.value);
  if (isOnlineMode) {
    sendWs('bet', { action: 'raise', amount: val });
    playSound('bet');
    return;
  }
  const res = game.placeBet(myPlayerId, 'raise', val);
  if (!res.ok) {
    alert(res.error);
    return;
  }
  playSound('bet');
  showSeatPop(0, game.players[0].lastAction);
  render();
  scheduleBotTurnIfNeeded();
});

document.getElementById('btn-fold').addEventListener('click', () => {
  if (isOnlineMode) {
    sendWs('bet', { action: 'fold' });
    playSound('turn');
    return;
  }
  const res = game.placeBet(myPlayerId, 'fold');
  if (!res.ok) {
    alert(res.error);
    return;
  }
  playSound('turn');
  showSeatPop(0, 'انسحب');
  render();
  scheduleBotTurnIfNeeded();
});

document.getElementById('btn-allin').addEventListener('click', () => {
  if (isOnlineMode) {
    sendWs('bet', { action: 'allIn' });
    playSound('bet');
    return;
  }
  const res = game.placeBet(myPlayerId, 'allIn');
  if (!res.ok) {
    alert(res.error);
    return;
  }
  playSound('bet');
  showSeatPop(0, game.players[0].lastAction);
  render();
  scheduleBotTurnIfNeeded();
});

elBtnTriggerMadaqish.addEventListener('click', () => {
  playSound('madaqish');
  if (isOnlineMode) {
    sendWs('trigger_madaqish');
    return;
  }
  game.triggerMadaqish();
  render();
});

document.getElementById('btn-next-round').addEventListener('click', () => {
  if (isOnlineMode) {
    sendWs('next_round');
    return;
  }
  if (game.phase === 'GAME_OVER') {
    initOfflineGame();
  } else {
    lastNotifiedPhase = null;
    lastNotifiedTurn = null;
    draftOfferAmounts = {};
    // Brief calm pause between rounds before dealing the next round
    elResultsPanel.classList.add('hidden');
    elMadaqishSpread.classList.add('hidden');
    showTurnToast('⏳ لحظة استراحة قبل الجولة القادمة...');
    setTimeout(() => {
      game.startRound();
      render();
    }, 650);
  }
});

// --- Boot: Auto-Load Session & Rejoin Active Game on Refresh ---
applyLogVisibility();
renderAvatarPicker();
renderCardConfigEditor();
if (profile) {
  renderProfileUI();
  elSetupSection.classList.add('hidden');
  elHubSection.classList.remove('hidden');
  showMenuView('main');

  const savedRoom = getActiveRoomCode();
  if (savedRoom) {
    // Reconnects to online room/game via ws 'open' -> 'rejoin_room'
    connectWebSocket();
  } else if (!restoreOfflineGameState()) {
    showMenuScreen();
    connectWebSocket();
  }
} else {
  showMenuScreen();
  elSetupSection.classList.remove('hidden');
  elHubSection.classList.add('hidden');
}
