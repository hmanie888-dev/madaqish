import { MAX_POWER_CARDS, rollWeightedCard } from './powerCards.js';

/**
 * Madaqish (مداقش) - Core Game Engine
 * Supports Classic Mode & Enhanced Mode (Power Cards + Madaqish Prize Choice).
 */

const RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'];
const RANK_VALUES = {
  'A': 14, 'K': 13, 'Q': 12, 'J': 11, '10': 10,
  '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2
};
const SUITS = ['♠', '♥', '♦', '♣'];

const HAND_NAMES = {
  5: 'أربع متشابهات',
  4: 'ثلاث متشابهات',
  3: 'متشابهين اثنين',
  2: 'متشابهين',
  1: 'أعلى ورقة'
};

export const STARTING_BALANCE = 50000;
export const SECOND_CHANCE_AMOUNT = 1000;
export const MIN_STEP = 1000;

export const DEFAULT_SETTINGS = {
  startingBalance: STARTING_BALANCE,
  minStep: MIN_STEP,
  showBalances: true,
  showRankingBoard: true,
  enhancedMode: false,
  allowPrizeChoice: true,          // اختيار فلوس مين تاخذ بعد الفوز بالمداقش
  powerCardRevealTiming: 'madaqish', // 'immediate' | 'madaqish'
  tieRule: 'win_all',              // 'win_all' | 'lose_all' | 'zero'
  noChallengerRule: 'win',         // 'win' | 'refund'
  allowCancelVote: true,           // التصويت لإلغاء الجولة وإرجاع كل شيء
  cardConfig: null,                // { [cardKey]: { enabled: bool, rarity: 'silver'|'gold'|'epic' } }
  turnTimerSeconds: 0,             // 0 = disabled
  winTargetBalance: 100000,        // default target amount to win the match (0 = elimination)
  secondChanceEnabled: true,
  secondChanceAmount: SECOND_CHANCE_AMOUNT,
  maxRounds: 0                     // 0 = unlimited
};

export function createPlayer(id, name, isBot = false, startingBalance = STARTING_BALANCE) {
  return {
    id,
    name,
    isBot,
    balance: startingBalance,
    usedSecondChance: false,
    eliminated: false,
    hand: [],
    currentBet: 0,
    folded: false,
    allIn: false,
    settled: false,
    tashriyahAmount: 0,
    tashriyahStatus: 'waiting',
    lastRejectedOffer: null,
    highestOfferReached: 0,
    hasActedInBetting: false,
    lastAction: '',
    // Enhanced Mode (Power Cards) state
    powerCards: [],
    usedPowerCardThisRound: false,
    shieldLevel: null,
    doubleActive: false,
    sabotageHalfProfit: false,
    madaqishWinStreak: 0,
    tashriyahWinStreak: 0,
    allInNoTashriyahWins: 0,
    rejectedTashriyahThisRound: false,
    // Bot Personality, Memory & Grudge State
    personaKey: null,
    personaLabel: '',
    grudges: {},
    consecutiveLosses: 0,
    spiedIntel: {},
    yellowCards: 0,
    yellowCardExpiryRound: 0,
    pendingCardStrip: false,
    suspendedRounds: 0
  };
}

