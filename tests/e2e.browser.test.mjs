import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CAREER_KEY = 'grand_slam_clash_career_v1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.resolve(ROOT_DIR, safeRel);
      if (!fullPath.startsWith(ROOT_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(fullPath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(new Error(`CDP WS error: ${e.message || 'unknown'}`)), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          else entry.resolve(msg.result);
        }
      } else if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of set) fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const text = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime evaluation error';
      throw new Error(text);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch (_) {}
  }
}

async function launchChromeAndConnect(initialUrl) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsc-chrome-'));
  const chromeProc = spawn(CHROME_PATH, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chrome DevTools port. Output: ${buf}`)), 15000);
    const onData = (chunk) => {
      buf += chunk.toString();
      const match = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timer);
        chromeProc.stderr.off('data', onData);
        chromeProc.stdout.off('data', onData);
        resolve(Number(match[1]));
      }
    };
    chromeProc.stderr.on('data', onData);
    chromeProc.stdout.on('data', onData);
    chromeProc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely with code ${code}: ${buf}`));
    });
  });

  const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'No Chrome page target found');

  const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const runtimeErrors = [];
  const consoleErrors = [];
  cdp.on('Runtime.exceptionThrown', (params) => {
    const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || JSON.stringify(params);
    runtimeErrors.push(desc);
  });
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? JSON.stringify(a)).join(' ');
      consoleErrors.push(text);
    }
  });

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false
  });

  const loadPromise = new Promise((resolve) => {
    const handler = () => resolve();
    cdp.on('Page.loadEventFired', handler);
  });
  await cdp.send('Page.navigate', { url: initialUrl });
  await loadPromise;

  const cleanup = async () => {
    cdp.close();
    if (!chromeProc.killed) {
      chromeProc.kill('SIGTERM');
      await new Promise((r) => {
        const t = setTimeout(() => {
          try { chromeProc.kill('SIGKILL'); } catch (_) {}
          r();
        }, 1200);
        chromeProc.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };

  return { cdp, runtimeErrors, consoleErrors, cleanup };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(cdp, fnBody, { timeoutMs = 30000, intervalMs = 80, label = 'condition' } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await cdp.evaluate(`(() => { ${fnBody} })()`);
    if (ok) return ok;
    await sleep(intervalMs);
  }
  const diag = await cdp.evaluate(`(() => {
    const s = window.__GRAND_SLAM__?.engine?.state;
    return s ? { phase: s.phase, inning: s.inning, half: s.half, outs: s.outs, balls: s.balls, strikes: s.strikes, sim: s.sim } : { state: null };
  })()`);
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms (state=${JSON.stringify(diag)})`);
}

async function clickSelector(cdp, selector) {
  const box = await cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { error: 'not_found' };
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) {
      return { error: 'not_visible', w: r.width, h: r.height };
    }
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r2 = el.getBoundingClientRect();
    return { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2, disabled: Boolean(el.disabled) };
  })()`);
  assert.ok(!box.error, `Cannot click ${selector}: ${JSON.stringify(box)}`);
  assert.equal(box.disabled, false, `Button ${selector} is disabled`);

  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
}

async function pressKey(cdp, key, code, windowsVirtualKeyCode) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
}

async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 900
  });
  await cdp.evaluate(`window.dispatchEvent(new Event('resize'));`);
  await sleep(120);
}

async function ensureOnMenu(cdp) {
  const onMenu = await cdp.evaluate(`!document.getElementById('screen-menu').classList.contains('hidden')`);
  if (onMenu) return;
  await quitToMenu(cdp);
}

async function driveToBottomHalf(cdp) {
  const guardStart = Date.now();
  while (Date.now() - guardStart < 45000) {
    const st = await cdp.evaluate(`(() => {
      const s = window.__GRAND_SLAM__.engine.state;
      return s ? { half: s.half, phase: s.phase, outs: s.outs } : null;
    })()`);
    if (!st || st.phase === 'game_over') break;
    if (st.half === 'bottom' && st.phase !== 'inning_switch') break;
    if (st.phase === 'challenge_prompt') {
      await clickSelector(cdp, '#btn-challenge-no');
      continue;
    }
    if (st.phase === 'pitch_flight') {
      await cdp.evaluate(`window.__GRAND_SLAM__.engine.setAim(-1.45, -1.45);`);
      await pressKey(cdp, ' ', 'Space', 32);
      await sleep(120);
    } else {
      await sleep(80);
    }
  }
}

