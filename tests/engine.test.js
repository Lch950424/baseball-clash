import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { BaseballGameEngine, loadCareerStats, saveCareerStats } from '../js/engine.js';

// ===== Mock localStorage for Node.js tests =====
const storageMap = new Map();
globalThis.localStorage = {
  getItem(key) {
    return storageMap.has(key) ? storageMap.get(key) : null;
  },
  setItem(key, value) {
    storageMap.set(key, String(value));
  },
  removeItem(key) {
    storageMap.delete(key);
  },
  clear() {
    storageMap.clear();
  }
};

const STORAGE_KEY = 'grand_slam_clash_career_v1';

function createEngine() {
  storageMap.clear();
  const events = {
    hudUpdates: 0,
    banners: [],
    statcasts: [],
    gameOvers: []
  };
  const engine = new BaseballGameEngine({
    onHudUpdate: () => { events.hudUpdates += 1; },
    onBanner: (b) => { events.banners.push(b); },
    onStatcast: (sc) => { events.statcasts.push(sc); },
    onGameOver: (title, subtitle) => { events.gameOvers.push({ title, subtitle }); }
  });
  return { engine, events };
}

function sum(arr) {
  return arr.reduce((acc, n) => acc + (Number(n) || 0), 0);
}

function assertStateInvariants(engine, { allowThreeOuts = false } = {}) {
  const s = engine.state;
  assert.ok(s, 'engine.state should exist');
  const maxOuts = (allowThreeOuts || s.phase === 'challenge_prompt' || s.phase === 'challenge_review' || s.phase === 'game_over') ? 3 : 2;
  assert.ok(s.outs >= 0 && s.outs <= maxOuts, `outs=${s.outs} out of range [0, ${maxOuts}]`);
  assert.ok(s.balls >= 0 && s.balls <= 3, `balls=${s.balls} out of range [0, 3]`);
  assert.ok(s.strikes >= 0 && s.strikes <= 2, `strikes=${s.strikes} out of range [0, 2]`);
  assert.equal(s.awayScore, sum(s.awayLine), `awayScore (${s.awayScore}) !== sum(awayLine) (${sum(s.awayLine)})`);
  assert.equal(s.homeScore, sum(s.homeLine), `homeScore (${s.homeScore}) !== sum(homeLine) (${sum(s.homeLine)})`);
  assert.equal(s.bases.length, 3, 'bases length must be 3');

  const occupied = s.bases.filter(Boolean);
  for (const name of occupied) {
    assert.equal(typeof name, 'string');
    assert.ok(name.length > 0, 'base runner name must be non-empty');
  }
  assert.equal(new Set(occupied).size, occupied.length, `duplicate runner on bases: ${JSON.stringify(s.bases)}`);
}

function stepUntil(engine, predicate, { dt = 0.05, maxSteps = 20000, label = 'condition' } = {}) {
  let steps = 0;
  while (steps < maxSteps) {
    if (predicate(engine.state)) return steps;
    engine.update(dt);
    steps += 1;
  }
  assert.fail(`Timed out waiting for ${label} after ${maxSteps} steps (phase=${engine.state?.phase}, inning=${engine.state?.inning}, half=${engine.state?.half}, outs=${engine.state?.outs})`);
}

function drivePitchAndTake(engine, dt = 0.05) {
  const s = engine.state;
  if (s.phase === 'windup' || s.phase === 'pitch_resolve' || s.phase === 'inning_switch') {
    stepUntil(engine, (st) => st.phase === 'pitch_flight' || st.phase === 'ready' || st.phase === 'challenge_prompt' || st.phase === 'game_over', { dt, maxSteps: 200, label: 'pitch launch or ready' });
  }
  if (s.phase === 'ready' && engine.canPlayerPitch()) {
    engine.launchPitchFromPlayer('perfect');
  }
  stepUntil(engine, (st) => st.phase !== 'pitch_flight', { dt, maxSteps: 200, label: 'pitch resolution' });
}

