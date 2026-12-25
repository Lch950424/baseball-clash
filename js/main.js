// 主程式入口：遊戲迴圈、UI 同步、鍵盤/滑鼠/觸控輸入整合

import { TEAMS, PITCH_TYPES } from './constants.js';
import { BaseballGameEngine, loadCareerStats } from './engine.js';
import { StadiumRenderer } from './renderer.js';
import { sound } from './audio.js';

// ===== DOM 參照 =====
const canvas = document.getElementById('game-canvas');
const hudTop = document.getElementById('hud-top');
const matchupCard = document.getElementById('matchup-card');
const battingControls = document.getElementById('batting-controls');
const pitchingControls = document.getElementById('pitching-controls');
const simControls = document.getElementById('sim-controls');
const simModeLabel = document.getElementById('sim-mode-label');
const btnSimPause = document.getElementById('btn-sim-pause');
const btnSimFinishHalf = document.getElementById('btn-sim-finish-half');
const btnSimFinishGame = document.getElementById('btn-sim-finish-game');

const challengePrompt = document.getElementById('challenge-prompt');
const challengeCallType = document.getElementById('challenge-call-type');
const challengeCallDetail = document.getElementById('challenge-call-detail');
const challengeQuotaInfo = document.getElementById('challenge-quota-info');
const btnChallengeYes = document.getElementById('btn-challenge-yes');
const btnChallengeNo = document.getElementById('btn-challenge-no');

const challengeReviewHud = document.getElementById('challenge-review-hud');
const reviewFocusLabel = document.getElementById('review-focus-label');
const reviewProgressFill = document.getElementById('review-progress-fill');
const reviewVerdictStamp = document.getElementById('review-verdict-stamp');

const broadcastBadge = document.getElementById('broadcast-status-badge');
const hudChallenges = document.getElementById('hud-challenges');

const pitchSelector = document.getElementById('pitch-selector');
const pitchCursor = document.getElementById('pitch-cursor');
const pitchMeterLabel = document.getElementById('pitch-meter-label');
const statcastBadge = document.getElementById('statcast-badge');
const callBanner = document.getElementById('call-banner');
const bannerMain = document.getElementById('banner-main');
const bannerSub = document.getElementById('banner-sub');

const screenMenu = document.getElementById('screen-menu');
const screenModal = document.getElementById('screen-modal');
const modalTitle = document.getElementById('modal-title');
const linescoreTable = document.getElementById('linescore-table');
const modalStats = document.getElementById('modal-stats');
const btnResume = document.getElementById('btn-resume');

const renderer = new StadiumRenderer(canvas);
let bannerTimer = null;
let statcastTimer = null;

// ===== 選單設定狀態 =====
const menuSelection = {
  playerTeamId: 'tw',
  aiTeamId: 'jp',
  mode: '3',
  lastRegularMode: '3',
  difficulty: 'pro',
  playMode: 'manual'
};

// ===== 初始化遊戲引擎 =====
const engine = new BaseballGameEngine({
  onHudUpdate: syncHud,
  onBanner: showBanner,
  onStatcast: showStatcast,
  onGameOver: (title) => openModal(title, true)
});

// 暴露測試與檢核介面
window.__GRAND_SLAM__ = { engine, renderer };

