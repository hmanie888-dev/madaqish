/**
 * Madaqish (مداقش) - Smart Human-Like Bot AI & Personalities Layer
 * Each bot has a distinct, predictable Majlis personality, holds grudges,
 * bluffs/overbids like a real human (and can lose!), negotiates back-and-forth,
 * and actively uses all Power Cards across Betting & Tashriyah.
 */

import { compareHands, evaluateHand, MIN_STEP } from './engine.js';

export const BOT_PERSONAS = {
  aggressive: {
    key: 'aggressive',
    label: '🔥 الصامل',
    bidMult: 1.35,
    bluffRate: 0.20,
    grudgeDrive: 0.70,
    tashriyahAskMult: 0.65,   // demands good payout to step aside
    tashriyahGiveMult: 0.42,  // stingy when Musharrih
    cardUseChance: 0.72
  },
  calculated: {
    key: 'calculated',
    label: '🧠 الحاسب',
    bidMult: 1.0,
    bluffRate: 0.05,
    grudgeDrive: 0.25,
    tashriyahAskMult: 0.50,
    tashriyahGiveMult: 0.52,
    cardUseChance: 0.68
  },
  bluffer: {
    key: 'bluffer',
    label: '😎 المهايطي',
    bidMult: 1.25,
    bluffRate: 0.36,          // frequently bluffs big & risks crashing!
    grudgeDrive: 0.55,
    tashriyahAskMult: 0.45,
    tashriyahGiveMult: 0.68,  // pays generously when bluffing to avoid showdown!
    cardUseChance: 0.78
  },
  vengeful: {
    key: 'vengeful',
    label: '💢 العنيد',
    bidMult: 1.18,
    bluffRate: 0.16,
    grudgeDrive: 0.92,        // heavily driven by grudges & rivalries!
    tashriyahAskMult: 0.72,
    tashriyahGiveMult: 0.45,
    cardUseChance: 0.80
  },
  greedy: {
    key: 'greedy',
    label: '💰 الطمّاع',
    bidMult: 1.22,
    bluffRate: 0.18,
    grudgeDrive: 0.45,
    tashriyahAskMult: 0.75,   // wants top dollar or goes Madaqish
    tashriyahGiveMult: 0.38,
    cardUseChance: 0.74
  },
  wildcard: {
    key: 'wildcard',
    label: '🎲 المزاجي',
    bidMult: 1.15,
    bluffRate: 0.28,
    grudgeDrive: 0.60,
    tashriyahAskMult: 0.52,
    tashriyahGiveMult: 0.55,
    cardUseChance: 0.75
  }
};

const NAME_TO_PERSONA = {
  'أبو فهد': 'aggressive',
  'سعد': 'calculated',
  'خالد': 'bluffer',
  'فهد': 'vengeful',
  'سلطان': 'greedy',
  'نايف': 'wildcard',
  'تركي': 'aggressive',
  'بندر': 'bluffer',
  'ماجد': 'calculated',
  'عمر': 'vengeful',
  'طلال': 'greedy',
  'ياسر': 'wildcard'
};

const PERSONA_ORDER = ['aggressive', 'calculated', 'bluffer', 'vengeful', 'greedy', 'wildcard'];

export function ensureBotPersona(bot, idxHint = 0) {
  if (!bot || !bot.isBot) return null;
  if (bot.personaKey && BOT_PERSONAS[bot.personaKey]) {
    bot.personaLabel = BOT_PERSONAS[bot.personaKey].label;
    return BOT_PERSONAS[bot.personaKey];
  }
  const key = NAME_TO_PERSONA[bot.name] || PERSONA_ORDER[idxHint % PERSONA_ORDER.length];
  const p = BOT_PERSONAS[key];
  bot.personaKey = p.key;
  bot.personaLabel = p.label;
  if (!bot.grudges) bot.grudges = {};
  return p;
}

export function assignBotPersonas(players) {
  if (!Array.isArray(players)) return;
  players.forEach((p, idx) => {
    if (p.isBot) ensureBotPersona(p, idx);
  });
}

