import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { createPlayer, DEFAULT_SETTINGS, MadaqishGame } from './engine.js';
import {
  assignBotPersonas,
  decideBotBet,
  decideBotMusharrihResponse,
  decideBotTashriyahResponse,
  maybeBotInitiateTashriyahRequest,
  maybeBotUsePowerCard,
  runBotMusharrihInitialOffers
} from './network.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8095;
const PROFILES_FILE = path.join(__dirname, 'profiles.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

// --- Auto-Saved Profiles & Leaderboard Storage (profiles.json) ---
function loadProfiles() {
  try {
    if (fs.existsSync(PROFILES_FILE)) {
      return JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
    }
  } catch { /* ignore */ }
  return {};
}

function saveProfiles(profiles) {
  fs.writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2), 'utf8');
}

function getOrCreateProfile(playerId, name, avatar) {
  const profiles = loadProfiles();
  if (!profiles[playerId]) {
    profiles[playerId] = {
      playerId,
      name: name || 'ضيف المجلس',
      avatar: avatar || 'shemagh_red',
      coins: 50000,
      points: 0,
      roundsWon: 0,
      gamesWon: 0,
      gamesPlayed: 0,
      bestRoundWin: 0
    };
  } else {
    if (name) profiles[playerId].name = name;
    if (avatar) profiles[playerId].avatar = avatar;
  }
  saveProfiles(profiles);
  return profiles[playerId];
}

function getLeaderboard() {
  const profiles = Object.values(loadProfiles());
  return profiles
    .sort((a, b) => b.points - a.points || b.coins - a.coins)
    .slice(0, 15)
    .map(p => ({
      playerId: p.playerId,
      name: p.name,
      avatar: p.avatar,
      coins: p.coins,
      points: p.points,
      roundsWon: p.roundsWon,
      gamesWon: p.gamesWon
    }));
}

// --- HTTP Static Server ---
const server = http.createServer((req, res) => {
  const urlPath = req.url === '/' ? '/index.html' : req.url.split('?')[0];
  const filePath = path.join(__dirname, urlPath);

  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
});

// --- WebSocket Server ---
const wss = new WebSocketServer({ server });
const rooms = new Map();
const BOT_AVATARS = ['av1', 'av2', 'av5', 'av6', 'av7', 'av8', 'av13', 'av14', 'av15', 'av16', 'av17', 'av18', 'av3', 'av4', 'av9', 'av10', 'av11', 'av12'];

function send(ws, type, payload = {}) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type, ...payload }));
  }
}

function broadcastRoomLobby(room) {
  const payload = {
    code: room.code,
    host: room.hostId,
    maxPlayers: room.maxPlayers,
    fillWithBots: room.fillWithBots,
    members: room.members.map(m => ({ id: m.playerId, name: m.name, avatar: m.avatar }))
  };
  for (const m of room.members) {
    send(m.ws, 'room_updated', { room: payload });
  }
}

function awardOnlineRewardsIfFinished(room) {
  const game = room.game;
  if (!game || (game.phase !== 'PAYOUT' && game.phase !== 'GAME_OVER')) return;
  if (room.rewardedRound === game.roundNumber) return;
  room.rewardedRound = game.roundNumber;

  const profiles = loadProfiles();
  const details = game.lastResults?.details || [];

  for (const d of details) {
    const prof = profiles[d.id];
    if (!prof) continue;
    if (d.net > 0) {
      prof.coins += d.net;
      prof.roundsWon += 1;
      if (d.net > prof.bestRoundWin) prof.bestRoundWin = d.net;
    }
  }

  if (game.phase === 'GAME_OVER') {
    const matchWinnerId = game.lastResults?.matchWinnerId || game.getActivePlayers()[0]?.id;
    for (const m of room.members) {
      const prof = profiles[m.playerId];
      if (!prof) continue;
      prof.gamesPlayed += 1;
      if (matchWinnerId && matchWinnerId === m.playerId) {
        prof.points += 100;
        prof.gamesWon += 1;
      }
    }
  }

  saveProfiles(profiles);
  for (const m of room.members) {
    if (profiles[m.playerId]) {
      send(m.ws, 'profile_updated', { profile: profiles[m.playerId] });
    }
  }
}