function driveForcedHit(engine, spec, dt = 0.05) {
  const s = engine.state;
  engine.setForcedCloseCall(spec);

  if (engine.isPlayerBatting() && !s.isSpectator) {
    // Wait until pitch_flight and align aim directly on the pitch so batter is guaranteed to make contact
    stepUntil(engine, (st) => st.phase === 'pitch_flight' || st.phase === 'windup', { dt, maxSteps: 200, label: 'windup/flight' });
    if (s.phase === 'windup') {
      stepUntil(engine, (st) => st.phase === 'pitch_flight', { dt, maxSteps: 200, label: 'pitch_flight' });
    }
    stepUntil(engine, (st) => st.pitch && st.pitch.progress >= 0.90, { dt: 0.01, maxSteps: 300, label: 'pitch near plate' });
    engine.setAim(s.pitch.curX, s.pitch.curY);
    engine.triggerPlayerSwing(false);
    stepUntil(engine, (st) => st.phase !== 'pitch_flight' && st.phase !== 'ball_in_play', { dt, maxSteps: 500, label: 'ball in play finalize' });
  } else {
    // Bottom half: AI is batting; trigger startBallInPlay cleanly or let player pitch
    // Using startBallInPlay ensures deterministic contact (AI might otherwise take or miss)
    engine.startBallInPlay({
      evKmh: 152,
      launchDeg: 18,
      sprayDeg: 10,
      distance: 95,
      fenceDist: 115,
      isFoul: false,
      isHomeRun: false,
      grade: 'GOOD',
      contactQuality: 0.8
    });
    stepUntil(engine, (st) => st.phase !== 'ball_in_play', { dt, maxSteps: 500, label: 'bottom ball in play finalize' });
  }
}

beforeEach(() => {
  storageMap.clear();
});