// ===== 建置主選單與球種選擇按鈕 =====
function initMenuUI() {
  const playerWrap = document.getElementById('opt-player-team');
  const aiWrap = document.getElementById('opt-ai-team');

  const renderTeams = () => {
    playerWrap.innerHTML = '';
    aiWrap.innerHTML = '';
    TEAMS.forEach(t => {
      const pBtn = document.createElement('button');
      pBtn.className = `pill ${menuSelection.playerTeamId === t.id ? 'active' : ''}`;
      pBtn.innerHTML = `<span class="team-dot" style="background:${t.primary}"></span>${t.name}`;
      pBtn.onclick = () => {
        menuSelection.playerTeamId = t.id;
        if (menuSelection.aiTeamId === t.id) {
          menuSelection.aiTeamId = TEAMS.find(x => x.id !== t.id).id;
        }
        renderTeams();
      };
      playerWrap.appendChild(pBtn);

      const aBtn = document.createElement('button');
      aBtn.className = `pill ${menuSelection.aiTeamId === t.id ? 'active' : ''}`;
      aBtn.innerHTML = `<span class="team-dot" style="background:${t.primary}"></span>${t.name}`;
      aBtn.onclick = () => {
        menuSelection.aiTeamId = t.id;
        if (menuSelection.playerTeamId === t.id) {
          menuSelection.playerTeamId = TEAMS.find(x => x.id !== t.id).id;
        }
        renderTeams();
      };
      aiWrap.appendChild(aBtn);
    });
  };
  renderTeams();

  bindPlayModeToggle();
  bindPillGroup('opt-innings', val => {
    menuSelection.mode = val;
    if (val !== 'hr') {
      menuSelection.lastRegularMode = val;
    }
  });
  bindPillGroup('opt-difficulty', val => { menuSelection.difficulty = val; });

  // 投球球種按鈕
  pitchSelector.innerHTML = '';
  PITCH_TYPES.forEach(pt => {
    const btn = document.createElement('button');
    btn.className = `pitch-btn-item ${pt.id === 'fastball' ? 'active' : ''}`;
    btn.dataset.pitchId = pt.id;
    btn.innerHTML = `<strong>[${pt.key}] ${pt.short}</strong><small>${pt.minKmh}-${pt.maxKmh}</small>`;
    btn.onclick = () => selectPitchType(pt.id);
    pitchSelector.appendChild(btn);
  });

  refreshCareerBanner();
}

function bindPlayModeToggle() {
  const container = document.getElementById('opt-play-mode');
  const noteEl = document.getElementById('play-mode-note');
  const inningsContainer = document.getElementById('opt-innings');
  const hrBtn = inningsContainer.querySelector('.pill[data-val="hr"]');

  const applyPlayMode = (playMode) => {
    menuSelection.playMode = playMode === 'spectator' ? 'spectator' : 'manual';
    const isSpectator = menuSelection.playMode === 'spectator';

    container.querySelectorAll('.pill').forEach(btn => {
      const btnMode = btn.dataset.playMode || btn.dataset.val;
      btn.classList.toggle('active', btnMode === menuSelection.playMode);
    });

    if (noteEl) {
      noteEl.classList.toggle('hidden', !isSpectator);
    }

    if (hrBtn) {
      hrBtn.disabled = isSpectator;
      hrBtn.title = isSpectator ? '全場 AI 觀賽模式不支援全壘打大賽' : '';
      if (isSpectator && menuSelection.mode === 'hr') {
        const fallback = menuSelection.lastRegularMode || '3';
        menuSelection.mode = fallback;
        inningsContainer.querySelectorAll('.pill').forEach(b => {
          b.classList.toggle('active', b.dataset.val === fallback);
        });
      }
    }
  };

  container.querySelectorAll('.pill').forEach(btn => {
    btn.addEventListener('click', () => {
      applyPlayMode(btn.dataset.playMode || btn.dataset.val);
    });
  });

  applyPlayMode(menuSelection.playMode);
}

function bindPillGroup(containerId, onSelect) {
  const container = document.getElementById(containerId);
  container.querySelectorAll('.pill').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      container.querySelectorAll('.pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      onSelect(btn.dataset.val);
    });
  });
}

function refreshCareerBanner() {
  const c = loadCareerStats();
  document.getElementById('career-wl').textContent = `${c.wins}勝 ${c.losses}敗`;
  document.getElementById('career-hr').textContent = `${c.homeRuns} 轟`;
  document.getElementById('career-maxdist').textContent = `${c.maxHrDist} m`;
}

function selectPitchType(id) {
  engine.setPitchType(id);
  pitchSelector.querySelectorAll('.pitch-btn-item').forEach(b => {
    b.classList.toggle('active', b.dataset.pitchId === id);
  });
}

function selectSwingMode(mode) {
  engine.setSwingMode(mode);
  document.getElementById('btn-contact').classList.toggle('active', mode === 'contact');
  document.getElementById('btn-power').classList.toggle('active', mode === 'power');
}