export function buildDeck(activePlayerCount) {
  const numRanks = Math.min(Math.max(activePlayerCount, 2), 13);
  const selectedRanks = RANKS.slice(0, numRanks);
  const deck = [];
  for (const rank of selectedRanks) {
    for (const suit of SUITS) {
      deck.push({ rank, suit, value: RANK_VALUES[rank] });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function evaluateHand(cards) {
  if (!cards || cards.length !== 4) {
    return { category: 0, name: 'غير مكتمل', tiebreakers: [] };
  }

  const counts = {};
  for (const c of cards) {
    counts[c.value] = (counts[c.value] || 0) + 1;
  }

  const groups = Object.entries(counts)
    .map(([val, count]) => ({ value: Number(val), count }))
    .sort((a, b) => b.count - a.count || b.value - a.value);

  if (groups[0].count === 4) {
    return { category: 5, name: HAND_NAMES[5], tiebreakers: [groups[0].value] };
  }
  if (groups[0].count === 3) {
    return { category: 4, name: HAND_NAMES[4], tiebreakers: [groups[0].value, groups[1].value] };
  }
  if (groups[0].count === 2 && groups[1].count === 2) {
    return { category: 3, name: HAND_NAMES[3], tiebreakers: [groups[0].value, groups[1].value] };
  }
  if (groups[0].count === 2) {
    const kickers = groups.slice(1).map(g => g.value).sort((a, b) => b - a);
    return { category: 2, name: HAND_NAMES[2], tiebreakers: [groups[0].value, ...kickers] };
  }

  const sorted = cards.map(c => c.value).sort((a, b) => b - a);
  return { category: 1, name: HAND_NAMES[1], tiebreakers: sorted };
}

export function compareHands(evalA, evalB) {
  if (evalA.category !== evalB.category) {
    return evalA.category > evalB.category ? 1 : -1;
  }
  const len = Math.max(evalA.tiebreakers.length, evalB.tiebreakers.length);
  for (let i = 0; i < len; i++) {
    const a = evalA.tiebreakers[i] || 0;
    const b = evalB.tiebreakers[i] || 0;
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
}

export class MadaqishGame {
  constructor(players, settings = {}) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.players = players;
    for (const p of this.players) {
      if (p.balance === STARTING_BALANCE && this.settings.startingBalance !== STARTING_BALANCE) {
        p.balance = this.settings.startingBalance;
      }
      if (!Array.isArray(p.powerCards)) p.powerCards = [];
    }
    this.dealerIndex = 0;
    this.roundNumber = 0;
    this.phase = 'IDLE'; // 'IDLE' | 'BETTING' | 'TASHRIYAH' | 'MADAQISH' | 'MADAQISH_CHOICE' | 'PAYOUT' | 'GAME_OVER'
    this.currentTurnIndex = 0;
    this.highestBet = 0;
    this.musharrihId = null;
    this.tashriyahOffers = {};
    this.tashriyahBlocked = false;
    this.tashriyahBlockedBy = null;
    this.pendingMadaqishChoice = null;
    this.lastCardEvent = null;
    this.queuedCardEvents = [];
    this.madaqishCardEvents = [];
    this.privateCardEvents = {}; // { [playerId]: [events...] }
    this.eventSeq = 0;
    this.roundLog = [];
    this.lastResults = null;
    this.turnDeadline = null;
    this.cancelVotes = [];
    this.preRoundSnapshot = null;
    this.lastYellowCardEvent = null;
  }

  get minStep() {
    return this.settings.minStep || MIN_STEP;
  }

  getActivePlayers() {
    return this.players.filter(p => !p.eliminated);
  }

  getInRoundPlayers() {
    return this.players.filter(p => !p.eliminated && !p.folded);
  }

  getRichestPlayer() {
    const active = this.getActivePlayers();
    if (active.length === 0) return null;
    return [...active].sort((a, b) => (b.balance + b.currentBet) - (a.balance + a.currentBet))[0];
  }

  startRound() {
    const active = this.getActivePlayers();
    if (active.length < 2) {
      this.phase = 'GAME_OVER';
      return;
    }

    // Save pre-round snapshot so majority cancel vote can revert everything cleanly
    this.preRoundSnapshot = {
      roundNumber: this.roundNumber,
      dealerIndex: this.dealerIndex,
      players: this.players.map(p => ({
        id: p.id,
        balance: p.balance,
        usedSecondChance: p.usedSecondChance,
        eliminated: p.eliminated,
        powerCards: (p.powerCards || []).map(c => ({ ...c })),
        madaqishWinStreak: p.madaqishWinStreak || 0,
        tashriyahWinStreak: p.tashriyahWinStreak || 0,
        allInNoTashriyahWins: p.allInNoTashriyahWins || 0,
        consecutiveLosses: p.consecutiveLosses || 0,
        grudges: { ...(p.grudges || {}) }
      }))
    };
    this.cancelVotes = [];

    this.roundNumber += 1;
    this.phase = 'BETTING';
    this.highestBet = 0;
    this.musharrihId = null;
    this.tashriyahOffers = {};
    this.tashriyahBlocked = false;
    this.tashriyahBlockedBy = null;
    this.pendingMadaqishChoice = null;
    this.lastCardEvent = null;
    this.queuedCardEvents = [];
    this.madaqishCardEvents = [];
    this.privateCardEvents = {};
    this.lastResults = null;
    this.roundLog = [`بدأت الجولة ${this.roundNumber}${this.settings.enhancedMode ? ' ⚡ (مداقش مطوّر)' : ''}`];

    if (this.roundNumber > 1) {
      this.dealerIndex = this.nextActiveIndex(this.dealerIndex);
    }

    const deck = buildDeck(active.length);
    let cardIdx = 0;

    for (const p of this.players) {
      // Clear expired Yellow Cards after 10 rounds
      if (p.yellowCards > 0 && p.yellowCardExpiryRound && this.roundNumber >= p.yellowCardExpiryRound && !p.suspendedRounds) {
        p.yellowCards = 0;
        p.yellowCardExpiryRound = 0;
        p.pendingCardStrip = false;
      }

      const isSuspended = !p.eliminated && (p.suspendedRounds || 0) > 0;
      p.hand = [];
      p.currentBet = 0;
      p.folded = p.eliminated || isSuspended;
      p.allIn = false;
      p.settled = false;
      p.tashriyahAmount = 0;
      p.tashriyahStatus = 'waiting';
      p.lastRejectedOffer = null;
      p.highestOfferReached = 0;
      p.hasActedInBetting = isSuspended;
      p.lastAction = isSuspended ? `🟨 موقوف (${p.suspendedRounds} جولات)` : '';
      p.usedPowerCardThisRound = false;
      p.shieldLevel = null;
      p.doubleActive = false;
      p.sabotageHalfProfit = false;
      p.rejectedTashriyahThisRound = false;
      p.spiedIntel = {};
      if (!p.grudges) p.grudges = {};
      // Gently decay old grudges by 1 every 3 rounds so rivalries feel dynamic & fresh
      if (this.roundNumber % 3 === 0) {
        for (const k of Object.keys(p.grudges)) {
          p.grudges[k] = Math.max(0, (p.grudges[k] || 0) - 1);
          if (p.grudges[k] === 0) delete p.grudges[k];
        }
      }

      if (!p.eliminated && !isSuspended) {
        p.hand = deck.slice(cardIdx, cardIdx + 4);
        cardIdx += 4;
      }
    }

    // Betting starts from right of dealer (next active player) and goes around ONCE
    this.currentTurnIndex = this.nextBettingPlayerIndex(this.dealerIndex);
  }

  addGrudge(botOrPlayerId, rivalId, amount = 1) {
    if (!botOrPlayerId || !rivalId || botOrPlayerId === rivalId) return;
    const holder = this.players.find(p => p.id === botOrPlayerId);
    if (!holder || !holder.isBot) return;
    if (!holder.grudges) holder.grudges = {};
    const mult = holder.personaKey === 'vengeful' ? 1.6 : 1;
    holder.grudges[rivalId] = Math.min(8, Math.round((holder.grudges[rivalId] || 0) + amount * mult));
  }

  nextActiveIndex(fromIndex) {
    const n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const idx = (fromIndex + i) % n;
      if (!this.players[idx].eliminated) return idx;
    }
    return fromIndex;
  }

  nextBettingPlayerIndex(fromIndex) {
    const n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const idx = (fromIndex + i) % n;
      const p = this.players[idx];
      if (!p.eliminated && !p.hasActedInBetting) {
        return idx;
      }
    }
    return -1;
  }

  placeBet(playerId, action, amount = 0) {
    if (this.phase !== 'BETTING') return { ok: false, error: 'ليست مرحلة المزايدة' };
    const player = this.players[this.currentTurnIndex];
    if (!player || player.id !== playerId) return { ok: false, error: 'ليس دورك' };
    if (player.hasActedInBetting) return { ok: false, error: 'سبق وزايدت في هذه الجولة' };

    if (action === 'fold') {
      player.folded = true;
      player.hasActedInBetting = true;
      player.lastAction = 'انسحب من الجولة';
      this.roundLog.push(`${player.name} انسحب من الجولة`);
    } else if (action === 'allIn') {
      if (player.balance <= 0) return { ok: false, error: 'رصيدك صفر' };
      const betVal = player.balance;
      player.currentBet = betVal;
      player.balance = 0;
      player.allIn = true;
      player.hasActedInBetting = true;
      if (betVal > this.highestBet) {
        if (this.musharrihId && this.musharrihId !== player.id) {
          this.addGrudge(this.musharrihId, player.id, 1);
        }
        this.highestBet = betVal;
        this.musharrihId = player.id;
      }
      player.lastAction = `All-in (${betVal.toLocaleString()})`;
      this.roundLog.push(`${player.name} دخل بكل فلوسه (${betVal.toLocaleString()})`);
    } else if (action === 'bet' || action === 'raise') {
      const step = this.minStep;
      const betVal = Number(amount);
      if (!Number.isInteger(betVal) || betVal < step || betVal % step !== 0) {
        return { ok: false, error: `المبلغ يجب أن يكون من مضاعفات ${step.toLocaleString()} (${step.toLocaleString()} فأكثر)` };
      }
      if (betVal <= this.highestBet) {
        return { ok: false, error: `ممنوع الدخول بأقل من أو مساوٍ لأعلى مزايدة (${this.highestBet.toLocaleString()}) — لازم تزيد أو تنسحب!` };
      }
      if (betVal > player.balance) {
        return { ok: false, error: 'رصيدك لا يكفي للزيادة — لازم تدخل بكل فلوسك (All-in) أو تنسحب' };
      }
      player.balance -= betVal;
      player.currentBet = betVal;
      player.hasActedInBetting = true;
      if (player.balance === 0) player.allIn = true;

      if (this.musharrihId && this.musharrihId !== player.id) {
        this.addGrudge(this.musharrihId, player.id, 1);
      }
      this.highestBet = betVal;
      this.musharrihId = player.id;
      player.lastAction = `زايد بـ ${betVal.toLocaleString()} (المشرّه)`;
      this.roundLog.push(`${player.name} زايد بـ ${betVal.toLocaleString()} وأصبح المشرّه`);
    } else {
      return { ok: false, error: 'إجراء غير معروف' };
    }

    // Move to next player who hasn't acted yet (single round only!)
    const nextIdx = this.nextBettingPlayerIndex(this.currentTurnIndex);
    if (nextIdx === -1) {
      const inRound = this.getInRoundPlayers();
      if (inRound.length === 0) {
        this.roundLog.push('انسحب الجميع — انتهت الجولة بدون فائز');
        this.lastResults = { winners: [], type: 'ALL_FOLDED', details: [], showdownHands: [] };
        this.finishRoundCleanup();
      } else if (inRound.length === 1) {
        const survivor = inRound[0];
        if (this.settings.noChallengerRule === 'win' && survivor.currentBet > 0) {
          const profit = survivor.currentBet;
          survivor.balance += survivor.currentBet + profit;
          this.roundLog.push(`انسحب الجميع وبقي ${survivor.name} — أخذ الربح (+${profit.toLocaleString()})`);
          this.lastResults = {
            winners: [survivor.id],
            type: 'FOLD_WIN',
            details: [{ id: survivor.id, name: survivor.name, net: profit, status: 'فاز لعدم دخول أحد' }],
            showdownHands: []
          };
        } else {
          survivor.balance += survivor.currentBet;
          this.roundLog.push(`انسحب الجميع وبقي ${survivor.name} — استرد رهانه فقط بدون ربح`);
          this.lastResults = {
            winners: [survivor.id],
            type: 'FOLD_WIN',
            details: [{ id: survivor.id, name: survivor.name, net: 0, status: 'استرد رهانه (لا أحد دخل)' }],
            showdownHands: []
          };
        }
        this.finishRoundCleanup();
      } else {
        this.startTashriyah();
      }
    } else {
      this.currentTurnIndex = nextIdx;
    }

    return { ok: true };
  }

  startTashriyah() {
    this.phase = 'TASHRIYAH';
    if (!this.musharrihId) {
      const top = [...this.getInRoundPlayers()].sort((a, b) => b.currentBet - a.currentBet)[0];
      this.musharrihId = top.id;
    }
    const musharrih = this.players.find(p => p.id === this.musharrihId);
    this.roundLog.push(`انتهت المزايدة — المشرّه هو ${musharrih.name} برهان ${musharrih.currentBet.toLocaleString()}`);
  }

  getMusharrih() {
    return this.players.find(p => p.id === this.musharrihId);
  }

  getTotalAcceptedTashriyah() {
    return this.players
      .filter(p => p.settled)
      .reduce((sum, p) => sum + p.tashriyahAmount, 0);
  }

  getRemainingTashriyahBudget() {
    const musharrih = this.getMusharrih();
    if (!musharrih) return 0;
    return Math.max(0, musharrih.currentBet - this.getTotalAcceptedTashriyah());
  }

  sendTashriyahOffer(fromId, targetPlayerId, amount) {
    if (this.phase !== 'TASHRIYAH') return { ok: false, error: 'ليست مرحلة التشريه' };
    if (this.tashriyahBlocked && fromId === this.musharrihId && fromId !== this.tashriyahBlockedBy) {
      return { ok: false, error: '💣 تم تعطيل التشريه على المشرّه بكرت التخريب في هذه الجولة!' };
    }
    const step = this.minStep;
    const offerAmount = Number(amount);
    if (!Number.isInteger(offerAmount) || offerAmount < step || offerAmount % step !== 0) {
      return { ok: false, error: `مبلغ التشريه يجب أن يكون من مضاعفات ${step.toLocaleString()}` };
    }
    const remaining = this.getRemainingTashriyahBudget();
    if (offerAmount > remaining) {
      return { ok: false, error: `المبلغ يتجاوز المتبقي من ربح المشرّه (${remaining.toLocaleString()})` };
    }

    const target = this.players.find(p => p.id === targetPlayerId);
    if (!target || target.eliminated || target.settled || target.id === this.musharrihId) {
      return { ok: false, error: 'لاعب غير متاح للتشريه' };
    }

    const fromType = fromId === this.musharrihId ? 'musharrih' : 'player';
    this.tashriyahOffers[targetPlayerId] = { amount: offerAmount, from: fromType };
    target.tashriyahStatus = 'negotiating';
    if (offerAmount > (target.highestOfferReached || 0)) {
      target.highestOfferReached = offerAmount;
    }
    const fromPlayer = this.players.find(p => p.id === fromId);
    if (fromType === 'musharrih') {
      this.roundLog.push(`${fromPlayer.name} عرض تشريه ${offerAmount.toLocaleString()} على ${target.name}`);
    } else {
      this.roundLog.push(`${target.name} طلب تشريه ${offerAmount.toLocaleString()} من المشرّه`);
    }
    return { ok: true };
  }

  respondTashriyah(playerId, accept) {
    if (this.phase !== 'TASHRIYAH') return { ok: false, error: 'ليست مرحلة التشريه' };
    const player = this.players.find(p => p.id === playerId);
    const offer = this.tashriyahOffers[playerId];
    if (!player || !offer) return { ok: false, error: 'لا يوجد عرض قائم' };

    if (accept) {
      if (offer.amount > this.getRemainingTashriyahBudget()) {
        return { ok: false, error: 'الميزانية المتبقية لا تكفي هذا العرض' };
      }
      player.settled = true;
      player.tashriyahAmount = offer.amount;
      player.tashriyahStatus = 'accepted';
      player.lastAction = `قبل التشريه (+${offer.amount.toLocaleString()})`;
      this.roundLog.push(`تم الاتفاق! ${player.name} قبل التشريه بمبلغ ${offer.amount.toLocaleString()}`);
    } else {
      player.tashriyahStatus = 'rejected';
      player.lastRejectedOffer = { amount: offer.amount, from: offer.from };
      if (offer.from === 'musharrih') {
        player.rejectedTashriyahThisRound = true;
        if (this.musharrihId) this.addGrudge(this.musharrihId, player.id, 1);
      } else {
        const m = this.getMusharrih();
        if (m) m.rejectedTashriyahThisRound = true;
        if (this.musharrihId) this.addGrudge(player.id, this.musharrihId, 1);
      }
      player.lastAction = `رفض ${offer.amount.toLocaleString()} (يتفاوض)`;
      this.roundLog.push(`تم رفض عرض ${offer.amount.toLocaleString()} — التفاوض لا يزال مفتوحاً`);
    }

    delete this.tashriyahOffers[playerId];

    const unsettledOpponents = this.getInRoundPlayers().filter(
      p => p.id !== this.musharrihId && !p.settled
    );
    if (unsettledOpponents.length === 0) {
      this.resolvePayouts([], true);
    }
    return { ok: true };
  }

  pushPrivateEvent(playerId, event) {
    if (!this.privateCardEvents[playerId]) this.privateCardEvents[playerId] = [];
    this.eventSeq += 1;
    this.privateCardEvents[playerId].push({ seq: this.eventSeq, ...event });
  }

  usePowerCard(playerId, cardUid, targetId = null) {
    if (!this.settings.enhancedMode) return { ok: false, error: 'الكروت متاحة فقط في طور مداقش مطوّر' };
    if (this.phase !== 'BETTING' && this.phase !== 'TASHRIYAH') {
      return { ok: false, error: 'يمكن استخدام الكرت فقط أثناء المزايدة أو التشريه' };
    }

    const player = this.players.find(p => p.id === playerId);
    if (!player || player.eliminated) return { ok: false, error: 'لاعب غير نشط' };
    if (player.usedPowerCardThisRound) return { ok: false, error: 'مسموح باستخدام كرت واحد فقط في الجولة!' };

    const cardIdx = (player.powerCards || []).findIndex(c => c.uid === cardUid);
    if (cardIdx === -1) return { ok: false, error: 'الكرت غير موجود في يدك' };

    const card = player.powerCards[cardIdx];
    const target = targetId ? this.players.find(p => p.id === targetId && !p.eliminated) : null;

    if (card.needsTarget && (!target || target.id === player.id)) {
      return { ok: false, error: 'يجب اختيار لاعب خصم مستهدف لهذا الكرت' };
    }

    // Consume card
    player.powerCards.splice(cardIdx, 1);
    player.usedPowerCardThisRound = true;
    this.eventSeq += 1;

    const cardVisual = {
      key: card.key,
      type: card.type,
      rarity: card.rarity,
      name: card.name,
      icon: card.icon,
      desc: card.desc,
      img: card.img || `assets/cards/${card.key}.png`
    };

    const makePublicEvent = (type, title, subtitle = '') => ({
      seq: this.eventSeq,
      type,
      rarity: card.rarity,
      card: cardVisual,
      actorId: player.id,
      actorName: player.name,
      actorAvatar: player.avatar || 'av1',
      targetId: target ? target.id : null,
      targetName: target ? target.name : null,
      title,
      subtitle: subtitle || card.desc
    });

    // --- Execute Card Effect ---
    if (card.key === 'spy_silver') {
      // Win probability if going to Madaqish right now (PRIVATE to caster only!)
      const myEval = evaluateHand(player.hand);
      const others = this.getInRoundPlayers().filter(p => p.id !== player.id && !p.settled);
      let pct = 50;
      if (others.length === 0) {
        pct = 100;
      } else {
        let beaten = 0;
        let tied = 0;
        for (const o of others) {
          const cmp = compareHands(myEval, evaluateHand(o.hand));
          if (cmp > 0) beaten++;
          else if (cmp === 0) tied++;
        }
        if (beaten === others.length) pct = 92 + Math.floor(Math.random() * 8);
        else if (beaten + tied === others.length) pct = 55 + Math.floor(Math.random() * 15);
        else pct = Math.max(8, Math.round((beaten / others.length) * 65));
      }
      if (!player.spiedIntel) player.spiedIntel = {};
      player.spiedIntel[player.id] = { winPct: pct };
      this.pushPrivateEvent(player.id, {
        kind: 'spy_prob',
        card: cardVisual,
        pct,
        title: '🔍 كرت التجسس (فضي)',
        message: `نسبة فوزك المتوقعة لو داقشت الآن: ${pct}%`
      });
      return { ok: true };
    }

    if (card.key === 'spy_gold' || card.key === 'spy_epic') {
      const count = card.key === 'spy_epic' ? 4 : 2;
      const revealedCards = target.hand.slice(0, count);
      const cardsText = revealedCards.map(c => `${c.rank}${c.suit}`).join('  ');

      if (!player.spiedIntel) player.spiedIntel = {};
      player.spiedIntel[target.id] = { cards: revealedCards, full: count === 4 };

      // Secret spy intel: ONLY the spy caster sees the revealed cards (target is NOT notified!)
      this.pushPrivateEvent(player.id, {
        kind: 'spy_reveal',
        card: cardVisual,
        title: card.key === 'spy_epic' ? '🔮 تجسس إيبك — كشف كامل!' : '👁️ تجسس ذهبي — كشف ورقتين!',
        targetId: target.id,
        targetName: target.name,
        cards: revealedCards,
        message: `كشفت أوراق ${target.name}: ${cardsText}`
      });
      return { ok: true };
    }

    const queueMadaqishCard = (pubEv, logLine) => {
      if (this.settings.powerCardRevealTiming === 'immediate') {
        this.lastCardEvent = pubEv;
        if (logLine) this.roundLog.push(logLine);
        return;
      }
      if (!this.queuedCardEvents) this.queuedCardEvents = [];
      this.queuedCardEvents.push({ ...pubEv, logLine });
      this.pushPrivateEvent(player.id, {
        kind: 'card_armed',
        card: cardVisual,
        title: `⚡ تم تفعيل كرت ${card.name} — سيظهر للجميع عند بدء المداقش!`
      });
    };

    if (card.type === 'shield') {
      player.shieldLevel = card.rarity;
      const label = card.rarity === 'epic' ? 'حماية إيبك (فوز مضمون وتعويض من البنك)' : card.rarity === 'gold' ? 'حماية ذهبية (تأمين 50%)' : 'حماية فضية (تأمين 20%)';
      const ev = makePublicEvent('shield', `${player.name} فعّل ${label}`, card.desc);
      queueMadaqishCard(ev, `🛡️ ${ev.title}`);
      return { ok: true };
    }

    if (card.key === 'double_gold') {
      player.doubleActive = true;
      const ev = makePublicEvent('double', `${player.name} فعّل كرت الدبل (2X)!`, card.desc);
      queueMadaqishCard(ev, `✨×2 ${ev.title}`);
      return { ok: true };
    }

    if (card.key === 'escape_gold') {
      if (player.currentBet > 0) {
        player.balance += player.currentBet;
        player.currentBet = 0;
      }
      player.folded = true;
      player.hasActedInBetting = true;
      player.lastAction = '🪂 نجاة (استرجع 100%)';
      const ev = makePublicEvent('escape', `${player.name} استخدم كرت النجاة!`, card.desc);
      queueMadaqishCard(ev, `🪂 ${ev.title}`);
      if (this.phase === 'BETTING' && this.players[this.currentTurnIndex]?.id === player.id) {
        const nextIdx = this.nextBettingPlayerIndex(this.currentTurnIndex);
        if (nextIdx === -1) this.startTashriyah();
        else this.currentTurnIndex = nextIdx;
      }
      return { ok: true };
    }

    if (card.key === 'sabotage_silver') {
      if (player.id === this.musharrihId) {
        player.powerCards.splice(cardIdx, 0, card);
        player.usedPowerCardThisRound = false;
        return { ok: false, error: 'أنت المشرّه حالياً — كرت التخريب ما يخرب عليك!' };
      }
      this.tashriyahBlocked = true;
      this.tashriyahBlockedBy = player.id;
      this.tashriyahOffers = {};
      if (this.musharrihId) this.addGrudge(this.musharrihId, player.id, 2);
      const ev = makePublicEvent('sabotage', `${player.name} أوقف التشريه بكرت التخريب!`, card.desc);
      queueMadaqishCard(ev, `💣 ${ev.title}`);
      return { ok: true };
    }

    if (card.key === 'sabotage_gold') {
      target.sabotageHalfProfit = true;
      this.addGrudge(target.id, player.id, 3);
      const ev = makePublicEvent(
        'sabotage',
        `${player.name} خرّب على ${target.name} (-50% ربح)!`,
        `${card.desc} • المستهدف: ${target.name}`
      );
      queueMadaqishCard(ev, `💥 ${ev.title}`);
      return { ok: true };
    }

    if (card.key === 'sabotage_epic') {
      if (target.currentBet > 0) {
        target.balance += target.currentBet;
        target.currentBet = 0;
      }
      target.folded = true;
      target.hasActedInBetting = true;
      target.lastAction = '🌪️ طُرد بالتخريب (استرد رهانه)';
      delete this.tashriyahOffers[target.id];
      this.addGrudge(target.id, player.id, 3);
      const ev = makePublicEvent(
        'sabotage',
        `${player.name} طرد ${target.name} من المداقش!`,
        `${card.desc} • المستهدف: ${target.name}`
      );
      queueMadaqishCard(ev, `🌪️ ${ev.title}`);
      return { ok: true };
    }

    if (card.key === 'friends_epic') {
      target.balance += 5000;
      const ev = makePublicEvent(
        'friends',
        `${player.name} دعم ${target.name} بـ +5,000!`,
        `${card.desc} • المستفيد: ${target.name}`
      );
      queueMadaqishCard(ev, `🤝💰 ${ev.title}`);
      return { ok: true };
    }

    return { ok: true };
  }

  triggerMadaqish() {
    if (this.phase !== 'TASHRIYAH') return;
    // Mark any unanswered pending Tashriyah offers as rejected when Madaqish starts
    const mPlayer = this.getMusharrih();
    for (const [oppId, off] of Object.entries(this.tashriyahOffers || {})) {
      if (off.from === 'musharrih') {
        const opp = this.players.find(p => p.id === oppId);
        if (opp && !opp.settled) opp.rejectedTashriyahThisRound = true;
      } else if (off.from === 'player' && mPlayer) {
        mPlayer.rejectedTashriyahThisRound = true;
      }
    }
    this.tashriyahOffers = {};
    this.phase = 'MADAQISH';
    this.roundLog.push('بدأت مرحلة المداقش — فرش الأوراق!');

    // Reveal ALL queued Power Cards used by players right as Madaqish begins!
    if (this.queuedCardEvents && this.queuedCardEvents.length > 0) {
      this.madaqishCardEvents = [...this.queuedCardEvents];
      for (const ev of this.madaqishCardEvents) {
        if (ev.logLine) this.roundLog.push(ev.logLine);
      }
      this.lastCardEvent = this.madaqishCardEvents[this.madaqishCardEvents.length - 1];
      this.queuedCardEvents = [];
    }

    const contenders = this.getInRoundPlayers().filter(p => !p.settled);
    if (contenders.length === 0) {
      this.resolvePayouts([], true);
      return;
    }

    const evaluations = contenders.map(p => ({
      player: p,
      eval: evaluateHand(p.hand)
    }));

    let bestEval = evaluations[0].eval;
    let winners = [evaluations[0].player];

    for (let i = 1; i < evaluations.length; i++) {
      const cmp = compareHands(evaluations[i].eval, bestEval);
      if (cmp > 0) {
        bestEval = evaluations[i].eval;
        winners = [evaluations[i].player];
      } else if (cmp === 0) {
        winners.push(evaluations[i].player);
      }
    }

    const winnerIds = winners.map(w => w.id);
    const losers = contenders.filter(p => !winnerIds.includes(p.id) && p.currentBet > 0);

    // Handle Tied Hands according to tieRule ('win_all' | 'lose_all' | 'zero')
    if (winners.length > 1) {
      const tieRule = this.settings.tieRule || 'win_all';
      if (tieRule === 'lose_all') {
        this.roundLog.push('⚖️ تعادل في الأوراق — تطبيق قاعدة خسارة الجميع!');
        this.resolvePayouts([], false, evaluations, null, 'tie_lose_all');
        return;
      }
      if (tieRule === 'zero') {
        this.roundLog.push('⚖️ تعادل في الأوراق — تطبيق القاعدة الصفرية (استرجاع الرهانات بدون ربح أو خسارة)!');
        this.resolvePayouts([], false, evaluations, null, 'tie_zero');
        return;
      }
    }

    // Enhanced Mode: Winner chooses between taking their own bet profit OR a loser's bet!
    if (this.settings.enhancedMode && this.settings.allowPrizeChoice !== false && winners.length === 1 && losers.length > 0) {
      const mainWinner = winners[0];
      if (!mainWinner.isBot) {
        this.phase = 'MADAQISH_CHOICE';
        this.pendingMadaqishChoice = {
          winnerId: mainWinner.id,
          winnerName: mainWinner.name,
          ownBet: mainWinner.currentBet,
          losers: losers.map(l => ({ id: l.id, name: l.name, bet: l.currentBet })),
          winnerIds,
          evaluations
        };
        this.lastResults = {
          winners: winnerIds,
          type: 'MADAQISH',
          details: [],
          showdownHands: evaluations.map(e => ({
            id: e.player.id,
            name: e.player.name,
            cards: e.player.hand,
            handName: e.eval.name,
            isWinner: winnerIds.includes(e.player.id)
          }))
        };
        this.roundLog.push(`⚡ ${mainWinner.name} فاز بالمداقش — يختار الآن بين أخذ ربحه أو فلوس الخصم!`);
        return;
      } else {
        // Bot automatically picks whichever bet is larger
        const bestLoser = [...losers].sort((a, b) => b.currentBet - a.currentBet)[0];
        const chosenProfit = Math.max(mainWinner.currentBet, bestLoser.currentBet);
        this.resolvePayouts(winnerIds, false, evaluations, chosenProfit);
        return;
      }
    }

    this.resolvePayouts(winnerIds, false, evaluations);
  }

  chooseMadaqishPrize(playerId, choiceType, targetLoserId = null) {
    if (this.phase !== 'MADAQISH_CHOICE' || !this.pendingMadaqishChoice) {
      return { ok: false, error: 'لا يوجد اختيار جائزة قائم' };
    }
    const pending = this.pendingMadaqishChoice;
    if (pending.winnerId !== playerId) {
      return { ok: false, error: 'الفائز فقط يختار الجائزة' };
    }

    let baseProfit = pending.ownBet;
    if (choiceType === 'opponent') {
      const chosenLoser = pending.losers.find(l => l.id === targetLoserId) || pending.losers[0];
      if (chosenLoser) {
        baseProfit = chosenLoser.bet;
        this.roundLog.push(`💰 ${pending.winnerName} اختار أخذ فلوس ${chosenLoser.name} (${baseProfit.toLocaleString()})!`);
      }
    } else {
      this.roundLog.push(`💰 ${pending.winnerName} اختار أخذ ربحه (${baseProfit.toLocaleString()})!`);
    }

    this.pendingMadaqishChoice = null;
    this.resolvePayouts(pending.winnerIds, false, pending.evaluations, baseProfit);
    return { ok: true };
  }

  voteCancelRound(playerId) {
    if (this.settings.allowCancelVote === false) {
      return { ok: false, error: 'التصويت لإلغاء الجولة معطّل في إعدادات الغرفة' };
    }
    if (this.phase !== 'BETTING' && this.phase !== 'TASHRIYAH' && this.phase !== 'MADAQISH_CHOICE' && this.phase !== 'PAYOUT') {
      return { ok: false, error: 'يمكن التصويت على إلغاء الجولة أثناء اللعب أو بعد المداقش فقط' };
    }
    const voter = this.players.find(p => p.id === playerId && !p.eliminated);
    if (!voter) return { ok: false, error: 'لاعب غير نشط' };

    if (!Array.isArray(this.cancelVotes)) this.cancelVotes = [];
    if (!this.cancelVotes.includes(playerId)) {
      this.cancelVotes.push(playerId);
    }

    const humanVoters = this.players.filter(p => !p.eliminated && !p.isBot);
    const requiredVotes = Math.max(1, Math.floor(humanVoters.length / 2) + 1);
    if (this.cancelVotes.length < requiredVotes) {
      this.roundLog.push(`🗳️ ${voter.name} صوّت لإلغاء الجولة (${this.cancelVotes.length}/${requiredVotes})`);
      return { ok: true, cancelled: false, votes: this.cancelVotes.length, required: requiredVotes };
    }

    // Majority reached! Revert everything back to preRoundSnapshot and restart round cleanly
    const snap = this.preRoundSnapshot;
    if (snap) {
      this.roundNumber = snap.roundNumber;
      this.dealerIndex = snap.dealerIndex;
      for (const sp of snap.players) {
        const p = this.players.find(x => x.id === sp.id);
        if (!p) continue;
        p.balance = sp.balance;
        p.usedSecondChance = sp.usedSecondChance;
        p.eliminated = sp.eliminated;
        p.powerCards = (sp.powerCards || []).map(c => ({ ...c }));
        p.madaqishWinStreak = sp.madaqishWinStreak;
        p.tashriyahWinStreak = sp.tashriyahWinStreak;
        p.allInNoTashriyahWins = sp.allInNoTashriyahWins;
        p.consecutiveLosses = sp.consecutiveLosses;
        p.grudges = { ...(sp.grudges || {}) };
      }
    }
    this.startRound();
    this.roundLog = [`🗳️ وافقت الأغلبية على إلغاء الجولة — تم إرجاع كل شيء لقبل الجولة وبدء جولة ${this.roundNumber} من جديد!`];
    return { ok: true, cancelled: true, votes: requiredVotes, required: requiredVotes };
  }

  issueYellowCard(targetId) {
    const target = this.players.find(p => p.id === targetId && !p.eliminated);
    if (!target) return { ok: false, error: 'اللاعب غير موجود أو مُقصى' };

    this.eventSeq += 1;
    target.yellowCards = (target.yellowCards || 0) + 1;
    let detailMsg = '';

    if (target.yellowCards === 1) {
      target.yellowCardExpiryRound = this.roundNumber + 10;
      if (Array.isArray(target.powerCards) && target.powerCards.length > 0) {
        const randIdx = Math.floor(Math.random() * target.powerCards.length);
        const removed = target.powerCards.splice(randIdx, 1)[0];
        target.pendingCardStrip = false;
        detailMsg = `تم سحب كرت عشوائي (${removed.name}) — يزول الكرت الأصفر بعد 10 جولات`;
      } else {
        target.pendingCardStrip = true;
        detailMsg = 'لا يملك كروت حالياً — سيتم سحب أول كرت يكسبه لاحقاً، ويزول بعد 10 جولات';
      }
      this.roundLog.push(`🟨 كرت أصفر على ${target.name} (${detailMsg})`);
    } else {
      target.yellowCards = 2;
      target.powerCards = [];
      target.pendingCardStrip = false;
      target.suspendedRounds = 3;
      target.yellowCardExpiryRound = this.roundNumber + 10;
      detailMsg = 'كرت أحمر! (كرتين خلال أقل من 10 جولات) — سُحبت كل كروته وحُرِم من 3 جولات';
      this.roundLog.push(`🟥 كرت أحمر على ${target.name} — سُحبت كل كروته وحُرِم من المشاركة 3 جولات!`);
    }

    this.lastYellowCardEvent = {
      seq: this.eventSeq,
      targetId: target.id,
      targetName: target.name,
      targetAvatar: target.avatar || 'av1',
      count: target.yellowCards,
      isRed: target.yellowCards >= 2,
      suspendedRounds: target.suspendedRounds || 0,
      detail: detailMsg
    };

    return { ok: true, yellowCards: target.yellowCards };
  }

  resolvePayouts(winnerIds, allSettled, evaluations = [], customWinnerBaseProfit = null, tieOutcome = null) {
    this.phase = 'PAYOUT';
    const musharrih = this.getMusharrih();
    // Tashriyah is ONLY paid if the Musharrih actually WON (either allSettled or won Madaqish)!
    const musharrihWon = Boolean(allSettled || (musharrih && winnerIds.includes(musharrih.id)));
    const totalTashriyahPaid = musharrihWon ? this.getTotalAcceptedTashriyah() : 0;
    const anySettled = this.getInRoundPlayers().some(p => p.settled);
    const details = [];

    if (!musharrihWon && anySettled) {
      this.roundLog.push('⚠️ خسر المشرّه بالمداقش — سقطت مبالغ التشريه ولم يُضف شيء لمن شُرّه لهم!');
    }

    if (allSettled && musharrih) {
      const net = musharrih.currentBet - totalTashriyahPaid;
      musharrih.balance += musharrih.currentBet + net;
      musharrih.tashriyahWinStreak = (musharrih.tashriyahWinStreak || 0) + 1;
      musharrih.consecutiveLosses = 0;
      details.push({
        id: musharrih.id,
        name: musharrih.name,
        net,
        status: 'المشرّه (تراضى مع الجميع)',
        handName: evaluateHand(musharrih.hand).name
      });
    }

    for (const p of this.getInRoundPlayers()) {
      if (p.settled) {
        if (musharrihWon) {
          p.balance += p.currentBet + p.tashriyahAmount;
          p.tashriyahWinStreak = (p.tashriyahWinStreak || 0) + 1;
          p.consecutiveLosses = 0;
          details.push({
            id: p.id,
            name: p.name,
            net: p.tashriyahAmount,
            status: `مُشرّه له (+${p.tashriyahAmount.toLocaleString()})`,
            handName: evaluateHand(p.hand).name
          });
        } else {
          // Musharrih lost! Settled players get ONLY their own entry back — NO Tashriyah money added!
          p.balance += p.currentBet;
          p.tashriyahWinStreak = 0;
          p.lastAction = 'راح التشريه (خسر المشرّه • 0)';
          if (musharrih) this.addGrudge(p.id, musharrih.id, 2);
          details.push({
            id: p.id,
            name: p.name,
            net: 0,
            status: 'سقط التشريه لأن المشرّه خسر (0)',
            handName: evaluateHand(p.hand).name
          });
        }
      } else if (!allSettled) {
        const isWinner = winnerIds.includes(p.id);
        const evalObj = evaluations.find(e => e.player.id === p.id);
        const handName = evalObj ? evalObj.eval.name : '';

        if (tieOutcome === 'tie_zero') {
          p.balance += p.currentBet;
          details.push({
            id: p.id,
            name: p.name,
            net: 0,
            status: 'تعادل (صفرية — استرداد الرهان)',
            handName
          });
        } else if (tieOutcome === 'tie_lose_all') {
          p.madaqishWinStreak = 0;
          p.consecutiveLosses = (p.consecutiveLosses || 0) + 1;
          details.push({
            id: p.id,
            name: p.name,
            net: -p.currentBet,
            status: 'تعادل (خسارة للجميع)',
            handName
          });
        } else if (isWinner) {
          p.madaqishWinStreak = (p.madaqishWinStreak || 0) + 1;
          p.consecutiveLosses = 0;
          let base = (customWinnerBaseProfit !== null && winnerIds.length === 1)
            ? customWinnerBaseProfit
            : p.currentBet;
          if (p.doubleActive) base *= 2;
          if (p.sabotageHalfProfit) base = Math.floor(base * 0.5);
          let net = base;
          if (musharrih && p.id === musharrih.id) {
            net -= totalTashriyahPaid;
          }
          p.balance += p.currentBet + net;
          const extraTag = p.doubleActive ? ' • دبل ×2!' : (p.sabotageHalfProfit ? ' • خُرّب -50%' : '');
          details.push({
            id: p.id,
            name: p.name,
            net,
            status: `فائز بالمداقش${extraTag}`,
            handName
          });
        } else {
          p.madaqishWinStreak = 0;
          p.consecutiveLosses = (p.consecutiveLosses || 0) + 1;
          for (const wId of winnerIds) {
            this.addGrudge(p.id, wId, p.currentBet >= this.minStep * 4 ? 3 : 2);
          }
          // Check Protection (Shield) cards on loss!
          if (p.shieldLevel === 'epic') {
            const bankNet = p.currentBet;
            p.balance += p.currentBet + bankNet;
            p.consecutiveLosses = 0;
            details.push({
              id: p.id,
              name: p.name,
              net: bankNet,
              status: '⚡🛡️ حماية إيبك (تعويض فوز من البنك)',
              handName
            });
          } else if (p.shieldLevel === 'gold' || p.shieldLevel === 'silver') {
            const pct = p.shieldLevel === 'gold' ? 0.5 : 0.2;
            const refund = Math.floor(p.currentBet * pct);
            p.balance += refund;
            details.push({
              id: p.id,
              name: p.name,
              net: -(p.currentBet - refund),
              status: `🛡️ خسر مع حماية ${p.shieldLevel === 'gold' ? '50%' : '20%'}`,
              handName
            });
          } else {
            details.push({
              id: p.id,
              name: p.name,
              net: -p.currentBet,
              status: 'خسر بالمداقش',
              handName
            });
          }
        }
      }
    }

    this.lastResults = {
      winners: allSettled && musharrih ? [musharrih.id] : winnerIds,
      type: allSettled ? 'ALL_SETTLED' : 'MADAQISH',
      details,
      showdownHands: allSettled ? [] : evaluations.map(e => ({
        id: e.player.id,
        name: e.player.name,
        cards: e.player.hand,
        handName: e.eval.name,
        isWinner: winnerIds.includes(e.player.id)
      }))
    };

    this.finishRoundCleanup();
  }

  distributePowerCardDrops(eliminatedCount, secondChanceIds) {
    if (!this.settings.enhancedMode) return;
    const active = this.getActivePlayers();
    const sortedByWealth = [...active].sort((a, b) => a.balance - b.balance);
    const bottomHalfIds = new Set(sortedByWealth.slice(0, Math.ceil(sortedByWealth.length / 2)).map(p => p.id));
    const winners = this.lastResults?.winners || [];
    const resType = this.lastResults?.type || '';
    const isShowdownRound = resType === 'MADAQISH';
    const totalTashriyahPaid = this.getTotalAcceptedTashriyah();

    for (const p of active) {
      const isWinner = winners.includes(p.id);
      const wonWithoutTashriyah =
        isShowdownRound &&
        isWinner &&
        !p.settled &&
        (p.id !== this.musharrihId || totalTashriyahPaid === 0);

      // Track cumulative All-in wins without Tashriyah (does NOT need to be consecutive!)
      let justHitAllInWin = false;
      if (p.allIn && wonWithoutTashriyah) {
        p.allInNoTashriyahWins = (p.allInNoTashriyahWins || 0) + 1;
        justHitAllInWin = true;
      }

      if ((p.powerCards || []).length >= MAX_POWER_CARDS) continue;

      let earnedRarity = null;
      let reason = '';

      // 1. All-in without Tashriyah: 3 cumulative wins -> Epic, otherwise -> Silver!
      if (justHitAllInWin) {
        if (p.allInNoTashriyahWins % 3 === 0) {
          earnedRarity = 'epic';
          reason = `3 انتصارات All-in بدون تشريه!`;
        } else {
          earnedRarity = 'silver';
          reason = `فوز All-in بدون تشريه (${p.allInNoTashriyahWins}/3 للإيبك)!`;
        }
      }
      // 2. Epic milestones: Eliminating a player or 3 consecutive Madaqish wins
      else if ((eliminatedCount > 0 && isShowdownRound && isWinner) || p.madaqishWinStreak >= 3) {
        earnedRarity = 'epic';
        reason = p.madaqishWinStreak >= 3 ? '3 انتصارات مداقش متتالية!' : 'إقصاء لاعب!';
        if (p.madaqishWinStreak >= 3) p.madaqishWinStreak = 0;
      }
      // 3. Rejected Tashriyah outcomes:
      //    - Rejected Tashriyah & WON: less rare Silver (~45%), much smaller chance for Gold (~8%)
      //    - Rejected Tashriyah & LOST: semi-rare random Silver (~22%)
      else if (isShowdownRound && !p.settled && p.rejectedTashriyahThisRound) {
        const roll = Math.random();
        if (isWinner) {
          if (roll < 0.08) {
            earnedRarity = 'gold';
            reason = 'رفض التشريه وفاز بالمداقش (حظ ذهبي نادر)!';
          } else if (roll < 0.53) {
            earnedRarity = 'silver';
            reason = 'رفض التشريه وفاز بالمداقش!';
          }
        } else {
          if (roll < 0.22) {
            earnedRarity = 'silver';
            reason = 'رفض التشريه ودخل المداقش بشجاعة!';
          }
        }
      }
      // 4. Other core milestones (streaks, Second Chance, rare Gold, underdog support)
      else if (p.madaqishWinStreak === 2) {
        earnedRarity = 'gold';
        reason = 'فوزين مداقش متتاليين!';
      } else if (secondChanceIds.has(p.id) || p.tashriyahWinStreak >= 2) {
        earnedRarity = 'silver';
        reason = secondChanceIds.has(p.id) ? 'الفرصة الثانية (1,000)!' : 'فوزين متتاليين بالتشريه!';
        if (p.tashriyahWinStreak >= 2) p.tashriyahWinStreak = 0;
      } else if (isShowdownRound && isWinner && Math.random() < 0.05) {
        earnedRarity = 'gold';
        reason = 'حظ ذهبي نادر!';
      } else if (bottomHalfIds.has(p.id) && p.balance < (this.settings.startingBalance || STARTING_BALANCE) * 0.65) {
        const roll = Math.random();
        if (roll < 0.03) { earnedRarity = 'gold'; reason = 'دعم المتأخرين النادر!'; }
        else if (roll < 0.16) { earnedRarity = 'silver'; reason = 'دعم المتأخرين!'; }
      }

      if (earnedRarity) {
        // Prevent duplicate cards: never grant a card the player already holds!
        const ownedKeys = new Set((p.powerCards || []).map(c => c.key));
        const card = rollWeightedCard(earnedRarity, this.settings.cardConfig, ownedKeys);
        if (card) {
          if (p.pendingCardStrip) {
            p.pendingCardStrip = false;
            this.roundLog.push(`🟨 تم سحب كرت (${card.name}) من ${p.name} تنفيذاً لعقوبة الكرت الأصفر!`);
          } else {
            p.powerCards.push(card);
            this.pushPrivateEvent(p.id, {
              kind: 'card_drop',
              card,
              reason,
              title: `🎁 حصلت على كرت ${card.name} (${card.rarity === 'epic' ? 'إيبك' : card.rarity === 'gold' ? 'ذهبي' : 'فضي'})!`
            });
          }
        }
      }
    }
  }

  kickPlayer(targetId) {
    const target = this.players.find(p => p.id === targetId);
    if (!target || target.eliminated) {
      return { ok: false, error: 'اللاعب غير موجود أو مطرود مسبقاً' };
    }

    const wasCurrentTurn = this.players[this.currentTurnIndex]?.id === targetId;
    const wasMusharrih = this.musharrihId === targetId;

    target.eliminated = true;
    target.folded = true;
    target.settled = false;
    target.balance = 0;
    target.currentBet = 0;
    target.hasActedInBetting = true;
    target.lastAction = '🚫 مطرود';
    delete this.tashriyahOffers[targetId];
    this.roundLog.push(`🚫 تم طرد ${target.name} من القيم بواسطة الليدر!`);

    const active = this.getActivePlayers();
    if (active.length < 2) {
      this.phase = 'GAME_OVER';
      const survivor = active[0];
      if (survivor) {
        this.lastResults = {
          winners: [survivor.id],
          type: 'FOLD_WIN',
          matchWinnerId: survivor.id,
          matchWinnerName: survivor.name,
          details: [{ id: survivor.id, name: survivor.name, net: 0, status: '🏆 فاز بالقيم بعد طرد الخصوم' }],
          showdownHands: []
        };
      }
      return { ok: true };
    }

    if (this.phase === 'BETTING') {
      if (wasMusharrih) {
        const remainingBettors = this.getInRoundPlayers().filter(p => p.currentBet > 0);
        if (remainingBettors.length > 0) {
          const top = [...remainingBettors].sort((a, b) => b.currentBet - a.currentBet)[0];
          this.musharrihId = top.id;
          this.highestBet = top.currentBet;
        } else {
          this.musharrihId = null;
          this.highestBet = 0;
        }
      }
      if (wasCurrentTurn) {
        const nextIdx = this.nextBettingPlayerIndex(this.currentTurnIndex);
        if (nextIdx === -1) {
          const inRound = this.getInRoundPlayers();
          if (inRound.length <= 1) {
            if (inRound[0]) inRound[0].balance += inRound[0].currentBet;
            this.lastResults = {
              winners: inRound[0] ? [inRound[0].id] : [],
              type: 'FOLD_WIN',
              details: inRound[0] ? [{ id: inRound[0].id, name: inRound[0].name, net: 0, status: 'فاز بالانسحاب' }] : [],
              showdownHands: []
            };
            this.finishRoundCleanup();
          } else {
            this.startTashriyah();
          }
        } else {
          this.currentTurnIndex = nextIdx;
        }
      }
    } else if (this.phase === 'TASHRIYAH') {
      const inRound = this.getInRoundPlayers();
      if (inRound.length <= 1) {
        if (inRound[0]) inRound[0].balance += inRound[0].currentBet;
        this.lastResults = {
          winners: inRound[0] ? [inRound[0].id] : [],
          type: 'FOLD_WIN',
          details: inRound[0] ? [{ id: inRound[0].id, name: inRound[0].name, net: 0, status: 'فاز بعد طرد الخصم' }] : [],
          showdownHands: []
        };
        this.finishRoundCleanup();
      } else {
        if (wasMusharrih) {
          const top = [...inRound].sort((a, b) => b.currentBet - a.currentBet)[0];
          this.musharrihId = top.id;
          this.highestBet = top.currentBet;
          top.settled = false;
        }
        const unsettled = inRound.filter(p => p.id !== this.musharrihId && !p.settled);
        if (unsettled.length === 0) {
          this.resolvePayouts([], true);
        }
      }
    } else if (this.phase === 'MADAQISH_CHOICE' && this.pendingMadaqishChoice?.winnerId === targetId) {
      const pending = this.pendingMadaqishChoice;
      this.pendingMadaqishChoice = null;
      this.resolvePayouts(pending.winnerIds, false, pending.evaluations, pending.ownBet);
    }

    return { ok: true };
  }

  finishRoundCleanup() {
    let eliminatedCount = 0;
    const secondChanceIds = new Set();

    for (const p of this.players) {
      if ((p.suspendedRounds || 0) > 0 && p.lastAction && p.lastAction.startsWith('🟨 موقوف')) {
        p.suspendedRounds = Math.max(0, p.suspendedRounds - 1);
        if (p.suspendedRounds === 0) {
          p.yellowCards = 0;
          p.yellowCardExpiryRound = 0;
        }
      }
      if (!p.eliminated && p.balance <= 0) {
        if (this.settings.secondChanceEnabled && !p.usedSecondChance) {
          const scAmt = this.settings.secondChanceAmount || SECOND_CHANCE_AMOUNT;
          p.balance = scAmt;
          p.usedSecondChance = true;
          secondChanceIds.add(p.id);
          this.roundLog.push(`${p.name} وصل رصيده 0 وأخذ الفرصة الثانية (${scAmt.toLocaleString()})`);
        } else {
          p.eliminated = true;
          eliminatedCount += 1;
          this.roundLog.push(`${p.name} وصل رصيده 0 وتم إقصاؤه!`);
        }
      }
    }

    this.distributePowerCardDrops(eliminatedCount, secondChanceIds);

    const active = this.getActivePlayers();
    const target = this.settings.winTargetBalance || 0;
    const targetWinner = target > 0 ? active.find(p => p.balance >= target) : null;
    const reachedMaxRounds = this.settings.maxRounds > 0 && this.roundNumber >= this.settings.maxRounds;

    if (active.length < 2 || targetWinner || reachedMaxRounds) {
      this.phase = 'GAME_OVER';
      const matchWinner = targetWinner || (active.length === 1 ? active[0] : this.getRichestPlayer());
      if (this.lastResults && matchWinner) {
        this.lastResults.matchWinnerId = matchWinner.id;
        this.lastResults.matchWinnerName = matchWinner.name;
      }
      if (targetWinner) {
        this.roundLog.push(`🏆 ${targetWinner.name} وصل لمبلغ الفوز (${target.toLocaleString()}) وفاز بالقيم!`);
      } else if (reachedMaxRounds && matchWinner) {
        this.roundLog.push(`🏁 اكتمل حد الجولات (${this.settings.maxRounds}) — الفائز الأغنى: ${matchWinner.name}!`);
      }
    } else {
      this.phase = 'PAYOUT';
    }
  }
}