/**
 * Deck-aware normalized hand strength [0.06 .. 1.00]
 * Accounts for active deck rank floor (e.g. in 4-player deck, J is the lowest rank while A is highest)
 * AND any spied intel the bot gathered with Spy Power Cards!
 */
export function evaluateBotHandScore(game, bot) {
  const activeCount = Math.min(13, Math.max(2, game.getActivePlayers().length));
  const minRankVal = 14 - activeCount + 1; // e.g. 4 players -> 11 ('J')
  const span = Math.max(1, 14 - minRankVal);
  const normRank = (v) => Math.max(0, Math.min(1, ((v || minRankVal) - minRankVal) / span));

  const ev = evaluateHand(bot.hand);
  const t0 = normRank(ev.tiebreakers[0]);
  const t1 = normRank(ev.tiebreakers[1]);

  let score = 0.15;
  if (ev.category === 5) score = 0.94 + 0.06 * t0;                       // أربع متشابهات
  else if (ev.category === 4) score = 0.76 + 0.14 * t0 + 0.03 * t1;      // ثلاث متشابهات
  else if (ev.category === 3) score = 0.54 + 0.16 * t0 + 0.05 * t1;      // متشابهين اثنين
  else if (ev.category === 2) score = 0.26 + 0.22 * t0 + 0.04 * t1;      // متشابهين
  else score = 0.07 + 0.13 * t0 + 0.04 * t1;                             // أعلى ورقة

  // Incorporate Spy Silver win-percentage intel if available
  const selfSpy = bot.spiedIntel && bot.spiedIntel[bot.id];
  if (selfSpy && typeof selfSpy.winPct === 'number') {
    score = score * 0.35 + (selfSpy.winPct / 100) * 0.65;
  }

  // Incorporate Spy Gold / Epic revealed opponent hands!
  if (bot.spiedIntel) {
    for (const [oppId, intel] of Object.entries(bot.spiedIntel)) {
      if (oppId === bot.id || !intel?.cards) continue;
      const opp = game.players.find(p => p.id === oppId);
      if (!opp || opp.folded || opp.settled || opp.eliminated) continue;

      if (intel.full && intel.cards.length === 4) {
        const cmp = compareHands(ev, evaluateHand(intel.cards));
        if (cmp < 0) score = Math.min(score, 0.18); // We know for sure this active opponent beats us!
        else if (cmp > 0) score = Math.max(score, 0.72);
      } else if (intel.cards.length >= 2) {
        // Spy Gold (2 cards): check if those 2 cards are already a high pair
        if (intel.cards[0].value === intel.cards[1].value && intel.cards[0].value >= 13 && ev.category <= 2) {
          score *= 0.72;
        }
      }
    }
  }

  return Math.max(0.05, Math.min(1.0, score));
}

function getTopGrudgeTarget(bot, candidates) {
  if (!bot.grudges || candidates.length === 0) return null;
  let best = null;
  let bestVal = 0;
  for (const c of candidates) {
    const g = bot.grudges[c.id] || 0;
    if (g > bestVal) {
      bestVal = g;
      best = c;
    }
  }
  return bestVal >= 2 ? { target: best, level: bestVal } : null;
}

function roundToStep(val, step) {
  return Math.max(step, Math.round(val / step) * step);
}

/**
 * Human-like single-round betting decision with personalities, grudges, bluffs & tilt.
 */
