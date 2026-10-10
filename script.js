document.addEventListener('DOMContentLoaded', function () {
    // Date-gated copy: [data-show-until] shows before its date and
    // [data-show-from] on or after it, so time-sensitive text like "Incoming"
    // retires itself without an edit. Compared at the visitor's local
    // midnight, not UTC, so the switch lands on the named day in every
    // timezone -- new Date('2026-10-12') would be the evening before in the US.
    function applyDateGates(now = new Date()) {
        const reached = iso => {
            const [y, m, d] = iso.split('-').map(Number);
            return now >= new Date(y, m - 1, d);
        };
        document.querySelectorAll('[data-show-until]').forEach(el => {
            el.hidden = reached(el.dataset.showUntil);
        });
        document.querySelectorAll('[data-show-from]').forEach(el => {
            el.hidden = !reached(el.dataset.showFrom);
        });
    }

    // The next of those dates still to come, or null.
    function nextDateGate(now = new Date()) {
        const days = Array.from(document.querySelectorAll('[data-show-until], [data-show-from]'), el => {
            const [y, m, d] = (el.dataset.showUntil || el.dataset.showFrom).split('-').map(Number);
            return new Date(y, m - 1, d);
        }).filter(day => day > now);
        return days.length ? new Date(Math.min(...days)) : null;
    }

    // Checked on load, again the moment the next date begins, and whenever
    // the tab comes back into view, so a page left open overnight switches
    // too. A timer can't wait more than about 24 days and drifts while a
    // laptop sleeps, so it never waits more than a day.
    let dateGateTimer = null;
    function watchDateGates() {
        applyDateGates();
        clearTimeout(dateGateTimer);
        const next = nextDateGate();
        if (next) {
            const wait = Math.min(next - Date.now() + 1000, 24 * 60 * 60 * 1000);
            dateGateTimer = setTimeout(watchDateGates, Math.max(wait, 1000));
        }
    }
    watchDateGates();
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) watchDateGates();
    });
    window.addEventListener('pageshow', watchDateGates);

    // Keep the chat button off the content a visitor lands on. What sits
    // under its corner depends on screen size, zoom and browser chrome, so no
    // fixed offset works everywhere, and device detection goes stale with
    // every new screen. Instead, measure the real layout: find the text, icons
    // and controls on the first screen, and if any sit under the button's
    // resting spot, lift it just clear of them. As they scroll away it follows
    // them, then settles back into its corner. Content further down is left
    // alone and scrolls under the button like under any floating control.
    function keepChatButtonClear() {
        const button = document.getElementById('chatbot-toggle');
        const main = document.querySelector('main');
        if (!button || !main) return;
        // Text and icons under the button read as broken. Clipping the edge
        // of a button or chip is only untidy, so those are given up first
        // when no clear spot is close enough; images and card backgrounds
        // are fine to float over.
        const CONTROLS = 'a, button, input, select, textarea, [role="button"], ' +
            '.hero-status-chip, .hero-floating-chip';
        const GAP = 10;            // clearance kept once the button has to move
        const MAX_LIFT = 0.25;     // of the screen height; a clear spot further up doesn't count
        let marks = [];            // first-screen content, in page coordinates
        let dodge = null;          // the marks the button keeps clear of, or null
        let lift = 0;
        let stale = true;
        let queued = false;

        const measure = () => {
            // offsetTop/Left give the resting spot: they ignore the lift, so a
            // lift still animating can't skew the measurement.
            const left = button.offsetLeft - GAP;
            const right = button.offsetLeft + button.offsetWidth + GAP;
            const y = scrollY, screen = innerHeight;
            const range = document.createRange();
            marks = [];
            const add = (r, hard) => {
                if (r.width > 1 && r.height > 1 && r.left < right && r.right > left && r.top + y < screen) {
                    marks.push({ top: r.top + y, bottom: r.bottom + y, left: r.left, right: r.right, hard });
                }
            };
            for (const section of main.children) {
                const box = section.getBoundingClientRect();
                if (!box.height) continue;
                if (box.top + y >= screen) break;
                const each = (selector, mark) =>
                    section.querySelectorAll(selector).forEach(el => mark(el.getBoundingClientRect()));
                // Cards are judged by what's in them, not by their outline.
                each(CONTROLS, r => r.height <= 64 && add(r, false));
                each('i, svg', r => r.height <= 64 && add(r, true));
                each('[data-keep-clear]', r => add(r, true));
                const text = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
                while (text.nextNode()) {
                    if (!text.currentNode.data.trim()) continue;
                    range.selectNodeContents(text.currentNode);
                    for (const r of range.getClientRects()) add(r, true);
                }
            }
        };

        // Smallest lift that clears every mark in `list` with the page
        // scrolled to `y`, or Infinity if there's none within `limit`.
        // Clearing one mark can land on the next one up, so keep climbing.
        const clearance = (list, y, limit) => {
            const top = button.offsetTop + y, bottom = top + button.offsetHeight;
            const left = button.offsetLeft, right = left + button.offsetWidth;
            // Only move for something actually underneath, not merely close.
            if (!list.some(m => m.top < bottom && m.bottom > top && m.left < right && m.right > left)) return 0;
            let next = 0;
            while (next <= limit) {
                const hit = list.filter(m => m.top < bottom - next + GAP && m.bottom > top - next - GAP);
                if (!hit.length) return next;
                next = bottom - Math.min(...hit.map(m => m.top)) + GAP;
            }
            return Infinity;
        };

        const update = () => {
            queued = false;
            if (!button.offsetWidth) return;              // hidden while the chat is open
            if (stale) {
                measure();
                stale = false;
                // Decide on the landing view: clear everything if that's
                // close, else at least the text and icons, else stay put.
                const limit = innerHeight * MAX_LIFT;
                dodge = [marks, marks.filter(m => m.hard)]
                    .find(list => clearance(list, 0, limit) <= limit) || null;
            }
            let next = dodge ? clearance(dodge, scrollY, innerHeight) : 0;
            if (next === Infinity) next = 0;
            if (next !== lift) {
                lift = next;
                button.style.setProperty('--chat-lift', `${lift}px`);
            }
        };
        const schedule = () => {
            if (!queued) {
                queued = true;
                requestAnimationFrame(update);
            }
        };
        const relayout = event => {
            if (event && event.target === button) return;  // its own lift
            stale = true;
            schedule();
        };
        addEventListener('scroll', schedule, { passive: true });
        addEventListener('resize', relayout);      // also fires on zoom and rotation
        new MutationObserver(schedule).observe(button, { attributes: true, attributeFilter: ['aria-expanded'] });
        new MutationObserver(() => relayout()).observe(document.body, {
            attributes: true, attributeFilter: ['data-font-preset'] });
        // Entrance animations move content after load; a fixed delay can fire
        // mid-animation and measure the wrong layout. Re-measure whenever
        // anything finishes animating, and once images and fonts have settled.
        document.addEventListener('transitionend', relayout, true);
        document.addEventListener('animationend', relayout, true);
        addEventListener('load', () => relayout());
        if (document.fonts) document.fonts.ready.then(() => relayout());
        schedule();
    }
    keepChatButtonClear();

    // Clean white theme — no zoom applied

    const marqueeTracks = document.querySelectorAll('.marquee-multi-track');

    function updateMarqueeMetrics() {
        marqueeTracks.forEach(track => {
            const logos = Array.from(track.querySelectorAll('.mq-logo'));
            const duplicateStartIndex = Math.floor(logos.length / 2);

            if (duplicateStartIndex <= 0 || duplicateStartIndex >= logos.length) return;

            const firstLogo = logos[0];
            const duplicateStartLogo = logos[duplicateStartIndex];
            const shift = duplicateStartLogo.offsetLeft - firstLogo.offsetLeft;

            if (shift > 0) {
                track.style.setProperty('--marquee-shift', `${shift}px`);
            }
        });
    }

    const marqueeLogos = document.querySelectorAll('.mq-logo');
    const marqueeTooltip = document.createElement('div');
    marqueeTooltip.className = 'marquee-tooltip';
    document.body.appendChild(marqueeTooltip);

    function positionMarqueeTooltip(event, logo) {
        const tooltipOffset = 16;
        const logoRect = logo.getBoundingClientRect();
        const anchorX = event ? event.clientX : logoRect.left + (logoRect.width / 2);
        const anchorY = event ? event.clientY : logoRect.top;

        marqueeTooltip.style.left = `${anchorX}px`;
        marqueeTooltip.style.top = `${anchorY - tooltipOffset}px`;

        const tooltipRect = marqueeTooltip.getBoundingClientRect();
        const minX = tooltipRect.width / 2 + 12;
        const maxX = window.innerWidth - (tooltipRect.width / 2) - 12;
        const clampedX = Math.min(Math.max(anchorX, minX), maxX);
        const showBelow = (anchorY - tooltipRect.height - tooltipOffset) < 12;

        marqueeTooltip.style.left = `${clampedX}px`;
        marqueeTooltip.style.top = showBelow
            ? `${logoRect.bottom + tooltipOffset}px`
            : `${logoRect.top - tooltipOffset}px`;
        marqueeTooltip.classList.toggle('below', showBelow);
    }

    marqueeLogos.forEach(logo => {
        const label = logo.getAttribute('alt');
        if (!label) return;

        logo.setAttribute('aria-label', label);
        logo.setAttribute('tabindex', '0');

        const showTooltip = (event) => {
            marqueeTooltip.textContent = label;
            marqueeTooltip.classList.add('visible');
            positionMarqueeTooltip(event, logo);
        };

        logo.addEventListener('mouseenter', showTooltip);
        logo.addEventListener('mousemove', (event) => {
            if (!marqueeTooltip.classList.contains('visible')) return;
            positionMarqueeTooltip(event, logo);
        });
        logo.addEventListener('mouseleave', () => marqueeTooltip.classList.remove('visible', 'below'));
        logo.addEventListener('focus', () => showTooltip());
        logo.addEventListener('blur', () => marqueeTooltip.classList.remove('visible', 'below'));
    });

    updateMarqueeMetrics();
    window.addEventListener('load', updateMarqueeMetrics);

    let marqueeResizeFrame = null;
    window.addEventListener('resize', () => {
        if (marqueeResizeFrame) {
            cancelAnimationFrame(marqueeResizeFrame);
        }

        marqueeResizeFrame = requestAnimationFrame(() => {
            updateMarqueeMetrics();
            updateSkillsStackMetrics();
            marqueeResizeFrame = null;
        });
    });

    const showcaseStacks = document.querySelectorAll('.showcase-stack');
    showcaseStacks.forEach(stack => {
        const cards = Array.from(stack.querySelectorAll('.showcase-card'));
        cards.forEach((card, index) => {
            card.style.setProperty('--stack-index', index);
            card.style.setProperty('--stack-total', cards.length);
        });
    });

    const skillsCards = Array.from(document.querySelectorAll('.skills-wrapper .skill-category'));
    const skillsWrapper = document.querySelector('.skills-wrapper');
    const skillsEditorial = document.querySelector('.skills-editorial');

    function updateSkillsStackMetrics() {
        if (skillsEditorial) {
            skillsEditorial.style.setProperty('--skill-stack-total', skillsCards.length);
        }
        if (skillsWrapper) {
            skillsWrapper.style.setProperty('--skill-stack-total', skillsCards.length);
        }

        skillsCards.forEach((card, index) => {
            card.style.setProperty('--skill-stack-index', index);
            card.style.setProperty('--skill-stack-total', skillsCards.length);
        });

        if (!skillsWrapper || !skillsEditorial || !skillsCards.length) return;

        if (window.innerWidth <= 1100) {
            skillsWrapper.style.setProperty('--skill-stack-runway', '0px');
            skillsEditorial.style.setProperty('--skill-stack-runway', '0px');
            skillsCards.forEach(card => {
                card.style.minHeight = '';
            });
            return;
        }

        skillsCards.forEach(card => {
            card.style.minHeight = '';
        });

        const cardHeights = skillsCards.map(card => card.getBoundingClientRect().height);
        const tallestCard = Math.max(...cardHeights);
        const lastCardHeight = cardHeights[cardHeights.length - 1] || tallestCard;
        const visualOffset = parseFloat(getComputedStyle(skillsWrapper).getPropertyValue('--skill-stack-visual-offset')) || 18;
        const exactRunway = Math.max(0, tallestCard - lastCardHeight) + (visualOffset * Math.max(0, skillsCards.length - 1)) + 12;

        skillsCards.forEach(card => {
            card.style.minHeight = `${Math.ceil(tallestCard)}px`;
        });

        const runwayValue = `${Math.ceil(exactRunway)}px`;
        skillsWrapper.style.setProperty('--skill-stack-runway', runwayValue);
        skillsEditorial.style.setProperty('--skill-stack-runway', runwayValue);
    }

    updateSkillsStackMetrics();

    const fontPresetButtons = Array.from(document.querySelectorAll('[data-font-choice]'));
    const fontPresetLabel = document.getElementById('font-preset-label');
    const fontPresetStorageKey = 'portfolio-font-preset';
    const themePresetButtons = Array.from(document.querySelectorAll('[data-theme-choice]'));
    const themePresetLabel = document.getElementById('theme-preset-label');
    const themePresetStorageKey = 'portfolio-theme-preset';
    const themeAwareImages = Array.from(document.querySelectorAll('[data-light-src][data-dark-src]'));

    function applyFontPreset(preset) {
        const selectedPreset = preset || 'draup';
        document.body.dataset.fontPreset = selectedPreset;

        fontPresetButtons.forEach(button => {
            const isActive = button.dataset.fontChoice === selectedPreset;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });

        const activeButton = fontPresetButtons.find(button => button.dataset.fontChoice === selectedPreset);
        if (fontPresetLabel && activeButton) {
            fontPresetLabel.textContent = activeButton.dataset.fontLabel || selectedPreset;
        }
    }

    const savedFontPreset = localStorage.getItem(fontPresetStorageKey);
    applyFontPreset(savedFontPreset || 'draup');

    fontPresetButtons.forEach(button => {
        button.addEventListener('click', () => {
            const nextPreset = button.dataset.fontChoice;
            applyFontPreset(nextPreset);
            localStorage.setItem(fontPresetStorageKey, nextPreset);
        });
    });

    function applyThemePreset(theme) {
        const selectedTheme = theme || 'light';
        document.body.dataset.theme = selectedTheme;

        themeAwareImages.forEach(image => {
            const nextSrc = selectedTheme === 'dark' ? image.dataset.darkSrc : image.dataset.lightSrc;
            if (nextSrc && image.getAttribute('src') !== nextSrc) {
                image.setAttribute('src', nextSrc);
            }
        });

        themePresetButtons.forEach(button => {
            const isActive = button.dataset.themeChoice === selectedTheme;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });

        const activeButton = themePresetButtons.find(button => button.dataset.themeChoice === selectedTheme);
        if (themePresetLabel && activeButton) {
            themePresetLabel.textContent = activeButton.dataset.themeLabel || selectedTheme;
        }
    }

    const savedThemePreset = localStorage.getItem(themePresetStorageKey);
    applyThemePreset(savedThemePreset || 'light');

    themePresetButtons.forEach(button => {
        button.addEventListener('click', () => {
            const nextTheme = button.dataset.themeChoice;
            applyThemePreset(nextTheme);
            localStorage.setItem(themePresetStorageKey, nextTheme);
        });
    });

    const projectDemoVideos = Array.from(document.querySelectorAll('.project-demo-video'));

    function markProjectVideoReady(video) {
        const frame = video.closest('.project-media-frame');
        if (!frame) return;
        frame.classList.add('is-ready');
        frame.classList.remove('has-fallback');
    }

    function markProjectVideoFallback(video) {
        const frame = video.closest('.project-media-frame');
        if (!frame) return;
        frame.classList.add('has-fallback');
        frame.classList.remove('is-ready');
    }

    function tryPlayProjectVideo(video) {
        if (!video) return;

        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute('muted', '');
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');

        const playAttempt = video.play();
        if (playAttempt && typeof playAttempt.catch === 'function') {
            playAttempt.catch(() => markProjectVideoFallback(video));
        }
    }

    if ('IntersectionObserver' in window) {
        const projectVideoObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    tryPlayProjectVideo(entry.target);
                }
            });
        }, {
            threshold: 0.35
        });

        projectDemoVideos.forEach(video => {
            markProjectVideoFallback(video);
            ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'timeupdate'].forEach(eventName => {
                video.addEventListener(eventName, () => markProjectVideoReady(video), { passive: true });
            });
            ['error', 'abort', 'stalled', 'suspend'].forEach(eventName => {
                video.addEventListener(eventName, () => markProjectVideoFallback(video), { passive: true });
            });
            ['loadedmetadata', 'canplay', 'mouseenter', 'touchstart'].forEach(eventName => {
                video.addEventListener(eventName, () => tryPlayProjectVideo(video), { passive: true });
            });
            projectVideoObserver.observe(video);
            tryPlayProjectVideo(video);
            window.setTimeout(() => {
                if (video.readyState >= 2) {
                    markProjectVideoReady(video);
                } else if (video.paused || video.currentTime === 0) {
                    markProjectVideoFallback(video);
                }
            }, 2200);
        });
    } else {
        projectDemoVideos.forEach(video => {
            markProjectVideoFallback(video);
            ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'timeupdate'].forEach(eventName => {
                video.addEventListener(eventName, () => markProjectVideoReady(video), { passive: true });
            });
            ['error', 'abort', 'stalled', 'suspend'].forEach(eventName => {
                video.addEventListener(eventName, () => markProjectVideoFallback(video), { passive: true });
            });
            ['loadedmetadata', 'canplay', 'mouseenter', 'touchstart'].forEach(eventName => {
                video.addEventListener(eventName, () => tryPlayProjectVideo(video), { passive: true });
            });
            tryPlayProjectVideo(video);
            window.setTimeout(() => {
                if (video.readyState >= 2) {
                    markProjectVideoReady(video);
                } else if (video.paused || video.currentTime === 0) {
                    markProjectVideoFallback(video);
                }
            }, 2200);
        });
    }

    // Scroll animations are draup-motion.js's (GSAP), after this file.
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    // Update Year
    document.getElementById('year').textContent = new Date().getFullYear();

    // Mobile Menu Toggle
    const mobileToggle = document.querySelector('.mobile-toggle');
    const mobileMenu = document.querySelector('.mobile-menu');
    const mobileClose = document.querySelector('.mobile-close');
    const mobileBackdrop = document.querySelector('.mobile-menu-backdrop');
    const mobileLinks = document.querySelectorAll('.mobile-links a');
    let menuScrollPosition = 0;

    function toggleMenu() {
        if (mobileMenu.classList.contains('active')) {
            closeMenu();
            return;
        }
        menuScrollPosition = window.scrollY;
        document.body.style.top = `-${menuScrollPosition}px`;
        document.body.classList.add('menu-open');
        mobileMenu.inert = false;
        mobileMenu.classList.add('active');
        mobileBackdrop.classList.add('active');
        mobileToggle.setAttribute('aria-expanded', 'true');
        mobileClose.focus({ preventScroll: true });
    }

    function closeMenu() {
        if (!mobileMenu || !mobileMenu.classList.contains('active')) return;
        mobileMenu.classList.remove('active');
        mobileMenu.inert = true;
        mobileBackdrop.classList.remove('active');
        mobileToggle.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('menu-open');
        document.body.style.top = '';
        window.scrollTo({ top: menuScrollPosition, behavior: 'instant' });
        mobileToggle.focus({ preventScroll: true });
    }

    if (mobileToggle) mobileToggle.addEventListener('click', toggleMenu);
    if (mobileClose) mobileClose.addEventListener('click', closeMenu);
    if (mobileBackdrop) mobileBackdrop.addEventListener('click', closeMenu);

    document.addEventListener('keydown', event => {
        if (!mobileMenu.classList.contains('active')) return;
        if (event.key === 'Escape') closeMenu();
        if (event.key === 'Tab') {
            const lastLink = mobileLinks[mobileLinks.length - 1];
            if (event.shiftKey && document.activeElement === mobileClose) {
                event.preventDefault();
                lastLink.focus();
            } else if (!event.shiftKey && document.activeElement === lastLink) {
                event.preventDefault();
                mobileClose.focus();
            }
        }
    });

    mobileLinks.forEach(link => {
        link.addEventListener('click', closeMenu);
    });

    window.addEventListener('resize', () => {
        if (window.innerWidth > 1100) {
            closeMenu();
        }
    });

    // Chatbot Logic
    const chatbotToggle = document.getElementById('chatbot-toggle');
    const chatbotContainer = document.getElementById('chatbot-container');
    const chatbotClose = document.getElementById('chatbot-close');
    const chatbotInput = document.getElementById('chatbot-input');
    const chatbotSend = document.getElementById('chatbot-send');
    const chatbotMessages = document.getElementById('chatbot-messages');
    const starterPromptsContainer = document.getElementById('chatbot-starter-prompts');

    const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';
    // The conversation lives on the server under this id; the page only
    // shows it. Background work (Samarth's Discord reply, an invite email,
    // a call's answer) arrives later as messages on /chat/events.
    const chatSessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('');
    let chatCursor = '0-0';          // last event this page has accounted for
    const shownEvents = new Set();
    let chatEvents = null;

    function laterEvent(a, b) {
        const [aMs, aSeq] = a.split('-').map(Number);
        const [bMs, bSeq] = b.split('-').map(Number);
        return aMs > bMs || (aMs === bMs && aSeq > bSeq);
    }

    function advanceCursor(id) {
        if (id && laterEvent(id, chatCursor)) chatCursor = id;
    }

    // The same update can arrive twice, once with a reply and once on the
    // event stream; show it once.
    function showUpdate(id, text) {
        if (!text || shownEvents.has(id)) return;
        shownEvents.add(id);
        addMessage(text, 'bot');
        advanceCursor(id);
    }

    function stopWatching() {
        if (chatEvents) {
            chatEvents.close();
            chatEvents = null;
        }
        updatePresence();
    }

    // While the page waits on news, it tells the server it's open and in
    // view, so Samarth's answer is shown here rather than ringing a visitor
    // who asked for a call back. The event stream can't tell: a proxy can
    // hold it open for minutes after the tab has closed.
    const PRESENCE_EVERY_MS = 5000;
    let presenceTimer = null;

    function sendPresence(here) {
        const url = `${SERVER_URL}/chat/presence?session_id=${chatSessionId}&here=${here ? 1 : 0}`;
        // A beacon still goes out while the page is closing.
        if (!here && navigator.sendBeacon && navigator.sendBeacon(url)) return;
        fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
    }

    function updatePresence() {
        const here = chatEvents !== null && document.visibilityState === 'visible';
        if (here && !presenceTimer) {
            sendPresence(true);
            presenceTimer = setInterval(() => sendPresence(true), PRESENCE_EVERY_MS);
        } else if (!here && presenceTimer) {
            clearInterval(presenceTimer);
            presenceTimer = null;
            sendPresence(false);
        }
    }

    document.addEventListener('visibilitychange', updatePresence);
    window.addEventListener('pageshow', updatePresence);
    window.addEventListener('pagehide', () => {
        if (presenceTimer) {
            clearInterval(presenceTimer);
            presenceTimer = null;
            sendPresence(false);
        }
    });

    // Listen only while something is pending, so an idle tab holds no connection.
    function watchBackgroundWork(pending) {
        if (!pending) {
            stopWatching();
            return;
        }
        if (chatEvents || !window.EventSource) return;
        chatEvents = new EventSource(`${SERVER_URL}/chat/events?session_id=${chatSessionId}` +
            `&after=${encodeURIComponent(chatCursor)}`);
        chatEvents.addEventListener('message', event => {
            const data = JSON.parse(event.data);
            showUpdate(event.lastEventId, data.text);
            if (data.pending === 0) stopWatching();
        });
        chatEvents.addEventListener('status', event => {
            if (JSON.parse(event.data).pending === 0) stopWatching();
        });
        updatePresence();
    }

    // Toggle Chatbot
    // Toggle Chatbot Logic moved to refreshStarterPrompts section below

    // Send Message
    function sendMessage() {
        const message = chatbotInput.value.trim();
        if (!message) return;

        // Add User Message
        addMessage(message, 'user');
        chatbotInput.value = '';

        // Hide starter prompts
        if (starterPromptsContainer) starterPromptsContainer.style.display = 'none';

        // Show Typing Indicator
        showTypingIndicator();

        // Fetch Response
        fetch(`${SERVER_URL}/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: message,
                session_id: chatSessionId,
                cursor: chatCursor,
                // Lets the assistant say times in the visitor's own zone.
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
            })
        })
            .then(response => response.json())
            .then(data => {
                removeTypingIndicator();
                (data.updates || []).forEach(update => showUpdate(update.id, update.text));
                advanceCursor(data.cursor);
                if (data.output) addMessage(data.output, 'bot');
                else if (data.error) addMessage("Just a moment, I'm still working on your last message.", 'bot');
                watchBackgroundWork(data.pending || 0);
            })
            .catch(error => {
                removeTypingIndicator();
                addMessage("Sorry, I'm having trouble connecting to the server. Please try again later.", 'bot');
                console.error('Error:', error);
            });
    }

    chatbotSend.addEventListener('click', sendMessage);
    chatbotInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendMessage();
    });

    // Helper: Add Message
    function addMessage(text, sender) {
        const msgDiv = document.createElement('div');
        msgDiv.classList.add('message', `${sender}-message`);

        const contentDiv = document.createElement('div');
        contentDiv.classList.add('message-content');
        // First escape HTML, then convert newlines to <br>, then linkify
        contentDiv.innerHTML = linkify(nl2br(escapeHTML(text)));

        msgDiv.appendChild(contentDiv);
        chatbotMessages.appendChild(msgDiv);
        if (sender === 'bot') revealWords(contentDiv);
        // Still waiting on another reply: the thinking bubble stays last.
        const thinking = document.getElementById('typing-indicator');
        if (thinking) chatbotMessages.appendChild(thinking);
        chatbotMessages.scrollTop = chatbotMessages.scrollHeight;
    }

    // Helper: Luma's reply is written in a word at a time rather than
    // appearing whole. Each word holds its place from the start (only its
    // opacity animates), so nothing reflows and links stay links, and the
    // whole reveal takes at most about a second and a half.
    function revealWords(container) {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        const textNodes = [];
        while (walker.nextNode()) textNodes.push(walker.currentNode);
        const words = [];
        textNodes.forEach(node => {
            const pieces = document.createDocumentFragment();
            node.textContent.split(/(\s+)/).forEach(part => {
                if (!part) return;
                if (/^\s+$/.test(part)) {
                    pieces.appendChild(document.createTextNode(part));
                    return;
                }
                const word = document.createElement('span');
                word.className = 'reveal-word';
                word.textContent = part;
                pieces.appendChild(word);
                words.push(word);
            });
            node.replaceWith(pieces);
        });
        const step = Math.min(28, 1500 / Math.max(words.length, 1));
        words.forEach((word, i) => {
            word.style.animationDelay = `${Math.round(i * step)}ms`;
        });
    }

    // Helper: the "Luma is thinking" bubble, with dots that pulse while a
    // reply is on its way. The server sends one finished reply and no
    // progress, so the line beside them only says it's taking a while,
    // never what it's doing. One bubble however many messages are waiting.
    const THINKING_LINES = [
        [4000, 'Still thinking'],
        [10000, 'Working through it'],
        [20000, 'This one is taking a moment'],
    ];
    let repliesAwaited = 0;
    let thinkingTimers = [];

    function showTypingIndicator() {
        repliesAwaited += 1;
        if (document.getElementById('typing-indicator')) return;
        const indicator = document.createElement('div');
        indicator.id = 'typing-indicator';
        indicator.classList.add('message', 'bot-message', 'thinking-message');
        indicator.setAttribute('role', 'status');
        indicator.innerHTML = '<div class="message-content thinking">' +
            '<span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
            '<span class="thinking-label">Thinking</span></div>';
        const label = indicator.querySelector('.thinking-label');
        thinkingTimers = THINKING_LINES.map(([after, text]) => setTimeout(() => {
            label.textContent = text;
        }, after));
        chatbotMessages.appendChild(indicator);
        chatbotMessages.scrollTop = chatbotMessages.scrollHeight;
    }

    function removeTypingIndicator() {
        repliesAwaited = Math.max(0, repliesAwaited - 1);
        if (repliesAwaited > 0) return;
        thinkingTimers.forEach(clearTimeout);
        thinkingTimers = [];
        const indicator = document.getElementById('typing-indicator');
        if (indicator) indicator.remove();
    }

    // Helper: Escape HTML
    function escapeHTML(str) {
        return str.replace(/[&<>"']/g, function (tag) {
            const chars = {
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            };
            return chars[tag] || tag;
        });
    }

    // Helper: Convert newlines to <br>
    function nl2br(str) {
        return str.replace(/\n/g, '<br>');
    }

    // Helper: Linkify
    function linkify(text) {
        const urlPattern = /(https?:\/\/[^\s]+)/g;
        return text.replace(urlPattern, url => `<a href="${url}" target="_blank" style="color: #4CC9F0; text-decoration: underline;">${url}</a>`);
    }

    // Starter Prompts
    // Starter Prompts
    const allPrompts = [

        /* ============================
           🔥 SECTION 1 — GENERAL PROFILE QUERIES (1–25)
           ============================ */
        "Pull up Samarth’s complete candidate profile from memory.",
        "Give me a recruiter-friendly overview of Samarth’s background.",
        "Summarize Samarth’s strongest technical skills.",
        "List Samarth’s top areas of backend expertise.",
        "What unique strengths differentiate Samarth from typical new-grad engineers?",
        "Summarize Samarth’s work experience in under 5 bullet points.",
        "What industries has Samarth worked in, and which ones does he prefer?",
        "Does Samarth demonstrate strong computer science fundamentals?",
        "What are Samarth’s soft skills based on his profile?",
        "Highlight three of Samarth’s most impactful achievements.",
        "Does Samarth have experience owning end-to-end projects?",
        "Has Samarth worked in high-growth or startup environments?",
        "List all major technologies Samarth has used in production.",
        "What recent frameworks, tools, or languages has Samarth adopted?",
        "Provide a concise narrative of Samarth’s engineering career.",
        "What motivates Samarth based on his projects and roles?",
        "What problem-solving strengths show up across Samarth’s work?",
        "Does Samarth’s project history suggest strong leadership potential?",
        "What long-term career goals does Samarth express?",
        "Which type of team structure does Samarth perform best in?",
        "Summarize Samarth’s profile from the perspective of a hiring manager.",
        "What evidence shows Samarth is self-driven and proactive?",
        "Explain Samarth’s overall engineering philosophy.",
        "What is Samarth’s preferred working style based on his experience?",
        "Highlight Samarth’s entrepreneurial or builder instincts.",


        /* ============================
           🥇 SECTION 2 — TOP AI LABS (Anthropic, OpenAI, xAI, DeepMind) (26–40)
           ============================ */
        "How well does Samarth fit a backend engineering role at Anthropic?",
        "Evaluate Samarth’s suitability for OpenAI’s Applied Engineering track.",
        "Assess Samarth’s alignment with DeepMind’s research engineering expectations.",
        "Would Samarth be competitive for infrastructure roles at xAI?",
        "How do Samarth’s projects match the bar at top-tier AI labs like Anthropic?",
        "Does Samarth demonstrate readiness to build safe, reliable AI-driven systems?",
        "Which of Samarth’s projects best illustrate suitability for frontier AI companies?",
        "Would Samarth succeed in an AI lab requiring high systems rigor?",
        "How does Samarth compare to typical candidates at OpenAI?",
        "Assess whether Samarth’s LLM-related projects are competitive for DeepMind.",
        "Would Samarth excel in a hybrid research/engineering role at Anthropic?",
        "Does Samarth’s systems knowledge meet the bar for xAI’s platform teams?",
        "Which strengths make Samarth a good fit for frontier AI companies?",
        "What gaps, if any, would Samarth need to fill to join an AI lab?",
        "Does Samarth’s blend of DS, ML, and systems work fit modern AI engineering?",


        /* ============================
           🥈 SECTION 3 — QUANT, HFT & TRADING FIRMS (HRT, Jane Street, Two Sigma…) (41–65)
           ============================ */
        "Evaluate whether Samarth fits software roles at Hudson River Trading.",
        "How competitive is Samarth for Jane Street engineering roles?",
        "Does Samarth demonstrate the rigor required for Two Sigma engineering?",
        "Assess Samarth’s suitability for Optiver’s automation and infra teams.",
        "Would Samarth fit Citadel Securities’ low-latency systems engineering?",
        "How well does Samarth match Jump Trading’s engineering expectations?",
        "Does Samarth have the reliability mindset required for HFT environments?",
        "Would Samarth fit the engineering culture at IMC Trading?",
        "How strong is Samarth for DRW’s real-time systems teams?",
        "Evaluate Samarth for Bridgewater’s systems-focused engineering roles.",
        "Does Samarth meet the bar for Millennium platform engineering?",
        "Which of Samarth’s projects signal readiness for quant-style engineering?",
        "Does Samarth demonstrate the ability to build stable, fault-tolerant systems?",
        "Would Samarth be competitive in high-pressure real-time environments?",
        "How well does Samarth reason about performance and latency?",
        "Does Samarth’s debugging approach match what quant firms expect?",
        "Which strengths make Samarth suitable for HFT or trading firms?",
        "Does Samarth’s academic foundation align with quant engineering expectations?",
        "How would Samarth perform in research-infra-heavy teams like Two Sigma?",
        "Would Samarth excel in financial systems engineering roles?",
        "Does Samarth show a quant-like attention to systems correctness?",
        "Evaluate Samarth’s concurrency experience for low-latency infra.",
        "How does Samarth’s experience map to reliability needs of trading systems?",
        "Could Samarth support mission-critical market-data pipelines?",
        "Would Samarth be capable of building robust distributed financial systems?",


        /* ============================
           🥉 SECTION 4 — FAANG++ (Google, Meta, Apple, Amazon, Microsoft…) (66–95)
           ============================ */
        "How well does Samarth fit Google’s backend SWE expectations?",
        "Evaluate Samarth for Meta’s production engineering teams.",
        "Is Samarth aligned with Apple’s high-quality systems engineering standards?",
        "Assess Samarth’s suitability for Amazon’s SDE II-level responsibilities.",
        "How competitive is Samarth for Microsoft’s cloud/backend roles?",
        "Evaluate Samarth’s fit for Netflix’s data platform teams.",
        "Would Samarth be a strong fit for Uber’s real-time systems teams?",
        "Assess Samarth’s readiness for Tesla Autopilot backend infra.",
        "Does Samarth have the systems depth needed at NVIDIA?",
        "How does Samarth compare to typical L4 Google SWE candidates?",
        "Evaluate Samarth’s ability to pass Meta’s HCs based on his profile.",
        "Would Samarth be a strong contributor at Amazon’s high-ownership teams?",
        "Does Samarth meet the quality bar for Apple platform engineering?",
        "Would Samarth thrive inside large, structured FAANG teams?",
        "How does Samarth’s coding style align with FAANG engineering culture?",
        "Which aspects of Samarth’s work show FAANG-level rigor?",
        "Does Samarth demonstrate scalability thinking expected at Google?",
        "How does Samarth handle ambiguity, which Meta and Uber both look for?",
        "Evaluate Samarth’s readiness for distributed systems design interviews.",
        "Would Samarth excel in Netflix’s freedom-and-responsibility model?",
        "Does Samarth show the craftsmanship Apple values in engineers?",
        "Rate Samarth’s overall FAANG+ competitiveness.",
        "Identify roles within FAANG+ where Samarth would be strongest.",
        "Which FAANG company aligns best with Samarth’s engineering style?",
        "Would Samarth succeed in highly cross-functional teams like Amazon?",


        /* ============================
           ⚙️ SECTION 5 — TOP INFRA / CLOUD / DEV-TOOLS (96–120)
           ============================ */
        "Evaluate Samarth’s fit for Databricks’ data infrastructure teams.",
        "Does Samarth match Snowflake’s expectations for systems engineers?",
        "How well does Samarth align with Stripe’s reliability-focused backend teams?",
        "Would Samarth fit Cloudflare’s globally distributed edge platform?",
        "Assess Samarth’s suitability for Confluent’s event-streaming platform teams.",
        "Evaluate Samarth’s experience for Palantir’s infrastructure roles.",
        "Does Samarth have the systems strength needed at HashiCorp?",
        "Would Samarth contribute effectively at MongoDB’s core server teams?",
        "Assess Samarth’s alignment with Reddit’s high-load platform engineering.",
        "Which infra companies are an ideal match for Samarth’s systems background?",
        "Does Samarth’s work demonstrate deep understanding of data systems?",
        "Would Samarth excel in dev-tools or infra-as-code environments?",
        "Evaluate Samarth’s backend depth for OpenSearch/Elasticsearch-type roles.",
        "Does Samarth have enough distributed systems exposure for cloud infra teams?",
        "How competitive is Samarth for global-scale infra companies?",
        "Assess Samarth’s readiness for Stripe-like transactional consistency models.",
        "Which infra problems is Samarth best suited to solve?",
        "Does Samarth’s experience reflect strong observability and monitoring practices?",
        "Would Samarth fit a resilience engineering team at a cloud provider?",
        "How does Samarth handle reliability trade-offs critical in infra companies?",
        "Which dev-tools companies match Samarth’s engineering preferences?",
        "Would Samarth excel in designing developer-focused backend systems?",
        "Does Samarth demonstrate readiness for data-lake or warehouse teams?",
        "Assess Samarth’s experience with indexing, storage, and latency-sensitive APIs.",
        "Identify where Samarth would thrive most in the cloud/infra ecosystem.",


        /* ============================
           🚀 SECTION 6 — STARTUPS & GROWTH COMPANIES (Notion, Figma…) (121–135)
           ============================ */
        "How well does Samarth fit engineering roles at high-growth startups?",
        "Evaluate Samarth’s suitability for Notion’s platform teams.",
        "Would Samarth excel at Figma’s collaboration and real-time infra teams?",
        "Assess Samarth’s alignment with Rippling’s automation/backend stack.",
        "Is Samarth a strong match for Samsara’s IoT and cloud infra teams?",
        "Does Samarth fit ServiceTitan’s enterprise SaaS engineering culture?",
        "Evaluate Samarth for Ramp’s financial platform engineering teams.",
        "Would Samarth be competitive at OpenSea’s marketplace infrastructure?",
        "How well does Samarth match Robinhood’s backend system needs?",
        "Evaluate Samarth’s alignment with Plaid’s API-first engineering model.",
        "Does Samarth have strengths matching Affirm’s payments backend?",
        "Would Samarth be a strong contributor at Coupang’s large-scale infra?",
        "Which startup engineering environments best align with Samarth’s strengths?",
        "Does Samarth fit early-stage engineering expectations?",
        "Would Samarth excel in high-autonomy product engineering roles?",


        /* ============================
           🌐 SECTION 7 — ENTERPRISE SAAS / CLOUD / ADTECH (135–145)
           ============================ */
        "Evaluate Samarth’s fit for The Trade Desk’s real-time ad systems.",
        "Does Samarth meet Broadcom’s standards for core systems work?",
        "Assess Samarth’s suitability for Workday’s enterprise backend teams.",
        "Would Samarth match Adobe’s platform engineering bar?",
        "Evaluate Samarth for Cisco’s cloud infrastructure roles.",
        "Does Samarth fit the expectations at Oracle for infrastructure engineering?",
        "Which enterprise SaaS roles are ideal for Samarth’s background?",
        "Does Samarth’s experience show strength in high-reliability enterprise systems?",
        "How competitive would Samarth be in ad-tech backend engineering?",
        "Which enterprise engineering environments match Samarth’s style?",


        /* ============================
           ⭐ SECTION 8 — BONUS COMPANIES (145–155)
           ============================ */
        "Evaluate Samarth’s fit for ByteDance/TikTok’s backend teams.",
        "Would Samarth excel in Waymo’s autonomous systems backend?",
        "Assess Samarth’s suitability for AMD’s systems engineering roles.",
        "Does Samarth match IBM Research’s experimental engineering profile?",
        "How competitive is Samarth for Capital One’s distinguished engineering track?",
        "Would Samarth thrive in Roblox’s massive-scale game-backend environment?",
        "Evaluate Samarth’s fit for StubHub’s API platform engineering.",
        "Does Samarth have the skills for MOLOCO’s ad-tech infra teams?",
        "Which bonus-company roles would Samarth match best?",
        "Compare Samarth’s strengths to expectations across all bonus companies.",


        /* ============================
           🎯 SECTION 9 — GENERAL JOB-FIT & INSIGHT PROMPTS (156–175)
           ============================ */
        "Which company category best suits Samarth: AI labs, FAANG, quant, or infra?",
        "How does Samarth compare to top 1% backend candidates?",
        "Which companies would value Samarth’s distributed systems experience most?",
        "Where would Samarth’s AI + backend combination be most impactful?",
        "Does Samarth demonstrate a staff-engineer trajectory long-term?",
        "Which teams would immediately benefit from Samarth’s project experience?",
        "What technical gaps should Samarth close for elite-tier companies?",
        "How does Samarth’s engineering maturity compare to senior-level candidates?",
        "Would Samarth excel more in structured environments or fast-growth startups?",
        "Which aspects of Samarth’s portfolio are most attractive to recruiters?"
    ];


    function refreshStarterPrompts() {
        if (!starterPromptsContainer) return;
        starterPromptsContainer.innerHTML = ''; // Clear existing

        // Shuffle and pick 3
        const shuffled = allPrompts.sort(() => 0.5 - Math.random());
        const selected = shuffled.slice(0, 3);

        selected.forEach(prompt => {
            const btn = document.createElement('button');
            btn.classList.add('chatbot-starter-prompt');
            btn.textContent = prompt;
            btn.addEventListener('click', () => {
                chatbotInput.value = prompt;
                sendMessage();
            });
            starterPromptsContainer.appendChild(btn);
        });

        // Ensure they are visible
        starterPromptsContainer.style.display = 'flex';
    }

    // Initial Load
    refreshStarterPrompts();

    function updateChatViewport() {
        if (!chatbotContainer.classList.contains('active') || !window.visualViewport) return;
        const viewport = window.visualViewport;
        chatbotContainer.style.setProperty('--chat-viewport-height', `${viewport.height}px`);
        chatbotContainer.style.setProperty('--chat-viewport-bottom', `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`);
    }

    window.visualViewport?.addEventListener('resize', updateChatViewport);
    window.visualViewport?.addEventListener('scroll', updateChatViewport);

    // Refresh on Toggle Open
    chatbotToggle.addEventListener('click', () => {
        refreshStarterPrompts();
        chatbotContainer.classList.add('active');
        chatbotContainer.inert = false;
        updateChatViewport();
        chatbotToggle.setAttribute('aria-expanded', 'true');
        chatbotToggle.style.display = 'none';
        // Let touch users read the chat before raising the software keyboard.
        if (window.matchMedia('(pointer: fine)').matches) chatbotInput.focus();
        else chatbotClose.focus({ preventScroll: true });
    });

    // Refresh on Close
    chatbotClose.addEventListener('click', () => {
        refreshStarterPrompts();
        chatbotContainer.classList.remove('active');
        chatbotContainer.inert = true;
        chatbotToggle.setAttribute('aria-expanded', 'false');
        chatbotToggle.style.display = 'flex';
        chatbotToggle.focus({ preventScroll: true });
    });

    // --- Custom Cursor Logic-- -
    const cursorDot = document.querySelector('.cursor-dot');
    const cursorOutline = document.querySelector('.cursor-outline');

    if (cursorDot && cursorOutline) {
        window.addEventListener('mousemove', function (e) {
            const posX = e.clientX;
            const posY = e.clientY;

            // Dot follows instantly
            cursorDot.style.left = `${posX}px`;
            cursorDot.style.top = `${posY}px`;

            // Outline follows with slight delay (using animate for smoothness)
            cursorOutline.animate({
                left: `${posX}px`,
                top: `${posY}px`
            }, { duration: 500, fill: "forwards" });
        });

        // Hover effects
        const hoverables = document.querySelectorAll('a, button, .project-card, .bento-item');
        hoverables.forEach(el => {
            el.addEventListener('mouseenter', () => document.body.classList.add('hovering'));
            el.addEventListener('mouseleave', () => document.body.classList.remove('hovering'));
        });
    }

    // --- Floating Logos (Physics Based) ---
    function initFloatingLogos() {
        const container = document.getElementById('floating-logos');
        if (!container) return;

        const logos = [
            'python', 'openjdk', 'cplusplus', 'rust', 'typescript', 'django', 
            'nodedotjs', 'fastapi', 'redis', 'apachekafka', 'postgresql', 
            'mongodb', 'elasticsearch', 'openai', 'amazonwebservices', 
            'docker', 'kubernetes', 'react', 'nextdotjs', 'tailwind-css',
            'googlegpu', 'pytorch', 'tensorflow', 'scikitlearn', 'pandas', 'numpy',
            'celery', 'graphql', 'pytest', 'junit5', 'prometheus', 'puppeteer', 
            'twilio', 'terraform', 'githubactions', 'opentelemetry', 'istio', 'jenkins'
        ];

        // Shuffle logos to pick unique ones
        const shuffledLogos = logos.sort(() => 0.5 - Math.random());
        // Pick fewer logos on mobile for performance
        const isMobile = window.innerWidth < 768;
        const logoLimit = isMobile ? 15 : 30;
        const logoCount = Math.min(shuffledLogos.length, logoLimit);

        const particles = [];
        const size = 45;
        const radius = size / 2;

        for (let i = 0; i < logoCount; i++) {
            const logo = shuffledLogos[i];
            const el = document.createElement('img');
            el.src = `https://cdn.simpleicons.org/${logo}`;
            el.loading = 'lazy';
            el.className = 'floating-logo-item';
            
            // Disable original CSS animation to manage via JS
            el.style.animation = 'none';
            el.style.position = 'absolute';
            el.style.width = `${size}px`;
            el.style.height = `${size}px`;
            el.style.left = '0px';
            el.style.top = '0px';

            container.appendChild(el);

            particles.push({
                el: el,
                x: Math.random() * (window.innerWidth - size),
                y: Math.random() * (window.innerHeight - size),
                vx: (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.06),
                vy: (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.06),
                radius: radius,
                mass: 1
            });
        }

        function update() {
            const width = window.innerWidth;
            const height = window.innerHeight;

            // Move and check wall collisions
            for (let i = 0; i < logoCount; i++) {
                let p = particles[i];
                p.x += p.vx;
                p.y += p.vy;

                if (p.x <= 0) {
                    p.x = 0;
                    p.vx *= -1;
                } else if (p.x + size >= width) {
                    p.x = width - size;
                    p.vx *= -1;
                }

                if (p.y <= 0) {
                    p.y = 0;
                    p.vy *= -1;
                } else if (p.y + size >= height) {
                    p.y = height - size;
                    p.vy *= -1;
                }
            }

            // Check particle collisions
            for (let i = 0; i < logoCount; i++) {
                for (let j = i + 1; j < logoCount; j++) {
                    let p1 = particles[i];
                    let p2 = particles[j];

                    let c1x = p1.x + p1.radius;
                    let c1y = p1.y + p1.radius;
                    let c2x = p2.x + p2.radius;
                    let c2y = p2.y + p2.radius;

                    let dx = c1x - c2x;
                    let dy = c1y - c2y;
                    let distance = Math.sqrt(dx * dx + dy * dy);
                    let minDistance = p1.radius + p2.radius + 10; // Extra buffer so no bounding box overlap

                    if (distance < minDistance) {
                        let overlap = minDistance - distance;
                        if (distance === 0) { dx = 1; dy = 0; distance = 1; }
                        let nx = dx / distance;
                        let ny = dy / distance;

                        p1.x += (nx * overlap) / 2;
                        p1.y += (ny * overlap) / 2;
                        p2.x -= (nx * overlap) / 2;
                        p2.y -= (ny * overlap) / 2;

                        let relativeVelocityX = p1.vx - p2.vx;
                        let relativeVelocityY = p1.vy - p2.vy;
                        
                        let speed = relativeVelocityX * nx + relativeVelocityY * ny;

                        if (speed < 0) {
                            let impulse = 2 * speed / (p1.mass + p2.mass);
                            p1.vx -= impulse * p2.mass * nx;
                            p1.vy -= impulse * p2.mass * ny;
                            p2.vx += impulse * p1.mass * nx;
                            p2.vy += impulse * p1.mass * ny;
                        }
                    }
                }
            }

            // Apply transformations
            for (let i = 0; i < logoCount; i++) {
                let p = particles[i];
                p.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
            }

            requestAnimationFrame(update);
        }

        requestAnimationFrame(update);
    }

    // initFloatingLogos(); // disabled — replaced with 3-row marquee

    // --- Magnetic Buttons - ENHANCED ---
    const magneticElements = document.querySelectorAll('.magnetic-btn, .magnetic-link, .btn');
    magneticElements.forEach(el => {
        el.addEventListener('mousemove', function (e) {
            const rect = el.getBoundingClientRect();
            const x = e.clientX - rect.left - rect.width / 2;
            const y = e.clientY - rect.top - rect.height / 2;

            // Enhanced magnetic strength (0.3 → 0.6)
            el.style.transform = `translate(${x * 0.6}px, ${y * 0.6}px) scale(1.05)`;
        });

        el.addEventListener('mouseleave', function () {
            el.style.transform = 'translate(0, 0) scale(1)';
            el.style.transition = 'transform 0.4s cubic-bezier(0.34, 1.56, 0.64, 1)';
        });

        el.addEventListener('mouseenter', function () {
            el.style.transition = 'transform 0.1s ease-out';
        });
    });

    // --- Scroll Progress Bar ---
    window.addEventListener('scroll', () => {
        const scrollTop = document.documentElement.scrollTop || document.body.scrollTop;
        const scrollHeight = document.documentElement.scrollHeight - document.documentElement.clientHeight;
        const scrolled = (scrollTop / scrollHeight) * 100;

        const progressBar = document.getElementById('scroll-progress');
        if (progressBar) {
            progressBar.style.width = `${scrolled}%`;
        }
    });

    // Particles disabled for clean white theme
    // (#particles-js is hidden via CSS display:none)

    // --- LeetCode Stats ---
    async function fetchLeetCodeStats() {
        console.log('Fetching LeetCode stats...');
        try {
            const query = `
                query userProfileUserQuestionProgressV2($userSlug: String!) {
                    userProfileUserQuestionProgressV2(userSlug: $userSlug) {
                        numAcceptedQuestions {
                            count
                            difficulty
                        }
                        numFailedQuestions {
                            count
                            difficulty
                        }
                        numUntouchedQuestions {
                            count
                            difficulty
                        }
                        userSessionBeatsPercentage {
                            difficulty
                            percentage
                        }
                        totalQuestionBeatsPercentage
                    }
                }
            `;

            const variables = {
                userSlug: "samarthmahendra"
            };
            const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';
            // const SERVER_URL = 'http://0.0.0.0:8000';
            const response = await fetch(`${SERVER_URL}/leetcode/proxy`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    query: query,
                    variables: variables,
                    operationName: "userProfileUserQuestionProgressV2"
                })
            });

            const data = await response.json();

            if (data.data && data.data.userProfileUserQuestionProgressV2) {
                const progress = data.data.userProfileUserQuestionProgressV2;

                // Extract counts by difficulty
                const acceptedQuestions = progress.numAcceptedQuestions;
                let easyCount = 0, mediumCount = 0, hardCount = 0, totalCount = 0;

                acceptedQuestions.forEach(item => {
                    if (item.difficulty === 'EASY') easyCount = item.count;
                    else if (item.difficulty === 'MEDIUM') mediumCount = item.count;
                    else if (item.difficulty === 'HARD') hardCount = item.count;
                });

                totalCount = easyCount + mediumCount + hardCount;

                // Set initial to 0, store target, and animate immediately
                const lcTotal = document.getElementById('lc-total');
                const lcEasy = document.getElementById('lc-easy');
                const lcMedium = document.getElementById('lc-medium');
                const lcHard = document.getElementById('lc-hard');

                if (lcTotal) {
                    lcTotal.textContent = '0';
                    lcTotal.setAttribute('data-target', totalCount);
                    animateCounter(lcTotal, totalCount);
                    animatedCounters.add('lc-total'); // Mark as animated
                }
                if (lcEasy) {
                    lcEasy.textContent = '0';
                    lcEasy.setAttribute('data-target', easyCount);
                    animateCounter(lcEasy, easyCount);
                    animatedCounters.add('lc-easy'); // Mark as animated
                }
                if (lcMedium) {
                    lcMedium.textContent = '0';
                    lcMedium.setAttribute('data-target', mediumCount);
                    animateCounter(lcMedium, mediumCount);
                    animatedCounters.add('lc-medium'); // Mark as animated
                }
                if (lcHard) {
                    lcHard.textContent = '0';
                    lcHard.setAttribute('data-target', hardCount);
                    animateCounter(lcHard, hardCount);
                    animatedCounters.add('lc-hard'); // Mark as animated
                }

                console.log('LeetCode stats updated:', {
                    total: totalCount,
                    easy: easyCount,
                    medium: mediumCount,
                    hard: hardCount
                });
            }
        } catch (error) {
            console.error('Error fetching LeetCode stats:', error);
            // Fallback to known values
            document.getElementById('lc-total').textContent = '397';
            document.getElementById('lc-easy').textContent = '163';
            document.getElementById('lc-medium').textContent = '194';
            document.getElementById('lc-hard').textContent = '40';
        }
    }



    // --- LeetCode Calendar Stats (2025 Active Days & Streak) ---
    async function fetchLeetCodeCalendarStats() {
        // This summary is not present in every portfolio layout.
        if (!document.getElementById('lc-active-days') || !document.getElementById('lc-streak')) return;
        console.log('Fetching LeetCode calendar stats...');
        try {
            const query = `
                query userProfileCalendar($username: String!, $year: Int) {
                    matchedUser(username: $username) {
                        userCalendar(year: $year) {
                            activeYears
                            streak
                            totalActiveDays
                            submissionCalendar
                        }
                    }
                }
            `;

            const variables = {
                username: "samarthmahendra",
            };
            const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';
            // const SERVER_URL = 'http://0.0.0.0:8000';

            const response = await fetch(`${SERVER_URL}/leetcode/proxy`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    query: query,
                    variables: variables,
                    operationName: "userProfileCalendar"
                })
            });

            const data = await response.json();

            if (data.data && data.data.matchedUser && data.data.matchedUser.userCalendar) {
                const calendar = data.data.matchedUser.userCalendar;

                // Update active days and streak
                document.getElementById('lc-active-days').textContent = calendar.totalActiveDays || '--';
                document.getElementById('lc-streak').textContent = calendar.streak || '--';

                console.log('Calendar stats updated:', {
                    activeDays: calendar.totalActiveDays,
                    streak: calendar.streak
                });
            }
        } catch (error) {
            console.error('Error fetching LeetCode calendar stats:', error);
            // Fallback to known values
            document.getElementById('lc-active-days').textContent = '156';
            document.getElementById('lc-streak').textContent = '17';
        }
    }

    // --- GitHub Stats ---
    async function fetchGitHubStats() {
        try {
            // Exactly the accounts linked beside the figure, whatever the
            // server's own default.
            const accounts = [...document.querySelectorAll('.prose-stat-accounts .prose-gh-link')]
                .map(link => new URL(link.href).pathname.split('/')[1])
                .filter(Boolean);
            const query = accounts.length ? `?usernames=${encodeURIComponent(accounts.join(','))}` : '';
            const response = await fetch(`${SERVER_URL}/github/stats${query}`);
            if (!response.ok) {
                throw new Error(`GitHub stats proxy failed with ${response.status}`);
            }
            const githubStats = await response.json();

            const totalRepos = githubStats.repos || 0;
            const totalContributionsAllTime = githubStats.total_contributions || 0;
            const lastYearContributions = githubStats.last_year_contributions || 0;
            const past5YearsContributions = githubStats.past_5_years_contributions || 0;

            const ghTotalContributions = document.getElementById('gh-total-contributions');
            const ghRepos = document.getElementById('gh-repos');
            const ghLastYear = document.getElementById('gh-last-year');
            const ghPast5Years = document.getElementById('gh-past-5-years');

            // The headline figure: the past five years, across every account.
            if (ghTotalContributions) {
                ghTotalContributions.textContent = '0';
                animateCounter(ghTotalContributions, past5YearsContributions);
                animatedCounters.add('gh-total-contributions');
            }
            if (ghRepos) {
                ghRepos.textContent = '0';
                ghRepos.setAttribute('data-target', totalRepos);
                animateCounter(ghRepos, totalRepos);
                animatedCounters.add('gh-repos');
            }

            if (ghLastYear) {
                ghLastYear.textContent = '0';
                ghLastYear.setAttribute('data-target', lastYearContributions);
                animateCounter(ghLastYear, lastYearContributions);
                animatedCounters.add('gh-last-year');
            }
            if (ghPast5Years) {
                ghPast5Years.textContent = '0';
                ghPast5Years.setAttribute('data-target', past5YearsContributions);
                animateCounter(ghPast5Years, past5YearsContributions);
                animatedCounters.add('gh-past-5-years');
            }

            // Show top 3 languages as clean text
            const top3 = (githubStats.top_languages || ['Python', 'Java', 'C++']).slice(0, 3);

            // Display top languages as plain text (not pills) to avoid crowding
            const langTagsContainer = document.getElementById('gh-lang-tags');
            if (langTagsContainer) langTagsContainer.textContent = top3.join(', ');

            console.log('GitHub stats updated:', {
                totalContributions: totalContributionsAllTime,
                repos: totalRepos,
                lastYear: lastYearContributions,
                past5Years: past5YearsContributions,
                cached: githubStats.cached
            });

        } catch (error) {
            console.error('Error fetching GitHub stats:', error);
            document.getElementById('gh-total-contributions').textContent = '3.9k+';
            document.getElementById('gh-repos').textContent = '80+';
            const lastYear = document.getElementById('gh-last-year');
            const pastFiveYears = document.getElementById('gh-past-5-years');
            if (lastYear) lastYear.textContent = '800+';
            if (pastFiveYears) pastFiveYears.textContent = '4000+';
            if (document.getElementById('gh-lang-tags'))
                document.getElementById('gh-lang-tags').textContent = 'Python, Java, C++';

        }
    }

    fetchGitHubStats();

    // --- 3D Tilt Effect & Glare ---
    // Applying to Bento items and Timeline content
    const cards = document.querySelectorAll('.bento-item, .timeline-content');

    cards.forEach(card => {
        // Create Glare Element
        const glare = document.createElement('div');
        glare.classList.add('glare');
        card.appendChild(glare);

        card.addEventListener('mousemove', (e) => {
            // Don't apply tilt if hovering over a link or image
            if (e.target.tagName === 'A' || e.target.tagName === 'IMG' || e.target.closest('a')) {
                return;
            }

            const rect = card.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;

            const centerX = rect.width / 2;
            const centerY = rect.height / 2;

            // Reduced intensity for timeline items (3 degrees instead of 12)
            // Keep higher intensity for bento and project cards
            let intensity = 12;
            if (card.classList.contains('timeline-content')) {
                intensity = 3; // Much less dramatic for experience section
            }

            const rotateX = ((y - centerY) / centerY) * -intensity;
            const rotateY = ((x - centerX) / centerX) * intensity;

            card.style.transform = `perspective(800px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) scale(1.02)`;

            // Glare Position
            glare.style.left = `${x - 100}px`; // Center glare (200px width / 2)
            glare.style.top = `${y - 100}px`;
            glare.style.opacity = '1';
        });

        card.addEventListener('mouseleave', () => {
            card.style.transform = 'perspective(800px) rotateX(0) rotateY(0) scale(1)';
            glare.style.opacity = '0';
        });
    });

    fetchLeetCodeStats();
    fetchLeetCodeCalendarStats();

    // --- Profile Image Hover Effect ---
    const photoCard = document.querySelector('.photo-card');
    if (photoCard) {
        const profileImg = photoCard.querySelector('.profile-img');
        if (profileImg) {
            // Store the original source
            const originalSrc = profileImg.getAttribute('src'); // Get the attribute value directly
            const hoverSrc = 'display_picturev2.png';

            console.log('Hover effect initialized for photo-card.');
            console.log('Original Image Source:', originalSrc);
            console.log('Hover Image Source:', hoverSrc);

            // Preload the hover image
            const preloadImg = new Image();
            preloadImg.src = hoverSrc;

            photoCard.addEventListener('mouseenter', () => {
                console.log('Mouse enter photo-card: switching to', hoverSrc);
                profileImg.setAttribute('src', hoverSrc);
            });

            photoCard.addEventListener('mouseleave', () => {
                console.log('Mouse leave photo-card: switching to', originalSrc);
                profileImg.setAttribute('src', originalSrc);
            });
        }
    }
    // --- End of Profile Image Hover Effect ---

    // --- Spotlight Effect ---
    const spotlightCards = document.querySelectorAll('.bento-item');
    spotlightCards.forEach(card => {
        card.addEventListener('mousemove', (e) => {
            const rect = card.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;

            card.style.setProperty('--mouse-x', `${x}px`);
            card.style.setProperty('--mouse-y', `${y}px`);
        });
    });

    // --- 3D Stacking Scroll Effect for Experience Cards ---
    function update3DStackEffect() {
        const timelineItems = document.querySelectorAll('.timeline-item');
        const stickyTop = 100; // Match the CSS sticky top value

        timelineItems.forEach((item, index) => {
            const rect = item.getBoundingClientRect();
            const itemTop = rect.top;
            const itemHeight = rect.height;

            // Calculate how far this item has scrolled past its sticky position
            const scrollProgress = Math.max(0, Math.min(1, (stickyTop - itemTop) / (itemHeight * 0.5)));

            // Check if there's a card below this one that's approaching
            let pushBackProgress = 0;
            if (index < timelineItems.length - 1) {
                const nextItem = timelineItems[index + 1];
                const nextRect = nextItem.getBoundingClientRect();
                const nextTop = nextRect.top;

                // Calculate how close the next card is to pushing this one back
                // When next card is within viewport height of sticky position, start pushing
                const pushDistance = window.innerHeight * 0.6;
                const distanceToSticky = nextTop - stickyTop;
                pushBackProgress = Math.max(0, Math.min(1, 1 - (distanceToSticky / pushDistance)));
            }

            // Calculate scale and translateZ based on scroll progress
            // Each subsequent card should be slightly smaller and further back
            const baseScale = 1 - (index * 0.02); // Each card starts slightly smaller
            const scrollScale = scrollProgress * 0.15; // Scale down as it scrolls past
            const pushBackScale = pushBackProgress * 0.12; // Scale down when pushed by next card
            const scale = baseScale - scrollScale - pushBackScale;

            const scrollTranslateZ = -(scrollProgress * 100); // Move back when scrolled past
            const pushBackTranslateZ = -(pushBackProgress * 80); // Move back when pushed
            const baseTranslateZ = -(index * 20); // Base depth for stacking
            const translateZ = scrollTranslateZ + pushBackTranslateZ + baseTranslateZ;

            const opacity = 1 - (scrollProgress * 0.3) - (pushBackProgress * 0.2); // Fade on both

            // Calculate blur - increases as card goes back in 3D space
            const scrollBlur = scrollProgress * 8; // Max 8px blur when scrolled past
            const pushBackBlur = pushBackProgress * 5; // Max 5px blur when pushed back
            const blurAmount = scrollBlur + pushBackBlur;

            // Apply transforms
            const content = item.querySelector('.timeline-content');
            const dot = item.querySelector('.timeline-dot');

            if (content) {
                content.style.transform = `
                    scale(${Math.max(0.8, scale)}) 
                    translateZ(${translateZ}px)
                    rotateX(${(scrollProgress + pushBackProgress * 0.5) * 2}deg)
                `;
                content.style.opacity = Math.max(0.6, opacity);
                content.style.filter = `brightness(${1 - (scrollProgress + pushBackProgress) * 0.2}) blur(${blurAmount}px)`;
            }

            if (dot) {
                dot.style.transform = `scale(${1 - (scrollProgress + pushBackProgress * 0.5) * 0.3})`;
                dot.style.opacity = Math.max(0.5, 1 - (scrollProgress + pushBackProgress * 0.5) * 0.5);
            }
        });
    }

    // Run on scroll
    window.addEventListener('scroll', update3DStackEffect);
    // Run on load
    update3DStackEffect();

    // --- Premium Scroll Effects ---

    // 1. Navbar stays visually consistent on scroll
    const navbar = document.querySelector('.navbar');

    function updateNavbar() {
        if (navbar) {
            navbar.classList.remove('scrolled');
        }
    }

    // 2. Parallax Background Effect - DISABLED per user preference
    // const bgGradient = document.querySelector('.bg-gradient');
    // const bgGrid = document.querySelector('.bg-grid');

    // function updateParallax() {
    //     const scrolled = window.pageYOffset;
    //     const parallaxSpeed = 0.5;
    //     
    //     if (bgGradient) {
    //         bgGradient.style.transform = `translateY(${scrolled * parallaxSpeed}px)`;
    //     }
    //     if (bgGrid) {
    //         bgGrid.style.transform = `translateY(${scrolled * parallaxSpeed * 0.3}px)`;
    //     }
    // }

    // Helper function to check if element is in viewport
    function isElementInView(element) {
        const rect = element.getBoundingClientRect();
        return rect.top < window.innerHeight * 0.8 && rect.bottom > 0;
    }

    // 3. Scroll Reveal Animations
    function revealOnScroll() {
        const reveals = document.querySelectorAll('.scroll-reveal');

        reveals.forEach(element => {
            const elementTop = element.getBoundingClientRect().top;
            const elementBottom = element.getBoundingClientRect().bottom;
            const windowHeight = window.innerHeight;

            // Reveal when element is 20% into viewport
            if (elementTop < windowHeight * 0.8 && elementBottom > 0) {
                element.classList.add('revealed');
            }
        });
    }

    // 4. Counter Animations for Stats
    // Counts like draup.com's figures: from zero over two seconds, once the
    // figure is on screen rather than whenever its data happens to arrive.
    function animateCounter(element, target, duration = 2000) {
        if ('IntersectionObserver' in window && !element.dataset.counterSeen) {
            const watcher = new IntersectionObserver((entries) => {
                if (!entries.some(entry => entry.isIntersecting)) return;
                watcher.disconnect();
                element.dataset.counterSeen = 'yes';
                animateCounter(element, target, duration);
            }, { threshold: 0.4 });
            watcher.observe(element);
            return;
        }
        const start = 0;
        const increment = target / (duration / 16); // 60fps
        let current = start;

        element.classList.add('counting');

        const timer = setInterval(() => {
            current += increment;
            if (current >= target) {
                element.textContent = target;
                console.log('Counter animation complete:', element.id, 'final value:', target);
                clearInterval(timer);
                element.classList.remove('counting');
            } else {
                element.textContent = Math.floor(current);
            }
        }, 16);
    }

    // Track which counters have been animated
    const animatedCounters = new Set();

    function checkCounters() {
        const counterElements = [
            { id: 'gh-total-contributions', animated: false },
            { id: 'gh-repos', animated: false },
            { id: 'gh-last-year', animated: false },
            { id: 'gh-past-5-years', animated: false },
            { id: 'lc-total', animated: false },
            { id: 'lc-easy', animated: false },
            { id: 'lc-medium', animated: false },
            { id: 'lc-hard', animated: false }
        ];

        counterElements.forEach(counter => {
            const element = document.getElementById(counter.id);
            if (element && !animatedCounters.has(counter.id)) {
                const rect = element.getBoundingClientRect();
                const inView = rect.top < window.innerHeight * 0.8 && rect.bottom > 0;

                if (inView) {
                    // Get target from data attribute
                    const target = parseInt(element.getAttribute('data-target'));
                    console.log('checkCounters:', counter.id, 'data-target:', element.getAttribute('data-target'), 'parsed:', target, 'inView:', inView);
                    if (!isNaN(target) && target > 0) {
                        animateCounter(element, target);
                        animatedCounters.add(counter.id);
                    }
                }
            }
        });
    }

    // 5. Add scroll-reveal class to project cards
    function initScrollReveal() {
        const projectCards = document.querySelectorAll('.project-card');
        projectCards.forEach((card, index) => {
            card.classList.add('scroll-reveal');
            if (index < 6) {
                card.classList.add(`delay-${index + 1}`);
            }
        });

        // Initial check
        revealOnScroll();
    }

    // Optimized scroll handler using requestAnimationFrame
    let ticking = false;

    function onScroll() {
        if (!ticking) {
            window.requestAnimationFrame(() => {
                updateNavbar();
                // updateParallax(); // Disabled per user preference
                revealOnScroll();
                checkCounters();
                ticking = false;
            });
            ticking = true;
        }
    }

    // Initialize
    initScrollReveal();
    window.addEventListener('scroll', onScroll);

    // Run once on load
    updateNavbar();
    // updateParallax(); // Disabled per user preference
    revealOnScroll();

    // --- Smooth Anchor Scrolling ---
    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', function (e) {
            const href = this.getAttribute('href');
            if (href === '#') return;

            e.preventDefault();
            const target = document.querySelector(href);
            if (target) {
                const navbarHeight = (navbar?.getBoundingClientRect().bottom || 64) + 16;
                const targetPosition = target.getBoundingClientRect().top + window.pageYOffset - navbarHeight;

                window.scrollTo({
                    top: targetPosition,
                    behavior: reducedMotion.matches ? 'instant' : 'smooth'
                });

                history.pushState(null, null, href);
            }
        });
    });

    // --- Cursor Trail Effect ---
    let particles = [];
    const maxParticles = 20;
    const colors = ['#8A42D1', '#6B5FCD', '#4CC9F0', '#5BBEF0'];

    if (!('ontouchstart' in window)) {
        document.addEventListener('mousemove', (e) => {
            const particle = document.createElement('div');
            particle.className = 'cursor-trail';

            const color = colors[Math.floor(Math.random() * colors.length)];
            particle.style.background = color;
            particle.style.left = e.clientX + 'px';
            particle.style.top = e.clientY + 'px';

            document.body.appendChild(particle);
            particles.push(particle);

            setTimeout(() => {
                particle.remove();
                particles.shift();
            }, 600);

            if (particles.length > maxParticles) {
                const oldParticle = particles.shift();
                oldParticle.remove();
            }
        });
    }

    // --- Text Scramble Animation ---
    class TextScramble {
        constructor(el) {
            this.el = el;
            this.chars = '!<>-_\\/[]{}—=+*^?#________';
            this.update = this.update.bind(this);
        }

        setText(newText) {
            const oldText = this.el.innerText;
            const length = Math.max(oldText.length, newText.length);
            const promise = new Promise((resolve) => this.resolve = resolve);
            this.queue = [];

            for (let i = 0; i < length; i++) {
                const from = oldText[i] || '';
                const to = newText[i] || '';
                const start = Math.floor(Math.random() * 40);
                const end = start + Math.floor(Math.random() * 40);
                this.queue.push({ from, to, start, end });
            }

            cancelAnimationFrame(this.frameRequest);
            this.frame = 0;
            this.update();
            return promise;
        }

        update() {
            let output = '';
            let complete = 0;

            for (let i = 0, n = this.queue.length; i < n; i++) {
                let { from, to, start, end, char } = this.queue[i];

                if (this.frame >= end) {
                    complete++;
                    output += to;
                } else if (this.frame >= start) {
                    if (!char || Math.random() < 0.28) {
                        char = this.randomChar();
                        this.queue[i].char = char;
                    }
                    output += char;
                } else {
                    output += from;
                }
            }

            this.el.innerHTML = output;

            if (complete === this.queue.length) {
                this.resolve();
            } else {
                this.frameRequest = requestAnimationFrame(this.update);
                this.frame++;
            }
        }

        randomChar() {
            return this.chars[Math.floor(Math.random() * this.chars.length)];
        }
    }

    const sectionTitles = document.querySelectorAll('.section-title');
    const scrambledTitles = new Set();

    function scrambleTitles() {
        sectionTitles.forEach(title => {
            if (scrambledTitles.has(title)) return;

            const rect = title.getBoundingClientRect();
            if (rect.top < window.innerHeight * 0.8 && rect.bottom > 0) {
                const fx = new TextScramble(title);
                const originalText = title.textContent;
                fx.setText(originalText);
                scrambledTitles.add(title);
            }
        });
    }

    window.addEventListener('scroll', scrambleTitles);
    scrambleTitles();
});
