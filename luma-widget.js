/* ==========================================================================
   Luma AI Realtime Chat & Presence Widget (Lando Dark Olive + Lime Skin)
   Preserves 100% of live SSE & presence API from original script.js
   ========================================================================== */

(function () {
  'use strict';

  const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';

  const DECK_STORAGE_KEY = 'luma_starter_deck_v1';

  const starterPool = [
    // 1. Recruiter & Executive Overview (10)
    'Give me a recruiter-friendly overview of Samarth’s background.',
    'Which of Samarth’s projects best illustrate fit for frontier AI labs?',
    'Assess Samarth’s readiness for senior backend & infrastructure roles.',
    'Summarize Samarth’s career arc from DSCE and Draup to NEU and AWS.',
    'What sets Samarth’s systems engineering background apart from peers?',
    'How does Samarth pair low-level systems rigor with polished product UI?',
    'Give me a 60-second hiring manager brief on Samarth Mahendra.',
    'Where can I download Samarth’s resume or inspect his GitHub profile?',
    'Walk through Samarth’s core focus areas: systems vs applied AI.',
    'How can recruiters contact or schedule a meeting with Samarth?',

    // 2. AWS IAM & Cloud Security (10)
    'What is Samarth building as an SDE on AWS IAM in Seattle?',
    'How does AWS IAM experience translate to large-scale auth systems?',
    'Summarize Samarth’s distributed access control & cloud security work.',
    'What cloud tooling does Samarth ship with across AWS, Docker, and K8s?',
    'How does Samarth use OpenTelemetry, Istio, and Terraform in production?',
    'What reliability patterns has Samarth applied to multi-tenant backends?',
    'Explain Samarth’s approach to low-latency authorization checks.',
    'What backend languages and frameworks does Samarth use in production?',
    'How does Samarth handle observability and alerting in cloud services?',
    'What makes Samarth effective on mission-critical identity infrastructure?',

    // 3. Rust Systems: Tetrux, S3 Hive & Simple Rust (10)
    'Explain how Tetrux works as a zero-dependency Rust L4 load balancer.',
    'How does Tetrux leverage thread-per-core kqueue/epoll and AF_XDP?',
    'What Maglev and P2C routing strategies did Samarth implement in Tetrux?',
    'Tell me about S3 Hive: peer-to-peer S3-compatible storage in Rust.',
    'How does S3 Hive handle encrypted replication and self-healing shards?',
    'What is Simple Rust v1.0, and how does it avoid unsafe Rust code?',
    'Why build an indentation-based Rust compiler frontend from scratch?',
    'Compare Samarth’s three flagship Rust builds: Tetrux, S3 Hive, Simple Rust.',
    'What zero-copy networking concepts did Samarth apply with UMEM & io_uring?',
    'Why did Samarth choose Rust for his L4 LB, storage, and compiler builds?',

    // 4. C++23 & Distributed Runtimes (10)
    'Walk through Orion, Samarth’s Ray-inspired C++23 distributed runtime.',
    'How do futures and object references work inside the Orion runtime?',
    'Explain Orion’s gRPC worker orchestration and distributed scheduler.',
    'How does Samarth apply modern C++23 features to systems runtimes?',
    'What lessons from Ray shaped Samarth’s architecture for Orion?',
    'How does Samarth profile and diagnose C++ memory & latency bottlenecks?',
    'Compare Samarth’s distributed task runtime work in C++23 vs Python.',
    'What fault-tolerance patterns govern task execution in Orion?',
    'Where can I read Samarth’s deep dive on building Orion from scratch?',
    'How does Samarth benchmark distributed RPC throughput in C++23?',

    // 5. Storage Engines & Databases (10)
    'What storage engine internals did Samarth build inside ButterDB?',
    'How do B-Tree pages, buffer pool eviction, and WAL durability work in ButterDB?',
    'Explain MetaPruning’s hierarchical interval-tree lakehouse pruning.',
    'How did Samarth trace the 57% MongoDB 4.4 WiredTiger TTL cursor regression?',
    'Summarize Samarth’s direction-aware patch idea for Zigzagged Deletes.',
    'Compare B-Trees vs LSM trees from Samarth’s Modern Storage Engines essay.',
    'How does Samarth design metadata indexing when lakehouse file counts grow?',
    'What hands-on database tuning experience does Samarth have with Postgres?',
    'How has Samarth used Redis, MongoDB, and Elasticsearch in real workloads?',
    'Explain Samarth’s understanding of MVCC, query planning, and partitioning.',

    // 6. Applied AI, Luma & Creative Tools (10)
    'How does Luma AI’s real-time voice & chat pipeline work under the hood?',
    'What roles do FastAPI, Redis, Twilio WebSockets, and Celery play in Luma?',
    'Can I call Luma on the live voice line at (833) 970-3274 right now?',
    'Tell me about Samarth’s AI Copilot extension for Ableton Live 12.',
    'How does Ableton Copilot generate MIDI clips directly in the right-click menu?',
    'What is Bitmoji Dock, the macOS Swift AI companion built with Claude & Gemini?',
    'How does Secret Hitler AI orchestrate 5+ GPT-5 agents in social deduction?',
    'How does Samarth design low-latency function-calling agents and RAG loops?',
    'Compare Samarth’s orchestration of OpenAI and Gemini across his AI builds.',
    'What UX details make Samarth’s applied AI projects feel responsive and native?',

    // 7. Draup Scale, Data Pipelines & ML Infra (10)
    'Tell me about Samarth’s impact as Associate SDE at Draup in Bengaluru.',
    'How did Samarth scale 100+ APIs across Django, Postgres, and Elasticsearch?',
    'How did Samarth achieve ~5x faster query aggregations at Draup?',
    'How did Redis caching cut load times by 70% during his Draup internship?',
    'How did Datadog observability speed up backend operations by 40% at Draup?',
    'Explain JobHarvestor’s Kafka ingestion, K8s workers, URL dedup, and DLQ.',
    'What does MLInfra do with Triton, ONNX conversion, FastAPI, and GCP?',
    'How does Samarth trace distributed pipelines end-to-end with OpenTelemetry?',
    'What API migration challenges did Samarth own at Draup’s data platform?',
    'Compare Draup’s production Python/Celery stack with Samarth’s systems projects.',

    // 8. Northeastern Research, SPHERE & Medical GPU (10)
    'Tell me about Samarth’s NSF SPHERE Research Engineer work at Northeastern.',
    'How did Samarth harden and scale server-side IoT testbeds for SPHERE?',
    'What automated performance debugging research did he do with Prof. Jenny Ren?',
    'How does Samarth combine static and dynamic analysis for bug localization?',
    'Explain Samarth’s 60x GPU throughput speedup in DICOM myocardium analysis.',
    'How did CuPy and OpenCV multiprocessing accelerate medical imaging at DSCE?',
    'Summarize Samarth’s MS in Computer Science focus at Northeastern (2024–2025).',
    'How did Samarth’s BE CS foundation at DSCE launch his systems career?',
    'What networking security lessons came out of Northeastern’s Cyber Institute?',
    'How does Samarth bridge academic systems research into production engineering?',

    // 9. Full-Stack, Testing, Open Source & Habits (10)
    'What did Samarth build across his 55+ open-source GitHub repositories?',
    'Tell me about Samarth’s FUSE filesystems and virtual memory kernel repos.',
    'Explain Samarth’s Java Portfolio MVC app backed by 100+ JUnit tests.',
    'What workflows power Samarth’s React, Node.js, and MongoDB Q&A platform?',
    'Which of Samarth’s four Hashnode essays is the best technical starting point?',
    'What TDD and code-quality practices does Samarth emphasize in backend work?',
    'Summarize Samarth’s consistent coding habits across LeetCode and GitHub.',
    'How does Samarth’s TypeScript work span frontend UI and Ableton SDK tooling?',
    'Which project best showcases Samarth’s command of Linux kernel & network I/O?',
    'Ask me to rank Samarth’s top 3 engineering builds by technical difficulty.',

    // 10. Community, Collaboration & Next Steps (10)
    'How is Samarth involved in Boston Code & Coffee and local AI Meetups?',
    'What kinds of backend, systems, or AI teams is Samarth best suited to join?',
    'Help me draft 3 deep-dive interview questions tailored to Samarth’s resume.',
    'Which repo should an interviewer read first to evaluate Samarth’s Rust code?',
    'Which repo best demonstrates Samarth’s C++23 and concurrency mastery?',
    'Compare how Samarth approaches distributed storage vs distributed compute.',
    'What makes Samarth’s mix of Seattle AWS scale and startup speed valuable?',
    'Summarize Samarth’s measurable engineering metrics (5x, 70%, 60x, 100+ APIs).',
    'Give me the direct links to book time or email Samarth right after this chat.',
    'What would Samarth build first if joining an infrastructure engineering team?'
  ];

  let memoryDeck = null;
  let memoryCursor = 0;

  function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function createShuffledDeck(avoidFirst) {
    const deck = [];
    for (let i = 0; i < starterPool.length; i++) deck.push(i);
    shuffleArray(deck);
    if (avoidFirst && avoidFirst.length) {
      const avoid = new Set(avoidFirst);
      for (let slot = 0; slot < Math.min(3, deck.length); slot++) {
        if (avoid.has(deck[slot])) {
          const swapIdx = deck.findIndex((val, idx) => idx >= 3 && !avoid.has(val));
          if (swapIdx !== -1) {
            const tmp = deck[slot];
            deck[slot] = deck[swapIdx];
            deck[swapIdx] = tmp;
          }
        }
      }
    }
    return deck;
  }

  function loadDeckState() {
    try {
      const raw = window.sessionStorage.getItem(DECK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          Array.isArray(parsed.deck) &&
          parsed.deck.length === starterPool.length &&
          typeof parsed.cursor === 'number'
        ) {
          memoryDeck = parsed.deck;
          memoryCursor = parsed.cursor;
          return;
        }
      }
    } catch (_) {}
    if (!memoryDeck || memoryDeck.length !== starterPool.length) {
      memoryDeck = createShuffledDeck();
      memoryCursor = 0;
    }
  }

  function saveDeckState() {
    try {
      window.sessionStorage.setItem(
        DECK_STORAGE_KEY,
        JSON.stringify({ deck: memoryDeck, cursor: memoryCursor })
      );
    } catch (_) {}
  }

  function nextStarterBatch(count) {
    loadDeckState();
    const picks = [];
    const seen = new Set();
    while (picks.length < count) {
      if (memoryCursor >= memoryDeck.length) {
        const recent = memoryDeck.slice(Math.max(0, memoryDeck.length - count));
        memoryDeck = createShuffledDeck(recent);
        memoryCursor = 0;
      }
      const promptIdx = memoryDeck[memoryCursor++];
      if (!seen.has(promptIdx) && starterPool[promptIdx]) {
        seen.add(promptIdx);
        picks.push(starterPool[promptIdx]);
      }
    }
    saveDeckState();
    return picks;
  }

  function escapeHTML(str) {
    return str.replace(/[&<>"']/g, (tag) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[tag] || tag));
  }

  function linkify(text) {
    return text.replace(/(https?:\/\/[^\s]+)/g, (url) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
    );
  }

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.getElementById('luma-toggle');
    const panel = document.getElementById('luma-panel');
    const closeBtn = document.getElementById('luma-close');
    const input = document.getElementById('luma-input');
    const sendBtn = document.getElementById('luma-send');
    const messages = document.getElementById('luma-messages');
    const startersEl = document.getElementById('luma-starters');
    const launchBtns = document.querySelectorAll('[data-open-luma]');

    if (!toggle || !panel || !messages || !input || !sendBtn) return;

    const chatSessionId = Array.from(
      crypto.getRandomValues(new Uint8Array(16)),
      (b) => b.toString(16).padStart(2, '0')
    ).join('');
    let chatCursor = '0-0';
    const shownEvents = new Set();
    let chatEvents = null;
    let presenceTimer = null;

    function laterEvent(a, b) {
      const [aMs, aSeq] = a.split('-').map(Number);
      const [bMs, bSeq] = b.split('-').map(Number);
      return aMs > bMs || (aMs === bMs && aSeq > bSeq);
    }

    function advanceCursor(id) {
      if (id && laterEvent(id, chatCursor)) chatCursor = id;
    }

    function addMessage(text, sender) {
      const div = document.createElement('div');
      div.className = `luma-msg ${sender}`;
      div.innerHTML = linkify(escapeHTML(text).replace(/\n/g, '<br>'));
      messages.appendChild(div);
      const thinking = document.getElementById('luma-thinking');
      if (thinking) messages.appendChild(thinking);
      messages.scrollTop = messages.scrollHeight;
    }

    function showUpdate(id, text) {
      if (!text || shownEvents.has(id)) return;
      shownEvents.add(id);
      addMessage(text, 'bot');
      advanceCursor(id);
    }

    function sendPresence(here) {
      const url = `${SERVER_URL}/chat/presence?session_id=${chatSessionId}&here=${here ? 1 : 0}`;
      if (!here && navigator.sendBeacon && navigator.sendBeacon(url)) return;
      fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
    }

    function updatePresence() {
      const here = chatEvents !== null && document.visibilityState === 'visible';
      if (here && !presenceTimer) {
        sendPresence(true);
        presenceTimer = setInterval(() => sendPresence(true), 5000);
      } else if (!here && presenceTimer) {
        clearInterval(presenceTimer);
        presenceTimer = null;
        sendPresence(false);
      }
    }

    function stopWatching() {
      if (chatEvents) {
        chatEvents.close();
        chatEvents = null;
      }
      updatePresence();
    }

    function watchBackgroundWork(pending) {
      if (!pending) {
        stopWatching();
        return;
      }
      if (chatEvents || !window.EventSource) return;
      chatEvents = new EventSource(
        `${SERVER_URL}/chat/events?session_id=${chatSessionId}&after=${encodeURIComponent(chatCursor)}`
      );
      chatEvents.addEventListener('message', (event) => {
        const data = JSON.parse(event.data);
        showUpdate(event.lastEventId, data.text);
        if (data.pending === 0) stopWatching();
      });
      chatEvents.addEventListener('status', (event) => {
        if (JSON.parse(event.data).pending === 0) stopWatching();
      });
      updatePresence();
    }

    document.addEventListener('visibilitychange', updatePresence);
    window.addEventListener('pagehide', () => {
      if (presenceTimer) {
        clearInterval(presenceTimer);
        presenceTimer = null;
        sendPresence(false);
      }
    });

    function showThinking() {
      if (document.getElementById('luma-thinking')) return;
      const el = document.createElement('div');
      el.id = 'luma-thinking';
      el.className = 'luma-msg bot';
      el.innerHTML = '<div class="luma-thinking-dots"><span></span><span></span><span></span></div>';
      messages.appendChild(el);
      messages.scrollTop = messages.scrollHeight;
    }

    function hideThinking() {
      const el = document.getElementById('luma-thinking');
      if (el) el.remove();
    }

    let hasUserSentMessage = false;

    function sendMessage(prefill) {
      const message = (typeof prefill === 'string' ? prefill : input.value).trim();
      if (!message) return;

      hasUserSentMessage = true;
      addMessage(message, 'user');
      input.value = '';
      if (startersEl) startersEl.style.display = 'none';
      showThinking();

      fetch(`${SERVER_URL}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          session_id: chatSessionId,
          cursor: chatCursor,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        })
      })
        .then((res) => res.json())
        .then((data) => {
          hideThinking();
          (data.updates || []).forEach((u) => showUpdate(u.id, u.text));
          advanceCursor(data.cursor);
          if (data.output) addMessage(data.output, 'bot');
          else if (data.error) addMessage("Just a moment, I'm still working on your last message.", 'bot');
          watchBackgroundWork(data.pending || 0);
        })
        .catch(() => {
          hideThinking();
          addMessage("Sorry, I'm having trouble reaching the live backend right now. Please try again or call (833) 970-3274.", 'bot');
        });
    }

    function renderStarters() {
      if (!startersEl) return;
      startersEl.innerHTML = '';
      const picks = nextStarterBatch(3);
      picks.forEach((p) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'luma-starter-btn';
        b.textContent = p;
        b.addEventListener('click', () => sendMessage(p));
        startersEl.appendChild(b);
      });
    }

    function openChat() {
      panel.classList.add('is-open');
      panel.setAttribute('aria-hidden', 'false');
      toggle.style.display = 'none';
      if (!hasUserSentMessage) renderStarters();
      if (window.matchMedia('(pointer: fine)').matches) input.focus();
    }

    function closeChat() {
      panel.classList.remove('is-open');
      panel.setAttribute('aria-hidden', 'true');
      toggle.style.display = 'inline-flex';
    }

    window.openLumaChat = openChat;

    toggle.addEventListener('click', openChat);
    if (closeBtn) closeBtn.addEventListener('click', closeChat);
    launchBtns.forEach((b) => b.addEventListener('click', (e) => {
      e.preventDefault();
      openChat();
    }));

    sendBtn.addEventListener('click', () => sendMessage());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendMessage();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel.classList.contains('is-open')) closeChat();
    });
  });
})();