export function decideBotBet(game, bot) {
  const persona = ensureBotPersona(bot);
  const step = game.minStep || MIN_STEP;
  const score = evaluateBotHandScore(game, bot);
  const highest = game.highestBet;
  const minRaise = highest + step;

  bot._bluffingThisRound = false;
  bot._grudgeBidThisRound = false;

  const leaderId = game.musharrihId;
  const grudgeVsLeader = (leaderId && bot.grudges?.[leaderId]) ? bot.grudges[leaderId] : 0;
  const tilt = Math.min(3, bot.consecutiveLosses || 0);

  // Base willingness in steps based on smart hand score & stack health
  const stackSteps = Math.max(1, Math.floor(bot.balance / step));
  let willingSteps = Math.round((1.5 + Math.pow(score, 1.35) * 18) * persona.bidMult);

  // Tilt effect: losing consecutive rounds makes non-calculated bots chase losses!
  if (tilt >= 2 && persona.key !== 'calculated') {
    willingSteps += tilt * 2;
  }

  // Human Bluffing ("المهايطي" or bold mood): jump in with a strong bid even on a weak hand!
  const canBluff = score < 0.36 && bot.balance >= step * 4;
  if (canBluff && Math.random() < persona.bluffRate) {
    willingSteps = Math.max(willingSteps, Math.min(stackSteps, Math.round(4 + Math.random() * 5)));
    bot._bluffingThisRound = true;
  }

  // Grudge Bidding War ("يحقدون ويزودون وعادي يخسرون"): outbid a hated rival holding Musharrih!
  if (grudgeVsLeader >= 2 && Math.random() < Math.min(0.92, persona.grudgeDrive + grudgeVsLeader * 0.08)) {
    const neededSteps = Math.ceil(minRaise / step);
    if (neededSteps <= Math.min(stackSteps, willingSteps + grudgeVsLeader * 2 + 2)) {
      willingSteps = Math.max(willingSteps, neededSteps + (grudgeVsLeader >= 4 ? 1 : 0));
      bot._grudgeBidThisRound = true;
    }
  }

  // Slight human mood variance (+/- 1 step)
  const moodJitter = Math.floor(Math.random() * 3) - 1;
  let maxWilling = Math.max(step, (willingSteps + moodJitter) * step);

  // Cautious "الحاسب" discipline: never risk >30% of stack on weak one-pair or high-card
  if (persona.key === 'calculated' && score < 0.38) {
    maxWilling = Math.min(maxWilling, Math.max(step * 2, Math.floor(bot.balance * 0.22)));
  }

  // Cannot afford minRaise -> must choose All-in or Fold
  if (bot.balance < minRaise) {
    const desperateOrStrong = score >= 0.42 || bot._grudgeBidThisRound || tilt >= 2 || highest === 0;
    if (bot.balance > 0 && desperateOrStrong) {
      return { action: 'allIn', flavor: bot._grudgeBidThisRound ? '💢 عناد!' : '🔥 صامل!' };
    }
    return { action: 'fold', flavor: persona.key === 'calculated' ? '🧠 حسبها' : '' };
  }

  // Decide whether to raise
  if (minRaise <= maxWilling || (highest === 0 && (score >= 0.25 || persona.key !== 'calculated'))) {
    let jumpSteps = 1;
    if (bot._grudgeBidThisRound && grudgeVsLeader >= 3 && Math.random() < 0.6) jumpSteps = 2;
    else if (bot._bluffingThisRound && Math.random() < 0.65) jumpSteps = 2;
    else if (score >= 0.72 && persona.bidMult >= 1.15 && Math.random() < 0.6) jumpSteps = 2;
    else if (score >= 0.88 && persona.key === 'greedy') jumpSteps = 3;

    let bid = highest + jumpSteps * step;
    if (bid > maxWilling && bid > minRaise) bid = minRaise;
    if (bid > bot.balance) bid = minRaise;

    // Occasional bold All-in by aggressive/wildcard/greedy when short-stacked or monster hand
    if (
      bot.balance <= step * 6 &&
      (score >= 0.68 || (tilt >= 2 && persona.key === 'wildcard')) &&
      Math.random() < 0.45
    ) {
      return { action: 'allIn', flavor: '🔥 بايعها!' };
    }

    if (bid >= bot.balance) {
      return { action: 'allIn', flavor: '🔥 كل الفلوس!' };
    }

    const flavor = bot._grudgeBidThisRound
      ? '💢 عناد!'
      : bot._bluffingThisRound
        ? '😎 بثقة!'
        : score >= 0.75
          ? '🔥 قوي!'
          : '';
    return { action: 'raise', amount: bid, flavor };
  }

  return { action: 'fold', flavor: persona.key === 'calculated' ? '🧠 انسحاب ذكي' : '' };
}

/**
 * Bot opponent evaluates a Tashriyah offer from the Musharrih.
 * Returns { accept: boolean, counterAmount?: number, finalRefusal?: boolean }
 */
