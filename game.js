(() => {
  'use strict';

  /* =====================================================================
     1. EXTERNAL CONTENDER DATA (loaded from contenders.js)
     ===================================================================== */
  const SVG_INNER = window.SVG_INNER || {};
  const RAW_CONTENDERS = window.RAW_CONTENDERS || [];

  if (!RAW_CONTENDERS.length) {
    document.body.innerHTML = '<div style="max-width:520px;margin:48px auto;padding:20px;background:#FFFDF9;border:2px solid #181715;border-radius:10px;font-family:sans-serif;box-shadow:4px 4px 0 #181715;"><h2 style="margin-top:0;">Ready for GitHub (needs contenders.js)</h2><p>Make sure <code>contenders.js</code> is uploaded into the exact same GitHub folder as <code>index.html</code> and <code>game.js</code>, then refresh your live site!</p></div>';
    return;
  }

  function getContenderSVG(key) {
    const inner = SVG_INNER[key] || SVG_INNER.cheetah;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${inner}</svg>`;
  }

  const svgImageCache = {};
  function preloadSVGs() {
    Object.keys(SVG_INNER).forEach((key) => {
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(getContenderSVG(key));
      img.onload = () => {
        if (state.phase === 'setup') drawTrack();
      };
      svgImageCache[key] = img;
    });
  }

  const CONTENDERS = RAW_CONTENDERS.map((c) => ({
    ...c,
    icon: c.id,
    v: c.kmh / 3.6,
    minIssue: c.minIssue || 1
  }));

  /* =====================================================================
     2. STORAGE, DATE HELPERS & ZERO-OVERLAP SEQUENTIAL DAILY SCHEDULER
     ===================================================================== */
  const EPOCH_UTC = Date.UTC(2026, 11, 1); // Dec 1, 2026 = Issue #1
  const STORAGE_KEY = 'tie_it_up_v2';

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return {
      unit: 'kmh',
      sound: true,
      daily: {},
      stats: { played: 0, streak: 0, bestStreak: 0, bestScore: 0, avgScore: 0 }
    };
  }

  let store = loadStore();

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (e) {}
  }

  function formatDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getTodayKey() {
    return formatDateKey(new Date());
  }

  function dateKeyToIssue(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const utc = Date.UTC(y, m - 1, d);
    return Math.floor((utc - EPOCH_UTC) / 86400000) + 1;
  }

  function issueToDateKey(issueNum) {
    const dt = new Date(EPOCH_UTC + (issueNum - 1) * 86400000);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatIssueShort(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    return `#${dateKeyToIssue(dateKey)} · ${months[m - 1]} ${d}`;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Precompute all valid constant-speed pairs (speed ratio between 1.18 and 3.80)
  const ALL_VALID_PAIRS = [];
  for (let i = 0; i < CONTENDERS.length; i++) {
    for (let j = i + 1; j < CONTENDERS.length; j++) {
      const a = CONTENDERS[i];
      const b = CONTENDERS[j];
      const hi = Math.max(a.v, b.v);
      const lo = Math.min(a.v, b.v);
      const ratio = hi / lo;
      if (ratio >= 1.18 && ratio <= 3.80) {
        ALL_VALID_PAIRS.push({
          pairKey: `${a.id}|${b.id}`,
          a,
          b,
          ratio,
          maxTier: Math.max(a.tier, b.tier),
          minTier: Math.min(a.tier, b.tier),
          crossCat: a.cat !== b.cat,
          minIssue: Math.max(a.minIssue, b.minIssue)
        });
      }
    }
  }

  function trackLenForPair(a, b) {
    const hi = Math.max(a.v, b.v);
    if (hi < 5) return 50;
    if (hi < 35) return 100;
    if (hi < 100) return 200;
    if (hi < 200) return 500;
    if (hi < 500) return 1000;
    return 2000;
  }

  function buildComparisonFact(a, b) {
    const fast = a.v >= b.v ? a : b;
    const slow = a.v >= b.v ? b : a;
    const mult = (fast.v / slow.v).toFixed(1);
    const fStr = fast.kmh < 10 ? fast.kmh.toFixed(1) : Math.round(fast.kmh);
    const sStr = slow.kmh < 10 ? slow.kmh.toFixed(1) : Math.round(slow.kmh);
    return `${fast.name} (~${fStr} km/h) is ${mult}× faster than ${slow.name} (~${sStr} km/h). ${fast.fact}`;
  }

  // Build Round 5 (Catch-Up Finish): Constant speed, locked starts, draggable finish line
  function buildCatchUpRound(pair, flip, randVal) {
    const lane1 = flip ? { ...pair.b } : { ...pair.a };
    const lane2 = flip ? { ...pair.a } : { ...pair.b };
    const vFast = Math.max(lane1.v, lane2.v);
    const vSlow = Math.min(lane1.v, lane2.v);
    const fasterLane = lane1.v >= lane2.v ? 1 : 2;
    const trackLen = trackLenForPair(lane1, lane2);

    // Spread the ideal catch-up distance across 36%..82% of the track so Round 5 is never predictable
    const tRand = typeof randVal === 'number' ? randVal : Math.random();
    const targetIdeal = trackLen * (0.36 + tRand * 0.46);
    const rawHead = targetIdeal * (vFast - vSlow) / vFast;
    const step = trackLen >= 500 ? 25 : (trackLen >= 200 ? 10 : 5);
    const minHead = Math.max(step, Math.round((trackLen * 0.10) / step) * step);
    const maxHead = Math.round((trackLen * 0.52) / step) * step;
    let headStart = Math.round(rawHead / step) * step;
    headStart = Math.max(minHead, Math.min(maxHead, headStart));
    let idealFinish = headStart * vFast / (vFast - vSlow);

    // Keep idealFinish strictly inside [34%, 82%] so leaving the finish at 100% never awards free points
    if (idealFinish > trackLen * 0.82) {
      headStart = Math.max(step, Math.floor((trackLen * 0.80 * (vFast - vSlow) / vFast) / step) * step);
      idealFinish = headStart * vFast / (vFast - vSlow);
    } else if (idealFinish < trackLen * 0.34) {
      headStart = Math.min(maxHead, Math.ceil((trackLen * 0.40 * (vFast - vSlow) / vFast) / step) * step);
      idealFinish = headStart * vFast / (vFast - vSlow);
    }

    const start1 = fasterLane === 1 ? 0 : headStart;
    const start2 = fasterLane === 2 ? 0 : headStart;

    return {
      type: 'catchup',
      id: pair.pairKey,
      trackLen,
      lane1,
      lane2,
      fasterLane,
      slowerLane: fasterLane === 1 ? 2 : 1,
      headStart,
      start1,
      start2,
      idealFinish,
      fact: buildComparisonFact(lane1, lane2)
    };
  }

  // Sequential Global Daily Schedule Cache (Issue #1 -> dayNum, zero overlapping duels)
  const dailyScheduleCache = {};
  const globalUsedPairs = new Set();
  const lastUsedDay = {};
  let maxScheduledDay = 0;

  function getDailyMatchups(dayNum) {
    const targetDay = Math.max(1, dayNum);
    if (dailyScheduleCache[targetDay]) return dailyScheduleCache[targetDay];

    for (let d = maxScheduledDay + 1; d <= targetDay; d++) {
      const rng = mulberry32(0x1337BEEF + d * 104729);
      const dayUsedIds = new Set();

      // 5 curated pacing slots (R1–R4 Head Start, R5 Catch-Up Finish)
      const slotPredicates = [
        (p) => p.maxTier <= 2 && p.ratio >= 1.35 && p.ratio <= 3.0,  // R1: Warm-Up
        (p) => p.crossCat && p.minTier >= 2 && p.maxTier <= 3,       // R2: Wildcard Clash
        (p) => p.maxTier >= 3 && p.minTier >= 2,                     // R3: High-Speed Showdown
        (p) => p.ratio <= 1.80,                                      // R4: Close-Call Curveball
        (p) => p.ratio >= 1.35 && p.ratio <= 2.65                    // R5: Catch-Up Finish
      ];

      const pickedRounds = [];

      for (let slot = 0; slot < 5; slot++) {
        const pred = slotPredicates[slot];
        let chosen = null;

        for (const cooldown of [7, 5, 3, 1, 0]) {
          const candidates = ALL_VALID_PAIRS.filter((p) => {
            if (p.minIssue > d) return false;
            if (globalUsedPairs.has(p.pairKey)) return false;
            if (dayUsedIds.has(p.a.id) || dayUsedIds.has(p.b.id)) return false;
            if (cooldown > 0) {
              const la = lastUsedDay[p.a.id] || -999;
              const lb = lastUsedDay[p.b.id] || -999;
              if (d - la < cooldown || d - lb < cooldown) return false;
            }
            return pred(p);
          });
          if (candidates.length > 0) {
            chosen = candidates[Math.floor(rng() * candidates.length)];
            break;
          }
        }

        if (!chosen) {
          const fallback = ALL_VALID_PAIRS.filter(
            (p) => p.minIssue <= d && !globalUsedPairs.has(p.pairKey) && !dayUsedIds.has(p.a.id) && !dayUsedIds.has(p.b.id)
          );
          if (fallback.length > 0) {
            chosen = fallback[Math.floor(rng() * fallback.length)];
          } else {
            globalUsedPairs.clear();
            const fresh = ALL_VALID_PAIRS.filter((p) => p.minIssue <= d && !dayUsedIds.has(p.a.id) && !dayUsedIds.has(p.b.id));
            chosen = fresh[Math.floor(rng() * fresh.length)];
          }
        }

        globalUsedPairs.add(chosen.pairKey);
        dayUsedIds.add(chosen.a.id);
        dayUsedIds.add(chosen.b.id);
        lastUsedDay[chosen.a.id] = d;
        lastUsedDay[chosen.b.id] = d;

        const flip = rng() < 0.5;
        if (slot < 4) {
          pickedRounds.push({
            type: 'headstart',
            id: chosen.pairKey,
            trackLen: trackLenForPair(chosen.a, chosen.b),
            lane1: flip ? { ...chosen.b } : { ...chosen.a },
            lane2: flip ? { ...chosen.a } : { ...chosen.b },
            fact: buildComparisonFact(chosen.a, chosen.b)
          });
        } else {
          pickedRounds.push(buildCatchUpRound(chosen, flip, rng()));
        }
      }

      dailyScheduleCache[d] = pickedRounds;
      maxScheduledDay = d;
    }

    return dailyScheduleCache[targetDay];
  }

  let practiceQueue = [];
  function getPracticeSet() {
    const rounds = [];
    const usedIds = new Set();
    for (let i = 0; i < 5; i++) {
      if (practiceQueue.length < 15) {
        practiceQueue = ALL_VALID_PAIRS.slice().sort(() => Math.random() - 0.5);
      }
      const idx = practiceQueue.findIndex((p) => {
        if (usedIds.has(p.a.id) || usedIds.has(p.b.id)) return false;
        if (i === 4 && (p.ratio < 1.35 || p.ratio > 2.65)) return false;
        return true;
      });
      const chosen = idx >= 0 ? practiceQueue.splice(idx, 1)[0] : practiceQueue.pop();
      usedIds.add(chosen.a.id);
      usedIds.add(chosen.b.id);
      const flip = Math.random() < 0.5;
      if (i < 4) {
        rounds.push({
          type: 'headstart',
          id: chosen.pairKey,
          trackLen: trackLenForPair(chosen.a, chosen.b),
          lane1: flip ? { ...chosen.b } : { ...chosen.a },
          lane2: flip ? { ...chosen.a } : { ...chosen.b },
          fact: buildComparisonFact(chosen.a, chosen.b)
        });
      } else {
        rounds.push(buildCatchUpRound(chosen, flip, Math.random()));
      }
    }
    return rounds;
  }

  /* =====================================================================
     3. WEB AUDIO API SYNTHESIZED SFX (Tactile Editorial Chimes)
     ===================================================================== */
  let audioCtx = null;
  let lastTickMs = 0;

  function ensureAudio() {
    if (!store.sound) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function playTick(pitch = 660) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - lastTickMs < 28) return;
    lastTickMs = nowMs;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.52, now + 0.025);
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.026);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.03);
  }

  function playBump() {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(65, now + 0.09);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  function playPistol() {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    const bufSize = Math.floor(ctx.sampleRate * 0.16);
    const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.03));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1150;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.28, now);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
  }

  function playShutter() {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    [0, 0.05].forEach((d, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(idx === 0 ? 1250 : 840, now + d);
      gain.gain.setValueAtTime(0.07, now + d);
      gain.gain.exponentialRampToValueAtTime(0.001, now + d + 0.032);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + d);
      osc.stop(now + d + 0.036);
    });
  }

  function playTierChord(score) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    let notes;
    if (score >= 96) {
      notes = [523.25, 659.25, 783.99, 1046.5]; // Bright Gold C-major arpeggio
    } else if (score >= 88) {
      notes = [440, 554.37, 659.25];            // Crisp Purple A-major triad
    } else if (score >= 75) {
      notes = [392, 493.88];                    // Sharp G-B chime
    } else if (score >= 60) {
      notes = [329.63];                         // Clean Blue note
    } else {
      notes = [185];                            // Neutral stamp thump
    }
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = score >= 75 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);
      if (score < 60) osc.frequency.exponentialRampToValueAtTime(95, start + 0.14);
      gain.gain.setValueAtTime(score >= 88 ? 0.13 : 0.11, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + (score >= 96 ? 0.28 : 0.18));
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.30);
    });
  }

  /* =====================================================================
     4. DOM ELEMENTS & GAME STATE
     ===================================================================== */
  const el = {
    issueBadge: document.getElementById('issueBadge'),
    roundPips: document.getElementById('roundPips'),
    btnArchive: document.getElementById('btnArchive'),
    btnStats: document.getElementById('btnStats'),
    btnUnit: document.getElementById('btnUnit'),
    btnSound: document.getElementById('btnSound'),
    btnTheme: document.getElementById('btnTheme'),
    btnHelp: document.getElementById('btnHelp'),
    metaThemeColor: document.getElementById('metaThemeColor'),
    gameArea: document.getElementById('gameArea'),
    instructionText: document.getElementById('instructionText'),
    roundTag: document.getElementById('roundTag'),
    cardLane1: document.getElementById('cardLane1'),
    cardLane2: document.getElementById('cardLane2'),
    svgLane1: document.getElementById('svgLane1'),
    svgLane2: document.getElementById('svgLane2'),
    posLane1: document.getElementById('posLane1'),
    posLane2: document.getElementById('posLane2'),
    nameLane1: document.getElementById('nameLane1'),
    nameLane2: document.getElementById('nameLane2'),
    subLane1: document.getElementById('subLane1'),
    subLane2: document.getElementById('subLane2'),
    limitPill: document.getElementById('limitPill'),
    trackCanvas: document.getElementById('trackCanvas'),
    tierStrip: document.getElementById('tierStrip'),
    legGold: document.getElementById('legGold'),
    legPurple: document.getElementById('legPurple'),
    legRed: document.getElementById('legRed'),
    legBlue: document.getElementById('legBlue'),
    legMiss: document.getElementById('legMiss'),
    tierNextPill: document.getElementById('tierNextPill'),
    controlBar: document.getElementById('controlBar'),
    laneToggleGroup: document.getElementById('laneToggleGroup'),
    btnSelectL1: document.getElementById('btnSelectL1'),
    btnSelectL2: document.getElementById('btnSelectL2'),
    finishTargetPill: document.getElementById('finishTargetPill'),
    btnStepM10: document.getElementById('btnStepM10'),
    btnStepM1: document.getElementById('btnStepM1'),
    btnStepP1: document.getElementById('btnStepP1'),
    btnStepP10: document.getElementById('btnStepP10'),
    btnReset: document.getElementById('btnReset'),
    btnRace: document.getElementById('btnRace'),
    revealPanel: document.getElementById('revealPanel'),
    stripTitleLabel: document.getElementById('stripTitleLabel'),
    stripClockLabel: document.getElementById('stripClockLabel'),
    photoCanvas: document.getElementById('photoCanvas'),
    stampBadge: document.getElementById('stampBadge'),
    stampScore: document.getElementById('stampScore'),
    stampVerdict: document.getElementById('stampVerdict'),
    slipHeadline: document.getElementById('slipHeadline'),
    slipMargin: document.getElementById('slipMargin'),
    slipNextTier: document.getElementById('slipNextTier'),
    statName1: document.getElementById('statName1'),
    statName2: document.getElementById('statName2'),
    statSpeed1: document.getElementById('statSpeed1'),
    statSpeed2: document.getElementById('statSpeed2'),
    statTime1: document.getElementById('statTime1'),
    statTime2: document.getElementById('statTime2'),
    funFact: document.getElementById('funFact'),
    btnReplay: document.getElementById('btnReplay'),
    btnNext: document.getElementById('btnNext'),
    finalPanel: document.getElementById('finalPanel'),
    finalIssue: document.getElementById('finalIssue'),
    finalScore: document.getElementById('finalScore'),
    finalRank: document.getElementById('finalRank'),
    statPlayed: document.getElementById('statPlayed'),
    statStreak: document.getElementById('statStreak'),
    statBest: document.getElementById('statBest'),
    summaryList: document.getElementById('summaryList'),
    btnCopyShare: document.getElementById('btnCopyShare'),
    btnPlayArchive: document.getElementById('btnPlayArchive'),
    btnPlayPractice: document.getElementById('btnPlayPractice'),
    modalArchive: document.getElementById('modalArchive'),
    btnCalPrev: document.getElementById('btnCalPrev'),
    btnCalNext: document.getElementById('btnCalNext'),
    calMonthLabel: document.getElementById('calMonthLabel'),
    calGrid: document.getElementById('calGrid'),
    btnArchiveToPractice: document.getElementById('btnArchiveToPractice'),
    modalStats: document.getElementById('modalStats'),
    mStatPlayed: document.getElementById('mStatPlayed'),
    mStatStreak: document.getElementById('mStatStreak'),
    mStatBestStreak: document.getElementById('mStatBestStreak'),
    mStatAvg: document.getElementById('mStatAvg'),
    mStatBest: document.getElementById('mStatBest'),
    statsDistWrap: document.getElementById('statsDistWrap'),
    modalHelp: document.getElementById('modalHelp'),
    toast: document.getElementById('toast'),
    replayBanner: document.getElementById('replayBanner'),
    replayBannerText: document.getElementById('replayBannerText'),
    btnReplayToCard: document.getElementById('btnReplayToCard'),
    btnReplayPlayOwn: document.getElementById('btnReplayPlayOwn'),
    btnSlipBackToCard: document.getElementById('btnSlipBackToCard'),
    sharedRunBadge: document.getElementById('sharedRunBadge'),
    streakBar: document.getElementById('streakBar'),
    sharedCompareBar: document.getElementById('sharedCompareBar'),
    finalActionsNormal: document.getElementById('finalActionsNormal'),
    finalActionsShared: document.getElementById('finalActionsShared'),
    btnSharedPlayOwn: document.getElementById('btnSharedPlayOwn'),
    btnWatchReplay: document.getElementById('btnWatchReplay'),
    btnCopySharedLink: document.getElementById('btnCopySharedLink'),
    replaySpoilerNote: document.getElementById('replaySpoilerNote'),
    spoilerShield: document.getElementById('spoilerShield'),
    btnComparePending: document.getElementById('btnComparePending')
  };

  const state = {
    mode: 'daily',
    dateKey: getTodayKey(),
    rounds: [],
    roundIdx: 0,
    results: [],
    phase: 'setup', // 'setup' | 'countdown' | 'racing' | 'reveal' | 'final'
    activeTarget: 'lane1',
    start1: 0,
    start2: 0,
    pos1: 0,
    pos2: 0,
    finishDist: 100,
    dragging: null,
    lastTickStep: null,
    rafId: null,
    countdownText: '',
    shutterAlpha: 0,
    laserAlpha: 0,
    limitPulse: 0,
    limitTimer: null,
    toastTimer: null,
    calYear: 2026,
    calMonth: 11,
    raceToken: 0,
    shared: null
  };

  function getTierMeta(score) {
    if (score >= 96) return { key: 'gold',   cls: 'tier-gold',   fill: '#F7CA44', ink: '#181715', label: 'DEAD HEAT!', emoji: score === 100 ? '🎯' : '🟨' };
    if (score >= 88) return { key: 'purple', cls: 'tier-purple', fill: '#9333EA', ink: '#FFFDF9', label: 'PHOTO FINISH', emoji: '🟪' };
    if (score >= 75) return { key: 'red',    cls: 'tier-red',    fill: '#DC2626', ink: '#FFFDF9', label: 'SHARP',        emoji: '🟥' };
    if (score >= 60) return { key: 'blue',   cls: 'tier-blue',   fill: '#2563EB', ink: '#FFFDF9', label: 'CLOSE',        emoji: '🟦' };
    return                 { key: 'miss',   cls: 'tier-miss',   fill: '#57534E', ink: '#FFFDF9', label: 'WAY OFF',      emoji: '⬛' };
  }

  function trackEvent(eventName, params = {}) {
    if (typeof window.gtag !== 'function') return;
    try {
      window.gtag('event', eventName, params);
    } catch (e) {}
  }

  function getAnalyticsMode() {
    if (state.mode === 'practice') return 'practice';
    return state.dateKey === getTodayKey() ? 'daily' : 'archive';
  }

  function getRankLabel(total) {
    if (total >= 475) return 'OLYMPIC PHOTO JUDGE';
    if (total >= 435) return 'CHIEF STEWARD';
    if (total >= 375) return 'TRACK VETERAN';
    if (total >= 290) return 'PACER';
    return 'ROOKIE TIMER';
  }

  const THEME_ICONS = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
  };

  function getResolvedTheme() {
    if (store.theme === 'dark' || store.theme === 'light') return store.theme;
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }

  function isDarkMode() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function applyTheme(redrawCanvases = true) {
    const theme = getResolvedTheme();
    document.documentElement.setAttribute('data-theme', theme);
    if (el.metaThemeColor) {
      el.metaThemeColor.setAttribute('content', theme === 'dark' ? '#141311' : '#F4EFE6');
    }
    if (el.btnTheme) {
      const dark = theme === 'dark';
      el.btnTheme.innerHTML = dark ? THEME_ICONS.sun : THEME_ICONS.moon;
      el.btnTheme.title = dark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
      el.btnTheme.setAttribute('aria-label', dark ? 'Switch to Light Mode' : 'Switch to Dark Mode');
      el.btnTheme.setAttribute('aria-pressed', String(dark));
    }
    if (redrawCanvases && state.rounds.length) {
      resizeAllCanvases(true);
    }
  }

  function formatSpeed(vMs) {
    if (store.unit === 'mph') {
      const mph = vMs * 2.23694;
      return mph < 10 ? `${mph.toFixed(1)} mph` : `${Math.round(mph)} mph`;
    }
    const kmh = vMs * 3.6;
    return kmh < 10 ? `${kmh.toFixed(1)} km/h` : `${Math.round(kmh)} km/h`;
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2100);
  }

  function showLimitWarning() {
    playBump();
    state.limitPulse = 1;
    el.limitPill.classList.add('show');
    clearTimeout(state.limitTimer);
    state.limitTimer = setTimeout(() => el.limitPill.classList.remove('show'), 1800);
    drawTrack();
  }

  /* =====================================================================
     5. SESSION LOADING & ROUND SETUP
     ===================================================================== */
  function loadDaily(dateKey) {
    if (state.shared && state.shared.active && window.TieItUpShare) {
      window.TieItUpShare.exitSharedMode(true);
    }
    cancelAnimationFrame(state.rafId);
    state.raceToken++;
    state.mode = 'daily';
    state.dateKey = dateKey;
    state.rounds = getDailyMatchups(dateKeyToIssue(dateKey));
    const saved = store.daily[dateKey];
    if (saved && saved.completed) {
      state.results = saved.results || [];
      state.roundIdx = 4;
      showFinalScreen();
    } else if (saved && Array.isArray(saved.results) && saved.results.length > 0) {
      state.results = saved.results;
      state.roundIdx = Math.min(saved.results.length, 4);
      setupRound(state.roundIdx);
    } else {
      state.results = [];
      state.roundIdx = 0;
      setupRound(0);
    }
    updateHeaderUI();
  }

  function startPractice() {
    if (state.shared && state.shared.active && window.TieItUpShare) {
      window.TieItUpShare.exitSharedMode(true);
    }
    cancelAnimationFrame(state.rafId);
    state.raceToken++;
    state.mode = 'practice';
    state.rounds = getPracticeSet();
    state.results = [];
    state.roundIdx = 0;
    setupRound(0);
    updateHeaderUI();
  }

  function startCustomPractice(customRounds) {
    if (state.shared && state.shared.active && window.TieItUpShare) {
      window.TieItUpShare.exitSharedMode(true);
    }
    cancelAnimationFrame(state.rafId);
    state.raceToken++;
    state.mode = 'practice';
    state.rounds = customRounds.map((r) => ({
      ...r,
      lane1: { ...r.lane1 },
      lane2: { ...r.lane2 }
    }));
    state.results = [];
    state.roundIdx = 0;
    setupRound(0);
    updateHeaderUI();
  }

  function setupRound(idx) {
    cancelAnimationFrame(state.rafId);
    state.roundIdx = idx;
    state.phase = 'setup';
    state.dragging = null;
    state.countdownText = '';
    state.shutterAlpha = 0;
    state.laserAlpha = 0;
    state.limitPulse = 0;

    const r = state.rounds[idx];
    if (r.type === 'catchup') {
      state.start1 = r.start1;
      state.start2 = r.start2;
      state.pos1 = r.start1;
      state.pos2 = r.start2;
      state.finishDist = r.trackLen; // Neutral far-right start; player must drag finish left
      state.activeTarget = 'finish';
    } else {
      state.start1 = 0;
      state.start2 = 0;
      state.pos1 = 0;
      state.pos2 = 0;
      state.finishDist = r.trackLen;
      state.activeTarget = 'lane1';
    }

    el.gameArea.style.display = 'block';
    el.finalPanel.classList.remove('show');
    el.revealPanel.classList.remove('show');
    el.tierStrip.classList.remove('show');
    el.controlBar.style.display = 'flex';
    el.btnRace.disabled = false;

    if (r.type === 'catchup') {
      el.instructionText.textContent = 'FINAL ROUND: Starts are locked. Drag the finish line left to where they tie.';
      el.roundTag.textContent = 'FINAL ROUND · 5 / 5';
      el.roundTag.classList.add('final');
      el.laneToggleGroup.style.display = 'none';
      el.finishTargetPill.style.display = 'inline-block';
    } else {
      el.instructionText.textContent = 'Drag the slower contender forward so both tie at the finish line.';
      el.roundTag.textContent = `ROUND ${idx + 1} / 5`;
      el.roundTag.classList.remove('final');
      el.laneToggleGroup.style.display = 'inline-flex';
      el.finishTargetPill.style.display = 'none';
    }

    el.svgLane1.innerHTML = getContenderSVG(r.lane1.icon);
    el.svgLane2.innerHTML = getContenderSVG(r.lane2.icon);
    el.nameLane1.textContent = r.lane1.name;
    el.nameLane2.textContent = r.lane2.name;
    el.subLane1.textContent = r.lane1.sub;
    el.subLane2.textContent = r.lane2.sub;

    updateSelectionUI();
    updateHeaderUI();
    resizeAllCanvases(true);
  }

  function updateHeaderUI() {
    const isShared = Boolean(state.shared && state.shared.active);
    if (isShared) {
      el.issueBadge.textContent = state.shared.mode === 'daily'
        ? `SHARED · ${formatIssueShort(state.shared.dateKey)}`
        : 'SHARED · PRACTICE';
    } else {
      el.issueBadge.textContent = state.mode === 'daily' ? formatIssueShort(state.dateKey) : 'PRACTICE MODE';
    }
    el.btnUnit.textContent = store.unit === 'mph' ? 'mph' : 'km/h';
    el.btnSound.textContent = store.sound ? 'SFX: ON' : 'SFX: OFF';

    const isSpoilerLocked = Boolean(isShared && state.shared.spoilerHidden);

    el.roundPips.innerHTML = '';
    for (let i = 0; i < 5; i++) {
      const pip = document.createElement('div');
      pip.className = 'pip';
      if (isSpoilerLocked) {
        pip.textContent = String(i + 1);
      } else {
        const res = state.results[i];
        if (res) {
          pip.textContent = res.score;
          pip.classList.add(getTierMeta(res.score).cls);
        } else {
          pip.textContent = String(i + 1);
          if (i === state.roundIdx && state.phase !== 'final') pip.classList.add('current');
        }
        if (isShared && window.TieItUpShare) {
          pip.classList.add('replay-clickable');
          pip.title = `Replay Round ${i + 1}`;
          if (state.phase !== 'final' && i === state.roundIdx) {
            pip.classList.add('replay-active');
          }
          pip.addEventListener('click', () => window.TieItUpShare.playReplayRound(i));
        }
      }
      el.roundPips.appendChild(pip);
    }
  }

  function updateSelectionUI() {
    const r = state.rounds[state.roundIdx];
    if (!r) return;

    if (r.type === 'catchup') {
      el.posLane1.textContent = `LOCKED · ${state.start1 > 0 ? '+' : ''}${Math.round(state.start1)} m`;
      el.posLane2.textContent = `LOCKED · ${state.start2 > 0 ? '+' : ''}${Math.round(state.start2)} m`;
      el.posLane1.classList.add('locked');
      el.posLane2.classList.add('locked');
      el.cardLane1.classList.remove('active-target');
      el.cardLane2.classList.remove('active-target');
      el.finishTargetPill.textContent = `FINISH LINE · ${Math.round(state.finishDist)}m`;
    } else {
      el.posLane1.textContent = state.start1 > 0 ? `+${Math.round(state.start1)} m` : '0 m';
      el.posLane2.textContent = state.start2 > 0 ? `+${Math.round(state.start2)} m` : '0 m';
      el.posLane1.classList.remove('locked');
      el.posLane2.classList.remove('locked');
      el.cardLane1.classList.toggle('active-target', state.activeTarget === 'lane1');
      el.cardLane2.classList.toggle('active-target', state.activeTarget === 'lane2');
      el.btnSelectL1.className = 'lane-toggle-btn' + (state.activeTarget === 'lane1' ? ' active-l1' : '');
      el.btnSelectL2.className = 'lane-toggle-btn' + (state.activeTarget === 'lane2' ? ' active-l2' : '');
    }
  }

  /* =====================================================================
     6. POSITION CLAMPING & 50% FAIR-START LIMIT
     ===================================================================== */
  function setPosition(target, rawMeters, fromDrag) {
    const r = state.rounds[state.roundIdx];
    if (!r || state.phase !== 'setup') return;

    if (r.type === 'catchup') {
      const minD = Math.min(r.trackLen - 2, Math.round(r.headStart + r.trackLen * 0.05));
      const maxD = r.trackLen;
      const next = Math.max(minD, Math.min(maxD, Math.round(rawMeters)));
      if (next !== state.finishDist) {
        state.finishDist = next;
        if (fromDrag && state.lastTickStep !== next) {
          playTick(560);
          state.lastTickStep = next;
        }
      }
      updateSelectionUI();
      drawTrack();
      return;
    }

    const maxPos = Math.round(r.trackLen * 0.94);
    const halfPos = Math.floor(r.trackLen * 0.5);
    let next = Math.max(0, Math.min(maxPos, Math.round(rawMeters)));

    if (target === 'lane1') {
      if (state.start2 > halfPos && next > halfPos) {
        next = halfPos;
        showLimitWarning();
      }
      if (next !== state.start1) {
        state.start1 = next;
        state.pos1 = next;
        if (fromDrag && state.lastTickStep !== next) {
          playTick(640);
          state.lastTickStep = next;
        }
      }
    } else if (target === 'lane2') {
      if (state.start1 > halfPos && next > halfPos) {
        next = halfPos;
        showLimitWarning();
      }
      if (next !== state.start2) {
        state.start2 = next;
        state.pos2 = next;
        if (fromDrag && state.lastTickStep !== next) {
          playTick(720);
          state.lastTickStep = next;
        }
      }
    }

    updateSelectionUI();
    drawTrack();
  }

  /* =====================================================================
     7. CANVAS METRICS & FLAT ON-TRACK RARITY ZONES RENDERER
     ===================================================================== */
  function getTrackMetrics() {
    const rect = el.trackCanvas.getBoundingClientRect();
    const w = rect.width || 760;
    const h = rect.height || 270;
    const padL = 44;
    const padR = 34;
    const trackW = Math.max(100, w - padL - padR);
    const grassH = 30;
    const trackTop = grassH + 6;
    const trackBot = h - grassH - 6;
    const laneH = (trackBot - trackTop) / 2;
    const y1 = trackTop + laneH * 0.5;
    const y2 = trackTop + laneH * 1.5;
    return { w, h, padL, padR, trackW, grassH, trackTop, trackBot, laneH, y1, y2 };
  }

  function resizeCanvasSafe(cvs, redrawFn, forceRedraw) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = cvs.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    let changed = false;
    if (cvs.width !== targetW || cvs.height !== targetH) {
      cvs.width = targetW;
      cvs.height = targetH;
      changed = true;
    }
    if (changed || forceRedraw) redrawFn();
    return changed;
  }

  function resizeAllCanvases(forceRedraw = false) {
    resizeCanvasSafe(el.trackCanvas, drawTrack, forceRedraw);
    if (state.phase === 'reveal' && state.results[state.roundIdx]) {
      const res = state.results[state.roundIdx];
      resizeCanvasSafe(el.photoCanvas, () => drawPhotoStrip(res), forceRedraw);
    }
  }

  function drawCheckeredBar(ctx, x, yTop, yBot, width) {
    const sq = width / 2;
    let row = 0;
    for (let y = yTop; y < yBot; y += sq) {
      const h = Math.min(sq, yBot - y);
      ctx.fillStyle = row % 2 === 0 ? '#FFFDF9' : '#181715';
      ctx.fillRect(x - sq, y, sq, h);
      ctx.fillStyle = row % 2 === 0 ? '#181715' : '#FFFDF9';
      ctx.fillRect(x, y, sq, h);
      row++;
    }
    ctx.strokeStyle = '#181715';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x - sq, yTop, width, yBot - yTop);
  }

  function drawMedallion(ctx, x, y, color, iconKey, labelText, isDragging, isSelected, canvasWidth, isLocked) {
    const r = 22;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x + (isDragging ? 4 : 2), y + (isDragging ? 5 : 2), r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(24,23,21,0.32)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = isSelected ? 3 : 2.2;
    ctx.strokeStyle = '#181715';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, r - 4.5, 0, Math.PI * 2);
    ctx.fillStyle = isDarkMode() ? '#F4EFE6' : '#FFFDF9';
    ctx.fill();

    const img = svgImageCache[iconKey];
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, x - 15, y - 15, 30, 30);
    }

    // Brass lock pin badge in Round 5
    if (isLocked && state.phase === 'setup') {
      ctx.beginPath();
      ctx.arc(x + r - 3, y - r + 4, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#EAB308';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#181715';
      ctx.stroke();
      ctx.fillStyle = '#181715';
      ctx.fillRect(x + r - 5.5, y - r + 3.5, 5, 4);
    }

    // Clamped nameplate pill
    ctx.font = '700 10px "IBM Plex Mono", monospace';
    const tw = ctx.measureText(labelText).width;
    const pw = tw + 12;
    const ph = 16;
    const px = Math.max(8, Math.min((canvasWidth || 760) - pw - 8, x - pw / 2));
    const py = y + r + 5;
    ctx.fillStyle = '#181715';
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 4);
    ctx.fill();
    ctx.fillStyle = '#FFFDF9';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, px + pw / 2, py + ph / 2 + 0.5);
    ctx.restore();
  }

  function drawTrack() {
    const r = state.rounds[state.roundIdx];
    if (!r) return;
    const cvs = el.trackCanvas;
    const rect = cvs.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || cvs.width === 0 || cvs.height === 0) return;
    const ctx = cvs.getContext('2d');
    const dpr = cvs.width / rect.width;
    const m = getTrackMetrics();
    if (!Number.isFinite(dpr) || dpr <= 0) return;

    const toX = (meters) => m.padL + (Math.max(0, Math.min(r.trackLen, meters)) / r.trackLen) * m.trackW;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const dark = isDarkMode();

    // 1. Infield grass (Daylight vs Floodlit Night Stadium)
    ctx.fillStyle = dark ? '#234730' : '#3B6E4C';
    ctx.fillRect(0, 0, m.w, m.h);

    // 2. White concrete curbs
    ctx.fillStyle = dark ? '#EAE4D8' : '#FFFDF9';
    ctx.fillRect(0, m.trackTop - 5, m.w, 5);
    ctx.fillRect(0, m.trackBot, m.w, 5);
    ctx.fillStyle = '#181715';
    ctx.fillRect(0, m.trackTop - 6, m.w, 1.5);
    ctx.fillRect(0, m.trackBot + 5, m.w, 1.5);

    // 3. Mondo terracotta clay (stays 100% pure — no dark spotlight)
    ctx.fillStyle = dark ? '#B8472A' : '#C95233';
    ctx.fillRect(0, m.trackTop, m.w, m.trackBot - m.trackTop);
    ctx.fillStyle = dark ? 'rgba(0,0,0,0.11)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(0, m.trackTop + m.laneH, m.w, m.laneH);

    // 4. Flat Krillion Rarity Zones painted directly onto the terracotta clay (Reveal only)
    const revealRes = state.phase === 'reveal' ? state.results[state.roundIdx] : null;
    if (revealRes) {
      const zones = revealRes.zones || computeScoreZones(r, revealRes.start1 ?? state.start1, revealRes.start2 ?? state.start2, revealRes);
      revealRes.zones = zones;

      if (zones) {
        const trackH = m.trackBot - m.trackTop;
        const x60L = toX(zones.b60.left);
        const x60R = toX(zones.b60.right);
        const x75L = toX(zones.b75.left);
        const x75R = toX(zones.b75.right);
        const x88L = toX(zones.b88.left);
        const x88R = toX(zones.b88.right);
        const x96L = toX(zones.b96.left);
        const x96R = toX(zones.b96.right);

        ctx.save();
        ctx.beginPath();
        ctx.rect(m.padL, m.trackTop, m.trackW, trackH);
        ctx.clip();

        // 3px cream-white outer buffer separating Cobalt Blue from terracotta clay
        ctx.fillStyle = '#FFFDF9';
        ctx.fillRect(x60L - 3, m.trackTop, (x60R - x60L) + 6, trackH);

        // 4 Flat Solid Krillion Rarity Tiers (Outer -> Inner)
        const paintFlatBand = (xL, xR, fillColor) => {
          const bw = Math.max(2, xR - xL);
          ctx.fillStyle = fillColor;
          ctx.fillRect(xL, m.trackTop, bw, trackH);
        };

        paintFlatBand(x60L, x60R, '#2563EB'); // Cobalt Blue (60–74 Close)
        paintFlatBand(x75L, x75R, '#DC2626'); // Racing Red (75–87 Sharp)
        paintFlatBand(x88L, x88R, '#9333EA'); // Royal Purple (88–95 Photo)
        paintFlatBand(x96L, x96R, '#F7CA44'); // Trophy Gold (96–100 Dead Heat)

        // Crisp 1.5px ink seam lines marking every exact tier cutoff
        ctx.fillStyle = '#181715';
        [x60L, x60R, x75L, x75R, x88L, x88R, x96L, x96R].forEach((bx) => {
          if (bx > m.padL + 0.5 && bx < m.padL + m.trackW - 0.5) {
            ctx.fillRect(bx - 0.75, m.trackTop, 1.5, trackH);
          }
        });

        // Clean top-edge slice labels (only drawn where slice width has breathing room)
        const drawSliceLabel = (xStart, xEnd, text, color) => {
          const span = xEnd - xStart;
          if (span < 21) return;
          ctx.font = '700 8.5px "IBM Plex Mono", monospace';
          ctx.fillStyle = color;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, (xStart + xEnd) / 2, m.trackTop + 10);
        };

        drawSliceLabel(x60L, x75L, '60+', '#FFFDF9');
        drawSliceLabel(x75R, x60R, '60+', '#FFFDF9');
        drawSliceLabel(x75L, x88L, '75+', '#FFFDF9');
        drawSliceLabel(x88R, x75R, '75+', '#FFFDF9');
        drawSliceLabel(x88L, x96L, '88+', '#FFFDF9');
        drawSliceLabel(x96R, x88R, '88+', '#FFFDF9');
        drawSliceLabel(x96L, x96R, '96+', '#181715');

        ctx.restore();
      }
    }

    // 5. Crisp lane divider & white starting line (painted cleanly across the zones)
    ctx.strokeStyle = 'rgba(255,253,249,0.92)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, m.trackTop + m.laneH);
    ctx.lineTo(m.w, m.trackTop + m.laneH);
    ctx.stroke();

    ctx.strokeStyle = '#FFFDF9';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(m.padL, m.trackTop);
    ctx.lineTo(m.padL, m.trackBot);
    ctx.stroke();

    ctx.font = '800 22px "Barlow Condensed", sans-serif';
    ctx.fillStyle = 'rgba(255,253,249,0.52)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('1', m.padL - 22, m.y1);
    ctx.fillText('2', m.padL - 22, m.y2);

    // 6. Distance ticks on top grass
    const ticks = [0, 0.25, 0.5, 0.75, 1];
    ctx.font = '700 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ticks.forEach((frac) => {
      const tx = m.padL + frac * m.trackW;
      ctx.fillStyle = state.phase === 'reveal' ? 'rgba(255,253,249,0.45)' : '#FFFDF9';
      ctx.fillRect(tx - 1, m.trackTop - 10, 2, 5);
      if (state.phase !== 'reveal') {
        ctx.fillText(`${Math.round(frac * r.trackLen)}m`, tx, 13);
      }
    });

    // 7. Setup guidance (50% Fair-Start Limit for R1–4, Drag Finish hint for R5)
    if (r.type === 'headstart' && state.phase === 'setup') {
      const halfX = m.padL + 0.5 * m.trackW;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = state.limitPulse > 0 ? '#FFFDF9' : 'rgba(255,253,249,0.48)';
      ctx.lineWidth = state.limitPulse > 0 ? 3 : 1.5;
      ctx.beginPath();
      ctx.moveTo(halfX, m.trackTop);
      ctx.lineTo(halfX, m.trackBot);
      ctx.stroke();
      ctx.restore();

      ctx.font = '700 9.5px "IBM Plex Mono", monospace';
      ctx.fillStyle = 'rgba(255,253,249,0.92)';
      ctx.textAlign = 'center';
      ctx.fillText('50% FAIR-START LIMIT', halfX, m.h - 13);
    } else if (r.type === 'catchup' && state.phase === 'setup') {
      ctx.font = '700 9.5px "IBM Plex Mono", monospace';
      ctx.fillStyle = 'rgba(255,253,249,0.92)';
      ctx.textAlign = 'center';
      ctx.fillText('DRAG THE CHECKERED FINISH LINE LEFT TO WHERE THEY TIE', m.padL + 0.5 * m.trackW, m.h - 13);
    }

    // 8. Checkered Finish Gate
    const finishX = toX(state.finishDist);
    drawCheckeredBar(ctx, finishX, m.trackTop - 4, m.trackBot + 4, 10);

    if (r.type === 'catchup' && state.phase === 'setup') {
      ctx.save();
      const pillText = state.finishDist >= r.trackLen
        ? `◂ DRAG FINISH · ${Math.round(state.finishDist)}m`
        : `◂ FINISH · ${Math.round(state.finishDist)}m ▸`;
      ctx.font = '700 10px "IBM Plex Mono", monospace';
      const pillW = ctx.measureText(pillText).width + 14;
      const handleX = Math.max(8, Math.min(m.w - pillW - 8, finishX - pillW / 2));
      ctx.fillStyle = '#181715';
      ctx.beginPath();
      ctx.roundRect(handleX, m.trackTop - 28, pillW, 20, 5);
      ctx.fill();
      ctx.fillStyle = '#F7CA44';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, handleX + pillW / 2, m.trackTop - 18);
      ctx.restore();
    }

    // 9. Post-Race Unmistakable IDEAL (dashed ink + diamond + bottom cream pill) vs YOU (solid beam + top tier pill)
    if (revealRes) {
      const res = revealRes;
      const gx = toX(res.userMark);
      const ix = toX(res.idealMark);
      const midY = m.trackTop + m.laneH;
      const tier = getTierMeta(res.score);

      // 9a. IDEAL: thin dashed ink line + center gold diamond + bottom cream-white pill
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(ix, m.trackTop);
      ctx.lineTo(ix, m.trackBot + 4);
      ctx.stroke();
      ctx.setLineDash([]);

      // Center gold diamond on lane divider
      ctx.fillStyle = '#F7CA44';
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ix, midY - 7);
      ctx.lineTo(ix + 7, midY);
      ctx.lineTo(ix, midY + 7);
      ctx.lineTo(ix - 7, midY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Upward pointer into bottom cream IDEAL pill
      ctx.fillStyle = '#FFFDF9';
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ix, m.trackBot + 3);
      ctx.lineTo(ix - 5, m.trackBot + 9);
      ctx.lineTo(ix + 5, m.trackBot + 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      const idealText = r.type === 'catchup'
        ? `◆ IDEAL · ${Math.round(res.idealMark)}m`
        : `◆ IDEAL · +${Math.round(res.idealMark)}m`;
      ctx.font = '700 9.5px "IBM Plex Mono", monospace';
      const iw = ctx.measureText(idealText).width + 14;
      const ixp = Math.max(8, Math.min(m.w - iw - 8, ix - iw / 2));
      ctx.fillStyle = '#FFFDF9';
      ctx.beginPath();
      ctx.roundRect(ixp, m.trackBot + 8, iw, 18, 4);
      ctx.fill();
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = '#181715';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(idealText, ixp + iw / 2, m.trackBot + 17.5);
      ctx.restore();

      // 9b. YOU: bold 5px solid ink post with 2px cream core + top tier-colored pill
      ctx.save();
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(gx, m.trackTop - 3);
      ctx.lineTo(gx, m.trackBot + 1);
      ctx.stroke();

      ctx.strokeStyle = '#FFFDF9';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(gx, m.trackTop - 3);
      ctx.lineTo(gx, m.trackBot + 1);
      ctx.stroke();

      if (r.type === 'headstart' && res.userMarkLane) {
        const uy = res.userMarkLane === 1 ? m.y1 - 4 : m.y2 - 4;
        ctx.beginPath();
        ctx.arc(gx, uy, 6, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFDF9';
        ctx.fill();
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = '#181715';
        ctx.stroke();
      }

      // Downward pointer from top pill
      ctx.fillStyle = tier.fill;
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(gx, m.trackTop - 2);
      ctx.lineTo(gx - 5, m.trackTop - 9);
      ctx.lineTo(gx + 5, m.trackTop - 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      const actorLabel = (state.shared && state.shared.active) ? 'SHARED' : 'YOU';
      const yourText = r.type === 'catchup'
        ? `${actorLabel} · ${Math.round(res.userMark)}m`
        : (res.wrongFastMove ? `WRONG LANE · +${Math.round(res.userMark)}m` : `${actorLabel} · +${Math.round(res.userMark)}m`);
      ctx.font = '700 9.5px "IBM Plex Mono", monospace';
      const yw = ctx.measureText(yourText).width + 16;
      const yx = Math.max(8, Math.min(m.w - yw - 8, gx - yw / 2));
      ctx.fillStyle = tier.fill;
      ctx.beginPath();
      ctx.roundRect(yx, 4, yw, 18, 4);
      ctx.fill();
      ctx.strokeStyle = '#FFFDF9';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = tier.ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(yourText, yx + yw / 2, 13.5);
      ctx.restore();

      // 9c. Gap badge between YOU and IDEAL on lane divider (only when separated cleanly)
      if (!res.wrongFastMove && Math.abs(ix - gx) > 26) {
        const diffBadge = res.diffLabel;
        ctx.save();
        ctx.font = '700 9.5px "IBM Plex Mono", monospace';
        const dw = ctx.measureText(diffBadge).width + 14;
        const dx = Math.max(8, Math.min(m.w - dw - 8, (gx + ix) / 2 - dw / 2));
        ctx.fillStyle = '#181715';
        ctx.beginPath();
        ctx.roundRect(dx, midY - 10, dw, 20, 5);
        ctx.fill();
        ctx.strokeStyle = '#FFFDF9';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = '#FFFDF9';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(diffBadge, dx + dw / 2, midY + 0.5);
        ctx.restore();
      }
    }

    // 10. Motion streaks during racing (hidden once shutter fires)
    const x1 = toX(state.pos1);
    const x2 = toX(state.pos2);

    if (state.phase === 'racing' && state.laserAlpha === 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,253,249,0.55)';
      ctx.lineWidth = 2;
      [[x1, m.y1], [x2, m.y2]].forEach(([rx, ry]) => {
        ctx.beginPath();
        ctx.moveTo(rx - 26, ry - 6); ctx.lineTo(rx - 44, ry - 6);
        ctx.moveTo(rx - 28, ry + 5); ctx.lineTo(rx - 52, ry + 5);
        ctx.stroke();
      });
      ctx.restore();
    }

    // 11. Dragging alignment hairline
    if (state.dragging === 'lane1' || state.dragging === 'lane2') {
      const dx = state.dragging === 'lane1' ? x1 : x2;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = '#FFFDF9';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(dx, m.trackTop);
      ctx.lineTo(dx, m.trackBot);
      ctx.stroke();
      ctx.restore();
    }

    // 12. Contender Medallions (exact decimal precision on reveal to match Photo Finish)
    const fmtPos = (p) => (state.phase === 'reveal' && Math.abs(p - Math.round(p)) >= 0.05) ? p.toFixed(1) : String(Math.round(p));
    const lbl1 = `${r.lane1.short} · ${fmtPos(state.pos1)}m`;
    const lbl2 = `${r.lane2.short} · ${fmtPos(state.pos2)}m`;
    drawMedallion(ctx, x1, m.y1 - 4, '#1D4ED8', r.lane1.icon, lbl1, state.dragging === 'lane1', state.activeTarget === 'lane1', m.w, r.type === 'catchup');
    drawMedallion(ctx, x2, m.y2 - 4, '#D97706', r.lane2.icon, lbl2, state.dragging === 'lane2', state.activeTarget === 'lane2', m.w, r.type === 'catchup');

    // 13. Red Photo-Finish Laser Wire
    if (state.laserAlpha > 0) {
      ctx.save();
      ctx.strokeStyle = `rgba(217, 45, 32, ${state.laserAlpha})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(finishX, m.trackTop - 6);
      ctx.lineTo(finishX, m.trackBot + 6);
      ctx.stroke();
      ctx.restore();
    }

    // 14. Countdown Stamp
    if (state.countdownText) {
      ctx.save();
      ctx.fillStyle = '#181715';
      ctx.beginPath();
      ctx.roundRect(m.w / 2 - 64, m.h / 2 - 28, 128, 56, 10);
      ctx.fill();
      ctx.strokeStyle = '#FFFDF9';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#FFFDF9';
      ctx.font = '800 34px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(state.countdownText, m.w / 2, m.h / 2 + 2);
      ctx.restore();
    }

    // 15. Shutter Flash
    if (state.shutterAlpha > 0) {
      ctx.fillStyle = `rgba(255, 253, 249, ${state.shutterAlpha})`;
      ctx.fillRect(0, 0, m.w, m.h);
    }

    ctx.restore();

    if (state.limitPulse > 0) {
      state.limitPulse = Math.max(0, state.limitPulse - 0.08);
      if (state.limitPulse > 0 && state.phase === 'setup') {
        requestAnimationFrame(drawTrack);
      }
    }
  }

  /* =====================================================================
     8. DIRECT TRACK DRAGGING (PointerEvents + setPointerCapture)
     ===================================================================== */
  function pointerToMeters(clientX) {
    const rect = el.trackCanvas.getBoundingClientRect();
    const m = getTrackMetrics();
    const r = state.rounds[state.roundIdx];
    const x = clientX - rect.left;
    return ((x - m.padL) / m.trackW) * r.trackLen;
  }

  el.trackCanvas.addEventListener('pointerdown', (e) => {
    if (state.phase !== 'setup') return;
    const r = state.rounds[state.roundIdx];
    if (!r) return;
    const rect = el.trackCanvas.getBoundingClientRect();
    const m = getTrackMetrics();
    const y = e.clientY - rect.top;

    if (r.type === 'catchup') {
      state.dragging = 'finish';
      state.activeTarget = 'finish';
    } else {
      const midY = m.trackTop + m.laneH;
      state.dragging = y < midY ? 'lane1' : 'lane2';
      state.activeTarget = state.dragging;
    }
    state.lastTickStep = null;
    el.trackCanvas.classList.add('dragging');
    el.trackCanvas.setPointerCapture(e.pointerId);
    setPosition(state.dragging, pointerToMeters(e.clientX), true);
  });

  el.trackCanvas.addEventListener('pointermove', (e) => {
    if (!state.dragging || state.phase !== 'setup') return;
    setPosition(state.dragging, pointerToMeters(e.clientX), true);
  });

  function endDrag(e) {
    if (!state.dragging) return;
    state.dragging = null;
    el.trackCanvas.classList.remove('dragging');
    try { el.trackCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
    drawTrack();
  }

  el.trackCanvas.addEventListener('pointerup', endDrag);
  el.trackCanvas.addEventListener('pointercancel', endDrag);

  /* =====================================================================
     9. UNIFORM TRACK-NORMALIZED SYMMETRIC SCORING & RACE ANIMATION
     ===================================================================== */
  // Uniform track-normalized curve:
  // 96+ (Gold): ±2.6% | 88+ (Purple): ±6.0% | 75+ (Red): ±11.0% | 60+ (Blue): ±17.0%
  function scoreFromError(rErr, exactIntMatch) {
    if (exactIntMatch || rErr <= 0.005) return 100;
    return Math.max(0, Math.min(100, Math.round(100 * Math.exp(-5.2 * Math.pow(rErr, 1.30)))));
  }

  function computeScoreZones(r, s1, s2, res) {
    const L = r.trackLen;
    let evalAt, minX, maxX, minPlay, maxPlay, idealX, zoneUserMark, wrongFastMove = false;

    if (r.type === 'headstart') {
      const fastIs1 = r.lane1.v >= r.lane2.v;
      const vFast = fastIs1 ? r.lane1.v : r.lane2.v;
      const vSlow = fastIs1 ? r.lane2.v : r.lane1.v;
      const sFastRaw = fastIs1 ? s1 : s2;
      const sSlowRaw = fastIs1 ? s2 : s1;
      const halfPos = Math.floor(L * 0.5);

      wrongFastMove = (sFastRaw > 0 && sSlowRaw === 0) || (sFastRaw > halfPos);
      const sFastRef = wrongFastMove ? 0 : sFastRaw;
      const span = Math.max(1, L - sFastRef);
      idealX = L - (L - sFastRef) * (vSlow / vFast);
      zoneUserMark = sSlowRaw;
      minPlay = 0;
      maxPlay = Math.round(L * 0.94);
      minX = 0;
      maxX = L;

      evalAt = (x) => {
        const rErr = Math.abs(x - idealX) / span;
        return scoreFromError(rErr, Math.abs(x - idealX) <= 0.55);
      };
    } else {
      idealX = r.idealFinish;
      zoneUserMark = res.userMark;
      minPlay = Math.min(L - 2, Math.round(r.headStart + L * 0.05));
      maxPlay = L;
      minX = minPlay;
      maxX = L;

      evalAt = (x) => {
        const rErr = Math.abs(x - idealX) / L;
        return scoreFromError(rErr, Math.abs(x - idealX) <= 0.55);
      };
    }

    function findBand(thresh) {
      let left, right;
      if (evalAt(minX) >= thresh) {
        left = minX;
      } else {
        let lo = minX, hi = idealX;
        for (let i = 0; i < 32; i++) {
          const mid = (lo + hi) * 0.5;
          if (evalAt(mid) >= thresh) hi = mid;
          else lo = mid;
        }
        left = hi;
      }
      if (evalAt(maxX) >= thresh) {
        right = maxX;
      } else {
        let lo = idealX, hi = maxX;
        for (let i = 0; i < 32; i++) {
          const mid = (lo + hi) * 0.5;
          if (evalAt(mid) >= thresh) lo = mid;
          else hi = mid;
        }
        right = lo;
      }
      return { left, right };
    }

    const b60 = findBand(60);
    const b75 = findBand(75);
    const b88 = findBand(88);
    const b96 = findBand(96);
    const b100 = findBand(100);

    let nextTier = null;
    if (res.score >= 100) {
      nextTier = {
        achievedMax: true,
        pillClass: 'next-gold',
        shortText: '★ BULLSEYE · PERFECT 100!',
        longText: 'Bullseye — dead center of the Gold Dead Heat zone!'
      };
    } else {
      let targetScore, targetName, targetShort, pillClass, targetBand;
      if (res.score >= 96) {
        targetScore = 100; targetName = 'PERFECT 100'; targetShort = '100'; pillClass = 'next-gold'; targetBand = b100;
      } else if (res.score >= 88) {
        targetScore = 96; targetName = 'DEAD HEAT (96+)'; targetShort = '96+'; pillClass = 'next-gold'; targetBand = b96;
      } else if (res.score >= 75) {
        targetScore = 88; targetName = 'PHOTO FINISH (88+)'; targetShort = '88+'; pillClass = 'next-purple'; targetBand = b88;
      } else if (res.score >= 60) {
        targetScore = 75; targetName = 'SHARP (75+)'; targetShort = '75+'; pillClass = 'next-red'; targetBand = b75;
      } else {
        targetScore = 60; targetName = 'CLOSE (60+)'; targetShort = '60+'; pillClass = 'next-blue'; targetBand = b60;
      }

      if (wrongFastMove) {
        let targetM = Math.round(idealX);
        const cands = [Math.floor(targetBand.left), Math.ceil(targetBand.left), Math.ceil(targetBand.left) + 1, Math.round(idealX)];
        for (const c of cands) {
          const cc = Math.max(minPlay, Math.min(maxPlay, c));
          if (evalAt(cc) >= targetScore) { targetM = cc; break; }
        }
        nextTier = {
          achievedMax: false,
          wrongFastMove: true,
          pillClass,
          shortText: `Put ${res.slowerShort} at +${targetM}m for ${targetShort}`,
          longText: `Faster lane moved forward — keep it at 0m & place ${res.slowerShort} at +${targetM}m for ${targetName}`
        };
      } else {
        const userInt = Math.round(zoneUserMark);
        let bestDist = Infinity;
        let bestMeter = Math.round(idealX);
        const candidates = [
          Math.floor(targetBand.left) - 1, Math.floor(targetBand.left), Math.ceil(targetBand.left), Math.ceil(targetBand.left) + 1,
          Math.floor(targetBand.right) - 1, Math.floor(targetBand.right), Math.ceil(targetBand.right), Math.ceil(targetBand.right) + 1,
          Math.floor(idealX), Math.ceil(idealX), Math.round(idealX)
        ];
        candidates.forEach((c) => {
          const clamped = Math.max(minPlay, Math.min(maxPlay, c));
          if (evalAt(clamped) >= targetScore) {
            const d = Math.abs(clamped - userInt);
            if (d < bestDist) {
              bestDist = d;
              bestMeter = clamped;
            }
          }
        });
        const gapM = Math.max(1, Number.isFinite(bestDist) ? bestDist : Math.max(1, Math.round(Math.min(Math.abs(zoneUserMark - targetBand.left), Math.abs(zoneUserMark - targetBand.right)))));
        const dirWord = bestMeter > userInt ? 'further' : 'back';
        nextTier = {
          achievedMax: false,
          wrongFastMove: false,
          gapM,
          targetMeter: bestMeter,
          pillClass,
          shortText: `${gapM}m to ${targetName}`,
          longText: `${gapM}m ${dirWord} (${r.type === 'catchup' ? '' : '+'}${bestMeter}m) would reach ${targetName}`
        };
      }
    }

    return { b60, b75, b88, b96, b100, zoneUserMark, idealX, wrongFastMove, nextTier };
  }

  function computeRoundResultFrom(r, start1Val, start2Val, finishDistVal) {
    const L = r.trackLen;
    const finishTarget = r.type === 'catchup' ? finishDistVal : L;

    const t1 = Math.max(0, (finishTarget - start1Val) / r.lane1.v);
    const t2 = Math.max(0, (finishTarget - start2Val) / r.lane2.v);
    const tWin = Math.min(t1, t2);
    const tDiff = Math.abs(t1 - t2);

    let rErr, userMark, idealMark, userMarkLane = null, slowerLane = null, slowerShort = null, idealLabel = '', wrongFastMove = false;

    if (r.type === 'headstart') {
      const fastIs1 = r.lane1.v >= r.lane2.v;
      const vFast = fastIs1 ? r.lane1.v : r.lane2.v;
      const vSlow = fastIs1 ? r.lane2.v : r.lane1.v;
      const sFast = fastIs1 ? start1Val : start2Val;
      const sSlow = fastIs1 ? start2Val : start1Val;
      const halfPos = Math.floor(L * 0.5);
      slowerLane = fastIs1 ? 2 : 1;
      slowerShort = slowerLane === 1 ? r.lane1.short : r.lane2.short;

      if ((sFast > 0 && sSlow === 0) || sFast > halfPos) {
        wrongFastMove = true;
        userMark = sSlow === 0 ? sFast : sSlow;
        userMarkLane = sSlow === 0 ? (fastIs1 ? 1 : 2) : slowerLane;
        idealMark = L * (1 - vSlow / vFast);
        // Penalize moving the faster contender forward directly
        rErr = (Math.abs(sSlow - idealMark) + sFast) / L;
      } else {
        userMark = sSlow;
        userMarkLane = slowerLane;
        idealMark = L - (L - sFast) * (vSlow / vFast);
        // Normalize by (L - sFast): equals L for standard sFast=0, shrinks proportionally if sFast>0
        rErr = Math.abs(userMark - idealMark) / Math.max(1, L - sFast);
      }

      idealLabel = `Ideal (${slowerShort}): +${Math.round(idealMark)} m`;
    } else {
      userMark = finishDistVal;
      idealMark = r.idealFinish;
      slowerLane = r.slowerLane;
      slowerShort = slowerLane === 1 ? r.lane1.short : r.lane2.short;
      rErr = Math.abs(userMark - idealMark) / L;
      idealLabel = `Ideal finish: ${Math.round(idealMark)} m`;
    }

    const exactIntMatch = !wrongFastMove && Math.abs(userMark - idealMark) <= 0.55;
    const score = scoreFromError(rErr, exactIntMatch);

    const loserPosAtWin = t1 < t2 ? start2Val + r.lane2.v * tWin : start1Val + r.lane1.v * tWin;
    const gapMeters = Math.max(0, finishTarget - loserPosAtWin);

    const signedDiff = userMark - idealMark;
    const diffMeters = Math.abs(signedDiff);
    let diffLabel = 'EXACT MATCH!';
    if (diffMeters > 0.55) {
      const rounded = Math.max(1, Math.round(diffMeters));
      diffLabel = signedDiff < 0 ? `${rounded}m short` : `${rounded}m past`;
    }

    const signedErr = (t1 - t2) / Math.max(t1, t2, 0.001);

    const resultObj = {
      type: r.type,
      score,
      start1: start1Val,
      start2: start2Val,
      finishDist: finishDistVal,
      wrongFastMove,
      t1,
      t2,
      tWin,
      tDiff,
      gapMeters,
      winner: (exactIntMatch || tDiff < 0.015) ? 'tie' : (t1 < t2 ? 'lane1' : 'lane2'),
      userMark,
      idealMark,
      userMarkLane,
      slowerLane,
      slowerShort,
      diffMeters,
      diffLabel,
      idealLabel,
      signedErr,
      lane1Name: r.lane1.name,
      lane2Name: r.lane2.name
    };
    resultObj.zones = computeScoreZones(r, start1Val, start2Val, resultObj);
    return resultObj;
  }

  function computeRoundResult() {
    return computeRoundResultFrom(state.rounds[state.roundIdx], state.start1, state.start2, state.finishDist);
  }

  function runRaceAnimation(isReplay, playSfxOverride) {
    cancelAnimationFrame(state.rafId);
    const myToken = ++state.raceToken;
    const r = state.rounds[state.roundIdx];
    const res = isReplay ? state.results[state.roundIdx] : computeRoundResult();

    if (!isReplay && !(state.shared && state.shared.active)) {
      const hadResultAlready = Boolean(state.results[state.roundIdx]);
      state.results[state.roundIdx] = res;
      if (state.mode === 'daily') {
        store.daily[state.dateKey] = {
          completed: false,
          results: state.results.slice()
        };
        saveStore();
      }
      if (!hadResultAlready) {
        const gMode = getAnalyticsMode();
        const issueParam = state.mode === 'daily' ? { issue_number: dateKeyToIssue(state.dateKey) } : {};
        if (state.roundIdx === 0) {
          trackEvent('game_started', { game_mode: gMode, ...issueParam });
        }
        trackEvent('race_played', {
          game_mode: gMode,
          round_number: state.roundIdx + 1,
          round_type: r.type,
          score: res.score,
          tier: getTierMeta(res.score).key,
          ...issueParam
        });
        if (state.roundIdx === 4) {
          const totalScore = state.results.reduce((sum, item) => sum + (item ? item.score : 0), 0);
          trackEvent('game_completed', {
            game_mode: gMode,
            score: totalScore,
            rank: getRankLabel(totalScore),
            ...issueParam
          });
        }
      }
    }

    el.btnRace.disabled = true;
    state.phase = 'countdown';
    state.pos1 = state.start1;
    state.pos2 = state.start2;
    state.shutterAlpha = 0;
    state.laserAlpha = 0;

    el.tierStrip.classList.remove('show');
    state.countdownText = 'SET';
    drawTrack();

    setTimeout(() => {
      if (state.raceToken !== myToken || state.phase !== 'countdown') return;
      state.countdownText = 'GO!';
      playPistol();
      drawTrack();

      setTimeout(() => {
        if (state.raceToken !== myToken || state.phase !== 'countdown') return;
        state.countdownText = '';
        state.phase = 'racing';

        const finishTarget = r.type === 'catchup' ? state.finishDist : r.trackLen;
        const tWinSafe = Math.max(res.tWin, 0.001);
        const baseDurationMs = 2150;
        const simSpeed = tWinSafe / (baseDurationMs / 1000);
        let simT = 0;
        let lastNow = performance.now();
        let shutterFired = false;
        let freezeElapsed = 0;

        function step(now) {
          if (state.raceToken !== myToken) return;
          const dtReal = Math.min(0.05, (now - lastNow) / 1000);
          lastNow = now;

          if (!shutterFired) {
            const nearFinish = simT >= res.tWin * 0.84;
            const timeScale = nearFinish ? 0.22 : 1.0;
            simT += dtReal * simSpeed * timeScale;

            if (simT >= res.tWin) {
              simT = res.tWin;
              shutterFired = true;
              state.shutterAlpha = 0.85;
              state.laserAlpha = 1.0;
              playShutter();
            }

            state.pos1 = Math.min(finishTarget, state.start1 + r.lane1.v * simT);
            state.pos2 = Math.min(finishTarget, state.start2 + r.lane2.v * simT);
          } else {
            // Hold exact photo-finish freeze-frame while camera flash fades
            freezeElapsed += dtReal;
            if (state.shutterAlpha > 0) state.shutterAlpha = Math.max(0, state.shutterAlpha - dtReal * 2.6);
          }

          drawTrack();

          if (!shutterFired || freezeElapsed < 0.34) {
            state.rafId = requestAnimationFrame(step);
          } else {
            state.pos1 = Math.min(finishTarget, state.start1 + r.lane1.v * res.tWin);
            state.pos2 = Math.min(finishTarget, state.start2 + r.lane2.v * res.tWin);
            state.phase = 'reveal';
            state.shutterAlpha = 0;
            state.laserAlpha = 0.85;
            drawTrack();
            const shouldSfx = typeof playSfxOverride === 'boolean' ? playSfxOverride : !isReplay;
            showRevealSlip(res, shouldSfx);
          }
        }

        state.rafId = requestAnimationFrame(step);
      }, 240);
    }, 300);
  }

  /* =====================================================================
     10. PHOTO FINISH STRIP & JUDGE'S REVEAL SLIP
     ===================================================================== */
  function drawPhotoStrip(res) {
    if (!res) return;
    const r = state.rounds[state.roundIdx];
    if (!r) return;
    const cvs = el.photoCanvas;
    const rect = cvs.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || cvs.width === 0 || cvs.height === 0) return;
    const ctx = cvs.getContext('2d');
    const w = rect.width;
    const h = rect.height;
    const dpr = cvs.width / w;
    if (!Number.isFinite(dpr) || dpr <= 0) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const rulerH = 22;
    const bodyH = h - rulerH;
    const rowH = bodyH / 2;
    const y1 = rulerH + rowH * 0.5;
    const y2 = rulerH + rowH * 1.5;

    const wireX = Math.min(w - 94, Math.max(w * 0.72, w * 0.82));
    const leftPad = 34;
    const usableW = Math.max(80, wireX - leftPad);

    const dt = res.tDiff;
    const isDeadHeat = res.winner === 'tie' || dt < 0.02;
    const niceSpans = [0.2, 0.4, 0.5, 1, 2, 4, 5, 8, 10, 15, 20, 30, 60, 120, 300, 600];
    let spanSec = niceSpans.find(s => s >= dt * 1.22);
    if (!spanSec) spanSec = Math.ceil((dt * 1.22) / 100) * 100;

    const dark = isDarkMode();
    const stripInk = dark ? '#F5F1E8' : '#181715';

    // Film background + lane tints (Light paper vs Darkroom strip)
    ctx.fillStyle = dark ? '#1A1816' : '#F7F3EA';
    ctx.fillRect(0, rulerH, w, bodyH);
    ctx.fillStyle = dark ? 'rgba(59,130,246,0.13)' : 'rgba(29,78,216,0.08)';
    ctx.fillRect(0, rulerH, w, rowH);
    ctx.fillStyle = dark ? 'rgba(245,158,11,0.13)' : 'rgba(217,119,6,0.09)';
    ctx.fillRect(0, rulerH + rowH, w, rowH);
    ctx.fillStyle = dark ? 'rgba(255,253,249,0.04)' : 'rgba(24,23,21,0.04)';
    ctx.fillRect(wireX, rulerH, w - wireX, bodyH);

    ctx.strokeStyle = dark ? 'rgba(245,241,232,0.18)' : 'rgba(24,23,21,0.18)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, rulerH + rowH);
    ctx.lineTo(w, rulerH + rowH);
    ctx.stroke();

    // Top negative time ruler
    ctx.fillStyle = dark ? '#0D0C0B' : '#181715';
    ctx.fillRect(0, 0, w, rulerH);
    ctx.font = '600 9.5px "IBM Plex Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,253,249,0.65)';
    ctx.textAlign = 'left';
    ctx.fillText('← BEHIND', 8, rulerH / 2 + 0.5);

    for (let i = 1; i < 4; i++) {
      const frac = i / 4;
      const tVal = frac * spanSec;
      const gx = wireX - frac * usableW;
      ctx.strokeStyle = dark ? 'rgba(245,241,232,0.12)' : 'rgba(24,23,21,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx, rulerH);
      ctx.lineTo(gx, h);
      ctx.stroke();

      if (gx > 76) {
        const fmt = spanSec < 1 ? `-${tVal.toFixed(2)}s` : (spanSec < 10 ? `-${tVal.toFixed(1)}s` : `-${Math.round(tVal)}s`);
        ctx.fillStyle = 'rgba(255,253,249,0.85)';
        ctx.textAlign = 'center';
        ctx.fillText(fmt, gx, rulerH / 2 + 0.5);
      }
    }

    // Emerald IDEAL TIE · 0.00s tick on finish wire
    ctx.fillStyle = '#6EE7B7';
    ctx.textAlign = 'center';
    ctx.fillText('IDEAL TIE · 0.00s', Math.min(w - 56, wireX), rulerH / 2 + 0.5);

    // Checkered band + Red laser wire
    drawCheckeredBar(ctx, wireX, rulerH, h, 8);
    ctx.strokeStyle = '#D92D20';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(wireX, rulerH);
    ctx.lineTo(wireX, h);
    ctx.stroke();

    const lagPx = isDeadHeat ? 0 : Math.min(usableW - 10, (dt / spanSec) * usableW);
    const x1 = (res.winner === 'lane1' || isDeadHeat) ? wireX : wireX - lagPx;
    const x2 = (res.winner === 'lane2' || isDeadHeat) ? wireX : wireX - lagPx;

    // Gap bracket
    if (!isDeadHeat) {
      const trailX = res.winner === 'lane1' ? x2 : x1;
      const trailY = res.winner === 'lane1' ? y2 : y1;
      if (wireX - trailX > 26) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = stripInk;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(trailX + 18, trailY);
        ctx.lineTo(wireX - 6, trailY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = stripInk;
        ctx.beginPath();
        ctx.moveTo(wireX - 5, trailY);
        ctx.lineTo(wireX - 11, trailY - 3.5);
        ctx.lineTo(wireX - 11, trailY + 3.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      const gapText = res.gapMeters >= 0.1
        ? `+${dt.toFixed(2)}s · ${res.gapMeters.toFixed(1)}m behind`
        : `+${dt.toFixed(2)}s behind`;
      ctx.save();
      ctx.font = '700 10px "IBM Plex Mono", monospace';
      const gW = ctx.measureText(gapText).width + 14;
      const gX = Math.max(8, Math.min(wireX - gW - 6, (trailX + wireX) / 2 - gW / 2));
      const gY = trailY - 22;
      ctx.fillStyle = dark ? '#0D0C0B' : '#181715';
      ctx.beginPath();
      ctx.roundRect(gX, gY, gW, 17, 4);
      ctx.fill();
      if (dark) {
        ctx.strokeStyle = '#454038';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      ctx.fillStyle = '#FFFDF9';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(gapText, gX + gW / 2, gY + 9);
      ctx.restore();
    } else {
      ctx.save();
      const tieText = 'EXACT TIE · 0.00s';
      ctx.font = '700 10px "IBM Plex Mono", monospace';
      const tW = ctx.measureText(tieText).width + 14;
      const tX = Math.max(8, wireX - tW - 24);
      ctx.fillStyle = '#F7CA44';
      ctx.beginPath();
      ctx.roundRect(tX, rulerH + rowH - 9, tW, 18, 4);
      ctx.fill();
      ctx.strokeStyle = '#181715';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#181715';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tieText, tX + tW / 2, rulerH + rowH + 0.5);
      ctx.restore();
    }

    // Racers
    [
      { px: x1, py: y1, col: '#1D4ED8', icon: r.lane1.icon, label: r.lane1.short, isWin: res.winner === 'lane1' || isDeadHeat },
      { px: x2, py: y2, col: '#D97706', icon: r.lane2.icon, label: r.lane2.short, isWin: res.winner === 'lane2' || isDeadHeat }
    ].forEach((rc) => {
      ctx.save();
      ctx.strokeStyle = dark ? 'rgba(245,241,232,0.28)' : 'rgba(24,23,21,0.22)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(rc.px - 20, rc.py - 5); ctx.lineTo(rc.px - 36, rc.py - 5);
      ctx.moveTo(rc.px - 22, rc.py + 5); ctx.lineTo(rc.px - 42, rc.py + 5);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(rc.px, rc.py, 15, 0, Math.PI * 2);
      ctx.fillStyle = rc.col;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#181715';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rc.px, rc.py, 11.5, 0, Math.PI * 2);
      ctx.fillStyle = dark ? '#F4EFE6' : '#FFFDF9';
      ctx.fill();
      const img = svgImageCache[rc.icon];
      if (img && img.complete) ctx.drawImage(img, rc.px - 10, rc.py - 10, 20, 20);

      ctx.font = '700 10px "IBM Plex Mono", monospace';
      if (rc.isWin) {
        const tag = isDeadHeat ? `TIE · ${rc.label}` : `1ST · ${rc.label}`;
        ctx.fillStyle = stripInk;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const tx = Math.min(w - ctx.measureText(tag).width - 6, rc.px + 19);
        ctx.fillText(tag, tx, rc.py + 0.5);
      } else {
        const tw = ctx.measureText(rc.label).width;
        const lx = Math.max(8, Math.min(wireX - tw - 8, rc.px - tw / 2));
        ctx.fillStyle = stripInk;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(rc.label, lx, rc.py + 21);
      }
    });

    ctx.restore();
  }

  function showRevealSlip(res, playSfx) {
    const r = state.rounds[state.roundIdx];
    el.controlBar.style.display = 'none';
    el.revealPanel.classList.add('show');
    resizeAllCanvases(true);

    el.stripTitleLabel.textContent = (res.winner === 'tie' || res.tDiff < 0.02) ? 'PHOTO FINISH · DEAD HEAT!' : 'PHOTO FINISH · AT THE WIRE';
    el.stripClockLabel.textContent = `WINNING TIME · ${res.tWin.toFixed(2)} s`;

    drawPhotoStrip(res);

    // Compact Rarity Legend + Next Scoring Group Callout
    const zones = res.zones || computeScoreZones(r, res.start1 ?? state.start1, res.start2 ?? state.start2, res);
    res.zones = zones;
    el.tierStrip.classList.add('show');
    el.legGold.classList.toggle('active-tier', res.score >= 96);
    el.legPurple.classList.toggle('active-tier', res.score >= 88 && res.score < 96);
    el.legRed.classList.toggle('active-tier', res.score >= 75 && res.score < 88);
    el.legBlue.classList.toggle('active-tier', res.score >= 60 && res.score < 75);
    el.legMiss.classList.toggle('active-tier', res.score < 60);

    if (zones && zones.nextTier) {
      el.tierNextPill.textContent = zones.nextTier.shortText;
      el.tierNextPill.className = `tier-next-pill ${zones.nextTier.pillClass}`;
      el.slipNextTier.textContent = zones.nextTier.longText;
      el.slipNextTier.className = `slip-next-tier ${zones.nextTier.pillClass}`;
      el.slipNextTier.style.display = 'inline-flex';
    } else {
      el.slipNextTier.style.display = 'none';
    }

    // Solid tactile verdict stamp (Krillion rarity palette)
    const tier = getTierMeta(res.score);
    el.stampScore.textContent = res.score;
    el.stampVerdict.textContent = tier.label;
    el.stampBadge.className = `stamp-badge ${tier.cls}`;

    if (res.winner === 'tie' || res.tDiff < 0.02) {
      el.slipHeadline.textContent = `Exact tie between ${r.lane1.name} & ${r.lane2.name}!`;
    } else {
      const winName = res.winner === 'lane1' ? r.lane1.name : r.lane2.name;
      const loseName = res.winner === 'lane1' ? r.lane2.name : r.lane1.name;
      const verb = res.score >= 88 ? 'edged out' : (res.score >= 60 ? 'beat' : 'dusted');
      el.slipHeadline.textContent = `${winName} ${verb} ${loseName}!`;
    }

    const gapStr = res.gapMeters >= 0.05 ? `${res.gapMeters.toFixed(1)} m` : '0.0 m';
    el.slipMargin.textContent = `Gap: ${gapStr} · ${res.tDiff.toFixed(2)} s apart · ${res.idealLabel}`;

    el.statName1.textContent = r.lane1.name;
    el.statName2.textContent = r.lane2.name;
    el.statSpeed1.textContent = formatSpeed(r.lane1.v);
    el.statSpeed2.textContent = formatSpeed(r.lane2.v);
    el.statTime1.textContent = `Finish time: ${res.t1.toFixed(2)} s`;
    el.statTime2.textContent = `Finish time: ${res.t2.toFixed(2)} s`;

    el.funFact.textContent = r.fact;
    if (state.shared && state.shared.active) {
      el.btnNext.textContent = state.roundIdx < 4 ? 'NEXT REPLAY →' : 'BACK TO SCORECARD →';
      if (el.btnSlipBackToCard) el.btnSlipBackToCard.style.display = 'inline-flex';
    } else {
      el.btnNext.textContent = state.roundIdx < 4 ? 'NEXT ROUND →' : 'VIEW FINAL SCORECARD →';
      if (el.btnSlipBackToCard) el.btnSlipBackToCard.style.display = 'none';
    }

    if (playSfx) playTierChord(res.score);
    updateHeaderUI();

    // Double-frame redraw guard against Chrome layout/backing-store invalidation
    requestAnimationFrame(() => {
      resizeAllCanvases(true);
      requestAnimationFrame(() => {
        resizeAllCanvases(true);
      });
    });
  }

  /* =====================================================================
     11. FINAL SCORECARD, STATS & SHARE CARD
     ===================================================================== */
  function recomputeDailyStats() {
    const completedKeys = Object.keys(store.daily).filter((k) => store.daily[k] && store.daily[k].completed);
    const played = completedKeys.length;
    let bestScore = 0;
    let sumScore = 0;
    const issueSet = new Set();

    completedKeys.forEach((k) => {
      const tot = store.daily[k].total || 0;
      sumScore += tot;
      if (tot > bestScore) bestScore = tot;
      issueSet.add(dateKeyToIssue(k));
    });

    const todayIssue = dateKeyToIssue(getTodayKey());
    let cursor = issueSet.has(todayIssue) ? todayIssue : todayIssue - 1;
    let streak = 0;
    while (cursor >= 1 && issueSet.has(cursor)) {
      streak++;
      cursor--;
    }

    store.stats = {
      played,
      streak,
      bestStreak: Math.max(store.stats?.bestStreak || 0, streak),
      bestScore,
      avgScore: played > 0 ? Math.round(sumScore / played) : 0
    };
  }

  function showFinalScreen() {
    cancelAnimationFrame(state.rafId);
    state.raceToken++;
    state.phase = 'final';
    el.gameArea.style.display = 'none';
    el.finalPanel.classList.add('show');
    if (el.replayBanner) el.replayBanner.style.display = 'none';
    if (el.sharedRunBadge) el.sharedRunBadge.style.display = 'none';
    if (el.spoilerShield) el.spoilerShield.style.display = 'none';
    if (el.sharedCompareBar) el.sharedCompareBar.style.display = 'none';
    if (el.finalScore) el.finalScore.style.display = 'block';
    if (el.finalRank) el.finalRank.style.display = 'inline-block';
    if (el.summaryList) el.summaryList.style.display = 'flex';
    if (el.streakBar) el.streakBar.style.display = 'grid';
    if (el.finalActionsNormal) el.finalActionsNormal.style.display = 'flex';
    if (el.finalActionsShared) el.finalActionsShared.style.display = 'none';

    const total = state.results.reduce((sum, item) => sum + (item ? item.score : 0), 0);

    if (state.mode === 'daily') {
      store.daily[state.dateKey] = {
        completed: true,
        total,
        results: state.results.slice()
      };
      recomputeDailyStats();
      saveStore();

      const [y, m, d] = state.dateKey.split('-').map(Number);
      const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
      el.finalIssue.textContent = `TIE IT UP #${dateKeyToIssue(state.dateKey)} · ${months[m - 1]} ${d}, ${y}`;
    } else {
      el.finalIssue.textContent = 'TIE IT UP · ENDLESS PRACTICE';
    }

    el.finalScore.textContent = `${total} / 500`;

    el.finalRank.textContent = getRankLabel(total);

    el.statPlayed.textContent = store.stats?.played || 0;
    el.statStreak.textContent = store.stats?.streak || 0;
    el.statBest.textContent = store.stats?.bestScore || total;

    el.summaryList.innerHTML = '';
    state.results.forEach((res, idx) => {
      const row = document.createElement('div');
      row.className = 'summary-row';
      const badge = getTierMeta(res.score).emoji;
      const rLabel = idx === 4 ? 'R5 CATCH-UP' : `R${idx + 1}`;
      row.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px; min-width:0;">
          <span class="font-mono" style="font-size:11px; font-weight:700; color:var(--ink-muted); white-space:nowrap;">${rLabel}</span>
          <span>${badge}</span>
          <span style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${res.lane1Name} vs ${res.lane2Name}</span>
        </div>
        <span class="summary-score">${res.score}</span>
      `;
      el.summaryList.appendChild(row);
    });

    if (window.TieItUpShare && window.TieItUpShare.updatePendingCompareButton) {
      window.TieItUpShare.updatePendingCompareButton();
    }

    updateHeaderUI();
  }

  function buildShareText() {
    const total = state.results.reduce((sum, item) => sum + (item ? item.score : 0), 0);
    const header = state.mode === 'daily'
      ? `TIE IT UP #${dateKeyToIssue(state.dateKey)} — ${total}/500`
      : `TIE IT UP (Practice) — ${total}/500`;

    const lines = state.results.map((res, idx) => {
      const sq = getTierMeta(res.score).emoji;
      const slot = res.score >= 96
        ? 2
        : Math.max(0, Math.min(4, Math.round(2 + Math.max(-1, Math.min(1, res.signedErr || 0)) * 2)));
      let strip = '';
      for (let s = 0; s < 5; s++) strip += s === slot ? '🏁' : '━';
      const tag = idx === 4 ? 'R5' : `R${idx + 1}`;
      return `${tag}. ${sq}${strip} ${String(res.score).padStart(3, ' ')}`;
    });

    return `${header}\n${lines.join('\n')}`;
  }

  function copyShareText() {
    const text = buildShareText();
    trackEvent('share', {
      method: 'copy_text',
      content_type: getAnalyticsMode(),
      item_id: state.mode === 'daily' ? String(dateKeyToIssue(state.dateKey)) : 'practice'
    });
    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      showToast(ok ? 'Share card copied!' : 'Copy failed.');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('Share card copied!')).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  /* =====================================================================
     12. ARCHIVE CALENDAR & STATS MODALS
     ===================================================================== */
  function renderArchiveCalendar() {
    const months = ['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];
    el.calMonthLabel.textContent = `${months[state.calMonth]} ${state.calYear}`;

    const todayKey = getTodayKey();
    const todayIssue = dateKeyToIssue(todayKey);
    const firstDay = new Date(state.calYear, state.calMonth, 1).getDay();
    const daysInMonth = new Date(state.calYear, state.calMonth + 1, 0).getDate();

    el.calGrid.innerHTML = '';
    for (let i = 0; i < firstDay; i++) {
      const empty = document.createElement('div');
      empty.className = 'cal-day empty';
      el.calGrid.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${state.calYear}-${String(state.calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const issue = dateKeyToIssue(key);
      const btn = document.createElement('button');
      btn.className = 'cal-day';

      const unlocked = issue >= 1 && issue <= todayIssue;
      if (!unlocked) {
        btn.classList.add('locked');
        btn.disabled = true;
        btn.innerHTML = `<span class="cal-num">${d}</span>`;
      } else {
        const rec = store.daily[key];
        if (state.mode === 'daily' && state.dateKey === key) btn.classList.add('active-day');
        let meta = `#${issue}`;
        if (rec && rec.completed) {
          meta = `${rec.total}`;
          if (rec.total >= 475) btn.classList.add('done-gold');
          else if (rec.total >= 435) btn.classList.add('done-purple');
          else if (rec.total >= 375) btn.classList.add('done-red');
          else if (rec.total >= 300) btn.classList.add('done-blue');
          else btn.classList.add('done-miss');
        } else if (rec && rec.results && rec.results.length > 0) {
          meta = `${rec.results.length}/5`;
          btn.classList.add('in-prog');
        }
        btn.innerHTML = `<span class="cal-num">${d}</span><span class="cal-meta">${meta}</span>`;
        btn.addEventListener('click', () => {
          el.modalArchive.classList.remove('open');
          trackEvent('mode_selected', {
            game_mode: key === todayKey ? 'daily' : 'archive',
            issue_number: issue
          });
          loadDaily(key);
        });
      }
      el.calGrid.appendChild(btn);
    }

    const isMinMonth = state.calYear === 2026 && state.calMonth === 11;
    const [ty, tm] = todayKey.split('-').map(Number);
    const isMaxMonth = state.calYear === ty && state.calMonth === (tm - 1);
    el.btnCalPrev.disabled = isMinMonth;
    el.btnCalNext.disabled = isMaxMonth;
  }

  function openStatsModal() {
    recomputeDailyStats();
    el.mStatPlayed.textContent = store.stats.played || 0;
    el.mStatStreak.textContent = store.stats.streak || 0;
    el.mStatBestStreak.textContent = store.stats.bestStreak || 0;
    el.mStatAvg.textContent = store.stats.avgScore || 0;
    el.mStatBest.textContent = store.stats.bestScore || 0;

    const buckets = [
      { label: '475–500', min: 475, max: 500, count: 0, color: '#F7CA44', text: '#181715' },
      { label: '435–474', min: 435, max: 474, count: 0, color: '#9333EA', text: '#FFFDF9' },
      { label: '375–434', min: 375, max: 434, count: 0, color: '#DC2626', text: '#FFFDF9' },
      { label: '300–374', min: 300, max: 374, count: 0, color: '#2563EB', text: '#FFFDF9' },
      { label: '0–299',   min: 0,   max: 299, count: 0, color: '#57534E', text: '#FFFDF9' }
    ];

    Object.values(store.daily).forEach((rec) => {
      if (rec && rec.completed) {
        const b = buckets.find((x) => rec.total >= x.min && rec.total <= x.max);
        if (b) b.count++;
      }
    });

    const maxCount = Math.max(1, ...buckets.map((b) => b.count));
    el.statsDistWrap.innerHTML = buckets.map((b) => {
      const pct = Math.max(8, Math.round((b.count / maxCount) * 100));
      return `
        <div class="dist-row">
          <span class="dist-label">${b.label}</span>
          <div class="dist-track">
            <div class="dist-fill" style="width:${b.count ? pct : 8}%; background:${b.color}; color:${b.text};">${b.count}</div>
          </div>
        </div>
      `;
    }).join('');

    el.modalStats.classList.add('open');
  }

  /* =====================================================================
     13. EVENT LISTENERS & KEYBOARD SHORTCUTS
     ===================================================================== */
  function nudge(delta) {
    if (state.phase !== 'setup') return;
    const r = state.rounds[state.roundIdx];
    if (!r) return;
    if (r.type === 'catchup') {
      setPosition('finish', state.finishDist + delta, true);
    } else if (state.activeTarget === 'lane1') {
      setPosition('lane1', state.start1 + delta, true);
    } else {
      setPosition('lane2', state.start2 + delta, true);
    }
  }

  function selectLane(laneKey) {
    if (state.rounds[state.roundIdx]?.type === 'headstart' && state.phase === 'setup') {
      state.activeTarget = laneKey;
      updateSelectionUI();
      drawTrack();
    }
  }

  el.cardLane1.addEventListener('click', () => selectLane('lane1'));
  el.cardLane2.addEventListener('click', () => selectLane('lane2'));
  el.btnSelectL1.addEventListener('click', () => selectLane('lane1'));
  el.btnSelectL2.addEventListener('click', () => selectLane('lane2'));

  el.btnStepM10.addEventListener('click', () => nudge(-10));
  el.btnStepM1.addEventListener('click', () => nudge(-1));
  el.btnStepP1.addEventListener('click', () => nudge(1));
  el.btnStepP10.addEventListener('click', () => nudge(10));

  el.btnReset.addEventListener('click', () => {
    if (state.phase !== 'setup') return;
    const r = state.rounds[state.roundIdx];
    if (r.type === 'catchup') {
      state.finishDist = r.trackLen;
    } else {
      state.start1 = 0; state.start2 = 0;
      state.pos1 = 0; state.pos2 = 0;
    }
    playTick(480);
    updateSelectionUI();
    drawTrack();
  });

  el.btnRace.addEventListener('click', () => {
    if (state.phase === 'setup') runRaceAnimation(false);
  });

  el.btnReplay.addEventListener('click', () => {
    if (state.phase !== 'reveal') return;
    if (state.shared && state.shared.active && window.TieItUpShare) {
      window.TieItUpShare.playReplayRound(state.roundIdx);
    } else {
      runRaceAnimation(true);
    }
  });

  el.btnNext.addEventListener('click', () => {
    if (state.phase !== 'reveal') return;
    if (state.shared && state.shared.active && window.TieItUpShare) {
      window.TieItUpShare.nextReplayRound();
    } else if (state.roundIdx < 4) {
      setupRound(state.roundIdx + 1);
    } else {
      showFinalScreen();
    }
  });

  el.btnCopyShare.addEventListener('click', () => {
    if (window.TieItUpShare && window.TieItUpShare.shareCurrentRun) {
      window.TieItUpShare.shareCurrentRun();
    } else {
      copyShareText();
    }
  });
  el.btnPlayPractice.addEventListener('click', () => {
    trackEvent('mode_selected', { game_mode: 'practice', source: 'scorecard' });
    startPractice();
  });
  el.btnArchiveToPractice.addEventListener('click', () => {
    el.modalArchive.classList.remove('open');
    trackEvent('mode_selected', { game_mode: 'practice', source: 'archive_modal' });
    startPractice();
  });

  function openArchive() {
    const [y, m] = state.dateKey.split('-').map(Number);
    state.calYear = y;
    state.calMonth = m - 1;
    renderArchiveCalendar();
    el.modalArchive.classList.add('open');
  }

  el.btnArchive.addEventListener('click', openArchive);
  el.issueBadge.addEventListener('click', openArchive);
  el.btnPlayArchive.addEventListener('click', openArchive);
  el.btnStats.addEventListener('click', openStatsModal);

  el.btnCalPrev.addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear -= 1; }
    renderArchiveCalendar();
  });

  el.btnCalNext.addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear += 1; }
    renderArchiveCalendar();
  });

  el.btnUnit.addEventListener('click', () => {
    store.unit = store.unit === 'kmh' ? 'mph' : 'kmh';
    saveStore();
    updateHeaderUI();
    if (state.phase === 'reveal') showRevealSlip(state.results[state.roundIdx], false);
  });

  el.btnSound.addEventListener('click', () => {
    store.sound = !store.sound;
    saveStore();
    updateHeaderUI();
    if (store.sound) playTick();
  });

  if (el.btnTheme) {
    el.btnTheme.addEventListener('click', () => {
      const next = getResolvedTheme() === 'dark' ? 'light' : 'dark';
      store.theme = next;
      saveStore();
      applyTheme(true);
      playTick(next === 'dark' ? 520 : 720);
      trackEvent('theme_toggled', { theme: next });
    });
  }

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      if (store.theme !== 'dark' && store.theme !== 'light') {
        applyTheme(true);
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', onSystemThemeChange);
    else if (mq.addListener) mq.addListener(onSystemThemeChange);
  }

  el.btnHelp.addEventListener('click', () => el.modalHelp.classList.add('open'));

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.getAttribute('data-close')).classList.remove('open');
    });
  });

  [el.modalArchive, el.modalStats, el.modalHelp].forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.remove('open');
    });
  });

  window.addEventListener('keydown', (e) => {
    if (el.modalArchive.classList.contains('open') || el.modalStats.classList.contains('open') || el.modalHelp.classList.contains('open')) {
      if (e.key === 'Escape') {
        el.modalArchive.classList.remove('open');
        el.modalStats.classList.remove('open');
        el.modalHelp.classList.remove('open');
      }
      return;
    }
    if (state.phase === 'setup') {
      if (e.key === 'ArrowLeft') { e.preventDefault(); nudge(e.shiftKey ? -10 : -1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); nudge(e.shiftKey ? 10 : 1); }
      else if (e.key === 'Tab' && state.rounds[state.roundIdx]?.type === 'headstart') {
        e.preventDefault();
        selectLane(state.activeTarget === 'lane1' ? 'lane2' : 'lane1');
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        runRaceAnimation(false);
      }
    } else if (state.phase === 'reveal' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      if (state.shared && state.shared.active && window.TieItUpShare) {
        window.TieItUpShare.nextReplayRound();
      } else if (state.roundIdx < 4) {
        setupRound(state.roundIdx + 1);
      } else {
        showFinalScreen();
      }
    }
  });

  window.addEventListener('resize', () => resizeAllCanvases(true));

  if (typeof ResizeObserver !== 'undefined') {
    const trackObserver = new ResizeObserver(() => resizeAllCanvases(true));
    trackObserver.observe(el.trackCanvas);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resizeAllCanvases(true);
  });

  window.__TIE_IT_UP__ = {
    state,
    el,
    getStore: () => store,
    CONTENDERS,
    EPOCH_UTC,
    getDailyMatchups,
    trackLenForPair,
    buildComparisonFact,
    dateKeyToIssue,
    issueToDateKey,
    formatIssueShort,
    getTodayKey,
    getTierMeta,
    getContenderSVG,
    showToast,
    trackEvent,
    getAnalyticsMode,
    computeRoundResultFrom,
    loadDaily,
    startPractice,
    startCustomPractice,
    setupRound,
    runRaceAnimation,
    showRevealSlip,
    showFinalScreen,
    updateHeaderUI,
    updateSelectionUI,
    drawTrack,
    resizeAllCanvases,
    cancelAnimation: () => {
      cancelAnimationFrame(state.rafId);
      state.raceToken++;
    }
  };

  applyTheme(false);

  window.addEventListener('load', () => {
    applyTheme(false);
    preloadSVGs();
    if (window.TieItUpShare && window.TieItUpShare.initFromURL()) {
      return;
    }
    loadDaily(getTodayKey());
  });
})();
