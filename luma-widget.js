/* ==========================================================================
   Luma AI Realtime Chat & Presence Widget (Lando Dark Olive + Lime Skin)
   Preserves 100% of live SSE & presence API from original script.js
   ========================================================================== */

(function () {
  'use strict';

  const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';

  const DECK_STORAGE_KEY = 'luma_starter_deck_v2';

  const starterPool = [
    // 1. Google (4)
    'How does Samarth’s systems background fit Google Cloud & Borg-scale infrastructure teams?',
    'Explain how Maglev consistent hashing in Tetrux compares to Google’s Maglev load balancer.',
    'Which of Samarth’s distributed systems & ML infra projects best align with Google SWE roles?',
    'How does Samarth’s work across AWS IAM and Orion prepare him for Google Security & Systems?',

    // 2. Apple (4)
    'How does Samarth’s macOS Swift work on Bitmoji Dock showcase fit for Apple OS & AI teams?',
    'Evaluate Samarth’s privacy-first AWS IAM & local-first AI craft for Apple Engineering.',
    'Compare Samarth’s Rust systems & Ableton Live 12 C++/TS tooling to Apple Core Audio & Cloud.',
    'How does Samarth balance low-level C++23 performance with Apple-level product polish?',

    // 3. Meta (4)
    'How does Samarth’s Draup scale (100+ APIs, 5x faster queries) translate to Meta Infra roles?',
    'Explain how ButterDB B-Tree & WAL durability connect to Meta database & storage teams.',
    'How does Tetrux thread-per-core L4 load balancing map to Meta Katran & edge networking?',
    'Walk through Samarth’s high-throughput production backend readiness for Meta E4/E5 interviews.',

    // 4. OpenAI (4)
    'How does Samarth’s real-time Luma GPT-Live WebSocket bridge align with OpenAI Applied AI roles?',
    'Evaluate Orion (Ray-inspired C++23 distributed runtime) for OpenAI training & inference infra.',
    'How does Samarth orchestrate low-latency function-calling agents relevant to OpenAI Platform?',
    'Summarize Samarth’s Triton/ONNX MLInfra and distributed scheduler experience for OpenAI.',

    // 5. Anthropic (4)
    'How does Samarth’s safety-checked Luma voice & screening design align with Anthropic roles?',
    'Explain how Orion C++23 distributed futures & object references map to Anthropic compute infra.',
    'How does Samarth use Claude & zero-trust verification in ways relevant to Anthropic Security?',
    'Which of Samarth’s Rust & C++23 systems builds best demonstrate rigor for Anthropic Systems?',

    // 6. NVIDIA (4)
    'Tell me about Samarth’s 60x CuPy GPU speedup and how it prepares him for NVIDIA systems roles.',
    'How does Orion’s C++23 runtime & MLInfra Triton/ONNX work map to NVIDIA inference stacks?',
    'Explain Samarth’s kernel-bypass networking (AF_XDP, UMEM, io_uring) for NVIDIA NIC/DPDK teams.',
    'Why does Samarth’s mix of C++23, Rust, and CUDA-ecosystem profiling suit NVIDIA Engineering?',

    // 7. Netflix (4)
    'How does Samarth’s AWS IAM access-control & resiliency work fit Netflix Cloud Platform?',
    'Compare Tetrux zero-dependency Rust L4 load balancing to Netflix edge & traffic infra.',
    'How does Samarth’s Redis caching (70% faster loads) & observability work suit Netflix?',
    'Summarize Samarth’s distributed microservice ownership for high-autonomy Netflix teams.',

    // 8. Stripe (4)
    'How does Samarth’s AWS IAM least-privilege & API reliability experience align with Stripe?',
    'Explain how ButterDB WAL durability & MVCC reasoning map to Stripe ledger & database infra.',
    'How does Samarth’s Postgres optimization and 100+ Django API scaling translate to Stripe?',
    'What zero-trust & agent PoP security patterns did Samarth build that resonate with Stripe?',

    // 9. Databricks (4)
    'How does MetaPruning’s interval-tree lakehouse pruning apply to Databricks Photon & Delta?',
    'Compare Samarth’s Orion C++23 Ray-like runtime to Databricks distributed compute engines.',
    'Walk through Samarth’s storage engine & parquet pruning research for Databricks Lakehouse roles.',
    'How does Samarth’s Kafka/Kubernetes JobHarvestor pipeline compare to Databricks data ingestion?',

    // 10. Snowflake (4)
    'Explain how ButterDB & MetaPruning align directly with Snowflake Storage & Query Optimizer teams.',
    'How does Samarth’s MongoDB WiredTiger TTL regression analysis translate to Snowflake systems?',
    'Compare B-Trees vs LSM trees from Samarth’s essay for Snowflake Database Internals roles.',
    'How does Samarth’s C++23 memory & latency profiling prepare him for Snowflake Core Engineering?',

    // 11. Jane Street (4)
    'How does Samarth’s thread-per-core Rust work in Tetrux fit Jane Street ultra-low-latency systems?',
    'Explain Samarth’s compiler frontend work in Simple Rust for Jane Street language/tools teams.',
    'How does Samarth’s kqueue/epoll & AF_XDP zero-copy design translate to Jane Street Networking?',
    'Walk through Samarth’s deterministic memory safety & systems debugging style for Jane Street.',

    // 12. Citadel (4)
    'Why does Samarth’s modern C++23 runtime Orion stand out for Citadel Core Engineering?',
    'How did Samarth diagnose a 57% WiredTiger tail-latency regression relevant to Citadel?',
    'Compare Tetrux’s deterministic Rust L4 packet path to Citadel high-throughput infrastructure.',
    'Summarize Samarth’s C++23, Rust, and Python performance tuning fit for Citadel Quant Infra.',

    // 13. Hudson River Trading (4)
    'How does Samarth’s C++23 & Rust zero-copy I/O background align with Hudson River Trading?',
    'Explain how Tetrux avoids allocations & locks per core in a way Hudson River Trading values.',
    'Which C++23 concurrency & RPC benchmarks from Orion suit Hudson River Trading teams?',
    'How does Samarth’s Linux FUSE & virtual-memory kernel exploration align with Hudson River Trading?',

    // 14. Two Sigma (4)
    'How does Samarth’s Python/C++23 hybrid runtime experience fit Two Sigma Modeling & Core Infra?',
    'Explain how JobHarvestor & MLInfra distributed pipelines map to Two Sigma Data Engineering.',
    'What testing, TDD, and profiler automation does Samarth use that fits Two Sigma standards?',
    'Summarize Samarth’s Northeastern ML/systems research for Two Sigma engineering teams.',

    // 15. Jump Trading (4)
    'How do AF_XDP, UMEM rings, and io_uring in Tetrux relate to Jump Trading low-latency infra?',
    'Walk through Samarth’s C++23 lock/object lifecycle patterns in Orion for Jump Trading.',
    'How does Samarth’s Rust zero-unsafe discipline in Simple Rust compare to Jump Trading tooling?',
    'Which GitHub repos best showcase Samarth’s packet-level & bare-metal speed for Jump Trading?',

    // 16. xAI (4)
    'How does Orion’s C++23 distributed scheduler align with xAI large-cluster runtime engineering?',
    'Explain how S3 Hive’s encrypted peer-to-peer Rust storage maps to xAI checkpoint storage teams.',
    'How does Samarth’s Triton/ONNX serving pipeline in MLInfra translate to xAI Inference?',
    'Evaluate Samarth’s high-velocity shipping cadence from Seattle AWS & Draup for xAI.',

    // 17. Perplexity (4)
    'How does Samarth’s Elasticsearch & real-time RAG pipeline work fit Perplexity Search Infra?',
    'Explain how Luma AI’s sub-second streaming SSE + voice agent orchestration compares to Perplexity.',
    'How does JobHarvestor’s URL deduplication & Kafka crawler pipeline map to Perplexity indexing?',
    'Walk through Samarth’s low-latency API caching & LLM tooling for Perplexity Engineering.',

    // 18. Cursor (4)
    'How does Samarth’s Simple Rust compiler frontend & static-analysis background fit Cursor teams?',
    'Explain how Bitmoji Dock & Ableton AI Copilot showcase IDE-grade AI UX fit for Cursor.',
    'How does Samarth’s Prof. Jenny Ren performance debugging research apply to Cursor code intel?',
    'Compare Samarth’s latency-obsessed streaming AI interfaces to Cursor’s product philosophy.',

    // 19. Scale AI (4)
    'How does Samarth’s multi-agent orchestration (Secret Hitler AI & Luma) fit Scale AI?',
    'Explain how JobHarvestor’s Kafka/K8s/DLQ architecture maps to Scale AI data pipelines.',
    'How does Samarth’s automated evaluation & static/dynamic bug localization fit Scale AI teams?',
    'Summarize Samarth’s full-stack TypeScript + Python/FastAPI speed for Scale AI roles.',

    // 20. Cloudflare (4)
    'How does Tetrux (thread-per-core Rust L4 LB with Maglev & AF_XDP) mirror Cloudflare Pingora?',
    'Explain how S3 Hive’s decentralized Rust object store compares to Cloudflare R2 architecture.',
    'How does Samarth’s edge authentication & Twilio/FastAPI reverse-proxy work fit Cloudflare?',
    'Walk through why Cloudflare edge networking teams should inspect Samarth’s Rust repos first.',

    // 21. Airbnb (4)
    'How does Samarth’s AWS IAM trust architecture & spam screening align with Airbnb Trust teams?',
    'Explain how Samarth scaled 100+ search/analytics APIs at Draup in ways valuable to Airbnb.',
    'How does Samarth pair full-stack UI craft with resilient Postgres/Redis backends for Airbnb?',
    'What Datadog observability (40% faster ops) practices does Samarth bring to Airbnb Services?',

    // 22. Uber (4)
    'How does Samarth’s Kafka, Redis, & high-throughput API work translate to Uber Core Infra?',
    'Explain how Tetrux P2C & Maglev load balancing address tail-latency spikes at Uber scale.',
    'How does MetaPruning’s lakehouse interval pruning connect to Uber’s analytical storage stack?',
    'Compare Samarth’s real-time telephony voice bridge latency budget to Uber Marketplace systems.',

    // 23. Palantir (4)
    'How does Samarth’s AWS IAM fine-grained authorization experience map directly to Palantir?',
    'Explain how MetaPruning’s metadata lakehouse pruning relates to Palantir Foundry datasets.',
    'How does Samarth’s NSF SPHERE Cyber Security testbed work align with Palantir Fed/Sec teams?',
    'Evaluate Samarth’s ability to ship full-stack React/Python data platforms fast for Palantir.',

    // 24. Coinbase (4)
    'How do Samarth’s Ed25519 Proof-of-Possession & AWS IAM skills apply to Coinbase Security?',
    'Explain how S3 Hive’s encrypted self-healing P2P storage aligns with Coinbase distributed infra.',
    'How does ButterDB’s transactional WAL durability relate to Coinbase high-integrity backends?',
    'Summarize Samarth’s API rate-limiting, audit-logging, and zero-trust posture for Coinbase.',

    // 25. Waymo (4)
    'How does Samarth’s C++23 Orion runtime & 60x GPU imaging work translate to Waymo Systems?',
    'Explain how NSF SPHERE IoT hardening & real-time telemetry reliability map to Waymo Infra.',
    'How does MLInfra (Triton, ONNX, GCP) connect to Waymo onboard/offboard ML workflows?',
    'Compare Samarth’s C++23 performance debugging & data pipeline work to Waymo Storage & Sim.'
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