function sanitizeGameForPlayer(game, playerId, hostId = null) {
  const revealAll = game.phase === 'MADAQISH' || game.phase === 'MADAQISH_CHOICE' || game.phase === 'PAYOUT' || game.phase === 'GAME_OVER';
  const showAllBalances = game.settings?.showBalances !== false || game.phase === 'GAME_OVER';
  const pendingChoice = game.pendingMadaqishChoice
    ? {
        winnerId: game.pendingMadaqishChoice.winnerId,
        winnerName: game.pendingMadaqishChoice.winnerName,
        ownBet: game.pendingMadaqishChoice.ownBet,
        losers: game.pendingMadaqishChoice.losers
      }
    : null;

  return {
    roundNumber: game.roundNumber,
    phase: game.phase,
    dealerIndex: game.dealerIndex,
    currentTurnIndex: game.currentTurnIndex,
    highestBet: game.highestBet,
    musharrihId: game.musharrihId,
    tashriyahOffers: game.tashriyahOffers,
    tashriyahBlocked: Boolean(game.tashriyahBlocked),
    pendingMadaqishChoice: pendingChoice,
    lastCardEvent: game.lastCardEvent || null,
    lastYellowCardEvent: game.lastYellowCardEvent || null,
    madaqishCardEvents: game.madaqishCardEvents || [],
    myPrivateEvents: (game.privateCardEvents && game.privateCardEvents[playerId]) || [],
    roundLog: game.roundLog,
    lastResults: game.lastResults,
    settings: game.settings,
    turnDeadline: game.turnDeadline || null,
    cancelVotes: game.cancelVotes || [],
    cancelVotesRequired: Math.max(1, Math.floor(game.players.filter(p => !p.eliminated && !p.isBot).length / 2) + 1),
    hostId,
    myId: playerId,
    players: game.players.map(p => ({
      ...p,
      balanceHidden: !showAllBalances && p.id !== playerId,
      balance: (!showAllBalances && p.id !== playerId) ? null : p.balance,
      powerCards: p.id === playerId ? (p.powerCards || []) : [],
      powerCardsCount: (p.powerCards || []).length,
      hand: (p.id === playerId || (revealAll && !p.eliminated))
        ? p.hand
        : p.hand.map(() => ({ hidden: true }))
    }))
  };
}

function scheduleTurnTimeout(room) {
  clearTimeout(room.turnTimer);
  const game = room.game;
  if (!game) return;
  const sec = Number(game.settings?.turnTimerSeconds || 0);
  if (game.phase !== 'BETTING' || sec <= 0) {
    game.turnDeadline = null;
    return;
  }
  const current = game.players[game.currentTurnIndex];
  if (!current || current.eliminated) {
    game.turnDeadline = null;
    return;
  }
  // Give BOTH human players AND bots the exact same turn countdown timer!
  const extraDealWait = game.highestBet === 0 ? 2000 : 0;
  game.turnDeadline = Date.now() + sec * 1000 + extraDealWait;
  room.turnTimer = setTimeout(() => {
    if (room.game && room.game.phase === 'BETTING') {
      const stillCurrent = room.game.players[room.game.currentTurnIndex];
      if (stillCurrent && stillCurrent.id === current.id) {
        room.game.roundLog.push(`⏱ انتهى وقت ${stillCurrent.name} — تم انسحابه تلقائياً`);
        room.game.placeBet(stillCurrent.id, 'fold');
        broadcastGameState(room);
        scheduleRoomBotTurn(room);
      }
    }
  }, sec * 1000 + extraDealWait);
}

function broadcastGameState(room) {
  if (!room.game) return;
  awardOnlineRewardsIfFinished(room);
  scheduleTurnTimeout(room);
  for (const m of room.members) {
    send(m.ws, 'game_state', { state: sanitizeGameForPlayer(room.game, m.playerId, room.hostId) });
  }
}