export function decideBotTashriyahResponse(game, bot, offer) {
  const persona = ensureBotPersona(bot);
  const step = game.minStep || MIN_STEP;
  const score = evaluateBotHandScore(game, bot);
  const budget = game.getRemainingTashriyahBudget();
  const musharrih = game.getMusharrih();
  const grudge = (musharrih && bot.grudges?.[musharrih.id]) ? bot.grudges[musharrih.id] : 0;

  bot._negRounds = (bot._negRounds || 0) + 1;

  // If bot bluffed into a big bet with trash hand and didn't win Musharrih, happily take almost any exit!
  if (score < 0.25 && grudge < 3) {
    if (offer.amount >= step) return { accept: true };
  }

  // Grudge refusal: vengeful/angry bot with a decent hand refuses Tashriyah to crush the Musharrih!
  if (grudge >= 3 && score >= 0.46 && Math.random() < 0.55) {
    return { accept: false, finalRefusal: true };
  }

  // Monster hand (Quads / high Trips) or active Double card -> wants Madaqish unless offer is massive!
  if (bot.doubleActive || score >= 0.82) {
    const hugeAsk = roundToStep(bot.currentBet * 0.9, step);
    if (offer.amount >= hugeAsk) return { accept: true };
    return { accept: false, finalRefusal: true };
  }

  // Calculate fair minimum acceptable Tashriyah based on hand score, persona & grudge
  let ratio = persona.tashriyahAskMult * (0.55 + score * 0.85) + grudge * 0.08;
  let minAccept = roundToStep(Math.max(step, bot.currentBet * ratio), step);

  if (offer.amount >= minAccept) {
    return { accept: true };
  }

  // Counter-offer up to 2 negotiation rounds if budget allows
  if (bot._negRounds <= 2 && budget >= offer.amount + step) {
    const desiredCounter = Math.min(budget, Math.max(offer.amount + step, minAccept));
    if (desiredCounter > offer.amount && desiredCounter <= budget) {
      return { accept: false, counterAmount: desiredCounter };
    }
  }

  return { accept: false, finalRefusal: true };
}

/**
 * Bot Musharrih evaluates a Tashriyah request / counter-offer from an opponent.
 * Smart twist: If the bot Musharrih was BLUFFING with a weak hand, it pays generously
 * to buy opponents out so its weak hand isn't exposed in Madaqish!
 */
export function decideBotMusharrihResponse(game, botMusharrih, requestedAmount, opponentId = null) {
  const persona = ensureBotPersona(botMusharrih);
  const step = game.minStep || MIN_STEP;
  const budget = game.getRemainingTashriyahBudget();
  if (requestedAmount > budget || budget < step) return { accept: false };

  const score = evaluateBotHandScore(game, botMusharrih);
  const grudge = (opponentId && botMusharrih.grudges?.[opponentId]) ? botMusharrih.grudges[opponentId] : 0;
  const opp = opponentId ? game.players.find(p => p.id === opponentId) : null;
  if (opp) opp._mushNegRounds = (opp._mushNegRounds || 0) + 1;

  // Bluffing Musharrih with a weak hand wants to buy people out before showdown!
  let giveFraction = persona.tashriyahGiveMult;
  if (score < 0.34) {
    giveFraction = Math.min(0.85, giveFraction + 0.28);
  } else if (score >= 0.78) {
    // Monster Musharrih wants opponents to fight in Madaqish — offers very little!
    giveFraction = Math.max(0.20, giveFraction - 0.22);
  }
  // Less generous to hated grudge rivals (unless terrified of losing!)
  if (grudge >= 2 && score >= 0.40) {
    giveFraction = Math.max(0.18, giveFraction - grudge * 0.06);
  }

  const refBase = opp ? Math.min(budget, Math.max(opp.currentBet, Math.floor(budget * 0.65))) : budget;
  const maxGive = roundToStep(Math.min(budget, Math.max(step, refBase * giveFraction)), step);

  if (requestedAmount <= maxGive) {
    return { accept: true };
  }

  // Counter with a lower offer once if gap is negotiable
  const negCount = opp?._mushNegRounds || 1;
  if (negCount <= 2 && maxGive >= step && maxGive < requestedAmount) {
    return { accept: false, counterAmount: maxGive };
  }

  return { accept: false };
}

