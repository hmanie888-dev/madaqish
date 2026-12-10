/**
 * Madaqish (مداقش) - Network / Bot Layer
 * Supports single-round no-fold betting & back-and-forth Tashriyah negotiation.
 */

import { evaluateHand, MIN_STEP } from './engine.js';

export function decideBotBet(game, bot) {
  const step = game.minStep || MIN_STEP;
  const evalResult = evaluateHand(bot.hand);
  const strength = evalResult.category;
  const highest = game.highestBet;

  let maxWilling = step * 3;
  if (strength === 5) maxWilling = step * 25;
  else if (strength === 4) maxWilling = step * 15;
  else if (strength === 3) maxWilling = step * 9;
  else if (strength === 2) maxWilling = step * 5;
  else maxWilling = step * 2;

  const jitter = (Math.floor(Math.random() * 3) - 1) * step;
  maxWilling = Math.max(step, maxWilling + jitter);

  const minRaise = highest + step;

  // If bot cannot afford minRaise, it must either go All-in or fold
  if (bot.balance < minRaise) {
    if (bot.balance > 0 && (strength >= 2 || highest === 0)) {
      return { action: 'allIn' };
    }
    return { action: 'fold' };
  }

  // If minRaise is within willingness (or highest is 0 and bot starts the round)
  if (minRaise <= maxWilling || (highest === 0 && Math.random() > 0.2)) {
    const extraSteps = strength >= 4 && Math.random() > 0.45 ? 2 : 1;
    let bid = highest + extraSteps * step;
    if (bid > bot.balance) bid = minRaise;
    if (bid === bot.balance) return { action: 'allIn' };
    return { action: 'raise', amount: bid };
  }

  // Otherwise fold (cannot bet <= highestBet!)
  return { action: 'fold' };
}

/**
 * Bot opponent evaluates an offer from Musharrih.
 * Returns { accept: boolean, counterAmount?: number }
 */
export function decideBotTashriyahResponse(game, bot, offer) {
  const evalResult = evaluateHand(bot.hand);
  const strength = evalResult.category;
  const budget = game.getRemainingTashriyahBudget();

  // Desired threshold based on hand strength
  let minAccept = 1000;
  if (strength >= 4) minAccept = Math.max(2000, Math.floor((bot.currentBet * 0.8) / MIN_STEP) * MIN_STEP);
  else if (strength === 3) minAccept = 2000;
  else minAccept = 1000;

  if (offer.amount >= minAccept) {
    return { accept: true };
  }

  // Reject, and propose a counter-offer if within remaining budget
  const desiredCounter = Math.min(budget, Math.max(offer.amount + MIN_STEP, minAccept));
  if (desiredCounter >= MIN_STEP && desiredCounter <= budget && desiredCounter !== offer.amount) {
    return { accept: false, counterAmount: desiredCounter };
  }

  return { accept: false };
}

/**
 * Bot Musharrih evaluates a request/counter-offer from an opponent.
 * Returns { accept: boolean, counterAmount?: number }
 */
export function decideBotMusharrihResponse(game, botMusharrih, requestedAmount) {
  const budget = game.getRemainingTashriyahBudget();
  if (requestedAmount > budget) return { accept: false };

  const evalResult = evaluateHand(botMusharrih.hand);
  const strength = evalResult.category;

  const maxGive = Math.max(
    MIN_STEP,
    Math.floor((budget * (strength >= 4 ? 0.45 : 0.7)) / MIN_STEP) * MIN_STEP
  );

  if (requestedAmount <= maxGive) {
    return { accept: true };
  }

  // Counter with a lower amount if possible
  const counter = Math.min(budget, Math.max(MIN_STEP, maxGive));
  if (counter < requestedAmount && counter >= MIN_STEP) {
    return { accept: false, counterAmount: counter };
  }

  return { accept: false };
}

export function runBotMusharrihInitialOffers(game, bot) {
  const waiting = game.getInRoundPlayers().filter(
    p => p.id !== bot.id && !p.settled && p.tashriyahStatus === 'waiting' && !game.tashriyahOffers[p.id]
  );

  for (const opp of waiting) {
    const budget = game.getRemainingTashriyahBudget();
    if (budget >= MIN_STEP) {
      const offerAmt = Math.min(
        budget,
        Math.max(MIN_STEP, Math.floor((opp.currentBet * 0.5) / MIN_STEP) * MIN_STEP || MIN_STEP)
      );
      game.sendTashriyahOffer(bot.id, opp.id, offerAmt);
    }
  }
}


/**
 * Smart Bot Power Card Usage in Enhanced Mode
 * Returns true if the bot activated a power card.
 */
export function maybeBotUsePowerCard(game, bot) {
  if (!game.settings?.enhancedMode || !bot || bot.eliminated || bot.folded) return false;
  if (bot.usedPowerCardThisRound || !Array.isArray(bot.powerCards) || bot.powerCards.length === 0) return false;
  if (game.phase !== 'TASHRIYAH') return false;
  if (Math.random() > 0.45) return false;

  const strength = evaluateHand(bot.hand).category;
  const opponents = game.getInRoundPlayers().filter(p => p.id !== bot.id && !p.settled);
  if (opponents.length === 0) return false;

  for (const card of bot.powerCards) {
    if (card.key === 'double_gold' && strength >= 3) {
      return game.usePowerCard(bot.id, card.uid).ok;
    }
    if (card.type === 'shield' && bot.currentBet >= (game.minStep || MIN_STEP) * 2) {
      return game.usePowerCard(bot.id, card.uid).ok;
    }
    if (card.key === 'escape_gold' && strength === 1 && bot.currentBet >= (game.minStep || MIN_STEP) * 3) {
      return game.usePowerCard(bot.id, card.uid).ok;
    }
    if (card.key === 'sabotage_silver' && bot.id !== game.musharrihId) {
      return game.usePowerCard(bot.id, card.uid).ok;
    }
    if (card.key === 'sabotage_gold' || card.key === 'sabotage_epic') {
      const topTarget = [...opponents].sort((a, b) => b.currentBet - a.currentBet)[0];
      if (topTarget) return game.usePowerCard(bot.id, card.uid, topTarget.id).ok;
    }
    if (card.key === 'friends_epic') {
      const poorest = [...opponents].sort((a, b) => a.balance - b.balance)[0];
      if (poorest) return game.usePowerCard(bot.id, card.uid, poorest.id).ok;
    }
  }
  return false;
}