async function hitNextPitchFair(cdp) {
  await waitFor(cdp, `
    const s = window.__GRAND_SLAM__.engine.state;
    return Boolean(s && s.phase === 'pitch_flight' && s.pitch && s.pitch.progress >= 0.90);
  `, { timeoutMs: 12000, intervalMs: 15, label: 'pitch at 0.90 progress' });

  await cdp.evaluate(`(() => {
    const eng = window.__GRAND_SLAM__.engine;
    const p = eng.state.pitch;
    eng.setAim(p.curX, p.curY);
  })()`);
  await pressKey(cdp, ' ', 'Space', 32);
}

async function quitToMenu(cdp) {
  const isModalOpen = await cdp.evaluate(`!document.getElementById('screen-modal').classList.contains('hidden')`);
  if (!isModalOpen) {
    await clickSelector(cdp, '#btn-menu');
    await waitFor(cdp, `return !document.getElementById('screen-modal').classList.contains('hidden');`, { timeoutMs: 5000, label: 'pause modal open' });
  }
  await clickSelector(cdp, '#btn-quit');
  await waitFor(cdp, `return !document.getElementById('screen-menu').classList.contains('hidden');`, { timeoutMs: 5000, label: 'return to menu' });
}

async function auditViewportGeometry(cdp, contextLabel, { allowVerticalScroll = false } = {}) {
  const report = await cdp.evaluate(`(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const scrollW = document.documentElement.scrollWidth;
    const allowVert = ${Boolean(allowVerticalScroll)};

    const isVisible = (el) => {
      if (!el) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const cs = getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cur.classList.contains('hidden')) return false;
        cur = cur.parentElement;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const buttonViolations = [];
    document.querySelectorAll('button').forEach((btn) => {
      if (!isVisible(btn)) return;
      const r = btn.getBoundingClientRect();
      const idOrCls = btn.id ? '#' + btn.id : btn.className;
      if (r.height < 39.5) {
        buttonViolations.push({ el: idOrCls, reason: 'height < 40', height: r.height });
      }
      const horizOut = r.left < -0.5 || r.right > vw + 0.5;
      const vertOut = !allowVert && (r.top < -0.5 || r.bottom > vh + 0.5);
      if (horizOut || vertOut) {
        buttonViolations.push({ el: idOrCls, reason: 'outside_viewport', rect: { l: r.left, t: r.top, r: r.right, b: r.bottom }, vw, vh });
      }
    });

    const panelIds = [
      '#hud-top',
      '#matchup-card',
      '#statcast-badge',
      '#batting-controls',
      '#pitching-controls',
      '#sim-controls',
      '#challenge-prompt'
    ];
    const visiblePanels = [];
    for (const sel of panelIds) {
      const el = document.querySelector(sel);
      if (isVisible(el)) {
        const r = el.getBoundingClientRect();
        visiblePanels.push({ sel, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
    }

    const overlaps = [];
    for (let i = 0; i < visiblePanels.length; i++) {
      for (let j = i + 1; j < visiblePanels.length; j++) {
        const a = visiblePanels[i];
        const b = visiblePanels[j];
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (xOverlap > 1 && yOverlap > 1) {
          overlaps.push({ a: a.sel, b: b.sel, xOverlap, yOverlap, rectA: a, rectB: b });
        }
      }
    }

    return { vw, vh, scrollW, buttonViolations, overlaps, panelCount: visiblePanels.length };
  })()`);

  assert.ok(report.scrollW <= report.vw, `[${contextLabel}] Horizontal overflow: scrollWidth=${report.scrollW} > innerWidth=${report.vw}`);
  assert.deepEqual(report.buttonViolations, [], `[${contextLabel}] Button geometry violations: ${JSON.stringify(report.buttonViolations)}`);
  assert.deepEqual(report.overlaps, [], `[${contextLabel}] Panel bounding-box overlaps: ${JSON.stringify(report.overlaps)}`);
}