function getCallTypeLabel(callType) {
  if (callType === 'base_play') return '接近壘包 Safe / Out 判決';
  if (callType === 'hr_foul') return '全壘打 / 界外邊界判決';
  if (callType === 'strike_zone') return '好球帶邊緣好壞球判決';
  return '爭議判決';
}

function getFocusTargetLabel(focusTarget, callType) {
  const map = {
    '1B': '一壘壘包定格檢視 (1B)',
    '2B': '二壘壘包定格檢視 (2B)',
    foul_pole: '全壘打標竿邊線檢視',
    fence_wall: '全壘打牆黃線檢視',
    k_zone: 'K-ZONE 好球帶剖面檢視'
  };
  return map[focusTarget] || getCallTypeLabel(callType);
}

function syncChallengeReviewHud(s) {
  if (!s || s.phase !== 'challenge_review' || !s.challenge) {
    challengeReviewHud.classList.add('hidden');
    return;
  }

  const ch = s.challenge;
  challengeReviewHud.classList.remove('hidden');
  reviewFocusLabel.textContent = getFocusTargetLabel(ch.focusTarget, ch.callType);

  const pct = Math.max(0, Math.min(100, ((ch.timer || 0) / (ch.duration || 3.2)) * 100));
  reviewProgressFill.style.width = `${pct.toFixed(1)}%`;

  if (ch.verdictShown) {
    reviewVerdictStamp.classList.remove('hidden', 'overturned', 'stands');
    if (ch.overturned) {
      reviewVerdictStamp.textContent = '改判 OVERTURNED';
      reviewVerdictStamp.classList.add('overturned');
    } else {
      reviewVerdictStamp.textContent = '維持原判 CALL STANDS';
      reviewVerdictStamp.classList.add('stands');
    }
  } else {
    reviewVerdictStamp.classList.add('hidden');
    reviewVerdictStamp.classList.remove('overturned', 'stands');
  }
}