function scheduleRoomBotTurn(room) {
  clearTimeout(room.botTimer);
  const game = room.game;
  if (!game) return;

  if (game.phase === 'BETTING') {
    const current = game.players[game.currentTurnIndex];
    if (current && current.isBot) {
      const sec = Number(game.settings?.turnTimerSeconds || 0);
      const baseDelay = game.highestBet === 0 ? 2400 : 1250;
      const maxAllowed = sec > 0 ? Math.max(700, sec * 1000 - 500 + (game.highestBet === 0 ? 1800 : 0)) : baseDelay;
      const delayMs = Math.min(baseDelay, maxAllowed);
      room.botTimer = setTimeout(() => {
        maybeBotUsePowerCard(game, current);
        // Check if escape_gold already folded & advanced turn
        if (game.phase === 'BETTING' && game.players[game.currentTurnIndex]?.id === current.id) {
          const decision = decideBotBet(game, current);
          game.placeBet(current.id, decision.action, decision.amount || 0);
          if (decision.flavor && current.lastAction) {
            current.lastAction = `${current.lastAction} • ${decision.flavor}`;
          }
        }
        broadcastGameState(room);
        scheduleRoomBotTurn(room);
      }, delayMs);
    }
  } else if (game.phase === 'TASHRIYAH') {
    room.botTimer = setTimeout(() => {
      // 1. Bots smartly arm earned Power Cards (revealed when Madaqish begins!)
      for (const p of game.getInRoundPlayers()) {
        if (p.isBot && maybeBotUsePowerCard(game, p)) {
          broadcastGameState(room);
          room.botTimer = setTimeout(() => scheduleRoomBotTurn(room), 550);
          return;
        }
      }

      const musharrih = game.getMusharrih();

      // 2. If Tashriyah is blocked by Sabotage Silver and Musharrih is a bot -> go to Madaqish!
      if (musharrih && musharrih.isBot && game.tashriyahBlocked && game.tashriyahBlockedBy !== musharrih.id) {
        game.triggerMadaqish();
        broadcastGameState(room);
        return;
      }

      // 3. If Musharrih is a bot: respond to any player/bot counter-offers, or send initial offers
      if (musharrih && musharrih.isBot) {
        for (const p of game.getInRoundPlayers()) {
          const offer = game.tashriyahOffers[p.id];
          if (p.id !== musharrih.id && offer && offer.from === 'player') {
            const decision = decideBotMusharrihResponse(game, musharrih, offer.amount, p.id);
            game.respondTashriyah(p.id, decision.accept);
            if (!decision.accept && decision.counterAmount) {
              game.sendTashriyahOffer(musharrih.id, p.id, decision.counterAmount);
            }
            broadcastGameState(room);
            scheduleRoomBotTurn(room);
            return;
          }
        }
        runBotMusharrihInitialOffers(game, musharrih);
      }

      // 4. Bot opponents respond to Musharrih offers (and counter-offer!)
      for (const p of game.getInRoundPlayers()) {
        const offer = game.tashriyahOffers[p.id];
        if (p.isBot && offer && offer.from === 'musharrih') {
          const decision = decideBotTashriyahResponse(game, p, offer);
          game.respondTashriyah(p.id, decision.accept);
          if (!decision.accept && decision.counterAmount) {
            game.sendTashriyahOffer(p.id, p.id, decision.counterAmount);
          }
          broadcastGameState(room);
          scheduleRoomBotTurn(room);
          return;
        }
      }

      // 5. If human is Musharrih, a waiting bot may proactively send a Tashriyah demand!
      if (musharrih && !musharrih.isBot && !game.tashriyahBlocked) {
        for (const p of game.getInRoundPlayers()) {
          if (p.isBot && maybeBotInitiateTashriyahRequest(game, p)) {
            broadcastGameState(room);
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
          game.triggerMadaqish();
        }
      }

      broadcastGameState(room);
    }, 950);
  }
}

function generateRoomCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms.has(code));
  return code;
}