// =========================================================================
// 1. Core Baseball Rules & Formats
// =========================================================================
describe('Core baseball rules & game formats', () => {
  it('handles balls, walks, non-forced runners, and bases-loaded RBI walk', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });
    const s = engine.state;

    // Runner on 2B only: walk should NOT advance runner from 2B to 3B
    s.bases = [null, '#99 Runner2', null];
    s.balls = 3;
    engine.registerBall();
    assert.equal(s.balls, 0);
    assert.equal(s.bases[0], '#1 陳傑憲');
    assert.equal(s.bases[1], '#99 Runner2');
    assert.equal(s.bases[2], null);
    assert.equal(s.awayScore, 0);
    assert.equal(s.playerStats.bb, 1);

    // Load bases and walk -> 1 RBI, awayScore & awayLine[0] become 1
    s.bases = ['#2 林立', '#99 Runner2', '#3 張育成'];
    s.balls = 3;
    s.strikes = 2;
    engine.registerBall();
    assert.equal(s.balls, 0);
    assert.equal(s.strikes, 0);
    assert.equal(s.awayScore, 1);
    assert.deepEqual(s.awayLine, [1]);
    assert.equal(s.playerStats.bb, 2);
    assert.equal(s.playerStats.rbi, 1);
    assert.equal(s.bases[0], '#2 林立');
    assert.equal(s.bases[1], '#2 林立');
    assert.equal(s.bases[2], '#99 Runner2');
  });

  it('handles strikeouts (called & swinging), 1B/2B/3B/HR, double plays, and 3-out half-inning switch', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });
    const s = engine.state;

    // 1. Strikeout
    engine.registerStrike(true, 'Swing & miss 1');
    engine.registerStrike(false, 'Called strike 2');
    assert.equal(s.strikes, 2);
    engine.registerStrike(true, 'Strikeout!');
    assert.equal(s.outs, 1);
    assert.equal(s.strikes, 0);
    assert.equal(s.balls, 0);
    assert.equal(s.playerStats.ab, 1);
    assert.equal(s.playerStats.so, 1);

    // 2. Single, Double, Triple, Home Run
    engine.applyBallInPlayCall('SINGLE', { distance: 45 });
    assert.equal(s.awayHits, 1);
    assert.ok(s.bases[0]);

    engine.applyBallInPlayCall('DOUBLE', { distance: 80 });
    assert.equal(s.awayHits, 2);
    assert.ok(s.bases[1]); // batter on 2B
    assert.ok(s.bases[2]); // previous runner on 3B

    engine.applyBallInPlayCall('TRIPLE', { distance: 100 });
    assert.equal(s.awayHits, 3);
    assert.equal(s.awayScore, 2);
    assert.deepEqual(s.awayLine, [2]);
    assert.equal(s.bases[0], null);
    assert.equal(s.bases[1], null);
    assert.ok(s.bases[2]); // batter on 3B

    engine.applyBallInPlayCall('HOME RUN', { distance: 120 });
    assert.equal(s.awayHits, 4);
    assert.equal(s.awayScore, 4); // 2-run HR
    assert.deepEqual(s.awayLine, [4]);
    assert.deepEqual(s.bases, [null, null, null]);
    assert.equal(s.playerStats.hr, 1);
    assert.equal(s.playerStats.rbi, 4);

    // 3. Double Play (outs=1 -> +2 = 3 -> switchHalfInning via commitPostPlayTransition)
    s.bases = ['Runner1', null, null];
    engine.applyBallInPlayCall('DOUBLE_PLAY');
    assert.equal(s.outs, 3);
    assert.equal(s.bases[0], null);
    engine.commitPostPlayTransition();
    assert.equal(s.inning, 1);
    assert.equal(s.half, 'bottom');
    assert.equal(s.outs, 0);
    assert.deepEqual(s.bases, [null, null, null]);
  });

  it('supports 3/5/9-inning completion, extra innings, and walk-off hit / HR', () => {
    // 3-inning normal + extra innings test
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;

      // Advance tied 2-2 through 3rd inning bottom
      s.inning = 3;
      s.half = 'bottom';
      s.awayScore = 2;
      s.homeScore = 2;
      s.awayLine = [1, 1, 0];
      s.homeLine = [0, 2, 0];
      s.outs = 3;
      engine.switchHalfInning({ silent: true });

      // Should enter 4th inning top (extra innings!)
      assert.equal(s.inning, 4);
      assert.equal(s.half, 'top');
      assert.notEqual(s.phase, 'game_over');

      // Away scores 1 in 4th top
      engine.addScore('away', 1);
      s.outs = 3;
      engine.switchHalfInning({ silent: true });
      assert.equal(s.inning, 4);
      assert.equal(s.half, 'bottom');

      // Walk-off 2-run HR by home team in 4th bottom!
      s.bases = ['RunnerOn1B', null, null];
      engine.applyBallInPlayCall('HOME RUN', { distance: 118 });
      engine.commitPostPlayTransition();
      assert.equal(s.phase, 'game_over');
      assert.equal(s.homeScore, 4);
      assert.equal(s.awayScore, 3);
      assertStateInvariants(engine, { allowThreeOuts: true });
    }

    // Walk-off single in 5-inning & 9-inning top-half early end when home leads
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '5', difficulty: 'pro' });
      const s = engine.state;
      s.inning = 5;
      s.half = 'bottom';
      s.awayScore = 3;
      s.homeScore = 3;
      s.awayLine = [1, 0, 2, 0, 0];
      s.homeLine = [0, 3, 0, 0, 0];
      s.bases = [null, null, 'WinningRunner'];
      engine.applyBallInPlayCall('SINGLE', { distance: 50 });
      engine.commitPostPlayTransition();
      assert.equal(s.phase, 'game_over');
      assert.equal(s.homeScore, 4);
      engine.quitMatch();
    }

    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '9', difficulty: 'pro' });
      const s = engine.state;
      s.inning = 9;
      s.half = 'top';
      s.awayScore = 1;
      s.homeScore = 4;
      s.awayLine = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      s.homeLine = [0, 2, 0, 2, 0, 0, 0, 0];
      s.outs = 3;
      engine.switchHalfInning({ silent: true });
      // Home already leads after top of 9th -> game over immediately without bottom 9th
      assert.equal(s.phase, 'game_over');
      assert.equal(s.half, 'top');
      assert.equal(s.inning, 9);
      assert.equal(loadCareerStats().losses, 1);
      engine.quitMatch();
    }
  });

  it('completes 10-pitch Home Run Derby and updates career stats', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: 'hr', difficulty: 'pro' });
    const s = engine.state;

    assert.equal(s.isHRDerby, true);
    assert.equal(s.hrPitchesLeft, 10);
    assert.deepEqual(s.challengesLeft, { away: 0, home: 0 });

    // 4 home runs, 3 misses, 3 swinging strikes = 10 pitches
    for (let i = 0; i < 4; i++) {
      engine.finalizeBallInPlay({ outcome: 'homerun', distance: 120 + i * 3 });
    }
    for (let i = 0; i < 3; i++) {
      engine.finalizeBallInPlay({ outcome: 'derby_miss', distance: 92 });
    }
    for (let i = 0; i < 3; i++) {
      engine.registerStrike(true, 'Miss');
    }

    assert.equal(s.hrPitchesLeft, 0);
    assert.equal(s.hrCount, 4);
    assert.equal(s.hrBestDist, 129);
    assert.equal(s.phase, 'game_over');

    const career = loadCareerStats();
    assert.equal(career.homeRuns, 4);
    assert.equal(career.maxHrDist, 129);
    engine.quitMatch();
  });
});

