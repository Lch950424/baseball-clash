// 核心棒球比賽規則引擎、投打物理、守備演算法、視覺模擬與電視輔助判決系統

import {
  TEAMS,
  PITCH_TYPES,
  DIFFICULTIES,
  FIELD_GEOM,
  DEFAULT_FIELDERS,
  SIM_SPEEDS,
  CHALLENGE_QUOTA,
  CHALLENGE_REVIEW_DURATION,
  CHALLENGE_VERDICT_TIME,
  getFenceDistance
} from './constants.js';
import { sound } from './audio.js';

const STORAGE_KEY = 'grand_slam_clash_career_v1';

export function loadCareerStats() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return { wins: 0, losses: 0, homeRuns: 0, maxHrDist: 0, hits: 0 };
}

export function saveCareerStats(stats) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch (_) {}
}

// 壘包基礎世界座標（公尺）：0=本壘, 1=一壘, 2=二壘, 3=三壘
export const BASE_COORDS = [
  { x: 0, y: 0 },
  { x: FIELD_GEOM.baseDist * Math.SQRT1_2, y: FIELD_GEOM.baseDist * Math.SQRT1_2 },
  { x: 0, y: FIELD_GEOM.baseDist * Math.SQRT2 },
  { x: -FIELD_GEOM.baseDist * Math.SQRT1_2, y: FIELD_GEOM.baseDist * Math.SQRT1_2 }
];

function normalizeHitCall(call) {
  if (!call) return '';
  const upper = String(call).trim().toUpperCase();
  if (upper === 'HR' || upper === 'HOMERUN' || upper === 'HOME_RUN' || upper === 'HOME RUN') return 'HOME RUN';
  if (upper === 'FIELDERS_CHOICE' || upper === "FIELDER'S CHOICE" || upper === 'FC') return 'fielders_choice';
  if (upper === 'FLYOUT' || upper === 'GROUNDOUT') return 'OUT';
  if (upper === 'DOUBLE_PLAY' || upper === 'DP') return 'DOUBLE_PLAY';
  if (upper === 'SINGLE') return 'SINGLE';
  if (upper === 'DOUBLE') return 'DOUBLE';
  if (upper === 'TRIPLE') return 'TRIPLE';
  if (upper === 'FOUL') return 'FOUL';
  if (upper === 'SAFE') return 'SAFE';
  if (upper === 'OUT') return 'OUT';
  return call;
}

export class BaseballGameEngine {
  constructor(callbacks = {}) {
    this.cb = callbacks; // { onHudUpdate, onBanner, onStatcast, onGameOver }
    this.career = loadCareerStats();
    this._endGameTimer = null;
    this._preCallSnapshot = null;
    this._forcedCloseCall = null;
    this.resetConfig();
  }

  resetConfig() {
    this.config = {
      playerTeamId: 'tw',
      aiTeamId: 'jp',
      mode: '3',          // '3', '5', '9', 'hr'
      difficulty: 'pro',
      spectator: false
    };
    this.clearTimers();
    this._preCallSnapshot = null;
    this._forcedCloseCall = null;
    this.state = null;
  }

  clearTimers() {
    if (this._endGameTimer) {
      clearTimeout(this._endGameTimer);
      this._endGameTimer = null;
    }
  }

  quitMatch() {
    this.clearTimers();
    this._preCallSnapshot = null;
    this._forcedCloseCall = null;
    this.state = null;
  }

  startMatch(config = {}) {
    this.clearTimers();
    this._preCallSnapshot = null;
    this._forcedCloseCall = null;

    this.config = { ...this.config, ...config };
    const isSpectator = Boolean(this.config.spectator || this.config.playMode === 'spectator');
    const isHRDerby = !isSpectator && this.config.mode === 'hr';
    const maxInnings = isHRDerby ? 1 : (parseInt(this.config.mode, 10) || 3);

    const playerTeam = TEAMS.find(t => t.id === this.config.playerTeamId) || TEAMS[0];
    const aiTeam = TEAMS.find(t => t.id === this.config.aiTeamId) || TEAMS[1];
    const diff = DIFFICULTIES[this.config.difficulty] || DIFFICULTIES.pro;

    // 客隊先攻（玩家方），主隊後攻（AI 方）
    this.state = {
      isHRDerby,
      isSpectator,
      maxInnings,
      difficulty: diff,
      awayTeam: playerTeam,
      homeTeam: aiTeam,
      inning: 1,
      half: 'top', // 'top' = 客隊進攻, 'bottom' = 主隊進攻
      balls: 0,
      strikes: 0,
      outs: 0,
      bases: [null, null, null], // [1B, 2B, 3B]
      awayScore: 0,
      homeScore: 0,
      awayHits: 0,
      homeHits: 0,
      awayLine: [0],
      homeLine: [0],
      awayBatterIdx: 0,
      homeBatterIdx: 0,
      awayPitcherStamina: 100,
      homePitcherStamina: 100,
      awayPitchCount: 0,
      homePitchCount: 0,

      // 挑戰額度（一般比賽各 2 次；全壘打大賽為 0）
      challengesLeft: {
        away: isHRDerby ? 0 : CHALLENGE_QUOTA,
        home: isHRDerby ? 0 : CHALLENGE_QUOTA
      },

      // 視覺模擬狀態
      sim: {
        active: isSpectator,
        mode: isSpectator ? 'spectator' : 'none',
        speed: isSpectator ? 2 : 1,
        paused: false
      },

      // 全景動態攝影機焦點
      camera: {
        targetX: 0,
        targetY: 54,
        zoom: 1.0
      },

      // 剛進壘投球標記 & 電視輔助判決狀態
      lastPitchMarker: null,
      challenge: null,

      // 全壘打大賽專用
      hrPitchesLeft: 10,
      hrCount: 0,
      hrTotalDist: 0,
      hrBestDist: 0,
      hrStreak: 0,

      // 當場比賽統計
      playerStats: {
        ab: 0,
        hits: 0,
        hr: 0,
        rbi: 0,
        so: 0,
        bb: 0,
        pitchK: 0,
        maxEv: 0,
        maxDist: 0
      },
      batterRecords: {},

      // 視覺與階段狀態
      view: 'plate', // 'plate' | 'field'
      phase: 'ready', // 'ready' | 'windup' | 'pitch_flight' | 'pitch_resolve' | 'ball_in_play' | 'challenge_prompt' | 'challenge_review' | 'inning_switch' | 'game_over'
      phaseTimer: 0,
      tickerText: isHRDerby
        ? '全壘打大賽開始！共 10 球，全力轟出大牆！'
        : isSpectator
        ? `AI 觀賽模擬開始！${playerTeam.name} vs ${aiTeam.name}`
        : `比賽開始！${playerTeam.name} 先攻`,
      lastRadar: { kmh: '---', pitchName: '等待投球' },

      // 打擊準星與揮棒狀態
      aim: { x: 0, y: 0 },
      swingMode: 'contact',
      swing: {
        active: false,
        timer: 0,
        duration: 0.28,
        evaluated: false,
        isPower: false
      },

      // 玩家投球狀態
      pitchControl: {
        selectedType: PITCH_TYPES[0].id,
        targetX: 0.45,
        targetY: 0.35,
        meterActive: false,
        meterPos: 0.5,
        meterDir: 1,
        meterSpeed: 1.55
      },

      pitch: null,
      battedBall: null,
      fielders: this.createFielders(),
      runners: [],
      particles: [],
      impactSparks: [],
      shakeTime: 0,
      shakePower: 0,
      paused: false
    };

    this.notifyHud();
    this.scheduleNextPitch(isSpectator ? 0.6 : 1.0);
  }

  createFielders() {
    return DEFAULT_FIELDERS.map(f => ({
      ...f,
      homeX: f.x,
      homeY: f.y,
      targetX: f.x,
      targetY: f.y,
      hasBall: false,
      diving: false,
      animPhase: Math.random() * Math.PI * 2
    }));
  }

  // 僅代表目前是否由客隊（玩家隊伍）進攻，供記分板與統計歸屬使用
  isPlayerBatting() {
    return Boolean(this.state && (this.state.isHRDerby || this.state.half === 'top'));
  }

  isPlayerControlling() {
    const s = this.state;
    return Boolean(
      s &&
      !s.paused &&
      !s.isSpectator &&
      !s.sim?.active &&
      s.phase !== 'game_over' &&
      s.phase !== 'challenge_prompt' &&
      s.phase !== 'challenge_review'
    );
  }

  canPlayerSwing() {
    return this.isPlayerControlling() && this.isPlayerBatting();
  }

  canPlayerPitch() {
    return this.isPlayerControlling() && !this.isPlayerBatting();
  }

  getCurrentBatterName() {
    const s = this.state;
    if (this.isPlayerBatting()) {
      return s.awayTeam.batters[s.awayBatterIdx % s.awayTeam.batters.length];
    }
    return s.homeTeam.batters[s.homeBatterIdx % s.homeTeam.batters.length];
  }

  getCurrentPitcherInfo() {
    const s = this.state;
    if (this.isPlayerBatting()) {
      return {
        name: s.homeTeam.pitcher,
        stamina: s.homePitcherStamina,
        pitchCount: s.homePitchCount
      };
    }
    return {
      name: s.awayTeam.pitcher,
      stamina: s.awayPitcherStamina,
      pitchCount: s.awayPitchCount
    };
  }

  getBatterRecord(name) {
    const rec = this.state.batterRecords[name] || { ab: 0, h: 0 };
    return `${rec.h}-${rec.ab}`;
  }

  recordBatterAB(name, isHit) {
    if (!this.state.batterRecords[name]) {
      this.state.batterRecords[name] = { ab: 0, h: 0 };
    }
    this.state.batterRecords[name].ab += 1;
    if (isHit) this.state.batterRecords[name].h += 1;
  }

  // ===== 玩家操作介面 =====
  setAim(nx, ny) {
    if (!this.state) return;
    this.state.aim.x = Math.max(-1.5, Math.min(1.5, nx));
    this.state.aim.y = Math.max(-1.5, Math.min(1.5, ny));
  }

  setSwingMode(mode) {
    if (!this.state) return;
    this.state.swingMode = mode === 'power' ? 'power' : 'contact';
  }

  setPitchType(typeId) {
    if (!this.state || this.state.pitchControl.meterActive) return;
    if (PITCH_TYPES.some(p => p.id === typeId)) {
      this.state.pitchControl.selectedType = typeId;
    }
  }

  setPitchTarget(nx, ny) {
    if (!this.state || this.state.pitchControl.meterActive) return;
    this.state.pitchControl.targetX = Math.max(-1.35, Math.min(1.35, nx));
    this.state.pitchControl.targetY = Math.max(-1.35, Math.min(1.35, ny));
  }

  // 玩家觸發揮棒
  triggerPlayerSwing(forcePower = null) {
    const s = this.state;
    if (!this.canPlayerSwing()) return;
    if (s.view !== 'plate') return;
    if (s.swing.active) return;
    if (s.phase !== 'pitch_flight' && s.phase !== 'windup') return;

    const isPower = forcePower !== null ? forcePower : s.swingMode === 'power';
    s.swing = {
      active: true,
      timer: 0,
      duration: isPower ? 0.30 : 0.25,
      evaluated: false,
      isPower
    };
    sound.playSwing(isPower);
  }

  // 玩家投球按鈕（兩段式：第一下啟動控球量表，第二下定格出手）
  triggerPlayerPitchAction() {
    const s = this.state;
    if (!this.canPlayerPitch()) return;
    if (s.view !== 'plate' || s.phase !== 'ready') return;

    const pc = s.pitchControl;
    if (!pc.meterActive) {
      pc.meterActive = true;
      pc.meterPos = 0.08;
      pc.meterDir = 1;
      pc.meterSpeed = 1.45 + (100 - s.awayPitcherStamina) * 0.008;
      s.tickerText = '抓準金色完美區間，再次按下出手！';
      this.notifyHud();
    } else {
      pc.meterActive = false;
      const distFromCenter = Math.abs(pc.meterPos - 0.5);
      let quality = 'miss';
      if (distFromCenter <= 0.075) quality = 'perfect';
      else if (distFromCenter <= 0.18) quality = 'good';

      this.launchPitchFromPlayer(quality);
    }
  }

  // ===== R1 視覺化模擬控制 =====
  simulateDefenseHalfInning() {
    return this.startDefenseVisualSim();
  }

  startDefenseVisualSim() {
    const s = this.state;
    if (!s || s.paused || s.isHRDerby || s.isSpectator || s.half !== 'bottom' || s.phase === 'game_over') {
      return false;
    }
    if (s.phase === 'challenge_prompt' || s.phase === 'challenge_review') {
      return false;
    }

    s.sim.active = true;
    s.sim.mode = 'defense_half';
    s.sim.speed = 2;
    s.sim.paused = false;
    s.pitchControl.meterActive = false;
    s.tickerText = `⚡ 快轉防守視覺模擬 (${s.sim.speed}x) — AI 對決中`;

    if (s.phase === 'ready' || s.phase === 'pitch_resolve') {
      this.scheduleNextPitch(0.35);
    } else {
      this.notifyHud();
    }
    return true;
  }