export function runBotMusharrihInitialOffers(game, bot) {
  if (game.tashriyahBlocked && game.tashriyahBlockedBy !== bot.id) return;
  const persona = ensureBotPersona(bot);
  const step = game.minStep || MIN_STEP;
  const score = evaluateBotHandScore(game, bot);

  const waiting = game.getInRoundPlayers().filter(
    p => p.id !== bot.id && !p.settled && p.tashriyahStatus === 'waiting' && !game.tashriyahOffers[p.id]
  );

  // If bot Musharrih has a monster hand (Quads / high Trips) & is greedy/aggressive, sometimes skips offering to force Madaqish!
  for (const opp of waiting) {
    opp._negRounds = 0;
    opp._mushNegRounds = 0;
    const budget = game.getRemainingTashriyahBudget();
    if (budget < step) break;

    const grudge = bot.grudges?.[opp.id] || 0;
    if (score >= 0.86 && (persona.key === 'aggressive' || grudge >= 3) && !opp.isBot) {
      // Offer minimum step as a taunt, or standard calculated offer
      game.sendTashriyahOffer(bot.id, opp.id, step);
      continue;
    }

    let mult = persona.tashriyahGiveMult;
    if (score < 0.34) mult += 0.22; // Bluffing Musharrih offers attractive buyout!
    else if (score >= 0.75) mult -= 0.15;

    const offerAmt = Math.min(
      budget,
      roundToStep(Math.max(step, opp.currentBet * mult), step)
    );
    game.sendTashriyahOffer(bot.id, opp.id, offerAmt);
  }
}

/**
 * Proactive Bot Opponent Request: When a HUMAN is Musharrih and hasn't sent an offer yet,
 * impatient/proactive bots can send their own Tashriyah demand!
 */
export function maybeBotInitiateTashriyahRequest(game, bot) {
  if (game.phase !== 'TASHRIYAH' || !bot || !bot.isBot || bot.settled || bot.folded || bot.eliminated) return false;
  if (bot.id === game.musharrihId) return false;
  if (game.tashriyahBlocked) return false;
  if (game.tashriyahOffers[bot.id] || bot.tashriyahStatus !== 'waiting') return false;
  if (Math.random() > 0.35) return false;

  const persona = ensureBotPersona(bot);
  const step = game.minStep || MIN_STEP;
  const budget = game.getRemainingTashriyahBudget();
  if (budget < step) return false;

  const score = evaluateBotHandScore(game, bot);
  // Very strong hands prefer staying quiet hoping for Madaqish unless greedy
  if (score >= 0.80 && persona.key !== 'greedy') return false;

  const ask = Math.min(
    budget,
    roundToStep(Math.max(step, bot.currentBet * persona.tashriyahAskMult), step)
  );
  bot._negRounds = (bot._negRounds || 0) + 1;
  return game.sendTashriyahOffer(bot.id, bot.id, ask).ok;
}

/**
 * Smart Bot Power Card AI (Active in BOTH BETTING & TASHRIYAH!)
 * Uses ALL 6 card families (Spy, Shield, Sabotage, Double, Escape, Friends)
 * and prioritizes targeting grudge rivals or leading threats!
 */
