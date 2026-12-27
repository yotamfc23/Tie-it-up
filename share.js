(() => {
  'use strict';

  const G = window.__TIE_IT_UP__;
  if (!G) return;

  const {
    state,
    el,
    getStore,
    CONTENDERS,
    getDailyMatchups,
    trackLenForPair,
    buildComparisonFact,
    dateKeyToIssue,
    issueToDateKey,
    getTodayKey,
    getTierMeta,
    getContenderSVG,
    showToast,
    trackEvent,
    getAnalyticsMode,
    computeRoundResultFrom,
    loadDaily,
    startCustomPractice,
    runRaceAnimation,
    updateHeaderUI,
    updateSelectionUI,
    resizeAllCanvases,
    cancelAnimation
  } = G;

  const FORMAT_VERSION = 1;
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const FALLBACK_ORIGIN = 'https://tieitup.fun/';

  let replayPreviewTimer = null;
  let pendingSharedChallenge = null;

  /* =====================================================================
     1. BIT-PACKER, CRC-8, XOR SCRAMBLER & BASE64URL CODEC
     ===================================================================== */
  class BitWriter {
    constructor() {
      this.bytes = [];
      this.cur = 0;
      this.bits = 0;
    }
    write(val, numBits) {
      const v = val >>> 0;
      for (let i = numBits - 1; i >= 0; i--) {
        this.cur = (this.cur << 1) | ((v >>> i) & 1);
        this.bits++;
        if (this.bits === 8) {
          this.bytes.push(this.cur);
          this.cur = 0;
          this.bits = 0;
        }
      }
    }
    finish() {
      if (this.bits > 0) {
        this.bytes.push(this.cur << (8 - this.bits));
        this.cur = 0;
        this.bits = 0;
      }
      return new Uint8Array(this.bytes);
    }
  }

  class BitReader {
    constructor(bytes) {
      this.bytes = bytes;
      this.byteIdx = 0;
      this.bitIdx = 0;
    }
    hasBits(numBits) {
      const totalBits = this.bytes.length * 8;
      const usedBits = this.byteIdx * 8 + this.bitIdx;
      return usedBits + numBits <= totalBits;
    }
    read(numBits) {
      if (!this.hasBits(numBits)) return null;
      let out = 0;
      for (let i = 0; i < numBits; i++) {
        const b = (this.bytes[this.byteIdx] >>> (7 - this.bitIdx)) & 1;
        out = (out << 1) | b;
        this.bitIdx++;
        if (this.bitIdx === 8) {
          this.bitIdx = 0;
          this.byteIdx++;
        }
      }
      return out >>> 0;
    }
  }

  function crc8(bytes) {
    let crc = 0x5B;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let b = 0; b < 8; b++) {
        crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 0xFF) : ((crc << 1) & 0xFF);
      }
    }
    return crc & 0xFF;
  }

  function saltFromPayload(bytes) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 16777619) >>> 0;
    }
    return ((h ^ (h >>> 16) ^ (h >>> 8)) & 0xFF) || 0xA5;
  }

  function xorScramble(bytes, salt) {
    let a = (0x5A17C0DE ^ Math.imul(salt & 0xFF, 2654435761)) >>> 0;
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const mask = ((t ^ (t >>> 14)) >>> 0) & 0xFF;
      out[i] = bytes[i] ^ mask;
    }
    return out;
  }

  function toBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(str) {
    if (!str || typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
    let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    try {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) {
      return null;
    }
  }

  function clamp11(n) {
    return Math.max(0, Math.min(2047, Math.round(Number(n) || 0)));
  }

  function writeHeadStartPlacement(bw, start1, start2) {
    const s1 = clamp11(start1);
    const s2 = clamp11(start2);
    if (s1 === 0 && s2 === 0) {
      bw.write(0, 2);
    } else if (s2 === 0) {
      bw.write(1, 2);
      bw.write(s1, 11);
    } else if (s1 === 0) {
      bw.write(2, 2);
      bw.write(s2, 11);
    } else {
      bw.write(3, 2);
      bw.write(s1, 11);
      bw.write(s2, 11);
    }
  }

  function readHeadStartPlacement(br) {
    const mode = br.read(2);
    if (mode === null) return null;
    if (mode === 0) return { start1: 0, start2: 0 };
    if (mode === 1) {
      const s1 = br.read(11);
      return s1 === null ? null : { start1: s1, start2: 0 };
    }
    if (mode === 2) {
      const s2 = br.read(11);
      return s2 === null ? null : { start1: 0, start2: s2 };
    }
    const s1 = br.read(11);
    const s2 = br.read(11);
    return (s1 === null || s2 === null) ? null : { start1: s1, start2: s2 };
  }

  const contenderIndexMap = new Map();
  CONTENDERS.forEach((c, idx) => contenderIndexMap.set(c.id, idx));

  function getRankMeta(total) {
    if (total >= 475) return { upper: 'OLYMPIC PHOTO JUDGE', title: 'Olympic Photo Judge' };
    if (total >= 435) return { upper: 'CHIEF STEWARD',       title: 'Chief Steward' };
    if (total >= 375) return { upper: 'TRACK VETERAN',       title: 'Track Veteran' };
    if (total >= 290) return { upper: 'PACER',               title: 'Pacer' };
    return                   { upper: 'ROOKIE TIMER',        title: 'Rookie Timer' };
  }

  function encodeRun(mode, dateKey, rounds, results) {
    if (!Array.isArray(rounds) || rounds.length < 5 || !Array.isArray(results) || results.length < 5) {
      return null;
    }

    const bw = new BitWriter();
    bw.write(FORMAT_VERSION, 4);

    if (mode === 'daily') {
      const issueNum = Math.max(1, Math.min(16383, dateKeyToIssue(dateKey)));
      bw.write(0, 1); // mode 0 = daily
      bw.write(issueNum, 14);
      for (let i = 0; i < 4; i++) {
        const res = results[i] || {};
        writeHeadStartPlacement(bw, res.start1 ?? 0, res.start2 ?? 0);
      }
      const r5Res = results[4] || {};
      bw.write(clamp11(r5Res.finishDist ?? rounds[4].trackLen), 11);
    } else {
      bw.write(1, 1); // mode 1 = practice
      for (let i = 0; i < 4; i++) {
        const r = rounds[i];
        const res = results[i] || {};
        const i1 = contenderIndexMap.get(r.lane1.id);
        const i2 = contenderIndexMap.get(r.lane2.id);
        if (i1 === undefined || i2 === undefined || i1 > 255 || i2 > 255) return null;
        bw.write(i1, 8);
        bw.write(i2, 8);
        writeHeadStartPlacement(bw, res.start1 ?? 0, res.start2 ?? 0);
      }
      const r5 = rounds[4];
      const r5Res = results[4] || {};
      const i1 = contenderIndexMap.get(r5.lane1.id);
      const i2 = contenderIndexMap.get(r5.lane2.id);
      if (i1 === undefined || i2 === undefined || i1 > 255 || i2 > 255) return null;
      bw.write(i1, 8);
      bw.write(i2, 8);
      bw.write(clamp11(r5.headStart ?? 0), 11);
      bw.write(clamp11(r5Res.finishDist ?? r5.trackLen), 11);
    }

    const payload = bw.finish();
    const salt = saltFromPayload(payload);
    const check = crc8(payload);
    const scrambled = xorScramble(payload, salt);

    const packet = new Uint8Array(2 + scrambled.length);
    packet[0] = salt;
    packet[1] = check;
    packet.set(scrambled, 2);

    return toBase64Url(packet);
  }

  function decodeRun(code) {
    const packet = fromBase64Url(code);
    if (!packet || packet.length < 6) return null;

    const salt = packet[0];
    const check = packet[1];
    const scrambled = packet.subarray(2);
    const payload = xorScramble(scrambled, salt);

    if (crc8(payload) !== check) return null;

    const br = new BitReader(payload);
    const version = br.read(4);
    if (version !== FORMAT_VERSION) return null;

    const modeBit = br.read(1);
    if (modeBit === null) return null;

    let mode, issueNum = null, dateKey = null;
    const rounds = [];
    const placements = [];

    if (modeBit === 0) {
      mode = 'daily';
      issueNum = br.read(14);
      const todayIssue = dateKeyToIssue(getTodayKey());
      // Allow +1 day tolerance for international timezone differences
      if (!issueNum || issueNum < 1 || issueNum > todayIssue + 1) return null;
      dateKey = issueToDateKey(issueNum);

      const dailyRounds = getDailyMatchups(issueNum);
      if (!dailyRounds || dailyRounds.length < 5) return null;

      for (let i = 0; i < 4; i++) {
        const r = dailyRounds[i];
        const p = readHeadStartPlacement(br);
        if (!p) return null;
        const maxPos = Math.round(r.trackLen * 0.94);
        const s1 = Math.max(0, Math.min(maxPos, p.start1));
        const s2 = Math.max(0, Math.min(maxPos, p.start2));
        rounds.push({ ...r, lane1: { ...r.lane1 }, lane2: { ...r.lane2 } });
        placements.push({ start1: s1, start2: s2, finishDist: r.trackLen });
      }

      const r5 = dailyRounds[4];
      const fDistRaw = br.read(11);
      if (fDistRaw === null) return null;
      const minD = Math.min(r5.trackLen - 2, Math.round(r5.headStart + r5.trackLen * 0.05));
      const fDist = Math.max(minD, Math.min(r5.trackLen, fDistRaw));
      rounds.push({ ...r5, lane1: { ...r5.lane1 }, lane2: { ...r5.lane2 } });
      placements.push({ start1: r5.start1, start2: r5.start2, finishDist: fDist });
    } else {
      mode = 'practice';
      for (let i = 0; i < 4; i++) {
        const i1 = br.read(8);
        const i2 = br.read(8);
        const p = readHeadStartPlacement(br);
        if (i1 === null || i2 === null || !p) return null;
        if (i1 >= CONTENDERS.length || i2 >= CONTENDERS.length || i1 === i2) return null;
        const lane1 = { ...CONTENDERS[i1] };
        const lane2 = { ...CONTENDERS[i2] };
        const trackLen = trackLenForPair(lane1, lane2);
        const maxPos = Math.round(trackLen * 0.94);
        const s1 = Math.max(0, Math.min(maxPos, p.start1));
        const s2 = Math.max(0, Math.min(maxPos, p.start2));
        rounds.push({
          type: 'headstart',
          id: `${lane1.id}|${lane2.id}`,
          trackLen,
          lane1,
          lane2,
          fact: buildComparisonFact(lane1, lane2)
        });
        placements.push({ start1: s1, start2: s2, finishDist: trackLen });
      }

      const i1 = br.read(8);
      const i2 = br.read(8);
      const headStart = br.read(11);
      const fDistRaw = br.read(11);
      if (i1 === null || i2 === null || headStart === null || fDistRaw === null) return null;
      if (i1 >= CONTENDERS.length || i2 >= CONTENDERS.length || i1 === i2) return null;

      const lane1 = { ...CONTENDERS[i1] };
      const lane2 = { ...CONTENDERS[i2] };
      const vFast = Math.max(lane1.v, lane2.v);
      const vSlow = Math.min(lane1.v, lane2.v);
      if (vFast <= vSlow) return null;

      const trackLen = trackLenForPair(lane1, lane2);
      if (headStart <= 0 || headStart >= trackLen) return null;

      const fasterLane = lane1.v >= lane2.v ? 1 : 2;
      const start1 = fasterLane === 1 ? 0 : headStart;
      const start2 = fasterLane === 2 ? 0 : headStart;
      const idealFinish = headStart * vFast / (vFast - vSlow);
      const minD = Math.min(trackLen - 2, Math.round(headStart + trackLen * 0.05));
      const fDist = Math.max(minD, Math.min(trackLen, fDistRaw));

      rounds.push({
        type: 'catchup',
        id: `${lane1.id}|${lane2.id}`,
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
      });
      placements.push({ start1, start2, finishDist: fDist });
    }

    const results = rounds.map((r, idx) => {
      const p = placements[idx];
      return computeRoundResultFrom(r, p.start1, p.start2, p.finishDist);
    });
    const total = results.reduce((sum, res) => sum + res.score, 0);
    const rank = getRankMeta(total);

    return {
      mode,
      issueNum,
      dateKey,
      rounds,
      placements,
      results,
      total,
      rankUpper: rank.upper,
      rankTitle: rank.title,
      code
    };
  }

  /* =====================================================================
     2. LINK-ONLY SHARE COPY
     ===================================================================== */
  function buildShareUrl(code) {
    if (window.location && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
      const base = `${window.location.origin}${window.location.pathname}`;
      return `${base}?r=${code}`;
    }
    return `${FALLBACK_ORIGIN}?r=${code}`;
  }

  function copyToClipboard(text, toastMsg) {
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
      showToast(ok ? toastMsg : 'Copy failed.');
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(toastMsg)).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  function shareCurrentRun() {
    const code = encodeRun(state.mode, state.dateKey, state.rounds, state.results);
    if (!code) {
      showToast('Could not generate share link.');
      return;
    }
    copyToClipboard(buildShareUrl(code), 'Link copied!');
    if (trackEvent) {
      trackEvent('share', {
        method: 'copy_link',
        content_type: getAnalyticsMode ? getAnalyticsMode() : state.mode,
        item_id: state.mode === 'daily' ? String(dateKeyToIssue(state.dateKey)) : 'practice'
      });
    }
  }

  function cleanShareParamFromURL() {
    try {
      if (!window.history || !window.history.replaceState) return;
      const url = new URL(window.location.href);
      if (!url.searchParams.has('r')) return;
      url.searchParams.delete('r');
      const cleaned = url.pathname + (url.search ? url.search : '') + (url.hash ? url.hash : '');
      window.history.replaceState(null, '', cleaned);
    } catch (e) {}
  }

  /* =====================================================================
     3. SHARED SCORECARD LANDING VIEW & SPOILER SHIELD
     ===================================================================== */
  function cancelReplayTimers() {
    if (replayPreviewTimer) {
      clearTimeout(replayPreviewTimer);
      replayPreviewTimer = null;
    }
    cancelAnimation();
  }

  function formatIssueLong(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    return `TIE IT UP #${dateKeyToIssue(dateKey)} · ${MONTHS[m - 1]} ${d}, ${y}`;
  }

  function roundsSignature(rounds) {
    if (!Array.isArray(rounds) || rounds.length < 5) return '';
    return rounds.map((r) => `${r.lane1?.id}:${r.lane2?.id}:${r.headStart || 0}`).join('|');
  }

  function hasViewerCompletedShared(shared) {
    if (!shared) return false;
    if (shared.mode === 'daily' && shared.dateKey) {
      const rec = getStore().daily[shared.dateKey];
      return Boolean(rec && rec.completed);
    }
    if (shared.mode === 'practice' && pendingSharedChallenge && pendingSharedChallenge.code === shared.code) {
      return Boolean(pendingSharedChallenge.viewerCompletedPractice);
    }
    return false;
  }

  function showSharedScorecard() {
    const shared = state.shared;
    if (!shared || !shared.active) return;

    cancelReplayTimers();
    state.phase = 'final';
    state.rounds = shared.rounds;
    state.results = shared.results;
    state.mode = shared.mode;
    if (shared.dateKey) state.dateKey = shared.dateKey;

    el.gameArea.style.display = 'none';
    if (el.replayBanner) el.replayBanner.style.display = 'none';
    el.finalPanel.classList.add('show');

    // Toggle shared header badge & hide personal streak bar / normal actions
    if (el.sharedRunBadge) {
      el.sharedRunBadge.textContent = shared.mode === 'daily'
        ? 'SHARED RUN · CHALLENGE CARD'
        : 'SHARED PRACTICE · CHALLENGE CARD';
      el.sharedRunBadge.style.display = 'inline-block';
    }
    if (el.streakBar) el.streakBar.style.display = 'none';
    if (el.finalPbBadge) el.finalPbBadge.style.display = 'none';
    if (el.nextIssueStrip) el.nextIssueStrip.style.display = 'none';
    if (el.finalActionsNormal) el.finalActionsNormal.style.display = 'none';

    el.finalIssue.textContent = shared.mode === 'daily'
      ? formatIssueLong(shared.dateKey)
      : 'TIE IT UP · ENDLESS PRACTICE';

    const store = getStore();
    const ownDaily = (shared.mode === 'daily' && shared.dateKey) ? store.daily[shared.dateKey] : null;
    const ownCompleted = hasViewerCompletedShared(shared);
    const ownInProgress = Boolean(shared.mode === 'daily' && ownDaily && !ownDaily.completed && Array.isArray(ownDaily.results) && ownDaily.results.length > 0);

    // If the viewer has NOT completed this issue/set yet and hasn't clicked Reveal, show the Spoiler Shield
    if (shared.spoilerHidden && !ownCompleted) {
      if (el.finalScore) el.finalScore.style.display = 'none';
      if (el.finalRank) el.finalRank.style.display = 'none';
      if (el.sharedCompareBar) el.sharedCompareBar.style.display = 'none';
      if (el.summaryList) el.summaryList.style.display = 'none';
      if (el.finalActionsShared) el.finalActionsShared.style.display = 'none';

      if (el.spoilerShield) {
        const isDaily = shared.mode === 'daily';
        const isToday = isDaily && shared.dateKey === getTodayKey();
        const titleText = isDaily
          ? (isToday ? "PLAY TODAY'S GAME FIRST?" : `PLAY ISSUE #${shared.issueNum} FIRST?`)
          : 'PLAY THIS PRACTICE SET FIRST?';
        const descText = isDaily
          ? `Someone shared their Issue #${shared.issueNum} run with you. Their score, matchups, and replay are hidden so you can play without spoilers.`
          : 'Someone shared a 5-round practice run with you. Their score, matchups, and replay are hidden so you can play it spoiler-free first.';
        const playBtnText = isDaily
          ? (ownInProgress ? `CONTINUE ISSUE #${shared.issueNum}` : `PLAY ISSUE #${shared.issueNum} YOURSELF`)
          : 'PLAY THIS SET YOURSELF';

        el.spoilerShield.innerHTML = `
          <div class="spoiler-shield-tag">SPOILER PROTECTION ACTIVE</div>
          <h3 class="spoiler-shield-title">${titleText}</h3>
          <p class="spoiler-shield-desc">${descText}</p>
          <div class="spoiler-shield-actions">
            <button id="btnShieldPlay" class="btn btn-primary">${playBtnText}</button>
            <button id="btnShieldReveal" class="btn btn-dark">REVEAL RESULT &amp; REPLAY</button>
          </div>
          <div class="spoiler-shield-note">Revealing shows their score, all 5 matchups, and how they played.</div>
        `;
        el.spoilerShield.style.display = 'block';

        const btnShieldPlay = document.getElementById('btnShieldPlay');
        const btnShieldReveal = document.getElementById('btnShieldReveal');
        if (btnShieldPlay) btnShieldPlay.addEventListener('click', playSharedIssueYourself);
        if (btnShieldReveal) {
          btnShieldReveal.addEventListener('click', () => {
            state.shared.spoilerHidden = false;
            showSharedScorecard();
          });
        }
      }

      updateHeaderUI();
      return;
    }

    // Revealed state (either viewer already played it, or explicitly clicked Reveal)
    shared.spoilerHidden = false;
    if (el.spoilerShield) el.spoilerShield.style.display = 'none';
    if (el.finalScore) {
      el.finalScore.textContent = `${shared.total} / 500`;
      el.finalScore.style.display = 'block';
    }
    if (el.finalRank) {
      el.finalRank.textContent = shared.rankUpper;
      el.finalRank.style.display = 'inline-block';
    }
    if (el.summaryList) el.summaryList.style.display = 'flex';
    if (el.finalActionsShared) el.finalActionsShared.style.display = 'flex';

    // Personal comparison / visual rarity bar
    if (el.sharedCompareBar) {
      const miniPipsHtml = shared.results.map((res, idx) => {
        const tier = getTierMeta(res.score);
        return `<span class="shared-mini-pip ${tier.cls}" title="Round ${idx + 1}: ${res.score}">${res.score}</span>`;
      }).join('');

      let rightPillHtml = '';
      if (shared.mode === 'daily') {
        if (ownCompleted) {
          const ownTotal = ownDaily.total || 0;
          const diff = ownTotal - shared.total;
          if (diff > 0) {
            rightPillHtml = `<span class="shared-compare-pill ahead">YOUR SCORE: ${ownTotal} (+${diff} AHEAD)</span>`;
          } else if (diff < 0) {
            rightPillHtml = `<span class="shared-compare-pill behind">YOUR SCORE: ${ownTotal} (${Math.abs(diff)} BEHIND)</span>`;
          } else {
            rightPillHtml = `<span class="shared-compare-pill ahead">YOUR SCORE: ${ownTotal} (EXACT TIE!)</span>`;
          }
        } else if (ownInProgress) {
          rightPillHtml = `<span class="shared-compare-pill">YOUR RUN: ${ownDaily.results.length}/5 DONE</span>`;
        } else {
          rightPillHtml = `<span class="shared-compare-pill">UNPLAYED BY YOU</span>`;
        }
      } else if (pendingSharedChallenge && pendingSharedChallenge.code === shared.code && typeof pendingSharedChallenge.viewerPracticeTotal === 'number') {
        const ownTotal = pendingSharedChallenge.viewerPracticeTotal;
        const diff = ownTotal - shared.total;
        if (diff > 0) {
          rightPillHtml = `<span class="shared-compare-pill ahead">YOUR SCORE: ${ownTotal} (+${diff} AHEAD)</span>`;
        } else if (diff < 0) {
          rightPillHtml = `<span class="shared-compare-pill behind">YOUR SCORE: ${ownTotal} (${Math.abs(diff)} BEHIND)</span>`;
        } else {
          rightPillHtml = `<span class="shared-compare-pill ahead">YOUR SCORE: ${ownTotal} (EXACT TIE!)</span>`;
        }
      } else {
        rightPillHtml = `<span class="shared-compare-pill">5-ROUND PRACTICE SET</span>`;
      }

      el.sharedCompareBar.innerHTML = `<div class="shared-mini-pips">${miniPipsHtml}</div>${rightPillHtml}`;
      el.sharedCompareBar.style.display = 'flex';
    }

    // 5 clickable round rows with rarity-colored scores & ▶ Replay chip
    el.summaryList.innerHTML = '';
    shared.results.forEach((res, idx) => {
      const tier = getTierMeta(res.score);
      const rLabel = idx === 4 ? 'R5 CATCH-UP' : `R${idx + 1}`;
      const row = document.createElement('div');
      row.className = 'summary-row clickable';
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.title = `Watch Replay of Round ${idx + 1}`;
      row.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px; min-width:0;">
          <span class="font-mono" style="font-size:11px; font-weight:700; color:var(--ink-muted); white-space:nowrap;">${rLabel}</span>
          <span>${tier.emoji}</span>
          <span style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${res.lane1Name} vs ${res.lane2Name}</span>
        </div>
        <div class="summary-right-group">
          <span class="summary-replay-chip">▶ Replay</span>
          <span class="summary-score ${tier.cls}">${res.score}</span>
        </div>
      `;
      row.addEventListener('click', () => playReplayRound(idx));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          playReplayRound(idx);
        }
      });
      el.summaryList.appendChild(row);
    });

    // Primary CTA button copy & spoiler notice
    if (el.btnSharedPlayOwn) {
      if (shared.mode === 'daily') {
        if (ownCompleted) {
          el.btnSharedPlayOwn.textContent = `VIEW YOUR #${shared.issueNum} SCORECARD`;
        } else if (ownInProgress) {
          el.btnSharedPlayOwn.textContent = `CONTINUE YOUR #${shared.issueNum} RUN`;
        } else {
          el.btnSharedPlayOwn.textContent = 'PLAY THIS ISSUE YOURSELF';
        }
      } else {
        el.btnSharedPlayOwn.textContent = 'PLAY THIS PRACTICE SET';
      }
    }

    if (el.replaySpoilerNote) {
      if (shared.mode === 'daily' && !ownCompleted) {
        const isToday = shared.dateKey === getTodayKey();
        el.replaySpoilerNote.textContent = isToday
          ? "Watch Replay shows exact placements & answers for today's game."
          : `Watch Replay shows exact placements & answers for Issue #${shared.issueNum}.`;
        el.replaySpoilerNote.style.display = 'block';
      } else {
        el.replaySpoilerNote.style.display = 'none';
      }
    }

    updateHeaderUI();
  }

  /* =====================================================================
     4. INTERACTIVE REPLAY MODE
     ===================================================================== */
  function describeSharedPlacement(r, p) {
    if (r.type === 'catchup') {
      return `Shared placement: Finish line set to ${Math.round(p.finishDist)} m.`;
    }
    const s1 = Math.round(p.start1);
    const s2 = Math.round(p.start2);
    if (s1 > 0 && s2 > 0) {
      return `Shared placement: ${r.lane1.short} at +${s1} m & ${r.lane2.short} at +${s2} m.`;
    }
    if (s1 > 0) {
      return `Shared placement: ${r.lane1.name} given a +${s1} m head start.`;
    }
    if (s2 > 0) {
      return `Shared placement: ${r.lane2.name} given a +${s2} m head start.`;
    }
    return 'Shared placement: Both contenders left at 0 m.';
  }

  function playReplayRound(idx) {
    const shared = state.shared;
    if (!shared || !shared.active) return;

    shared.spoilerHidden = false;
    cancelReplayTimers();

    const safeIdx = Math.max(0, Math.min(4, idx));
    const r = shared.rounds[safeIdx];
    const p = shared.placements[safeIdx];

    state.rounds = shared.rounds;
    state.results = shared.results;
    state.roundIdx = safeIdx;
    state.phase = 'replay-preview';
    state.dragging = null;
    state.countdownText = '';
    state.shutterAlpha = 0;
    state.laserAlpha = 0;
    state.limitPulse = 0;

    state.start1 = p.start1;
    state.start2 = p.start2;
    state.pos1 = p.start1;
    state.pos2 = p.start2;
    state.finishDist = p.finishDist;
    state.activeTarget = r.type === 'catchup' ? 'finish' : (p.start2 >= p.start1 ? 'lane2' : 'lane1');

    el.finalPanel.classList.remove('show');
    el.gameArea.style.display = 'block';
    el.revealPanel.classList.remove('show');
    el.tierStrip.classList.remove('show');
    el.controlBar.style.display = 'none';

    if (el.replayBanner) el.replayBanner.style.display = 'flex';
    if (el.replayBannerText) {
      const tag = shared.mode === 'daily' ? `ISSUE #${shared.issueNum}` : 'PRACTICE RUN';
      el.replayBannerText.textContent = `REPLAYING SHARED RUN · ${tag} · ROUND ${safeIdx + 1}/5`;
    }

    el.instructionText.textContent = describeSharedPlacement(r, p);
    if (r.type === 'catchup') {
      el.roundTag.textContent = 'REPLAY · FINAL 5 / 5';
      el.roundTag.classList.add('final');
    } else {
      el.roundTag.textContent = `REPLAY · ROUND ${safeIdx + 1} / 5`;
      el.roundTag.classList.remove('final');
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

    // Pause briefly so the viewer sees where the friend placed each contender before SET / GO!
    replayPreviewTimer = setTimeout(() => {
      replayPreviewTimer = null;
      if (!state.shared || !state.shared.active || state.phase !== 'replay-preview') return;
      runRaceAnimation(true, true);
    }, 780);
  }

  function nextReplayRound() {
    if (!state.shared || !state.shared.active) return;
    if (state.roundIdx < 4) {
      playReplayRound(state.roundIdx + 1);
    } else {
      showSharedScorecard();
    }
  }

  function exitSharedMode(cleanUrl) {
    cancelReplayTimers();
    state.shared = null;
    if (el.replayBanner) el.replayBanner.style.display = 'none';
    if (el.btnSlipBackToCard) el.btnSlipBackToCard.style.display = 'none';
    if (el.sharedRunBadge) el.sharedRunBadge.style.display = 'none';
    if (el.spoilerShield) el.spoilerShield.style.display = 'none';
    if (el.sharedCompareBar) el.sharedCompareBar.style.display = 'none';
    if (el.finalScore) el.finalScore.style.display = 'block';
    if (el.finalRank) el.finalRank.style.display = 'inline-block';
    if (el.summaryList) el.summaryList.style.display = 'flex';
    if (el.streakBar) el.streakBar.style.display = 'grid';
    if (el.finalActionsNormal) el.finalActionsNormal.style.display = 'flex';
    if (el.finalActionsShared) el.finalActionsShared.style.display = 'none';
    if (cleanUrl) cleanShareParamFromURL();
  }

  function playSharedIssueYourself() {
    const shared = state.shared;
    if (!shared || !shared.active) return;
    // Remember this shared challenge for the current session so the player can compare right after finishing
    pendingSharedChallenge = {
      ...shared,
      active: false,
      spoilerHidden: false,
      sig: roundsSignature(shared.rounds),
      viewerCompletedPractice: pendingSharedChallenge?.code === shared.code ? pendingSharedChallenge.viewerCompletedPractice : false,
      viewerPracticeTotal: pendingSharedChallenge?.code === shared.code ? pendingSharedChallenge.viewerPracticeTotal : undefined
    };
    if (trackEvent) {
      trackEvent('shared_challenge_started', {
        game_mode: shared.mode,
        ...(shared.issueNum ? { issue_number: shared.issueNum } : {})
      });
    }
    const { mode, dateKey, rounds } = shared;
    exitSharedMode(true);
    if (mode === 'daily' && dateKey) {
      loadDaily(dateKey);
    } else {
      startCustomPractice(rounds);
    }
  }

  function updatePendingCompareButton() {
    if (!el.btnComparePending) return;
    if (!pendingSharedChallenge || (state.shared && state.shared.active)) {
      el.btnComparePending.style.display = 'none';
      return;
    }

    const isMatchingDaily = pendingSharedChallenge.mode === 'daily'
      && state.mode === 'daily'
      && state.dateKey === pendingSharedChallenge.dateKey;
    const isMatchingPractice = pendingSharedChallenge.mode === 'practice'
      && state.mode === 'practice'
      && roundsSignature(state.rounds) === pendingSharedChallenge.sig;

    if (isMatchingDaily || isMatchingPractice) {
      if (isMatchingPractice) {
        pendingSharedChallenge.viewerCompletedPractice = true;
        pendingSharedChallenge.viewerPracticeTotal = state.results.reduce((s, x) => s + (x ? x.score : 0), 0);
      }
      el.btnComparePending.textContent = `View Shared Run (${pendingSharedChallenge.total}/500)`;
      el.btnComparePending.style.display = 'inline-flex';
    } else {
      el.btnComparePending.style.display = 'none';
    }
  }

  function reopenPendingChallenge() {
    if (!pendingSharedChallenge) return;
    state.shared = {
      ...pendingSharedChallenge,
      active: true,
      spoilerHidden: false
    };
    showSharedScorecard();
  }

  /* =====================================================================
     5. URL INITIALIZATION & EVENT BINDINGS
     ===================================================================== */
  function initFromURL() {
    let code = null;
    try {
      const params = new URLSearchParams(window.location.search);
      code = params.get('r');
    } catch (e) {}

    if (!code) return false;

    const decoded = decodeRun(code.trim());
    if (!decoded) {
      cleanShareParamFromURL();
      showToast('That share link looks invalid or incomplete.');
      return false;
    }

    const alreadyPlayedDaily = decoded.mode === 'daily'
      && decoded.dateKey
      && Boolean(getStore().daily[decoded.dateKey]?.completed);

    state.shared = {
      active: true,
      spoilerHidden: !alreadyPlayedDaily,
      ...decoded
    };
    pendingSharedChallenge = {
      ...decoded,
      active: false,
      spoilerHidden: false,
      sig: roundsSignature(decoded.rounds)
    };
    if (trackEvent) {
      trackEvent('shared_link_opened', {
        game_mode: decoded.mode,
        spoiler_hidden: !alreadyPlayedDaily,
        ...(decoded.issueNum ? { issue_number: decoded.issueNum } : {})
      });
    }
    showSharedScorecard();
    return true;
  }

  if (el.btnWatchReplay) {
    el.btnWatchReplay.addEventListener('click', () => playReplayRound(0));
  }
  if (el.btnSharedPlayOwn) {
    el.btnSharedPlayOwn.addEventListener('click', playSharedIssueYourself);
  }
  if (el.btnCopySharedLink) {
    el.btnCopySharedLink.addEventListener('click', () => {
      if (!state.shared || !state.shared.active) return;
      copyToClipboard(buildShareUrl(state.shared.code), 'Link copied!');
      if (trackEvent) {
        trackEvent('share', {
          method: 'copy_link',
          content_type: 'shared_run',
          item_id: state.shared.issueNum ? String(state.shared.issueNum) : 'practice'
        });
      }
    });
  }
  if (el.btnReplayToCard) {
    el.btnReplayToCard.addEventListener('click', showSharedScorecard);
  }
  if (el.btnSlipBackToCard) {
    el.btnSlipBackToCard.addEventListener('click', showSharedScorecard);
  }
  if (el.btnReplayPlayOwn) {
    el.btnReplayPlayOwn.addEventListener('click', playSharedIssueYourself);
  }
  if (el.btnComparePending) {
    el.btnComparePending.addEventListener('click', reopenPendingChallenge);
  }

  window.TieItUpShare = {
    encodeRun,
    decodeRun,
    shareCurrentRun,
    initFromURL,
    showSharedScorecard,
    playReplayRound,
    nextReplayRound,
    playSharedIssueYourself,
    exitSharedMode,
    updatePendingCompareButton
  };
})();
