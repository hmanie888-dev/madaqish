/**
 * Madaqish Enhanced (مداقش مطوّر) - Power Cards System & Weighted Drop Tables
 */

export const MAX_POWER_CARDS = 3;

export const CARD_CATALOG = [
  // --- SPY (التجسس) ---
  {
    key: 'spy_silver',
    type: 'spy',
    rarity: 'silver',
    name: 'التجسس',
    icon: '🔍',
    needsTarget: false,
    isPublic: false,
    weight: 45,
    desc: 'يعرض لك نسبة فوزك المتوقعة لو داقشت الآن (خاص بك فقط)'
  },
  {
    key: 'spy_gold',
    type: 'spy',
    rarity: 'gold',
    name: 'التجسس',
    icon: '👁️',
    needsTarget: true,
    isPublic: false,
    weight: 30,
    desc: 'يكشف ورقتين من خصم تختاره (ويصل إشعار للخصم بالورقتين)'
  },
  {
    key: 'spy_epic',
    type: 'spy',
    rarity: 'epic',
    name: 'التجسس',
    icon: '🔮',
    needsTarget: true,
    isPublic: false,
    weight: 28,
    desc: 'يكشف أوراق خصم تختاره كاملة (ويصل إشعار للخصم)'
  },

  // --- PROTECTION (الحماية) ---
  {
    key: 'shield_silver',
    type: 'shield',
    rarity: 'silver',
    name: 'الحماية',
    icon: '🛡️',
    needsTarget: false,
    isPublic: true,
    weight: 35,
    desc: 'يرجّع لك 20% من رهانك عند الخسارة'
  },
  {
    key: 'shield_gold',
    type: 'shield',
    rarity: 'gold',
    name: 'الحماية',
    icon: '🛡️',
    needsTarget: false,
    isPublic: true,
    weight: 22,
    desc: 'يرجّع لك 50% من رهانك عند الخسارة'
  },
  {
    key: 'shield_epic',
    type: 'shield',
    rarity: 'epic',
    name: 'الحماية',
    icon: '⚡🛡️',
    needsTarget: false,
    isPublic: true,
    weight: 20,
    desc: 'يُحسب لك فوز وتعويض من البنك دون المساس بصندوق الفائز الحقيقي'
  },

  // --- SABOTAGE (التخريب) ---
  {
    key: 'sabotage_silver',
    type: 'sabotage',
    rarity: 'silver',
    name: 'التخريب',
    icon: '💣',
    needsTarget: false,
    isPublic: true,
    weight: 20,
    desc: 'يمنع المشرّه من تشريه أي لاعب في هذه الجولة'
  },
  {
    key: 'sabotage_gold',
    type: 'sabotage',
    rarity: 'gold',
    name: 'التخريب',
    icon: '💥',
    needsTarget: true,
    isPublic: true,
    weight: 20,
    desc: 'يخصم 50% من ربح خصم تختاره لو فاز بهذه الجولة'
  },
  {
    key: 'sabotage_epic',
    type: 'sabotage',
    rarity: 'epic',
    name: 'التخريب',
    icon: '🌪️',
    needsTarget: true,
    isPublic: true,
    weight: 22,
    desc: 'يطرد أي لاعب تختاره من المداقش ويسترجع رهانه كاملاً'
  },

  // --- DOUBLE (الدبل) ---
  {
    key: 'double_gold',
    type: 'double',
    rarity: 'gold',
    name: 'الدبل',
    icon: '✨×2',
    needsTarget: false,
    isPublic: true,
    weight: 14,
    desc: 'يضاعف ربحك (×2) بعد الفوز بالمداقش'
  },

  // --- ESCAPE (النجاة) ---
  {
    key: 'escape_gold',
    type: 'escape',
    rarity: 'gold',
    name: 'النجاة',
    icon: '🪂',
    needsTarget: false,
    isPublic: true,
    weight: 14,
    desc: 'انسحاب آمن من المداقش قبل الكشف واسترجاع 100% من رهانك'
  },

  // --- FRIENDS (الأصدقاء) ---
  {
    key: 'friends_epic',
    type: 'friends',
    rarity: 'epic',
    name: 'الأصدقاء',
    icon: '🤝💰',
    needsTarget: true,
    isPublic: true,
    weight: 30,
    desc: 'إهداء 5,000 من البنك لأي لاعب تختاره في الطاولة لدعمه'
  }
];

export const RARITY_LABELS = {
  silver: 'فضي',
  gold: 'ذهبي',
  epic: 'إيبك'
};

export function getCardDef(key) {
  const c = CARD_CATALOG.find(x => x.key === key);
  return c ? { ...c, img: `assets/cards/${c.key}.png` } : null;
}

export function getAllCardsWithImg() {
  return CARD_CATALOG.map(c => ({ ...c, img: `assets/cards/${c.key}.png` }));
}

export function rollWeightedCard(rarity, cardConfig = null, ownedKeys = null) {
  const excluded = ownedKeys instanceof Set ? ownedKeys : new Set(Array.isArray(ownedKeys) ? ownedKeys : []);

  const buildPool = (targetRarity) => CARD_CATALOG
    .map(c => {
      const cfg = cardConfig && cardConfig[c.key] ? cardConfig[c.key] : null;
      const enabled = cfg ? cfg.enabled !== false : true;
      const effRarity = (cfg && cfg.rarity) ? cfg.rarity : c.rarity;
      return { ...c, img: `assets/cards/${c.key}.png`, enabled, rarity: effRarity };
    })
    .filter(c => c.enabled && c.rarity === targetRarity && !excluded.has(c.key));

  // Strictly prevent duplicate cards! If all cards of target rarity are already owned, try lower rarity fallback without duplicates.
  let pool = buildPool(rarity);
  if (pool.length === 0 && rarity === 'epic') pool = buildPool('gold');
  if (pool.length === 0 && (rarity === 'epic' || rarity === 'gold')) pool = buildPool('silver');
  if (pool.length === 0) return null;

  const totalWeight = pool.reduce((sum, c) => sum + c.weight, 0);
  let r = Math.random() * totalWeight;
  for (const card of pool) {
    r -= card.weight;
    if (r <= 0) {
      return {
        uid: 'pc_' + Math.random().toString(36).slice(2, 9),
        ...card
      };
    }
  }
  const fallback = pool[0];
  return { uid: 'pc_' + Math.random().toString(36).slice(2, 9), ...fallback };
}