describe('Grand Slam Clash E2E Browser Suite (Headless Chrome CDP)', { timeout: 450000 }, () => {
  let server;
  let baseUrl;
  let cdp;
  let runtimeErrors;
  let consoleErrors;
  let cleanupChrome;

  before(async () => {
    const srv = await startStaticServer();
    server = srv.server;
    baseUrl = srv.url;
    const browser = await launchChromeAndConnect(baseUrl);
    cdp = browser.cdp;
    runtimeErrors = browser.runtimeErrors;
    consoleErrors = browser.consoleErrors;
    cleanupChrome = browser.cleanup;
  });

  after(async () => {
    if (cleanupChrome) await cleanupChrome();
    if (server) server.close();
  });

  beforeEach(async () => {
    await setViewport(cdp, 1280, 720);
    await ensureOnMenu(cdp);
  });

  it('1. Regular modes (3/5/9 innings) & 10-pitch HR Derby regression with career persistence', async () => {
    await cdp.evaluate(`localStorage.removeItem(${JSON.stringify(CAREER_KEY)});`);
    await cdp.evaluate(`location.reload();`);
    await waitFor(cdp, `return Boolean(window.__GRAND_SLAM__?.engine);`, { timeoutMs: 10000, label: 'reload ready' });

    // A. 3-inning regular game played/fast-forwarded to final modal
    await clickSelector(cdp, '#opt-play-mode .pill[data-play-mode="manual"]');
    await clickSelector(cdp, '#opt-innings .pill[data-val="3"]');
    await clickSelector(cdp, '#btn-start-game');
    await waitFor(cdp, `return document.getElementById('screen-menu').classList.contains('hidden');`, { timeoutMs: 5000, label: '3-inning start' });

    const matchStart = Date.now();
    let powerEnabled = false;
    while (Date.now() - matchStart < 95000) {
      const modalVisible = await cdp.evaluate(`!document.getElementById('screen-modal').classList.contains('hidden')`);
      if (modalVisible) break;

      const st = await cdp.evaluate(`(() => {
        const s = window.__GRAND_SLAM__.engine.state;
        return s ? {
          phase: s.phase,
          inning: s.inning,
          half: s.half,
          awayScore: s.awayScore,
          homeScore: s.homeScore,
          simActive: Boolean(s.sim?.active),
          swingActive: Boolean(s.swing?.active),
          progress: s.pitch?.progress || 0
        } : null;
      })()`);
      if (!st) break;
      if (st.phase === 'game_over') {
        await sleep(200);
        continue;
      }
      if (st.phase === 'challenge_prompt') {
        await clickSelector(cdp, '#btn-challenge-no');
        continue;
      }
      if (st.half === 'bottom' && !st.simActive && st.phase !== 'inning_switch') {
        await clickSelector(cdp, '#btn-sim-defense');
        await waitFor(cdp, `return !document.getElementById('sim-controls').classList.contains('hidden');`, { timeoutMs: 4000, label: 'sim controls' });
        await clickSelector(cdp, '#btn-sim-finish-half');
        await sleep(120);
        continue;
      }
      if (st.half === 'top' && st.phase === 'pitch_flight' && !st.swingActive) {
        // When tied or trailing (especially in inning 1 or 3+), swing for hits/HRs to avoid 0-0 extra-inning stalemate
        const needRuns = st.awayScore <= st.homeScore;
        if (needRuns) {
          if (!powerEnabled) {
            await clickSelector(cdp, '#btn-power');
            powerEnabled = true;
          }
          if (st.progress >= 0.92) {
            await cdp.evaluate(`(() => {
              const eng = window.__GRAND_SLAM__.engine;
              const p = eng.state.pitch;
              eng.setAim(p.curX, p.curY);
            })()`);
            await pressKey(cdp, ' ', 'Space', 32);
            await sleep(120);
          } else {
            await sleep(20);
          }
        } else {
          await cdp.evaluate(`window.__GRAND_SLAM__.engine.setAim(-1.45, -1.45);`);
          await pressKey(cdp, ' ', 'Space', 32);
          await sleep(120);
        }
        continue;
      }
      await sleep(50);
    }

    await waitFor(cdp, `return !document.getElementById('screen-modal').classList.contains('hidden');`, { timeoutMs: 10000, label: '3-inning final modal' });
    const threeInnSummary = await cdp.evaluate(`(() => {
      const cols = document.querySelectorAll('#linescore-table thead th').length;
      const resumeText = document.getElementById('btn-resume').textContent;
      const career = JSON.parse(localStorage.getItem(${JSON.stringify(CAREER_KEY)}) || '{}');
      return { cols, resumeText, career };
    })()`);
    assert.equal(threeInnSummary.resumeText, '再來一場！');
    assert.ok(threeInnSummary.cols >= 6, `Expected at least 6 columns (team + 3 inn + R + H), got ${threeInnSummary.cols}`);
    assert.equal((threeInnSummary.career.wins || 0) + (threeInnSummary.career.losses || 0), 1);

    await quitToMenu(cdp);

    // B. 10-pitch HR Derby to final modal + career stats persistence
    const careerBeforeDerby = await cdp.evaluate(`localStorage.getItem(${JSON.stringify(CAREER_KEY)});`);
    await clickSelector(cdp, '#opt-innings .pill[data-val="hr"]');
    await clickSelector(cdp, '#btn-start-game');
    await waitFor(cdp, `return document.getElementById('sb-inning-num').textContent === 'HR';`, { timeoutMs: 5000, label: 'HR Derby start' });

    const derbyChallengeHidden = await cdp.evaluate(`document.getElementById('hud-challenges').classList.contains('hidden')`);
    assert.equal(derbyChallengeHidden, true);

    // Switch to Power swing mode for Home Run Derby
    await clickSelector(cdp, '#btn-power');

    const derbyStart = Date.now();
    while (Date.now() - derbyStart < 45000) {
      const modalVisible = await cdp.evaluate(`!document.getElementById('screen-modal').classList.contains('hidden')`);
      if (modalVisible) break;
      const st = await cdp.evaluate(`(() => {
        const s = window.__GRAND_SLAM__.engine.state;
        return s ? { phase: s.phase, progress: s.pitch?.progress || 0, swingActive: Boolean(s.swing?.active) } : null;
      })()`);
      if (st?.phase === 'pitch_flight' && st.progress >= 0.92 && !st.swingActive) {
        await cdp.evaluate(`(() => {
          const eng = window.__GRAND_SLAM__.engine;
          const p = eng.state.pitch;
          eng.setAim(p.curX, p.curY);
        })()`);
        await pressKey(cdp, ' ', 'Space', 32);
        await sleep(120);
      } else {
        await sleep(20);
      }
    }

    await waitFor(cdp, `return !document.getElementById('screen-modal').classList.contains('hidden');`, { timeoutMs: 10000, label: 'HR Derby modal' });
    const derbyResult = await cdp.evaluate(`(() => {
      const title = document.getElementById('modal-title').textContent;
      const rowText = document.querySelector('#linescore-table tbody').textContent;
      const careerAfter = localStorage.getItem(${JSON.stringify(CAREER_KEY)});
      const hrCount = window.__GRAND_SLAM__.engine.state.hrCount;
      return { title, rowText, careerAfter, hrCount };
    })()`);
    assert.equal(derbyResult.title, '全壘打大賽結束！');
    assert.ok(derbyResult.rowText.includes('10 / 10'));
    assert.ok(derbyResult.hrCount >= 1, `Expected at least 1 HR in Power derby, got ${derbyResult.hrCount}`);
    assert.notEqual(derbyResult.careerAfter, careerBeforeDerby, 'HR Derby must persist career stats');

    await quitToMenu(cdp);

    // C. 5-inning and 9-inning startup, linescore headers, and progression
    for (const innings of ['5', '9']) {
      await clickSelector(cdp, `#opt-innings .pill[data-val="${innings}"]`);
      await clickSelector(cdp, '#btn-start-game');
      await waitFor(cdp, `return document.getElementById('screen-menu').classList.contains('hidden');`, { timeoutMs: 5000, label: `${innings}-inn start` });

      await clickSelector(cdp, '#btn-boxscore');
      await waitFor(cdp, `return !document.getElementById('screen-modal').classList.contains('hidden');`, { timeoutMs: 3000, label: `${innings}-inn boxscore` });
      const headerCount = await cdp.evaluate(`document.querySelectorAll('#linescore-table thead th').length`);
      assert.equal(headerCount, Number(innings) + 3, `${innings}-inning linescore must have ${Number(innings) + 3} headers`);
      await clickSelector(cdp, '#btn-close-modal');
      await waitFor(cdp, `return document.getElementById('screen-modal').classList.contains('hidden');`, { timeoutMs: 3000, label: 'close modal' });

      await waitFor(cdp, `return window.__GRAND_SLAM__.engine.state?.phase === 'pitch_flight';`, { timeoutMs: 6000, label: `${innings}-inn pitch flight` });
      if (innings === '5') {
        await driveToBottomHalf(cdp);
        const halfCheck = await cdp.evaluate(`window.__GRAND_SLAM__.engine.state.half`);
        assert.equal(halfCheck, 'bottom');
        await clickSelector(cdp, '#btn-sim-defense');
        await clickSelector(cdp, '#btn-sim-finish-half');
        await waitFor(cdp, `return window.__GRAND_SLAM__.engine.state?.inning === 2 && window.__GRAND_SLAM__.engine.state?.half === 'top';`, { timeoutMs: 5000, label: '5-inn advance to 2nd top' });
      }
      await quitToMenu(cdp);
    }
  });

  it('2. Fast-forward defense visual sim (#btn-sim-defense): speed switching & finish-half', async () => {
    await clickSelector(cdp, '#opt-play-mode .pill[data-play-mode="manual"]');
    await clickSelector(cdp, '#opt-innings .pill[data-val="3"]');
    await clickSelector(cdp, '#btn-start-game');

    await driveToBottomHalf(cdp);
    await waitFor(cdp, `return !document.getElementById('pitching-controls').classList.contains('hidden');`, { timeoutMs: 5000, label: 'pitching controls visible' });

    await clickSelector(cdp, '#btn-sim-defense');
    await waitFor(cdp, `return !document.getElementById('sim-controls').classList.contains('hidden');`, { timeoutMs: 4000, label: 'sim-controls visible' });

    const simState = await cdp.evaluate(`({
      pitchingHidden: document.getElementById('pitching-controls').classList.contains('hidden'),
      badge: document.getElementById('broadcast-status-badge').textContent.trim()
    })`);
    assert.equal(simState.pitchingHidden, true);
    assert.equal(simState.badge, 'SIM 2x');

    for (const spd of ['1', '4', '2']) {
      await clickSelector(cdp, `#sim-controls .sim-speed-btn[data-sim-speed="${spd}"]`);
      const badge = await cdp.evaluate(`document.getElementById('broadcast-status-badge').textContent.trim()`);
      assert.equal(badge, `SIM ${spd}x`);
    }

    await sleep(900);

    await clickSelector(cdp, '#btn-sim-finish-half');
    await waitFor(cdp, `
      const s = window.__GRAND_SLAM__.engine.state;
      return Boolean(s && s.inning === 2 && s.half === 'top' && !s.sim.active);
    `, { timeoutMs: 6000, label: 'advance to 2nd inning top' });

    const hudAfter = await cdp.evaluate(`({
      inning: document.getElementById('sb-inning-num').textContent,
      half: document.getElementById('sb-half').textContent,
      simHidden: document.getElementById('sim-controls').classList.contains('hidden'),
      battingVisible: !document.getElementById('batting-controls').classList.contains('hidden')
    })`);
    assert.equal(hudAfter.inning, '2');
    assert.equal(hudAfter.half, '▲');
    assert.equal(hudAfter.simHidden, true);
    assert.equal(hudAfter.battingVisible, true);

    await quitToMenu(cdp);
  });

  it('3. Full-game AI Spectator Mode at 4x: completes 3-inning game with linescore match & zero career mutation', async () => {
    const careerBefore = await cdp.evaluate(`localStorage.getItem(${JSON.stringify(CAREER_KEY)});`);

    await clickSelector(cdp, '#opt-play-mode .pill[data-play-mode="spectator"]');
    const menuCheck = await cdp.evaluate(`({
      noteVisible: !document.getElementById('play-mode-note').classList.contains('hidden'),
      hrDisabled: document.querySelector('#opt-innings .pill[data-val="hr"]').disabled
    })`);
    assert.equal(menuCheck.noteVisible, true);
    assert.equal(menuCheck.hrDisabled, true);

    await clickSelector(cdp, '#opt-innings .pill[data-val="3"]');
    await clickSelector(cdp, '#btn-start-game');

    await waitFor(cdp, `return !document.getElementById('sim-controls').classList.contains('hidden');`, { timeoutMs: 5000, label: 'spectator sim-controls' });
    const specHud = await cdp.evaluate(`({
      badge: document.getElementById('broadcast-status-badge').textContent.trim(),
      finishGameVisible: !document.getElementById('btn-sim-finish-game').classList.contains('hidden'),
      battingHidden: document.getElementById('batting-controls').classList.contains('hidden'),
      pitchingHidden: document.getElementById('pitching-controls').classList.contains('hidden')
    })`);
    assert.equal(specHud.badge, 'AI SPECTATOR');
    assert.equal(specHud.finishGameVisible, true);
    assert.equal(specHud.battingHidden, true);
    assert.equal(specHud.pitchingHidden, true);

    await clickSelector(cdp, '#sim-controls .sim-speed-btn[data-sim-speed="4"]');

    await waitFor(cdp, `return !document.getElementById('screen-modal').classList.contains('hidden');`, {
      timeoutMs: 95000,
      intervalMs: 250,
      label: '3-inning spectator final modal'
    });

    const specEnd = await cdp.evaluate(`(() => {
      const s = window.__GRAND_SLAM__.engine.state;
      const rows = Array.from(document.querySelectorAll('#linescore-table tbody tr'));
      const parseRowSum = (row) => {
        const tds = Array.from(row.querySelectorAll('td'));
        const rIdx = tds.length - 2;
        let sum = 0;
        for (let i = 1; i < rIdx; i++) {
          const val = parseInt(tds[i].textContent.trim(), 10);
          if (!Number.isNaN(val)) sum += val;
        }
        return { sum, rCell: parseInt(tds[rIdx].textContent.trim(), 10) };
      };
      return {
        phase: s.phase,
        awayScore: s.awayScore,
        homeScore: s.homeScore,
        sbAway: parseInt(document.getElementById('sb-away-score').textContent, 10),
        sbHome: parseInt(document.getElementById('sb-home-score').textContent, 10),
        awayRow: parseRowSum(rows[0]),
        homeRow: parseRowSum(rows[1]),
        careerAfter: localStorage.getItem(${JSON.stringify(CAREER_KEY)})
      };
    })()`);

    assert.equal(specEnd.phase, 'game_over');
    assert.notEqual(specEnd.awayScore, specEnd.homeScore);
    assert.equal(specEnd.awayScore, specEnd.sbAway);
    assert.equal(specEnd.homeScore, specEnd.sbHome);
    assert.equal(specEnd.awayRow.sum, specEnd.awayRow.rCell);
    assert.equal(specEnd.homeRow.sum, specEnd.homeRow.rCell);
    assert.equal(specEnd.awayRow.rCell, specEnd.awayScore);
    assert.equal(specEnd.homeRow.rCell, specEnd.homeScore);
    assert.equal(specEnd.careerAfter, careerBefore, 'Spectator mode must NOT modify localStorage career stats');

    await quitToMenu(cdp);
  });

  it('4. Challenge / TV Replay Review: strike_zone & hr_foul overturn + base_play upheld & HUD sync', async () => {
    await clickSelector(cdp, '#opt-play-mode .pill[data-play-mode="manual"]');
    await clickSelector(cdp, '#opt-innings .pill[data-val="3"]');
    await clickSelector(cdp, '#btn-start-game');

    // A. strike_zone overturn (STRIKE -> BALL)
    await cdp.evaluate(`window.__GRAND_SLAM__.engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'STRIKE', trueCall: 'BALL' });`);
    await waitFor(cdp, `return !document.getElementById('challenge-prompt').classList.contains('hidden');`, { timeoutMs: 10000, label: 'strike_zone challenge prompt' });

    await clickSelector(cdp, '#btn-challenge-yes');
    await waitFor(cdp, `return !document.getElementById('challenge-review-hud').classList.contains('hidden');`, { timeoutMs: 3000, label: 'review hud visible' });
    const reviewBadge = await cdp.evaluate(`document.getElementById('broadcast-status-badge').textContent.trim()`);
    assert.equal(reviewBadge, 'REVIEW');

    await waitFor(cdp, `return !document.getElementById('review-verdict-stamp').classList.contains('hidden');`, { timeoutMs: 5000, label: 'overturned stamp' });
    const stamp1 = await cdp.evaluate(`document.getElementById('review-verdict-stamp').textContent.trim()`);
    assert.equal(stamp1, '改判 OVERTURNED');

    await waitFor(cdp, `return document.getElementById('challenge-review-hud').classList.contains('hidden');`, { timeoutMs: 4000, label: 'review hud closes' });
    const afterStrikeOverturn = await cdp.evaluate(`({
      balls: document.querySelectorAll('#hud-balls i.on').length,
      strikes: document.querySelectorAll('#hud-strikes i.on').length,
      challenges: document.getElementById('hud-challenges').textContent.trim()
    })`);
    assert.equal(afterStrikeOverturn.balls, 1);
    assert.equal(afterStrikeOverturn.strikes, 0);
    assert.equal(afterStrikeOverturn.challenges, '挑戰 2/2');

    // B. hr_foul overturn (FOUL -> HOME RUN)
    await cdp.evaluate(`window.__GRAND_SLAM__.engine.setForcedCloseCall({ callType: 'hr_foul', initialCall: 'FOUL', trueCall: 'HOME RUN', focusTarget: 'foul_pole' });`);
    await hitNextPitchFair(cdp);
    await waitFor(cdp, `return !document.getElementById('challenge-prompt').classList.contains('hidden');`, { timeoutMs: 10000, label: 'hr_foul challenge prompt' });

    await clickSelector(cdp, '#btn-challenge-yes');
    await waitFor(cdp, `return !document.getElementById('review-verdict-stamp').classList.contains('hidden');`, { timeoutMs: 5000, label: 'hr_foul stamp' });
    assert.equal(await cdp.evaluate(`document.getElementById('review-verdict-stamp').textContent.trim()`), '改判 OVERTURNED');
    await waitFor(cdp, `return document.getElementById('challenge-review-hud').classList.contains('hidden');`, { timeoutMs: 4000, label: 'hr_foul review closes' });

    assert.equal(await cdp.evaluate(`document.getElementById('sb-away-score').textContent.trim()`), '1');
    assert.equal(await cdp.evaluate(`document.getElementById('hud-challenges').textContent.trim()`), '挑戰 2/2');

    // C. base_play upheld (OUT -> OUT, deducts quota 2 -> 1)
    await cdp.evaluate(`window.__GRAND_SLAM__.engine.setForcedCloseCall({ callType: 'base_play', initialCall: 'OUT', trueCall: 'OUT', focusTarget: '1B' });`);
    await hitNextPitchFair(cdp);
    await waitFor(cdp, `return !document.getElementById('challenge-prompt').classList.contains('hidden');`, { timeoutMs: 10000, label: 'base_play challenge prompt' });

    await clickSelector(cdp, '#btn-challenge-yes');
    await waitFor(cdp, `return !document.getElementById('review-verdict-stamp').classList.contains('hidden');`, { timeoutMs: 5000, label: 'base_play stamp' });
    assert.equal(await cdp.evaluate(`document.getElementById('review-verdict-stamp').textContent.trim()`), '維持原判 CALL STANDS');
    await waitFor(cdp, `return document.getElementById('challenge-review-hud').classList.contains('hidden');`, { timeoutMs: 4000, label: 'base_play review closes' });

    assert.equal(await cdp.evaluate(`document.querySelectorAll('#hud-outs i.on').length`), 1);
    assert.equal(await cdp.evaluate(`document.getElementById('hud-challenges').textContent.trim()`), '挑戰 1/2');

    await quitToMenu(cdp);
  });

  it('5. Desktop (1280x720) & Mobile (390x844, 375x667) responsive geometry & zero-overlap audit', async () => {
    const viewports = [
      { name: 'desktop-1280x720', w: 1280, h: 720 },
      { name: 'mobile-390x844', w: 390, h: 844 },
      { name: 'mobile-375x667', w: 375, h: 667 }
    ];

    for (const vp of viewports) {
      await setViewport(cdp, vp.w, vp.h);
      // Menu uses overflow-y: auto scrollable overlay on very short 667px mobile viewport; in-game HUDs must fit strictly within viewport
      await auditViewportGeometry(cdp, `${vp.name}:menu`, { allowVerticalScroll: vp.h < 700 });

      await clickSelector(cdp, '#opt-play-mode .pill[data-play-mode="manual"]');
      await clickSelector(cdp, '#opt-innings .pill[data-val="3"]');
      await clickSelector(cdp, '#btn-start-game');
      await waitFor(cdp, `return !document.getElementById('batting-controls').classList.contains('hidden');`, { timeoutMs: 5000, label: `${vp.name} batting` });
      // Also trigger Statcast badge once to verify zero overlap among #hud-top, #matchup-card, #statcast-badge, and #batting-controls
      await cdp.evaluate(`window.__GRAND_SLAM__.engine.cb.onStatcast?.({ evKmh: 162, launchDeg: 26, distance: 124, grade: 'PERFECT', isFoul: false, isHomeRun: true });`);
      await waitFor(cdp, `return !document.getElementById('statcast-badge').classList.contains('hidden');`, { timeoutMs: 3000, label: `${vp.name} statcast` });
      await auditViewportGeometry(cdp, `${vp.name}:batting+statcast`);

      await cdp.evaluate(`window.__GRAND_SLAM__.engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'STRIKE', trueCall: 'BALL' });`);
      await waitFor(cdp, `return !document.getElementById('challenge-prompt').classList.contains('hidden');`, { timeoutMs: 10000, label: `${vp.name} challenge prompt` });
      await auditViewportGeometry(cdp, `${vp.name}:challenge_prompt`);
      await clickSelector(cdp, '#btn-challenge-no');

      await driveToBottomHalf(cdp);
      await waitFor(cdp, `return !document.getElementById('pitching-controls').classList.contains('hidden');`, { timeoutMs: 5000, label: `${vp.name} pitching` });
      await auditViewportGeometry(cdp, `${vp.name}:pitching`);

      await clickSelector(cdp, '#btn-sim-defense');
      await waitFor(cdp, `return !document.getElementById('sim-controls').classList.contains('hidden');`, { timeoutMs: 5000, label: `${vp.name} sim-controls` });
      await auditViewportGeometry(cdp, `${vp.name}:sim-controls`);

      await quitToMenu(cdp);
    }

    await setViewport(cdp, 1280, 720);
  });

  it('6. Zero uncaught runtime exceptions or console.error messages across entire session', () => {
    assert.deepEqual(runtimeErrors, [], `Uncaught runtime exceptions detected: ${JSON.stringify(runtimeErrors)}`);
    assert.deepEqual(consoleErrors, [], `Console errors detected: ${JSON.stringify(consoleErrors)}`);
  });
});