// =========================================================================
// 2. R1 Fast-Forward Defense Visual Simulation
// =========================================================================
describe('R1 Fast-Forward Defense Visual Simulation', () => {
  it('enforces guard conditions and delegates simulateDefenseHalfInning() alias', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });

    // Cannot trigger in top half
    assert.equal(engine.startDefenseVisualSim(), false);
    assert.equal(engine.simulateDefenseHalfInning(), false);

    // Move to bottom half
    engine.state.outs = 3;
    engine.switchHalfInning({ silent: true });
    assert.equal(engine.state.half, 'bottom');

    // Alias triggers visual sim
    assert.equal(engine.simulateDefenseHalfInning(), true);
    assert.equal(engine.state.sim.active, true);
    assert.equal(engine.state.sim.mode, 'defense_half');
    assert.equal(engine.state.sim.speed, 2);
    assert.equal(engine.canPlayerPitch(), false);
  });

  it('steps through bottom half across 1x/2x/4x speeds with update(0.05) and maintains invariants', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });
    const s = engine.state;
    // Give away a lead so bottom of 1st won't walk-off, and we switch cleanly to 2nd top
    engine.addScore('away', 2);
    s.outs = 3;
    engine.switchHalfInning({ silent: true });

    assert.equal(engine.startDefenseVisualSim(), true);

    // Verify sim pause freezes updates
    engine.toggleSimPause();
    assert.equal(s.sim.paused, true);
    const snapTimer = s.phaseTimer;
    engine.update(0.05);
    assert.equal(s.phaseTimer, snapTimer);
    engine.toggleSimPause();
    assert.equal(s.sim.paused, false);

    const speeds = [1, 2, 4];
    let stepCount = 0;
    while (s.half === 'bottom' && s.phase !== 'game_over' && stepCount < 15000) {
      if (stepCount % 40 === 0) {
        engine.setSimSpeed(speeds[(stepCount / 40) % speeds.length]);
      }
      engine.update(0.05);
      assertStateInvariants(engine);
      stepCount += 1;
    }

    assert.ok(stepCount < 15000, 'defense visual sim must terminate in bounded steps');
    assert.equal(s.inning, 2);
    assert.equal(s.half, 'top');
    assert.equal(s.sim.active, false);
    assert.equal(s.sim.mode, 'none');
    assert.equal(s.outs, 0);
    assert.deepEqual(s.bases, [null, null, null]);
    assert.equal(s.homeScore, sum(s.homeLine));
    assert.ok(s.homeHits >= 0);
    assertStateInvariants(engine);
    engine.quitMatch();
  });

  it('finishSimHalfInning() completes remaining outs without double-counting already-scored runs', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });
    const s = engine.state;

    // Move to 1st bottom, simulate 1 run and 1 out already occurred
    s.outs = 3;
    engine.switchHalfInning({ silent: true });
    s.outs = 1;
    s.homeHits = 2;
    s.bases = ['#17 大谷翔平', null, null];
    engine.addScore('home', 1);
    assert.equal(s.homeScore, 1);
    assert.deepEqual(s.homeLine, [1]);

    engine.startDefenseVisualSim();
    for (let i = 0; i < 15; i++) {
      engine.update(0.05);
    }
    const runsBeforeFinish = s.homeScore;
    assert.equal(runsBeforeFinish, sum(s.homeLine));

    assert.equal(engine.finishSimHalfInning(), true);
    assert.equal(s.sim.active, false);
    assert.equal(s.sim.mode, 'none');
    assert.equal(s.outs, 0);
    assert.equal(s.inning, 2);
    assert.equal(s.half, 'top');
    assert.ok(s.homeScore >= runsBeforeFinish, 'already-scored runs must be preserved');
    assert.equal(s.homeScore, sum(s.homeLine), 'homeScore must equal sum(homeLine) without double-counting');
    assertStateInvariants(engine);
    engine.quitMatch();
  });
});