  setSimSpeed(speed) {
    const s = this.state;
    if (!s || !SIM_SPEEDS.includes(speed)) return;
    s.sim.speed = speed;
    this.notifyHud();
  }

  toggleSimPause() {
    const s = this.state;
    if (!s || !s.sim?.active) return;
    s.sim.paused = !s.sim.paused;
    this.notifyHud();
  }

  _settleTransientPlayForFastFinish() {
    const s = this.state;
    if (!s) return;

    if (s.phase === 'challenge_review' && s.challenge) {
      this.resolveChallengeReview(true);
    } else if (s.phase === 'challenge_prompt' && s.challenge) {
      if (this._preCallSnapshot && !s.isSpectator) {
        this.commitCareerDelta(this._preCallSnapshot.pendingCareerDelta);
      }
      s.challenge = null;
      this._preCallSnapshot = null;
    }

    s.pitch = null;
    s.battedBall = null;
    s.runners = [];
    s.swing.active = false;
    s.pitchControl.meterActive = false;
    s.view = 'plate';
  }

  finishSimHalfInning() {
    const s = this.state;
    if (!s || s.phase === 'game_over' || s.isHRDerby) return false;

    this._settleTransientPlayForFastFinish();

    // 若因挑戰維持原判或原先已 3 出局，直接換局/結束
    if (s.outs >= 3) {
      if (!s.isSpectator) {
        s.sim.active = false;
        s.sim.mode = 'none';
        s.sim.paused = false;
      }
      this.commitPostPlayTransition(0.85, false);
      return true;
    }

    this._instantCompleteCurrentHalf({ silent: false });
    return true;
  }

  finishSpectatorGame() {
    const s = this.state;
    if (!s || !s.isSpectator || s.phase === 'game_over') return false;

    this._settleTransientPlayForFastFinish();

    if (s.outs >= 3) {
      this.commitPostPlayTransition(0.85, false);
    }

    const safetyMaxInning = s.maxInnings + 20;
    while (this.state && this.state.phase !== 'game_over') {
      const cur = this.state;
      // 安全上限防呆：若進入過多延長賽仍平手，於安全上限下半局強制分出勝負
      if (cur.inning >= safetyMaxInning && cur.half === 'bottom' && cur.awayScore === cur.homeScore) {
        cur.homeScore += 1;
        this.addLineScore('home', 1);
        cur.homeHits += 1;
        cur.outs = 3;
        cur.bases = [null, null, null];
        this.endGame();
        break;
      }
      this._instantCompleteCurrentHalf({ silent: true });
    }

    if (this.state && this.state.sim) {
      this.state.sim.paused = false;
    }
    return true;
  }

  _instantCompleteDefenseHalf(options = {}) {
    const s = this.state;
    if (!s || s.half !== 'bottom') return;
    return this._instantCompleteCurrentHalf(options);
  }

  _instantCompleteCurrentHalf({ silent = false } = {}) {
    const s = this.state;
    if (!s || s.phase === 'game_over') return;

    const batSide = this.isPlayerBatting() ? 'away' : 'home';
    let runsAdded = 0;
    let hitsAdded = 0;
    const skill = s.difficulty.aiSwingSkill;

    // 確保當局 line score 陣列長度到位
    const targetLine = batSide === 'away' ? s.awayLine : s.homeLine;
    while (targetLine.length < s.inning) targetLine.push(0);

    while (s.outs < 3) {
      const batter = this.getCurrentBatterName();
      const r = Math.random();

      if (r < 0.05 * (0.7 + skill)) {
        // 全壘打
        const rbi = 1 + s.bases.filter(Boolean).length;
        runsAdded += rbi;
        hitsAdded += 1;
        s.bases = [null, null, null];
        this.recordBatterAB(batter, true);
        if (batSide === 'away') {
          s.playerStats.ab += 1;
          s.playerStats.hits += 1;
          s.playerStats.hr += 1;
          s.playerStats.rbi += rbi;
          const hrDist = Math.round(108 + Math.random() * 26);
          s.playerStats.maxDist = Math.max(s.playerStats.maxDist, hrDist);
          if (!s.isSpectator) {
            this.career.hits += 1;
            this.career.homeRuns += 1;
            this.career.maxHrDist = Math.max(this.career.maxHrDist, hrDist);
            saveCareerStats(this.career);
          }
        }
      } else if (r < 0.25 * (0.65 + skill * 0.6)) {
        // 安打 (1B / 2B)
        hitsAdded += 1;
        const adv = r < 0.11 ? 2 : 1;
        const res = this.advanceBasesPure(s.bases, adv, batter);
        s.bases = res.bases;
        runsAdded += res.runs;
        this.recordBatterAB(batter, true);
        if (batSide === 'away') {
          s.playerStats.ab += 1;
          s.playerStats.hits += 1;
          s.playerStats.rbi += res.runs;
          if (!s.isSpectator) {
            this.career.hits += 1;
            saveCareerStats(this.career);
          }
        }
      } else if (r < 0.32) {
        // 四壞保送
        const res = this.walkBasesPure(s.bases, batter);
        s.bases = res.bases;
        runsAdded += res.runs;
        if (batSide === 'away') {
          s.playerStats.bb += 1;
          s.playerStats.rbi += res.runs;
        }
      } else {
        // 出局
        s.outs += 1;
        this.recordBatterAB(batter, false);
        const isK = Math.random() < 0.35;
        if (batSide === 'away') {
          s.playerStats.ab += 1;
          if (isK) s.playerStats.so += 1;
        } else {
          if (isK) s.playerStats.pitchK += 1;
        }
      }

      if (batSide === 'away') {
        s.awayBatterIdx += 1;
        s.homePitcherStamina = Math.max(20, s.homePitcherStamina - 2.4);
        s.homePitchCount += Math.floor(3 + Math.random() * 3);
      } else {
        s.homeBatterIdx += 1;
        s.awayPitcherStamina = Math.max(20, s.awayPitcherStamina - 2.4);
        s.awayPitchCount += Math.floor(3 + Math.random() * 3);
      }

      // 檢查下半局再見勝利（即時累加判斷）
      if (batSide === 'home' && s.inning >= s.maxInnings && s.homeScore + runsAdded > s.awayScore) {
        break;
      }
    }

    if (batSide === 'away') {
      s.awayHits += hitsAdded;
      if (runsAdded > 0) this.addScore('away', runsAdded);
    } else {
      s.homeHits += hitsAdded;
      if (runsAdded > 0) this.addScore('home', runsAdded);
    }

    s.bases = [null, null, null];
    s.balls = 0;
    s.strikes = 0;
    s.pitch = null;
    s.battedBall = null;
    s.runners = [];
    s.pitchControl.meterActive = false;

    if (!s.isSpectator) {
      s.sim.active = false;
      s.sim.mode = 'none';
      s.sim.paused = false;
    }

    if (batSide === 'home' && s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
      this.endGame();
      return;
    }

    if (!silent) {
      this.showBanner(
        runsAdded === 0 ? '無失分守成！' : `攻下 ${runsAdded} 分換局`,
        runsAdded === 0
          ? '漂亮守住本半局'
          : `${batSide === 'away' ? s.awayTeam.name : s.homeTeam.name} 本半局攻下 ${runsAdded} 分`,
        runsAdded === 0 ? 'hit' : 'inning',
        1.5
      );
    }
    this.switchHalfInning({ silent });
  }

  // ===== 排程與發球邏輯 =====
  scheduleNextPitch(delaySec = 1.0) {
    const s = this.state;
    if (!s || s.phase === 'game_over') return;
    s.view = 'plate';
    s.pitch = null;
    s.battedBall = null;
    s.swing.active = false;
    s.fielders = this.createFielders();
    s.runners = [];
    s.camera = { targetX: 0, targetY: 54, zoom: 1.0 };

    if (this.isPlayerBatting() && !s.isSpectator && !s.sim.active) {
      s.phase = 'windup';
      s.phaseTimer = delaySec;
      s.tickerText = s.isHRDerby
        ? `剩餘 ${s.hrPitchesLeft} 球・準備揮擊！`
        : `${this.getCurrentBatterName()} 上場打擊 (${s.balls}壞 ${s.strikes}好)`;
    } else if (s.isSpectator || s.sim.active) {
      s.phase = 'windup';
      s.phaseTimer = Math.min(delaySec, 0.72);
      s.pitchControl.meterActive = false;
      const modeTag = s.isSpectator ? 'AI 觀賽' : '快轉防守';
      s.tickerText = `${modeTag}：${this.getCurrentPitcherInfo().name} 對決 ${this.getCurrentBatterName()} (${s.balls}壞 ${s.strikes}好)`;
    } else {
      s.phase = 'ready';
      s.phaseTimer = 0;
      s.pitchControl.meterActive = false;
      s.tickerText = `防守中：選擇球種與進壘點，對決 ${this.getCurrentBatterName()}`;
    }
    this.notifyHud();
  }

  launchPitchFromAI() {
    const side = this.isPlayerBatting() ? 'home' : 'away';
    this.launchPitchForSide(side);
  }

  launchPitchForSide(pitcherSide = 'home') {
    const s = this.state;
    if (!s) return;
    const diff = s.difficulty;
    const isDerbyPitch = s.isHRDerby && pitcherSide === 'home';

    let pitchType;
    let targetX;
    let targetY;

    if (isDerbyPitch) {
      const derbyPool = [PITCH_TYPES[0], PITCH_TYPES[0], PITCH_TYPES[3], PITCH_TYPES[1]];
      pitchType = derbyPool[Math.floor(Math.random() * derbyPool.length)];
      targetX = (Math.random() * 2 - 1) * 0.55;
      targetY = (Math.random() * 2 - 1) * 0.5;
    } else {
      pitchType = PITCH_TYPES[Math.floor(Math.random() * PITCH_TYPES.length)];
      const aimCorner = Math.random() < diff.aiPitchCornerProb;
      const throwBall = s.balls < 3 && Math.random() < (s.strikes === 2 ? 0.38 : 0.24);

      if (throwBall) {
        const side = Math.random() < 0.5 ? 1 : -1;
        if (Math.random() < 0.5) {
          targetX = side * (1.10 + Math.random() * 0.26);
          targetY = (Math.random() * 2 - 1) * 0.85;
        } else {
          targetX = (Math.random() * 2 - 1) * 0.85;
          targetY = (Math.random() < 0.7 ? 1 : -1) * (1.10 + Math.random() * 0.24);
        }
      } else if (aimCorner) {
        targetX = (Math.random() < 0.5 ? -1 : 1) * (0.60 + Math.random() * 0.36);
        targetY = (Math.random() < 0.5 ? -1 : 1) * (0.52 + Math.random() * 0.42);
      } else {
        targetX = (Math.random() * 2 - 1) * 0.65;
        targetY = (Math.random() * 2 - 1) * 0.65;
      }

      if (pitcherSide === 'home') {
        s.homePitcherStamina = Math.max(20, s.homePitcherStamina - 1.4);
        s.homePitchCount += 1;
      } else {
        s.awayPitcherStamina = Math.max(20, s.awayPitcherStamina - 1.4);
        s.awayPitchCount += 1;
      }
    }

    // 若已設定強制好壞球邊緣測試掛鉤，強制進壘點位於好球帶邊緣且 AI 不揮棒
    let forceTake = false;
    if (this._forcedCloseCall && this._forcedCloseCall.callType === 'strike_zone') {
      const trueIsStrike = String(this._forcedCloseCall.trueCall).toUpperCase() === 'STRIKE';
      targetX = trueIsStrike ? 1.01 : 1.11;
      targetY = 0.14;
      forceTake = true;
    }

    const pitcherStamina = pitcherSide === 'home' ? s.homePitcherStamina : s.awayPitcherStamina;
    const staminaFactor = 0.92 + (pitcherStamina / 100) * 0.08;
    const kmh = Math.round(
      (pitchType.minKmh + Math.random() * (pitchType.maxKmh - pitchType.minKmh)) *
      (isDerbyPitch ? 0.86 : diff.pitchSpeedMult * staminaFactor)
    );
    const flightTime = pitchType.flightTime * (isDerbyPitch ? 1.24 : diff.flightTimeMult);

    // 若打者為 AI（下半局防守或觀賽模式），決定是否揮棒
    const aiBatter = !this.isPlayerBatting() || s.isSpectator;
    let aiWillSwing = false;
    let aiSwingAt = 0.96;
    let aiAimErr = 0.35;

    if (aiBatter && !forceTake) {
      const inZone = Math.abs(targetX) <= 1.05 && Math.abs(targetY) <= 1.05;
      const nearZone = Math.abs(targetX) <= 1.32 && Math.abs(targetY) <= 1.32;
      const skill = diff.aiSwingSkill;
      let swingProb = 0.12;
      if (inZone) {
        swingProb = 0.58 + skill * 0.30 + (s.strikes === 2 ? 0.18 : 0);
      } else if (nearZone) {
        swingProb = 0.32 - skill * 0.14 + (s.strikes === 2 ? 0.18 : 0);
      }
      aiWillSwing = Math.random() < Math.max(0.05, Math.min(0.95, swingProb));
      const timingErr = (Math.random() * 2 - 1) * 0.10 * (1.25 - skill * 0.6);
      aiSwingAt = Math.max(0.80, Math.min(1.10, 0.96 + timingErr));
      aiAimErr = 0.34 * (1.25 - skill * 0.65);
    }

    s.pitch = {
      type: pitchType,
      kmh,
      flightTime,
      elapsed: 0,
      progress: 0,
      releaseX: 0.16,
      releaseY: -0.55,
      targetX,
      targetY,
      breakX: pitchType.breakX * (isDerbyPitch ? 0.4 : diff.breakMult),
      breakY: pitchType.breakY * (isDerbyPitch ? 0.4 : diff.breakMult),
      curX: 0.16,
      curY: -0.55,
      resolved: false,
      aiWillSwing,
      aiSwingAt,
      aiAimErr
    };

    s.lastRadar = { kmh, pitchName: pitchType.name };
    s.phase = 'pitch_flight';
    sound.playPitchRelease();
    this.notifyHud();
  }