// ===== HUD 同步 =====
function syncHud(s) {
  if (!s) return;

  // 隊名、徽章、色條、比分
  document.getElementById('sb-away-accent').style.background = s.awayTeam.primary;
  document.getElementById('sb-away-badge').textContent = s.awayTeam.code;
  document.getElementById('sb-away-badge').style.background = s.awayTeam.primary;
  document.getElementById('sb-away-name').textContent = s.awayTeam.name;
  document.getElementById('sb-away-score').textContent = s.isHRDerby ? s.hrCount : s.awayScore;

  document.getElementById('sb-home-accent').style.background = s.isHRDerby ? '#d97706' : s.homeTeam.primary;
  document.getElementById('sb-home-badge').textContent = s.isHRDerby ? 'HR' : s.homeTeam.code;
  document.getElementById('sb-home-badge').style.background = s.isHRDerby ? '#d97706' : s.homeTeam.primary;
  document.getElementById('sb-home-name').textContent = s.isHRDerby ? '剩餘球數' : s.homeTeam.name;
  document.getElementById('sb-home-score').textContent = s.isHRDerby ? s.hrPitchesLeft : s.homeScore;

  document.getElementById('sb-away').classList.toggle('batting-now', s.isHRDerby || s.half === 'top');
  document.getElementById('sb-home').classList.toggle('batting-now', !s.isHRDerby && s.half === 'bottom');

  // 局數
  document.getElementById('sb-half').textContent = s.isHRDerby ? '⚾' : (s.half === 'top' ? '▲' : '▼');
  document.getElementById('sb-inning-num').textContent = s.isHRDerby ? 'HR' : s.inning;

  // 壘包
  document.getElementById('hud-base-1').classList.toggle('occupied', Boolean(s.bases[0]));
  document.getElementById('hud-base-2').classList.toggle('occupied', Boolean(s.bases[1]));
  document.getElementById('hud-base-3').classList.toggle('occupied', Boolean(s.bases[2]));

  // B S O 燈號
  setDots('hud-balls', s.balls);
  setDots('hud-strikes', s.strikes);
  setDots('hud-outs', s.outs);

  // 轉播狀態標記
  const badgeText = broadcastBadge.querySelector('span');
  if (s.phase === 'challenge_review' || s.phase === 'challenge_prompt') {
    broadcastBadge.className = 'broadcast-badge review';
    badgeText.textContent = 'REVIEW';
  } else if (s.isSpectator) {
    broadcastBadge.className = 'broadcast-badge spectator';
    badgeText.textContent = 'AI SPECTATOR';
  } else if (s.sim?.active) {
    broadcastBadge.className = 'broadcast-badge sim';
    badgeText.textContent = `SIM ${s.sim.speed || 2}x`;
  } else {
    broadcastBadge.className = 'broadcast-badge live';
    badgeText.textContent = 'LIVE';
  }

  // 挑戰剩餘次數指示
  if (s.isHRDerby) {
    hudChallenges.classList.add('hidden');
  } else {
    hudChallenges.classList.remove('hidden');
    const awayCh = s.challengesLeft?.away ?? 2;
    const homeCh = s.challengesLeft?.home ?? 2;
    if (s.isSpectator) {
      hudChallenges.textContent = `挑戰 客${awayCh}/主${homeCh}`;
      hudChallenges.classList.toggle('empty', awayCh === 0 && homeCh === 0);
    } else {
      hudChallenges.textContent = `挑戰 ${awayCh}/2`;
      hudChallenges.classList.toggle('empty', awayCh === 0);
    }
  }

  // 階段標籤與播報
  const phasePill = document.getElementById('phase-pill');
  if (s.isHRDerby) {
    phasePill.textContent = '全壘打大賽';
    phasePill.className = 'phase-pill hr-derby';
  } else if (s.phase === 'challenge_review' || s.phase === 'challenge_prompt') {
    phasePill.textContent = '電視輔助判決';
    phasePill.className = 'phase-pill hr-derby';
  } else if (s.isSpectator) {
    phasePill.textContent = s.half === 'top' ? `${s.awayTeam.code} 進攻・AI觀賽` : `${s.homeTeam.code} 進攻・AI觀賽`;
    phasePill.className = 'phase-pill sim';
  } else if (s.sim?.active) {
    phasePill.textContent = `快轉防守 ${s.sim.speed || 2}x`;
    phasePill.className = 'phase-pill sim';
  } else if (s.half === 'top') {
    phasePill.textContent = '我方進攻・打擊';
    phasePill.className = 'phase-pill';
  } else {
    phasePill.textContent = '我方防守・投球';
    phasePill.className = 'phase-pill defense';
  }
  document.getElementById('ticker-text').textContent = s.tickerText;

  // 測速雷達
  document.getElementById('radar-kmh').textContent = s.lastRadar.kmh;
  document.getElementById('radar-pitch').textContent = s.lastRadar.pitchName;

  // 投打對決卡
  const batterName = engine.getCurrentBatterName();
  const pitcherInfo = engine.getCurrentPitcherInfo();
  document.getElementById('card-batter-name').textContent = batterName;
  document.getElementById('card-batter-stat').textContent = s.isHRDerby
    ? `${s.hrCount} HR`
    : engine.getBatterRecord(batterName);
  document.getElementById('card-pitcher-name').textContent = pitcherInfo.name;
  document.getElementById('card-pitcher-pitches').textContent = `${pitcherInfo.pitchCount ?? 0}球`;
  const stamBar = document.getElementById('card-pitcher-stamina');
  stamBar.style.width = `${pitcherInfo.stamina}%`;
  stamBar.style.background = pitcherInfo.stamina > 55
    ? 'linear-gradient(90deg, #22c55e, #84cc16)'
    : pitcherInfo.stamina > 30
    ? 'linear-gradient(90deg, #f59e0b, #facc15)'
    : 'linear-gradient(90deg, #ef4444, #f97316)';

  // 底部操作列切換（以 canPlayerSwing / canPlayerPitch 為準）
  const canSwing = engine.canPlayerSwing
    ? engine.canPlayerSwing()
    : (engine.isPlayerBatting() && !s.isSpectator && !s.sim?.active && s.phase !== 'game_over');
  const canPitch = engine.canPlayerPitch
    ? engine.canPlayerPitch()
    : (!engine.isPlayerBatting() && !s.isSpectator && !s.sim?.active && s.phase !== 'game_over');

  battingControls.classList.toggle('hidden', !canSwing);
  pitchingControls.classList.toggle('hidden', !canPitch);

  // 投球按鈕提示
  if (canPitch) {
    const throwBtn = document.getElementById('btn-throw');
    if (s.pitchControl.meterActive) {
      throwBtn.textContent = '出手 RELEASE!';
      pitchMeterLabel.textContent = '🔥 停在中央金色區間投出極品魔球！';
    } else {
      throwBtn.textContent = '投球 PITCH!';
      pitchMeterLabel.textContent = '點擊好球帶設定進壘點，按空白鍵或按鈕開始投球';
    }
  }

  // 模擬控制列 (#sim-controls)
  const showSimControls = Boolean(s.sim?.active) && s.phase !== 'game_over' && s.phase !== 'challenge_prompt';
  simControls.classList.toggle('hidden', !showSimControls);
  if (showSimControls) {
    simModeLabel.textContent = s.isSpectator ? '📺 全場 AI 觀賽' : '⏭ 快轉防守模擬';
    const curSpeed = s.sim.speed || 2;
    simControls.querySelectorAll('.sim-speed-btn').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.simSpeed) === curSpeed);
    });
    const isSimPaused = Boolean(s.sim.paused);
    btnSimPause.textContent = isSimPaused ? '▶ 繼續' : '⏸ 暫停';
    btnSimPause.classList.toggle('paused', isSimPaused);
    btnSimFinishGame.classList.toggle('hidden', !s.isSpectator);
  }

  // 提挑戰互動彈窗 (#challenge-prompt)
  const showChallengePrompt = s.phase === 'challenge_prompt' && Boolean(s.challenge);
  challengePrompt.classList.toggle('hidden', !showChallengePrompt);
  if (showChallengePrompt) {
    const ch = s.challenge;
    challengeCallType.textContent = ch.summary || getCallTypeLabel(ch.callType);
    challengeCallDetail.textContent = ch.detail || `原判：${ch.initialCall} — 是否提出電視輔助判決？`;
    const left = s.challengesLeft?.[ch.teamSide] ?? 0;
    challengeQuotaInfo.textContent = `剩餘挑戰 ${left}/2`;
  }

  // 重播覆核 HUD (#challenge-review-hud)
  syncChallengeReviewHud(s);
}