// =========================================================================
// 3. R1 Full-Game AI Spectator Mode
// =========================================================================
describe('R1 Full-Game AI Spectator Mode', () => {
  for (const innings of ['3', '5', '9']) {
    it(`simulates a complete ${innings}-inning AI spectator game to game_over with zero career/localStorage mutation`, () => {
      const { engine, events } = createEngine();
      // Seed pre-existing career stats to verify zero mutation
      const initialCareer = { wins: 5, losses: 2, homeRuns: 14, maxHrDist: 135, hits: 42 };
      saveCareerStats(initialCareer);
      engine.career = loadCareerStats();

      engine.startMatch({ mode: innings, difficulty: 'pro', spectator: true });
      const s = engine.state;
      assert.equal(s.isSpectator, true);
      assert.equal(s.sim.active, true);
      assert.equal(s.sim.mode, 'spectator');
      assert.equal(engine.canPlayerSwing(), false);
      assert.equal(engine.canPlayerPitch(), false);

      engine.setSimSpeed(4);
      const steps = stepUntil(engine, (st) => st.phase === 'game_over', {
        dt: 0.05,
        maxSteps: 60000,
        label: `${innings}-inning spectator game_over`
      });

      assert.ok(steps > 0);
      assert.equal(s.phase, 'game_over');
      assert.notEqual(s.awayScore, s.homeScore, 'completed baseball game cannot end in a tie');
      assert.equal(s.awayScore, sum(s.awayLine));
      assert.equal(s.homeScore, sum(s.homeLine));
      assert.ok(s.awayLine.length >= Number(innings));
      assertStateInvariants(engine, { allowThreeOuts: true });

      // Verify zero localStorage / career mutation
      assert.deepEqual(engine.career, initialCareer);
      assert.deepEqual(loadCareerStats(), initialCareer);
      assert.equal(storageMap.get(STORAGE_KEY), JSON.stringify(initialCareer));
      assert.ok(events.banners.length > 0);
      engine.quitMatch();
    });
  }

  it('keeps challenge_review timer unscaled even when spectator sim speed is 4x', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro', spectator: true });
    const s = engine.state;
    engine.setSimSpeed(4);

    // Force a borderline strike_zone call disadvantaging away so AI challenges it immediately
    engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'STRIKE', trueCall: 'BALL' });
    stepUntil(engine, (st) => st.phase === 'challenge_review' || st.phase === 'game_over', { dt: 0.05, maxSteps: 500, label: 'spectator challenge_review' });

    if (s.phase === 'challenge_review') {
      const t0 = s.challenge.timer;
      engine.update(0.1);
      // Must advance by unscaled 0.1s, NOT 0.4s
      assert.ok(Math.abs((s.challenge.timer - t0) - 0.1) < 1e-6, `Expected unscaled dt=0.1, got ${s.challenge.timer - t0}`);
    }
    engine.quitMatch();
  });

  it('finishSpectatorGame() completes game from mid-game (and during challenge_review) without mutating career', () => {
    const { engine } = createEngine();
    const initialCareer = { wins: 3, losses: 1, homeRuns: 7, maxHrDist: 122, hits: 19 };
    saveCareerStats(initialCareer);
    engine.career = loadCareerStats();

    engine.startMatch({ mode: '5', difficulty: 'legend', spectator: true });
    for (let i = 0; i < 60; i++) {
      engine.update(0.05);
      if (engine.state.phase === 'game_over') break;
    }

    assert.equal(engine.finishSpectatorGame(), true);
    const s = engine.state;
    assert.equal(s.phase, 'game_over');
    assert.notEqual(s.awayScore, s.homeScore);
    assert.equal(s.awayScore, sum(s.awayLine));
    assert.equal(s.homeScore, sum(s.homeLine));
    assertStateInvariants(engine, { allowThreeOuts: true });
    assert.deepEqual(loadCareerStats(), initialCareer);
    engine.quitMatch();
  });
});

