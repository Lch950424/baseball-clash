// 雙視角 HTML5 Canvas 渲染引擎（本壘投打轉播視角 + 全景球場守備視角 + 電視輔助判決重播）

import { FIELD_GEOM, getFenceDistance } from './constants.js';
import { BASE_COORDS } from './engine.js';

export class StadiumRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = 1280;
    this.height = 720;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.time = 0;

    // 動態攝影機插值狀態（世界座標公尺 & 縮放倍率）
    this.camX = 0;
    this.camY = 54;
    this.camZoom = 1.0;

    // 本壘視角本地特效狀態（擊球火花與閃光）
    this.localSparks = [];
    this.lastView = 'plate';
    this.lastPhase = 'ready';
    this.contactFlash = 0;

    // 預先生成觀眾點陣，提升效能
    this.crowdSeeds = [];
    for (let i = 0; i < 200; i++) {
      this.crowdSeeds.push({
        u: (i * 0.61803398875 + Math.random() * 0.04) % 1,
        v: Math.random(),
        color: ['#f8fafc', '#ef4444', '#38bdf8', '#facc15', '#94a3b8', '#fb923c'][i % 6],
        phase: Math.random() * Math.PI * 2,
        flashSeed: Math.random() * 100
      });
    }

    this.resize();
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(320, rect.width);
    this.height = Math.max(320, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // 本壘視角的好球帶螢幕矩形（給滑鼠/觸控座標映射共用）
  getStrikeZoneRect() {
    const w = this.width;
    const h = this.height;
    const zoneW = Math.min(200, Math.max(126, w * 0.165));
    const zoneH = zoneW * 1.24;
    const cx = w * 0.5;
    const cy = h * 0.56;
    return {
      x: cx - zoneW / 2,
      y: cy - zoneH / 2,
      w: zoneW,
      h: zoneH,
      cx,
      cy
    };
  }

  // 將螢幕座標轉換為好球帶標準化座標 [-1.5, 1.5]
  screenToZone(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const z = this.getStrikeZoneRect();
    return {
      nx: (sx - z.cx) / (z.w / 2),
      ny: (sy - z.cy) / (z.h / 2)
    };
  }

  render(state, dt = 0.016) {
    const safeDt = Math.max(0.001, Math.min(0.05, Number.isFinite(dt) ? dt : 0.016));
    this.time += safeDt;
    this.updateLocalEffects(state, safeDt);

    const ctx = this.ctx;
    ctx.save();

    // 畫面震動效果
    if (state && (state.shakeTime ?? 0) > 0) {
      const mag = (state.shakePower ?? 6) * (state.shakeTime / 0.25);
      ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
    }

    if (!state) {
      this.camX = 0;
      this.camY = 54;
      this.camZoom = 1.0;
      this.renderMenuBackdrop();
    } else if (state.view === 'field') {
      this.updateCamera(state, safeDt);
      this.renderFieldView(state);
    } else {
      // 回到本壘視角時平滑復位攝影機，準備下次全景追蹤
      const lerp = 1 - Math.exp(-safeDt * 8);
      this.camX += (0 - this.camX) * lerp;
      this.camY += (54 - this.camY) * lerp;
      this.camZoom += (1.0 - this.camZoom) * lerp;
      this.renderPlateView(state);
    }

    // 電視輔助判決重播覆蓋層（畫中畫／特寫慢動作）
    if (state && state.phase === 'challenge_review' && state.challenge?.active) {
      this.renderChallengeReview(state);
    }

    ctx.restore();
  }

  updateLocalEffects(state, dt) {
    if (this.contactFlash > 0) {
      this.contactFlash = Math.max(0, this.contactFlash - dt * 4.5);
    }

    // 更新本地擊球火花
    for (let i = this.localSparks.length - 1; i >= 0; i--) {
      const sp = this.localSparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 420 * dt;
      sp.life -= dt;
      if (sp.life <= 0) this.localSparks.splice(i, 1);
    }

    if (state) {
      // 當剛發生揮棒擊球（進入 ball_in_play 或強烈擊球震動）時生成本壘火花
      const enteredPlay = this.lastPhase !== 'ball_in_play' && state.phase === 'ball_in_play';
      const strongImpact = (state.shakeTime ?? 0) > 0.16 && this.contactFlash <= 0.05 && state.swing?.active;
      if ((enteredPlay || strongImpact) && !state.demoMode) {
        const z = this.getStrikeZoneRect();
        const p = state.pitch;
        const ix = p ? z.cx + (p.curX ?? 0) * (z.w / 2) : z.cx;
        const iy = p ? z.cy + (p.curY ?? 0) * (z.h / 2) : z.cy;
        this.spawnImpactSparks(ix, iy, state.swing?.isPower ? 18 : 11);
        this.contactFlash = 1.0;
      }
      this.lastPhase = state.phase ?? 'ready';
      this.lastView = state.view ?? 'plate';
    }
  }

  spawnImpactSparks(x, y, count = 12) {
    const colors = ['#fef08a', '#facc15', '#fb923c', '#38bdf8', '#ffffff'];
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = 90 + Math.random() * 210;
      this.localSparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 60,
        life: 0.24 + Math.random() * 0.22,
        maxLife: 0.46,
        size: 2 + Math.random() * 2.8,
        color: colors[i % colors.length]
      });
    }
  }

  updateCamera(s, dt) {
    let targetX = s.camera?.targetX;
    let targetY = s.camera?.targetY;
    let targetZoom = s.camera?.zoom;

    // 若引擎未指定 camera 或提供預設值，仍可依據球體與跑者動態微調焦點
    if (!Number.isFinite(targetX) || !Number.isFinite(targetY) || !Number.isFinite(targetZoom)) {
      targetX = 0;
      targetY = 54;
      targetZoom = 1.0;
      const b = s.battedBall;
      if (b) {
        if (b.throwBall) {
          targetX = b.throwBall.toX * 0.55;
          targetY = Math.max(24, b.throwBall.toY * 0.72 + 18);
          targetZoom = 1.32;
        } else if (b.isHomeRun) {
          targetX = (b.x ?? 0) * 0.48;
          targetY = Math.min(92, Math.max(46, (b.y ?? 54) * 0.65 + 22));
          targetZoom = 1.15;
        } else {
          targetX = (b.x ?? 0) * 0.45;
          targetY = Math.max(36, Math.min(84, (b.y ?? 40) * 0.58 + 26));
          targetZoom = (b.distance ?? 0) > 65 ? 1.14 : 1.24;
        }
      }
    }

    const clampedZoom = Math.max(0.88, Math.min(1.65, targetZoom));
    const lerp = 1 - Math.exp(-dt * 5.2);
    this.camX += (targetX - this.camX) * lerp;
    this.camY += (targetY - this.camY) * lerp;
    this.camZoom += (clampedZoom - this.camZoom) * lerp;
  }

  // 統一判斷是否顯示玩家瞄準／投球準星
  shouldShowReticles(s) {
    if (!s) return false;
    return (
      !s.demoMode &&
      !s.isSpectator &&
      !s.sim?.active &&
      s.phase !== 'challenge_prompt' &&
      s.phase !== 'challenge_review'
    );
  }

  // ===== 主選單背景（夜間球場大氣舞台） =====
  renderMenuBackdrop() {
    this.renderPlateView({
      awayTeam: { primary: '#1d4ed8', secondary: '#ef4444', jersey: '#f8fafc', code: 'TPE' },
      homeTeam: { primary: '#0f172a', secondary: '#dc2626', jersey: '#f1f5f9', code: 'JPN' },
      half: 'top',
      inning: 1,
      maxInnings: 3,
      awayScore: 0,
      homeScore: 0,
      balls: 0,
      strikes: 0,
      outs: 0,
      bases: [null, null, null],
      isHRDerby: false,
      phase: 'ready',
      aim: { x: 0, y: 0 },
      swing: { active: false, timer: 0, duration: 0.25 },
      pitch: null,
      pitchControl: { targetX: 0, targetY: 0, meterActive: false },
      difficulty: { label: 'pro', sweetSpotScale: 1.0 },
      sim: { active: false, mode: 'none', speed: 1, paused: false },
      challenge: null,
      camera: { targetX: 0, targetY: 54, zoom: 1.0 },
      lastPitchMarker: null,
      demoMode: true
    });
  }

  // =========================================================================
  // 視角 1：本壘投打對決轉播視角 (Plate Broadcast View)
  // =========================================================================
  renderPlateView(s) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const horizonY = h * 0.36;

    const awayTeam = s.awayTeam ?? { primary: '#1d4ed8', secondary: '#ef4444', jersey: '#f8fafc', code: 'AWY' };
    const homeTeam = s.homeTeam ?? { primary: '#0f172a', secondary: '#dc2626', jersey: '#f1f5f9', code: 'HME' };
    const awayScore = s.awayScore ?? 0;
    const homeScore = s.homeScore ?? 0;
    const inning = s.inning ?? 1;
    const half = s.half ?? 'top';
    const balls = s.balls ?? 0;
    const strikes = s.strikes ?? 0;
    const outs = s.outs ?? 0;
    const bases = Array.isArray(s.bases) ? s.bases : [null, null, null];
    const runnersOnBase = bases.filter(Boolean).length;

    // 1. 夜空漸層
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
    sky.addColorStop(0, '#030712');
    sky.addColorStop(0.5, '#0b1936');
    sky.addColorStop(1, '#18345e');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, horizonY + 12);

    // 2. 球場探照燈塔 + 夜場光錐
    this.drawStadiumLights(w, h, horizonY);

    // 3. 看台與實時同步大型 LED 計分看板
    ctx.fillStyle = '#0c1526';
    ctx.fillRect(0, horizonY - 58, w, 62);

    const sbW = Math.min(310, Math.max(200, w * 0.28));
    const sbH = 54;
    const sbX = w * 0.5 - sbW / 2;
    const sbY = horizonY - 82;

    ctx.save();
    ctx.fillStyle = '#060c18';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(sbX, sbY, sbW, sbH, 6);
    ctx.fill();
    ctx.stroke();

    // 大看板頂部光帶
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fillRect(sbX + 2, sbY + 2, sbW - 4, 16);

    ctx.textAlign = 'center';
    if (s.demoMode) {
      ctx.fillStyle = '#fde047';
      ctx.font = 'bold 13px sans-serif';
      ctx.fillText('GRAND SLAM CLASH', w * 0.5, sbY + 23);
      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 10.5px sans-serif';
      ctx.fillText('NIGHT STADIUM BROADCAST', w * 0.5, sbY + 41);
    } else if (s.isHRDerby) {
      ctx.fillStyle = '#fde047';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText('HOME RUN DERBY', w * 0.5, sbY + 18);
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 14px sans-serif';
      ctx.fillText(`HR ${s.hrCount ?? 0}   |   LEFT ${s.hrPitchesLeft ?? 0}`, w * 0.5, sbY + 40);
    } else {
      // 即時同步雙方比分、局數、模擬／重播狀態
      const halfMark = half === 'top' ? '▲' : '▼';
      const statusTag = s.phase === 'challenge_review'
        ? 'REVIEW'
        : s.sim?.active
          ? `SIM ${s.sim.speed ?? 1}X`
          : 'LIVE';
      ctx.fillStyle = s.phase === 'challenge_review' ? '#f87171' : '#38bdf8';
      ctx.font = 'bold 9.5px sans-serif';
      ctx.fillText(`${inning}${halfMark}  •  ${statusTag}  •  ${balls}-${strikes}  ${outs} OUT`, w * 0.5, sbY + 14);

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(`${awayTeam.code ?? 'AWY'}  ${awayScore}  :  ${homeScore}  ${homeTeam.code ?? 'HME'}`, w * 0.5, sbY + 37);

      // 迷你壘包燈號
      const bx = sbX + sbW - 24;
      const by = sbY + 36;
      const basePts = [
        [bx + 7, by - 4],
        [bx, by - 10],
        [bx - 7, by - 4]
      ];
      basePts.forEach(([px, py], i) => {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = bases[i] ? '#facc15' : 'rgba(148, 163, 184, 0.35)';
        ctx.fillRect(-3, -3, 6, 6);
        ctx.restore();
      });
    }
    ctx.restore();

    // 觀眾席歡呼波浪（依據壘上人數、關鍵局數、擊球／重播張力提升強度）
    const bigMomentBoost =
      runnersOnBase * 0.45 +
      (inning >= (s.maxInnings ?? 3) ? 0.5 : 0) +
      (balls === 3 && strikes === 2 ? 0.35 : 0) +
      ((s.shakeTime ?? 0) > 0 ? 1.4 : 0) +
      (s.phase === 'challenge_review' ? 0.6 : 0);
    const waveSpeed = 3.0 + Math.min(4.5, bigMomentBoost * 1.4);
    const waveAmp = 1.2 + Math.min(4.2, bigMomentBoost * 1.3);

    for (const c of this.crowdSeeds) {
      const cx = c.u * w;
      // 避開中央看板後方
      if (cx > sbX - 6 && cx < sbX + sbW + 6 && c.v < 0.55) continue;
      const stadiumWave = Math.sin(this.time * waveSpeed - c.u * 10 + c.phase);
      const cy = horizonY - 49 + c.v * 38 + stadiumWave * waveAmp;
      ctx.fillStyle = c.color;
      ctx.globalAlpha = Math.min(0.85, 0.42 + bigMomentBoost * 0.12);
      ctx.fillRect(cx, cy, 3.2, 3.2);

      // 大場面觀眾相機閃光點
      if (bigMomentBoost > 0.7 && Math.sin(this.time * 17 + c.flashSeed) > 0.965) {
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = 0.92;
        ctx.fillRect(cx - 1, cy - 1, 5, 5);
      }
    }
    ctx.globalAlpha = 1;

    // 4. 全壘打牆（深綠軟墊牆 + 反光黃色頂線）
    ctx.fillStyle = '#114232';
    ctx.fillRect(0, horizonY - 12, w, 24);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, horizonY - 12, w, 3.5);
    ctx.fillStyle = 'rgba(254, 249, 195, 0.55)';
    ctx.fillRect(0, horizonY - 12, w, 1.2);

    // 5. 外野與內野草皮（透視條紋）
    const grass = ctx.createLinearGradient(0, horizonY + 10, 0, h);
    grass.addColorStop(0, '#166534');
    grass.addColorStop(0.55, '#15803d');
    grass.addColorStop(1, '#14532d');
    ctx.fillStyle = grass;
    ctx.fillRect(0, horizonY + 10, w, h - horizonY);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY + 12, w, h - horizonY);
    ctx.clip();
    const stripeCount = 12;
    for (let i = -stripeCount; i <= stripeCount; i += 2) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.beginPath();
      ctx.moveTo(w * 0.5 + i * 26, horizonY + 10);
      ctx.lineTo(w * 0.5 + (i + 1) * 26, horizonY + 10);
      ctx.lineTo(w * 0.5 + (i + 1) * 165, h);
      ctx.lineTo(w * 0.5 + i * 165, h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // 6. 紅土內野圓弧與投手丘
    const moundX = w * 0.5;
    const moundY = h * 0.46;

    const dirtGrad = ctx.createRadialGradient(w * 0.5, h * 0.94, 20, w * 0.5, h * 0.94, w * 0.46);
    dirtGrad.addColorStop(0, '#b47446');
    dirtGrad.addColorStop(0.75, '#965c34');
    dirtGrad.addColorStop(1, 'rgba(150, 92, 52, 0)');
    ctx.fillStyle = dirtGrad;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.92, w * 0.44, h * 0.28, 0, 0, Math.PI * 2);
    ctx.fill();

    // 壘線
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - 12, h * 0.89);
    ctx.lineTo(w * 0.02, horizonY + 18);
    ctx.moveTo(w * 0.5 + 12, h * 0.89);
    ctx.lineTo(w * 0.98, horizonY + 18);
    ctx.stroke();

    // 投手丘紅土
    ctx.fillStyle = '#a46539';
    ctx.beginPath();
    ctx.ellipse(moundX, moundY + 26, 62, 16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(moundX - 14, moundY + 21, 28, 4);

    // 7. 本壘板與打擊區線
    this.drawHomePlateArea(w, h);

    // 8. 繪製投手（含抬腿蓄力、跨步擺臂與跟進）
    const pitchingTeam = (s.isHRDerby || half === 'top') ? homeTeam : awayTeam;
    this.drawPitcher(moundX, moundY + 18, pitchingTeam, s);

    // 9. 捕手與主審半透明前景剪影（增加電視轉播景深，置於好球帶之前以維持好球帶清晰）
    const z = this.getStrikeZoneRect();
    if (!s.demoMode) {
      this.drawCatcherAndUmpireSilhouettes(z, pitchingTeam, s);
    }

    // 10. 好球帶框與剛進壘標記（非 Demo 時顯示）
    if (!s.demoMode) {
      this.drawStrikeZone(z, s);
      this.drawLastPitchMarker(z, s);
    }

    // 11. 繪製打者（右側打擊立場 + 跨步蓄力 + 光軌揮棒）
    const battingTeam = (s.isHRDerby || half === 'top') ? awayTeam : homeTeam;
    this.drawBatter(z.x - z.w * 0.55, z.y + z.h * 0.58, battingTeam, s);

    // 12. 飛行中的棒球（透視放大 + 球種著色軌跡 + 縫線）
    if (s.pitch && !s.pitch.resolved) {
      this.drawIncomingPitch(z, s);
    }

    // 13. 擊球瞬間火花粒子（支援 engine state.impactSparks 與本地火花）
    this.drawImpactSparks(z, s);

    // 14. 繪製玩家準星（僅在手動控制階段顯示）
    if (this.shouldShowReticles(s)) {
      if (s.isHRDerby || half === 'top') {
        this.drawBattingReticle(z, s);
      } else {
        this.drawPitchTargetReticle(z, s);
      }
    }
  }

  drawStadiumLights(w, h, horizonY) {
    const ctx = this.ctx;
    const towers = [w * 0.14, w * 0.34, w * 0.66, w * 0.86];
    towers.forEach((tx, idx) => {
      const topY = horizonY - 132;
      // 燈柱
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(tx, horizonY - 50);
      ctx.lineTo(tx, topY);
      ctx.stroke();

      // 探照燈照明光錐（向本壘與球場內照射）
      const targetX = w * (0.28 + idx * 0.145);
      const coneGrad = ctx.createLinearGradient(tx, topY, targetX, h * 0.72);
      coneGrad.addColorStop(0, 'rgba(224, 242, 254, 0.22)');
      coneGrad.addColorStop(0.55, 'rgba(186, 230, 253, 0.06)');
      coneGrad.addColorStop(1, 'rgba(186, 230, 253, 0)');
      ctx.fillStyle = coneGrad;
      ctx.beginPath();
      ctx.moveTo(tx - 16, topY + 6);
      ctx.lineTo(tx + 16, topY + 6);
      ctx.lineTo(targetX + w * 0.11, h * 0.76);
      ctx.lineTo(targetX - w * 0.11, h * 0.76);
      ctx.closePath();
      ctx.fill();

      // 光暈
      const glow = ctx.createRadialGradient(tx, topY, 4, tx, topY, 92);
      glow.addColorStop(0, 'rgba(255, 253, 232, 0.94)');
      glow.addColorStop(0.25, 'rgba(186, 230, 253, 0.36)');
      glow.addColorStop(1, 'rgba(186, 230, 253, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(tx, topY, 92, 0, Math.PI * 2);
      ctx.fill();

      // 燈板本體
      ctx.fillStyle = '#fefce8';
      ctx.fillRect(tx - 17, topY - 8, 34, 13);
    });
  }

  drawCatcherAndUmpireSilhouettes(z, defenseTeam, s) {
    const ctx = this.ctx;
    ctx.save();

    // 追蹤投球手目標或飛行中球路位置，讓捕手手套微幅跟隨
    let mittOffsetX = 0;
    let mittOffsetY = 0;
    if (s.pitch && !s.pitch.resolved) {
      mittOffsetX = (s.pitch.curX ?? 0) * (z.w * 0.35);
      mittOffsetY = (s.pitch.curY ?? 0) * (z.h * 0.35);
    } else if (s.pitchControl) {
      mittOffsetX = (s.pitchControl.targetX ?? 0) * (z.w * 0.25);
      mittOffsetY = (s.pitchControl.targetY ?? 0) * (z.h * 0.25);
    }

    // 主審半透明剪影（偏右後方蹲看視角，避免遮蔽正中好球帶）
    const umpX = z.cx + z.w * 0.42;
    const umpY = z.cy + z.h * 0.34;
    ctx.globalAlpha = 0.24;
    ctx.fillStyle = '#020617';
    // 主審肩膀與胸甲
    ctx.beginPath();
    ctx.roundRect(umpX - 36, umpY - 30, 72, 92, 22);
    ctx.fill();
    // 主審面罩與帽子
    ctx.beginPath();
    ctx.arc(umpX, umpY - 52, 21, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 捕手半透明剪影（蹲姿於好球帶下緣後方）
    const catX = z.cx + mittOffsetX * 0.25;
    const catY = z.y + z.h + 46;
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(catX - 42, catY - 40, 84, 82, 24);
    ctx.fill();

    // 護胸隊色點綴
    ctx.fillStyle = defenseTeam.primary ?? '#1d4ed8';
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    ctx.roundRect(catX - 24, catY - 28, 48, 52, 12);
    ctx.fill();

    // 捕手面罩頭盔
    ctx.globalAlpha = 0.34;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(catX, catY - 56, 20, 0, Math.PI * 2);
    ctx.fill();

    // 捕手接球手套剪影
    ctx.globalAlpha = 0.36;
    ctx.fillStyle = '#7c2d12';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(z.cx + mittOffsetX, z.cy + mittOffsetY + 8, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  drawHomePlateArea(w, h) {
    const ctx = this.ctx;
    const px = w * 0.5;
    const py = h * 0.88;

    // 左/右打擊區白線
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(px - 175, py - 52, 112, 82);
    ctx.strokeRect(px + 63, py - 52, 112, 82);

    // 五角形本壘板
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px - 36, py - 10);
    ctx.lineTo(px + 36, py - 10);
    ctx.lineTo(px + 36, py + 4);
    ctx.lineTo(px, py + 22);
    ctx.lineTo(px - 36, py + 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  drawPitcher(cx, cy, team, s) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);

    const primary = team?.primary ?? '#0f172a';
    const secondary = team?.secondary ?? '#dc2626';
    const jersey = team?.jersey ?? '#f1f5f9';

    // 多段式投球動作：抬腿蓄力 -> 跨步加速擺臂 -> 出手鞭甩 -> 跟進平衡
    let armAngle = -0.35;
    let legLift = 0;
    let strideX = 0;
    let lean = 0;
    let glovePull = 0;

    if (s.phase === 'windup') {
      const rem = Math.max(0, s.phaseTimer ?? 0);
      const wProg = Math.max(0, Math.min(1, 1 - rem / 0.55));
      if (wProg < 0.65) {
        // 蓄力抬高前腳
        const k = wProg / 0.65;
        legLift = Math.sin(k * Math.PI * 0.5) * 18;
        armAngle = -0.35 - k * 1.45;
        lean = -k * 3;
        glovePull = k * 4;
      } else {
        // 下落跨步與拉臂
        const d = (wProg - 0.65) / 0.35;
        legLift = (1 - d) * 18;
        strideX = d * 6;
        armAngle = -1.8 - d * 0.65;
        lean = -3 + d * 6;
        glovePull = 4 - d * 2;
      }
    } else if (s.phase === 'pitch_flight' && s.pitch) {
      const prog = Math.max(0, s.pitch.progress ?? 0);
      const snap = Math.min(1, prog * 3.8);
      armAngle = -2.45 + snap * 3.85;
      lean = 3 + snap * 8;
      strideX = 6 + snap * 4;
      legLift = Math.max(0, Math.sin(Math.min(1, prog * 2.2) * Math.PI) * 5);
      glovePull = -4;
    }

    // 陰影
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.beginPath();
    ctx.ellipse(lean * 0.25, 4, 20, 6.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // 軸心腳與跨步抬腿
    ctx.strokeStyle = jersey;
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-5, -24);
    ctx.lineTo(-9 - strideX * 0.4, 2);
    ctx.moveTo(5, -24);
    ctx.lineTo(10 + strideX, 2 - legLift);
    ctx.stroke();

    // 球襪
    ctx.strokeStyle = primary;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(-8 - strideX * 0.25, -8);
    ctx.lineTo(-9 - strideX * 0.4, 2);
    ctx.stroke();

    // 軀幹球衣
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.roundRect(-13 + lean * 0.35, -52 + lean * 0.2, 26, 30, 8);
    ctx.fill();

    // 球衣胸前條紋
    ctx.fillStyle = secondary;
    ctx.fillRect(-13 + lean * 0.35, -40 + lean * 0.2, 26, 5);

    // 投球手臂
    ctx.save();
    ctx.translate(12 + lean * 0.45, -46 + lean * 0.2);
    ctx.rotate(armAngle);
    ctx.strokeStyle = jersey;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(19, 8);
    ctx.stroke();
    ctx.restore();

    // 手套手
    ctx.fillStyle = '#7c2d12';
    ctx.beginPath();
    ctx.arc(-15 - glovePull, -36 + lean * 0.15, 7, 0, Math.PI * 2);
    ctx.fill();

    // 頭部與球帽
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath();
    ctx.arc(lean * 0.4, -62 + lean * 0.25, 10, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.arc(lean * 0.4, -65 + lean * 0.25, 10.5, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(-10 + lean * 0.4, -66 + lean * 0.25, 22, 4);

    ctx.restore();
  }

  drawBatter(x, y, team, s) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);

    const primary = team?.primary ?? '#1d4ed8';
    const secondary = team?.secondary ?? '#ef4444';
    const jersey = team?.jersey ?? '#f8fafc';

    let batAngle = -2.15;
    let torsoTwist = 0;
    let strideFootX = 0;
    let strideFootLift = 0;
    let swingArcAlpha = 0;

    if (s.swing && s.swing.active) {
      const p = Math.min(1, (s.swing.timer ?? 0) / Math.max(0.05, s.swing.duration ?? 0.25));
      const ease = 1 - Math.pow(1 - p, 3);
      batAngle = -2.15 + ease * 4.05;
      torsoTwist = Math.sin(p * Math.PI) * 18;
      strideFootX = Math.min(1, p * 2.5) * 14;
      swingArcAlpha = Math.sin(p * Math.PI) * 0.65;
    } else if (s.phase === 'pitch_flight' && s.pitch) {
      // 投球飛行中打者前腳微抬蓄力跨步
      const load = Math.min(1, (s.pitch.progress ?? 0) * 1.4);
      strideFootLift = Math.sin(load * Math.PI) * 10;
      strideFootX = load * 9;
      batAngle = -2.15 - load * 0.22;
      torsoTwist = -load * 6;
    } else {
      batAngle = -2.15 + Math.sin(this.time * 4.2) * 0.08;
    }

    // 陰影
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(strideFootX * 0.3, 118, 38, 12, 0, 0, Math.PI * 2);
    ctx.fill();

    // 半透明剪影感避免阻擋好球帶
    ctx.globalAlpha = 0.88;

    // 雙腿（含前腳跨步動作）
    ctx.strokeStyle = jersey;
    ctx.lineWidth = 17;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-12, 26);
    ctx.lineTo(-22, 110);
    ctx.moveTo(14, 26);
    ctx.lineTo(24 + strideFootX, 110 - strideFootLift);
    ctx.stroke();

    // 身體
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.roundRect(-26 + torsoTwist * 0.35, -44, 52, 76, 16);
    ctx.fill();

    // 球衣胸前條紋
    ctx.fillStyle = secondary;
    ctx.fillRect(-24 + torsoTwist * 0.35, -16, 48, 8);

    // 頭盔
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.arc(4 + torsoTwist * 0.22, -66, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = secondary;
    ctx.fillRect(10 + torsoTwist * 0.22, -68, 18, 6);

    // 雙層揮棒光軌弧光
    if (swingArcAlpha > 0.02) {
      ctx.save();
      ctx.translate(22 + torsoTwist * 0.3, -16);
      const isPower = s.swing?.isPower;
      ctx.strokeStyle = isPower
        ? `rgba(249, 115, 22, ${swingArcAlpha})`
        : `rgba(56, 189, 248, ${swingArcAlpha})`;
      ctx.lineWidth = isPower ? 28 : 18;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, 108, -1.25, Math.min(1.15, batAngle));
      ctx.stroke();

      ctx.strokeStyle = `rgba(254, 249, 195, ${swingArcAlpha * 0.85})`;
      ctx.lineWidth = isPower ? 9 : 6;
      ctx.beginPath();
      ctx.arc(0, 0, 114, -1.1, Math.min(1.15, batAngle));
      ctx.stroke();
      ctx.restore();
    }

    // 木棒
    ctx.save();
    ctx.translate(22 + torsoTwist * 0.4, -18);
    ctx.rotate(batAngle);
    const batGrad = ctx.createLinearGradient(0, 0, 124, 0);
    batGrad.addColorStop(0, '#78350f');
    batGrad.addColorStop(0.35, '#d97706');
    batGrad.addColorStop(1, '#fef3c7');
    ctx.strokeStyle = batGrad;
    ctx.lineWidth = 11;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(120, 0);
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  drawStrikeZone(z, s) {
    const ctx = this.ctx;
    ctx.save();

    // 外框
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 2;
    ctx.strokeRect(z.x, z.y, z.w, z.h);

    // 九宮格輔助線
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(z.x + (z.w / 3) * i, z.y);
      ctx.lineTo(z.x + (z.w / 3) * i, z.y + z.h);
      ctx.moveTo(z.x, z.y + (z.h / 3) * i);
      ctx.lineTo(z.x + z.w, z.y + (z.h / 3) * i);
      ctx.stroke();
    }

    // 四個角落高亮角標
    const c = 12;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3;
    const corners = [
      [z.x, z.y, 1, 1],
      [z.x + z.w, z.y, -1, 1],
      [z.x, z.y + z.h, 1, -1],
      [z.x + z.w, z.y + z.h, -1, -1]
    ];
    corners.forEach(([x, y, dx, dy]) => {
      ctx.beginPath();
      ctx.moveTo(x + dx * c, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * c);
      ctx.stroke();
    });

    ctx.restore();
  }

  // 繪製未揮棒進壘後的短暫落點標記（紅=好球, 綠=壞球）
  drawLastPitchMarker(z, s) {
    const m = s.lastPitchMarker;
    if (!m) return;
    const timer = m.timer ?? 1;
    if (timer <= 0) return;

    const ctx = this.ctx;
    const mx = z.cx + (m.x ?? 0) * (z.w / 2);
    const my = z.cy + (m.y ?? 0) * (z.h / 2);
    const alpha = Math.max(0, Math.min(1, timer * 1.4));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = m.isStrike ? '#ef4444' : '#22c55e';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(mx, my, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.strokeStyle = m.isStrike ? 'rgba(239, 68, 68, 0.5)' : 'rgba(34, 197, 94, 0.5)';
    ctx.lineWidth = 1.8;
    ctx.arc(mx, my, 13.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  drawIncomingPitch(z, s) {
    const ctx = this.ctx;
    const p = s.pitch;
    const prog = Math.max(0, Math.min(1.14, p.progress ?? 0));
    const pitchColor = p.type?.color ?? '#38bdf8';

    // 1. 進壘點預覽環（依難度調整清晰度，觀賽或自動模擬時淡化保持乾淨轉播感）
    const tx = z.cx + (p.targetX ?? 0) * (z.w / 2);
    const ty = z.cy + (p.targetY ?? 0) * (z.h / 2);
    const sweetScale = s.difficulty?.sweetSpotScale ?? 1.0;
    const hintAlpha = s.isHRDerby ? 0.55 : sweetScale > 1.1 ? 0.48 : sweetScale > 0.9 ? 0.30 : 0.14;

    if (hintAlpha > 0.05 && prog > 0.15 && !s.isSpectator && !s.sim?.active) {
      const shrink = Math.max(12, (1.05 - prog) * 58 + 12);
      ctx.save();
      ctx.strokeStyle = pitchColor;
      ctx.globalAlpha = hintAlpha * Math.min(1, prog * 2);
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(tx, ty, shrink, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. 計算球在畫面上的透視座標
    const moundX = this.width * 0.5 + 14;
    const moundY = this.height * 0.46 - 24;
    const targetScreenX = z.cx + (p.curX ?? 0) * (z.w / 2);
    const targetScreenY = z.cy + (p.curY ?? 0) * (z.h / 2);

    const persp = Math.pow(prog, 1.35);
    const bx = moundX + (targetScreenX - moundX) * persp;
    const by = moundY + (targetScreenY - moundY) * persp - Math.sin(Math.min(1, prog) * Math.PI) * 18;
    const radius = 3.5 + persp * 14.5;

    // 依球種著色的多節變化軌跡帶
    ctx.save();
    const grad = ctx.createLinearGradient(moundX, moundY, bx, by);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, pitchColor);
    ctx.strokeStyle = grad;
    ctx.lineWidth = radius * 1.25;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.46;
    ctx.beginPath();
    const tailStart = Math.max(0.25, prog - 0.42);
    const tailPersp = Math.pow(tailStart, 1.35);
    ctx.moveTo(
      moundX + (targetScreenX - moundX) * tailPersp,
      moundY + (targetScreenY - moundY) * tailPersp - Math.sin(Math.min(1, tailStart) * Math.PI) * 18
    );
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.restore();

    // 3. 棒球本體與紅縫線
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(this.time * 28);

    const ballGrad = ctx.createRadialGradient(-radius * 0.3, -radius * 0.3, radius * 0.1, 0, 0, radius);
    ballGrad.addColorStop(0, '#ffffff');
    ballGrad.addColorStop(0.75, '#e2e8f0');
    ballGrad.addColorStop(1, '#94a3b8');
    ctx.fillStyle = ballGrad;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();

    if (radius > 7) {
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = Math.max(1.2, radius * 0.14);
      ctx.beginPath();
      ctx.arc(-radius * 0.55, 0, radius * 0.65, -0.7, 0.7);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(radius * 0.55, 0, radius * 0.65, Math.PI - 0.7, Math.PI + 0.7);
      ctx.stroke();
    }

    // 最佳打擊時機閃光環
    if (prog >= 0.86 && prog <= 1.04) {
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(0, 0, radius + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawImpactSparks(z, s) {
    const ctx = this.ctx;
    if (this.contactFlash > 0.02) {
      ctx.save();
      ctx.globalAlpha = this.contactFlash * 0.38;
      const g = ctx.createRadialGradient(z.cx, z.cy, 4, z.cx, z.cy, z.w * 0.7);
      g.addColorStop(0, '#fef08a');
      g.addColorStop(1, 'rgba(250, 204, 21, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(z.cx, z.cy, z.w * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 本地火花粒子
    for (const sp of this.localSparks) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, sp.life / sp.maxLife);
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 引擎傳入之 impactSparks（若有提供）
    const engineSparks = s.impactSparks;
    if (Array.isArray(engineSparks)) {
      for (const sp of engineSparks) {
        const sx = sp.screenX ?? (z.cx + (sp.x ?? 0) * (z.w / 2));
        const sy = sp.screenY ?? (z.cy + (sp.y ?? 0) * (z.h / 2));
        ctx.save();
        ctx.globalAlpha = Math.max(0, (sp.life ?? 0.2) / (sp.maxLife ?? 0.4));
        ctx.fillStyle = sp.color ?? '#fde047';
        ctx.beginPath();
        ctx.arc(sx, sy, sp.size ?? 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  drawBattingReticle(z, s) {
    const ctx = this.ctx;
    const aimX = s.aim?.x ?? 0;
    const aimY = s.aim?.y ?? 0;
    const rx = z.cx + aimX * (z.w / 2);
    const ry = z.cy + aimY * (z.h / 2);
    const isPower = s.swingMode === 'power';
    const scale = s.difficulty?.sweetSpotScale ?? 1;
    const outerR = (isPower ? 26 : 36) * scale;

    ctx.save();
    ctx.translate(rx, ry);

    ctx.strokeStyle = isPower ? '#f97316' : '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, outerR * 1.15, outerR * 0.82, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = isPower ? 'rgba(249, 115, 22, 0.16)' : 'rgba(56, 189, 248, 0.14)';
    ctx.fill();

    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  drawPitchTargetReticle(z, s) {
    const ctx = this.ctx;
    const pc = s.pitchControl ?? { targetX: 0, targetY: 0 };
    const tx = z.cx + (pc.targetX ?? 0) * (z.w / 2);
    const ty = z.cy + (pc.targetY ?? 0) * (z.h / 2);
    const pulse = 1 + Math.sin(this.time * 6) * 0.1;

    ctx.save();
    ctx.translate(tx, ty);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, 15 * pulse, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-22, 0); ctx.lineTo(-8, 0);
    ctx.moveTo(8, 0); ctx.lineTo(22, 0);
    ctx.moveTo(0, -22); ctx.lineTo(0, -8);
    ctx.moveTo(0, 8); ctx.lineTo(0, 22);
    ctx.stroke();

    ctx.fillStyle = 'rgba(250, 204, 21, 0.35)';
    ctx.beginPath();
    ctx.arc(0, 0, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // =========================================================================
  // 視角 2：全景球場守備視角 (Panorama Broadcast Field View)
  // =========================================================================
  renderFieldView(s) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    const awayTeam = s.awayTeam ?? { primary: '#1d4ed8', secondary: '#ef4444', accent: '#facc15', jersey: '#f8fafc', code: 'AWY' };
    const homeTeam = s.homeTeam ?? { primary: '#0f172a', secondary: '#dc2626', accent: '#38bdf8', jersey: '#f1f5f9', code: 'HME' };
    const half = s.half ?? 'top';
    const fielders = Array.isArray(s.fielders) ? s.fielders : [];
    const runners = Array.isArray(s.runners) ? s.runners : [];
    const particles = Array.isArray(s.particles) ? s.particles : [];
    const bases = Array.isArray(s.bases) ? s.bases : [null, null, null];

    // 動態攝影機映射：以 (camX, camY) 與 camZoom 平滑縮放追蹤球場世界座標 (公尺)
    const baseScale = Math.min(w / 186, h / 154);
    const scale = baseScale * this.camZoom;
    const originX = w * 0.5 - this.camX * scale;
    const originY = h * 0.52 + this.camY * scale;

    const toScreen = (wx, wy, wz = 0) => ({
      x: originX + wx * scale,
      y: originY - wy * scale - wz * scale * 0.9
    });

    // 1. 夜色看台背景
    const fieldCenter = toScreen(0, 60);
    const bg = ctx.createRadialGradient(fieldCenter.x, fieldCenter.y, 20, fieldCenter.x, fieldCenter.y, Math.max(w, h) * 0.88);
    bg.addColorStop(0, '#0f2544');
    bg.addColorStop(1, '#050b16');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 2. 觀眾席外環
    ctx.save();
    ctx.beginPath();
    const pHome = toScreen(0, -16);
    ctx.moveTo(pHome.x, pHome.y);
    for (let deg = -54; deg <= 54; deg += 4) {
      const r = getFenceDistance(Math.max(-45, Math.min(45, deg))) + 24;
      const rad = (deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.fillStyle = '#142038';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // 3. 警戒區紅土（Warning Track）
    ctx.save();
    this.traceOutfieldPath(ctx, toScreen, 4.5);
    ctx.fillStyle = '#8b532f';
    ctx.fill();
    ctx.restore();

    // 4. 外野草皮（剪裁並繪製同心草坪條紋）
    ctx.save();
    this.traceOutfieldPath(ctx, toScreen, 0);
    ctx.fillStyle = '#15803d';
    ctx.fill();
    ctx.clip();

    for (let r = 16; r < 140; r += 14) {
      ctx.strokeStyle = 'rgba(255,255,255,0.055)';
      ctx.lineWidth = 7 * scale;
      ctx.beginPath();
      ctx.arc(originX, originY, r * scale, -Math.PI, 0);
      ctx.stroke();
    }
    ctx.restore();

    // 5. 休息區 (Dugout) 與指導區線 (Coach Boxes)
    this.drawDugoutsAndCoachBoxes(ctx, toScreen, scale, awayTeam, homeTeam);

    // 6. 反光全壘打牆邊緣與距離標示（101m / 123m / 101m）
    ctx.save();
    ctx.beginPath();
    for (let deg = -45; deg <= 45; deg += 2) {
      const r = getFenceDistance(deg);
      const rad = (deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      if (deg === -45) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.strokeStyle = '#0f3d2e';
    ctx.lineWidth = Math.max(6, 1.8 * scale);
    ctx.stroke();

    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = Math.max(3, 0.9 * scale);
    ctx.stroke();

    // 牆頂高光反光線
    ctx.strokeStyle = 'rgba(254, 249, 195, 0.72)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#fde047';
    ctx.font = 'bold 11.5px sans-serif';
    ctx.textAlign = 'center';
    [
      { deg: -42, label: '101m' },
      { deg: 0, label: '123m' },
      { deg: 42, label: '101m' }
    ].forEach(m => {
      const r = getFenceDistance(m.deg) + 7.5;
      const rad = (m.deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      ctx.fillText(m.label, pt.x, pt.y);
    });
    ctx.restore();

    // 7. 內野紅土區與內野草皮
    const moundPt = toScreen(0, FIELD_GEOM.moundDist);
    ctx.fillStyle = '#b47446';
    ctx.beginPath();
    ctx.arc(moundPt.x, moundPt.y, 29.5 * scale, Math.PI * 1.04, -Math.PI * 0.04, false);
    ctx.lineTo(originX, originY + 5 * scale);
    ctx.closePath();
    ctx.fill();

    // 內野菱形草皮
    ctx.fillStyle = '#16a34a';
    ctx.beginPath();
    const b0 = toScreen(0, 4);
    const b1 = toScreen(BASE_COORDS[1].x - 2.6, BASE_COORDS[1].y);
    const b2 = toScreen(0, BASE_COORDS[2].y - 3.6);
    const b3 = toScreen(BASE_COORDS[3].x + 2.6, BASE_COORDS[3].y);
    ctx.moveTo(b0.x, b0.y);
    ctx.lineTo(b1.x, b1.y);
    ctx.lineTo(b2.x, b2.y);
    ctx.lineTo(b3.x, b3.y);
    ctx.closePath();
    ctx.fill();

    // 8. 界線（左外野線 & 右外野線）與黃色 3D 全壘打標竿
    ctx.strokeStyle = 'rgba(255,255,255,0.78)';
    ctx.lineWidth = 2;
    [-45, 45].forEach(deg => {
      const r = getFenceDistance(deg);
      const rad = (deg * Math.PI) / 180;
      const basePt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      ctx.beginPath();
      ctx.moveTo(originX, originY);
      ctx.lineTo(basePt.x, basePt.y);
      ctx.stroke();

      // 3D 立體全壘打標竿
      const topPt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r, 14);
      ctx.save();
      // 標竿地面投影
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(basePt.x, basePt.y);
      ctx.lineTo(basePt.x + 8, basePt.y - 4);
      ctx.stroke();

      // 標竿柱體
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(basePt.x, basePt.y);
      ctx.lineTo(topPt.x, topPt.y);
      ctx.stroke();

      // 標竿界內側網格片
      const screenDir = deg < 0 ? 1 : -1;
      ctx.fillStyle = 'rgba(250, 204, 21, 0.45)';
      ctx.fillRect(
        basePt.x + (screenDir > 0 ? 0 : -6),
        topPt.y + 4,
        6,
        Math.max(8, basePt.y - topPt.y - 8)
      );
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(topPt.x, topPt.y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    // 9. 投手丘與四個壘包（支援 BASE_COORDS[1] / BASE_COORDS[2] 傳球高亮）
    ctx.fillStyle = '#a46539';
    ctx.beginPath();
    ctx.arc(moundPt.x, moundPt.y, 3.2 * scale, 0, Math.PI * 2);
    ctx.fill();

    const b = s.battedBall;
    const throwTargetBaseIdx = b?.throwBall
      ? (Math.hypot(b.throwBall.toX - BASE_COORDS[2].x, b.throwBall.toY - BASE_COORDS[2].y) < 1.5 ? 2 : 1)
      : -1;

    BASE_COORDS.forEach((bc, idx) => {
      const p = toScreen(bc.x, bc.y);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.PI / 4);
      const isOccupied = idx > 0 && Boolean(bases[idx - 1]);
      const isThrowTarget = idx === throwTargetBaseIdx;
      ctx.fillStyle = isThrowTarget ? '#fde047' : idx === 0 ? '#ffffff' : isOccupied ? '#fef08a' : '#f8fafc';
      ctx.fillRect(-5.5, -5.5, 11, 11);
      if (isThrowTarget) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2;
        ctx.strokeRect(-7.5, -7.5, 15, 15);
      }
      ctx.restore();
    });

    // 10. 繪製追球路徑提示與 9 位立體人形守備員（清楚可見追球、伸手套接捕與回傳動作）
    const defTeam = (s.isHRDerby || half === 'top') ? homeTeam : awayTeam;
    if (b && !b.isFoul && !b.caughtOrLanded && b.chaserIdx !== undefined && fielders[b.chaserIdx]) {
      const cf = fielders[b.chaserIdx];
      const fp = toScreen(cf.x ?? 0, cf.y ?? 0);
      const lp = toScreen(b.landX ?? 0, b.landY ?? 0);
      ctx.save();
      ctx.strokeStyle = b.isFlyBall ? 'rgba(56, 189, 248, 0.72)' : 'rgba(250, 204, 21, 0.65)';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(fp.x, fp.y);
      ctx.lineTo(lp.x, lp.y);
      ctx.stroke();
      ctx.restore();
    }

    fielders.forEach((f, idx) => {
      const p = toScreen(f.x ?? 0, f.y ?? 0);
      const isChaser = b && idx === b.chaserIdx && !b.isFoul;
      const distToTarget = isChaser ? Math.hypot((f.targetX ?? f.x) - f.x, (f.targetY ?? f.y) - f.y) : 0;
      const isRunning = isChaser && distToTarget > 0.45 && f.action !== 'caught' && f.action !== 'throwing';
      const isReaching = isChaser && b.isFlyBall && ((!b.caughtOrLanded && b.elapsed > b.hangTime * 0.62) || f.action === 'caught');
      const isDiving = isChaser && b.caughtOrLanded && (b.outcome === 'single' || b.outcome === 'double' || b.outcome === 'triple') && b.elapsed - b.hangTime < 0.35 && distToTarget > 1.8;
      const stride = isRunning ? Math.sin((f.animPhase ?? this.time * 16)) : 0;
      const pf = isChaser ? 1.28 : 1.0;

      ctx.save();
      ctx.translate(p.x, p.y);

      // 主守備員腳下追蹤光環（讓玩家一眼鎖定正在追球接捕的野手）
      if (isChaser) {
        const pulse = 1 + Math.sin(this.time * 10) * 0.14;
        ctx.strokeStyle = f.action === 'caught' ? '#fde047' : '#38bdf8';
        ctx.lineWidth = 2.4;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.ellipse(0, 5, 14 * pulse, 6.5 * pulse, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.save();
      ctx.scale(pf, pf);

      // 地面陰影
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(0, 6, isDiving ? 11 : 7.5, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();

      if (isDiving) {
        ctx.rotate(0.5);
      }

      // 雙腿（白球褲 + 隊色球襪）
      ctx.lineCap = 'round';
      ctx.strokeStyle = defTeam.jersey ?? '#f8fafc';
      ctx.lineWidth = 3.1;
      ctx.beginPath();
      ctx.moveTo(-2.5, -2); ctx.lineTo(-3.5 - stride * 4.2, 5.5);
      ctx.moveTo(2.5, -2); ctx.lineTo(3.5 + stride * 4.2, 5.5);
      ctx.stroke();

      ctx.strokeStyle = defTeam.primary ?? '#0f172a';
      ctx.lineWidth = 3.1;
      ctx.beginPath();
      ctx.moveTo(-3.2 - stride * 3.0, 2.5); ctx.lineTo(-3.5 - stride * 4.2, 5.5);
      ctx.moveTo(3.2 + stride * 3.0, 2.5); ctx.lineTo(3.5 + stride * 4.2, 5.5);
      ctx.stroke();

      // 軀幹球衣
      ctx.fillStyle = defTeam.primary ?? '#0f172a';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(-5.8, -12, 11.6, 11, 3.5);
      ctx.fill();
      ctx.stroke();

      // 球衣胸線
      ctx.fillStyle = defTeam.secondary ?? '#ef4444';
      ctx.fillRect(-5.2, -7.5, 10.4, 2.2);

      // 右手（奔跑擺臂或傳球揮臂）
      ctx.strokeStyle = defTeam.jersey ?? '#f8fafc';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      if (f.action === 'throwing') {
        ctx.moveTo(5.2, -9.5); ctx.lineTo(11, -15);
      } else {
        ctx.moveTo(5.2, -9.5); ctx.lineTo(7.8 - stride * 3.2, -4.5 + stride * 2.4);
      }
      ctx.stroke();

      // 左手＋皮革手套（高飛球逼近或接殺時高舉手套！）
      const gloveX = isReaching ? -8.5 : -8.2 + stride * 2.5;
      const gloveY = isReaching ? -19.5 : -5.5 - stride * 2.2;
      ctx.strokeStyle = defTeam.jersey ?? '#f8fafc';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(-5.2, -9.5);
      ctx.lineTo(gloveX, gloveY);
      ctx.stroke();

      // 棕色棒球手套
      ctx.fillStyle = '#92400e';
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(gloveX, gloveY, isReaching ? 4.3 : 3.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 若已成功接殺，手套中清楚繪出白色棒球！
      if (f.hasBall) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(gloveX, gloveY, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      // 頭部與球帽
      ctx.fillStyle = '#fed7aa';
      ctx.beginPath();
      ctx.arc(0, -15.5, 4.3, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = defTeam.primary ?? '#0f172a';
      ctx.beginPath();
      ctx.arc(0, -16.8, 4.6, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(-4.6, -17.2, 9.6, 2);

      ctx.restore();

      // 接球入套黃金爆發光環
      if (isChaser && b.caughtOrLanded && (b.outcome === 'flyout' || b.outcome === 'groundout' || b.outcome === 'double_play')) {
        const dtSinceCatch = b.elapsed - b.hangTime;
        if (dtSinceCatch >= 0 && dtSinceCatch < 0.55) {
          const alpha = 1 - dtSinceCatch / 0.55;
          ctx.strokeStyle = `rgba(253, 224, 71, ${alpha})`;
          ctx.lineWidth = 2.8;
          ctx.beginPath();
          ctx.arc(0, -14, 10 + dtSinceCatch * 30, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // 守位文字
      ctx.fillStyle = isChaser ? '#fde047' : '#e2e8f0';
      ctx.font = isChaser ? 'bold 10.5px sans-serif' : 'bold 9.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(f.pos ?? '', 0, 17);

      // 主追球守備員頭頂動態狀態徽章
      if (isChaser) {
        let tagText = '';
        let tagBg = 'rgba(14, 116, 144, 0.92)';
        if (f.action === 'caught') {
          tagText = `🧤 ${f.pos} 接殺出局!`;
          tagBg = 'rgba(220, 38, 38, 0.94)';
        } else if (f.action === 'throwing') {
          tagText = `${f.pos} 回傳內野!`;
          tagBg = 'rgba(217, 119, 6, 0.94)';
        } else if (f.action === 'chasing_bounce') {
          tagText = `${f.pos} 未接到・追撿!`;
          tagBg = 'rgba(180, 83, 9, 0.92)';
        } else if (!b.caughtOrLanded) {
          tagText = b.isFlyBall ? `${f.pos} 追球接捕中` : `${f.pos} 攔截滾地球`;
          tagBg = 'rgba(2, 132, 199, 0.92)';
        }
        if (tagText) {
          this.drawFieldPill(ctx, 0, -34, tagText, tagBg, '#ffffff');
        }
      }

      ctx.restore();
    });

    // 11. 繪製人形跑壘員（高飛球待命觀察／落地確認衝刺／接殺回壘與滑壘塵土）
    const offTeam = (s.isHRDerby || half === 'top') ? awayTeam : homeTeam;
    runners.forEach(r => {
      const pos = this.interpolateRunnerPos(r.progress ?? 0);
      const p = toScreen(pos.x, pos.y);
      const isWaiting = r.state === 'waiting_drop';
      const isRetreating = r.state === 'retreating';
      const isOut = r.state === 'out';
      const moving = isRetreating
        ? (r.progress ?? 0) > (r.fromBase ?? 0) + 0.01
        : isWaiting
        ? (r.progress ?? 0) < (r.leadBase ?? r.fromBase) - 0.01
        : !isOut && (r.progress ?? 0) < (r.targetBase ?? 0) - 0.01;
      const nearBase = r.state === 'sprinting' && moving && (r.targetBase - r.progress) < 0.24 && r.progress > 0.72;
      const stride = moving ? Math.sin(this.time * 18 + (r.fromBase ?? 0) * 2) : 0;

      ctx.save();
      ctx.translate(p.x, p.y);

      // 待命觀察腳下虛線警示圈
      if (isWaiting) {
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.ellipse(0, 4, 12, 5.5, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 滑壘塵土雲
      if (nearBase || r.sliding) {
        for (let k = 0; k < 4; k++) {
          ctx.fillStyle = `rgba(214, 173, 128, ${0.48 - k * 0.1})`;
          ctx.beginPath();
          ctx.arc(-6 - k * 3.5, 2 - Math.abs(stride) * 2, 4.5 + k * 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 地面陰影
      ctx.fillStyle = 'rgba(0,0,0,0.38)';
      ctx.beginPath();
      ctx.ellipse(0, 5, 7, 3, 0, 0, Math.PI * 2);
      ctx.fill();

      // 雙腿
      ctx.lineCap = 'round';
      ctx.strokeStyle = offTeam.jersey ?? '#f8fafc';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-2.2, -1); ctx.lineTo(-3.4 - stride * 4, 5.5);
      ctx.moveTo(2.2, -1); ctx.lineTo(3.4 + stride * 4, 5.5);
      ctx.stroke();

      // 身體球衣
      ctx.fillStyle = offTeam.accent || '#fde047';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-5.2, -11, 10.4, 10.2, 3.2);
      ctx.fill();
      ctx.stroke();

      // 擺臂
      if (moving) {
        ctx.strokeStyle = offTeam.primary ?? '#1d4ed8';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(-5, -8.5); ctx.lineTo(-8 + stride * 3.4, -4 - stride * 2.2);
        ctx.moveTo(5, -8.5); ctx.lineTo(8 - stride * 3.4, -4 + stride * 2.2);
        ctx.stroke();
      }

      // 打擊頭盔
      ctx.fillStyle = offTeam.primary ?? '#1d4ed8';
      ctx.beginPath();
      ctx.arc(0, -14.5, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-1.5, -16, 3, 1.8);

      // 跑者頭頂狀態標籤（明確區分待命等落地 vs 落地起跑 vs 接殺回壘）
      if (r.statusText) {
        const pillBg = r.state === 'waiting_drop' || r.state === 'watching_fly'
          ? 'rgba(217, 119, 6, 0.94)'
          : r.state === 'retreating' || r.state === 'out'
          ? 'rgba(220, 38, 38, 0.94)'
          : 'rgba(22, 163, 74, 0.95)';
        this.drawFieldPill(ctx, 0, -27, r.statusText, pillBg, '#ffffff');
      }

      ctx.restore();
    });

    // 12. 繪製飛行中的擊球軌跡、陰影與球體（含傳球至 1B / 2B 的傳球尾跡與入套閃光）
    if (b) {
      if (!b.caughtOrLanded && !b.isFoul) {
        const lp = toScreen(b.landX ?? 0, b.landY ?? 0, 0);
        ctx.save();
        ctx.strokeStyle = b.isHomeRun ? '#fde047' : 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, 10 + Math.sin(this.time * 10) * 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (Array.isArray(b.trail) && b.trail.length > 1) {
        ctx.save();
        ctx.beginPath();
        b.trail.forEach((pt, idx) => {
          const sp = toScreen(pt.x, pt.y, pt.z);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.strokeStyle = b.isHomeRun ? '#facc15' : '#38bdf8';
        ctx.lineWidth = b.isHomeRun ? 5 : 3;
        ctx.globalAlpha = 0.72;
        ctx.stroke();
        ctx.restore();
      }

      // 傳球光帶與接球入套閃光
      if (b.throwBall) {
        const tpFrom = toScreen(b.throwBall.fromX, b.throwBall.fromY, 1.5);
        const tpCur = toScreen(b.x ?? b.throwBall.toX, b.y ?? b.throwBall.toY, b.z ?? 1.5);
        ctx.save();
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.75)';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(tpFrom.x, tpFrom.y);
        ctx.lineTo(tpCur.x, tpCur.y);
        ctx.stroke();

        if ((b.throwBall.t ?? 0) >= 0.95) {
          const destP = toScreen(b.throwBall.toX, b.throwBall.toY, 1.2);
          ctx.strokeStyle = '#fef08a';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(destP.x, destP.y, 11 + Math.sin(this.time * 24) * 3, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      const groundP = toScreen(b.x ?? 0, b.y ?? 0, 0);
      const bz = b.z ?? 0;
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.beginPath();
      ctx.ellipse(groundP.x, groundP.y, Math.max(3, 6 - bz * 0.08), Math.max(2, 3.5 - bz * 0.05), 0, 0, Math.PI * 2);
      ctx.fill();

      const ballP = toScreen(b.x ?? 0, b.y ?? 0, bz);
      const r = 5 + Math.min(7, bz * 0.16);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = b.isHomeRun ? '#f59e0b' : '#ffffff';
      ctx.shadowBlur = b.isHomeRun ? 16 : 6;
      ctx.beginPath();
      ctx.arc(ballP.x, ballP.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // 13. 煙火粒子特效
    particles.forEach(pt => {
      const sp = toScreen(pt.x, pt.y, 18);
      ctx.save();
      ctx.globalAlpha = Math.max(0, (pt.life ?? 0) / Math.max(0.01, pt.maxLife ?? 1));
      ctx.fillStyle = pt.color ?? '#fde047';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, pt.size ?? 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  drawDugoutsAndCoachBoxes(ctx, toScreen, scale, awayTeam, homeTeam) {
    ctx.save();
    // 三壘側（客隊）與一壘側（主隊）休息區 Dugouts
    const sides = [
      { sign: -1, color: awayTeam.primary ?? '#1d4ed8', label: awayTeam.code ?? 'AWY' },
      { sign: 1, color: homeTeam.primary ?? '#0f172a', label: homeTeam.code ?? 'HME' }
    ];

    sides.forEach(({ sign, color }) => {
      const p1 = toScreen(sign * 18.5, 4.5);
      const p2 = toScreen(sign * 28.5, 14.5);
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);

      ctx.save();
      ctx.translate(p1.x, p1.y);
      ctx.rotate(ang);
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.fillRect(0, sign > 0 ? 4 : -14, len, 10);
      ctx.strokeRect(0, sign > 0 ? 4 : -14, len, 10);
      ctx.restore();

      // 一／三壘指導區 Coach Box（白線框）
      const coachPt = toScreen(sign * (BASE_COORDS[1].x + 3.2), BASE_COORDS[1].y - 1.5);
      ctx.save();
      ctx.translate(coachPt.x, coachPt.y);
      ctx.rotate(sign * (Math.PI / 4));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1.4;
      const cw = Math.max(4, 1.8 * scale);
      const ch = Math.max(8, 3.8 * scale);
      ctx.strokeRect(-cw / 2, -ch / 2, cw, ch);
      ctx.restore();

      // 準備打擊圈 (On-deck circle)
      const deckPt = toScreen(sign * 11, -3);
      ctx.fillStyle = '#965c34';
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(deckPt.x, deckPt.y, Math.max(3, 1.4 * scale), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }

  // =========================================================================
  // 視角 3：電視輔助判決慢動作重播畫面 (Challenge Replay PiP / Zoom Frame)
  // =========================================================================
  renderChallengeReview(s) {
    const ch = s.challenge;
    if (!ch || !ch.active) return;

    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const dur = Math.max(0.5, ch.duration ?? 3.2);
    const prog = Math.max(0, Math.min(1, (ch.timer ?? 0) / dur));
    // 0.0~0.16 轉場展開；0.16~0.72 慢動作放大推進；0.72~1.0 定格裁決印章
    const zoomAlpha = Math.min(1, prog / 0.14);
    const slowMoT = Math.max(0, Math.min(1, (prog - 0.12) / 0.58));

    ctx.save();

    // 1. 全畫布暗角遮罩
    ctx.fillStyle = `rgba(2, 6, 23, ${0.62 * zoomAlpha})`;
    ctx.fillRect(0, 0, w, h);

    // 2. 重播視窗幾何尺寸（相容桌面與手機窄螢幕，避開頂部 HUD 與底部空間）
    const boxW = Math.min(w - 28, Math.max(300, w * 0.62), 680);
    const boxH = Math.min(h * 0.54, boxW * 0.64, 410);
    const bx = (w - boxW) * 0.5;
    const by = Math.max(76, (h - boxH) * 0.5 + 8);

    // 外框發光與剪裁區
    ctx.save();
    ctx.translate(bx + boxW / 2, by + boxH / 2);
    const popScale = 0.92 + 0.08 * zoomAlpha;
    ctx.scale(popScale, popScale);
    ctx.translate(-(bx + boxW / 2), -(by + boxH / 2));

    ctx.shadowColor = 'rgba(56, 189, 248, 0.35)';
    ctx.shadowBlur = 24;
    ctx.fillStyle = '#070f1f';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 12);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 12);
    ctx.clip();

    // 視角背景格線
    const bgGrad = ctx.createRadialGradient(bx + boxW / 2, by + boxH / 2, 20, bx + boxW / 2, by + boxH / 2, boxW * 0.7);
    bgGrad.addColorStop(0, '#0f203d');
    bgGrad.addColorStop(1, '#040914');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(bx, by, boxW, boxH);

    // 依據爭議類型繪製專屬放大焦點畫面
    const contentTop = by + 34;
    const contentH = boxH - 54;
    if (ch.callType === 'strike_zone' || ch.focusTarget === 'k_zone') {
      this.drawReplayStrikeZone(ctx, bx, contentTop, boxW, contentH, ch, slowMoT);
    } else if (ch.callType === 'base_play' || ch.focusTarget === '1B' || ch.focusTarget === '2B') {
      this.drawReplayBasePlay(ctx, bx, contentTop, boxW, contentH, ch, slowMoT);
    } else {
      this.drawReplayHrFoul(ctx, bx, contentTop, boxW, contentH, ch, slowMoT);
    }

    // 暗角與電視掃描線
    ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
    for (let sy = by; sy < by + boxH; sy += 4) {
      ctx.fillRect(bx, sy, boxW, 1);
    }
    const vig = ctx.createRadialGradient(bx + boxW / 2, by + boxH / 2, boxW * 0.28, bx + boxW / 2, by + boxH / 2, boxW * 0.65);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = vig;
    ctx.fillRect(bx, by, boxW, boxH);

    // 頂部 REC 轉播條
    ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
    ctx.fillRect(bx, by, boxW, 32);

    const recBlink = Math.sin(this.time * 10) > -0.2;
    if (recBlink) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(bx + 18, by + 16, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('SLOW-MO REPLAY', bx + 30, by + 20);

    const camName = ch.focusTarget === 'k_zone'
      ? 'K-ZONE TRACKING CAM'
      : (ch.focusTarget === '1B' || ch.focusTarget === '2B')
        ? `${ch.focusTarget} BAG SUPER-SLO-MO`
        : ch.focusTarget === 'foul_pole'
          ? 'FOUL POLE LINE CAM'
          : 'OUTFIELD WALL CAM';
    ctx.fillStyle = '#38bdf8';
    ctx.textAlign = 'right';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(camName, bx + boxW - 14, by + 20);

    // 底部進度條
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(bx, by + boxH - 18, boxW, 18);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.fillRect(bx + 12, by + boxH - 11, boxW - 24, 4);
    ctx.fillStyle = ch.verdictShown ? (ch.overturned ? '#22c55e' : '#ef4444') : '#facc15';
    ctx.fillRect(bx + 12, by + boxH - 11, (boxW - 24) * prog, 4);

    // 終審印章發光標記（與 HUD 裁決互補）
    if (ch.verdictShown) {
      const stampText = ch.overturned ? 'OVERTURNED' : 'CALL STANDS';
      const stampColor = ch.overturned ? '#22c55e' : '#ef4444';
      const stampBg = ch.overturned ? 'rgba(20, 83, 45, 0.9)' : 'rgba(127, 29, 29, 0.9)';

      ctx.save();
      ctx.translate(bx + boxW - 96, by + boxH - 48);
      ctx.rotate(-0.08);
      ctx.shadowColor = stampColor;
      ctx.shadowBlur = 18;
      ctx.fillStyle = stampBg;
      ctx.strokeStyle = stampColor;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(-72, -18, 144, 34, 6);
      ctx.fill();
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(stampText, 0, 4);
      ctx.restore();
    }

    ctx.restore(); // clip

    // 重播視窗外框高光
    ctx.strokeStyle = ch.verdictShown
      ? (ch.overturned ? '#4ade80' : '#f87171')
      : 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 12);
    ctx.stroke();

    ctx.restore();
    ctx.restore();
  }

  drawReplayStrikeZone(ctx, bx, topY, boxW, boxH, ch, slowMoT) {
    const tel = ch.telemetry ?? {};
    const tx = Number.isFinite(tel.x) ? tel.x : 0;
    const ty = Number.isFinite(tel.y) ? tel.y : 0;
    const isStrikeTrue = Math.abs(tx) <= 1.0 && Math.abs(ty) <= 1.0;

    const zw = Math.min(boxW * 0.34, boxH * 0.56);
    const zh = zw * 1.24;
    const zx = bx + boxW * 0.5 - zw * 0.5;
    const zy = topY + (boxH - zh) * 0.44;
    const zcx = zx + zw * 0.5;
    const zcy = zy + zh * 0.5;

    // 本壘板 3D 透視剖面（底部）
    const plateY = zy + zh + 22;
    ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
    ctx.beginPath();
    ctx.moveTo(zcx - zw * 0.44, plateY - 6);
    ctx.lineTo(zcx + zw * 0.44, plateY - 6);
    ctx.lineTo(zcx + zw * 0.44, plateY + 2);
    ctx.lineTo(zcx, plateY + 12);
    ctx.lineTo(zcx - zw * 0.44, plateY + 2);
    ctx.closePath();
    ctx.fill();

    // 3D 景深後方框（模擬球通過本壘前緣與後緣）
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(zx + 8, zy - 8, zw - 16, zh - 16);

    // K-Zone 標準框 [-1, 1]
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.fillRect(zx, zy, zw, zh);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(zx, zy, zw, zh);

    // 九宮格
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(zx + (zw / 3) * i, zy); ctx.lineTo(zx + (zw / 3) * i, zy + zh);
      ctx.moveTo(zx, zy + (zh / 3) * i); ctx.lineTo(zx + zw, zy + (zh / 3) * i);
      ctx.stroke();
    }

    // 慢動作球心進入剖面座標 (tx, ty)
    const approach = Math.pow(slowMoT, 0.8);
    const ballX = zcx + tx * (zw * 0.5);
    const ballY = zcy + ty * (zh * 0.5);
    const startX = zcx + tx * (zw * 0.18);
    const startY = zy - 16;
    const curX = startX + (ballX - startX) * approach;
    const curY = startY + (ballY - startY) * approach;
    const ballR = 8 + approach * 7;

    // 追蹤軌跡
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.65)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(curX, curY);
    ctx.stroke();

    // 定格準星線與邊緣比對
    if (slowMoT > 0.82) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = isStrikeTrue ? '#4ade80' : '#f87171';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(zx - 18, ballY); ctx.lineTo(zx + zw + 18, ballY);
      ctx.moveTo(ballX, zy - 14); ctx.lineTo(ballX, zy + zh + 14);
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = isStrikeTrue ? '#22c55e' : '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(curX, curY, ballR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 左側數值讀數
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`X: ${tx.toFixed(2)}  Y: ${ty.toFixed(2)}`, bx + 16, topY + 24);
    ctx.fillStyle = isStrikeTrue ? '#4ade80' : '#f87171';
    ctx.fillText(isStrikeTrue ? 'IN ZONE [-1.0, 1.0]' : 'OUTSIDE ZONE', bx + 16, topY + 42);
  }

  drawReplayBasePlay(ctx, bx, topY, boxW, boxH, ch, slowMoT) {
    const tel = ch.telemetry ?? {};
    const baseLabel = ch.focusTarget === '2B' || tel.baseIdx === 2 ? '2B' : '1B';
    const marginSec = Number.isFinite(tel.marginSec) ? tel.marginSec : 0;
    const isSafeTrue = ch.trueCall ? !String(ch.trueCall).toUpperCase().includes('OUT') && ch.trueCall !== 'double_play' && ch.trueCall !== 'groundout' : marginSec < 0;

    // 放大紅土區與白色壘包（置於中央偏下）
    const bagX = bx + boxW * 0.5;
    const bagY = topY + boxH * 0.58;

    // 紅土紋理背景
    const dirt = ctx.createRadialGradient(bagX, bagY, 12, bagX, bagY, boxW * 0.45);
    dirt.addColorStop(0, '#9a5f37');
    dirt.addColorStop(0.7, '#6b3f22');
    dirt.addColorStop(1, 'rgba(30, 20, 12, 0)');
    ctx.fillStyle = dirt;
    ctx.fillRect(bx, topY, boxW, boxH);

    // 壘線
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(bx + 24, bagY + 48);
    ctx.lineTo(bagX + 95, bagY - 36);
    ctx.stroke();

    // 白色立體壘包
    ctx.save();
    ctx.translate(bagX, bagY);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(-26, -12, 52, 28);
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-26, -18, 52, 26, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(baseLabel, 0, 0);
    ctx.restore();

    // 依據 marginSec 決定跑者足尖與傳球進手套抵達時刻對比
    const baseRunnerEnd = Number.isFinite(tel.runnerProg) ? Math.min(1, Math.max(0.7, tel.runnerProg)) : 1;
    const baseThrowEnd = Number.isFinite(tel.throwT) ? Math.min(1, Math.max(0.7, tel.throwT)) : 1;
    const runnerOffset = isSafeTrue ? 0 : Math.min(28, 12 + Math.abs(marginSec) * 90);
    const ballLead = isSafeTrue ? Math.min(34, 14 + Math.abs(marginSec) * 110) : 0;

    // 跑者跨步足尖從左側奔向壘包
    const runnerStartX = bx + 42;
    const runnerTargetX = bagX - 24 - runnerOffset * baseRunnerEnd;
    const rx = runnerStartX + (runnerTargetX - runnerStartX) * slowMoT;
    const ry = bagY + 14;

    // 跑者陰影、鞋釘與褲管
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath();
    ctx.ellipse(rx - 14, ry + 12, 24, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(rx - 44, ry - 48);
    ctx.lineTo(rx - 6, ry + 2);
    ctx.stroke();

    // 釘鞋前緣（高亮紅／黃框標記觸壘判定線）
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.roundRect(rx - 14, ry - 4, 24, 12, 4);
    ctx.fill();
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // 守備員手套與高速來球從右上方進手套
    const gloveX = bagX + 10;
    const gloveY = bagY - 34;
    ctx.fillStyle = '#7c2d12';
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(gloveX, gloveY, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const ballStartX = bx + boxW - 36;
    const ballStartY = topY + 26;
    const ballTargetX = gloveX + ballLead * baseThrowEnd;
    const ballTargetY = gloveY - ballLead * 0.55 * baseThrowEnd;
    const curBallX = ballStartX + (ballTargetX - ballStartX) * slowMoT;
    const curBallY = ballStartY + (ballTargetY - ballStartY) * slowMoT;

    ctx.strokeStyle = 'rgba(253, 224, 71, 0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(ballStartX, ballStartY);
    ctx.lineTo(curBallX, curBallY);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(curBallX, curBallY, 9, 0, Math.PI * 2);
    ctx.fill();

    // 時間差遙測標註
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'left';
    const signStr = marginSec >= 0 ? `+${marginSec.toFixed(3)}s` : `${marginSec.toFixed(3)}s`;
    ctx.fillText(`TIMING DELTA: ${signStr}`, bx + 16, topY + 22);
    ctx.fillStyle = isSafeTrue ? '#4ade80' : '#f87171';
    ctx.fillText(isSafeTrue ? 'FOOT ON BAG BEFORE BALL' : 'BALL IN GLOVE BEFORE FOOT', bx + 16, topY + 40);
  }

  drawReplayHrFoul(ctx, bx, topY, boxW, boxH, ch, slowMoT) {
    const tel = ch.telemetry ?? {};
    const isPole = ch.focusTarget === 'foul_pole';

    if (isPole) {
      // 標竿線慢動作特寫：顯示左/右標竿與球通過內側(FAIR)或外側(FOUL)
      const sprayDeg = Number.isFinite(tel.sprayDeg) ? tel.sprayDeg : 45;
      const isLeftPole = sprayDeg < 0;
      const isFair = Math.abs(sprayDeg) <= 45;
      const degOffset = Math.abs(sprayDeg) - 45; // 負=界內, 正=界外

      const poleX = bx + boxW * 0.5;
      const groundY = topY + boxH - 26;

      // 界內草皮與界外深色看台區分
      ctx.fillStyle = isLeftPole ? 'rgba(21, 128, 61, 0.25)' : 'rgba(15, 23, 42, 0.45)';
      ctx.fillRect(bx, topY, boxW * 0.5, boxH);
      ctx.fillStyle = isLeftPole ? 'rgba(15, 23, 42, 0.45)' : 'rgba(21, 128, 61, 0.25)';
      ctx.fillRect(bx + boxW * 0.5, topY, boxW * 0.5, boxH);

      // 標籤
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#4ade80';
      ctx.fillText('FAIR TERRITORY', isLeftPole ? bx + boxW * 0.75 : bx + boxW * 0.25, topY + 26);
      ctx.fillStyle = '#f87171';
      ctx.fillText('FOUL', isLeftPole ? bx + boxW * 0.25 : bx + boxW * 0.75, topY + 26);

      // 全壘打牆與黃色 3D 標竿
      ctx.fillStyle = '#114232';
      ctx.fillRect(bx, groundY - 14, boxW, 24);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(bx, groundY - 14, boxW, 4);

      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(poleX, groundY - 12);
      ctx.lineTo(poleX, topY + 18);
      ctx.stroke();

      // 球體弧線偏移（依據 degOffset 精準落在標竿左側或右側）
      const sideSign = isLeftPole ? (degOffset > 0 ? -1 : 1) : (degOffset > 0 ? 1 : -1);
      const xShift = sideSign * Math.max(14, Math.min(96, Math.abs(degOffset) * 24));
      const startX = poleX + (isLeftPole ? 65 : -65);
      const startY = groundY + 4;
      const endX = poleX + xShift;
      const endY = topY + boxH * 0.34;

      const curX = startX + (endX - startX) * slowMoT;
      const curY = startY + (endY - startY) * slowMoT - Math.sin(slowMoT * Math.PI) * 34;

      ctx.strokeStyle = isFair ? '#fde047' : '#f87171';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.quadraticCurveTo((startX + endX) * 0.5, endY - 40, curX, curY);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(curX, curY, 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#cbd5e1';
      ctx.textAlign = 'left';
      ctx.fillText(`SPRAY: ${sprayDeg.toFixed(1)}°  (LINE ±45.0°)`, bx + 16, groundY + 14);
    } else {
      // 全壘打牆邊界側面視角：顯示黃線牆頭與球飛越／彈回距離
      const dist = Number.isFinite(tel.distance) ? tel.distance : 105;
      const fenceDist = Number.isFinite(tel.fenceDist) ? tel.fenceDist : 106;
      const cleared = dist >= fenceDist;

      const wallX = bx + boxW * 0.56;
      const groundY = topY + boxH - 28;
      const wallTopY = groundY - 56;

      // 外野草皮與看台底色
      ctx.fillStyle = '#14532d';
      ctx.fillRect(bx, groundY, wallX - bx, 28);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(wallX, groundY - 20, bx + boxW - wallX, 48);

      // 軟墊牆與黃色頂邊
      ctx.fillStyle = '#114232';
      ctx.fillRect(wallX - 6, wallTopY, 14, groundY - wallTopY);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(wallX - 8, wallTopY - 4, 18, 6);

      // 球飛行拋物線
      const deltaM = dist - fenceDist;
      const endX = wallX + Math.max(-75, Math.min(95, deltaM * 14));
      const endY = cleared ? groundY - 12 : groundY - 4;
      const startX = bx + 36;
      const startY = topY + 34;

      const curX = startX + (endX - startX) * slowMoT;
      const arcLift = cleared ? 54 : 38;
      const curY = startY + (endY - startY) * slowMoT - Math.sin(slowMoT * Math.PI) * arcLift;

      ctx.strokeStyle = cleared ? '#fde047' : '#38bdf8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(curX, curY);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(curX, curY, 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#cbd5e1';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`BALL: ${dist.toFixed(1)}m  |  WALL: ${fenceDist.toFixed(1)}m`, bx + 16, topY + 22);
      ctx.fillStyle = cleared ? '#4ade80' : '#f87171';
      ctx.fillText(cleared ? 'CLEARED YELLOW LINE (HR)' : 'SHORT OF YELLOW LINE', bx + 16, topY + 40);
    }
  }

  traceOutfieldPath(ctx, toScreen, extraMeters = 0) {
    const pHome = toScreen(0, -4);
    ctx.beginPath();
    ctx.moveTo(pHome.x, pHome.y);
    for (let deg = -46; deg <= 46; deg += 2) {
      const r = getFenceDistance(Math.max(-45, Math.min(45, deg))) + extraMeters;
      const rad = (deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
  }

  drawFieldPill(ctx, cx, cy, text, bgColor, textColor = '#ffffff') {
    ctx.save();
    ctx.font = 'bold 10.5px "Noto Sans TC", sans-serif';
    const textW = ctx.measureText(text).width;
    const padX = 7;
    const boxW = textW + padX * 2;
    const boxH = 18;
    ctx.fillStyle = bgColor;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  interpolateRunnerPos(progress) {
    const p = Math.max(0, Math.min(4, progress));
    const idx = Math.min(3, Math.floor(p));
    const frac = p - idx;
    const from = BASE_COORDS[idx % 4];
    const to = BASE_COORDS[(idx + 1) % 4];
    return {
      x: from.x + (to.x - from.x) * frac,
      y: from.y + (to.y - from.y) * frac
    };
  }
}