function setDots(id, count) {
  const dots = document.getElementById(id).querySelectorAll('i');
  dots.forEach((dot, idx) => dot.classList.toggle('on', idx < count));
}

function showBanner({ main, sub, style, duration }) {
  clearTimeout(bannerTimer);
  const styleCls = style || '';
  callBanner.className = `call-banner ${styleCls}`.trim();
  bannerMain.textContent = main;
  bannerMain.className = `banner-main ${styleCls}`.trim();
  bannerSub.textContent = sub || '';
  bannerSub.style.display = sub ? 'inline-block' : 'none';
  callBanner.classList.remove('hidden');

  // 重新觸發彈出動畫
  callBanner.style.animation = 'none';
  void callBanner.offsetWidth;
  callBanner.style.animation = '';

  bannerTimer = setTimeout(() => {
    callBanner.classList.add('hidden');
  }, (duration || 1.4) * 1000);
}

function showStatcast({ evKmh, launchDeg, distance, grade, isFoul, isHomeRun }) {
  clearTimeout(statcastTimer);
  document.getElementById('sc-ev').textContent = `${evKmh} km/h`;
  document.getElementById('sc-la').textContent = `${launchDeg}°`;
  document.getElementById('sc-dist').textContent = isFoul ? '界外' : `${distance} m`;
  const gradeEl = document.getElementById('sc-grade');
  gradeEl.textContent = isHomeRun ? 'HOME RUN!' : grade;
  gradeEl.className = grade === 'PERFECT' || isHomeRun
    ? 'grade-perfect'
    : grade === 'GOOD'
    ? 'grade-good'
    : 'grade-weak';

  statcastBadge.classList.remove('hidden');
  statcastTimer = setTimeout(() => {
    statcastBadge.classList.add('hidden');
  }, 3600);
}