// =========================================================================
// 4. R2 Challenge / TV Replay Review Mechanism
// =========================================================================
describe('R2 Challenge / TV Replay Review', () => {
  it('strike_zone: handles upheld, overturned, accept, 2-out 3rd-strike rollback, and 3-ball bases-loaded walk rollback', () => {
    // A. 2 outs, 2 strikes -> 3rd strike overturned to BALL (outs rolls back 3 -> 2, inning does NOT switch)
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.outs = 2;
      s.balls = 1;
      s.strikes = 2;
      const batterBefore = engine.getCurrentBatterName();

      engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'STRIKE', trueCall: 'BALL' });
      drivePitchAndTake(engine);

      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.challenge.callType, 'strike_zone');
      // Transient 3rd out applied, but half inning MUST NOT switch prematurely
      assert.equal(s.outs, 3);
      assert.equal(s.half, 'top');
      assert.equal(s.inning, 1);

      assert.equal(engine.initiateChallenge(), true);
      assert.equal(s.phase, 'challenge_review');
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'review end' });

      // Rolled back! outs 3 -> 2, strikes stays 2, balls 1 -> 2, same batter, quota preserved
      assert.equal(s.outs, 2);
      assert.equal(s.half, 'top');
      assert.equal(s.strikes, 2);
      assert.equal(s.balls, 2);
      assert.equal(engine.getCurrentBatterName(), batterBefore);
      assert.equal(s.challengesLeft.away, 2);
      assert.equal(s.playerStats.so, 0);
      assertStateInvariants(engine);
      engine.quitMatch();
    }

    // B. 3 balls, bases loaded in bottom half (player pitching) -> 4th ball walk overturned to STRIKE (cancels walk & forced run)
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.outs = 3;
      engine.switchHalfInning({ silent: true });
      assert.equal(s.half, 'bottom');

      s.balls = 3;
      s.strikes = 1;
      s.bases = ['#17 大谷翔平', '#51 鈴木一朗', '#55 村上宗隆'];
      const batterBefore = engine.getCurrentBatterName();

      engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'BALL', trueCall: 'STRIKE' });
      drivePitchAndTake(engine);

      assert.equal(s.phase, 'challenge_prompt');
      // Transient walk applied: homeScore temporarily 1
      assert.equal(s.homeScore, 1);
      assert.deepEqual(s.homeLine, [1]);

      assert.equal(engine.initiateChallenge(), true);
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'walk overturn end' });

      // Walk and forced RBI cancelled!
      assert.equal(s.homeScore, 0);
      assert.deepEqual(s.homeLine, [0]);
      assert.deepEqual(s.bases, ['#17 大谷翔平', '#51 鈴木一朗', '#55 村上宗隆']);
      assert.equal(s.balls, 3);
      assert.equal(s.strikes, 2);
      assert.equal(engine.getCurrentBatterName(), batterBefore);
      assert.equal(s.challengesLeft.away, 2);
      assertStateInvariants(engine);
      engine.quitMatch();
    }

    // C. strike_zone upheld (deducts quota) & acceptChallengePrompt()
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;

      // Upheld
      engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'STRIKE', trueCall: 'STRIKE' });
      drivePitchAndTake(engine);
      assert.equal(s.phase, 'challenge_prompt');
      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'strike upheld end' });
      assert.equal(s.strikes, 1);
      assert.equal(s.challengesLeft.away, 1);

      // Accept prompt
      engine.setForcedCloseCall({ callType: 'strike_zone', initialCall: 'STRIKE', trueCall: 'BALL' });
      drivePitchAndTake(engine);
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(engine.acceptChallengePrompt(), true);
      assert.equal(s.strikes, 2);
      assert.equal(s.challengesLeft.away, 1);
      engine.quitMatch();
    }
  });

  it('hr_foul: handles FOUL<->HOME RUN and DOUBLE<->HOME RUN reversals, upheld, and accept with zero double-counting', () => {
    // A. FOUL -> HOME RUN (top half, runner on 1B)
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.bases = ['#9 Runner1', null, null];

      driveForcedHit(engine, { callType: 'hr_foul', initialCall: 'FOUL', trueCall: 'HOME RUN', focusTarget: 'foul_pole' });
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.challenge.callType, 'hr_foul');
      // Career must NOT be mutated while waiting in challenge_prompt
      assert.equal(loadCareerStats().hits, 0);
      assert.equal(loadCareerStats().homeRuns, 0);
      assert.equal(s.awayScore, 0);
      assert.equal(s.strikes, 1);

      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'foul->HR review' });

      assert.equal(s.awayScore, 2);
      assert.deepEqual(s.awayLine, [2]);
      assert.equal(s.awayHits, 1);
      assert.deepEqual(s.bases, [null, null, null]);
      assert.equal(s.strikes, 0);
      assert.equal(s.playerStats.hits, 1);
      assert.equal(s.playerStats.hr, 1);
      assert.equal(s.playerStats.rbi, 2);
      assert.equal(s.challengesLeft.away, 2);
      assert.equal(loadCareerStats().hits, 1);
      assert.equal(loadCareerStats().homeRuns, 1);
      assert.ok(loadCareerStats().maxHrDist > 90);
      engine.quitMatch();
    }

    // B. HOME RUN -> FOUL (bottom half, player pitching, runners on 1B & 2B)
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.outs = 3;
      engine.switchHalfInning({ silent: true });
      s.bases = ['R1', 'R2', null];

      driveForcedHit(engine, { callType: 'hr_foul', initialCall: 'HOME RUN', trueCall: 'FOUL', focusTarget: 'foul_pole' });
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.homeScore, 3);
      assert.equal(s.homeHits, 1);

      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'HR->foul review' });

      assert.equal(s.homeScore, 0);
      assert.deepEqual(s.homeLine, [0]);
      assert.equal(s.homeHits, 0);
      assert.deepEqual(s.bases, ['R1', 'R2', null]);
      assert.equal(s.strikes, 1);
      assert.equal(s.challengesLeft.away, 2);
      engine.quitMatch();
    }

    // C. DOUBLE -> HOME RUN (top half, runner on 1B): no double counting of hits or career
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.bases = ['R1', null, null];

      driveForcedHit(engine, { callType: 'hr_foul', initialCall: 'DOUBLE', trueCall: 'HOME RUN', focusTarget: 'fence_wall' });
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.awayHits, 1);
      assert.equal(s.awayScore, 0);
      // Pending career delta must NOT be committed until review completes!
      assert.equal(loadCareerStats().hits, 0);

      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'DOUBLE->HR review' });

      assert.equal(s.awayScore, 2);
      assert.equal(s.awayHits, 1, 'must NOT double-count hit on DOUBLE -> HOME RUN');
      assert.equal(s.playerStats.hits, 1);
      assert.equal(s.playerStats.hr, 1);
      assert.equal(s.playerStats.rbi, 2);
      assert.equal(loadCareerStats().hits, 1, 'career.hits must be 1, not 2');
      assert.equal(loadCareerStats().homeRuns, 1);
      engine.quitMatch();
    }

    // D. HOME RUN -> DOUBLE (bottom half, runner on 1B) + Upheld + Accept
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.outs = 3;
      engine.switchHalfInning({ silent: true });
      s.bases = ['R1', null, null];

      driveForcedHit(engine, { callType: 'hr_foul', initialCall: 'HOME RUN', trueCall: 'DOUBLE', focusTarget: 'fence_wall' });
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.homeScore, 2);

      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'HR->DOUBLE review' });

      assert.equal(s.homeScore, 0);
      assert.equal(s.homeHits, 1);
      assert.equal(s.bases[0], null);
      assert.ok(s.bases[1]); // batter on 2B
      assert.equal(s.bases[2], 'R1'); // R1 advanced 2 bases to 3B

      // Upheld HOME RUN -> HOME RUN
      driveForcedHit(engine, { callType: 'hr_foul', initialCall: 'HOME RUN', trueCall: 'HOME RUN', focusTarget: 'fence_wall' });
      assert.equal(s.phase, 'challenge_prompt');
      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'HR upheld' });
      assert.equal(s.challengesLeft.away, 1);
      assert.equal(s.homeScore, 3);

      // Accept prompt on bottom half HR
      driveForcedHit(engine, { callType: 'hr_foul', initialCall: 'HOME RUN', trueCall: 'FOUL', focusTarget: 'foul_pole' });
      assert.equal(s.phase, 'challenge_prompt');
      engine.acceptChallengePrompt();
      assert.equal(s.challengesLeft.away, 1);
      assert.equal(s.homeScore, 4);
      engine.quitMatch();
    }
  });

  it('base_play: handles OUT<->SAFE, double_play -> fielders_choice, upheld, accept, and quota exhaustion', () => {
    // A. double_play overturned to fielders_choice (outs=1, bases loaded)
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;
      s.outs = 1;
      s.bases = ['Runner1', 'Runner2', 'Runner3'];
      const batterName = engine.getCurrentBatterName();

      driveForcedHit(engine, { callType: 'base_play', initialCall: 'DOUBLE_PLAY', trueCall: 'fielders_choice', focusTarget: '2B' });
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.outs, 3);
      assert.equal(s.half, 'top'); // Deferred!

      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'DP->FC review' });

      assert.equal(s.outs, 2);
      assert.equal(s.half, 'top');
      assert.equal(s.awayScore, 1);
      assert.deepEqual(s.awayLine, [1]);
      assert.deepEqual(s.bases, [batterName, null, 'Runner2']);
      assert.equal(s.playerStats.ab, 1);
      assert.equal(s.playerStats.hits, 0, 'fielders_choice must NOT credit a hit');
      assert.equal(s.playerStats.rbi, 1);
      assert.equal(s.challengesLeft.away, 2);
      engine.quitMatch();
    }

    // B. OUT -> SAFE (top half) & SAFE -> OUT (bottom half) & Accept & Quota 0 suppression
    {
      const { engine } = createEngine();
      engine.startMatch({ mode: '3', difficulty: 'pro' });
      const s = engine.state;

      // OUT -> SAFE
      driveForcedHit(engine, { callType: 'base_play', initialCall: 'OUT', trueCall: 'SAFE', focusTarget: '1B' });
      assert.equal(s.phase, 'challenge_prompt');
      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'OUT->SAFE review' });
      assert.equal(s.outs, 0);
      assert.equal(s.awayHits, 1);
      assert.ok(s.bases[0]);
      assert.equal(loadCareerStats().hits, 1);

      // Accept OUT
      driveForcedHit(engine, { callType: 'base_play', initialCall: 'OUT', trueCall: 'SAFE', focusTarget: '1B' });
      assert.equal(s.phase, 'challenge_prompt');
      engine.acceptChallengePrompt();
      assert.equal(s.outs, 1);
      assert.equal(s.challengesLeft.away, 2);

      // Switch to bottom half for SAFE -> OUT
      s.outs = 3;
      engine.switchHalfInning({ silent: true });
      driveForcedHit(engine, { callType: 'base_play', initialCall: 'SINGLE', trueCall: 'OUT', focusTarget: '1B' });
      assert.equal(s.phase, 'challenge_prompt');
      assert.equal(s.homeHits, 1);
      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'SAFE->OUT review' });
      assert.equal(s.outs, 1);
      assert.equal(s.homeHits, 0);
      assert.deepEqual(s.bases, [null, null, null]);

      // Exhaust 2 challenges via upheld calls (2 -> 1 -> 0)
      driveForcedHit(engine, { callType: 'base_play', initialCall: 'SINGLE', trueCall: 'SINGLE', focusTarget: '1B' });
      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'upheld 1' });
      assert.equal(s.challengesLeft.away, 1);

      driveForcedHit(engine, { callType: 'base_play', initialCall: 'SINGLE', trueCall: 'SINGLE', focusTarget: '1B' });
      engine.initiateChallenge();
      stepUntil(engine, (st) => st.phase !== 'challenge_review', { dt: 0.05, maxSteps: 200, label: 'upheld 2' });
      assert.equal(s.challengesLeft.away, 0);

      // With quota === 0, another forced close call must NOT enter challenge_prompt
      driveForcedHit(engine, { callType: 'base_play', initialCall: 'SINGLE', trueCall: 'OUT', focusTarget: '1B' });
      assert.notEqual(s.phase, 'challenge_prompt');
      assert.equal(s.challengesLeft.away, 0);
      engine.quitMatch();
    }
  });
});