  launchPitchFromPlayer(quality) {
    const s = this.state;
    const pc = s.pitchControl;
    const pitchType = PITCH_TYPES.find(p => p.id === pc.selectedType) || PITCH_TYPES[0];

    const scatter = quality === 'perfect' ? 0.04 : quality === 'good' ? 0.17 : 0.45;
    let targetX = pc.targetX + (Math.random() * 2 - 1) * scatter;
    let targetY = pc.targetY + (Math.random() * 2 - 1) * scatter;

    if (quality === 'miss' && Math.random() < 0.55) {
      targetX *= 0.35;
      targetY *= 0.35;
    }

    s.awayPitcherStamina = Math.max(20, s.awayPitcherStamina - 1.6);
    s.awayPitchCount += 1;
    const staminaFactor = 0.90 + (s.awayPitcherStamina / 100) * 0.10;
    const bonusKmh = quality === 'perfect' ? 5 : quality === 'good' ? 0 : -6;
    const kmh = Math.round(
      (pitchType.minKmh + Math.random() * (pitchType.maxKmh - pitchType.minKmh)) * staminaFactor + bonusKmh
    );

    let forceTake = false;
    if (this._forcedCloseCall && this._forcedCloseCall.callType === 'strike_zone') {
      const trueIsStrike = String(this._forcedCloseCall.trueCall).toUpperCase() === 'STRIKE';
      targetX = trueIsStrike ? 1.01 : 1.11;
      targetY = 0.14;
      forceTake = true;
    }

    const inZone = Math.abs(targetX) <= 1.05 && Math.abs(targetY) <= 1.05;
    const nearZone = Math.abs(targetX) <= 1.32 && Math.abs(targetY) <= 1.32;
    const skill = s.difficulty.aiSwingSkill;

    let swingProb = 0.12;
    if (inZone) {
      swingProb = 0.58 + skill * 0.32 + (s.strikes === 2 ? 0.18 : 0);
      if (quality === 'perfect') swingProb -= 0.14;
    } else if (nearZone) {
      swingProb = 0.32 + (quality === 'perfect' ? 0.22 : 0) - skill * 0.18 + (s.strikes === 2 ? 0.18 : 0);
    }

    const aiWillSwing = forceTake ? false : Math.random() < Math.max(0.05, Math.min(0.95, swingProb));
    const timingErr = (Math.random() * 2 - 1) * (quality === 'perfect' ? 0.15 : quality === 'good' ? 0.10 : 0.05) * (1.25 - skill * 0.6);

    s.pitch = {
      type: pitchType,
      kmh,
      quality,
      flightTime: pitchType.flightTime * 0.95,
      elapsed: 0,
      progress: 0,
      releaseX: 0.14,
      releaseY: -0.55,
      targetX,
      targetY,
      breakX: pitchType.breakX * (quality === 'perfect' ? 1.18 : quality === 'good' ? 0.95 : 0.65),
      breakY: pitchType.breakY * (quality === 'perfect' ? 1.18 : quality === 'good' ? 0.95 : 0.65),
      curX: 0.14,
      curY: -0.55,
      resolved: false,
      aiWillSwing,
      aiSwingAt: Math.max(0.80, Math.min(1.10, 0.96 + timingErr)),
      aiAimErr: (quality === 'perfect' ? 0.55 : quality === 'good' ? 0.34 : 0.14) * (1.25 - skill * 0.65)
    };

    const qText = quality === 'perfect' ? '🔥 完美控球！' : quality === 'good' ? '不錯的進壘點' : '⚠️ 失投！';
    s.lastRadar = { kmh, pitchName: `${pitchType.short}・${qText}` };
    s.tickerText = `${pitchType.name} ${kmh} km/h — ${qText}`;
    s.phase = 'pitch_flight';
    sound.playPitchRelease();
    this.notifyHud();
  }

  // ===== 主迴圈 Update（支援固定子步進與未縮放挑戰重播） =====
  update(dt) {
    const s = this.state;
    if (!s || s.paused) return;

    // 挑戰確認提示中凍結比賽推進，僅衰減視覺特效
    if (s.phase === 'challenge_prompt') {
      this._updateVisualDecays(dt);
      return;
    }

    // 模擬暫停時停止一切推進
    if (s.sim?.active && s.sim.paused) return;

    // 電視輔助判決重播使用未縮放原始 dt（不受 2x/4x 模擬加速影響）
    if (s.phase === 'challenge_review') {
      this._updateVisualDecays(dt);
      this.updateChallengeReview(dt);
      return;
    }

    if (s.phase === 'game_over') {
      this._updateVisualDecays(dt);
      return;
    }

    const speed = (s.sim && s.sim.active) ? (s.sim.speed || 1) : 1;
    const effectiveDt = dt * speed;

    // 當模擬加速（或 dt 較大）時採用 <= 0.02s 固定子步進防止跳過揮棒/進壘判定
    const maxStep = 0.02;
    const steps = speed > 1 || effectiveDt > maxStep ? Math.max(1, Math.ceil(effectiveDt / maxStep)) : 1;
    const stepDt = effectiveDt / steps;

    for (let i = 0; i < steps; i++) {
      if (!this.state || this.state.paused) break;
      const curPhase = this.state.phase;
      if (curPhase === 'challenge_prompt' || curPhase === 'challenge_review' || curPhase === 'game_over') break;
      if (this.state.sim?.active && this.state.sim.paused) break;
      this._stepSimulation(stepDt);
    }
  }

  _updateVisualDecays(dt) {
    const s = this.state;
    if (!s) return;

    if (s.shakeTime > 0) {
      s.shakeTime = Math.max(0, s.shakeTime - dt);
    }

    if (s.lastPitchMarker) {
      s.lastPitchMarker.timer -= dt;
      if (s.lastPitchMarker.timer <= 0) {
        s.lastPitchMarker = null;
      }
    }

    for (let i = s.particles.length - 1; i >= 0; i--) {
      const p = s.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        s.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += p.gravity * dt;
    }

    for (let i = s.impactSparks.length - 1; i >= 0; i--) {
      const sp = s.impactSparks[i];
      sp.life -= dt;
      if (sp.life <= 0) {
        s.impactSparks.splice(i, 1);
        continue;
      }
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
    }
  }

  _stepSimulation(dt) {
    const s = this.state;
    this._updateVisualDecays(dt);

    // 揮棒動畫更新
    if (s.swing.active) {
      s.swing.timer += dt;
      if (!s.swing.evaluated && s.swing.timer >= 0.03 && s.phase === 'pitch_flight' && s.pitch && !s.pitch.resolved) {
        s.swing.evaluated = true;
        this.evaluateBatterSwing(!s.isSpectator && this.isPlayerBatting());
      }
      if (s.swing.timer >= s.swing.duration) {
        s.swing.active = false;
      }
    }

    // 玩家投球量表擺動
    if (s.phase === 'ready' && this.canPlayerPitch() && s.pitchControl.meterActive) {
      const pc = s.pitchControl;
      pc.meterPos += pc.meterDir * pc.meterSpeed * dt;
      if (pc.meterPos >= 1) {
        pc.meterPos = 1;
        pc.meterDir = -1;
      } else if (pc.meterPos <= 0) {
        pc.meterPos = 0;
        pc.meterDir = 1;
      }
    }

    // 階段狀態機
    if (s.phase === 'windup') {
      s.phaseTimer -= dt;
      if (s.phaseTimer <= 0) {
        const pitcherSide = this.isPlayerBatting() ? 'home' : 'away';
        this.launchPitchForSide(pitcherSide);
      }
    } else if (s.phase === 'pitch_flight' && s.pitch) {
      this.updatePitchFlight(dt);
    } else if (s.phase === 'pitch_resolve') {
      s.phaseTimer -= dt;
      if (s.phaseTimer <= 0) {
        this.scheduleNextPitch(0.75);
      }
    } else if (s.phase === 'ball_in_play') {
      this.updateBallInPlay(dt);
    } else if (s.phase === 'inning_switch') {
      s.phaseTimer -= dt;
      if (s.phaseTimer <= 0) {
        this.scheduleNextPitch(0.9);
      }
    }
  }

  updatePitchFlight(dt) {
    const s = this.state;
    const p = s.pitch;
    p.elapsed += dt;
    p.progress = p.elapsed / p.flightTime;

    const t = Math.min(1.15, p.progress);
    const breakCurve = Math.pow(Math.max(0, t), 2.3);
    const linearX = p.releaseX + (p.targetX - p.breakX - p.releaseX) * t;
    const linearY = p.releaseY + (p.targetY - p.breakY - p.releaseY) * t;
    p.curX = linearX + p.breakX * breakCurve;
    p.curY = linearY + p.breakY * breakCurve;

    // 若由 AI 擔任打擊（下半局防守或全場觀賽模式），檢查 AI 揮棒時機
    const aiBatter = !this.isPlayerBatting() || s.isSpectator;
    if (aiBatter && p.aiWillSwing && !s.swing.active && !p.resolved && p.progress >= p.aiSwingAt) {
      s.swing = {
        active: true,
        timer: 0,
        duration: 0.26,
        evaluated: true,
        isPower: Math.random() < 0.35
      };
      sound.playSwing(s.swing.isPower);
      this.evaluateBatterSwing(false);
      return;
    }

    // 球通過本壘板進入捕手手套
    if (!p.resolved && p.progress >= 1.14) {
      p.resolved = true;
      sound.playMittPop();
      this.resolveTakenPitch();
    }
  }

