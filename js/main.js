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
  difficulty: 'pro'
};

// ===== 初始化遊戲引擎 =====
const engine = new BaseballGameEngine({
  onHudUpdate: syncHud,
  onBanner: showBanner,
  onStatcast: showStatcast,
  onGameOver: (title) => openModal(title, true)
});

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

  bindPillGroup('opt-innings', val => { menuSelection.mode = val; });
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

function bindPillGroup(containerId, onSelect) {
  const container = document.getElementById(containerId);
  container.querySelectorAll('.pill').forEach(btn => {
    btn.addEventListener('click', () => {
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

// ===== HUD 同步 =====
function syncHud(s) {
  if (!s) return;

  // 隊名、徽章、比分
  document.getElementById('sb-away-badge').textContent = s.awayTeam.code;
  document.getElementById('sb-away-badge').style.background = s.awayTeam.primary;
  document.getElementById('sb-away-name').textContent = s.awayTeam.name;
  document.getElementById('sb-away-score').textContent = s.isHRDerby ? s.hrCount : s.awayScore;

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

  // 階段標籤與播報
  const phasePill = document.getElementById('phase-pill');
  if (s.isHRDerby) {
    phasePill.textContent = '全壘打大賽';
    phasePill.className = 'phase-pill hr-derby';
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
  const stamBar = document.getElementById('card-pitcher-stamina');
  stamBar.style.width = `${pitcherInfo.stamina}%`;
  stamBar.style.background = pitcherInfo.stamina > 55
    ? 'linear-gradient(90deg, #22c55e, #84cc16)'
    : pitcherInfo.stamina > 30
    ? 'linear-gradient(90deg, #f59e0b, #facc15)'
    : 'linear-gradient(90deg, #ef4444, #f97316)';

  // 底部操作列切換
  const playerBatting = engine.isPlayerBatting();
  battingControls.classList.toggle('hidden', !playerBatting || s.phase === 'game_over');
  pitchingControls.classList.toggle('hidden', playerBatting || s.phase === 'game_over');

  // 投球按鈕提示
  if (!playerBatting) {
    const throwBtn = document.getElementById('btn-throw');
    if (s.pitchControl.meterActive) {
      throwBtn.textContent = '出手 RELEASE!';
      pitchMeterLabel.textContent = '🔥 停在中央金色區間投出極品魔球！';
    } else {
      throwBtn.textContent = '投球 PITCH!';
      pitchMeterLabel.textContent = '點擊好球帶設定進壘點，按空白鍵或按鈕開始投球';
    }
  }
}

function setDots(id, count) {
  const dots = document.getElementById(id).querySelectorAll('i');
  dots.forEach((dot, idx) => dot.classList.toggle('on', idx < count));
}

function showBanner({ main, sub, style, duration }) {
  clearTimeout(bannerTimer);
  bannerMain.textContent = main;
  bannerMain.className = `banner-main ${style || ''}`;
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

  keysHeld.add(e.code);

  if (e.code === 'Space') {
    e.preventDefault();
    if (engine.isPlayerBatting()) {
      engine.triggerPlayerSwing();
    } else {
      engine.triggerPlayerPitchAction();
    }
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    if (engine.isPlayerBatting()) {
      selectSwingMode(s.swingMode === 'power' ? 'contact' : 'power');
    }
  } else if (e.code === 'KeyZ') {
    selectSwingMode('contact');
  } else if (e.code === 'KeyX') {
    selectSwingMode('power');
  } else if (!engine.isPlayerBatting() && e.key >= '1' && e.key <= '5') {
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
  const { nx, ny } = renderer.screenToZone(e.clientX, e.clientY);
  if (engine.isPlayerBatting()) {
    engine.setAim(nx, ny);
  } else if (e.buttons === 1) {
    engine.setPitchTarget(nx, ny);
  }
});

canvas.addEventListener('pointerdown', e => {
  const s = engine.state;
  if (!s || s.paused || s.view !== 'plate') return;
  sound.ensureContext();

  const { nx, ny } = renderer.screenToZone(e.clientX, e.clientY);
  if (engine.isPlayerBatting()) {
    engine.setAim(nx, ny);
    // 左鍵依目前模式揮棒；右鍵直接強力揮擊
    if (e.button === 2) {
      selectSwingMode('power');
      engine.triggerPlayerSwing(true);
    } else {
      engine.triggerPlayerSwing();
    }
  } else {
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
document.getElementById('btn-start-game').addEventListener('click', () => {
  sound.ensureContext();
  screenMenu.classList.add('hidden');
  hudTop.classList.remove('hidden');
  matchupCard.classList.remove('hidden');
  engine.startMatch(menuSelection);
});

document.getElementById('btn-contact').addEventListener('click', () => selectSwingMode('contact'));
document.getElementById('btn-power').addEventListener('click', () => selectSwingMode('power'));
document.getElementById('btn-swing-touch').addEventListener('click', () => {
  sound.ensureContext();
  engine.triggerPlayerSwing();
});

document.getElementById('btn-throw').addEventListener('click', () => {
  sound.ensureContext();
  engine.triggerPlayerPitchAction();
});

document.getElementById('btn-sim-defense').addEventListener('click', () => {
  sound.ensureContext();
  engine.simulateDefenseHalfInning();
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
    engine.startMatch(menuSelection);
  } else {
    closeModal();
  }
});

document.getElementById('btn-quit').addEventListener('click', () => {
  screenModal.classList.add('hidden');
  hudTop.classList.add('hidden');
  matchupCard.classList.add('hidden');
  battingControls.classList.add('hidden');
  pitchingControls.classList.add('hidden');
  callBanner.classList.add('hidden');
  statcastBadge.classList.add('hidden');
  engine.state = null;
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
    const moveSpeed = 2.6 * dt;
    let dx = 0;
    let dy = 0;
    if (keysHeld.has('ArrowLeft') || keysHeld.has('KeyA')) dx -= moveSpeed;
    if (keysHeld.has('ArrowRight') || keysHeld.has('KeyD')) dx += moveSpeed;
    if (keysHeld.has('ArrowUp') || keysHeld.has('KeyW')) dy -= moveSpeed;
    if (keysHeld.has('ArrowDown') || keysHeld.has('KeyS')) dy += moveSpeed;

    if (dx !== 0 || dy !== 0) {
      if (engine.isPlayerBatting()) {
        engine.setAim(s.aim.x + dx, s.aim.y + dy);
      } else {
        engine.setPitchTarget(s.pitchControl.targetX + dx, s.pitchControl.targetY + dy);
      }
    }

    engine.update(dt);

    // 同步投球控球量表游標位置
    if (!engine.isPlayerBatting() && s.pitchControl) {
      pitchCursor.style.left = `${(s.pitchControl.meterPos * 100).toFixed(1)}%`;
    }
  }

  renderer.render(engine.state, dt);
  requestAnimationFrame(loop);
}

initMenuUI();
requestAnimationFrame(loop);
