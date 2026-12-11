/* ==========================================================================
   Lando Norris Motion, ScrollTrigger Choreography & Live Portfolio Data
   ========================================================================== */

(function () {
  'use strict';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouchMobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 992;
  const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';

  /* ------------------------------------------------------------------------
     1. Date-Gated Copy (preserved verbatim from original portfolio)
     ------------------------------------------------------------------------ */
  function applyDateGates(now = new Date()) {
    const reached = (iso) => {
      const [y, m, d] = iso.split('-').map(Number);
      return now >= new Date(y, m - 1, d);
    };
    document.querySelectorAll('[data-show-until]').forEach((el) => {
      el.hidden = reached(el.dataset.showUntil);
    });
    document.querySelectorAll('[data-show-from]').forEach((el) => {
      el.hidden = !reached(el.dataset.showFrom);
    });
  }

  /* ------------------------------------------------------------------------
     2. Lenis Smooth Scroll (Desktop Only) + Native Mobile Momentum Scroll
     ------------------------------------------------------------------------ */
  let lenis = null;

  function initSmoothScroll() {
    if (reducedMotion || isTouchMobile || typeof window.Lenis === 'undefined') return;
    lenis = new window.Lenis({
      lerp: 0.09,
      smoothWheel: true,
      wheelMultiplier: 1
    });

    if (typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
      lenis.on('scroll', window.ScrollTrigger.update);
      window.gsap.ticker.add((time) => {
        lenis.raf(time * 1000);
      });
      window.gsap.ticker.lagSmoothing(0);
    } else {
      const raf = (time) => {
        lenis.raf(time);
        requestAnimationFrame(raf);
      };
      requestAnimationFrame(raf);
    }
  }

  /* ------------------------------------------------------------------------
     3. Preloader Knockout SM Portal Zoom-Out Curtain
     ------------------------------------------------------------------------ */
  function initPreloader() {
    const preloader = document.querySelector('.preloader');
    if (!preloader) return;

    const cutout = document.getElementById('preloader-sm-cutout');
    const paths = Array.from(preloader.querySelectorAll('.preloader-sm-path'));
    const label = preloader.querySelector('.preloader-label');
    const heroCanvas = document.getElementById('hero-reveal-canvas');

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      preloader.classList.add('is-done');
      preloader.style.display = 'none';
      if (heroCanvas && !reducedMotion && typeof window.gsap !== 'undefined') {
        window.gsap.fromTo(heroCanvas, { scale: 1.015 }, {
          scale: 1,
          duration: 0.7,
          ease: 'power3.out'
        });
      }
      if (typeof window.triggerHeroIntroSweep === 'function') {
        window.triggerHeroIntroSweep();
      }
      if (typeof window.ScrollTrigger !== 'undefined') {
        window.ScrollTrigger.refresh();
      }
    };

    if (reducedMotion || typeof window.gsap === 'undefined') {
      setTimeout(finish, 300);
      return;
    }

    const zoom = { s: 0.28 };
    const applyZoom = () => {
      if (cutout) {
        cutout.setAttribute(
          'transform',
          `translate(506 500) scale(${zoom.s.toFixed(3)}) translate(-506 -500)`
        );
      }
      const sw = zoom.s > 4 ? (14 + Math.min(26, (zoom.s - 4) * 0.9)).toFixed(2) : '14';
      for (let i = 0; i < paths.length; i++) {
        paths[i].setAttribute('stroke-width', sw);
      }
    };
    applyZoom();

    const tl = window.gsap.timeline({
      onComplete: finish
    });

    tl.to(zoom, {
      s: 0.56,
      duration: 0.42,
      ease: 'power2.out',
      onUpdate: applyZoom
    });

    if (label) {
      tl.to(label, {
        opacity: 0,
        duration: 0.22,
        ease: 'power2.out'
      }, '+=0.12');
    }

    tl.to(zoom, {
      s: 60,
      duration: 0.98,
      ease: 'power3.in',
      onUpdate: applyZoom
    }, label ? '<' : '+=0.12');

    tl.to(preloader, {
      opacity: 0,
      duration: 0.18,
      ease: 'none'
    }, '-=0.18');

    // Hard fallback safety
    setTimeout(finish, 2400);
  }

  /* ------------------------------------------------------------------------
     4. Navbar Theme Morph, Scroll Scale & Fullscreen Menu Overlay
     ------------------------------------------------------------------------ */
  function initNavigation() {
    const nav = document.querySelector('.nav');
    const ham = document.getElementById('nav-ham');
    const menu = document.getElementById('nav-menu');
    const menuLinks = Array.from(document.querySelectorAll('.nav-menu-link'));
    const menuCards = Array.from(document.querySelectorAll('.nav-menu-card'));

    if (!nav) return;

    const onScroll = () => {
      const scrolled = window.scrollY > 80;
      nav.classList.toggle('is-scrolled', scrolled);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    // Deterministic Nav Theme Sync based on actual section under fixed navbar (y = 36px)
    const themeTargets = Array.from(document.querySelectorAll('[data-section-theme], #experience'));
    function syncNavTheme() {
      if (menu && menu.classList.contains('is-open')) {
        nav.dataset.navTheme = 'light';
        return;
      }
      const probeY = 36;
      for (let i = themeTargets.length - 1; i >= 0; i--) {
        const el = themeTargets[i];
        const rect = el.getBoundingClientRect();
        if (rect.top <= probeY && rect.bottom > probeY) {
          let theme = el.dataset.sectionTheme;
          if (!theme && el.id === 'experience') {
            const bg = getComputedStyle(el).backgroundColor;
            const m = bg.match(/\d+/g);
            if (m && m.length >= 3) {
              const lum = (Number(m[0]) * 299 + Number(m[1]) * 587 + Number(m[2]) * 114) / 1000;
              theme = lum > 135 ? 'light' : 'dark';
            } else {
              theme = 'dark';
            }
          }
          if (el.id === 'home') {
            theme = (window.__heroShrinkProgress || 0) > 0.14 ? 'dark' : 'light';
          }
          if (theme) {
            nav.dataset.navTheme = theme === 'dark' ? 'light' : 'dark';
            document.documentElement.dataset.topoTheme = theme;
          }
          break;
        }
      }
    }

    let navRaf = 0;
    function scheduleNavSync() {
      if (navRaf) return;
      navRaf = requestAnimationFrame(() => {
        navRaf = 0;
        syncNavTheme();
      });
    }

    window.addEventListener('scroll', scheduleNavSync, { passive: true });
    if (lenis) lenis.on('scroll', scheduleNavSync);
    syncNavTheme();

    function setMenuOpen(open) {
      if (!menu || !ham) return;
      ham.classList.toggle('is-open', open);
      ham.setAttribute('aria-expanded', open ? 'true' : 'false');
      menu.classList.toggle('is-open', open);
      menu.setAttribute('aria-hidden', open ? 'false' : 'true');
      document.body.classList.toggle('menu-is-open', open);

      if (open) {
        nav.dataset.prevTheme = nav.dataset.navTheme || 'dark';
        nav.dataset.navTheme = 'light';
        if (lenis) lenis.stop();
      } else {
        if (nav.dataset.prevTheme) nav.dataset.navTheme = nav.dataset.prevTheme;
        if (lenis) lenis.start();
      }
    }

    if (ham) {
      ham.addEventListener('click', () => {
        setMenuOpen(!menu.classList.contains('is-open'));
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menu && menu.classList.contains('is-open')) {
        setMenuOpen(false);
      }
    });

    // Hovering menu links lights up corresponding 2x2 editorial photo card
    menuLinks.forEach((link, idx) => {
      link.addEventListener('mouseenter', () => {
        const cardIndex = idx % Math.max(menuCards.length, 1);
        menuCards.forEach((c, ci) => c.classList.toggle('is-lit', ci === cardIndex));
        menuLinks.forEach((l) => l.classList.toggle('is-active', l === link));
      });

      link.addEventListener('click', (e) => {
        const action = link.dataset.action;
        const href = link.getAttribute('href');
        if (action === 'open-luma') {
          e.preventDefault();
          setMenuOpen(false);
          if (typeof window.openLumaChat === 'function') window.openLumaChat();
          return;
        }
        if (href && href.startsWith('#')) {
          e.preventDefault();
          setMenuOpen(false);
          const target = document.querySelector(href);
          if (target) {
            setTimeout(() => {
              if (lenis) lenis.scrollTo(target, { duration: 1.1 });
              else target.scrollIntoView({ behavior: 'smooth' });
            }, 220);
          }
        }
      });
    });

    // Global smooth anchors
    document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
      if (anchor.classList.contains('nav-menu-link')) return;
      anchor.addEventListener('click', (e) => {
        const href = anchor.getAttribute('href');
        if (!href || href === '#') return;
        const target = document.querySelector(href);
        if (!target) return;
        e.preventDefault();
        if (lenis) lenis.scrollTo(target, { duration: 1.1 });
        else target.scrollIntoView({ behavior: 'smooth' });
      });
    });
  }

  /* ------------------------------------------------------------------------
     4B. Hero Scroll-Back Shrink Over 2-Row Giant Dark Marquee (1:1 Lando)
     ------------------------------------------------------------------------ */
  function initHeroScrollBack() {
    const hero = document.getElementById('home');
    const stageCard = document.querySelector('.hero-stage-card');
    const cornerWidget = document.querySelector('.hero-corner-widget');
    const scrollHint = document.querySelector('.hero-scroll-hint');
    const disappearTop = document.querySelector('.hero-disappear-top');
    const disappearSig = document.querySelector('.hero-disappear-signature');
    const mobileLockBtn = document.getElementById('hero-mobile-lock');
    const nav = document.querySelector('.nav');

    if (mobileLockBtn) {
      mobileLockBtn.addEventListener('click', () => {
        if (typeof window.toggleHeroLock === 'function') {
          const locked = window.toggleHeroLock();
          mobileLockBtn.classList.toggle('is-locked', locked);
          const lbl = mobileLockBtn.querySelector('.hero-lock-label');
          if (lbl) lbl.textContent = locked ? 'LOCKED' : 'TAP TO LOCK';
        }
      });
    }

    window.__heroShrinkProgress = 0;
    if (!hero || !stageCard || typeof window.gsap === 'undefined' || typeof window.ScrollTrigger === 'undefined') return;

    const sigPaths = disappearSig ? Array.from(disappearSig.querySelectorAll('path')) : [];
    sigPaths.forEach((p) => {
      const len = (p.getTotalLength ? p.getTotalLength() : 1200) + 16;
      p.style.strokeDasharray = `${len}`;
      p.style.strokeDashoffset = `${len}`;
    });
    if (disappearSig) window.gsap.set(disappearSig, { opacity: 0 });

    const mm = window.gsap.matchMedia();
    mm.add('(min-width: 992px)', () => {
      const clipState = { y: 0, x: 0, r: 0, scale: 1, bright: 1, gray: 0, opacity: 1 };
      const applyStageClip = () => {
        stageCard.style.clipPath = `inset(${clipState.y.toFixed(2)}% ${clipState.x.toFixed(2)}% round ${clipState.r.toFixed(1)}px)`;
        stageCard.style.transform = `scale(${clipState.scale.toFixed(4)})`;
        stageCard.style.filter = `brightness(${clipState.bright.toFixed(3)}) grayscale(${clipState.gray.toFixed(3)})`;
        stageCard.style.opacity = `${clipState.opacity.toFixed(3)}`;
      };
      applyStageClip();

      const tl = window.gsap.timeline({
        scrollTrigger: {
          trigger: hero,
          pin: '.home-hero-sticky',
          pinSpacing: true,
          anticipatePin: 1,
          start: 'top top',
          end: '+=240%',
          scrub: 0.65,
          invalidateOnRefresh: true,
          onUpdate: (self) => {
            const p = self.progress;
            const shrinkP = Math.max(0, Math.min(1, (p - 0.04) / 0.32));
            window.__heroShrinkProgress = shrinkP;
            const isDarkBg = shrinkP > 0.14;
            if (nav && !document.body.classList.contains('menu-is-open')) {
              nav.dataset.navTheme = isDarkBg ? 'light' : 'dark';
            }
            document.documentElement.dataset.topoTheme = isDarkBg ? 'dark' : 'light';
          }
        }
      });

      if (cornerWidget) {
        tl.to(cornerWidget, { opacity: 0, y: 18, duration: 0.14, ease: 'power2.out' }, 0);
      }
      if (scrollHint) {
        tl.to(scrollHint, { opacity: 0, y: 18, duration: 0.14, ease: 'power2.out' }, 0);
      }

      // Phase 1: Frame full-bleed stage cleanly into centered stone-grey card
      tl.to(
        clipState,
        { y: 14, x: 18, r: 4, scale: 0.94, bright: 0.96, gray: 0.06, duration: 0.32, ease: 'power2.inOut', onUpdate: applyStageClip },
        0.04
      );

      // Phase 2: Shrink steadily & transition toward monochrome while SM + Neon Signature slash across
      tl.to(
        clipState,
        { y: 20, x: 24, r: 4, scale: 0.62, bright: 0.50, gray: 0.78, duration: 0.34, ease: 'none', onUpdate: applyStageClip },
        0.36
      );

      if (disappearTop) {
        tl.to(disappearTop, { opacity: 1, duration: 0.14, ease: 'power2.out' }, 0.38);
      }
      if (disappearSig) {
        tl.to(disappearSig, { opacity: 1, scale: 1, duration: 0.04 }, 0.40);
      }
      if (sigPaths.length) {
        tl.to(sigPaths, { strokeDashoffset: 0, stagger: 0.05, duration: 0.24, ease: 'power2.out' }, 0.42);
      }

      // Phase 3: Continuous recession all the way down to infinity vanishing point
      tl.to(
        clipState,
        { scale: 0.001, bright: 0.25, gray: 1, duration: 0.29, ease: 'power2.in', onUpdate: applyStageClip },
        0.70
      );
      tl.to(
        clipState,
        { opacity: 0, duration: 0.06, ease: 'none', onUpdate: applyStageClip },
        0.94
      );
      if (disappearTop) {
        tl.to(disappearTop, { opacity: 0, scale: 0.72, duration: 0.17, ease: 'power2.in' }, 0.78);
      }
      if (disappearSig) {
        tl.to(disappearSig, { opacity: 0, scale: 0.45, duration: 0.17, ease: 'power2.in' }, 0.78);
      }

      return () => {
        window.__heroShrinkProgress = 0;
        stageCard.style.clipPath = '';
        stageCard.style.transform = '';
        stageCard.style.filter = '';
        stageCard.style.opacity = '';
      };
    });
  }

  /* ------------------------------------------------------------------------
     5. Signature Per-Line Block-Wipe Text Reveals (.block-reveal)
     ------------------------------------------------------------------------ */
  function initBlockReveals() {
    if (reducedMotion || typeof window.gsap === 'undefined' || typeof window.ScrollTrigger === 'undefined') return;

    const blocks = document.querySelectorAll('.block-reveal');
    const mm = window.gsap.matchMedia();

    const buildBlockTimeline = (block, triggerCfg) => {
      const lines = block.querySelectorAll('.reveal-line');
      if (!lines.length) return;

      const texts = Array.from(lines).map((l) => l.querySelector('.reveal-text')).filter(Boolean);
      const wipes = Array.from(lines).map((l) => l.querySelector('.reveal-wipe')).filter(Boolean);

      window.gsap.set(texts, { opacity: 0 });
      window.gsap.set(wipes, { scaleX: 0, transformOrigin: 'left center' });

      const tl = window.gsap.timeline({ scrollTrigger: triggerCfg });
      lines.forEach((line, i) => {
        const text = line.querySelector('.reveal-text');
        const wipe = line.querySelector('.reveal-wipe');
        if (!text || !wipe) return;
        const offset = i * 0.14;
        tl.to(wipe, {
          scaleX: 1,
          duration: 0.32,
          ease: 'power2.inOut'
        }, offset)
          .set(text, { opacity: 1 }, offset + 0.28)
          .set(wipe, { transformOrigin: 'right center' }, offset + 0.30)
          .to(wipe, {
            scaleX: 0,
            duration: 0.36,
            ease: 'power2.out'
          }, offset + 0.30);
      });
    };

    mm.add('(min-width: 992px)', () => {
      blocks.forEach((block) => {
        buildBlockTimeline(block, {
          trigger: block,
          start: 'top 92%',
          end: 'top 42%',
          scrub: 0.35
        });
      });
    });

    mm.add('(max-width: 991px)', () => {
      blocks.forEach((block) => {
        buildBlockTimeline(block, {
          trigger: block,
          start: 'top 92%',
          once: true
        });
      });
    });
  }

  /* ------------------------------------------------------------------------
     6. Pinned Horizontal Career Track + Theme Transition (#1b1e16 -> #8e9087 -> #f4f5ef)
     ------------------------------------------------------------------------ */
  function initHorizontalTrack() {
    const section = document.getElementById('experience');
    const track = document.getElementById('horizontal-track');
    const nav = document.querySelector('.nav');
    if (!section || !track || typeof window.gsap === 'undefined' || typeof window.ScrollTrigger === 'undefined') return;

    const sigPaths = section.querySelectorAll('.h-signature-svg path');
    sigPaths.forEach((p) => {
      const len = p.getTotalLength ? p.getTotalLength() : 420;
      p.style.strokeDasharray = `${len}`;
      p.style.strokeDashoffset = `${len}`;
    });

    const mm = window.gsap.matchMedia();
    mm.add('(min-width: 992px)', () => {
      const getDistance = () => Math.max(0, track.scrollWidth - window.innerWidth + 140);

      const tl = window.gsap.timeline({
        scrollTrigger: {
          trigger: section,
          pin: '.horizontal-pin-sticky',
          pinSpacing: true,
          anticipatePin: 1,
          start: 'top top',
          end: () => `+=${Math.max(1200, getDistance() * 1.15)}`,
          scrub: 0.9,
          invalidateOnRefresh: true,
          onUpdate: (self) => {
            const p = self.progress;
            // Interpolate background: dark-green (#1b1e16) -> sage-grey (#8e9087) -> off-white (#f4f5ef)
            let r, g, b;
            if (p < 0.5) {
              const t = p * 2;
              r = Math.round(27 + (142 - 27) * t);
              g = Math.round(30 + (144 - 30) * t);
              b = Math.round(22 + (135 - 22) * t);
            } else {
              const t = (p - 0.5) * 2;
              r = Math.round(142 + (244 - 142) * t);
              g = Math.round(144 + (245 - 144) * t);
              b = Math.round(135 + (239 - 135) * t);
            }
            section.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;

            const isLight = p > 0.52;
            section.style.color = isLight ? '#1b1e16' : '#f4f5ef';
            if (nav) nav.dataset.navTheme = isLight ? 'dark' : 'light';
            document.documentElement.dataset.topoTheme = isLight ? 'light' : 'dark';
          }
        }
      });

      tl.to(track, {
        x: () => -getDistance(),
        ease: 'none'
      }, 0);

      if (sigPaths.length) {
        tl.to(sigPaths, {
          strokeDashoffset: 0,
          ease: 'none',
          duration: 0.25
        }, 0.04);
      }

      return () => {
        section.style.backgroundColor = '';
        section.style.color = '';
      };
    });
  }

  /* ------------------------------------------------------------------------
     7. Split Showcase (CORE SYSTEMS / APPLIED AI LABS + Smooth Curtain Reveal)
     ------------------------------------------------------------------------ */
  function initSplitShowcase() {
    const split = document.getElementById('skills');
    if (!split || typeof window.gsap === 'undefined' || typeof window.ScrollTrigger === 'undefined') return;

    const edgeLeft = split.querySelector('.split-edge-left');
    const edgeRight = split.querySelector('.split-edge-right');
    const leftCol = split.querySelector('.split-col:first-child');
    const rightCol = split.querySelector('.split-col:last-child');
    const splashWord = split.querySelector('.split-splash-word');
    const risingPanel = split.querySelector('.split-rising-panel');
    const risingImg = risingPanel ? risingPanel.querySelector('img') : null;

    const mm = window.gsap.matchMedia();
    mm.add('(min-width: 992px)', () => {
      if (reducedMotion) {
        if (splashWord) window.gsap.set(splashWord, { clipPath: 'inset(0 0% 0 0)' });
        return;
      }

      const entranceTl = window.gsap.timeline({
        scrollTrigger: {
          trigger: split,
          start: 'top 88%',
          end: 'top 10%',
          scrub: 0.55,
          invalidateOnRefresh: true
        }
      });

      if (edgeLeft) {
        entranceTl.fromTo(edgeLeft, { xPercent: -26, opacity: 0.4 }, { xPercent: 0, opacity: 1, ease: 'power2.out' }, 0);
      }
      if (edgeRight) {
        entranceTl.fromTo(edgeRight, { xPercent: 26, opacity: 0.4 }, { xPercent: 0, opacity: 1, ease: 'power2.out' }, 0);
      }
      if (leftCol) {
        entranceTl.fromTo(leftCol, { x: -42 }, { x: 0, ease: 'power2.out' }, 0);
      }
      if (rightCol) {
        entranceTl.fromTo(rightCol, { x: 42 }, { x: 0, ease: 'power2.out' }, 0);
      }
      if (splashWord) {
        entranceTl.fromTo(splashWord, { clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)', ease: 'power2.out' }, 0.15);
      }

      if (risingPanel && risingImg) {
        window.gsap.fromTo(
          risingImg,
          { yPercent: -6, scale: 1.06 },
          {
            yPercent: 6,
            scale: 1.0,
            ease: 'none',
            scrollTrigger: {
              trigger: risingPanel,
              start: 'top bottom',
              end: 'bottom top',
              scrub: 0.6
            }
          }
        );
      }
    });
  }

  /* ------------------------------------------------------------------------
     8. Luma AI Spotlight Parallax Collage (Desktop Only)
     ------------------------------------------------------------------------ */
  function initSpotlightParallax() {
    const spotlight = document.querySelector('.s-spotlight');
    if (!spotlight || reducedMotion || typeof window.gsap === 'undefined' || typeof window.ScrollTrigger === 'undefined') return;

    const mm = window.gsap.matchMedia();
    mm.add('(min-width: 992px)', () => {
      const items = [
        { el: spotlight.querySelector('.collage-main'), y: -28 },
        { el: spotlight.querySelector('.collage-gold-card'), y: -62 },
        { el: spotlight.querySelector('.collage-float-left'), y: 45 },
        { el: spotlight.querySelector('.collage-float-center'), y: -42 },
        { el: spotlight.querySelector('.collage-sticker'), y: -74 }
      ];

      items.forEach((item) => {
        if (!item.el) return;
        window.gsap.to(item.el, {
          y: item.y,
          ease: 'none',
          scrollTrigger: {
            trigger: spotlight,
            start: 'top bottom',
            end: 'bottom top',
            scrub: 0.7
          }
        });
      });
    });
  }

  /* ------------------------------------------------------------------------
     9. Experience & Stack Marquee + Huge Neon Brush + Scroll Velocity
     ------------------------------------------------------------------------ */
  function initMarquees() {
    const marqueeSection = document.querySelector('.s-marquee');
    if (marqueeSection && typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
      const splashWrap = marqueeSection.querySelector('.marquee-splash-wrap');
      if (splashWrap) {
        const mmSplash = window.gsap.matchMedia();
        mmSplash.add('(min-width: 992px)', () => {
          window.gsap.fromTo(
            splashWrap,
            { clipPath: 'inset(0 100% 0 0)' },
            {
              clipPath: 'inset(0 0% 0 0)',
              ease: 'power2.out',
              scrollTrigger: {
                trigger: marqueeSection,
                start: 'top 85%',
                end: 'center 42%',
                scrub: 0.6
              }
            }
          );
        });
      }
    }

    if (reducedMotion || typeof window.gsap === 'undefined') return;

    const tracks = document.querySelectorAll('[data-marquee-track]');
    tracks.forEach((track) => {
      const dir = track.dataset.marqueeDirection === 'left' ? -1 : 1;
      const baseDuration = parseFloat(track.dataset.marqueeSpeed || '28');

      // Ensure seamless loop: start at -50% when scrolling right
      if (dir === 1) {
        window.gsap.set(track, { xPercent: -50 });
      }

      const tween = window.gsap.to(track, {
        xPercent: dir === 1 ? 0 : -50,
        duration: baseDuration,
        ease: 'none',
        repeat: -1
      });

      if (typeof window.ScrollTrigger !== 'undefined') {
        const mmVel = window.gsap.matchMedia();
        mmVel.add('(min-width: 992px)', () => {
          window.ScrollTrigger.create({
            trigger: track,
            start: 'top bottom',
            end: 'bottom top',
            onUpdate: (self) => {
              const vel = Math.min(3.5, Math.abs(self.getVelocity()) / 450);
              tween.timeScale(1 + vel);
            }
          });
        });
      }
    });
  }

  /* ------------------------------------------------------------------------
     10. Featured Projects Curved Headline + Wide 7-Card Symmetrical Rainbow Fan
     ------------------------------------------------------------------------ */
  function initWritingStack() {
    const section = document.getElementById('featured-projects');
    const stage = document.getElementById('projects-fan-stage');
    if (!section || !stage) return;

    const cards = Array.from(stage.querySelectorAll('.writing-card'));
    if (!cards.length) return;

    const centerIndex = Math.floor(cards.length / 2);
    let currentFan = 1;
    let hoveredIndex = -1;

    function layoutFan(fan, hoverIdx) {
      if (window.innerWidth < 992) return;
      const spreadX = Math.min(168, window.innerWidth * 0.114);
      cards.forEach((card, i) => {
        const d = i - centerIndex; // -3..+3
        let pushX = 0;
        if (hoverIdx !== -1 && i !== hoverIdx) {
          pushX = i < hoverIdx ? -32 : 32;
        }
        const isHovered = i === hoverIdx;
        const tx = (d * spreadX + pushX) * fan;
        const ty = ((d * d) * 14 * fan) + (isHovered ? -22 : 0);
        const rot = (isHovered ? d * 1.4 : d * 6.8) * fan;
        const sc = isHovered ? 1.05 : (1 - Math.abs(d) * 0.052);
        const z = isHovered ? 30 : (12 - Math.abs(d));

        card.style.zIndex = String(z);
        card.style.transform = `translate3d(${tx}px, ${ty}px, 0) rotate(${rot}deg) scale(${sc})`;
      });
    }

    cards.forEach((card, i) => {
      card.addEventListener('mouseenter', () => {
        hoveredIndex = i;
        cards.forEach((c) => { c.style.transition = 'transform 0.45s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.4s ease, border-color 0.35s ease'; });
        layoutFan(currentFan, hoveredIndex);
      });
      card.addEventListener('mouseleave', () => {
        hoveredIndex = -1;
        layoutFan(currentFan, -1);
      });
    });

    window.addEventListener('resize', () => layoutFan(currentFan, hoveredIndex));

    if (!reducedMotion && typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
      const oval = section.querySelector('.writing-oval-wrap');
      const mm = window.gsap.matchMedia();
      mm.add('(min-width: 992px)', () => {
        if (oval) {
          window.gsap.fromTo(
            oval,
            { clipPath: 'ellipse(54% 58% at 50% 28%)' },
            {
              clipPath: 'ellipse(74% 72% at 50% 24%)',
              ease: 'none',
              scrollTrigger: {
                trigger: section,
                start: 'top 80%',
                end: 'top 25%',
                scrub: 0.7
              }
            }
          );
        }
        currentFan = 0.08;
        layoutFan(currentFan, -1);
        const proxy = { f: 0.08 };
        window.gsap.to(proxy, {
          f: 1,
          ease: 'none',
          scrollTrigger: {
            trigger: stage,
            start: 'top 86%',
            end: 'center 52%',
            scrub: 0.7,
            onUpdate: () => {
              currentFan = proxy.f;
              layoutFan(currentFan, hoveredIndex);
            }
          }
        });
      });
    } else {
      layoutFan(1, -1);
    }
  }

  /* ------------------------------------------------------------------------
     11. Footer Signature Reveal, HOF Stagger & Luma Toggle Footer Clearance
     ------------------------------------------------------------------------ */
  function initFooterSignature() {
    const footer = document.querySelector('.s-footer');
    const lumaToggle = document.getElementById('luma-toggle');
    if (!footer || typeof window.gsap === 'undefined' || typeof window.ScrollTrigger === 'undefined') return;

    const sigPaths = footer.querySelectorAll('.footer-signature path');
    sigPaths.forEach((p) => {
      const len = p.getTotalLength ? p.getTotalLength() : 420;
      p.style.strokeDasharray = `${len}`;
      p.style.strokeDashoffset = `${len}`;
    });

    window.gsap.to(sigPaths, {
      strokeDashoffset: 0,
      duration: 1.0,
      ease: 'power3.out',
      scrollTrigger: {
        trigger: footer,
        start: 'top 75%',
        once: true
      }
    });

    if (lumaToggle) {
      window.ScrollTrigger.create({
        trigger: footer,
        start: 'top bottom',
        end: 'bottom bottom',
        onEnter: () => lumaToggle.classList.add('is-near-footer'),
        onLeaveBack: () => lumaToggle.classList.remove('is-near-footer')
      });
    }

    const hofCards = document.querySelectorAll('.hof-card');
    if (hofCards.length && !reducedMotion) {
      window.gsap.from(hofCards, {
        y: 36,
        opacity: 0,
        duration: 0.65,
        stagger: 0.05,
        ease: 'power3.out',
        clearProps: 'transform',
        scrollTrigger: {
          trigger: '.hof-grid',
          start: 'top 86%',
          once: true
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     12. Live LeetCode & GitHub Habits Fetching (preserved from script.js)
     ------------------------------------------------------------------------ */
  function animateNumber(el, target) {
    if (!el || isNaN(target)) return;
    if (reducedMotion) {
      el.textContent = String(target);
      return;
    }
    const start = performance.now();
    const duration = 1200;
    const step = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = String(Math.round(target * eased));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  async function fetchHabitsStats() {
    // LeetCode
    try {
      const query = `
        query userProfileUserQuestionProgressV2($userSlug: String!) {
          userProfileUserQuestionProgressV2(userSlug: $userSlug) {
            numAcceptedQuestions { count difficulty }
          }
        }
      `;
      const res = await fetch(`${SERVER_URL}/leetcode/proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          variables: { userSlug: 'samarthmahendra' },
          operationName: 'userProfileUserQuestionProgressV2'
        })
      });
      const json = await res.json();
      const accepted = json?.data?.userProfileUserQuestionProgressV2?.numAcceptedQuestions;
      if (Array.isArray(accepted)) {
        let easy = 0, med = 0, hard = 0;
        accepted.forEach((item) => {
          if (item.difficulty === 'EASY') easy = item.count;
          else if (item.difficulty === 'MEDIUM') med = item.count;
          else if (item.difficulty === 'HARD') hard = item.count;
        });
        const total = easy + med + hard;
        if (total > 0) {
          animateNumber(document.getElementById('lc-total'), total);
          const breakdown = document.getElementById('lc-breakdown');
          if (breakdown) breakdown.textContent = `${easy} easy · ${med} medium · ${hard} hard`;
        }
      }
    } catch (_) {
      const lcTotal = document.getElementById('lc-total');
      if (lcTotal && lcTotal.textContent === '—') lcTotal.textContent = '397';
    }

    // GitHub
    try {
      const accounts = Array.from(document.querySelectorAll('.habit-accounts a'))
        .map((a) => {
          try { return new URL(a.href).pathname.split('/')[1]; } catch { return ''; }
        })
        .filter(Boolean);
      const q = accounts.length ? `?usernames=${encodeURIComponent(accounts.join(','))}` : '';
      const res = await fetch(`${SERVER_URL}/github/stats${q}`);
      if (!res.ok) throw new Error('GitHub proxy error');
      const gh = await res.json();
      const total = gh.past_5_years_contributions || 0;
      if (total > 0) {
        animateNumber(document.getElementById('gh-total-contributions'), total);
      }
      const sub = document.getElementById('gh-sub');
      if (sub) {
        const repos = gh.repos || '80+';
        const langs = (gh.top_languages || ['Python', 'Java', 'C++']).slice(0, 3).join(', ');
        sub.textContent = `${repos} repos · top langs: ${langs}`;
      }
    } catch (_) {
      const ghEl = document.getElementById('gh-total-contributions');
      if (ghEl && ghEl.textContent === '—') ghEl.textContent = '3.9k+';
    }
  }

  /* ------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */
  document.addEventListener('DOMContentLoaded', () => {
    applyDateGates();
    const yearEl = document.getElementById('year');
    if (yearEl) yearEl.textContent = String(new Date().getFullYear());

    if (typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
      window.gsap.registerPlugin(window.ScrollTrigger);
    }

    initSmoothScroll();
    initPreloader();
    initNavigation();
    initHeroScrollBack();
    initBlockReveals();
    initHorizontalTrack();
    initSplitShowcase();
    initSpotlightParallax();
    initMarquees();
    initWritingStack();
    initFooterSignature();
    fetchHabitsStats();

    if (typeof window.ScrollTrigger !== 'undefined') {
      window.ScrollTrigger.sort();
      window.ScrollTrigger.refresh();
    }
  });
})();
