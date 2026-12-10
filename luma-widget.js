/* ==========================================================================
   Luma AI Realtime Chat & Presence Widget (Lando Dark Olive + Lime Skin)
   Preserves 100% of live SSE & presence API from original script.js
   ========================================================================== */

(function () {
  'use strict';

  const SERVER_URL = 'https://samarthmahendra-github-io.onrender.com';

  const starterPool = [
    'Give me a recruiter-friendly overview of Samarth’s background.',
    'Which of Samarth’s projects best illustrate suitability for frontier AI companies?',
    'Summarize Samarth’s strongest distributed systems & storage projects.',
    'Tell me about Samarth’s experience at AWS, Northeastern SPHERE, and Draup.',
    'How does Luma AI’s real-time voice & chat pipeline work under the hood?',
    'Assess Samarth’s readiness for backend and infrastructure engineering roles.'
  ];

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

    function sendMessage(prefill) {
      const message = (typeof prefill === 'string' ? prefill : input.value).trim();
      if (!message) return;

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
      const picks = [...starterPool].sort(() => 0.5 - Math.random()).slice(0, 3);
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
      if (startersEl && startersEl.children.length === 0) renderStarters();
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

    renderStarters();
  });
})();