describe('Visible Fielder Catch & Hold-Until-Drop Baserunning', () => {
  it('holds base runners on fly balls until drop confirmation, then sprints on safe hit', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });
    const s = engine.state;
    s.bases = ['#10 Runner1', '#20 Runner2', null];

    // Hard line-drive gapper into deep left-center gap (far from both LF & CF) that drops safely
    engine.startBallInPlay({
      evKmh: 165,
      launchDeg: 14,
      sprayDeg: -14,
      distance: 107,
      fenceDist: 117,
      isFoul: false,
      isHomeRun: false,
      grade: 'PERFECT',
      contactQuality: 0.88
    });

    const b = s.battedBall;
    assert.equal(b.isFlyBall, true);
    assert.ok(['single', 'double', 'triple'].includes(b.outcome), `expected safe outfield hit, got ${b.outcome}`);

    // Step halfway through air flight (before ball drops)
    while (b.elapsed < b.hangTime * 0.75) {
      engine.update(0.05);
    }
    assert.equal(b.caughtOrLanded, false);
    assert.equal(b.dropConfirmed, false);

    // Base runners MUST be waiting/holding near their original bases (not running ahead!)
    const baseRunners = s.runners.filter(r => !r.isBatter);
    assert.equal(baseRunners.length, 2);
    for (const r of baseRunners) {
      assert.equal(r.state, 'waiting_drop');
      assert.ok(r.progress <= r.fromBase + 0.16, `runner left base too early: ${r.progress} vs ${r.fromBase}`);
    }

    // Step past landing -> ball drops safely, runners burst to sprinting!
    while (!b.caughtOrLanded) {
      engine.update(0.05);
    }
    assert.equal(b.dropConfirmed, true);
    for (const r of baseRunners) {
      assert.equal(r.state, 'sprinting');
    }

    // Step further to confirm runners actually advance well past their original base
    for (let i = 0; i < 15 && s.phase === 'ball_in_play'; i++) {
      engine.update(0.05);
    }
    assert.ok(baseRunners[0].progress > baseRunners[0].fromBase + 0.5);
    engine.quitMatch();
  });

  it('visually brings fielder to exact catch spot on flyout and retreats holding runners', () => {
    const { engine } = createEngine();
    engine.startMatch({ mode: '3', difficulty: 'pro' });
    const s = engine.state;
    s.bases = ['#10 Runner1', null, null];

    // Routine fly ball directly toward CF (0, 86)
    engine.startBallInPlay({
      evKmh: 145,
      launchDeg: 34,
      sprayDeg: 2,
      distance: 84,
      fenceDist: 123,
      isFoul: false,
      isHomeRun: false,
      grade: 'GOOD',
      contactQuality: 0.65
    });

    const b = s.battedBall;
    assert.equal(b.isFlyBall, true);
    assert.equal(b.outcome, 'flyout');

    // Before catch: runner waits
    while (b.elapsed < b.hangTime * 0.6) {
      engine.update(0.05);
    }
    const baseRunner = s.runners.find(r => !r.isBatter);
    assert.equal(baseRunner.state, 'waiting_drop');

    // Step until catch
    while (!b.caughtOrLanded) {
      engine.update(0.05);
    }
    const chaser = s.fielders[b.chaserIdx];
    assert.equal(chaser.hasBall, true);
    assert.equal(chaser.action, 'caught');
    assert.ok(Math.hypot(chaser.x - b.landX, chaser.y - b.landY) < 0.5);
    assert.equal(baseRunner.state, 'retreating');

    // Step while retreating -> runner returns cleanly to 1B
    for (let i = 0; i < 10 && s.phase === 'ball_in_play'; i++) {
      engine.update(0.05);
    }
    assert.ok(baseRunner.progress <= baseRunner.fromBase + 0.02);
    engine.quitMatch();
  });
});