export function maybeBotUsePowerCard(game, bot) {
  if (!game.settings?.enhancedMode || !bot || !bot.isBot || bot.eliminated || bot.folded) return false;
  if (bot.usedPowerCardThisRound || !Array.isArray(bot.powerCards) || bot.powerCards.length === 0) return false;
  if (game.phase !== 'BETTING' && game.phase !== 'TASHRIYAH') return false;

  const persona = ensureBotPersona(bot);
  if (Math.random() > persona.cardUseChance) return false;

  const step = game.minStep || MIN_STEP;
  const score = evaluateBotHandScore(game, bot);
  const activeOpponents = game.getInRoundPlayers().filter(p => p.id !== bot.id && !p.settled);
  const allTableOpponents = game.getActivePlayers().filter(p => p.id !== bot.id);
  if (allTableOpponents.length === 0) return false;

  const grudgeInfo = getTopGrudgeTarget(bot, activeOpponents.length ? activeOpponents : allTableOpponents);
  const musharrih = game.getMusharrih();

  for (const card of bot.powerCards) {
    // 1. SPY CARDS (التجسس: فضي / ذهبي / إيبك) — great early in Betting or Tashriyah!
    if (card.key === 'spy_silver') {
      if (score >= 0.25 && score <= 0.78 && activeOpponents.length > 0) {
        return game.usePowerCard(bot.id, card.uid).ok;
      }
    }
    if (card.key === 'spy_gold' || card.key === 'spy_epic') {
      const spyTarget =
        (musharrih && musharrih.id !== bot.id && !musharrih.folded ? musharrih : null) ||
        grudgeInfo?.target ||
        [...activeOpponents].sort((a, b) => b.currentBet - a.currentBet)[0];
      if (spyTarget && !bot.spiedIntel?.[spyTarget.id]) {
        return game.usePowerCard(bot.id, card.uid, spyTarget.id).ok;
      }
    }

    // 2. DOUBLE (الدبل 2X) — activate in Tashriyah when holding a strong hand (or bold bluffer/greedy)
    if (card.key === 'double_gold' && game.phase === 'TASHRIYAH') {
      if (score >= 0.62 || (persona.key === 'greedy' && score >= 0.50)) {
        return game.usePowerCard(bot.id, card.uid).ok;
      }
    }

    // 3. SHIELD / PROTECTION (الحماية: فضي / ذهبي / إيبك)
    if (card.type === 'shield' && game.phase === 'TASHRIYAH' && !bot.settled) {
      const highStakes = bot.currentBet >= step * 2;
      if (card.rarity === 'epic' && (highStakes || score < 0.65)) {
        return game.usePowerCard(bot.id, card.uid).ok;
      }
      if (highStakes && score < 0.70) {
        return game.usePowerCard(bot.id, card.uid).ok;
      }
    }

    // 4. ESCAPE (النجاة) — bail out with 100% refund when trapped in a high bet with a losing hand!
    if (card.key === 'escape_gold' && game.phase === 'TASHRIYAH' && !bot.settled) {
      if (score < 0.34 && bot.currentBet >= step * 2) {
        return game.usePowerCard(bot.id, card.uid).ok;
      }
    }

    // 5. SABOTAGE (التخريب: فضي / ذهبي / إيبك) — loves targeting grudge rivals or the Musharrih!
    if (card.key === 'sabotage_silver' && game.phase === 'TASHRIYAH' && bot.id !== game.musharrihId && !game.tashriyahBlocked) {
      const mGrudge = musharrih ? (bot.grudges?.[musharrih.id] || 0) : 0;
      if (score >= 0.58 || mGrudge >= 2) {
        return game.usePowerCard(bot.id, card.uid).ok;
      }
    }
    if ((card.key === 'sabotage_gold' || card.key === 'sabotage_epic') && game.phase === 'TASHRIYAH' && activeOpponents.length > 0) {
      const sabTarget =
        grudgeInfo?.target ||
        (musharrih && musharrih.id !== bot.id ? musharrih : null) ||
        [...activeOpponents].sort((a, b) => (b.balance + b.currentBet) - (a.balance + a.currentBet))[0];
      if (sabTarget && (sabTarget.currentBet >= step * 2 || (bot.grudges?.[sabTarget.id] || 0) >= 2)) {
        return game.usePowerCard(bot.id, card.uid, sabTarget.id).ok;
      }
    }

    // 6. FRIENDS (الأصدقاء +5,000) — gift to poorest non-rival player!
    if (card.key === 'friends_epic') {
      const nonRivals = allTableOpponents.filter(p => (bot.grudges?.[p.id] || 0) < 2);
      const pool = nonRivals.length > 0 ? nonRivals : allTableOpponents;
      const poorest = [...pool].sort((a, b) => a.balance - b.balance)[0];
      if (poorest) {
        return game.usePowerCard(bot.id, card.uid, poorest.id).ok;
      }
    }
  }

  return false;
}