wss.on('connection', (ws) => {
  ws.playerId = null;
  ws.playerName = null;
  ws.playerAvatar = 'shemagh_red';
  ws.roomCode = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const { type } = msg;

    if (type === 'sync_profile') {
      const playerId = String(msg.playerId || '').trim();
      const name = String(msg.name || '').trim().slice(0, 20) || 'ضيف المجلس';
      const avatar = String(msg.avatar || 'shemagh_red');
      if (!playerId) return;

      const profile = getOrCreateProfile(playerId, name, avatar);
      ws.playerId = profile.playerId;
      ws.playerName = profile.name;
      ws.playerAvatar = profile.avatar;
      return send(ws, 'profile_updated', { profile });
    }

    if (type === 'sync_offline_stats') {
      if (!ws.playerId) return;
      const profiles = loadProfiles();
      const prof = profiles[ws.playerId];
      if (!prof) return;
      if (Number(msg.coinsDelta) > 0) prof.coins += Number(msg.coinsDelta);
      if (Number(msg.pointsDelta) > 0) prof.points += Number(msg.pointsDelta);
      if (msg.wonRound) prof.roundsWon += 1;
      if (msg.wonGame) prof.gamesWon += 1;
      if (msg.playedGame) prof.gamesPlayed += 1;
      if (Number(msg.coinsDelta) > prof.bestRoundWin) prof.bestRoundWin = Number(msg.coinsDelta);
      saveProfiles(profiles);
      return send(ws, 'profile_updated', { profile: prof });
    }

    if (type === 'get_leaderboard') {
      return send(ws, 'leaderboard_data', { leaderboard: getLeaderboard() });
    }

    if (!ws.playerId) {
      return send(ws, 'room_error', { error: 'اختر اسمك وشخصيتك أولاً' });
    }

    if (type === 'create_room') {
      const maxPlayers = Math.min(13, Math.max(2, Number(msg.maxPlayers) || 4));
      const fillWithBots = Boolean(msg.fillWithBots);
      const rawSettings = msg.settings || {};
      const settings = {
        ...DEFAULT_SETTINGS,
        startingBalance: Math.max(1000, Math.min(1000000, Number(rawSettings.startingBalance) || DEFAULT_SETTINGS.startingBalance)),
        minStep: Math.max(100, Math.min(50000, Number(rawSettings.minStep) || DEFAULT_SETTINGS.minStep)),
        showBalances: rawSettings.showBalances !== false,
        showRankingBoard: rawSettings.showRankingBoard !== false,
        enhancedMode: Boolean(rawSettings.enhancedMode),
        cardConfig: rawSettings.cardConfig || null,
        turnTimerSeconds: Math.max(0, Math.min(120, Number(rawSettings.turnTimerSeconds) || 0)),
        winTargetBalance: Math.max(0, Number(rawSettings.winTargetBalance) || 0),
        secondChanceEnabled: rawSettings.secondChanceEnabled !== false,
        secondChanceAmount: Math.max(500, Number(rawSettings.secondChanceAmount) || DEFAULT_SETTINGS.secondChanceAmount),
        maxRounds: Math.max(0, Math.min(100, Number(rawSettings.maxRounds) || 0))
      };
      const code = generateRoomCode();
      const room = {
        code,
        hostId: ws.playerId,
        maxPlayers,
        fillWithBots,
        settings,
        members: [{ playerId: ws.playerId, name: ws.playerName, avatar: ws.playerAvatar, ws }],
        game: null,
        botTimer: null,
        turnTimer: null,
        cleanupTimer: null,
        rewardedRound: 0
      };
      rooms.set(code, room);
      ws.roomCode = code;
      return broadcastRoomLobby(room);
    }

    if (type === 'rejoin_room') {
      const code = String(msg.code || '').trim();
      const room = rooms.get(code);
      if (!room) {
        return send(ws, 'rejoin_failed', { reason: 'انتهت الغرفة' });
      }
      const existing = room.members.find(m => m.playerId === ws.playerId);
      if (!existing) {
        return send(ws, 'rejoin_failed', { reason: 'لست عضواً في هذه الغرفة' });
      }
      clearTimeout(room.cleanupTimer);
      existing.ws = ws;
      existing.name = ws.playerName || existing.name;
      existing.avatar = ws.playerAvatar || existing.avatar;
      ws.roomCode = code;
      if (room.game) {
        return send(ws, 'game_state', { state: sanitizeGameForPlayer(room.game, ws.playerId, room.hostId) });
      }
      return broadcastRoomLobby(room);
    }

    if (type === 'leave_room') {
      const room = rooms.get(ws.roomCode);
      if (room) {
        room.members = room.members.filter(m => m.playerId !== ws.playerId);
        ws.roomCode = null;
        if (room.members.length === 0) {
          clearTimeout(room.botTimer);
          clearTimeout(room.cleanupTimer);
          rooms.delete(room.code);
        } else {
          if (room.hostId === ws.playerId) {
            room.hostId = room.members[0].playerId;
          }
          if (!room.game) broadcastRoomLobby(room);
        }
      }
      return;
    }

    if (type === 'join_room') {
      const code = String(msg.code || '').trim();
      const room = rooms.get(code);
      if (!room) return send(ws, 'room_error', { error: 'الغرفة غير موجودة' });
      const existing = room.members.find(m => m.playerId === ws.playerId);
      if (existing) {
        clearTimeout(room.cleanupTimer);
        existing.ws = ws;
        ws.roomCode = code;
        if (room.game) {
          return send(ws, 'game_state', { state: sanitizeGameForPlayer(room.game, ws.playerId, room.hostId) });
        }
        return broadcastRoomLobby(room);
      }
      if (room.game) return send(ws, 'room_error', { error: 'القيم بدأ بالفعل في هذه الغرفة' });
      if (room.members.length >= room.maxPlayers) return send(ws, 'room_error', { error: 'الغرفة ممتلئة' });

      room.members.push({ playerId: ws.playerId, name: ws.playerName, avatar: ws.playerAvatar, ws });
      ws.roomCode = code;
      return broadcastRoomLobby(room);
    }

    const room = rooms.get(ws.roomCode);
    if (!room) return;

    if (type === 'kick_player') {
      if (room.hostId !== ws.playerId) return;
      const targetId = String(msg.targetId || '').trim();
      if (!targetId || targetId === ws.playerId) return;

      const memberIdx = room.members.findIndex(m => m.playerId === targetId);
      if (memberIdx !== -1) {
        const kickedMember = room.members[memberIdx];
        room.members.splice(memberIdx, 1);
        if (kickedMember.ws) {
          kickedMember.ws.roomCode = null;
          send(kickedMember.ws, 'kicked_from_room', { message: '🚫 تم طردك من الغرفة بواسطة المضيف' });
        }
      }

      if (!room.game) {
        broadcastRoomLobby(room);
      } else {
        const res = room.game.kickPlayer(targetId);
        if (res.ok) {
          broadcastGameState(room);
          scheduleRoomBotTurn(room);
        }
      }
      return;
    }

    if (type === 'start_game') {
      if (room.hostId !== ws.playerId) return;
      const players = room.members.map(m => {
        const p = createPlayer(m.playerId, m.name, false);
        p.avatar = m.avatar;
        return p;
      });
      const botNames = ['أبو فهد', 'سعد', 'خالد', 'فهد', 'سلطان', 'نايف', 'تركي', 'بندر', 'ماجد', 'عمر', 'طلال', 'ياسر'];
      if (room.fillWithBots) {
        let bIdx = 0;
        while (players.length < room.maxPlayers) {
          const bName = botNames[bIdx % botNames.length];
          const botP = createPlayer(`bot_${bIdx}`, bName, true);
          botP.avatar = BOT_AVATARS[bIdx % BOT_AVATARS.length];
          players.push(botP);
          bIdx++;
        }
      }
      if (players.length < 2) {
        return send(ws, 'room_error', { error: 'تحتاج لاعبين اثنين على الأقل' });
      }
      assignBotPersonas(players);
      room.rewardedRound = 0;
      room.game = new MadaqishGame(players, room.settings);
      room.game.startRound();
      broadcastGameState(room);
      scheduleRoomBotTurn(room);
      return;
    }

    if (!room.game) return;
    const game = room.game;

    if (type === 'bet') {
      const res = game.placeBet(ws.playerId, msg.action, msg.amount || 0);
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
      scheduleRoomBotTurn(room);
    } else if (type === 'tashriyah_offer') {
      const res = game.sendTashriyahOffer(ws.playerId, msg.targetId, msg.amount);
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
      scheduleRoomBotTurn(room);
    } else if (type === 'tashriyah_respond') {
      const isMusharrih = ws.playerId === game.musharrihId;
      const offerTargetId = (isMusharrih && msg.targetId) ? msg.targetId : ws.playerId;
      const offer = game.tashriyahOffers[offerTargetId];
      if (!offer) return send(ws, 'game_error', { error: 'لا يوجد عرض قائم' });
      if (isMusharrih && offer.from !== 'player') {
        return send(ws, 'game_error', { error: 'لا يمكنك الرد على عرضك أنت' });
      }
      if (!isMusharrih && offer.from !== 'musharrih') {
        return send(ws, 'game_error', { error: 'بانتظار رد المشرّه على عرضك' });
      }
      const res = game.respondTashriyah(offerTargetId, Boolean(msg.accept));
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
      scheduleRoomBotTurn(room);
    } else if (type === 'use_power_card') {
      const res = game.usePowerCard(ws.playerId, msg.cardUid, msg.targetId || null);
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
      scheduleRoomBotTurn(room);
    } else if (type === 'choose_madaqish_prize') {
      const res = game.chooseMadaqishPrize(ws.playerId, msg.choiceType, msg.targetLoserId || null);
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
    } else if (type === 'vote_cancel_round') {
      const res = game.voteCancelRound(ws.playerId);
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
      if (res.cancelled) scheduleRoomBotTurn(room);
    } else if (type === 'issue_yellow_card') {
      if (room.hostId !== ws.playerId) return;
      const res = game.issueYellowCard(msg.targetId);
      if (!res.ok) return send(ws, 'game_error', { error: res.error });
      broadcastGameState(room);
    } else if (type === 'trigger_madaqish') {
      const m = game.getMusharrih();
      const caller = game.players.find(p => p.id === ws.playerId);
      const canCallerTrigger =
        game.musharrihId === ws.playerId ||
        (m && m.isBot && caller && !caller.folded && !caller.settled && !caller.eliminated);
      if (!canCallerTrigger) return;
      game.triggerMadaqish();
      broadcastGameState(room);
    } else if (type === 'next_round') {
      if (room.hostId !== ws.playerId) return;
      if (game.phase === 'GAME_OVER') {
        room.game = null;
        broadcastRoomLobby(room);
      } else {
        game.startRound();
        broadcastGameState(room);
        scheduleRoomBotTurn(room);
      }
    }
  });

  ws.on('close', () => {
    if (ws.roomCode) {
      const room = rooms.get(ws.roomCode);
      if (room) {
        const member = room.members.find(m => m.ws === ws);
        if (member) member.ws = null;

        const anyConnected = room.members.some(m => m.ws && m.ws.readyState === 1);
        if (!anyConnected) {
          clearTimeout(room.cleanupTimer);
          room.cleanupTimer = setTimeout(() => {
            const stillDisconnected = room.members.every(m => !m.ws || m.ws.readyState !== 1);
            if (stillDisconnected) {
              clearTimeout(room.botTimer);
              rooms.delete(room.code);
            }
          }, 90000);
        }
      }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Madaqish Online Server running on http://0.0.0.0:${PORT}`);
});