// ===== 逐局計分板 & 賽後視窗 =====
function openModal(title = '比賽記分板', isFinal = false) {
  const s = engine.state;
  if (!s) return;
  s.paused = !isFinal;
  modalTitle.textContent = title;
  btnResume.textContent = isFinal ? '再來一場！' : '繼續比賽';

  // 組合逐局記分表
  const cols = Math.max(s.maxInnings, s.awayLine.length, s.homeLine.length);
  if (s.isHRDerby) {
    linescoreTable.innerHTML = `
      <thead><tr><th>模式</th><th>已擊球</th><th>全壘打</th><th>總距離</th><th>最遠距離</th></tr></thead>
      <tbody>
        <tr>
          <td>全壘打大賽</td>
          <td>${10 - s.hrPitchesLeft} / 10</td>
          <td class="col-r">${s.hrCount}</td>
          <td>${s.hrTotalDist} m</td>
          <td>${s.hrBestDist} m</td>
        </tr>
      </tbody>`;
  } else {
    let header = '<th>球隊</th>';
    let awayRow = `<td>${s.awayTeam.name}</td>`;
    let homeRow = `<td>${s.homeTeam.name}</td>`;
    for (let i = 0; i < cols; i++) {
      header += `<th>${i + 1}</th>`;
      awayRow += `<td>${s.awayLine[i] !== undefined ? s.awayLine[i] : '-'}</td>`;
      homeRow += `<td>${s.homeLine[i] !== undefined ? s.homeLine[i] : '-'}</td>`;
    }
    header += '<th class="col-r">R</th><th>H</th>';
    awayRow += `<td class="col-r">${s.awayScore}</td><td>${s.awayHits}</td>`;
    homeRow += `<td class="col-r">${s.homeScore}</td><td>${s.homeHits}</td>`;
    linescoreTable.innerHTML = `<thead><tr>${header}</tr></thead><tbody><tr>${awayRow}</tr><tr>${homeRow}</tr></tbody>`;
  }

  // 統計卡片
  const st = s.playerStats;
  const avg = st.ab > 0 ? (st.hits / st.ab).toFixed(3).replace(/^0/, '') : '.000';
  modalStats.innerHTML = `
    <div class="stat-tile"><span>打擊率 AVG</span><strong>${avg}</strong></div>
    <div class="stat-tile"><span>安打 / 全壘打</span><strong>${st.hits} / ${st.hr}</strong></div>
    <div class="stat-tile"><span>打點 / 投出三振</span><strong>${st.rbi} / ${st.pitchK}K</strong></div>
    <div class="stat-tile"><span>最高擊球初速</span><strong>${st.maxEv} km/h</strong></div>
  `;

  screenModal.classList.remove('hidden');
}

function closeModal() {
  screenModal.classList.add('hidden');
  if (engine.state && engine.state.phase !== 'game_over') {
    engine.state.paused = false;
  }
}

function hideAllMatchOverlays() {
  clearTimeout(bannerTimer);
  clearTimeout(statcastTimer);
  hudTop.classList.add('hidden');
  matchupCard.classList.add('hidden');
  battingControls.classList.add('hidden');
  pitchingControls.classList.add('hidden');
  simControls.classList.add('hidden');
  challengePrompt.classList.add('hidden');
  challengeReviewHud.classList.add('hidden');
  callBanner.classList.add('hidden');
  statcastBadge.classList.add('hidden');
}

// ===== 鍵盤狀態（平滑方向鍵/WASD 移動準星） =====
const keysHeld = new Set();

