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
    const levels = [-1.15, -0.72, -0.28, 0.16, 0.6, 1.04];

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.max(26, Math.round(width / 42));
      rows = Math.max(16, Math.round(height / 42));
      field = new Float32Array((cols + 1) * (rows + 1));
    }

    resize();
    window.addEventListener('resize', resize);

    function render(now) {
      const dt = Math.min(0.05, Math.max(0.001, ((now || performance.now()) - lastNow) / 1000));
      lastNow = now || performance.now();

      const heroCoversScreen = window.scrollY < window.innerHeight * 0.72;
      if (!heroCoversScreen) {
        const targetDark = document.documentElement.dataset.topoTheme === 'dark' ? 1 : 0;
        const themeEase = 1 - Math.exp(-5.0 * dt);
        currentDarkFactor += (targetDark - currentDarkFactor) * themeEase;

        if (pointer.active) {
          const pEase = 1 - Math.exp(-5.0 * dt);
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

    render(performance.now());
  }

  /* ------------------------------------------------------------------------
     2. 1:1 Lando Norris WebGL Ping-Pong Liquid Metaball & Contour Hero Engine
     ------------------------------------------------------------------------ */
  function initHeroRibbonReveal() {
    const canvas = document.getElementById('hero-reveal-canvas');
    if (!canvas) return;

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
      console.warn('WebGL unavailable for hero-reveal-canvas');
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

    const CAPSULE_GLSL = `
      float capsuleDistSq(vec2 uv, vec2 a, vec2 b, float aspect) {
        vec2 pa = vec2((uv.x - a.x) * aspect / 1.38, uv.y - a.y);
        vec2 ba = vec2((b.x - a.x) * aspect / 1.38, b.y - a.y);
        float denom = max(dot(ba, ba), 1e-6);
        float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
        vec2 d = pa - ba * h;
        return dot(d, d);
      }

      float lockedMaskStamp(vec2 uv, float aspect, float isMob) {
        float lr = isMob > 0.5 ? 0.095 : 0.092;
        float lrSq = lr * lr;
        vec2 gA = vec2(isMob > 0.5 ? 0.14 : 0.24, isMob > 0.5 ? 0.50 : 0.62);
        vec2 gB = vec2(isMob > 0.5 ? 0.86 : 0.76, isMob > 0.5 ? 0.44 : 0.56);
        float dg = capsuleDistSq(uv, gA, gB, aspect);
        float cR = isMob > 0.5 ? 0.082 : 0.080;
        vec2 cA = vec2(isMob > 0.5 ? 0.82 : 0.74, isMob > 0.5 ? 0.30 : 0.42);
        vec2 cB = vec2(isMob > 0.5 ? 0.18 : 0.26, isMob > 0.5 ? 0.23 : 0.33);
        float dc = capsuleDistSq(uv, cA, cB, aspect);
        return max(exp(-dg / lrSq), exp(-dc / (cR * cR)));
      }
    `;

    const TRAIL_FS = `${PRECISION_HDR}
      varying vec2 vUv;

      uniform sampler2D uPrev;
      uniform float uDt;
      uniform float uTime;
      uniform float uAspect;
      uniform vec2 uPrevPos;
      uniform vec2 uCurrPos;
      uniform float uRadius;
      uniform float uBrushStrength;
      uniform float uLocked;
      uniform float uIsMob;

      ${CAPSULE_GLSL}

      void main() {
        // Subtle curl advection so trails breathe & organically round into teardrops as they decay
        vec2 flow = vec2(
          cos(vUv.y * 7.2 + uTime * 0.9),
          sin(vUv.x * 6.4 - uTime * 0.75)
        );
        vec2 advUv = clamp(vUv - flow * uDt * 0.015, 0.001, 0.999);
        float prev = texture2D(uPrev, advUv).r;
        prev *= exp(-uDt * 1.48);

        float stamp = 0.0;
        if (uBrushStrength > 0.001) {
          float rSq = max(uRadius * uRadius, 1e-5);
          float d2 = capsuleDistSq(vUv, uPrevPos, uCurrPos, uAspect);
          stamp = exp(-d2 / rSq) * uBrushStrength;
        }

        if (uLocked > 0.5) {
          stamp = max(stamp, lockedMaskStamp(vUv, uAspect, uIsMob));
        }

        // Smooth metaball liquid union (max + additive blend)
        float merged = max(prev, stamp) + min(prev, stamp) * 0.42;
        float val = clamp(merged, 0.0, 1.0);
        gl_FragColor = vec4(val, val, val, 1.0);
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

      ${CAPSULE_GLSL}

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

        // 2. Organic Liquid Mask + Full-Width Aerodynamic Background Slipstream
        float d = texture2D(uTrail, vUv).r;
        if (uUseFallback > 0.5) {
          float fb = 0.0;
          if (uBrushStrength > 0.001) {
            float rSq = max(uRadius * uRadius * 1.6, 1e-5);
            float d2 = capsuleDistSq(vUv, uPrevPos, uCurrPos, uAspect);
            fb = exp(-d2 / rSq) * uBrushStrength;
          }
          if (uLocked > 0.5) {
            fb = max(fb, lockedMaskStamp(vUv, uAspect, uIsMob));
          }
          d = fb;
        }
        float edgeNoise = (
          sin(vUv.x * 16.0 + uTime * 1.1) * cos(vUv.y * 12.0 - uTime * 0.85)
          + 0.5 * sin(vUv.x * 29.0 - vUv.y * 23.0 + uTime * 1.6)
        ) * 0.028 * smoothstep(0.05, 0.45, d);
        float val = d + edgeNoise;

        #ifdef GL_OES_standard_derivatives
          float mfw = max(fwidth(val), 0.004);
        #else
          float mfw = 0.008;
        #endif
        float mask = smoothstep(0.42 - mfw, 0.42 + mfw, val) * uInteractiveAlpha;

        vec3 slipCol = vec3(227.0, 228.0, 221.0) / 255.0;
        col = mix(col, slipCol, mask * 0.82);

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
    if (!trailProg || !compProg) return;

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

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
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { tex, fbo, w, h, complete };
    }

    const TRAIL_W = 512;
    const TRAIL_H = 256;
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
    baseImg.onload = () => {
      gl.bindTexture(gl.TEXTURE_2D, baseTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, baseImg);
      baseReady = true;
      if (reducedMotion) render(performance.now());
    };
    overImg.onload = () => {
      gl.bindTexture(gl.TEXTURE_2D, overTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overImg);
      overReady = true;
      if (reducedMotion) render(performance.now());
    };
    baseImg.src = canvas.dataset.baseSrc || 'assets/hero-normal.png';
    overImg.src = canvas.dataset.overlaySrc || 'assets/hero-engineer.png';

    // Uniform locations
    const tLoc = {
      aPos: gl.getAttribLocation(trailProg, 'aPos'),
      uPrev: gl.getUniformLocation(trailProg, 'uPrev'),
      uDt: gl.getUniformLocation(trailProg, 'uDt'),
      uTime: gl.getUniformLocation(trailProg, 'uTime'),
      uAspect: gl.getUniformLocation(trailProg, 'uAspect'),
      uPrevPos: gl.getUniformLocation(trailProg, 'uPrevPos'),
      uCurrPos: gl.getUniformLocation(trailProg, 'uCurrPos'),
      uRadius: gl.getUniformLocation(trailProg, 'uRadius'),
      uBrushStrength: gl.getUniformLocation(trailProg, 'uBrushStrength'),
      uLocked: gl.getUniformLocation(trailProg, 'uLocked'),
      uIsMob: gl.getUniformLocation(trailProg, 'uIsMob')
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
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      vw = Math.max(320, rect.width);
      vh = Math.max(420, rect.height);
      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
    }

    resize();
    window.addEventListener('resize', resize);

    let time = 0;
    let lastNow = performance.now();
    let smoothPx = 0;
    let smoothPy = 0;
    let targetPx = 0;
    let targetPy = 0;

    // 'auto' | 'user' | 'locked'
    let mode = reducedMotion ? 'locked' : 'auto';
    let heroLocked = reducedMotion;
    let lastUserMoveAt = 0;
    let isTouchUser = false;

    // Periodic idle autonomous sweep cycles (tighter cadence & wider sweep on mobile)
    let cycleT = 0.0;
    let cycleIdx = 0;

    function getChoreoPos(idx, u) {
      const isMob = vw < 768;
      if (idx === 0) {
        // Wide L->R Goggles & Eyes S-pass extending out into background slipstream
        return {
          x: vw * (0.14 + 0.72 * u),
          y: vh * (isMob ? 0.56 : 0.42) + Math.sin(u * Math.PI * 1.45) * (vh * 0.055)
        };
      }
      if (idx === 1) {
        // Wide R->L Gore-Tex Collar & Jawline sweep
        return {
          x: vw * (0.86 - 0.72 * u),
          y: vh * (isMob ? 0.72 : 0.62) - Math.sin(u * Math.PI * 1.35) * (vh * 0.065)
        };
      }
      // Dual serpentine S-pass from goggles curving right & back down across collar
      const x = vw * (0.50 - 0.36 * Math.cos(u * Math.PI * 2.0));
      const y = vh * ((isMob ? 0.52 : 0.39) + u * 0.22);
      return { x, y };
    }

    const p0 = getChoreoPos(0, 0);
    let headX = p0.x;
    let headY = p0.y;
    let prevHeadX = p0.x;
    let prevHeadY = p0.y;
    let targetX = p0.x;
    let targetY = p0.y;
    let brushRadiusPx = 92;

    window.toggleHeroLock = function () {
      heroLocked = !heroLocked;
      if (heroLocked) {
        mode = 'locked';
      } else {
        mode = reducedMotion ? 'locked' : 'auto';
        cycleT = 0;
      }
      if (reducedMotion) render(performance.now());
      return heroLocked;
    };

    window.triggerHeroIntroSweep = function () {
      if (reducedMotion || heroLocked) return;
      mode = 'auto';
      cycleIdx = 0;
      cycleT = 0.0;
      const startP = getChoreoPos(0, 0);
      headX = startP.x;
      headY = startP.y;
      prevHeadX = startP.x;
      prevHeadY = startP.y;
      targetX = startP.x;
      targetY = startP.y;
    };

    function activateUserTarget(clientX, clientY, fromTouch) {
      if (heroLocked) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;

      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || x > vw || y < 0 || y > vh) return;

      lastUserMoveAt = performance.now();
      isTouchUser = !!fromTouch;
      targetPx = ((x / vw) - 0.5) * -14;
      targetPy = ((y / vh) - 0.5) * -8;

      if (mode !== 'user') {
        headX = x;
        headY = y;
        prevHeadX = x;
        prevHeadY = y;
        mode = 'user';
      }

      targetX = x;
      targetY = y;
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

    function render(now) {
      const currentNow = now || performance.now();
      const wallNow = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (currentNow - lastNow) / 1000));
      lastNow = currentNow;

      const sp = Math.max(0, Math.min(1, window.__heroShrinkProgress || 0));
      const interactiveAlpha = Math.max(0, 1 - sp * 5.0);

      const rect = canvas.getBoundingClientRect();
      const onScreen = rect.bottom > 0 && rect.top < window.innerHeight;
      const isMob = vw < 768;
      const cycleDur = isMob ? 2.6 : 3.5;
      const sweepDur = isMob ? 1.55 : 1.45;
      const idleTimeoutMs = isTouchUser ? 1100 : 2800;

      let brushStrength = 0.0;

      if (onScreen && !reducedMotion) {
        if (mode === 'user' && !heroLocked && wallNow - lastUserMoveAt > idleTimeoutMs) {
          mode = 'auto';
          isTouchUser = false;
          cycleIdx = (cycleIdx + 1) % 3;
          cycleT = 0.0;
          const restartP = getChoreoPos(cycleIdx, 0);
          headX = restartP.x;
          headY = restartP.y;
          prevHeadX = restartP.x;
          prevHeadY = restartP.y;
          targetX = restartP.x;
          targetY = restartP.y;
        }

        if (mode === 'auto' && sp <= 0.08) {
          const prevCycleT = cycleT;
          cycleT += dt;
          if (cycleT >= cycleDur) {
            cycleT = 0.0;
            cycleIdx = (cycleIdx + 1) % 3;
            const np = getChoreoPos(cycleIdx, 0);
            headX = np.x;
            headY = np.y;
            prevHeadX = np.x;
            prevHeadY = np.y;
            targetX = np.x;
            targetY = np.y;
          } else if (prevCycleT === 0 && cycleT > 0) {
            const np = getChoreoPos(cycleIdx, 0);
            headX = np.x;
            headY = np.y;
            prevHeadX = np.x;
            prevHeadY = np.y;
          }

          if (cycleT <= sweepDur) {
            const u = Math.min(1.0, cycleT / sweepDur);
            const choreoP = getChoreoPos(cycleIdx, u);
            targetX = choreoP.x;
            targetY = choreoP.y;
            targetPx = ((choreoP.x / vw) - 0.5) * -10;
            targetPy = ((choreoP.y / vh) - 0.5) * -6;

            prevHeadX = headX;
            prevHeadY = headY;
            const ease = 1 - Math.exp(-18 * dt);
            headX += (targetX - headX) * ease;
            headY += (targetY - headY) * ease;

            brushStrength = 0.65 + 0.35 * Math.sin(u * Math.PI);
            const targetR = isMob ? 76 : 88;
            brushRadiusPx += (targetR - brushRadiusPx) * (1 - Math.exp(-10 * dt));
          }
        } else if (mode === 'user' && sp <= 0.08) {
          prevHeadX = headX;
          prevHeadY = headY;
          const ease = 1 - Math.exp(-22 * dt);
          headX += (targetX - headX) * ease;
          headY += (targetY - headY) * ease;

          const moveDist = Math.hypot(headX - prevHeadX, headY - prevHeadY);
          const speedPxPerSec = moveDist / dt;
          const movingNow = (wallNow - lastUserMoveAt < 120) || moveDist > 1.2;
          if (movingNow) {
            brushStrength = 1.0;
            const targetR = isMob
              ? Math.max(66, Math.min(96, 68 + speedPxPerSec * 0.018))
              : Math.max(84, Math.min(122, 86 + speedPxPerSec * 0.024));
            brushRadiusPx += (targetR - brushRadiusPx) * (1 - Math.exp(-12 * dt));
          }
        }
      }

      if (onScreen) {
        const pEase = 1 - Math.exp(-6.0 * dt);
        smoothPx += (targetPx - smoothPx) * pEase;
        smoothPy += (targetPy - smoothPy) * pEase;

        const aspectVal = vw / Math.max(vh, 1);
        const prevPosX = prevHeadX / vw;
        const prevPosY = 1.0 - prevHeadY / vh;
        const currPosX = headX / vw;
        const currPosY = 1.0 - headY / vh;
        const radiusUv = brushRadiusPx / Math.max(vh, 1);
        const effBrush = sp <= 0.08 ? brushStrength : 0.0;
        const lockedFlag = heroLocked ? 1.0 : 0.0;
        const mobFlag = isMob ? 1.0 : 0.0;

        // Bind fullscreen quad once for both GPU passes
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);

        // PASS 1: Ping-pong Trail Simulation FBO (skip only if mobile FBO failed completeness)
        if (useFboTrail) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fboB.fbo);
          gl.viewport(0, 0, TRAIL_W, TRAIL_H);
          gl.useProgram(trailProg);
          gl.enableVertexAttribArray(tLoc.aPos);
          gl.vertexAttribPointer(tLoc.aPos, 2, gl.FLOAT, false, 0, 0);

          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, fboA.tex);
          gl.uniform1i(tLoc.uPrev, 0);
          gl.uniform1f(tLoc.uDt, dt);
          gl.uniform1f(tLoc.uTime, time);
          gl.uniform1f(tLoc.uAspect, aspectVal);
          gl.uniform2f(tLoc.uPrevPos, prevPosX, prevPosY);
          gl.uniform2f(tLoc.uCurrPos, currPosX, currPosY);
          gl.uniform1f(tLoc.uRadius, radiusUv);
          gl.uniform1f(tLoc.uBrushStrength, effBrush);
          gl.uniform1f(tLoc.uLocked, lockedFlag);
          gl.uniform1f(tLoc.uIsMob, mobFlag);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          const tmp = fboA;
          fboA = fboB;
          fboB = tmp;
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

        const mx = pointer.active ? pointer.x / Math.max(vw, 1) : headX / Math.max(vw, 1);
        const my = pointer.active ? pointer.y / Math.max(vh, 1) : headY / Math.max(vh, 1);

        const imgAspect = baseReady && baseImg.naturalHeight > 0
          ? baseImg.naturalWidth / baseImg.naturalHeight
          : 4 / 3;
        const scaleFactor = isMob ? 0.74 : (0.90 - sp * 0.16);
        const portH = scaleFactor;
        const portW = (portH * vh * imgAspect) / vw;
        const portLeft = 0.5 - portW * 0.5 + smoothPx / vw;
        const portBottom = (isMob ? 0.0 : sp * 0.14) - (smoothPy * 0.25) / vh;

        const auraScale = 1.032;
        const auraW = portW * auraScale;
        const auraH = portH * auraScale;
        const auraLeft = portLeft - (auraW - portW) * 0.5 + (smoothPx * 0.35) / vw;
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

      if (!reducedMotion) {
        time += dt * 0.65;
        requestAnimationFrame(render);
      }
    }

    render(performance.now());
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTopoBackground();
    initHeroRibbonReveal();
  });
})();
