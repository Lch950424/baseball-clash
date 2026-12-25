// 核心棒球比賽規則引擎、投打物理、守備演算法與 AI 系統

import {
  TEAMS,
  PITCH_TYPES,
  DIFFICULTIES,
  FIELD_GEOM,
  DEFAULT_FIELDERS,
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

export class BaseballGameEngine {
  constructor(callbacks = {}) {
    this.cb = callbacks; // { onHudUpdate, onBanner, onStatcast, onGameOver }
    this.career = loadCareerStats();
    this.resetConfig();
  }

  resetConfig() {
    this.config = {
      playerTeamId: 'tw',
      aiTeamId: 'jp',
      mode: '3',          // '3', '5', '9', 'hr'
      difficulty: 'pro'
    };
    this.state = null;
  }

  startMatch(config) {
    this.config = { ...this.config, ...config };
    const isHRDerby = this.config.mode === 'hr';
    const maxInnings = isHRDerby ? 1 : parseInt(this.config.mode, 10) || 3;

    const playerTeam = TEAMS.find(t => t.id === this.config.playerTeamId) || TEAMS[0];
    const aiTeam = TEAMS.find(t => t.id === this.config.aiTeamId) || TEAMS[1];
    const diff = DIFFICULTIES[this.config.difficulty] || DIFFICULTIES.pro;

    // 客隊先攻（玩家先攻），主隊後攻（AI）
    this.state = {
      isHRDerby,
      maxInnings,
      difficulty: diff,
      awayTeam: playerTeam,
      homeTeam: aiTeam,
      inning: 1,
      half: 'top', // 'top' = 玩家進攻, 'bottom' = AI 進攻（玩家投球）
      balls: 0,
      strikes: 0,
      outs: 0,
      bases: [null, null, null], // [1B, 2B, 3B] 存放跑者名稱或 null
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

      // 全壘打大賽專用
      hrPitchesLeft: 10,
      hrCount: 0,
      hrTotalDist: 0,
      hrBestDist: 0,
      hrStreak: 0,

      // 比賽統計（玩家）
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
      batterRecords: {}, // name -> { ab, h }

      // 視覺與階段狀態
      view: 'plate', // 'plate' | 'field'
      phase: 'ready', // 'ready' | 'windup' | 'pitch_flight' | 'pitch_resolve' | 'ball_in_play' | 'inning_switch' | 'game_over'
      phaseTimer: 0,
      tickerText: isHRDerby ? '全壘打大賽開始！共 10 球，全力轟出大牆！' : `比賽開始！${playerTeam.name} 先攻`,
      lastRadar: { kmh: '---', pitchName: '等待投球' },

      // 打擊準星與揮棒狀態
      aim: { x: 0, y: 0 }, // [-1.4, 1.4]
      swingMode: 'contact', // 'contact' | 'power'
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
        meterPos: 0.5, // 0 ~ 1
        meterDir: 1,
        meterSpeed: 1.55
      },

      // 飛行中的投球物件
      pitch: null,

      // 球場全景中的擊球、守備員、跑壘員與特效
      battedBall: null,
      fielders: this.createFielders(),
      runners: [],
      particles: [],
      shakeTime: 0,
      shakePower: 0,
      paused: false
    };

    this.notifyHud();
    this.scheduleNextPitch(1.0);
  }

  createFielders() {
    return DEFAULT_FIELDERS.map(f => ({
      ...f,
      homeX: f.x,
      homeY: f.y,
      targetX: f.x,
      targetY: f.y,
      hasBall: false,
      animPhase: Math.random() * Math.PI * 2
    }));
  }

  isPlayerBatting() {
    return this.state && (this.state.isHRDerby || this.state.half === 'top');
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
      return { name: s.homeTeam.pitcher, stamina: s.homePitcherStamina };
    }
    return { name: s.awayTeam.pitcher, stamina: s.awayPitcherStamina };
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
    if (!s || s.paused || !this.isPlayerBatting()) return;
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
    if (!s || s.paused || this.isPlayerBatting()) return;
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

  // 快轉模擬防守半局
  simulateDefenseHalfInning() {
    const s = this.state;
    if (!s || s.paused || this.isPlayerBatting() || s.phase === 'game_over') return;

    let simOuts = s.outs;
    let simBases = [...s.bases];
    let runsAdded = 0;
    let hitsAdded = 0;
    const skill = s.difficulty.aiSwingSkill;

    while (simOuts < 3) {
      const r = Math.random();
      if (r < 0.05 * (0.7 + skill)) {
        // AI HR
        const rbi = 1 + simBases.filter(Boolean).length;
        runsAdded += rbi;
        hitsAdded += 1;
        simBases = [null, null, null];
      } else if (r < 0.25 * (0.65 + skill * 0.6)) {
        // AI Hit
        hitsAdded += 1;
        const adv = r < 0.11 ? 2 : 1;
        const res = this.advanceBasesPure(simBases, adv, 'AI');
        simBases = res.bases;
        runsAdded += res.runs;
      } else if (r < 0.32) {
        // Walk
        const res = this.walkBasesPure(simBases, 'AI');
        simBases = res.bases;
        runsAdded += res.runs;
      } else {
        simOuts += 1;
        if (Math.random() < 0.35) s.playerStats.pitchK += 1;
      }
      s.homeBatterIdx++;
      s.awayPitcherStamina = Math.max(25, s.awayPitcherStamina - 2.5);

      // 檢查再見勝利（下半局超前）
      if (s.inning >= s.maxInnings && s.homeScore + runsAdded > s.awayScore) {
        break;
      }
    }

    s.homeScore += runsAdded;
    s.homeHits += hitsAdded;
    this.addLineScore('home', runsAdded);
    s.outs = simOuts;
    s.bases = [null, null, null];
    s.balls = 0;
    s.strikes = 0;
    s.pitch = null;
    s.pitchControl.meterActive = false;

    if (s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
      this.endGame();
      return;
    }

    this.showBanner(
      runsAdded === 0 ? '無失分守成！' : `失 ${runsAdded} 分換局`,
      runsAdded === 0 ? '三上三下漂亮守住下半局' : `${s.homeTeam.name} 攻下 ${runsAdded} 分`,
      runsAdded === 0 ? 'hit' : 'strikeout',
      1.6
    );
    this.switchHalfInning();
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

    if (this.isPlayerBatting()) {
      s.phase = 'windup';
      s.phaseTimer = delaySec;
      s.tickerText = s.isHRDerby
        ? `剩餘 ${s.hrPitchesLeft} 球・準備揮擊！`
        : `${this.getCurrentBatterName()} 上場打擊 (${s.balls}壞 ${s.strikes}好)`;
    } else {
      s.phase = 'ready';
      s.phaseTimer = 0;
      s.pitchControl.meterActive = false;
      s.tickerText = `防守中：選擇球種與進壘點，對決 ${this.getCurrentBatterName()}`;
    }
    this.notifyHud();
  }

  launchPitchFromAI() {
    const s = this.state;
    const diff = s.difficulty;

    let pitchType;
    let targetX;
    let targetY;

    if (s.isHRDerby) {
      // 全壘打大賽：投可打的好球
      const derbyPool = [PITCH_TYPES[0], PITCH_TYPES[0], PITCH_TYPES[3], PITCH_TYPES[1]];
      pitchType = derbyPool[Math.floor(Math.random() * derbyPool.length)];
      targetX = (Math.random() * 2 - 1) * 0.55;
      targetY = (Math.random() * 2 - 1) * 0.5;
    } else {
      pitchType = PITCH_TYPES[Math.floor(Math.random() * PITCH_TYPES.length)];
      const aimCorner = Math.random() < diff.aiPitchCornerProb;
      const throwBall = s.balls < 3 && Math.random() < (s.strikes === 2 ? 0.38 : 0.22);

      if (throwBall) {
        const side = Math.random() < 0.5 ? 1 : -1;
        if (Math.random() < 0.5) {
          targetX = side * (1.12 + Math.random() * 0.26);
          targetY = (Math.random() * 2 - 1) * 0.85;
        } else {
          targetX = (Math.random() * 2 - 1) * 0.85;
          targetY = (Math.random() < 0.7 ? 1 : -1) * (1.12 + Math.random() * 0.24);
        }
      } else if (aimCorner) {
        targetX = (Math.random() < 0.5 ? -1 : 1) * (0.58 + Math.random() * 0.34);
        targetY = (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.4);
      } else {
        targetX = (Math.random() * 2 - 1) * 0.65;
        targetY = (Math.random() * 2 - 1) * 0.65;
      }
      s.homePitcherStamina = Math.max(25, s.homePitcherStamina - 1.4);
    }

    const staminaFactor = 0.92 + (s.homePitcherStamina / 100) * 0.08;
    const kmh = Math.round(
      (pitchType.minKmh + Math.random() * (pitchType.maxKmh - pitchType.minKmh)) *
      (s.isHRDerby ? 0.86 : diff.pitchSpeedMult * staminaFactor)
    );

    const flightTime = pitchType.flightTime * (s.isHRDerby ? 1.24 : diff.flightTimeMult);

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
      breakX: pitchType.breakX * (s.isHRDerby ? 0.4 : diff.breakMult),
      breakY: pitchType.breakY * (s.isHRDerby ? 0.4 : diff.breakMult),
      curX: 0.16,
      curY: -0.55,
      resolved: false,
      aiBatterDecided: false,
      aiWillSwing: false,
      aiSwingAt: 0.96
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

    // 失投時有機率飄向紅中甜球
    if (quality === 'miss' && Math.random() < 0.55) {
      targetX *= 0.35;
      targetY *= 0.35;
    }

    s.awayPitcherStamina = Math.max(20, s.awayPitcherStamina - 1.6);
    const staminaFactor = 0.90 + (s.awayPitcherStamina / 100) * 0.10;
    const bonusKmh = quality === 'perfect' ? 5 : quality === 'good' ? 0 : -6;
    const kmh = Math.round(
      (pitchType.minKmh + Math.random() * (pitchType.maxKmh - pitchType.minKmh)) * staminaFactor + bonusKmh
    );

    // 決定 AI 打者是否揮棒與揮棒準度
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

    const aiWillSwing = Math.random() < Math.max(0.05, Math.min(0.95, swingProb));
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

  // ===== 主迴圈 Update =====
  update(dt) {
    const s = this.state;
    if (!s || s.paused) return;

    // 震動衰減
    if (s.shakeTime > 0) {
      s.shakeTime = Math.max(0, s.shakeTime - dt);
    }

    // 粒子更新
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

    // 揮棒動畫更新
    if (s.swing.active) {
      s.swing.timer += dt;
      // 揮棒接觸點約在揮棒動畫 28%~50%
      if (!s.swing.evaluated && s.swing.timer >= 0.03 && s.phase === 'pitch_flight' && s.pitch && !s.pitch.resolved) {
        s.swing.evaluated = true;
        this.evaluateBatterSwing(true);
      }
      if (s.swing.timer >= s.swing.duration) {
        s.swing.active = false;
      }
    }

    // 玩家投球量表擺動
    if (s.phase === 'ready' && !this.isPlayerBatting() && s.pitchControl.meterActive) {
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
        this.launchPitchFromAI();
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

    // 球路軌跡：前段直線，尾段急劇變化
    const t = Math.min(1.15, p.progress);
    const breakCurve = Math.pow(Math.max(0, t), 2.3);
    const linearX = p.releaseX + (p.targetX - p.breakX - p.releaseX) * t;
    const linearY = p.releaseY + (p.targetY - p.breakY - p.releaseY) * t;
    p.curX = linearX + p.breakX * breakCurve;
    p.curY = linearY + p.breakY * breakCurve;

    // 若為玩家防守（AI 打擊），檢查 AI 揮棒時機
    if (!this.isPlayerBatting() && p.aiWillSwing && !s.swing.active && !p.resolved && p.progress >= p.aiSwingAt) {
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

    const timingOffset = p.progress - 0.96; // 負=早揮（拉打）, 正=晚揮（推打）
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
      spatialDist = Math.random() * p.aiAimErr + (Math.abs(p.targetX) > 1.05 || Math.abs(p.targetY) > 1.05 ? 0.35 : 0);
      aimDx = Math.cos(ang) * spatialDist;
      aimDy = Math.sin(ang) * spatialDist;
    }

    const scale = isPlayer ? s.difficulty.sweetSpotScale : 1.0;
    const maxTiming = (isPower ? 0.15 : 0.19) * (isPlayer && s.isHRDerby ? 1.15 : 1.0);
    const maxRadius = (isPower ? 0.66 : 0.88) * scale;

    // 檢查是否揮空
    if (Math.abs(timingOffset) > maxTiming || spatialDist > maxRadius) {
      // 揮空！讓球繼續飛進捕手手套再計好球
      if (p.progress > 0.85) {
        p.resolved = true;
        sound.playMittPop();
        this.registerStrike(true, '揮棒落空！');
      } else {
        // 太早揮空
        p.resolved = true;
        sound.playMittPop();
        this.registerStrike(true, '太早出棒・揮空！');
      }
      return;
    }

    // 確實擊中球！
    p.resolved = true;
    const timingScore = Math.max(0, 1 - Math.abs(timingOffset) / maxTiming);
    const spatialScore = Math.max(0, 1 - spatialDist / maxRadius);
    let contactQuality = Math.min(1, timingScore * 0.52 + spatialScore * 0.48);

    // 全壘打大賽略微提升完美爽感
    if (isPlayer && s.isHRDerby && contactQuality > 0.68) {
      contactQuality = Math.min(1, contactQuality + 0.14);
    }

    sound.playBatCrack(contactQuality);
    if (contactQuality > 0.78) {
      this.triggerShake(0.24, contactQuality > 0.9 ? 11 : 6);
    }

    // 計算擊球初速 (km/h)
    const powerBonus = isPower ? 18 : 0;
    const evKmh = Math.round(
      92 + contactQuality * 68 + powerBonus + (p.kmh - 135) * 0.22 + (Math.random() * 8 - 4)
    );

    // 仰角：打中球下半部 (aimDy > 0 代表球棒略低於球心 -> 上揚高飛; aimDy < 0 -> 滾地)
    // 加上品質修正：甜蜜點更容易進入 22°~34° 黃金仰角
    let launchDeg = 17 + aimDy * 34 + (isPower ? 6 : -2) + (Math.random() * 10 - 5);
    if (contactQuality > 0.82 && Math.abs(aimDy) < 0.25) {
      launchDeg = 24 + Math.random() * 11; // 完美甜蜜點進入長打/全壘打仰角
    }
    launchDeg = Math.max(-14, Math.min(62, Math.round(launchDeg)));

    // 方位角 (-65° 左界外 ~ +65° 右界外，界內為 -45° ~ +45°)
    // 假設右打者：早揮 (timingOffset < 0) 拉打至左外野 (負角)；晚揮推打至右外野 (正角)
    let sprayDeg = (timingOffset / maxTiming) * 54 + (Math.random() * 14 - 7);
    if (contactQuality < 0.30 && Math.random() < 0.65) {
      // 擦棒容易成界外球
      sprayDeg = (sprayDeg >= 0 ? 1 : -1) * (47 + Math.random() * 20);
    }
    sprayDeg = Math.max(-72, Math.min(72, sprayDeg));

    const isFoul = Math.abs(sprayDeg) > 45;

    // 計算飛行距離（公尺）
    const evMs = evKmh / 3.6;
    const radLa = (Math.max(4, launchDeg) * Math.PI) / 180;
    let rawDist;
    if (launchDeg <= 4) {
      // 滾地球滑行距離
      rawDist = Math.max(12, Math.min(72, evMs * 1.15 + (launchDeg + 14) * 1.2));
    } else {
      // 含空氣阻力的簡化彈道射程
      const g = 9.81;
      const vacuumDist = (evMs * evMs * Math.sin(2 * radLa)) / g;
      const dragFactor = 0.64; // 棒球空氣阻力係數
      rawDist = vacuumDist * dragFactor;
    }

    const distance = Math.max(8, Math.round(rawDist));
    const fenceDist = getFenceDistance(sprayDeg);
    const isHomeRun = !isFoul && launchDeg >= 15 && launchDeg <= 50 && distance >= fenceDist;

    // 判定擊球評價
    let grade = 'WEAK';
    if (contactQuality >= 0.82) grade = 'PERFECT';
    else if (contactQuality >= 0.56) grade = 'GOOD';

    if (isPlayer) {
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

  // ===== 建立全景球場飛行與守備演算 =====
  startBallInPlay(hit) {
    const s = this.state;
    const radSpray = (hit.sprayDeg * Math.PI) / 180;
    const landX = Math.sin(radSpray) * hit.distance;
    const landY = Math.cos(radSpray) * hit.distance;

    // 飛行滯空時間（秒）
    let hangTime;
    if (hit.launchDeg <= 5) {
      hangTime = Math.max(0.55, hit.distance / Math.max(16, hit.evKmh / 3.6 * 0.72));
    } else {
      const evMs = hit.evKmh / 3.6;
      const vz = evMs * Math.sin((hit.launchDeg * Math.PI) / 180) * 0.82;
      hangTime = Math.max(0.85, Math.min(4.6, (2 * vz) / 9.81));
    }

    const peakHeight = hit.launchDeg <= 5
      ? 1.2
      : Math.max(3, 0.125 * 9.81 * hangTime * hangTime);

    // 找出最接近落點的守備員
    let bestFielderIdx = 7; // CF
    let bestDist = Infinity;
    s.fielders.forEach((f, idx) => {
      if (idx === 1 && hit.distance > 18) return; // 捕手不追外野球
      const d = Math.hypot(f.x - landX, f.y - landY);
      if (d < bestDist) {
        bestDist = d;
        bestFielderIdx = idx;
      }
    });

    // 決定比賽結果（全壘打 / 界外 / 高飛接殺 / 滾地出局或雙殺 / 安打）
    let outcome = 'single';
    let basesAdv = 1;

    if (hit.isFoul) {
      outcome = 'foul';
      basesAdv = 0;
    } else if (hit.isHomeRun) {
      outcome = 'homerun';
      basesAdv = 4;
    } else if (s.isHRDerby) {
      // 全壘打大賽中未過牆皆算未轟出
      outcome = 'derby_miss';
      basesAdv = 0;
    } else {
      const fielder = s.fielders[bestFielderIdx];
      const fielderReach = fielder.speed * (hangTime - 0.18) + 2.2;

      if (hit.launchDeg > 11) {
        // 高飛球或平飛球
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
        // 滾地球或強襲平飛
        const infieldReach = fielder.speed * (hangTime * 1.1) + 2.6;
        if (hit.distance < 48 && bestDist <= infieldReach && hit.evKmh < 158) {
          // 檢查雙殺機會（一壘有人且少於兩出局）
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

    // 指派守備員目標位置
    const chaser = s.fielders[bestFielderIdx];
    if (!hit.isFoul) {
      chaser.targetX = Math.max(-72, Math.min(72, landX));
      chaser.targetY = Math.max(4, Math.min(hit.fenceDist - 2, landY));
    }

    // 建立動畫跑壘員（本壘打者 + 原本在壘上的跑者）
    const runners = [];
    if (!hit.isFoul && outcome !== 'derby_miss') {
      const batterTarget = outcome === 'homerun' ? 4 : Math.max(1, basesAdv);
      runners.push({ fromBase: 0, progress: 0, targetBase: batterTarget, speed: outcome === 'homerun' ? 0.55 : 0.82, isBatter: true });
      for (let b = 0; b < 3; b++) {
        if (s.bases[b]) {
          const target = outcome === 'homerun' ? 4 : Math.min(4, b + 1 + Math.max(0, basesAdv));
          runners.push({ fromBase: b + 1, progress: b + 1, targetBase: target, speed: 0.78, isBatter: false });
        }
      }
    }

    s.runners = runners;
    s.view = 'field';
    s.phase = 'ball_in_play';
    s.battedBall = {
      ...hit,
      landX,
      landY,
      x: 0,
      y: 0,
      z: 1.0,
      hangTime,
      peakHeight,
      elapsed: 0,
      totalDuration: hit.isFoul ? Math.min(1.7, hangTime + 0.4) : hit.isHomeRun ? Math.max(2.9, hangTime + 1.1) : Math.max(2.0, hangTime + 0.9),
      outcome,
      basesAdv,
      chaserIdx: bestFielderIdx,
      caughtOrLanded: false,
      throwBall: null,
      trail: []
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
    } else {
      s.tickerText = `${this.getCurrentBatterName()} 擊出${hit.launchDeg > 14 ? '深遠飛球' : '強勁滾地球'}！`;
    }

    this.notifyHud();
  }

  updateBallInPlay(dt) {
    const s = this.state;
    const b = s.battedBall;
    if (!b) return;

    b.elapsed += dt;
    const t = Math.min(1, b.elapsed / b.hangTime);

    // 更新球的位置
    if (b.elapsed <= b.hangTime) {
      b.x = b.landX * t;
      b.y = b.landY * t;
      if (b.launchDeg <= 5) {
        // 滾地球小彈跳
        b.z = Math.abs(Math.sin(t * Math.PI * 4)) * (1 - t * 0.7) * 1.1;
      } else {
        // 拋物線飛行
        b.z = 1.0 * (1 - t) + 4 * b.peakHeight * t * (1 - t);
      }
      b.trail.push({ x: b.x, y: b.y, z: b.z });
      if (b.trail.length > 26) b.trail.shift();
    } else if (!b.caughtOrLanded) {
      b.caughtOrLanded = true;
      b.x = b.landX;
      b.y = b.landY;
      b.z = 0;

      if (b.outcome === 'flyout') {
        sound.playMittPop();
        this.showBanner('OUT! 高飛接殺', `${s.fielders[b.chaserIdx].pos} 穩穩接殺出局！`, 'strikeout', 1.4);
      } else if (b.outcome === 'groundout' || b.outcome === 'double_play') {
        sound.playMittPop();
        // 守備員傳球至一壘動畫
        const f = s.fielders[b.chaserIdx];
        b.throwBall = {
          fromX: f.x,
          fromY: f.y,
          toX: BASE_COORDS[1].x,
          toY: BASE_COORDS[1].y,
          t: 0
        };
        this.showBanner(
          b.outcome === 'double_play' ? 'DOUBLE PLAY! 雙殺!' : 'OUT! 刺殺出局',
          b.outcome === 'double_play' ? '精彩的 6-4-3 雙殺守備！' : '傳向一壘成功封殺！',
          'strikeout',
          1.4
        );
      } else if (b.outcome === 'single' || b.outcome === 'double' || b.outcome === 'triple') {
        sound.playCrowdCheer(0.9, 0.14);
        const titles = { single: 'SINGLE! 一壘安打!', double: 'DOUBLE! 二壘安打!', triple: 'TRIPLE! 三壘安打!' };
        this.showBanner(titles[b.outcome], `落點空檔・初速 ${b.evKmh} km/h`, 'hit', 1.5);
      } else if (b.outcome === 'foul') {
        this.showBanner('FOUL BALL', '界外球', 'normal', 1.0);
      } else if (b.outcome === 'derby_miss') {
        this.showBanner(`${b.distance} m`, '差一點點！未能飛越全壘打牆', 'normal', 1.2);
      }
    } else if (b.outcome === 'single' || b.outcome === 'double' || b.outcome === 'triple') {
      // 球落地後稍微繼續滾動
      const rollDt = Math.min(0.45, b.elapsed - b.hangTime);
      const rad = (b.sprayDeg * Math.PI) / 180;
      const extra = rollDt * 12;
      b.x = b.landX + Math.sin(rad) * extra;
      b.y = b.landY + Math.cos(rad) * extra;
      b.z = 0;
    }

    // 傳球動畫
    if (b.throwBall) {
      b.throwBall.t = Math.min(1, b.throwBall.t + dt * 2.4);
      b.x = b.throwBall.fromX + (b.throwBall.toX - b.throwBall.fromX) * b.throwBall.t;
      b.y = b.throwBall.fromY + (b.throwBall.toY - b.throwBall.fromY) * b.throwBall.t;
      b.z = Math.sin(b.throwBall.t * Math.PI) * 3.5;
    }

    // 守備員奔跑追球
    s.fielders.forEach((f, idx) => {
      if (idx === b.chaserIdx && !b.isFoul) {
        const dx = f.targetX - f.x;
        const dy = f.targetY - f.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.4) {
          const step = Math.min(d, f.speed * 1.15 * dt);
          f.x += (dx / d) * step;
          f.y += (dy / d) * step;
          f.animPhase += dt * 14;
        }
      }
    });

    // 跑壘員奔跑
    s.runners.forEach(r => {
      if (r.progress < r.targetBase) {
        r.progress = Math.min(r.targetBase, r.progress + r.speed * dt * 1.45);
      }
    });

    // 結束本次擊球演出並結算規則
    if (b.elapsed >= b.totalDuration) {
      this.finalizeBallInPlay(b);
    }
  }

  finalizeBallInPlay(b) {
    const s = this.state;
    const batter = this.getCurrentBatterName();
    const playerBat = this.isPlayerBatting();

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
        this.career.homeRuns += 1;
        this.career.maxHrDist = Math.max(this.career.maxHrDist, b.distance);
        saveCareerStats(this.career);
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

    // 界外球處理
    if (b.outcome === 'foul') {
      if (s.strikes < 2) {
        s.strikes += 1;
      }
      this.scheduleNextPitch(0.75);
      return;
    }

    // 正式比賽結算
    s.balls = 0;
    s.strikes = 0;

    if (b.outcome === 'flyout' || b.outcome === 'groundout' || b.outcome === 'double_play') {
      this.recordBatterAB(batter, false);
      if (playerBat) s.playerStats.ab += 1;

      if (b.outcome === 'double_play') {
        s.bases[0] = null;
        s.outs = Math.min(3, s.outs + 2);
      } else {
        s.outs += 1;
      }
      this.advanceBatterOrder();

      if (s.outs >= 3) {
        this.switchHalfInning();
      } else {
        this.scheduleNextPitch(0.85);
      }
      return;
    }

    // 安打或全壘打！
    this.recordBatterAB(batter, true);
    if (playerBat) {
      s.playerStats.ab += 1;
      s.playerStats.hits += 1;
      s.awayHits += 1;
      if (b.outcome === 'homerun') {
        s.playerStats.hr += 1;
        this.career.homeRuns += 1;
        this.career.maxHrDist = Math.max(this.career.maxHrDist, b.distance);
      }
      this.career.hits += 1;
      saveCareerStats(this.career);
    } else {
      s.homeHits += 1;
    }

    const res = this.advanceBasesPure(s.bases, b.basesAdv, batter);
    s.bases = res.bases;

    if (res.runs > 0) {
      this.addScore(playerBat ? 'away' : 'home', res.runs);
      if (playerBat) s.playerStats.rbi += res.runs;
      if (b.outcome !== 'homerun') sound.playRunScored();
    }

    this.advanceBatterOrder();

    // 檢查下半局再見安打/再見全壘打
    if (!playerBat && s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
      this.showBanner('WALK-OFF!', `${s.homeTeam.name} 敲出再見安打逆轉勝！`, 'strikeout', 2.4);
      this.endGame();
      return;
    }

    this.scheduleNextPitch(0.9);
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

    const isStrike = Math.abs(p.targetX) <= 1.06 && Math.abs(p.targetY) <= 1.06;
    if (isStrike) {
      this.registerStrike(false, '好球！STRIKE!');
    } else {
      this.registerBall();
    }
  }

  registerStrike(isSwing, text) {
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
      // 三振出局
      sound.playUmpireCall('strikeout');
      const batter = this.getCurrentBatterName();
      this.recordBatterAB(batter, false);
      if (this.isPlayerBatting()) {
        s.playerStats.ab += 1;
        s.playerStats.so += 1;
      } else {
        s.playerStats.pitchK += 1;
      }

      s.balls = 0;
      s.strikes = 0;
      s.outs += 1;
      this.advanceBatterOrder();

      this.showBanner('STRIKEOUT! 三振!', isSwing ? '揮棒落空三振出局！' : '站著不動遭拉弓三振！', 'strikeout', 1.4);
      s.tickerText = `⚾ ${batter} 遭到三振出局！`;

      if (s.outs >= 3) {
        this.switchHalfInning();
      } else {
        s.phase = 'pitch_resolve';
        s.phaseTimer = 1.25;
      }
    } else {
      sound.playUmpireCall('strike');
      this.showBanner(`STRIKE ${s.strikes}`, text, 'normal', 0.85);
      s.tickerText = `${text} (${s.balls}壞 ${s.strikes}好)`;
      s.phase = 'pitch_resolve';
      s.phaseTimer = 0.85;
    }
    this.notifyHud();
  }

  registerBall() {
    const s = this.state;
    s.balls += 1;
    if (s.balls >= 4) {
      // 四壞球保送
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

      if (!playerBat && s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
        this.endGame();
        return;
      }
      s.phase = 'pitch_resolve';
      s.phaseTimer = 1.25;
    } else {
      sound.playUmpireCall('ball');
      this.showBanner(`BALL ${s.balls}`, '壞球・選球漂亮！', 'normal', 0.8);
      s.tickerText = `壞球 (${s.balls}壞 ${s.strikes}好)`;
      s.phase = 'pitch_resolve';
      s.phaseTimer = 0.8;
    }
    this.notifyHud();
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

  switchHalfInning() {
    const s = this.state;
    s.outs = 0;
    s.balls = 0;
    s.strikes = 0;
    s.bases = [null, null, null];
    s.pitch = null;
    s.battedBall = null;
    s.view = 'plate';

    if (s.half === 'top') {
      // 上半局結束：若已達最後一局且主隊領先，不打下半局直接結束
      if (s.inning >= s.maxInnings && s.homeScore > s.awayScore) {
        this.endGame();
        return;
      }
      s.half = 'bottom';
      while (s.homeLine.length < s.inning) s.homeLine.push(0);
      this.showBanner(`${s.inning} 局下半`, `攻守交換！輪到 ${s.awayTeam.name} 投球防守`, 'normal', 1.8);
      s.tickerText = `${s.inning} 局下半 — 換你登板投球！`;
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
      this.showBanner(`${extraLabel}${s.inning} 局上半`, `攻守交換！輪到 ${s.awayTeam.name} 進攻`, 'hit', 1.8);
      s.tickerText = `${extraLabel}${s.inning} 局上半 — ${s.awayTeam.name} 進攻！`;
    }

    s.phase = 'inning_switch';
    s.phaseTimer = 1.85;
    this.notifyHud();
  }

  endGame() {
    const s = this.state;
    s.phase = 'game_over';
    s.view = 'plate';

    let title = '比賽結束';
    let subtitle = '';
    if (s.isHRDerby) {
      title = `全壘打大賽結束！`;
      subtitle = `共轟出 ${s.hrCount} 支全壘打・最遠 ${s.hrBestDist} m`;
      sound.playHomeRunFanfare();
    } else {
      const playerWon = s.awayScore > s.homeScore;
      if (playerWon) {
        this.career.wins += 1;
        title = '🏆 VICTORY! 比賽勝利!';
        subtitle = `${s.awayTeam.name} ${s.awayScore} : ${s.homeScore} 擊敗 ${s.homeTeam.name}`;
        sound.playHomeRunFanfare();
      } else {
        this.career.losses += 1;
        title = '比賽結束 — 惜敗';
        subtitle = `${s.awayTeam.name} ${s.awayScore} : ${s.homeScore} ${s.homeTeam.name}`;
        sound.playUmpireCall('strikeout');
      }
      saveCareerStats(this.career);
    }

    this.showBanner(title, subtitle, s.awayScore >= s.homeScore ? 'homerun' : 'strikeout', 3.5);
    this.notifyHud();
    if (this.cb.onGameOver) {
      setTimeout(() => this.cb.onGameOver(title, subtitle), 1400);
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