  // ===== 判定揮棒與擊球物理 =====
  evaluateBatterSwing(isPlayer) {
    const s = this.state;
    const p = s.pitch;
    if (!p || p.resolved) return;

    const timingOffset = p.progress - 0.96;
    const isPower = s.swing.isPower;

    let spatialDist;
    let aimDx;
    let aimDy;

    if (isPlayer) {
      aimDx = s.aim.x - p.curX;
      aimDy = s.aim.y - p.curY;
      spatialDist = Math.hypot(aimDx, aimDy);
    } else {
      const ang = Math.random() * Math.PI * 2;
      spatialDist = Math.random() * (p.aiAimErr || 0.35) + (Math.abs(p.targetX) > 1.05 || Math.abs(p.targetY) > 1.05 ? 0.35 : 0);
      aimDx = Math.cos(ang) * spatialDist;
      aimDy = Math.sin(ang) * spatialDist;
    }

    const scale = isPlayer ? s.difficulty.sweetSpotScale : 1.0;
    const maxTiming = (isPower ? 0.15 : 0.19) * (isPlayer && s.isHRDerby ? 1.15 : 1.0);
    const maxRadius = (isPower ? 0.66 : 0.88) * scale;

    if (Math.abs(timingOffset) > maxTiming || spatialDist > maxRadius) {
      p.resolved = true;
      sound.playMittPop();
      this.registerStrike(true, p.progress > 0.85 ? '揮棒落空！' : '太早出棒・揮空！');
      return;
    }

    // 擊中球！
    p.resolved = true;
    const timingScore = Math.max(0, 1 - Math.abs(timingOffset) / maxTiming);
    const spatialScore = Math.max(0, 1 - spatialDist / maxRadius);
    let contactQuality = Math.min(1, timingScore * 0.52 + spatialScore * 0.48);

    if (isPlayer && s.isHRDerby && contactQuality > 0.68) {
      contactQuality = Math.min(1, contactQuality + 0.14);
    }

    sound.playBatCrack(contactQuality);
    this.spawnImpactSparks(p.curX, p.curY, contactQuality);
    if (contactQuality > 0.78) {
      this.triggerShake(0.24, contactQuality > 0.9 ? 11 : 6);
    }

    const powerBonus = isPower ? 18 : 0;
    const evKmh = Math.round(
      92 + contactQuality * 68 + powerBonus + (p.kmh - 135) * 0.22 + (Math.random() * 8 - 4)
    );

    let launchDeg = 17 + aimDy * 34 + (isPower ? 6 : -2) + (Math.random() * 10 - 5);
    if (contactQuality > 0.82 && Math.abs(aimDy) < 0.25) {
      launchDeg = 24 + Math.random() * 11;
    }
    launchDeg = Math.max(-14, Math.min(62, Math.round(launchDeg)));

    let sprayDeg = (timingOffset / maxTiming) * 54 + (Math.random() * 14 - 7);
    if (contactQuality < 0.30 && Math.random() < 0.65) {
      sprayDeg = (sprayDeg >= 0 ? 1 : -1) * (47 + Math.random() * 20);
    }
    sprayDeg = Math.max(-72, Math.min(72, sprayDeg));

    const isFoul = Math.abs(sprayDeg) > 45;

    const evMs = evKmh / 3.6;
    const radLa = (Math.max(4, launchDeg) * Math.PI) / 180;
    let rawDist;
    if (launchDeg <= 4) {
      rawDist = Math.max(12, Math.min(72, evMs * 1.15 + (launchDeg + 14) * 1.2));
    } else {
      const g = 9.81;
      const vacuumDist = (evMs * evMs * Math.sin(2 * radLa)) / g;
      rawDist = vacuumDist * 0.64;
    }

    const distance = Math.max(8, Math.round(rawDist));
    const fenceDist = getFenceDistance(sprayDeg);
    const isHomeRun = !isFoul && launchDeg >= 15 && launchDeg <= 50 && distance >= fenceDist;

    let grade = 'WEAK';
    if (contactQuality >= 0.82) grade = 'PERFECT';
    else if (contactQuality >= 0.56) grade = 'GOOD';

    if (this.isPlayerBatting()) {
      s.playerStats.maxEv = Math.max(s.playerStats.maxEv, evKmh);
      if (isHomeRun) s.playerStats.maxDist = Math.max(s.playerStats.maxDist, distance);
    }

    if (this.cb.onStatcast) {
      this.cb.onStatcast({ evKmh, launchDeg, distance, grade, isFoul, isHomeRun });
    }

    this.startBallInPlay({
      evKmh,
      launchDeg,
      sprayDeg,
      distance,
      fenceDist,
      isFoul,
      isHomeRun,
      grade,
      contactQuality
    });
  }