window.addEventListener('keydown', e => {
  if (e.repeat) return;
  const s = engine.state;

  // Esc 開關選單
  if (e.code === 'Escape' && s && s.phase !== 'game_over') {
    if (screenModal.classList.contains('hidden')) openModal('比賽暫停', false);
    else closeModal();
    return;
  }

  if (!s || s.paused || !screenMenu.classList.contains('hidden')) return;

  // 提挑戰互動快捷鍵
  if (s.phase === 'challenge_prompt') {
    if (e.code === 'KeyC') {
      e.preventDefault();
      sound.ensureContext();
      engine.initiateChallenge?.();
    } else if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      sound.ensureContext();
      engine.acceptChallengePrompt?.();
    }
    return;
  }

  keysHeld.add(e.code);

  const canSwing = engine.canPlayerSwing ? engine.canPlayerSwing() : engine.isPlayerBatting();
  const canPitch = engine.canPlayerPitch ? engine.canPlayerPitch() : !engine.isPlayerBatting();

  if (e.code === 'Space') {
    if (canSwing) {
      e.preventDefault();
      engine.triggerPlayerSwing();
    } else if (canPitch) {
      e.preventDefault();
      engine.triggerPlayerPitchAction();
    }
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    if (canSwing) {
      selectSwingMode(s.swingMode === 'power' ? 'contact' : 'power');
    }
  } else if (e.code === 'KeyZ') {
    if (canSwing) selectSwingMode('contact');
  } else if (e.code === 'KeyX') {
    if (canSwing) selectSwingMode('power');
  } else if (canPitch && e.key >= '1' && e.key <= '5') {
    const pt = PITCH_TYPES[parseInt(e.key, 10) - 1];
    if (pt) selectPitchType(pt.id);
  }
});

window.addEventListener('keyup', e => {
  keysHeld.delete(e.code);
});

// ===== 滑鼠與觸控互動 =====
canvas.addEventListener('pointermove', e => {
  const s = engine.state;
  if (!s || s.paused || s.view !== 'plate') return;
  const controlling = engine.isPlayerControlling ? engine.isPlayerControlling() : true;
  if (!controlling) return;

  const { nx, ny } = renderer.screenToZone(e.clientX, e.clientY);
  if (engine.canPlayerSwing ? engine.canPlayerSwing() : engine.isPlayerBatting()) {
    engine.setAim(nx, ny);
  } else if ((engine.canPlayerPitch ? engine.canPlayerPitch() : !engine.isPlayerBatting()) && e.buttons === 1) {
    engine.setPitchTarget(nx, ny);
  }
});

canvas.addEventListener('pointerdown', e => {
  const s = engine.state;
  if (!s || s.paused || s.view !== 'plate') return;
  const controlling = engine.isPlayerControlling ? engine.isPlayerControlling() : true;
  if (!controlling) return;

  sound.ensureContext();
  const { nx, ny } = renderer.screenToZone(e.clientX, e.clientY);
  if (engine.canPlayerSwing ? engine.canPlayerSwing() : engine.isPlayerBatting()) {
    engine.setAim(nx, ny);
    // 左鍵依目前模式揮棒；右鍵直接強力揮擊
    if (e.button === 2) {
      selectSwingMode('power');
      engine.triggerPlayerSwing(true);
    } else {
      engine.triggerPlayerSwing();
    }
  } else if (engine.canPlayerPitch ? engine.canPlayerPitch() : !engine.isPlayerBatting()) {
    // 防守投球時點擊好球帶附近設定進壘點
    if (!s.pitchControl.meterActive) {
      engine.setPitchTarget(nx, ny);
    } else {
      engine.triggerPlayerPitchAction();
    }
  }
});

canvas.addEventListener('contextmenu', e => e.preventDefault());

// ===== 按鈕事件綁定 =====
function startCurrentMatch() {
  sound.ensureContext();
  hideAllMatchOverlays();
  screenMenu.classList.add('hidden');
  hudTop.classList.remove('hidden');
  matchupCard.classList.remove('hidden');
  engine.startMatch({
    playerTeamId: menuSelection.playerTeamId,
    aiTeamId: menuSelection.aiTeamId,
    mode: menuSelection.mode,
    difficulty: menuSelection.difficulty,
    spectator: menuSelection.playMode === 'spectator'
  });
}

document.getElementById('btn-start-game').addEventListener('click', startCurrentMatch);

document.getElementById('btn-contact').addEventListener('click', () => selectSwingMode('contact'));
document.getElementById('btn-power').addEventListener('click', () => selectSwingMode('power'));
document.getElementById('btn-swing-touch').addEventListener('click', () => {
  if (engine.canPlayerSwing && !engine.canPlayerSwing()) return;
  sound.ensureContext();
  engine.triggerPlayerSwing();
});

document.getElementById('btn-throw').addEventListener('click', () => {
  if (engine.canPlayerPitch && !engine.canPlayerPitch()) return;
  sound.ensureContext();
  engine.triggerPlayerPitchAction();
});

