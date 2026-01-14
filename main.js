(() => {
  'use strict';

  // ====== helpers
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  // ====== DOM
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const scoreEl = document.getElementById('score');
  const bestEl = document.getElementById('best');
  const hungerFill = document.getElementById('hungerFill');
  const moodEl = document.getElementById('mood');
  const help = document.getElementById('help');
  const startBtn = document.getElementById('startBtn');
  const muteBtn = document.getElementById('muteBtn');

  // ====== assets
  const ASSETS = {
    idle: new Image(),
    happy: new Image(),
    cute: new Image(),
  };
  ASSETS.idle.src = './assets/dog_idle.jpg';
  ASSETS.happy.src = './assets/dog_happy.jpg';
  ASSETS.cute.src = './assets/dog_cute.jpg';

  // Different photos have different mouth positions.
  // Normalized coordinates relative to drawn image rect (0..1).
  const MOUTH = {
    idle:  { x: 0.45, y: 0.50, r: 0.055 },
    happy: { x: 0.49, y: 0.58, r: 0.060 },
    cute:  { x: 0.51, y: 0.56, r: 0.055 },
  };

  // ====== audio (tiny but satisfying)
  let audioOn = true;
  let audioCtx = null;
  function beep(type = 'eat', amount = 1) {
    if (!audioOn) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const t0 = audioCtx.currentTime;
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'triangle';
      const base = type === 'eat' ? 520 : 220;
      o.frequency.setValueAtTime(base, t0);
      o.frequency.exponentialRampToValueAtTime(base * (type === 'eat' ? 1.35 : 0.8), t0 + 0.06);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.12 * amount, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
      o.connect(g);
      g.connect(audioCtx.destination);
      o.start(t0);
      o.stop(t0 + 0.13);
    } catch (_) {}
  }

  // ====== state
  const state = {
    running: false,
    t: 0,
    dt: 0,
    last: 0,
    score: 0,
    best: Number(localStorage.getItem('dog_best') || 0),
    hunger: 0.78,     // 0..1
    mood: 'ごきげん',
    expression: 'idle',
    expressionBlend: 0, // 0..1 into happy
    shake: 0,
    pellets: [],
    particles: [],
    pointer: { x: 0, y: 0, down: false },
    dpi: 1,
  };

  bestEl.textContent = state.best;

  // ====== resizing with high DPI
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.dpi = dpr;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize, { passive: true });

  // ====== input
  function getPos(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left);
    const y = (e.clientY - r.top);
    return { x, y };
  }

  function spawnPellet(x, y) {
    const w = canvas.getBoundingClientRect().width;
    const h = canvas.getBoundingClientRect().height;

    // Spawn from tap point but slightly above for "drop" feel
    const p = {
      x: clamp(x, 30, w - 30),
      y: clamp(y - 40, 20, h - 20),
      vx: (Math.random() - 0.5) * 40,
      vy: 0,
      r: 7 + Math.random() * 2,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 6,
      alive: true,
    };
    state.pellets.push(p);

    // subtle cue
    state.shake = Math.min(1, state.shake + 0.22);
    beep('drop', 0.7);
  }

  function onPointerDown(e) {
    if (!state.running) return;
    const pos = getPos(e);
    state.pointer.down = true;
    state.pointer.x = pos.x; state.pointer.y = pos.y;
    spawnPellet(pos.x, pos.y);
  }
  function onPointerMove(e) {
    const pos = getPos(e);
    state.pointer.x = pos.x; state.pointer.y = pos.y;
  }
  function onPointerUp() {
    state.pointer.down = false;
  }

  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); onPointerDown(e); }, { passive: true });
  canvas.addEventListener('pointermove', onPointerMove, { passive: true });
  canvas.addEventListener('pointerup', onPointerUp, { passive: true });
  canvas.addEventListener('pointercancel', onPointerUp, { passive: true });

  // prevent double-tap zoom on iOS-ish
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });

  // ====== draw utilities
  function drawRoundedRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function coverRect(imgW, imgH, rectW, rectH) {
    const s = Math.max(rectW / imgW, rectH / imgH);
    const w = imgW * s;
    const h = imgH * s;
    const x = (rectW - w) / 2;
    const y = (rectH - h) / 2;
    return { x, y, w, h, s };
  }

  function currentExpression() {
    // when hunger low => cute/pleading, after eating => happy for a moment
    if (state.expressionBlend > 0.55) return 'happy';
    if (state.hunger < 0.35) return 'cute';
    return 'idle';
  }

  function getMouthPoint(expr, imgRect) {
    const m = MOUTH[expr];
    return {
      x: imgRect.x + imgRect.w * m.x,
      y: imgRect.y + imgRect.h * m.y,
      r: imgRect.w * m.r,
    };
  }

  // ====== particles
  function burst(x, y, count = 12) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 80 + Math.random() * 180;
      state.particles.push({
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 60,
        life: 0.45 + Math.random() * 0.35,
        t: 0,
        r: 2 + Math.random() * 2.5,
      });
    }
  }

  // ====== loop
  function step(ts) {
    if (!state.running) return;

    const now = ts / 1000;
    state.dt = clamp(now - state.last, 0, 1/20);
    state.last = now;
    state.t += state.dt;

    // hunger drains slowly; faster if overfed? keep simple
    state.hunger = clamp(state.hunger - state.dt * 0.020, 0, 1);

    // mood / UI
    let mood = 'ごきげん';
    if (state.hunger < 0.25) mood = 'おなかぺこぺこ…';
    else if (state.hunger < 0.45) mood = 'ちょっとおなかすいた';
    else if (state.hunger > 0.85) mood = '満足そう';
    state.mood = mood;
    moodEl.textContent = mood;

    hungerFill.style.width = `${Math.round(state.hunger * 100)}%`;
    const fillHue = state.hunger < 0.3 ? 'drop-shadow(0 0 10px rgba(255,124,154,.45))' :
                    state.hunger < 0.55 ? 'drop-shadow(0 0 10px rgba(255,210,124,.35))' :
                    'drop-shadow(0 0 10px rgba(124,255,178,.30))';
    hungerFill.style.filter = fillHue;

    // expression blend decays
    state.expressionBlend = clamp(state.expressionBlend - state.dt * 1.3, 0, 1);
    state.shake = clamp(state.shake - state.dt * 1.8, 0, 1);

    // physics for pellets
    const w = canvas.getBoundingClientRect().width;
    const h = canvas.getBoundingClientRect().height;

    for (const p of state.pellets) {
      p.vy += 650 * state.dt;      // gravity
      p.vx *= Math.pow(0.995, state.dt * 60);
      p.x += p.vx * state.dt;
      p.y += p.vy * state.dt;
      p.rot += p.vr * state.dt;

      // floor bounce
      if (p.y > h - 26) {
        p.y = h - 26;
        p.vy *= -0.35;
        p.vx *= 0.75;
        if (Math.abs(p.vy) < 60) p.vy = 0;
      }

      // bounds
      if (p.x < 18) { p.x = 18; p.vx *= -0.45; }
      if (p.x > w - 18) { p.x = w - 18; p.vx *= -0.45; }

      // kill if too old/off
      if (p.y > h + 100) p.alive = false;
    }

    // update particles
    for (const pt of state.particles) {
      pt.t += state.dt;
      pt.vy += 900 * state.dt;
      pt.x += pt.vx * state.dt;
      pt.y += pt.vy * state.dt;
      pt.vx *= Math.pow(0.985, state.dt * 60);
      pt.vy *= Math.pow(0.990, state.dt * 60);
    }
    state.particles = state.particles.filter(pt => pt.t < pt.life);

    // collision with mouth
    // determine current expression image rect first (for mouth point)
    const expr = currentExpression();
    const img = ASSETS[expr];
    if (img.complete && img.naturalWidth > 0) {
      const imgRect = coverRect(img.naturalWidth, img.naturalHeight, w, h);
      const mouth = getMouthPoint(expr, imgRect);

      for (const p of state.pellets) {
        if (!p.alive) continue;
        const dx = p.x - mouth.x;
        const dy = p.y - mouth.y;
        const rr = mouth.r + p.r * 1.15;
        if (dx*dx + dy*dy <= rr*rr) {
          // eaten!
          p.alive = false;
          state.score += 1;
          scoreEl.textContent = state.score;

          state.hunger = clamp(state.hunger + 0.11, 0, 1);
          state.expressionBlend = 1; // switch to happy
          state.shake = Math.min(1, state.shake + 0.45);

          burst(mouth.x, mouth.y, 14);
          beep('eat', 1.0);

          if (state.score > state.best) {
            state.best = state.score;
            localStorage.setItem('dog_best', String(state.best));
            bestEl.textContent = state.best;
          }
        }
      }
    }

    // remove dead pellets
    state.pellets = state.pellets.filter(p => p.alive);

    // render
    render();

    requestAnimationFrame(step);
  }

  function render() {
    const w = canvas.getBoundingClientRect().width;
    const h = canvas.getBoundingClientRect().height;

    // subtle camera shake
    const s = state.shake;
    const sx = (Math.random() - 0.5) * 6 * s;
    const sy = (Math.random() - 0.5) * 6 * s;

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.translate(sx, sy);

    // background vignette + stars
    ctx.save();
    const grd = ctx.createRadialGradient(w*0.5, h*0.45, 50, w*0.5, h*0.45, Math.max(w,h)*0.8);
    grd.addColorStop(0, 'rgba(255,255,255,0.06)');
    grd.addColorStop(1, 'rgba(0,0,0,0.40)');
    ctx.fillStyle = grd;
    ctx.fillRect(0,0,w,h);

    // little dust
    ctx.globalAlpha = 0.10;
    for (let i=0;i<40;i++){
      const x = (Math.sin(state.t*0.2 + i)*0.5+0.5) * w;
      const y = (Math.cos(state.t*0.17 + i*1.7)*0.5+0.5) * h;
      ctx.beginPath();
      ctx.arc(x, y, 1.2 + (i%3)*0.35, 0, Math.PI*2);
      ctx.fillStyle = 'white';
      ctx.fill();
    }
    ctx.restore();

    // dog image
    const expr = currentExpression();
    const img = ASSETS[expr];
    if (img.complete && img.naturalWidth > 0) {
      const rect = coverRect(img.naturalWidth, img.naturalHeight, w, h);

      // dreamy depth: draw blurred layer slightly scaled, then sharp
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.filter = 'blur(10px)';
      ctx.drawImage(img, rect.x - 10, rect.y - 10, rect.w + 20, rect.h + 20);
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = 1.0;
      ctx.filter = 'none';
      ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();

      // mouth indicator (debug off)
      // const mouth = getMouthPoint(expr, rect);
      // ctx.strokeStyle='rgba(255,0,0,.5)'; ctx.beginPath(); ctx.arc(mouth.x,mouth.y,mouth.r,0,Math.PI*2); ctx.stroke();
    } else {
      // loading fallback
      ctx.fillStyle = 'rgba(255,255,255,.08)';
      ctx.fillRect(0,0,w,h);
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.font = '700 16px system-ui';
      ctx.fillText('読み込み中…', 18, 28);
    }

    // pellets
    for (const p of state.pellets) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      // kibble look
      ctx.fillStyle = 'rgba(0,0,0,.25)';
      ctx.beginPath();
      ctx.ellipse(1.2, 2.2, p.r*1.05, p.r*0.85, 0, 0, Math.PI*2);
      ctx.fill();

      ctx.fillStyle = '#F3C26A';
      ctx.beginPath();
      ctx.roundRect(-p.r, -p.r, p.r*2, p.r*2, Math.max(3, p.r*0.55));
      ctx.fill();

      ctx.fillStyle = 'rgba(255,255,255,.35)';
      ctx.beginPath();
      ctx.ellipse(-p.r*0.25, -p.r*0.35, p.r*0.45, p.r*0.35, 0, 0, Math.PI*2);
      ctx.fill();
      ctx.restore();
    }

    // particles (sparkles)
    for (const pt of state.particles) {
      const u = pt.t / pt.life;
      const a = 1 - easeOutCubic(u);
      ctx.save();
      ctx.globalAlpha = a * 0.9;
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI*2);
      ctx.fill();
      ctx.restore();
    }

    // bottom soft ground
    ctx.save();
    ctx.globalAlpha = 0.22;
    const g2 = ctx.createLinearGradient(0, h-140, 0, h);
    g2.addColorStop(0, 'rgba(0,0,0,0)');
    g2.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, h-160, w, 160);
    ctx.restore();

    ctx.restore();
  }

  // ====== start / pause
  function start() {
    help.classList.add('hidden');
    state.running = true;
    state.score = 0;
    scoreEl.textContent = '0';
    state.hunger = 0.78;
    state.expressionBlend = 0;
    state.pellets = [];
    state.particles = [];
    state.last = performance.now() / 1000;
    resize();
    requestAnimationFrame(step);
  }

  startBtn.addEventListener('click', () => {
    // iOS requires user gesture to start audio context
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(()=>{});
    start();
  });

  muteBtn.addEventListener('click', () => {
    audioOn = !audioOn;
    muteBtn.textContent = `サウンド: ${audioOn ? 'ON' : 'OFF'}`;
    muteBtn.classList.toggle('ghost', !audioOn);
    if (audioCtx && audioCtx.state === 'suspended' && audioOn) audioCtx.resume().catch(()=>{});
  });

  // ====== preload + init
  function allLoaded() {
    return Object.values(ASSETS).every(img => img.complete && img.naturalWidth > 0);
  }
  function waitAssets() {
    if (allLoaded()) return;
    const check = () => { if (allLoaded()) return; requestAnimationFrame(check); };
    check();
  }
  waitAssets();

  // Canvas roundRect polyfill for some browsers
  if (!CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function(x,y,w,h,r){
      r = Math.min(r, w/2, h/2);
      this.beginPath();
      this.moveTo(x+r, y);
      this.arcTo(x+w, y, x+w, y+h, r);
      this.arcTo(x+w, y+h, x, y+h, r);
      this.arcTo(x, y+h, x, y, r);
      this.arcTo(x, y, x+w, y, r);
      this.closePath();
      return this;
    };
  }

  // subtle hint: if user taps background overlay, start
  help.addEventListener('pointerdown', () => {}, { passive: true });
})();