  spawnImpactSparks(normX, normY, quality = 0.7) {
    const s = this.state;
    if (!s) return;
    const count = Math.round(10 + quality * 14);
    const colors = quality >= 0.8 ? ['#fde047', '#fb923c', '#ffffff'] : ['#38bdf8', '#fde047', '#e2e8f0'];
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 3.8;
      s.impactSparks.push({
        x: normX,
        y: normY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.22 + Math.random() * 0.22,
        maxLife: 0.44,
        color: colors[i % colors.length],
        size: 2 + Math.random() * 2.5
      });
    }
  }

  // ===== 建立全景球場飛行與守備演算（含 R2 close-call 評估） =====
  startBallInPlay(rawHit) {
    const s = this.state;
    const hit = { ...rawHit };

    // 處理確定性測試掛鉤：base_play 或 hr_foul
    let forcedSpec = null;
    if (!s.isHRDerby && this._forcedCloseCall && (this._forcedCloseCall.callType === 'base_play' || this._forcedCloseCall.callType === 'hr_foul')) {
      forcedSpec = { ...this._forcedCloseCall };
      this._forcedCloseCall = null;
    }

    let outcome = 'single';
    let basesAdv = 1;
    let bestFielderIdx = 7;
    let bestDist = Infinity;

    if (forcedSpec && forcedSpec.callType === 'hr_foul') {
      const initCall = normalizeHitCall(forcedSpec.initialCall);
      const trueCall = normalizeHitCall(forcedSpec.trueCall);
      const focusTarget = forcedSpec.focusTarget || ((initCall === 'FOUL' || trueCall === 'FOUL') ? 'foul_pole' : 'fence_wall');

      if (focusTarget === 'foul_pole') {
        const isTrueFair = trueCall === 'HOME RUN';
        hit.sprayDeg = isTrueFair ? -43.8 : -46.2;
        hit.fenceDist = getFenceDistance(hit.sprayDeg);
        hit.distance = Math.round(hit.fenceDist + 4);
        hit.launchDeg = 28;
      } else {
        hit.sprayDeg = 12;
        hit.fenceDist = getFenceDistance(hit.sprayDeg);
        hit.distance = Math.round(trueCall === 'HOME RUN' ? hit.fenceDist + 1.8 : hit.fenceDist - 1.8);
        hit.launchDeg = 24;
      }

      if (initCall === 'FOUL') {
        hit.isFoul = true;
        hit.isHomeRun = false;
        outcome = 'foul';
        basesAdv = 0;
      } else if (initCall === 'DOUBLE') {
        hit.isFoul = false;
        hit.isHomeRun = false;
        outcome = 'double';
        basesAdv = 2;
      } else {
        hit.isFoul = false;
        hit.isHomeRun = true;
        outcome = 'homerun';
        basesAdv = 4;
      }
      forcedSpec._normalizedInit = initCall;
      forcedSpec._normalizedTrue = trueCall;
      forcedSpec._focusTarget = focusTarget;
    } else if (forcedSpec && forcedSpec.callType === 'base_play') {
      const initCall = normalizeHitCall(forcedSpec.initialCall);
      const trueCall = normalizeHitCall(forcedSpec.trueCall);
      hit.isFoul = false;
      hit.isHomeRun = false;
      hit.launchDeg = 2;
      hit.sprayDeg = initCall === 'DOUBLE' ? 24 : -14;
      hit.distance = initCall === 'DOUBLE' ? 78 : 34;
      hit.fenceDist = getFenceDistance(hit.sprayDeg);

      if (initCall === 'DOUBLE_PLAY') {
        outcome = 'double_play';
        basesAdv = 0;
      } else if (initCall === 'OUT') {
        outcome = 'groundout';
        basesAdv = 0;
      } else if (initCall === 'DOUBLE') {
        outcome = 'double';
        basesAdv = 2;
      } else {
        outcome = 'single';
        basesAdv = 1;
      }
      forcedSpec._normalizedInit = initCall;
      forcedSpec._normalizedTrue = trueCall;
      forcedSpec._focusTarget = forcedSpec.focusTarget || ((outcome === 'double_play' || outcome === 'double') ? '2B' : '1B');
    }

    const radSpray = (hit.sprayDeg * Math.PI) / 180;
    const landX = Math.sin(radSpray) * hit.distance;
    const landY = Math.cos(radSpray) * hit.distance;

    let hangTime;
    if (hit.launchDeg <= 5) {
      hangTime = Math.max(0.55, hit.distance / Math.max(16, (hit.evKmh / 3.6) * 0.72));
    } else {
      const evMs = hit.evKmh / 3.6;
      const vz = evMs * Math.sin((hit.launchDeg * Math.PI) / 180) * 0.82;
      hangTime = Math.max(0.85, Math.min(4.6, (2 * vz) / 9.81));
    }

    const peakHeight = hit.launchDeg <= 5
      ? 1.2
      : Math.max(3, 0.125 * 9.81 * hangTime * hangTime);

    s.fielders.forEach((f, idx) => {
      if (idx === 1 && hit.distance > 18) return;
      const d = Math.hypot(f.x - landX, f.y - landY);
      if (d < bestDist) {
        bestDist = d;
        bestFielderIdx = idx;
      }
    });

    if (!forcedSpec) {
      if (hit.isFoul) {
        outcome = 'foul';
        basesAdv = 0;
      } else if (hit.isHomeRun) {
        outcome = 'homerun';
        basesAdv = 4;
      } else if (s.isHRDerby) {
        outcome = 'derby_miss';
        basesAdv = 0;
      } else {
        const fielder = s.fielders[bestFielderIdx];
        const fielderReach = fielder.speed * (hangTime - 0.18) + 2.2;

        if (hit.launchDeg > 11) {
          if (bestDist <= fielderReach && hit.distance < hit.fenceDist) {
            outcome = 'flyout';
            basesAdv = 0;
          } else if (hit.distance >= hit.fenceDist - 12 && Math.abs(hit.sprayDeg) > 16) {
            outcome = 'triple';
            basesAdv = 3;
          } else if (hit.distance >= 76) {
            outcome = 'double';
            basesAdv = 2;
          } else {
            outcome = 'single';
            basesAdv = 1;
          }
        } else {
          const infieldReach = fielder.speed * (hangTime * 1.1) + 2.6;
          if (hit.distance < 48 && bestDist <= infieldReach && hit.evKmh < 158) {
            if (s.bases[0] && s.outs < 2 && hit.evKmh < 142 && Math.random() < 0.55) {
              outcome = 'double_play';
            } else {
              outcome = 'groundout';
            }
            basesAdv = 0;
          } else if (hit.distance >= 74) {
            outcome = 'double';
            basesAdv = 2;
          } else {
            outcome = 'single';
            basesAdv = 1;
          }
        }
      }
    }

    const isFlyBall = !hit.isFoul && !hit.isHomeRun && hit.launchDeg > 11 && outcome !== 'derby_miss';
    const chaser = s.fielders[bestFielderIdx];
    let chaseSpeed = chaser.speed * 1.15;
    if (!hit.isFoul) {
      chaser.targetX = Math.max(-72, Math.min(72, landX));
      chaser.targetY = Math.max(4, Math.min(hit.fenceDist - 2, landY));
      const interceptDist = Math.hypot(chaser.targetX - chaser.x, chaser.targetY - chaser.y);
      if (outcome === 'flyout' || outcome === 'groundout' || outcome === 'double_play') {
        // 確保接殺／封殺時守備員視覺上準時奔跑到位接捕
        chaseSpeed = Math.max(chaser.speed * 1.18, interceptDist / Math.max(0.22, hangTime - 0.04));
      } else if (isFlyBall && (outcome === 'single' || outcome === 'double' || outcome === 'triple')) {
        // 安打落地時讓守備員全力追趕但略差幾步，讓玩家清楚看到「沒接到球落地」
        const maxReachBeforeDrop = Math.max(0, interceptDist - 4.5);
        chaseSpeed = Math.min(chaser.speed * 1.05, Math.max(4.5, maxReachBeforeDrop / Math.max(0.35, hangTime)));
      }
      chaser.chaseSpeed = chaseSpeed;
      chaser.facingAngle = Math.atan2(chaser.targetY - chaser.y, chaser.targetX - chaser.x);
      chaser.action = isFlyBall ? 'chasing_fly' : 'chasing_ground';
      chaser.catchAnim = 0;
    }

    // 評估是否為 R2 爭議接近判決 (base_play 或 hr_foul)
    let closePlay = null;
    if (!s.isHRDerby && forcedSpec) {
      if (forcedSpec.callType === 'hr_foul') {
        const initC = forcedSpec._normalizedInit;
        const trueC = forcedSpec._normalizedTrue;
        closePlay = {
          callType: 'hr_foul',
          initialCall: initC,
          trueCall: trueC,
          overturned: initC !== trueC,
          focusTarget: forcedSpec._focusTarget,
          summary: forcedSpec._focusTarget === 'foul_pole' ? '標竿邊界球爭議' : '全壘打牆緣落點爭議',
          detail: `原判 ${initC}（落點 ${hit.distance}m / 牆距 ${Math.round(hit.fenceDist)}m）`,
          forced: true,
          telemetry: {
            sprayDeg: hit.sprayDeg,
            distance: hit.distance,
            fenceDist: hit.fenceDist,
            landX,
            landY
          }
        };
      } else {
        const initC = forcedSpec._normalizedInit;
        const trueC = forcedSpec._normalizedTrue;
        const baseIdx = forcedSpec._focusTarget === '2B' ? 2 : 1;
        const isTrueSafe = ['SAFE', 'SINGLE', 'DOUBLE', 'fielders_choice'].includes(trueC);
        const marginSec = isTrueSafe ? -0.06 : 0.06;
        closePlay = {
          callType: 'base_play',
          initialCall: initC,
          trueCall: trueC,
          overturned: initC !== trueC,
          focusTarget: forcedSpec._focusTarget,
          summary: `${forcedSpec._focusTarget} 接近攻防 Safe / Out`,
          detail: `原判 ${initC}（時間差 ${Math.abs(marginSec).toFixed(2)}s）`,
          forced: true,
          telemetry: {
            baseIdx,
            runnerProg: baseIdx === 2 ? 1.97 : 0.98,
            throwT: 1.0,
            marginSec
          }
        };
      }
    } else if (!s.isHRDerby) {
      // 自然比賽中的 hr_foul 邊界檢測
      const poleCheck = hit.distance >= hit.fenceDist - 6 && Math.abs(Math.abs(hit.sprayDeg) - 45) <= 3.5;
      const wallCheck = !hit.isFoul && Math.abs(hit.distance - hit.fenceDist) <= 3.5 && hit.launchDeg >= 14;
      if (poleCheck) {
        const initCall = hit.isFoul ? 'FOUL' : 'HOME RUN';
        const trueCall = Math.random() < 0.38 ? (initCall === 'FOUL' ? 'HOME RUN' : 'FOUL') : initCall;
        closePlay = {
          callType: 'hr_foul',
          initialCall: initCall,
          trueCall,
          overturned: initCall !== trueCall,
          focusTarget: 'foul_pole',
          summary: '邊線標竿全壘打 / 界外爭議',
          detail: `原判 ${initCall}・方位 ${hit.sprayDeg.toFixed(1)}°`,
          forced: false,
          telemetry: {
            sprayDeg: trueCall === 'HOME RUN' ? (hit.sprayDeg >= 0 ? 44.1 : -44.1) : (hit.sprayDeg >= 0 ? 45.9 : -45.9),
            distance: hit.distance,
            fenceDist: hit.fenceDist,
            landX,
            landY
          }
        };
      } else if (wallCheck && (outcome === 'homerun' || outcome === 'double')) {
        const initCall = outcome === 'homerun' ? 'HOME RUN' : 'DOUBLE';
        const trueCall = Math.random() < 0.35 ? (initCall === 'HOME RUN' ? 'DOUBLE' : 'HOME RUN') : initCall;
        closePlay = {
          callType: 'hr_foul',
          initialCall: initCall,
          trueCall,
          overturned: initCall !== trueCall,
          focusTarget: 'fence_wall',
          summary: '全壘打牆黃線邊緣判決',
          detail: `原判 ${initCall}・距離 ${hit.distance}m / 牆距 ${Math.round(hit.fenceDist)}m`,
          forced: false,
          telemetry: {
            sprayDeg: hit.sprayDeg,
            distance: trueCall === 'HOME RUN' ? hit.fenceDist + 1.4 : hit.fenceDist - 1.4,
            fenceDist: hit.fenceDist,
            landX,
            landY
          }
        };
      } else if (outcome === 'groundout' || outcome === 'double_play' || outcome === 'single' || outcome === 'double') {
        const baseIdx = (outcome === 'double_play' || outcome === 'double') ? 2 : 1;
        const focusTarget = baseIdx === 2 ? '2B' : '1B';
        const runDist = outcome === 'double' ? FIELD_GEOM.baseDist * 2 : FIELD_GEOM.baseDist;
        const runnerArriveTime = runDist / 7.6;
        const pickupTime = Math.max(hangTime, bestDist / chaser.speed + 0.45);
        const throwDist = Math.hypot(chaser.targetX - BASE_COORDS[baseIdx].x, chaser.targetY - BASE_COORDS[baseIdx].y);
        const ballArriveTime = pickupTime + throwDist / 34;
        let marginSec = runnerArriveTime - ballArriveTime;

        if (Math.abs(marginSec) <= 0.18) {
          const initCall = outcome === 'double_play' ? 'DOUBLE_PLAY' : outcome === 'groundout' ? 'OUT' : 'SAFE';
          let trueCall = initCall;
          if (Math.random() < 0.38) {
            if (initCall === 'OUT') {
              trueCall = 'SAFE';
              marginSec = -Math.max(0.03, Math.abs(marginSec));
            } else if (initCall === 'DOUBLE_PLAY') {
              trueCall = 'fielders_choice';
              marginSec = -Math.max(0.03, Math.abs(marginSec));
            } else {
              trueCall = 'OUT';
              marginSec = Math.max(0.03, Math.abs(marginSec));
            }
          }
          closePlay = {
            callType: 'base_play',
            initialCall: initCall,
            trueCall,
            overturned: initCall !== trueCall,
            focusTarget,
            summary: `${focusTarget} 接近攻防 Safe / Out`,
            detail: `原判 ${initCall}（時間差 ${Math.abs(marginSec).toFixed(2)}s）`,
            forced: false,
            telemetry: {
              baseIdx,
              runnerProg: baseIdx === 2 ? 1.97 : 0.98,
              throwT: 1.0,
              marginSec
            }
          };
        }
      }
    }

    // 建立動畫跑壘員（高飛球時壘上跑者須待命確認未被接殺才起跑）
    const runners = [];
    if (!hit.isFoul && outcome !== 'derby_miss') {
      const batterTarget = outcome === 'homerun' ? 4 : Math.max(1, basesAdv);
      runners.push({
        fromBase: 0,
        progress: 0,
        targetBase: batterTarget,
        speed: outcome === 'homerun' ? 0.55 : 0.86,
        isBatter: true,
        waitForDrop: isFlyBall,
        leadBase: 0.92,
        state: isFlyBall ? 'watching_fly' : 'sprinting',
        statusText: isFlyBall ? '觀察落點' : ''
      });
      for (let b = 0; b < 3; b++) {
        if (s.bases[b]) {
          const baseNum = b + 1;
          const target = outcome === 'homerun' ? 4 : Math.min(4, baseNum + Math.max(0, basesAdv));
          runners.push({
            fromBase: baseNum,
            progress: baseNum,
            targetBase: target,
            speed: 0.84,
            isBatter: false,
            waitForDrop: isFlyBall,
            leadBase: baseNum + 0.14,
            state: isFlyBall ? 'waiting_drop' : 'sprinting',
            statusText: isFlyBall ? '待命・等落地' : ''
          });
        }
      }
    }

    s.runners = runners;
    s.view = 'field';
    s.phase = 'ball_in_play';
    s.camera = {
      targetX: hit.isFoul ? 0 : Math.max(-52, Math.min(52, (landX + chaser.x) * 0.42)),
      targetY: hit.isFoul ? 45 : Math.max(28, Math.min(96, (landY + chaser.y) * 0.48 + 8)),
      zoom: hit.isHomeRun ? 0.94 : isFlyBall ? 1.24 : 1.15
    };

    const extraAfterLanding = hit.isFoul
      ? 0.4
      : hit.isHomeRun
      ? 1.1
      : isFlyBall && basesAdv > 0
      ? 1.55
      : 1.05;

    s.battedBall = {
      ...hit,
      isFlyBall,
      dropConfirmed: false,
      landX,
      landY,
      x: 0,
      y: 0,
      z: 1.0,
      hangTime,
      peakHeight,
      elapsed: 0,
      totalDuration: hit.isFoul ? Math.min(1.7, hangTime + 0.4) : hit.isHomeRun ? Math.max(2.9, hangTime + 1.1) : Math.max(2.2, hangTime + extraAfterLanding),
      outcome,
      basesAdv,
      chaserIdx: bestFielderIdx,
      caughtOrLanded: false,
      pickupAt: null,
      throwBall: null,
      trail: [],
      closePlay
    };

    if (hit.isHomeRun) {
      sound.playHomeRunFanfare();
      this.spawnFireworks(landX, landY);
      const rbi = 1 + s.bases.filter(Boolean).length;
      const hrLabel = rbi === 4 ? 'GRAND SLAM! 滿貫砲!' : rbi === 3 ? '3-RUN HOME RUN!' : rbi === 2 ? '2-RUN HOME RUN!' : 'HOME RUN! 全壘打!';
      const dirText = hit.sprayDeg < -14 ? '左外野' : hit.sprayDeg > 14 ? '右外野' : '中外野';
      this.showBanner(hrLabel, `${dirText}超大號全壘打・${hit.distance} m (${hit.evKmh} km/h)`, 'homerun', 2.8);
      s.tickerText = `💥 ${this.getCurrentBatterName()} 轟出 ${dirText} ${hit.distance} 公尺全壘打！`;
    } else if (hit.isFoul) {
      s.tickerText = '界外球！FOUL BALL';
    } else if (isFlyBall) {
      const hasRunners = s.bases.some(Boolean);
      s.tickerText = hasRunners
        ? `⚾ 高飛球！${chaser.pos} 追球中 — 壘上跑者待命確認是否接殺...`
        : `⚾ 深遠飛球！${chaser.pos} 全力追球中...`;
    } else {
      s.tickerText = `${this.getCurrentBatterName()} 擊出強勁滾地球！${chaser.pos} 趨前攔截！`;
    }

    this.notifyHud();
  }

  updateBallInPlay(dt) {
    const s = this.state;
    const b = s.battedBall;
    if (!b) return;

    const chaser = s.fielders[b.chaserIdx];
    b.elapsed += dt;
    const t = Math.min(1, b.elapsed / b.hangTime);

    if (b.elapsed <= b.hangTime) {
      b.x = b.landX * t;
      b.y = b.landY * t;
      if (b.launchDeg <= 5) {
        b.z = Math.abs(Math.sin(t * Math.PI * 4)) * (1 - t * 0.7) * 1.1;
      } else {
        b.z = 1.0 * (1 - t) + 4 * b.peakHeight * t * (1 - t);
      }
      b.trail.push({ x: b.x, y: b.y, z: b.z });
      if (b.trail.length > 26) b.trail.shift();

      // 動態鏡頭追蹤球與追球守備員，讓玩家清楚看到守備員跑去接球
      const focusX = b.isFoul ? 0 : (b.isFlyBall && chaser ? (b.x * 0.52 + chaser.x * 0.48) : b.x * 0.55);
      const focusY = b.isFoul ? 44 : (b.isFlyBall && chaser ? (b.y * 0.55 + chaser.y * 0.45) : b.y * 0.65 + 16);
      s.camera = {
        targetX: Math.max(-54, Math.min(54, focusX)),
        targetY: Math.max(24, Math.min(100, focusY)),
        zoom: b.isHomeRun ? 0.95 : b.isFlyBall ? 1.26 : 1.16
      };
    } else if (!b.caughtOrLanded) {
      b.caughtOrLanded = true;
      b.x = b.landX;
      b.y = b.landY;
      b.z = 0;

      if (b.outcome === 'flyout') {
        sound.playFielderCatch();
        if (chaser) {
          chaser.x = b.landX;
          chaser.y = b.landY;
          chaser.hasBall = true;
          chaser.action = 'caught';
          chaser.catchAnim = 1.0;
        }
        // 高飛接殺！壘上等待的跑者必須回壘，打者停步出局
        s.runners.forEach(r => {
          if (r.isBatter) {
            r.state = 'out';
            r.statusText = '接殺出局';
          } else {
            r.state = 'retreating';
            r.statusText = '接殺！回壘';
          }
        });
        s.camera = {
          targetX: Math.max(-52, Math.min(52, b.landX * 0.72)),
          targetY: Math.max(28, Math.min(98, b.landY * 0.8)),
          zoom: 1.32
        };
        s.tickerText = `🧤 ${chaser ? chaser.pos : '野手'} 穩穩接殺出局！壘上跑者返回原壘！`;
        this.showBanner('OUT! 高飛接殺', `${chaser ? chaser.pos : '野手'} 追球成功接殺出局！`, 'strikeout', 1.4);
      } else if (b.outcome === 'groundout' || b.outcome === 'double_play') {
        sound.playFielderCatch();
        sound.playThrowWhoosh();
        const f = chaser;
        f.x = b.landX;
        f.y = b.landY;
        f.action = 'throwing';
        f.catchAnim = 1.0;
        const targetBaseIdx = (b.outcome === 'double_play' || b.closePlay?.focusTarget === '2B') ? 2 : 1;
        f.facingAngle = Math.atan2(BASE_COORDS[targetBaseIdx].y - f.y, BASE_COORDS[targetBaseIdx].x - f.x);
        b.throwBall = {
          fromX: f.x,
          fromY: f.y,
          toX: BASE_COORDS[targetBaseIdx].x,
          toY: BASE_COORDS[targetBaseIdx].y,
          t: 0,
          relayToFirst: b.outcome === 'double_play',
          relayed: false
        };
        if (b.closePlay || b.outcome === 'double_play') {
          sound.playBaseSlide();
        }
        if (b.outcome === 'double_play') {
          sound.playCrowdGroan();
        }
        s.camera = {
          targetX: BASE_COORDS[targetBaseIdx].x * 0.7,
          targetY: BASE_COORDS[targetBaseIdx].y + 8,
          zoom: 1.32
        };
        this.showBanner(
          b.outcome === 'double_play' ? 'DOUBLE PLAY! 雙殺!' : 'OUT! 刺殺出局',
          b.outcome === 'double_play' ? '精彩的 6-4-3 雙殺守備！' : '傳向一壘成功封殺！',
          'strikeout',
          1.4
        );
      } else if (b.outcome === 'single' || b.outcome === 'double' || b.outcome === 'triple') {
        // 確認球落地未被接殺！釋放全部待命跑者全力起跑！
        b.dropConfirmed = true;
        sound.playCrowdCheer(0.9, 0.14);

        // 草皮落地彈跳塵土粒子
        for (let k = 0; k < 8; k++) {
          const ang = (Math.PI * 2 * k) / 8 + Math.random() * 0.3;
          s.particles.push({
            x: b.landX,
            y: b.landY,
            vx: Math.cos(ang) * (5 + Math.random() * 5),
            vy: Math.sin(ang) * (5 + Math.random() * 5),
            gravity: -4,
            life: 0.45,
            maxLife: 0.45,
            color: '#d9f99d',
            size: 2.5
          });
        }

        const hadWaitingRunners = s.runners.some(r => !r.isBatter && r.waitForDrop);
        s.runners.forEach(r => {
          r.state = 'sprinting';
          r.statusText = b.isFlyBall ? (r.isBatter ? '落地衝刺！' : '落地！起跑！') : '';
          r.speed = Math.max(r.speed, 1.05);
        });

        // 守備員繼續追趕落地滾動的球並準備回傳內野
        if (chaser) {
          const rad = (b.sprayDeg * Math.PI) / 180;
          const stopDist = Math.min(b.fenceDist - 2, b.distance + 8);
          chaser.targetX = Math.max(-74, Math.min(74, Math.sin(rad) * stopDist));
          chaser.targetY = Math.max(4, Math.min(b.fenceDist - 2, Math.cos(rad) * stopDist));
          chaser.chaseSpeed = chaser.speed * 1.35;
          chaser.action = 'chasing_bounce';
        }
        b.pickupAt = b.hangTime + 0.52;

        if (b.closePlay) {
          sound.playBaseSlide();
          const targetBaseIdx = b.closePlay.focusTarget === '2B' ? 2 : 1;
          const f = chaser;
          b.throwBall = {
            fromX: f.x,
            fromY: f.y,
            toX: BASE_COORDS[targetBaseIdx].x,
            toY: BASE_COORDS[targetBaseIdx].y,
            t: 0,
            relayToFirst: false,
            relayed: false
          };
          sound.playThrowWhoosh();
          s.camera = {
            targetX: BASE_COORDS[targetBaseIdx].x * 0.7,
            targetY: BASE_COORDS[targetBaseIdx].y + 8,
            zoom: 1.32
          };
        } else {
          // 鏡頭拉開看跑者衝刺與外野回傳
          s.camera = {
            targetX: Math.max(-28, Math.min(28, b.landX * 0.25)),
            targetY: 42,
            zoom: 1.04
          };
        }

        const titles = { single: 'SINGLE! 一壘安打!', double: 'DOUBLE! 二壘安打!', triple: 'TRIPLE! 三壘安打!' };
        const subMsg = b.isFlyBall && hadWaitingRunners
          ? `球落地未被接殺・跑者全員起跑！(${b.evKmh} km/h)`
          : `落點空檔未被接殺・初速 ${b.evKmh} km/h`;
        s.tickerText = b.isFlyBall
          ? `🔥 球落地未被接殺！${hadWaitingRunners ? '跑者確認後全力起跑！' : '安全落地形成安打！'}`
          : s.tickerText;
        this.showBanner(titles[b.outcome], subMsg, 'hit', 1.5);
      } else if (b.outcome === 'foul') {
        this.showBanner('FOUL BALL', '界外球', 'normal', 1.0);
      } else if (b.outcome === 'derby_miss') {
        this.showBanner(`${b.distance} m`, '差一點點！未能飛越全壘打牆', 'normal', 1.2);
      }
      this.notifyHud();
    } else if (!b.throwBall && (b.outcome === 'single' || b.outcome === 'double' || b.outcome === 'triple')) {
      const rollDt = Math.min(0.5, b.elapsed - b.hangTime);
      const rad = (b.sprayDeg * Math.PI) / 180;
      const extra = rollDt * 13;
      b.x = b.landX + Math.sin(rad) * extra;
      b.y = b.landY + Math.cos(rad) * extra;
      b.z = Math.abs(Math.sin(rollDt * Math.PI * 5)) * (1 - rollDt * 1.6) * 0.9;

      // 外野手撿起滾地球後回傳內野（2B 或 1B）
      if (b.pickupAt && b.elapsed >= b.pickupAt && chaser) {
        const relayBaseIdx = b.outcome === 'single' ? 2 : (b.outcome === 'double' ? 2 : 3);
        chaser.x = b.x;
        chaser.y = b.y;
        chaser.action = 'throwing';
        chaser.facingAngle = Math.atan2(BASE_COORDS[relayBaseIdx].y - chaser.y, BASE_COORDS[relayBaseIdx].x - chaser.x);
        sound.playFielderCatch();
        sound.playThrowWhoosh();
        b.throwBall = {
          fromX: chaser.x,
          fromY: chaser.y,
          toX: BASE_COORDS[relayBaseIdx].x,
          toY: BASE_COORDS[relayBaseIdx].y,
          t: 0,
          relayToFirst: false,
          relayed: false
        };
      }
    }

    if (b.throwBall) {
      b.throwBall.t = Math.min(1, b.throwBall.t + dt * 2.5);
      b.x = b.throwBall.fromX + (b.throwBall.toX - b.throwBall.fromX) * b.throwBall.t;
      b.y = b.throwBall.fromY + (b.throwBall.toY - b.throwBall.fromY) * b.throwBall.t;
      b.z = Math.sin(b.throwBall.t * Math.PI) * 3.5;

      // 雙殺於二壘封殺後轉傳一壘
      if (b.throwBall.t >= 1 && b.throwBall.relayToFirst && !b.throwBall.relayed) {
        b.throwBall.relayed = true;
        b.throwBall.fromX = BASE_COORDS[2].x;
        b.throwBall.fromY = BASE_COORDS[2].y;
        b.throwBall.toX = BASE_COORDS[1].x;
        b.throwBall.toY = BASE_COORDS[1].y;
        b.throwBall.t = 0;
        sound.playThrowWhoosh();
        s.camera = {
          targetX: BASE_COORDS[1].x * 0.7,
          targetY: BASE_COORDS[1].y + 8,
          zoom: 1.32
        };
      }
    }

    // 更新守備員追球奔跑動作
    s.fielders.forEach((f, idx) => {
      if (f.catchAnim > 0) {
        f.catchAnim = Math.max(0, f.catchAnim - dt * 1.8);
      }
      if (idx === b.chaserIdx && !b.isFoul) {
        const dx = f.targetX - f.x;
        const dy = f.targetY - f.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.35 && f.action !== 'caught' && f.action !== 'throwing') {
          const spd = f.chaseSpeed || (f.speed * 1.15);
          const step = Math.min(d, spd * dt);
          f.x += (dx / d) * step;
          f.y += (dy / d) * step;
          f.facingAngle = Math.atan2(dy, dx);
          f.animPhase += dt * 16;
        }
      }
    });

    // 更新跑壘員（高飛球落地前待命／接殺回壘／落地確認後全力衝刺）
    s.runners.forEach(r => {
      if (r.state === 'waiting_drop') {
        // 壘上跑者小幅離壘待命，絕不提前起跑
        if (r.progress < r.leadBase) {
          r.progress = Math.min(r.leadBase, r.progress + 0.38 * dt);
        }
      } else if (r.state === 'watching_fly') {
        // 打者衝向一壘但尚未過壘，等待確認落點
        if (r.progress < r.leadBase) {
          r.progress = Math.min(r.leadBase, r.progress + r.speed * dt * 1.15);
        }
      } else if (r.state === 'retreating') {
        // 高飛接殺後跑者迅速回壘
        if (r.progress > r.fromBase) {
          r.progress = Math.max(r.fromBase, r.progress - 0.95 * dt);
        }
      } else if (r.state === 'out') {
        // 打者被接殺後減速停步
        if (r.progress < Math.min(0.98, r.leadBase + 0.04)) {
          r.progress += 0.15 * dt;
        }
      } else {
        // 確認未接殺（或滾地球／全壘打）：全力衝刺至目標壘包
        const boost = (b.isFlyBall && b.dropConfirmed) ? 1.85 : 1.45;
        if (r.progress < r.targetBase) {
          r.progress = Math.min(r.targetBase, r.progress + r.speed * dt * boost);
        }
      }
    });

    if (b.elapsed >= b.totalDuration) {
      this.finalizeBallInPlay(b);
    }
  }

  // ===== 快照擷取與還原 (R2 防錯亂契約) =====
  capturePlaySnapshot() {
    const s = this.state;
    return {
      inning: s.inning,
      half: s.half,
      balls: s.balls,
      strikes: s.strikes,
      outs: s.outs,
      bases: [...s.bases],
      awayScore: s.awayScore,
      homeScore: s.homeScore,
      awayHits: s.awayHits,
      homeHits: s.homeHits,
      awayLine: [...s.awayLine],
      homeLine: [...s.homeLine],
      awayBatterIdx: s.awayBatterIdx,
      homeBatterIdx: s.homeBatterIdx,
      awayPitcherStamina: s.awayPitcherStamina,
      homePitcherStamina: s.homePitcherStamina,
      playerStats: { ...s.playerStats },
      batterRecords: structuredClone(s.batterRecords),
      pendingCareerDelta: { hits: 0, homeRuns: 0, maxHrDist: 0 }
    };
  }

  restorePlaySnapshot(snap) {
    const s = this.state;
    if (!s || !snap) return;
    s.inning = snap.inning;
    s.half = snap.half;
    s.balls = snap.balls;
    s.strikes = snap.strikes;
    s.outs = snap.outs;
    s.bases = [...snap.bases];
    s.awayScore = snap.awayScore;
    s.homeScore = snap.homeScore;
    s.awayHits = snap.awayHits;
    s.homeHits = snap.homeHits;
    s.awayLine = [...snap.awayLine];
    s.homeLine = [...snap.homeLine];
    s.awayBatterIdx = snap.awayBatterIdx;
    s.homeBatterIdx = snap.homeBatterIdx;
    s.awayPitcherStamina = snap.awayPitcherStamina;
    s.homePitcherStamina = snap.homePitcherStamina;
    s.playerStats = { ...snap.playerStats };
    s.batterRecords = structuredClone(snap.batterRecords);
  }

  commitCareerDelta(delta) {
    const s = this.state;
    if (!s || s.isSpectator || !delta) return;
    if (delta.hits > 0 || delta.homeRuns > 0 || delta.maxHrDist > 0) {
      this.career.hits += delta.hits || 0;
      this.career.homeRuns += delta.homeRuns || 0;
      if (delta.maxHrDist) {
        this.career.maxHrDist = Math.max(this.career.maxHrDist, delta.maxHrDist);
      }
      saveCareerStats(this.career);
    }
  }

  commitPostPlayTransition(nextDelay = 0.85, usePitchResolve = false) {
    const s = this.state;
    if (!s || s.phase === 'game_over') return;

    if (s.outs >= 3) {
      this.switchHalfInning();
      return;
    }

    const playerBat = this.isPlayerBatting();
    if (!playerBat && s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
      this.showBanner('WALK-OFF!', `${s.homeTeam.name} 敲出再見安打逆轉勝！`, 'strikeout', 2.4);
      this.endGame();
      return;
    }

    if (usePitchResolve) {
      s.phase = 'pitch_resolve';
      s.phaseTimer = nextDelay;
      this.notifyHud();
    } else {
      this.scheduleNextPitch(nextDelay);
    }
  }

  applyBallInPlayCall(call, b, careerDelta = null) {
    const s = this.state;
    const batter = this.getCurrentBatterName();
    const playerBat = this.isPlayerBatting();
    const norm = normalizeHitCall(call);

    if (norm === 'FOUL') {
      if (s.strikes < 2) {
        s.strikes += 1;
      }
      return;
    }

    s.balls = 0;
    s.strikes = 0;

    if (norm === 'OUT') {
      this.recordBatterAB(batter, false);
      if (playerBat) s.playerStats.ab += 1;
      s.outs = Math.min(3, s.outs + 1);
      this.advanceBatterOrder();
      return;
    }

    if (norm === 'DOUBLE_PLAY') {
      this.recordBatterAB(batter, false);
      if (playerBat) s.playerStats.ab += 1;
      s.bases[0] = null;
      s.outs = Math.min(3, s.outs + 2);
      this.advanceBatterOrder();
      return;
    }

    if (norm === 'fielders_choice') {
      this.recordBatterAB(batter, false);
      if (playerBat) s.playerStats.ab += 1;
      s.outs = Math.min(3, s.outs + 1);
      let fcRuns = 0;
      const nextBases = [batter, null, null];
      if (s.bases[2]) fcRuns += 1;
      if (s.bases[1]) nextBases[2] = s.bases[1];
      s.bases = nextBases;
      if (fcRuns > 0) {
        this.addScore(playerBat ? 'away' : 'home', fcRuns);
        if (playerBat) s.playerStats.rbi += fcRuns;
        sound.playRunScored();
      }
      this.advanceBatterOrder();
      return;
    }

    // 安打或全壘打
    let basesAdv = 1;
    let isHR = false;
    if (norm === 'HOME RUN') {
      basesAdv = 4;
      isHR = true;
    } else if (norm === 'TRIPLE') {
      basesAdv = 3;
    } else if (norm === 'DOUBLE') {
      basesAdv = 2;
    } else if (norm === 'SAFE') {
      basesAdv = (b && b.basesAdv === 2) ? 2 : 1;
    }

    this.recordBatterAB(batter, true);
    if (playerBat) {
      s.playerStats.ab += 1;
      s.playerStats.hits += 1;
      s.awayHits += 1;
      if (isHR) {
        s.playerStats.hr += 1;
        s.playerStats.maxDist = Math.max(s.playerStats.maxDist, b?.distance || 0);
      }
      if (careerDelta) {
        careerDelta.hits += 1;
        if (isHR) {
          careerDelta.homeRuns += 1;
          careerDelta.maxHrDist = Math.max(careerDelta.maxHrDist, b?.distance || 0);
        }
      } else if (!s.isSpectator) {
        this.career.hits += 1;
        if (isHR) {
          this.career.homeRuns += 1;
          this.career.maxHrDist = Math.max(this.career.maxHrDist, b?.distance || 0);
        }
        saveCareerStats(this.career);
      }
    } else {
      s.homeHits += 1;
    }

    const res = this.advanceBasesPure(s.bases, basesAdv, batter);
    s.bases = res.bases;

    if (res.runs > 0) {
      this.addScore(playerBat ? 'away' : 'home', res.runs);
      if (playerBat) s.playerStats.rbi += res.runs;
      if (!isHR) sound.playRunScored();
    }

    this.advanceBatterOrder();
  }

  finalizeBallInPlay(b) {
    const s = this.state;

    // 全壘打大賽結算
    if (s.isHRDerby) {
      s.hrPitchesLeft -= 1;
      if (b.outcome === 'homerun') {
        s.hrCount += 1;
        s.hrStreak += 1;
        s.hrTotalDist += b.distance;
        s.hrBestDist = Math.max(s.hrBestDist, b.distance);
        s.awayScore = s.hrCount;
        s.awayHits = s.hrCount;
        s.playerStats.hr += 1;
        if (!s.isSpectator) {
          this.career.homeRuns += 1;
          this.career.maxHrDist = Math.max(this.career.maxHrDist, b.distance);
          saveCareerStats(this.career);
        }
      } else {
        s.hrStreak = 0;
      }

      if (s.hrPitchesLeft <= 0) {
        this.endGame();
      } else {
        this.scheduleNextPitch(0.85);
      }
      return;
    }

    // 1. 擷取判決前快照
    const snap = this.capturePlaySnapshot();
    const initialCall = b.closePlay
      ? b.closePlay.initialCall
      : normalizeHitCall(b.outcome);

    // 2. 暫態套用初始判決（寫入暫存 careerDelta）
    this.applyBallInPlayCall(initialCall, b, snap.pendingCareerDelta);

    // 3. 若無爭議接近判決，直接提交 careerDelta 與狀態轉換
    if (!b.closePlay) {
      if (!s.isSpectator) this.commitCareerDelta(snap.pendingCareerDelta);
      this.commitPostPlayTransition(b.outcome === 'foul' ? 0.75 : 0.9, false);
      return;
    }

    // 4. 處理接近爭議判決 (R2)
    this._preCallSnapshot = snap;
    const challengePayload = {
      active: false,
      callType: b.closePlay.callType,
      initialCall: b.closePlay.initialCall,
      trueCall: b.closePlay.trueCall,
      overturned: b.closePlay.overturned,
      teamSide: 'away', // 由 _handleCloseCallChallenge 填入實際不利方
      focusTarget: b.closePlay.focusTarget,
      summary: b.closePlay.summary,
      detail: b.closePlay.detail,
      timer: 0,
      duration: CHALLENGE_REVIEW_DURATION,
      verdictShown: false,
      telemetry: b.closePlay.telemetry,
      forced: Boolean(b.closePlay.forced),
      _battedBallRef: {
        distance: b.distance,
        outcome: b.outcome,
        basesAdv: b.basesAdv,
        focusTarget: b.closePlay.focusTarget
      }
    };

    this._handleCloseCallChallenge(challengePayload, false);
  }

  // ===== 沒揮棒的球路判定 =====
  resolveTakenPitch() {
    const s = this.state;
    const p = s.pitch;

    if (s.isHRDerby) {
      s.hrPitchesLeft -= 1;
      s.hrStreak = 0;
      this.showBanner('目送進壘', '未出棒，浪費一球！', 'normal', 0.9);
      if (s.hrPitchesLeft <= 0) {
        this.endGame();
      } else {
        s.phase = 'pitch_resolve';
        s.phaseTimer = 0.85;
      }
      this.notifyHud();
      return;
    }

    let forcedSpec = null;
    if (this._forcedCloseCall && this._forcedCloseCall.callType === 'strike_zone') {
      forcedSpec = { ...this._forcedCloseCall };
      this._forcedCloseCall = null;
    }

    const maxCoord = Math.max(Math.abs(p.targetX), Math.abs(p.targetY));
    const isBorderline = maxCoord >= 0.92 && maxCoord <= 1.18;

    let initialCall;
    let trueCall;

    if (forcedSpec) {
      initialCall = String(forcedSpec.initialCall).toUpperCase() === 'STRIKE' ? 'STRIKE' : 'BALL';
      trueCall = String(forcedSpec.trueCall).toUpperCase() === 'STRIKE' ? 'STRIKE' : 'BALL';
    } else {
      const trueIsStrike = maxCoord <= 1.05;
      trueCall = trueIsStrike ? 'STRIKE' : 'BALL';
      let initIsStrike = Math.abs(p.targetX) <= 1.06 && Math.abs(p.targetY) <= 1.06;
      if (isBorderline && maxCoord >= 0.97 && maxCoord <= 1.13 && Math.random() < 0.36) {
        initIsStrike = !trueIsStrike;
      }
      initialCall = initIsStrike ? 'STRIKE' : 'BALL';
    }

    // 記錄進壘落點標記（供本壘畫面短暫標示紅/綠點）
    s.lastPitchMarker = {
      x: p.targetX,
      y: p.targetY,
      isStrike: initialCall === 'STRIKE',
      timer: 1.8
    };

    const snap = this.capturePlaySnapshot();
    this.applyTakenPitchCall(initialCall, true);

    if (!isBorderline && !forcedSpec) {
      this.commitPostPlayTransition(initialCall === 'STRIKE' && s.strikes === 0 ? 1.25 : 0.85, true);
      return;
    }

    this._preCallSnapshot = snap;
    const challengePayload = {
      active: false,
      callType: 'strike_zone',
      initialCall,
      trueCall,
      overturned: initialCall !== trueCall,
      teamSide: 'away',
      focusTarget: 'k_zone',
      summary: '好球帶邊緣好壞球爭議',
      detail: `原判 ${initialCall}（進壘座標 ${p.targetX.toFixed(2)}, ${p.targetY.toFixed(2)}）`,
      timer: 0,
      duration: CHALLENGE_REVIEW_DURATION,
      verdictShown: false,
      telemetry: { x: p.targetX, y: p.targetY },
      forced: Boolean(forcedSpec)
    };

    this._handleCloseCallChallenge(challengePayload, true);
  }

  applyTakenPitchCall(call, deferTransition = false) {
    const s = this.state;
    const norm = String(call).toUpperCase();
    if (norm === 'STRIKE') {
      this.registerStrike(false, '好球！STRIKE!', deferTransition);
    } else {
      this.registerBall(deferTransition);
    }
  }

  registerStrike(isSwing, text, deferTransition = false) {
    const s = this.state;

    if (s.isHRDerby) {
      s.hrPitchesLeft -= 1;
      s.hrStreak = 0;
      this.showBanner('揮空！', '再抓準一點時機！', 'strikeout', 0.9);
      if (s.hrPitchesLeft <= 0) {
        this.endGame();
      } else {
        s.phase = 'pitch_resolve';
        s.phaseTimer = 0.85;
      }
      this.notifyHud();
      return;
    }

    s.strikes += 1;
    if (s.strikes >= 3) {
      sound.playUmpireCall('strikeout');
      const batter = this.getCurrentBatterName();
      const playerBat = this.isPlayerBatting();
      this.recordBatterAB(batter, false);
      if (playerBat) {
        s.playerStats.ab += 1;
        s.playerStats.so += 1;
        sound.playCrowdGroan();
      } else {
        s.playerStats.pitchK += 1;
      }

      s.balls = 0;
      s.strikes = 0;
      s.outs += 1;
      this.advanceBatterOrder();

      this.showBanner('STRIKEOUT! 三振!', isSwing ? '揮棒落空三振出局！' : '站著不動遭拉弓三振！', 'strikeout', 1.4);
      s.tickerText = `⚾ ${batter} 遭到三振出局！`;

      if (!deferTransition) {
        if (s.outs >= 3) {
          this.switchHalfInning();
        } else {
          s.phase = 'pitch_resolve';
          s.phaseTimer = 1.25;
        }
      }
    } else {
      sound.playUmpireCall('strike');
      this.showBanner(`STRIKE ${s.strikes}`, text, 'normal', 0.85);
      s.tickerText = `${text} (${s.balls}壞 ${s.strikes}好)`;
      if (!deferTransition) {
        s.phase = 'pitch_resolve';
        s.phaseTimer = 0.85;
      }
    }
    this.notifyHud();
  }

  registerBall(deferTransition = false) {
    const s = this.state;
    s.balls += 1;
    if (s.balls >= 4) {
      sound.playUmpireCall('walk');
      const batter = this.getCurrentBatterName();
      const playerBat = this.isPlayerBatting();
      if (playerBat) s.playerStats.bb += 1;

      const res = this.walkBasesPure(s.bases, batter);
      s.bases = res.bases;
      if (res.runs > 0) {
        this.addScore(playerBat ? 'away' : 'home', res.runs);
        if (playerBat) s.playerStats.rbi += res.runs;
        sound.playRunScored();
      }

      s.balls = 0;
      s.strikes = 0;
      this.advanceBatterOrder();

      this.showBanner('BALL FOUR! 保送!', res.runs > 0 ? '擠回一分！' : `${batter} 選到四壞球保送上一壘`, 'hit', 1.4);
      s.tickerText = `四壞球保送！${batter} 上一壘`;

      if (!deferTransition) {
        if (!playerBat && s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
          this.endGame();
          return;
        }
        s.phase = 'pitch_resolve';
        s.phaseTimer = 1.25;
      }
    } else {
      sound.playUmpireCall('ball');
      this.showBanner(`BALL ${s.balls}`, '壞球・選球漂亮！', 'normal', 0.8);
      s.tickerText = `壞球 (${s.balls}壞 ${s.strikes}好)`;
      if (!deferTransition) {
        s.phase = 'pitch_resolve';
        s.phaseTimer = 0.8;
      }
    }
    this.notifyHud();
  }

  // ===== R2 電視輔助判決分派、重播與裁決 =====
  _handleCloseCallChallenge(challengePayload, isTakenPitch) {
    const s = this.state;
    const battingSide = this.isPlayerBatting() ? 'away' : 'home';
    const pitchingSide = battingSide === 'away' ? 'home' : 'away';

    let disadvantagedSide = battingSide;
    if (challengePayload.callType === 'strike_zone') {
      disadvantagedSide = challengePayload.initialCall === 'STRIKE' ? battingSide : pitchingSide;
    } else if (challengePayload.callType === 'base_play') {
      disadvantagedSide = (challengePayload.initialCall === 'OUT' || challengePayload.initialCall === 'DOUBLE_PLAY')
        ? battingSide
        : pitchingSide;
    } else if (challengePayload.callType === 'hr_foul') {
      disadvantagedSide = challengePayload.initialCall === 'HOME RUN' ? pitchingSide : battingSide;
    }

    challengePayload.teamSide = disadvantagedSide;

    // 1. 快轉防守模擬中自動接受判決，不阻斷模擬
    if (s.sim?.active && s.sim.mode === 'defense_half') {
      if (!s.isSpectator && this._preCallSnapshot) {
        this.commitCareerDelta(this._preCallSnapshot.pendingCareerDelta);
      }
      this._preCallSnapshot = null;
      s.challenge = null;
      this.commitPostPlayTransition(isTakenPitch ? 0.85 : 0.9, isTakenPitch);
      return;
    }

    // 2. 該方已無挑戰次數 -> 自動接受
    if (s.challengesLeft[disadvantagedSide] <= 0) {
      if (!s.isSpectator && this._preCallSnapshot) {
        this.commitCareerDelta(this._preCallSnapshot.pendingCareerDelta);
      }
      this._preCallSnapshot = null;
      s.challenge = null;
      this.commitPostPlayTransition(isTakenPitch ? 0.85 : 0.9, isTakenPitch);
      return;
    }

    // 3. AI 觀賽模式：由受不利方 AI 自動評估是否發動電視輔助判決
    if (s.isSpectator) {
      const shouldChallenge = challengePayload.forced || this._shouldAiChallenge(disadvantagedSide, challengePayload);
      if (shouldChallenge) {
        s.challenge = challengePayload;
        this.initiateChallenge();
      } else {
        this._preCallSnapshot = null;
        s.challenge = null;
        this.commitPostPlayTransition(isTakenPitch ? 0.85 : 0.9, isTakenPitch);
      }
      return;
    }

    // 4. 手控對戰模式：僅在玩家方 ('away') 受不利時彈出自由選擇挑戰提示
    if (disadvantagedSide !== 'away') {
      this.commitCareerDelta(this._preCallSnapshot?.pendingCareerDelta);
      this._preCallSnapshot = null;
      s.challenge = null;
      this.commitPostPlayTransition(isTakenPitch ? 0.85 : 0.9, isTakenPitch);
      return;
    }

    s.challenge = challengePayload;
    s.phase = 'challenge_prompt';
    s.tickerText = `📺 出現爭議判決 (${challengePayload.summary})！可選擇提出挑戰或接受判決`;
    this.notifyHud();
  }

  _shouldAiChallenge(teamSide, payload) {
    const s = this.state;
    if (!s || s.challengesLeft[teamSide] <= 0) return false;
    let prob = 0.32;
    if (payload.callType === 'hr_foul') prob = 0.72;
    else if (payload.callType === 'base_play') prob = 0.48;
    else if (s.outs >= 2 || s.balls >= 3 || s.strikes >= 2) prob = 0.45;
    if (s.inning >= s.maxInnings) prob += 0.2;
    return Math.random() < prob;
  }

  setForcedCloseCall(spec) {
    this._forcedCloseCall = spec ? { ...spec } : null;
  }

  getChallengeState() {
    return this.state ? this.state.challenge : null;
  }

  acceptChallengePrompt() {
    const s = this.state;
    if (!s || s.phase !== 'challenge_prompt' || !s.challenge) return false;

    const wasTakenPitch = s.challenge.callType === 'strike_zone';
    if (this._preCallSnapshot && !s.isSpectator) {
      this.commitCareerDelta(this._preCallSnapshot.pendingCareerDelta);
    }

    s.challenge = null;
    this._preCallSnapshot = null;
    this.commitPostPlayTransition(wasTakenPitch ? 0.85 : 0.9, wasTakenPitch);
    return true;
  }

  initiateChallenge() {
    const s = this.state;
    if (!s || !s.challenge) return false;
    if (s.phase !== 'challenge_prompt' && !s.isSpectator) return false;
    if (s.challengesLeft[s.challenge.teamSide] <= 0) return false;

    s.phase = 'challenge_review';
    s.view = s.challenge.callType === 'strike_zone' ? 'plate' : 'field';
    s.challenge.active = true;
    s.challenge.timer = 0;
    s.challenge.duration = CHALLENGE_REVIEW_DURATION;
    s.challenge.verdictShown = false;
    s.tickerText = '📺 OFFICIAL REVIEW | 電視輔助判決重播檢視中...';
    sound.playReplaySting();
    this.notifyHud();
    return true;
  }

  updateChallengeReview(dt) {
    const s = this.state;
    const ch = s?.challenge;
    if (!s || !ch || s.phase !== 'challenge_review') return;

    ch.timer += dt;
    if (!ch.verdictShown && ch.timer >= CHALLENGE_VERDICT_TIME) {
      ch.verdictShown = true;
      sound.playVerdictCall(ch.overturned);
      this.notifyHud();
    }

    if (ch.timer >= ch.duration) {
      this.resolveChallengeReview(false);
    }
  }

  resolveChallengeReview(deferTransition = false) {
    const s = this.state;
    const ch = s?.challenge;
    if (!s || !ch) return;

    const snap = this._preCallSnapshot;
    const wasTakenPitch = ch.callType === 'strike_zone';

    if (ch.overturned) {
      // 改判成功：完整還原判決前快照，再以 trueCall 重新套用規則（保留挑戰次數）
      this.restorePlaySnapshot(snap);
      const finalDelta = { hits: 0, homeRuns: 0, maxHrDist: 0 };

      if (wasTakenPitch) {
        this.applyTakenPitchCall(ch.trueCall, true);
      } else {
        this.applyBallInPlayCall(ch.trueCall, ch._battedBallRef, finalDelta);
      }

      if (!s.isSpectator) {
        this.commitCareerDelta(finalDelta);
      }
      if (!ch.verdictShown) sound.playVerdictCall(true);

      this.showBanner('OVERTURNED! 改判成功!', `${ch.initialCall} → 改判 ${ch.trueCall}（保留挑戰次數）`, 'challenge-overturn', 2.1);
      s.tickerText = `✅ 挑戰成功！改判為 ${ch.trueCall}（剩餘挑戰 ${s.challengesLeft[ch.teamSide]} 次）`;
    } else {
      // 維持原判：保留已套用之初始判決狀態，扣除 1 次挑戰次數
      if (snap && !s.isSpectator) {
        this.commitCareerDelta(snap.pendingCareerDelta);
      }
      s.challengesLeft[ch.teamSide] = Math.max(0, s.challengesLeft[ch.teamSide] - 1);
      if (!ch.verdictShown) sound.playVerdictCall(false);

      this.showBanner('CALL STANDS! 維持原判', `${ch.initialCall} 維持原判（剩餘挑戰 ${s.challengesLeft[ch.teamSide]} 次）`, 'challenge-stands', 1.9);
      s.tickerText = `❌ 維持原判 ${ch.initialCall}（剩餘挑戰 ${s.challengesLeft[ch.teamSide]} 次）`;
    }

    s.challenge = null;
    this._preCallSnapshot = null;

    if (deferTransition) {
      this.notifyHud();
      return;
    }

    this.commitPostPlayTransition(wasTakenPitch ? 0.95 : 0.9, wasTakenPitch);
  }

  // ===== 壘包、得分與換局規則 =====
  advanceBasesPure(bases, adv, batterName) {
    const next = [null, null, null];
    let runs = 0;

    for (let i = 2; i >= 0; i--) {
      if (bases[i]) {
        const dest = i + adv;
        if (dest >= 3) runs += 1;
        else next[dest] = bases[i];
      }
    }

    if (adv >= 4) {
      runs += 1;
    } else if (adv >= 1) {
      next[adv - 1] = batterName;
    }
    return { bases: next, runs };
  }

  walkBasesPure(bases, batterName) {
    const next = [...bases];
    let runs = 0;
    if (next[0]) {
      if (next[1]) {
        if (next[2]) runs += 1;
        next[2] = next[1];
      }
      next[1] = next[0];
    }
    next[0] = batterName;
    return { bases: next, runs };
  }

  addScore(side, runs) {
    const s = this.state;
    if (side === 'away') {
      s.awayScore += runs;
      this.addLineScore('away', runs);
    } else {
      s.homeScore += runs;
      this.addLineScore('home', runs);
    }
  }

  addLineScore(side, runs) {
    const s = this.state;
    const arr = side === 'away' ? s.awayLine : s.homeLine;
    while (arr.length < s.inning) arr.push(0);
    arr[s.inning - 1] += runs;
  }

  advanceBatterOrder() {
    const s = this.state;
    if (this.isPlayerBatting()) s.awayBatterIdx++;
    else s.homeBatterIdx++;
  }

  switchHalfInning({ silent = false } = {}) {
    const s = this.state;
    s.outs = 0;
    s.balls = 0;
    s.strikes = 0;
    s.bases = [null, null, null];
    s.pitch = null;
    s.battedBall = null;
    s.runners = [];
    s.view = 'plate';

    // 若非全場觀賽模式，結束快轉防守半局模擬
    if (!s.isSpectator && s.sim && s.sim.mode === 'defense_half') {
      s.sim.active = false;
      s.sim.mode = 'none';
      s.sim.paused = false;
    }

    if (s.half === 'top') {
      // 上半局結束：若已達最後一局且主隊領先，不打下半局直接結束
      if (s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
        this.endGame();
        return;
      }
      s.half = 'bottom';
      while (s.homeLine.length < s.inning) s.homeLine.push(0);
      if (!silent) {
        sound.playInningOrgan();
        this.showBanner(`${s.inning} 局下半`, `攻守交換！輪到 ${s.homeTeam.name} 進攻`, 'inning', 1.8);
      }
      s.tickerText = s.isSpectator
        ? `${s.inning} 局下半 — ${s.homeTeam.name} 進攻`
        : `${s.inning} 局下半 — 換你登板投球！`;
    } else {
      // 下半局結束：檢查是否分出勝負
      if (s.inning >= s.maxInnings && s.awayScore !== s.homeScore) {
        this.endGame();
        return;
      }
      s.inning += 1;
      s.half = 'top';
      while (s.awayLine.length < s.inning) s.awayLine.push(0);
      const extraLabel = s.inning > s.maxInnings ? '延長賽！' : '';
      if (!silent) {
        sound.playInningOrgan();
        this.showBanner(`${extraLabel}${s.inning} 局上半`, `攻守交換！輪到 ${s.awayTeam.name} 進攻`, 'inning', 1.8);
      }
      s.tickerText = `${extraLabel}${s.inning} 局上半 — ${s.awayTeam.name} 進攻！`;
    }

    s.phase = 'inning_switch';
    s.phaseTimer = s.isSpectator ? 1.25 : 1.85;
    this.notifyHud();
  }

  endGame() {
    const s = this.state;
    if (!s || s.phase === 'game_over') return;
    s.phase = 'game_over';
    s.view = 'plate';

    if (s.sim) {
      s.sim.active = false;
      s.sim.paused = false;
      if (!s.isSpectator) s.sim.mode = 'none';
    }

    let title = '比賽結束';
    let subtitle = '';
    if (s.isHRDerby) {
      title = '全壘打大賽結束！';
      subtitle = `共轟出 ${s.hrCount} 支全壘打・最遠 ${s.hrBestDist} m`;
      sound.playHomeRunFanfare();
    } else {
      const awayWon = s.awayScore > s.homeScore;
      if (!s.isSpectator) {
        if (awayWon) this.career.wins += 1;
        else this.career.losses += 1;
        saveCareerStats(this.career);
      }

      if (awayWon) {
        title = s.isSpectator ? `🏆 ${s.awayTeam.name} 獲勝！` : '🏆 VICTORY! 比賽勝利!';
        subtitle = `${s.awayTeam.name} ${s.awayScore} : ${s.homeScore} 擊敗 ${s.homeTeam.name}`;
        sound.playHomeRunFanfare();
      } else {
        title = s.isSpectator ? `🏆 ${s.homeTeam.name} 獲勝！` : '比賽結束 — 惜敗';
        subtitle = `${s.awayTeam.name} ${s.awayScore} : ${s.homeScore} ${s.homeTeam.name}`;
        sound.playUmpireCall('strikeout');
      }
    }

    this.showBanner(title, subtitle, s.awayScore >= s.homeScore ? 'homerun' : 'strikeout', 3.5);
    this.notifyHud();
    if (this.cb.onGameOver) {
      this.clearTimers();
      this._endGameTimer = setTimeout(() => {
        this._endGameTimer = null;
        if (this.state && this.state.phase === 'game_over') {
          this.cb.onGameOver(title, subtitle);
        }
      }, 1400);
    }
  }

  // ===== 特效與回呼 =====
  triggerShake(duration = 0.2, power = 8) {
    if (!this.state) return;
    this.state.shakeTime = duration;
    this.state.shakePower = power;
  }

  spawnFireworks(worldX, worldY) {
    const s = this.state;
    const colors = ['#fde047', '#f97316', '#38bdf8', '#ef4444', '#4ade80', '#ffffff'];
    for (let burst = 0; burst < 3; burst++) {
      const bx = worldX + (Math.random() - 0.5) * 32;
      const by = worldY + (Math.random() - 0.5) * 18;
      for (let i = 0; i < 24; i++) {
        const ang = (Math.PI * 2 * i) / 24 + Math.random() * 0.2;
        const spd = 8 + Math.random() * 20;
        s.particles.push({
          x: bx,
          y: by,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          gravity: -12,
          life: 1.0 + Math.random() * 0.9,
          maxLife: 1.9,
          color: colors[Math.floor(Math.random() * colors.length)],
          size: 3 + Math.random() * 3.5
        });
      }
    }
  }

  showBanner(main, sub, style = 'normal', duration = 1.4) {
    if (this.cb.onBanner) {
      this.cb.onBanner({ main, sub, style, duration });
    }
  }

  notifyHud() {
    if (this.cb.onHudUpdate) {
      this.cb.onHudUpdate(this.state);
    }
  }
}
