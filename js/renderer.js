// 雙視角 HTML5 Canvas 渲染引擎（本壘投打轉播視角 + 全景球場守備視角）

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

    // 預先生成觀眾點陣，提升效能
    this.crowdSeeds = [];
    for (let i = 0; i < 160; i++) {
      this.crowdSeeds.push({
        u: Math.random(),
        v: Math.random(),
        color: ['#f8fafc', '#ef4444', '#38bdf8', '#facc15', '#94a3b8', '#fb923c'][i % 6],
        phase: Math.random() * Math.PI * 2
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
    this.time += dt;
    const ctx = this.ctx;
    ctx.save();

    // 畫面震動效果
    if (state && state.shakeTime > 0) {
      const mag = state.shakePower * (state.shakeTime / 0.25);
      ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
    }

    if (!state) {
      this.renderMenuBackdrop();
    } else if (state.view === 'field') {
      this.renderFieldView(state);
    } else {
      this.renderPlateView(state);
    }

    ctx.restore();
  }

  // ===== 主選單背景（夜間球場大氣舞台） =====
  renderMenuBackdrop() {
    this.renderPlateView({
      awayTeam: { primary: '#1d4ed8', secondary: '#ef4444', jersey: '#f8fafc', code: 'TPE' },
      homeTeam: { primary: '#0f172a', secondary: '#dc2626', jersey: '#f1f5f9', code: 'JPN' },
      half: 'top',
      isHRDerby: false,
      phase: 'ready',
      aim: { x: 0, y: 0 },
      swing: { active: false, timer: 0, duration: 0.25 },
      pitch: null,
      pitchControl: { targetX: 0, targetY: 0, meterActive: false },
      difficulty: { label: 'pro' },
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

    // 1. 夜空漸層
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
    sky.addColorStop(0, '#040914');
    sky.addColorStop(0.55, '#0c1c3b');
    sky.addColorStop(1, '#18345e');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, horizonY + 10);

    // 2. 球場探照燈塔
    this.drawStadiumLights(w, horizonY);

    // 3. 看台與計分大看板
    ctx.fillStyle = '#0d1729';
    ctx.fillRect(0, horizonY - 58, w, 62);

    // 中央大型球場 LED 看板
    const sbW = Math.min(260, w * 0.26);
    const sbH = 44;
    const sbX = w * 0.5 - sbW / 2;
    const sbY = horizonY - 76;
    ctx.fillStyle = '#070e1c';
    ctx.strokeStyle = 'rgba(56,189,248,0.45)';
    ctx.lineWidth = 2;
    ctx.fillRect(sbX, sbY, sbW, sbH);
    ctx.strokeRect(sbX, sbY, sbW, sbH);

    ctx.fillStyle = '#fde047';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(s.demoMode ? 'GRAND SLAM CLASH' : `${s.awayTeam.code}  vs  ${s.homeTeam.code}`, w * 0.5, sbY + 18);
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText('NIGHT STADIUM LIVE', w * 0.5, sbY + 34);

    // 觀眾點陣（微幅律動）
    for (const c of this.crowdSeeds) {
      const cx = c.u * w;
      const cy = horizonY - 48 + c.v * 38 + Math.sin(this.time * 3 + c.phase) * 1.2;
      ctx.fillStyle = c.color;
      ctx.globalAlpha = 0.45;
      ctx.fillRect(cx, cy, 3.2, 3.2);
    }
    ctx.globalAlpha = 1;

    // 4. 全壘打牆（深綠軟墊牆 + 黃色頂線）
    ctx.fillStyle = '#114232';
    ctx.fillRect(0, horizonY - 12, w, 24);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, horizonY - 12, w, 3);

    // 5. 外野與內野草皮（透視條紋）
    const grass = ctx.createLinearGradient(0, horizonY + 10, 0, h);
    grass.addColorStop(0, '#166534');
    grass.addColorStop(0.55, '#15803d');
    grass.addColorStop(1, '#14532d');
    ctx.fillStyle = grass;
    ctx.fillRect(0, horizonY + 10, w, h - horizonY);

    // 放射狀割草條紋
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

    // 本壘紅土區
    const dirtGrad = ctx.createRadialGradient(w * 0.5, h * 0.94, 20, w * 0.5, h * 0.94, w * 0.46);
    dirtGrad.addColorStop(0, '#b47446');
    dirtGrad.addColorStop(0.75, '#965c34');
    dirtGrad.addColorStop(1, 'rgba(150, 92, 52, 0)');
    ctx.fillStyle = dirtGrad;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.92, w * 0.44, h * 0.28, 0, 0, Math.PI * 2);
    ctx.fill();

    // 壘線（從本壘往左外野與右外野延伸）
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
    // 投手板
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(moundX - 14, moundY + 21, 28, 4);

    // 7. 本壘板與打擊區線
    this.drawHomePlateArea(w, h);

    // 8. 繪製投手（帶投球抬腿與出手動畫）
    const pitchingTeam = (s.isHRDerby || s.half === 'top') ? s.homeTeam : s.awayTeam;
    this.drawPitcher(moundX, moundY + 18, pitchingTeam, s);

    // 9. 好球帶框（非 Demo 時顯示）
    const z = this.getStrikeZoneRect();
    if (!s.demoMode) {
      this.drawStrikeZone(z, s);
    }

    // 10. 繪製打者（左側打擊區，右打者造型 + 揮棒弧光）
    const battingTeam = (s.isHRDerby || s.half === 'top') ? s.awayTeam : s.homeTeam;
    this.drawBatter(z.x - z.w * 0.55, z.y + z.h * 0.58, battingTeam, s);

    // 11. 飛行中的棒球（含透視放大、變化尾跡與進壘預告圈）
    if (s.pitch && !s.pitch.resolved) {
      this.drawIncomingPitch(z, s);
    }

    // 12. 繪製準星（打擊時：甜蜜點瞄準環；投球時：投球目標點）
    if (!s.demoMode) {
      if (s.isHRDerby || s.half === 'top') {
        this.drawBattingReticle(z, s);
      } else {
        this.drawPitchTargetReticle(z, s);
      }
    }
  }

  drawStadiumLights(w, horizonY) {
    const ctx = this.ctx;
    const towers = [w * 0.14, w * 0.34, w * 0.66, w * 0.86];
    towers.forEach(tx => {
      // 燈柱
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(tx, horizonY - 50);
      ctx.lineTo(tx, horizonY - 132);
      ctx.stroke();

      // 光暈
      const glow = ctx.createRadialGradient(tx, horizonY - 132, 4, tx, horizonY - 132, 85);
      glow.addColorStop(0, 'rgba(255, 253, 232, 0.92)');
      glow.addColorStop(0.25, 'rgba(186, 230, 253, 0.32)');
      glow.addColorStop(1, 'rgba(186, 230, 253, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(tx, horizonY - 132, 85, 0, Math.PI * 2);
      ctx.fill();

      // 燈板本體
      ctx.fillStyle = '#fefce8';
      ctx.fillRect(tx - 16, horizonY - 140, 32, 13);
    });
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

    // 根據投球階段計算抬腿/揮臂動作
    let armAngle = -0.35;
    let legLift = 0;
    let lean = 0;
    if (s.phase === 'windup' && s.phaseTimer < 0.55) {
      const wProg = 1 - s.phaseTimer / 0.55;
      legLift = Math.sin(wProg * Math.PI) * 14;
      armAngle = -0.5 - wProg * 1.3;
    } else if (s.phase === 'pitch_flight' && s.pitch) {
      const fProg = Math.min(1, s.pitch.progress * 3);
      armAngle = -1.8 + fProg * 3.1;
      lean = fProg * 7;
    }

    // 陰影
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(0, 4, 18, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    // 腿部
    ctx.strokeStyle = team.jersey;
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-5, -24);
    ctx.lineTo(-9, 2);
    ctx.moveTo(5, -24);
    ctx.lineTo(10, 2 - legLift);
    ctx.stroke();

    // 球襪
    ctx.strokeStyle = team.primary;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(-8, -8);
    ctx.lineTo(-9, 2);
    ctx.stroke();

    // 軀幹球衣
    ctx.fillStyle = team.primary;
    ctx.beginPath();
    ctx.roundRect(-13 + lean * 0.2, -52, 26, 30, 8);
    ctx.fill();

    // 球衣胸前條紋
    ctx.fillStyle = team.secondary;
    ctx.fillRect(-13 + lean * 0.2, -40, 26, 5);

    // 投球手臂
    ctx.save();
    ctx.translate(12 + lean * 0.3, -46);
    ctx.rotate(armAngle);
    ctx.strokeStyle = team.jersey;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(18, 8);
    ctx.stroke();
    ctx.restore();

    // 手套手
    ctx.fillStyle = '#7c2d12';
    ctx.beginPath();
    ctx.arc(-15, -36, 7, 0, Math.PI * 2);
    ctx.fill();

    // 頭部與球帽
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath();
    ctx.arc(lean * 0.25, -62, 10, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = team.primary;
    ctx.beginPath();
    ctx.arc(lean * 0.25, -65, 10.5, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(-10 + lean * 0.25, -66, 22, 4);

    ctx.restore();
  }

  drawBatter(x, y, team, s) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);

    // 揮棒旋轉角度
    let batAngle = -2.15; // 準備姿勢（扛在肩上）
    let torsoTwist = 0;
    let swingArcAlpha = 0;

    if (s.swing && s.swing.active) {
      const p = Math.min(1, s.swing.timer / s.swing.duration);
      const ease = 1 - Math.pow(1 - p, 3);
      batAngle = -2.15 + ease * 3.85;
      torsoTwist = Math.sin(p * Math.PI) * 14;
      swingArcAlpha = Math.sin(p * Math.PI) * 0.55;
    } else {
      // 待機輕微呼吸晃動
      batAngle = -2.15 + Math.sin(this.time * 4.2) * 0.08;
    }

    // 陰影
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(0, 118, 36, 12, 0, 0, Math.PI * 2);
    ctx.fill();

    // 半透明背景剪影風格讓打者不擋住好球帶視線
    ctx.globalAlpha = 0.88;

    // 雙腿
    ctx.strokeStyle = team.jersey;
    ctx.lineWidth = 17;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-12, 26);
    ctx.lineTo(-22, 110);
    ctx.moveTo(14, 26);
    ctx.lineTo(24, 110);
    ctx.stroke();

    // 身體
    ctx.fillStyle = team.primary;
    ctx.beginPath();
    ctx.roundRect(-26 + torsoTwist * 0.3, -44, 52, 76, 16);
    ctx.fill();

    // 頭盔
    ctx.fillStyle = team.primary;
    ctx.beginPath();
    ctx.arc(4 + torsoTwist * 0.2, -66, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = team.secondary;
    ctx.fillRect(10 + torsoTwist * 0.2, -68, 18, 6);

    // 揮棒殘影弧光
    if (swingArcAlpha > 0.02) {
      ctx.save();
      ctx.translate(22, -16);
      ctx.strokeStyle = s.swing.isPower
        ? `rgba(249, 115, 22, ${swingArcAlpha})`
        : `rgba(56, 189, 248, ${swingArcAlpha})`;
      ctx.lineWidth = s.swing.isPower ? 26 : 16;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, 108, -1.2, Math.min(1.1, batAngle));
      ctx.stroke();
      ctx.restore();
    }

    // 木棒
    ctx.save();
    ctx.translate(22 + torsoTwist * 0.4, -18);
    ctx.rotate(batAngle);
    const batGrad = ctx.createLinearGradient(0, 0, 122, 0);
    batGrad.addColorStop(0, '#78350f');
    batGrad.addColorStop(0.35, '#d97706');
    batGrad.addColorStop(1, '#fef3c7');
    ctx.strokeStyle = batGrad;
    ctx.lineWidth = 11;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(118, 0);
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

  drawIncomingPitch(z, s) {
    const ctx = this.ctx;
    const p = s.pitch;
    const prog = Math.max(0, Math.min(1.14, p.progress));

    // 1. 進壘點預覽環（依難度調整清晰度，方便判斷變化球落點）
    const tx = z.cx + p.targetX * (z.w / 2);
    const ty = z.cy + p.targetY * (z.h / 2);
    const hintAlpha = s.isHRDerby ? 0.55 : s.difficulty.sweetSpotScale > 1.1 ? 0.48 : s.difficulty.sweetSpotScale > 0.9 ? 0.30 : 0.14;

    if (hintAlpha > 0.05 && prog > 0.15) {
      const shrink = Math.max(12, (1.05 - prog) * 58 + 12);
      ctx.save();
      ctx.strokeStyle = p.type.color;
      ctx.globalAlpha = hintAlpha * Math.min(1, prog * 2);
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(tx, ty, shrink, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. 計算球在畫面上的透視座標（起點在投手手部 -> 終點在好球帶 curX/curY）
    const moundX = this.width * 0.5 + 14;
    const moundY = this.height * 0.46 - 24;
    const targetScreenX = z.cx + p.curX * (z.w / 2);
    const targetScreenY = z.cy + p.curY * (z.h / 2);

    // 使用非線性透視插值讓球在靠近本壘時突然加速變大
    const persp = Math.pow(prog, 1.35);
    const bx = moundX + (targetScreenX - moundX) * persp;
    const by = moundY + (targetScreenY - moundY) * persp - Math.sin(Math.min(1, prog) * Math.PI) * 18;
    const radius = 3.5 + persp * 14.5;

    // 球路殘影
    ctx.save();
    const grad = ctx.createLinearGradient(moundX, moundY, bx, by);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.18)');
    grad.addColorStop(1, p.type.color);
    ctx.strokeStyle = grad;
    ctx.lineWidth = radius * 1.15;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(
      moundX + (bx - moundX) * 0.55,
      moundY + (by - moundY) * 0.55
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

    // 紅色縫線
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

    // 最佳打擊時機閃光環（progress 在 0.86 ~ 1.03）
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

  drawBattingReticle(z, s) {
    const ctx = this.ctx;
    const rx = z.cx + s.aim.x * (z.w / 2);
    const ry = z.cy + s.aim.y * (z.h / 2);
    const isPower = s.swingMode === 'power';
    const scale = s.difficulty.sweetSpotScale || 1;
    const outerR = (isPower ? 26 : 36) * scale;

    ctx.save();
    ctx.translate(rx, ry);

    // 外圈（打擊甜蜜範圍）
    ctx.strokeStyle = isPower ? '#f97316' : '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, outerR * 1.15, outerR * 0.82, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 內部淡色填滿
    ctx.fillStyle = isPower ? 'rgba(249, 115, 22, 0.16)' : 'rgba(56, 189, 248, 0.14)';
    ctx.fill();

    // 中心甜蜜點準星
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  drawPitchTargetReticle(z, s) {
    const ctx = this.ctx;
    const pc = s.pitchControl;
    const tx = z.cx + pc.targetX * (z.w / 2);
    const ty = z.cy + pc.targetY * (z.h / 2);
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

    // 座標轉換：將球場世界座標 (wx 公尺, wy 公尺) 映射至螢幕 (sx, sy)
    // 本壘 (0, 0) 位於畫面下方中央，中外野 (0, 123m) 位於畫面上方
    const scale = Math.min(w / 186, h / 154);
    const originX = w * 0.5;
    const originY = h * 0.87;
    const toScreen = (wx, wy, wz = 0) => ({
      x: originX + wx * scale,
      y: originY - wy * scale - wz * scale * 0.9
    });

    // 1. 夜色看台背景
    const bg = ctx.createRadialGradient(originX, originY - 60 * scale, 20, originX, originY - 60 * scale, Math.max(w, h) * 0.78);
    bg.addColorStop(0, '#0f2544');
    bg.addColorStop(1, '#050b16');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 2. 觀眾席外環
    ctx.save();
    ctx.beginPath();
    const pHome = toScreen(0, -14);
    ctx.moveTo(pHome.x, pHome.y);
    for (let deg = -52; deg <= 52; deg += 4) {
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

    // 5. 全壘打牆與距離標示（330 / 405 / 330）
    ctx.save();
    ctx.beginPath();
    for (let deg = -45; deg <= 45; deg += 2) {
      const r = getFenceDistance(deg);
      const rad = (deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      if (deg === -45) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 4;
    ctx.stroke();

    // 牆上距離標示
    ctx.fillStyle = '#fde047';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    [
      { deg: -42, label: '101m' },
      { deg: 0, label: '123m' },
      { deg: 42, label: '101m' }
    ].forEach(m => {
      const r = getFenceDistance(m.deg) + 7;
      const rad = (m.deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      ctx.fillText(m.label, pt.x, pt.y);
    });
    ctx.restore();

    // 6. 內野紅土區與內野草皮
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

    // 界線（左外野線 & 右外野線）
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 2;
    [-45, 45].forEach(deg => {
      const r = getFenceDistance(deg);
      const rad = (deg * Math.PI) / 180;
      const pt = toScreen(Math.sin(rad) * r, Math.cos(rad) * r);
      ctx.beginPath();
      ctx.moveTo(originX, originY);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    });

    // 投手丘與四個壘包
    ctx.fillStyle = '#a46539';
    ctx.beginPath();
    ctx.arc(moundPt.x, moundPt.y, 3.2 * scale, 0, Math.PI * 2);
    ctx.fill();

    BASE_COORDS.forEach((bc, idx) => {
      const p = toScreen(bc.x, bc.y);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = idx === 0 ? '#ffffff' : '#f8fafc';
      ctx.fillRect(-5, -5, 10, 10);
      ctx.restore();
    });

    // 7. 繪製 9 位守備員
    const defTeam = (s.isHRDerby || s.half === 'top') ? s.homeTeam : s.awayTeam;
    s.fielders.forEach(f => {
      const p = toScreen(f.x, f.y);
      ctx.save();
      ctx.translate(p.x, p.y);

      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(0, 4, 6, 3, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = defTeam.primary;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, -2, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 9.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(f.pos, 0, 14);
      ctx.restore();
    });

    // 8. 繪製奔跑中的跑壘員
    const offTeam = (s.isHRDerby || s.half === 'top') ? s.awayTeam : s.homeTeam;
    s.runners.forEach(r => {
      const pos = this.interpolateRunnerPos(r.progress);
      const p = toScreen(pos.x, pos.y);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.fillStyle = offTeam.accent || '#fde047';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, -3, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });

    // 9. 繪製飛行中的擊球軌跡、陰影與球體
    const b = s.battedBall;
    if (b) {
      // 落點目標圓（未落地前）
      if (!b.caughtOrLanded && !b.isFoul) {
        const lp = toScreen(b.landX, b.landY, 0);
        ctx.save();
        ctx.strokeStyle = b.isHomeRun ? '#fde047' : 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, 10 + Math.sin(this.time * 10) * 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 飛行軌跡光帶
      if (b.trail.length > 1) {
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

      // 地面陰影
      const groundP = toScreen(b.x, b.y, 0);
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.beginPath();
      ctx.ellipse(groundP.x, groundP.y, Math.max(3, 6 - b.z * 0.08), Math.max(2, 3.5 - b.z * 0.05), 0, 0, Math.PI * 2);
      ctx.fill();

      // 球體（高度越大顯得越亮越大）
      const ballP = toScreen(b.x, b.y, b.z);
      const r = 5 + Math.min(7, b.z * 0.16);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = b.isHomeRun ? '#f59e0b' : '#ffffff';
      ctx.shadowBlur = b.isHomeRun ? 16 : 6;
      ctx.beginPath();
      ctx.arc(ballP.x, ballP.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // 10. 煙火粒子特效
    s.particles.forEach(pt => {
      const sp = toScreen(pt.x, pt.y, 18);
      ctx.save();
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, pt.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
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