document.getElementById('btn-sim-defense').addEventListener('click', () => {
  sound.ensureContext();
  if (engine.startDefenseVisualSim) {
    engine.startDefenseVisualSim();
  } else {
    engine.simulateDefenseHalfInning();
  }
});

// 模擬控制列事件
simControls.querySelectorAll('.sim-speed-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    sound.ensureContext();
    const spd = Number(btn.dataset.simSpeed) || 1;
    engine.setSimSpeed?.(spd);
    syncHud(engine.state);
  });
});

btnSimPause.addEventListener('click', () => {
  sound.ensureContext();
  engine.toggleSimPause?.();
  syncHud(engine.state);
});

btnSimFinishHalf.addEventListener('click', () => {
  sound.ensureContext();
  engine.finishSimHalfInning?.();
});

btnSimFinishGame.addEventListener('click', () => {
  sound.ensureContext();
  engine.finishSpectatorGame?.();
});

// 挑戰彈窗按鈕
btnChallengeYes.addEventListener('click', () => {
  sound.ensureContext();
  engine.initiateChallenge?.();
});

btnChallengeNo.addEventListener('click', () => {
  sound.ensureContext();
  engine.acceptChallengePrompt?.();
});

document.getElementById('btn-sound').addEventListener('click', (e) => {
  const muted = sound.toggleMute();
  e.currentTarget.textContent = muted ? '🔇' : '🔊';
});

document.getElementById('btn-boxscore').addEventListener('click', () => openModal('比賽記分板', false));
document.getElementById('btn-menu').addEventListener('click', () => openModal('比賽暫停', false));
document.getElementById('btn-close-modal').addEventListener('click', closeModal);

btnResume.addEventListener('click', () => {
  if (engine.state && engine.state.phase === 'game_over') {
    screenModal.classList.add('hidden');
    startCurrentMatch();
  } else {
    closeModal();
  }
});

document.getElementById('btn-quit').addEventListener('click', () => {
  screenModal.classList.add('hidden');
  hideAllMatchOverlays();
  if (engine.quitMatch) {
    engine.quitMatch();
  } else {
    engine.state = null;
  }
  refreshCareerBanner();
  screenMenu.classList.remove('hidden');
});

window.addEventListener('resize', () => renderer.resize());

// ===== 60 FPS 主動畫迴圈 =====
let lastTs = performance.now();

function loop(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;

  const s = engine.state;
  if (s && !s.paused) {
    // 鍵盤平滑移動準星 / 投球目標
    const canSwing = engine.canPlayerSwing ? engine.canPlayerSwing() : engine.isPlayerBatting();
    const canPitch = engine.canPlayerPitch ? engine.canPlayerPitch() : !engine.isPlayerBatting();

    if (canSwing || canPitch) {
      const moveSpeed = 2.6 * dt;
      let dx = 0;
      let dy = 0;
      if (keysHeld.has('ArrowLeft') || keysHeld.has('KeyA')) dx -= moveSpeed;
      if (keysHeld.has('ArrowRight') || keysHeld.has('KeyD')) dx += moveSpeed;
      if (keysHeld.has('ArrowUp') || keysHeld.has('KeyW')) dy -= moveSpeed;
      if (keysHeld.has('ArrowDown') || keysHeld.has('KeyS')) dy += moveSpeed;

      if (dx !== 0 || dy !== 0) {
        if (canSwing) {
          engine.setAim(s.aim.x + dx, s.aim.y + dy);
        } else {
          engine.setPitchTarget(s.pitchControl.targetX + dx, s.pitchControl.targetY + dy);
        }
      }
    }

    engine.update(dt);

    // 同步投球控球量表游標位置
    if (canPitch && s.pitchControl) {
      pitchCursor.style.left = `${(s.pitchControl.meterPos * 100).toFixed(1)}%`;
    }

    // 同步重播進度條與判決印章
    if (s.phase === 'challenge_review') {
      syncChallengeReviewHud(s);
    }
  }

  renderer.render(engine.state, dt);
  requestAnimationFrame(loop);
}

initMenuUI();
requestAnimationFrame(loop);
