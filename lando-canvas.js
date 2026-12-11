/* ==========================================================================
   Lando Norris 1:1 Hero Ribbon-Slice Engine & Topographic Contour Canvas
   1. Zero-allocation Fullscreen Topographic Contour Canvas (#topo-bg)
   2. High-FPS Delta-Time Hero Canvas (#hero-reveal-canvas):
      - Autonomous fake demo cursor with smooth mouse/touch takeover
      - Multi-band stacked curved blade slices revealing hero-engineer.png
      - Hardware-accelerated ctx.clip() masking (zero offscreen canvas blits)
   ========================================================================== */

(function () {
  'use strict';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pointer = { x: -9999, y: -9999, active: false };

  window.addEventListener('pointermove', (e) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
  }, { passive: true });

  function smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function buildContourGrid(field, cols, rows, time, smoothMx, smoothMy, pointerActive) {
    for (let j = 0; j <= rows; j++) {
      const ny = j / rows;
      const rowOffset = j * (cols + 1);
      for (let i = 0; i <= cols; i++) {
        const nx = i / cols;
        const dx = nx - smoothMx;
        const dy = ny - smoothMy;
        const distSq = dx * dx + dy * dy;
        const ripple = pointerActive ? Math.exp(-distSq * 10.0) * 0.22 : 0;
        const v1 = Math.sin(nx * 2.25 + time * 0.11) * Math.cos(ny * 1.95 - time * 0.09);
        const v2 = Math.sin((nx * 1.35 - ny * 1.55) * 1.8 + time * 0.07) * 0.65;
        const v3 = Math.cos(nx * 2.95 + ny * 2.35 - time * 0.06) * 0.30;
        field[rowOffset + i] = v1 + v2 + v3 + ripple;
      }
    }
  }

  function strokeContours(ctx, field, cols, rows, width, height, levels, strokeStyle, lineWidth) {
    const cellW = width / cols;
    const cellH = height / rows;

    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();

    let tx = 0, ty = 0;
    let rx = 0, ry = 0;
    let bx = 0, by = 0;
    let lx = 0, ly = 0;
    let denom = 0, t = 0;

    for (let li = 0; li < levels.length; li++) {
      const level = levels[li];
      for (let j = 0; j < rows; j++) {
        const y0 = j * cellH;
        const y1 = (j + 1) * cellH;
        const row0 = j * (cols + 1);
        const row1 = (j + 1) * (cols + 1);

        for (let i = 0; i < cols; i++) {
          const v0 = field[row0 + i];
          const v1 = field[row0 + i + 1];
          const v2 = field[row1 + i + 1];
          const v3 = field[row1 + i];

          let state = 0;
          if (v0 >= level) state |= 8;
          if (v1 >= level) state |= 4;
          if (v2 >= level) state |= 2;
          if (v3 >= level) state |= 1;
          if (state === 0 || state === 15) continue;

          const x0 = i * cellW;
          const x1 = (i + 1) * cellW;

          if (state & 8 || state & 4) {
            denom = v1 - v0;
            t = Math.abs(denom) < 1e-5 ? 0.5 : (level - v0) / denom;
            tx = x0 + cellW * t;
            ty = y0;
          }
          if (state & 4 || state & 2) {
            denom = v2 - v1;
            t = Math.abs(denom) < 1e-5 ? 0.5 : (level - v1) / denom;
            rx = x1;
            ry = y0 + cellH * t;
          }
          if (state & 1 || state & 2) {
            denom = v2 - v3;
            t = Math.abs(denom) < 1e-5 ? 0.5 : (level - v3) / denom;
            bx = x0 + cellW * t;
            by = y1;
          }
          if (state & 8 || state & 1) {
            denom = v3 - v0;
            t = Math.abs(denom) < 1e-5 ? 0.5 : (level - v0) / denom;
            lx = x0;
            ly = y0 + cellH * t;
          }

          switch (state) {
            case 1: case 14: ctx.moveTo(lx, ly); ctx.lineTo(bx, by); break;
            case 2: case 13: ctx.moveTo(bx, by); ctx.lineTo(rx, ry); break;
            case 3: case 12: ctx.moveTo(lx, ly); ctx.lineTo(rx, ry); break;
            case 4: case 11: ctx.moveTo(tx, ty); ctx.lineTo(rx, ry); break;
            case 5:
              ctx.moveTo(lx, ly); ctx.lineTo(tx, ty);
              ctx.moveTo(bx, by); ctx.lineTo(rx, ry); break;
            case 6: case 9: ctx.moveTo(tx, ty); ctx.lineTo(bx, by); break;
            case 7: case 8: ctx.moveTo(lx, ly); ctx.lineTo(tx, ty); break;
            case 10:
              ctx.moveTo(tx, ty); ctx.lineTo(rx, ry);
              ctx.moveTo(lx, ly); ctx.lineTo(bx, by); break;
          }
        }
      }
    }
    ctx.stroke();
  }

  /* ------------------------------------------------------------------------
     1. Fullscreen Topographic Contour Canvas (#topo-bg) for Lower Sections
     ------------------------------------------------------------------------ */
  function initTopoBackground() {
    const canvas = document.getElementById('topo-bg');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isMobTopo = window.innerWidth < 992 || window.matchMedia('(pointer: coarse)').matches;
    let width = 0;
    let height = 0;
    let cols = 40;
    let rows = 24;
    let field = new Float32Array((cols + 1) * (rows + 1));
    let currentDarkFactor = 0;
    let smoothMx = 0.5;
    let smoothMy = 0.5;
    let time = 0;
    let lastNow = performance.now();
    let lastDrawAt = 0;
    const levels = [-1.15, -0.72, -0.28, 0.16, 0.6, 1.04];

    function resize() {
      const dpr = isMobTopo ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = isMobTopo ? Math.max(16, Math.round(width / 64)) : Math.max(26, Math.round(width / 42));
      rows = isMobTopo ? Math.max(14, Math.round(height / 64)) : Math.max(16, Math.round(height / 42));
      field = new Float32Array((cols + 1) * (rows + 1));
    }

    resize();
    window.addEventListener('resize', resize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', resize);
    }

    const resetTopoClock = () => {
      if (document.visibilityState === 'visible') lastNow = performance.now();
    };
    document.addEventListener('visibilitychange', resetTopoClock);
    window.addEventListener('pageshow', () => { lastNow = performance.now(); });

    function render() {
      const wallNow = performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (wallNow - lastNow) / 1000));
      lastNow = wallNow;

      const heroCoversScreen = window.scrollY < window.innerHeight * 0.72;
      const minIntervalMs = isMobTopo ? 66 : 16;

      if (document.visibilityState === 'visible' && !heroCoversScreen && wallNow - lastDrawAt >= minIntervalMs) {
        const frameDt = lastDrawAt > 0 ? Math.min(0.15, (wallNow - lastDrawAt) / 1000) : dt;
        lastDrawAt = wallNow;

        const targetDark = document.documentElement.dataset.topoTheme === 'dark' ? 1 : 0;
        const themeEase = 1 - Math.exp(-5.0 * frameDt);
        currentDarkFactor += (targetDark - currentDarkFactor) * themeEase;

        if (pointer.active) {
          const pEase = 1 - Math.exp(-5.0 * frameDt);
          smoothMx += (pointer.x / Math.max(width, 1) - smoothMx) * pEase;
          smoothMy += (pointer.y / Math.max(height, 1) - smoothMy) * pEase;
        }

        ctx.clearRect(0, 0, width, height);
        buildContourGrid(field, cols, rows, time, smoothMx, smoothMy, pointer.active);

        const r = Math.round(27 + (244 - 27) * currentDarkFactor);
        const g = Math.round(30 + (245 - 30) * currentDarkFactor);
        const b = Math.round(22 + (239 - 22) * currentDarkFactor);
        const a = 0.115 - 0.025 * currentDarkFactor;

        strokeContours(ctx, field, cols, rows, width, height, levels, `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`, 1.15);
      }

      if (!reducedMotion) {
        time += dt * 0.65;
        requestAnimationFrame(render);
      }
    }

    requestAnimationFrame(render);
  }

  /* ------------------------------------------------------------------------
     Shared Hero Sweep Choreography & Spring-Damper Controller (WebGL + 2D)
     ------------------------------------------------------------------------ */
  function getMobilePortH(vw, vh, imgAspect) {
    const aspect = imgAspect || (4 / 3);
    const widthCappedH = (vw * 1.62) / aspect;
    return Math.max(0.60, Math.min(0.67, widthCappedH / Math.max(vh, 1)));
  }

  function getChoreoPos(idx, u, vw, vh) {
    const isMob = vw < 768;
    const portPx = isMob ? getMobilePortH(vw, vh, 4 / 3) * vh : vh;
    const refH = portPx;
    const eyesY = isMob ? (vh - portPx * 0.56) : (vh * 0.42);
    const collarY = isMob ? (vh - portPx * 0.27) : (vh * 0.61);
    const span = isMob ? 0.54 : 0.56;

    if (idx === 0) {
      // 3-Band Visor Serpentine: edge-to-edge wind-tunnel passes across brow, goggles, and cheek
      const topOff = isMob ? 0.095 : 0.13;
      const spanV = isMob ? 0.210 : 0.30;
      const waveV = isMob ? 0.014 : 0.016;
      return {
        x: vw * (0.50 - span * Math.cos(u * Math.PI * 3.0)),
        y: (eyesY - refH * topOff) + u * (refH * spanV) + Math.sin(u * Math.PI * 3.0) * (refH * waveV)
      };
    }
    if (idx === 1) {
      // 2-Band Folded Goggle-to-Collar S-Flow
      return {
        x: vw * (0.50 + span * Math.cos(u * Math.PI * 2.0)),
        y: (eyesY - refH * 0.03) + u * (collarY - eyesY + refH * 0.04) + Math.sin(u * Math.PI * 2.0) * (refH * 0.022)
      };
    }
    // idx === 2: Aerodynamic Crossing Wave across goggles & lower face
    return {
      x: vw * (0.50 - span * Math.cos(u * Math.PI * 2.5)),
      y: (eyesY - refH * 0.05) + u * (collarY - eyesY + refH * 0.02) + Math.sin(u * Math.PI * 2.5) * (refH * 0.020)
    };
  }

  function createHeroSweepController(canvas, getSize) {
    let mode = 'auto';
    let heroLocked = false;
    let lastUserMoveAt = 0;
    let isTouchUser = false;
    let cycleT = 0.0;
    let cycleIdx = 0;
    let strokeNew = true;

    const initSize = getSize();
    const p0 = getChoreoPos(0, 0, initSize.vw, initSize.vh);
    let headX = p0.x;
    let headY = p0.y;
    let prevHeadX = p0.x;
    let prevHeadY = p0.y;
    let velX = 0;
    let velY = 0;
    let prevVelX = 0;
    let prevVelY = 0;
    let targetX = p0.x;
    let targetY = p0.y;
    let smoothPx = 0;
    let smoothPy = 0;
    let targetPx = 0;
    let targetPy = 0;
    let brushRadiusPx = initSize.vw < 768 ? 24 : 58;

    function snapHead(pt) {
      headX = pt.x;
      headY = pt.y;
      prevHeadX = pt.x;
      prevHeadY = pt.y;
      targetX = pt.x;
      targetY = pt.y;
      velX = 0;
      velY = 0;
      prevVelX = 0;
      prevVelY = 0;
      strokeNew = true;
    }

    window.toggleHeroLock = function () {
      heroLocked = !heroLocked;
      if (heroLocked) {
        mode = 'locked';
      } else {
        mode = 'auto';
        cycleT = 0;
        strokeNew = true;
      }
      return heroLocked;
    };

    window.triggerHeroIntroSweep = function () {
      if (heroLocked) return;
      const { vw, vh } = getSize();
      mode = 'auto';
      cycleIdx = 0;
      cycleT = 0.0;
      snapHead(getChoreoPos(0, 0, vw, vh));
    };

    function activateUserTarget(clientX, clientY, fromTouch) {
      if (heroLocked) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;

      const { vw, vh } = getSize();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || x > vw || y < 0 || y > vh) return;

      lastUserMoveAt = performance.now();
      isTouchUser = !!fromTouch;
      targetPx = ((x / vw) - 0.5) * -14;
      targetPy = ((y / vh) - 0.5) * -8;

      if (mode !== 'user') {
        snapHead({ x, y });
        mode = 'user';
      } else {
        targetX = x;
        targetY = y;
      }
    }

    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch') {
        activateUserTarget(e.clientX, e.clientY, false);
      }
    }, { passive: true });

    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') {
        activateUserTarget(e.clientX, e.clientY, false);
      }
    }, { passive: true });

    let touchStartX = 0;
    let touchStartY = 0;
    let touchDraggingHero = false;

    canvas.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length > 0) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchDraggingHero = false;
      }
    }, { passive: true });

    canvas.addEventListener('touchmove', (e) => {
      if (!e.touches || e.touches.length === 0) return;
      const tx = e.touches[0].clientX;
      const ty = e.touches[0].clientY;
      if (!touchDraggingHero) {
        const dx = tx - touchStartX;
        const dy = ty - touchStartY;
        if (Math.hypot(dx, dy) > 10 && Math.abs(dx) >= Math.abs(dy) * 0.75) {
          touchDraggingHero = true;
        }
      }
      if (touchDraggingHero) {
        activateUserTarget(tx, ty, true);
      }
    }, { passive: true });

    canvas.addEventListener('touchend', () => {
      if (touchDraggingHero) {
        lastUserMoveAt = performance.now();
        isTouchUser = true;
      }
      touchDraggingHero = false;
    }, { passive: true });

    canvas.addEventListener('pointerleave', () => {
      targetPx = 0;
      targetPy = 0;
    });

    function stepSpring(stiffness, damping, dt) {
      prevHeadX = headX;
      prevHeadY = headY;
      prevVelX = velX;
      prevVelY = velY;

      const subSteps = 2;
      const h = dt / subSteps;
      for (let s = 0; s < subSteps; s++) {
        const ax = (targetX - headX) * stiffness - velX * damping;
        const ay = (targetY - headY) * stiffness - velY * damping;
        velX += ax * h;
        velY += ay * h;
        headX += velX * h;
        headY += velY * h;
      }
    }

    return {
      step(wallNow, dt, sp, onScreen) {
        const { vw, vh } = getSize();
        const isMob = vw < 768;
        const cycleDur = reducedMotion ? 2.85 : 2.65;
        const sweepDur = reducedMotion ? 1.55 : 1.40;
        const idleTimeoutMs = isTouchUser ? 1100 : 2800;
        let brushStrength = 0.0;
        const freshStroke = strokeNew;
        strokeNew = false;

        if (onScreen) {
          if (mode === 'user' && !heroLocked && wallNow - lastUserMoveAt > idleTimeoutMs) {
            mode = 'auto';
            isTouchUser = false;
            cycleIdx = (cycleIdx + 1) % 3;
            cycleT = 0.0;
            snapHead(getChoreoPos(cycleIdx, 0, vw, vh));
          }

          if (mode === 'auto' && sp <= 0.08) {
            const prevCycleT = cycleT;
            cycleT += dt;
            if (cycleT >= cycleDur) {
              cycleT = 0.0;
              cycleIdx = (cycleIdx + 1) % 3;
              snapHead(getChoreoPos(cycleIdx, 0, vw, vh));
            } else if (prevCycleT === 0 && cycleT > 0) {
              snapHead(getChoreoPos(cycleIdx, 0, vw, vh));
            }

            if (cycleT <= sweepDur) {
              const u = Math.min(1.0, cycleT / sweepDur);
              const choreoP = getChoreoPos(cycleIdx, u, vw, vh);
              targetX = choreoP.x;
              targetY = choreoP.y;
              targetPx = ((choreoP.x / vw) - 0.5) * -10;
              targetPy = ((choreoP.y / vh) - 0.5) * -6;

              stepSpring(180, 24.5, dt);

              // Pinched entry/exit ends + sleek velocity-modulated ribbon thickness
              const endPinch = Math.pow(Math.sin(u * Math.PI), 0.36);
              const horizSpeedFactor = 0.62 + 0.38 * Math.min(1.0, Math.abs(velX) / Math.max(vw * 0.85, 1));
              brushStrength = 0.72 + 0.28 * Math.sin(u * Math.PI);
              const baseR = isMob ? (20 + 10 * horizSpeedFactor) : (50 + 22 * horizSpeedFactor);
              const pinchCurve = isMob ? (0.30 + 0.70 * endPinch) : (0.34 + 0.66 * endPinch);
              const targetR = baseR * pinchCurve;
              brushRadiusPx += (targetR - brushRadiusPx) * (1 - Math.exp(-14 * dt));
            }
          } else if (mode === 'user' && sp <= 0.08) {
            stepSpring(240, 28.5, dt);

            const moveDist = Math.hypot(headX - prevHeadX, headY - prevHeadY);
            const speedPxPerSec = moveDist / Math.max(dt, 0.004);
            const movingNow = (wallNow - lastUserMoveAt < 140) || moveDist > 0.85;
            if (movingNow) {
              brushStrength = 1.0;
              const targetR = isMob
                ? Math.max(18, Math.min(30, 19 + speedPxPerSec * 0.007))
                : Math.max(46, Math.min(78, 48 + speedPxPerSec * 0.020));
              brushRadiusPx += (targetR - brushRadiusPx) * (1 - Math.exp(-14 * dt));
            }
          }

          const pEase = 1 - Math.exp(-6.0 * dt);
          smoothPx += (targetPx - smoothPx) * pEase;
          smoothPy += (targetPy - smoothPy) * pEase;
        }

        return {
          headX,
          headY,
          prevHeadX,
          prevHeadY,
          velX,
          velY,
          prevVelX,
          prevVelY,
          brushRadiusPx,
          brushStrength,
          smoothPx,
          smoothPy,
          heroLocked,
          isMob,
          strokeNew: freshStroke
        };
      }
    };
  }

  /* ------------------------------------------------------------------------
     2A. Hardware ctx.clip() Zero-Offscreen-Blit 2D Liquid-Ribbon Renderer
     ------------------------------------------------------------------------ */
  function traceFluidStrokes(ctx, strokes, expandPx, time, heroLocked, isMob, vw, vh) {
    ctx.beginPath();

    for (let s = 0; s < strokes.length; s++) {
      const pts = strokes[s];
      const n = pts.length;
      if (n < 2) continue;

      const left = new Array(n);
      const right = new Array(n);
      const radScale = isMob ? 0.50 : 0.65;

      for (let i = 0; i < n; i++) {
        const pt = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(n - 1, i + 1)];
        let tx = next.x - prev.x;
        let ty = next.y - prev.y;
        const tLen = Math.hypot(tx, ty) || 1;
        tx /= tLen;
        ty /= tLen;
        const nx = -ty;
        const ny = tx;

        const k = pt.age / pt.life;
        const t = i / (n - 1);
        const env = Math.pow(Math.max(0, 1 - k), 0.76) * pt.str;
        const tipTaper = Math.pow(Math.sin(t * Math.PI), 0.34);
        const wobble = 1 + 0.055 * Math.sin(time * 2.2 + i * 0.45 + s * 1.7);
        const rad = Math.max(0, (pt.r * radScale * env * tipTaper + expandPx * tipTaper) * wobble);

        left[i] = { x: pt.x + nx * rad, y: pt.y + ny * rad };
        right[i] = { x: pt.x - nx * rad, y: pt.y - ny * rad };
      }

      // Razor-pointed tail at pts[0] -> smooth quadratic spline -> pointed head at pts[n - 1]
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < n - 1; i++) {
        const mx = (left[i].x + left[i + 1].x) * 0.5;
        const my = (left[i].y + left[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(left[i].x, left[i].y, mx, my);
      }
      ctx.quadraticCurveTo(left[n - 1].x, left[n - 1].y, pts[n - 1].x, pts[n - 1].y);

      for (let i = n - 2; i >= 1; i--) {
        const mx = (right[i].x + right[i - 1].x) * 0.5;
        const my = (right[i].y + right[i - 1].y) * 0.5;
        ctx.quadraticCurveTo(right[i].x, right[i].y, mx, my);
      }
      ctx.quadraticCurveTo(right[0].x, right[0].y, pts[0].x, pts[0].y);
      ctx.closePath();
    }

    if (heroLocked) {
      const portPx = isMob ? getMobilePortH(vw, vh, 4 / 3) * vh : vh;
      const b1y0 = isMob ? (vh - portPx * 0.60) : (vh * 0.36);
      const b1y1 = isMob ? (vh - portPx * 0.53) : (vh * 0.42);
      const b2y0 = isMob ? (vh - portPx * 0.46) : (vh * 0.47);
      const b2y1 = isMob ? (vh - portPx * 0.38) : (vh * 0.53);
      const b3y0 = isMob ? (vh - portPx * 0.29) : (vh * 0.59);
      const b3y1 = isMob ? (vh - portPx * 0.22) : (vh * 0.65);
      const halfThick1 = (isMob ? 13 : 24) + expandPx * 0.5;
      const halfThick2 = (isMob ? 11 : 21) + expandPx * 0.5;

      const lockedBands = [
        [vw * 0.08, b1y0, vw * 0.92, b1y1, halfThick1],
        [vw * 0.90, b2y0, vw * 0.12, b2y1, halfThick2],
        [vw * 0.16, b3y0, vw * 0.84, b3y1, halfThick2]
      ];
      for (let b = 0; b < lockedBands.length; b++) {
        const [ax, ay, bx, by, ht] = lockedBands[b];
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        ctx.moveTo(ax, ay);
        ctx.quadraticCurveTo(mx, my - ht, bx, by);
        ctx.quadraticCurveTo(mx, my + ht, ax, ay);
        ctx.closePath();
      }
    }
  }

  function initHero2DRenderer(canvas) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const bgCache = document.createElement('canvas');
    const bctx = bgCache.getContext('2d', { alpha: false });
    const baseCache = document.createElement('canvas');
    const bcctx = baseCache.getContext('2d');
    const overCache = document.createElement('canvas');
    const occtx = overCache.getContext('2d');
    if (!bctx || !bcctx || !occtx) return;

    let vw = window.innerWidth;
    let vh = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const cols = 18;
    const rows = 16;
    const field = new Float32Array((cols + 1) * (rows + 1));
    const levels = [-1.15, -0.72, -0.28, 0.16, 0.6, 1.04];

    let baseReady = false;
    let overReady = false;
    const baseImg = new Image();
    const overImg = new Image();
    let cacheW = 0;
    let cacheH = 0;

    function rebuildPortraitCaches() {
      const imgAspect = baseReady && baseImg.naturalHeight > 0
        ? baseImg.naturalWidth / baseImg.naturalHeight
        : 4 / 3;
      const isMob = vw < 768;
      const basePortH = isMob ? getMobilePortH(vw, vh, imgAspect) : 0.90;
      cacheW = basePortH * vh * imgAspect;
      cacheH = basePortH * vh;
      const pw = Math.max(1, Math.round(cacheW * dpr));
      const ph = Math.max(1, Math.round(cacheH * dpr));

      if (baseReady) {
        baseCache.width = pw;
        baseCache.height = ph;
        bcctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        bcctx.clearRect(0, 0, cacheW, cacheH);
        bcctx.drawImage(baseImg, 0, 0, cacheW, cacheH);
      }
      if (overReady) {
        overCache.width = pw;
        overCache.height = ph;
        occtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        occtx.clearRect(0, 0, cacheW, cacheH);
        occtx.drawImage(overImg, 0, 0, cacheW, cacheH);
      }
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      vw = Math.max(320, canvas.clientWidth || window.innerWidth);
      vh = Math.max(420, canvas.clientHeight || window.innerHeight);
      const pw = Math.round(vw * dpr);
      const ph = Math.round(vh * dpr);
      canvas.width = pw;
      canvas.height = ph;
      bgCache.width = pw;
      bgCache.height = ph;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rebuildPortraitCaches();
    }

    resize();
    window.addEventListener('resize', resize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', resize);
    }

    baseImg.onload = () => {
      baseReady = true;
      rebuildPortraitCaches();
    };
    overImg.onload = () => {
      overReady = true;
      rebuildPortraitCaches();
    };
    baseImg.src = canvas.dataset.baseSrc || 'assets/hero-normal.png';
    overImg.src = canvas.dataset.overlaySrc || 'assets/hero-engineer.png';
    if (baseImg.complete && baseImg.naturalWidth > 0) {
      baseReady = true;
      rebuildPortraitCaches();
    }
    if (overImg.complete && overImg.naturalWidth > 0) {
      overReady = true;
      rebuildPortraitCaches();
    }

    const ctrl = createHeroSweepController(canvas, () => ({ vw, vh }));
    const strokes = [];
    let time = 0;
    let lastNow = performance.now();
    let lastBgAt = -1000;
    let lastBgSp = -1;

    const resetClock = () => {
      if (document.visibilityState === 'visible') lastNow = performance.now();
    };
    document.addEventListener('visibilitychange', resetClock);
    window.addEventListener('pageshow', () => { lastNow = performance.now(); });

    function render() {
      const wallNow = performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (wallNow - lastNow) / 1000));
      lastNow = wallNow;

      const sp = Math.max(0, Math.min(1, window.__heroShrinkProgress || 0));
      const interactiveAlpha = Math.max(0, 1 - sp * 5.0);
      const onScreen = document.visibilityState === 'visible' && window.scrollY < vh * 1.15;

      const st = ctrl.step(wallNow, dt, sp, onScreen);

      if (onScreen) {
        if (st.brushStrength > 0.001 && sp <= 0.08) {
          let activeStroke = strokes.length ? strokes[strokes.length - 1] : null;
          const lastPt = activeStroke && activeStroke.length ? activeStroke[activeStroke.length - 1] : null;
          const jumpDist = lastPt ? Math.hypot(st.headX - lastPt.x, st.headY - lastPt.y) : 9999;

          if (!activeStroke || st.strokeNew || jumpDist > 90) {
            activeStroke = [];
            strokes.push(activeStroke);
            if (strokes.length > 4) strokes.shift();
          }

          if (!lastPt || st.strokeNew || jumpDist >= 12) {
            activeStroke.push({
              x: st.headX,
              y: st.headY,
              vx: st.velX,
              vy: st.velY,
              r: st.brushRadiusPx,
              str: st.brushStrength,
              age: 0,
              life: 1.35
            });
          }
        }

        // Advect vertices with subtle fluid curl + velocity decay, and prune expired segments
        let totalPts = 0;
        let writeStrokeIdx = 0;
        for (let s = 0; s < strokes.length; s++) {
          const pts = strokes[s];
          let writePtIdx = 0;
          for (let i = 0; i < pts.length; i++) {
            const pt = pts[i];
            pt.age += dt;
            if (pt.age < pt.life) {
              const curlX = Math.cos(pt.y * 0.012 + time * 1.1) * 14;
              const curlY = Math.sin(pt.x * 0.010 - time * 0.9) * 14;
              pt.x += (pt.vx * 0.14 + curlX) * dt;
              pt.y += (pt.vy * 0.14 + curlY) * dt;
              const vDecay = Math.exp(-3.0 * dt);
              pt.vx *= vDecay;
              pt.vy *= vDecay;
              pts[writePtIdx++] = pt;
            }
          }
          pts.length = writePtIdx;
          if (pts.length > 0) {
            strokes[writeStrokeIdx++] = pts;
            totalPts += pts.length;
          }
        }
        strokes.length = writeStrokeIdx;

        // Enforce tight mobile vertex budget (<= 64 vertices total across all active strokes)
        while (totalPts > 64 && strokes.length > 0) {
          strokes[0].shift();
          totalPts--;
          if (strokes[0].length === 0) strokes.shift();
        }

        // Append live head point for zero-lag sub-pixel fluidity
        let renderStrokes = strokes;
        if (st.brushStrength > 0.001 && sp <= 0.08 && strokes.length > 0) {
          const curStroke = strokes[strokes.length - 1];
          if (curStroke.length > 0) {
            const tip = curStroke[curStroke.length - 1];
            if (Math.hypot(st.headX - tip.x, st.headY - tip.y) > 0.5) {
              renderStrokes = strokes.slice();
              const copyStroke = curStroke.slice();
              copyStroke.push({
                x: st.headX,
                y: st.headY,
                vx: st.velX,
                vy: st.velY,
                r: st.brushRadiusPx,
                str: st.brushStrength,
                age: 0,
                life: 1.35
              });
              renderStrokes[renderStrokes.length - 1] = copyStroke;
            }
          }
        }

        // 1. Throttled cached contour backdrop layer (12fps unless scroll-shrink shifts)
        if (wallNow - lastBgAt >= 83 || Math.abs(sp - lastBgSp) > 0.015) {
          lastBgAt = wallNow;
          lastBgSp = sp;
          const bgR = Math.round(244 + (198 - 244) * sp);
          const bgG = Math.round(245 + (200 - 245) * sp);
          const bgB = Math.round(239 + (192 - 239) * sp);
          bctx.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`;
          bctx.fillRect(0, 0, vw, vh);

          const mx = pointer.active ? pointer.x / Math.max(vw, 1) : st.headX / Math.max(vw, 1);
          const my = pointer.active ? pointer.y / Math.max(vh, 1) : st.headY / Math.max(vh, 1);
          buildContourGrid(field, cols, rows, time, mx, my, true);
          const lineAlpha = (0.125 + sp * 0.04).toFixed(3);
          strokeContours(bctx, field, cols, rows, vw, vh, levels, `rgba(27, 30, 22, ${lineAlpha})`, 1.15);
        }

        // Blit 1: Cached contour backdrop
        ctx.drawImage(bgCache, 0, 0, vw, vh);

        let hasLiveSeg = false;
        for (let s = 0; s < renderStrokes.length; s++) {
          if (renderStrokes[s].length >= 2) { hasLiveSeg = true; break; }
        }
        const hasRibbon = (hasLiveSeg || st.heroLocked) && interactiveAlpha > 0.01;

        // Draw Call 2: Sleek tapered warm-grey slipstream polygons behind portrait
        if (hasRibbon) {
          ctx.save();
          traceFluidStrokes(ctx, renderStrokes, 11, time, st.heroLocked, st.isMob, vw, vh);
          ctx.fillStyle = `rgba(229, 230, 223, ${(0.78 * interactiveAlpha).toFixed(3)})`;
          ctx.fill();
          ctx.restore();
        }

        // Compute portrait coordinates
        const imgAspect = baseReady && baseImg.naturalHeight > 0
          ? baseImg.naturalWidth / baseImg.naturalHeight
          : 4 / 3;
        const portH = st.isMob ? getMobilePortH(vw, vh, imgAspect) : (0.90 - sp * 0.16);
        const drawH = portH * vh;
        const drawW = drawH * imgAspect;
        const portBottom = (st.isMob ? 0.0 : sp * 0.14) - (st.smoothPy * 0.25) / vh;
        const drawX = (vw - drawW) * 0.5 + st.smoothPx;
        const drawY = vh - portBottom * vh - drawH;

        // Draw Call 3: 1:1 pre-scaled base portrait
        if (baseReady && baseCache.width > 0) {
          ctx.drawImage(baseCache, drawX, drawY, drawW, drawH);
        }

        // Draw Call 4: Hardware ctx.clip() + 1:1 pre-scaled overlay portrait (zero offscreen blits)
        if (hasRibbon && overReady && overCache.width > 0) {
          ctx.save();
          traceFluidStrokes(ctx, renderStrokes, 0, time, st.heroLocked, st.isMob, vw, vh);
          ctx.clip();
          if (interactiveAlpha < 0.99) ctx.globalAlpha = interactiveAlpha;
          ctx.drawImage(overCache, drawX, drawY, drawW, drawH);
          ctx.restore();
        }
      }

      time += dt * (reducedMotion ? 0.25 : 0.65);
      requestAnimationFrame(render);
    }

    requestAnimationFrame(render);
  }

  /* ------------------------------------------------------------------------
     2B. 1:1 Lando Norris WebGL Ping-Pong Fluid Dye + Advection Hero Engine
     ------------------------------------------------------------------------ */
  function initHeroRibbonReveal() {
    const canvas = document.getElementById('hero-reveal-canvas');
    if (!canvas) return;

    const isIOS = /iP(hone|ad|od)/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isMobilePhone = isIOS || (window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 992);
    const force2D = /[?&]force2d=1/i.test(window.location.search);
    if (isMobilePhone || force2D) {
      initHero2DRenderer(canvas);
      return;
    }

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance'
    }) || canvas.getContext('experimental-webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false
    });

    if (!gl) {
      initHero2DRenderer(canvas);
      return;
    }

    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault(), false);
    const hasDerivatives = !!gl.getExtension('OES_standard_derivatives');

    const QUAD_VS = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const PRECISION_HDR = `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
        precision highp float;
      #else
        precision mediump float;
      #endif
    `;

    const ANISO_GLSL = `
      const float VEL_ZERO = 128.0 / 255.0;

      float anisoBladeDistSq(vec2 uv, vec2 a, vec2 b, float aspect, float stretch, float perpScale) {
        vec2 p = vec2((uv.x - a.x) * aspect, uv.y - a.y);
        vec2 ba = vec2((b.x - a.x) * aspect, b.y - a.y);
        float segLen = length(ba);
        vec2 dir = segLen > 1e-5 ? (ba / segLen) : vec2(1.0, 0.0);
        vec2 nrm = vec2(-dir.y, dir.x);
        float h = segLen > 1e-5 ? clamp(dot(p, dir) / segLen, 0.0, 1.0) : 0.0;
        vec2 q = p - dir * (h * segLen);
        float para = dot(q, dir) / max(stretch, 1.0);
        float perp = dot(q, nrm) * perpScale;
        return para * para + perp * perp;
      }

      float lockedMaskStamp(vec2 uv, float aspect, float isMob) {
        float lr = isMob > 0.5 ? 0.044 : 0.046;
        float lrSq = lr * lr;
        float cR = isMob > 0.5 ? 0.040 : 0.042;
        float cRSq = cR * cR;
        vec2 b1A = vec2(0.08, isMob > 0.5 ? 0.56 : 0.63);
        vec2 b1B = vec2(0.92, isMob > 0.5 ? 0.50 : 0.57);
        vec2 b2A = vec2(0.90, isMob > 0.5 ? 0.43 : 0.51);
        vec2 b2B = vec2(0.12, isMob > 0.5 ? 0.36 : 0.45);
        vec2 b3A = vec2(0.18, isMob > 0.5 ? 0.28 : 0.37);
        vec2 b3B = vec2(0.84, isMob > 0.5 ? 0.22 : 0.31);
        float d1 = exp(-anisoBladeDistSq(uv, b1A, b1B, aspect, 2.2, 1.48) / lrSq);
        float d2 = exp(-anisoBladeDistSq(uv, b2A, b2B, aspect, 2.2, 1.48) / cRSq);
        float d3 = exp(-anisoBladeDistSq(uv, b3A, b3B, aspect, 2.2, 1.48) / cRSq);
        return max(d1, max(d2, d3));
      }
    `;

    const TRAIL_FS = `${PRECISION_HDR}
      varying vec2 vUv;

      uniform sampler2D uPrev;
      uniform float uDt;
      uniform float uApplyFlow;
      uniform float uTime;
      uniform float uAspect;
      uniform vec2 uPrevPos;
      uniform vec2 uCurrPos;
      uniform vec2 uStrokeVel;
      uniform float uRadius;
      uniform float uBrushStrength;
      uniform float uLocked;
      uniform float uIsMob;
      uniform vec2 uTexel;

      ${ANISO_GLSL}

      vec2 curlField(vec2 p, float t) {
        float dpsi_dx = 0.65 * 5.2 * cos(p.x * 5.2 + t * 0.72) * cos(p.y * 4.6 - t * 0.58)
                      + 0.35 * 10.4 * cos(p.x * 10.4 - p.y * 8.8 + t * 1.15);
        float dpsi_dy = -0.65 * 4.6 * sin(p.x * 5.2 + t * 0.72) * sin(p.y * 4.6 - t * 0.58)
                      - 0.35 * 8.8 * cos(p.x * 10.4 - p.y * 8.8 + t * 1.15);
        vec2 c = vec2(dpsi_dy, -dpsi_dx);
        float mag = length(c);
        return mag > 1e-4 ? (c / max(mag, 3.5)) : vec2(0.0);
      }

      void main() {
        float prevDye = 0.0;
        vec2 prevVel = vec2(0.0);

        if (uApplyFlow > 0.5) {
          vec4 currS = texture2D(uPrev, vUv);
          vec2 localVel = (currS.gb - vec2(VEL_ZERO)) / 0.48;
          vec2 curl = curlField(vUv, uTime);
          vec2 advUv = clamp(vUv - (localVel * 0.14 + curl * 0.022) * uDt, vec2(0.0015), vec2(0.9985));

          vec2 stepUv = uTexel * 1.15;
          vec3 sC = texture2D(uPrev, advUv).rgb;
          vec3 sL = texture2D(uPrev, clamp(advUv - vec2(stepUv.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
          vec3 sR = texture2D(uPrev, clamp(advUv + vec2(stepUv.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
          vec3 sU = texture2D(uPrev, clamp(advUv + vec2(0.0, stepUv.y), vec2(0.001), vec2(0.999))).rgb;
          vec3 sD = texture2D(uPrev, clamp(advUv - vec2(0.0, stepUv.y), vec2(0.001), vec2(0.999))).rgb;
          vec3 filt = sC * 0.80 + (sL + sR + sU + sD) * 0.05;

          // 120Hz ProMotion-safe slow core decay so 3 parallel bands coexist cleanly (~1.35s)
          float subFloor = filt.r < 0.14 ? 0.0042 : (uDt * 0.075);
          prevDye = max(0.0, filt.r * exp(-uDt * 0.56) - subFloor);
          prevVel = (filt.gb - vec2(VEL_ZERO)) / 0.48;
          prevVel *= exp(-uDt * 1.9);
          if (prevDye < 0.008 || length(prevVel) < 0.012) {
            prevVel = vec2(0.0);
          }
        } else {
          vec3 raw = texture2D(uPrev, vUv).rgb;
          prevDye = raw.r;
          prevVel = (raw.gb - vec2(VEL_ZERO)) / 0.48;
        }

        float stamp = 0.0;
        if (uBrushStrength > 0.001) {
          float rSq = max(uRadius * uRadius, 1e-5);
          float d2 = anisoBladeDistSq(vUv, uPrevPos, uCurrPos, uAspect, 2.4, 1.35);
          stamp = exp(-d2 / rSq) * uBrushStrength;
        }

        if (uLocked > 0.5) {
          stamp = max(stamp, lockedMaskStamp(vUv, uAspect, uIsMob));
        }

        vec2 nextVel = prevVel;
        if (stamp > 0.02) {
          vec2 perp = vec2(-uStrokeVel.y, uStrokeVel.x);
          float side = sign(dot(vUv - uCurrPos, perp));
          vec2 shearVel = clamp(uStrokeVel + perp * (side * 0.14), vec2(-1.0), vec2(1.0));
          nextVel = mix(prevVel, shearVel, clamp(stamp * 0.72, 0.0, 0.92));
        }

        // Crisp negative-space union preserves clean gaps between parallel ribbons
        float mergedDye = clamp(max(prevDye, stamp) + min(prevDye, stamp) * 0.18, 0.0, 1.0);
        vec2 encVel = clamp(nextVel * 0.48 + vec2(VEL_ZERO), 0.0, 1.0);
        gl_FragColor = vec4(mergedDye, encVel.x, encVel.y, 1.0);
      }
    `;

    const EXT_LINE = hasDerivatives ? '#extension GL_OES_standard_derivatives : enable\n' : '';
    const COMPOSITE_FS = `${EXT_LINE}${PRECISION_HDR}
      varying vec2 vUv;

      uniform sampler2D uTrail;
      uniform sampler2D uBase;
      uniform sampler2D uOver;
      uniform float uTime;
      uniform float uShrink;
      uniform float uInteractiveAlpha;
      uniform float uBaseReady;
      uniform float uOverReady;
      uniform vec2 uMouseNorm;
      uniform vec4 uPortRect;
      uniform vec4 uAuraRect;
      uniform float uPixelY;
      uniform float uUseFallback;
      uniform vec2 uPrevPos;
      uniform vec2 uCurrPos;
      uniform float uRadius;
      uniform float uBrushStrength;
      uniform float uAspect;
      uniform float uLocked;
      uniform float uIsMob;

      ${ANISO_GLSL}

      float contourHit(float f, float lvl, float fw) {
        return 1.0 - smoothstep(0.0, fw * 1.25, abs(f - lvl));
      }

      void main() {
        // 1. Backdrop interpolation: #F4F5EF -> Stone Grey #C6C8C0
        vec3 bgLight = vec3(244.0, 245.0, 239.0) / 255.0;
        vec3 bgStone = vec3(198.0, 200.0, 192.0) / 255.0;
        vec3 col = mix(bgLight, bgStone, uShrink);

        // Analytical GPU Topographic Contours (matching #topo-bg smoothly)
        float nx = vUv.x;
        float ny = 1.0 - vUv.y;
        float dxm = nx - uMouseNorm.x;
        float dym = ny - uMouseNorm.y;
        float ripple = exp(-(dxm * dxm + dym * dym) * 10.0) * 0.22;
        float v1 = sin(nx * 2.25 + uTime * 0.11) * cos(ny * 1.95 - uTime * 0.09);
        float v2 = sin((nx * 1.35 - ny * 1.55) * 1.8 + uTime * 0.07) * 0.65;
        float v3 = cos(nx * 2.95 + ny * 2.35 - uTime * 0.06) * 0.30;
        float f = v1 + v2 + v3 + ripple;

        #ifdef GL_OES_standard_derivatives
          float fw = max(fwidth(f), 0.0035);
        #else
          float fw = max(0.008, uPixelY * 4.5);
        #endif

        float cLine = 0.0;
        cLine = max(cLine, contourHit(f, -1.15, fw));
        cLine = max(cLine, contourHit(f, -0.72, fw));
        cLine = max(cLine, contourHit(f, -0.28, fw));
        cLine = max(cLine, contourHit(f,  0.16, fw));
        cLine = max(cLine, contourHit(f,  0.60, fw));
        cLine = max(cLine, contourHit(f,  1.04, fw));
        float lineAlpha = (0.125 + uShrink * 0.04) * cLine;
        col = mix(col, vec3(27.0, 30.0, 22.0) / 255.0, lineAlpha);

        // 2. Silky Aerodynamic Fluid Mask + Full-Width Background Slipstream
        float d = texture2D(uTrail, vUv).r;
        if (uUseFallback > 0.5) {
          float fb = 0.0;
          if (uBrushStrength > 0.001) {
            float rSq = max(uRadius * uRadius * 1.4, 1e-5);
            float d2 = anisoBladeDistSq(vUv, uPrevPos, uCurrPos, uAspect, 2.4, 1.35);
            fb = exp(-d2 / rSq) * uBrushStrength;
          }
          if (uLocked > 0.5) {
            fb = max(fb, lockedMaskStamp(vUv, uAspect, uIsMob));
          }
          d = fb;
        }
        float edgeNoise = sin(vUv.x * 7.5 + uTime * 0.7) * cos(vUv.y * 6.0 - uTime * 0.55)
          * 0.009 * smoothstep(0.08, 0.42, d);
        float val = d + edgeNoise;

        #ifdef GL_OES_standard_derivatives
          float mfw = max(fwidth(val), 0.003);
        #else
          float mfw = 0.006;
        #endif
        float mask = smoothstep(0.42 - mfw * 1.15, 0.42 + mfw * 1.15, val) * uInteractiveAlpha;

        vec3 slipCol = vec3(229.0, 230.0, 223.0) / 255.0;
        col = mix(col, slipCol, mask * 0.78);

        // 3. Subtle 2.5D Ghost Silhouette Aura behind hair & shoulders
        if (uOverReady > 0.5 && uInteractiveAlpha > 0.01) {
          vec2 aUV = (vUv - uAuraRect.xy) / uAuraRect.zw;
          float aIn = step(0.0, aUV.x) * step(aUV.x, 1.0) * step(0.0, aUV.y) * step(aUV.y, 1.0);
          float aAlpha = texture2D(uOver, clamp(aUV, 0.0, 1.0)).a * aIn;
          col = mix(col, vec3(27.0, 30.0, 22.0) / 255.0, aAlpha * 0.055 * uInteractiveAlpha);
        }

        // 4. Premultiplied Portrait + Liquid-Masked Ski Goggles & Rain Jacket Overlay
        if (uBaseReady > 0.5) {
          vec2 pUV = (vUv - uPortRect.xy) / uPortRect.zw;
          float pIn = step(0.0, pUV.x) * step(pUV.x, 1.0) * step(0.0, pUV.y) * step(pUV.y, 1.0);
          vec2 cpUV = clamp(pUV, 0.0, 1.0);
          vec4 baseS = texture2D(uBase, cpUV);
          vec4 overS = uOverReady > 0.5 ? texture2D(uOver, cpUV) : baseS;

          vec3 pRGB = mix(baseS.rgb * baseS.a, overS.rgb * overS.a, mask) * pIn;
          float pA = mix(baseS.a, overS.a, mask) * pIn;
          col = col * (1.0 - pA) + pRGB;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `;

    function compileShader(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error('Shader compile error:', gl.getShaderInfoLog(s));
        gl.deleteShader(s);
        return null;
      }
      return s;
    }

    function createProgram(vsSrc, fsSrc) {
      const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
      const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return null;
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        console.error('Program link error:', gl.getProgramInfoLog(p));
        return null;
      }
      return p;
    }

    const trailProg = createProgram(QUAD_VS, TRAIL_FS);
    const compProg = createProgram(QUAD_VS, COMPOSITE_FS);
    if (!trailProg || !compProg) {
      initHero2DRenderer(canvas);
      return;
    }

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const VEL_ZERO_BYTE = 128.0 / 255.0;

    function makeTrailFbo(w, h) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (complete) {
        gl.clearColor(0.0, VEL_ZERO_BYTE, VEL_ZERO_BYTE, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { tex, fbo, w, h, complete };
    }

    const TRAIL_W = 1024;
    const TRAIL_H = 512;
    let fboA = makeTrailFbo(TRAIL_W, TRAIL_H);
    let fboB = makeTrailFbo(TRAIL_W, TRAIL_H);
    const useFboTrail = fboA.complete && fboB.complete;

    function createImageTex() {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    }

    const baseTex = createImageTex();
    const overTex = createImageTex();
    let baseReady = false;
    let overReady = false;

    const baseImg = new Image();
    const overImg = new Image();
    const uploadBaseTex = () => {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, baseTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, baseImg);
      baseReady = true;
    };
    const uploadOverTex = () => {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, overTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overImg);
      overReady = true;
    };
    baseImg.onload = uploadBaseTex;
    overImg.onload = uploadOverTex;
    baseImg.src = canvas.dataset.baseSrc || 'assets/hero-normal.png';
    overImg.src = canvas.dataset.overlaySrc || 'assets/hero-engineer.png';
    if (baseImg.complete && baseImg.naturalWidth > 0) uploadBaseTex();
    if (overImg.complete && overImg.naturalWidth > 0) uploadOverTex();

    // Uniform locations
    const tLoc = {
      aPos: gl.getAttribLocation(trailProg, 'aPos'),
      uPrev: gl.getUniformLocation(trailProg, 'uPrev'),
      uDt: gl.getUniformLocation(trailProg, 'uDt'),
      uApplyFlow: gl.getUniformLocation(trailProg, 'uApplyFlow'),
      uTime: gl.getUniformLocation(trailProg, 'uTime'),
      uAspect: gl.getUniformLocation(trailProg, 'uAspect'),
      uPrevPos: gl.getUniformLocation(trailProg, 'uPrevPos'),
      uCurrPos: gl.getUniformLocation(trailProg, 'uCurrPos'),
      uStrokeVel: gl.getUniformLocation(trailProg, 'uStrokeVel'),
      uRadius: gl.getUniformLocation(trailProg, 'uRadius'),
      uBrushStrength: gl.getUniformLocation(trailProg, 'uBrushStrength'),
      uLocked: gl.getUniformLocation(trailProg, 'uLocked'),
      uIsMob: gl.getUniformLocation(trailProg, 'uIsMob'),
      uTexel: gl.getUniformLocation(trailProg, 'uTexel')
    };

    const cLoc = {
      aPos: gl.getAttribLocation(compProg, 'aPos'),
      uTrail: gl.getUniformLocation(compProg, 'uTrail'),
      uBase: gl.getUniformLocation(compProg, 'uBase'),
      uOver: gl.getUniformLocation(compProg, 'uOver'),
      uTime: gl.getUniformLocation(compProg, 'uTime'),
      uShrink: gl.getUniformLocation(compProg, 'uShrink'),
      uInteractiveAlpha: gl.getUniformLocation(compProg, 'uInteractiveAlpha'),
      uBaseReady: gl.getUniformLocation(compProg, 'uBaseReady'),
      uOverReady: gl.getUniformLocation(compProg, 'uOverReady'),
      uMouseNorm: gl.getUniformLocation(compProg, 'uMouseNorm'),
      uPortRect: gl.getUniformLocation(compProg, 'uPortRect'),
      uAuraRect: gl.getUniformLocation(compProg, 'uAuraRect'),
      uPixelY: gl.getUniformLocation(compProg, 'uPixelY'),
      uUseFallback: gl.getUniformLocation(compProg, 'uUseFallback'),
      uPrevPos: gl.getUniformLocation(compProg, 'uPrevPos'),
      uCurrPos: gl.getUniformLocation(compProg, 'uCurrPos'),
      uRadius: gl.getUniformLocation(compProg, 'uRadius'),
      uBrushStrength: gl.getUniformLocation(compProg, 'uBrushStrength'),
      uAspect: gl.getUniformLocation(compProg, 'uAspect'),
      uLocked: gl.getUniformLocation(compProg, 'uLocked'),
      uIsMob: gl.getUniformLocation(compProg, 'uIsMob')
    };

    let vw = window.innerWidth;
    let vh = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.75);

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      vw = Math.max(320, canvas.clientWidth || window.innerWidth);
      vh = Math.max(420, canvas.clientHeight || window.innerHeight);
      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
    }

    resize();
    window.addEventListener('resize', resize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', resize);
    }

    const ctrl = createHeroSweepController(canvas, () => ({ vw, vh }));
    let time = 0;
    let lastNow = performance.now();

    const resetClock = () => {
      if (document.visibilityState === 'visible') lastNow = performance.now();
    };
    document.addEventListener('visibilitychange', resetClock);
    window.addEventListener('pageshow', () => { lastNow = performance.now(); });

    function render() {
      const wallNow = performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (wallNow - lastNow) / 1000));
      lastNow = wallNow;

      const sp = Math.max(0, Math.min(1, window.__heroShrinkProgress || 0));
      const interactiveAlpha = Math.max(0, 1 - sp * 5.0);

      const rect = canvas.getBoundingClientRect();
      const onScreen = rect.bottom > 0 && rect.top < window.innerHeight;
      const st = ctrl.step(wallNow, dt, sp, onScreen);

      if (onScreen) {
        const aspectVal = vw / Math.max(vh, 1);
        const prevPosX = st.prevHeadX / vw;
        const prevPosY = 1.0 - st.prevHeadY / vh;
        const currPosX = st.headX / vw;
        const currPosY = 1.0 - st.headY / vh;
        const radiusUv = st.brushRadiusPx / Math.max(vh, 1);
        const effBrush = sp <= 0.08 ? st.brushStrength : 0.0;
        const lockedFlag = st.heroLocked ? 1.0 : 0.0;
        const mobFlag = st.isMob ? 1.0 : 0.0;

        // Bind fullscreen quad once for all GPU passes
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);

        // PASS 1: Ping-pong Fluid + Dye FBO (sub-stepped along quadratic spline on fast sweeps)
        if (useFboTrail) {
          gl.useProgram(trailProg);
          gl.enableVertexAttribArray(tLoc.aPos);
          gl.vertexAttribPointer(tLoc.aPos, 2, gl.FLOAT, false, 0, 0);

          const segPx = Math.hypot(st.headX - st.prevHeadX, st.headY - st.prevHeadY);
          const subSteps = (effBrush > 0.001 && segPx > 28) ? Math.min(4, Math.ceil(segPx / 28)) : 1;

          // Hermite-derived quadratic control point for kink-free curved cursor flicks
          const ctrlX = (st.prevHeadX + st.headX) * 0.5 + (st.prevVelX - st.velX) * dt * 0.125;
          const ctrlY = (st.prevHeadY + st.headY) * 0.5 + (st.prevVelY - st.velY) * dt * 0.125;
          const evalQuad = (t) => {
            const mt = 1 - t;
            return {
              x: mt * mt * st.prevHeadX + 2 * mt * t * ctrlX + t * t * st.headX,
              y: mt * mt * st.prevHeadY + 2 * mt * t * ctrlY + t * t * st.headY
            };
          };

          let svx = st.velX / Math.max(vw * 1.4, 1);
          let svy = -st.velY / Math.max(vh * 1.4, 1);
          const sMag = Math.hypot(svx, svy);
          if (sMag > 0.9) {
            svx = (svx / sMag) * 0.9;
            svy = (svy / sMag) * 0.9;
          }

          for (let stepIdx = 0; stepIdx < subSteps; stepIdx++) {
            const q0 = subSteps === 1 ? { x: st.prevHeadX, y: st.prevHeadY } : evalQuad(stepIdx / subSteps);
            const q1 = subSteps === 1 ? { x: st.headX, y: st.headY } : evalQuad((stepIdx + 1) / subSteps);

            gl.bindFramebuffer(gl.FRAMEBUFFER, fboB.fbo);
            gl.viewport(0, 0, TRAIL_W, TRAIL_H);

            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, fboA.tex);
            gl.uniform1i(tLoc.uPrev, 0);
            gl.uniform1f(tLoc.uDt, stepIdx === 0 ? dt : 0.0);
            gl.uniform1f(tLoc.uApplyFlow, stepIdx === 0 ? 1.0 : 0.0);
            gl.uniform1f(tLoc.uTime, time);
            gl.uniform1f(tLoc.uAspect, aspectVal);
            gl.uniform2f(tLoc.uPrevPos, q0.x / vw, 1.0 - q0.y / vh);
            gl.uniform2f(tLoc.uCurrPos, q1.x / vw, 1.0 - q1.y / vh);
            gl.uniform2f(tLoc.uStrokeVel, svx, svy);
            gl.uniform1f(tLoc.uRadius, radiusUv);
            gl.uniform1f(tLoc.uBrushStrength, effBrush);
            gl.uniform1f(tLoc.uLocked, lockedFlag);
            gl.uniform1f(tLoc.uIsMob, mobFlag);
            gl.uniform2f(tLoc.uTexel, 1.0 / TRAIL_W, 1.0 / TRAIL_H);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

            const tmp = fboA;
            fboA = fboB;
            fboB = tmp;
          }
        }

        // PASS 2: Full-Viewport Composite to Screen
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(compProg);
        gl.enableVertexAttribArray(cLoc.aPos);
        gl.vertexAttribPointer(cLoc.aPos, 2, gl.FLOAT, false, 0, 0);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fboA.tex);
        gl.uniform1i(cLoc.uTrail, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, baseTex);
        gl.uniform1i(cLoc.uBase, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, overTex);
        gl.uniform1i(cLoc.uOver, 2);

        const mx = pointer.active ? pointer.x / Math.max(vw, 1) : st.headX / Math.max(vw, 1);
        const my = pointer.active ? pointer.y / Math.max(vh, 1) : st.headY / Math.max(vh, 1);

        const imgAspect = baseReady && baseImg.naturalHeight > 0
          ? baseImg.naturalWidth / baseImg.naturalHeight
          : 4 / 3;
        const scaleFactor = st.isMob ? getMobilePortH(vw, vh, imgAspect) : (0.90 - sp * 0.16);
        const portH = scaleFactor;
        const portW = (portH * vh * imgAspect) / vw;
        const portLeft = 0.5 - portW * 0.5 + st.smoothPx / vw;
        const portBottom = (st.isMob ? 0.0 : sp * 0.14) - (st.smoothPy * 0.25) / vh;

        const auraScale = 1.032;
        const auraW = portW * auraScale;
        const auraH = portH * auraScale;
        const auraLeft = portLeft - (auraW - portW) * 0.5 + (st.smoothPx * 0.35) / vw;
        const auraBottom = portBottom - (auraH - portH) * 0.35;

        gl.uniform1f(cLoc.uTime, time);
        gl.uniform1f(cLoc.uShrink, sp);
        gl.uniform1f(cLoc.uInteractiveAlpha, interactiveAlpha);
        gl.uniform1f(cLoc.uBaseReady, baseReady ? 1.0 : 0.0);
        gl.uniform1f(cLoc.uOverReady, overReady ? 1.0 : 0.0);
        gl.uniform2f(cLoc.uMouseNorm, mx, my);
        gl.uniform4f(cLoc.uPortRect, portLeft, portBottom, portW, portH);
        gl.uniform4f(cLoc.uAuraRect, auraLeft, auraBottom, auraW, auraH);
        gl.uniform1f(cLoc.uPixelY, 1.0 / Math.max(canvas.height, 1));
        gl.uniform1f(cLoc.uUseFallback, useFboTrail ? 0.0 : 1.0);
        gl.uniform2f(cLoc.uPrevPos, prevPosX, prevPosY);
        gl.uniform2f(cLoc.uCurrPos, currPosX, currPosY);
        gl.uniform1f(cLoc.uRadius, radiusUv);
        gl.uniform1f(cLoc.uBrushStrength, effBrush);
        gl.uniform1f(cLoc.uAspect, aspectVal);
        gl.uniform1f(cLoc.uLocked, lockedFlag);
        gl.uniform1f(cLoc.uIsMob, mobFlag);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      time += dt * (reducedMotion ? 0.25 : 0.65);
      requestAnimationFrame(render);
    }

    requestAnimationFrame(render);
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTopoBackground();
    initHeroRibbonReveal();
  });
})();
