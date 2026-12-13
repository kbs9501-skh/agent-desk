(() => {
  const SESSION_FEED_KEY = "agent_desk_muse_feed_v1";
  const SESSION_TOKEN_KEY = "agent_desk_session_token_v1";
  const CONFIG_KEY = "agent_desk_config_v1";
  const POLL_INTERVAL_MS = 25000;

  const els = {
    authStatus: document.getElementById("authStatus"),
    settingsToggleBtn: document.getElementById("settingsToggleBtn"),
    settingsPanel: document.getElementById("settingsPanel"),
    relayUrlInput: document.getElementById("relayUrlInput"),
    googleClientIdInput: document.getElementById("googleClientIdInput"),
    saveSettingsBtn: document.getElementById("saveSettingsBtn"),
    googleSignInContainer: document.getElementById("googleSignInContainer"),
    logoutBtn: document.getElementById("logoutBtn"),
    pollStatusText: document.getElementById("pollStatusText"),
    manualPollBtn: document.getElementById("manualPollBtn"),
    clearLocalFeedBtn: document.getElementById("clearLocalFeedBtn"),
    chatFeed: document.getElementById("chatFeed"),
    composerForm: document.getElementById("composerForm"),
    targetSelect: document.getElementById("targetSelect"),
    targetHint: document.getElementById("targetHint"),
    messageInput: document.getElementById("messageInput"),
    sendBtn: document.getElementById("sendBtn"),
  };

  let pollTimer = null;
  let isPolling = false;
  const ackedIds = new Set();

  function loadConfig() {
    const params = new URLSearchParams(window.location.search);
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}");
    } catch (_) {
      saved = {};
    }
    return {
      relayUrl: (params.get("relay") || saved.relayUrl || "").trim().replace(/\/+$/, ""),
      googleClientId: (params.get("client_id") || saved.googleClientId || "").trim(),
    };
  }

  function saveConfig(cfg) {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  }

  function getSessionToken() {
    return sessionStorage.getItem(SESSION_TOKEN_KEY) || "";
  }

  function setSessionToken(token) {
    if (token) {
      sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
    updateAuthUI();
  }

  function loadFeed() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(SESSION_FEED_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveFeed(items) {
    sessionStorage.setItem(SESSION_FEED_KEY, JSON.stringify(items));
  }

  function appendFeedItem(item) {
    const items = loadFeed();
    if (item.dedupeKey && items.some((x) => x.dedupeKey === item.dedupeKey)) {
      return false;
    }
    items.push(item);
    saveFeed(items);
    renderFeed();
    return true;
  }

  function formatTime(ts) {
    const d = ts ? new Date(ts * 1000) : new Date();
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function renderFeed() {
    const items = loadFeed();
    els.chatFeed.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML =
        "아직 대화가 없어요. 우측 상단 <strong>연결 설정</strong>에서 릴레이 주소와 Google 로그인을 마친 뒤 지시를 보내보세요.";
      els.chatFeed.appendChild(empty);
      return;
    }

    for (const item of items) {
      const card = document.createElement("article");
      const roleClass =
        item.role === "user"
          ? "msg-user"
          : item.role === "muse"
          ? "msg-muse"
          : "msg-pickle";
      card.className = `msg-card ${roleClass}`;

      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const label = document.createElement("span");
      label.textContent = item.senderLabel || "알림";
      const time = document.createElement("span");
      time.textContent = formatTime(item.ts);
      meta.append(label, time);

      const body = document.createElement("div");
      body.className = "msg-body";
      body.textContent = item.text || "";

      card.append(meta, body);
      els.chatFeed.appendChild(card);
    }
    els.chatFeed.scrollTop = els.chatFeed.scrollHeight;
  }

  function updateAuthUI() {
    const token = getSessionToken();
    if (token) {
      els.authStatus.textContent = "세션 연결됨";
      els.authStatus.className = "status-pill status-on";
      els.logoutBtn.classList.remove("hidden");
    } else {
      els.authStatus.textContent = "로그인 필요";
      els.authStatus.className = "status-pill status-off";
      els.logoutBtn.classList.add("hidden");
    }
  }

  function updateTargetHint() {
    if (els.targetSelect.value === "muse") {
      els.targetHint.textContent = "✨ 메타 뮤즈 선택: Google 세션 토큰으로 릴레이 큐에 전송합니다.";
    } else {
      els.targetHint.textContent = "🥒 피클AI 선택: 기본 비서실 로컬 메모로 기록됩니다.";
    }
  }

  async function apiFetch(path, options = {}) {
    const cfg = loadConfig();
    if (!cfg.relayUrl) {
      throw new Error("Render 릴레이 서버 주소를 먼저 설정해 주세요.");
    }
    const token = getSessionToken();
    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch(`${cfg.relayUrl}${path}`, {
      ...options,
      headers,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) {
        setSessionToken("");
      }
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    return data;
  }

  async function handleGoogleCredential(response) {
    try {
      const data = await apiFetch("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ id_token: response.credential }),
      });
      setSessionToken(data.token);
      els.settingsPanel.classList.add("hidden");
      appendFeedItem({
        role: "pickle",
        senderLabel: "🥒 시스템",
        text: "Google 로그인 및 릴레이 세션 발급이 완료됐어요.",
        ts: Math.floor(Date.now() / 1000),
      });
      pollReplies();
    } catch (err) {
      appendFeedItem({
        role: "pickle",
        senderLabel: "⚠️ 로그인 오류",
        text: `세션 발급 실패: ${err.message}`,
        ts: Math.floor(Date.now() / 1000),
      });
    }
  }

  function initGoogleButton() {
    const cfg = loadConfig();
    els.googleSignInContainer.innerHTML = "";
    if (!cfg.googleClientId || !window.google || !window.google.accounts) {
      return;
    }
    window.google.accounts.id.initialize({
      client_id: cfg.googleClientId,
      callback: handleGoogleCredential,
    });
    window.google.accounts.id.renderButton(els.googleSignInContainer, {
      theme: "outline",
      size: "medium",
      text: "signin_with",
    });
  }

  async function pollReplies() {
    if (isPolling || !getSessionToken() || !loadConfig().relayUrl) {
      return;
    }
    isPolling = true;
    try {
      const data = await apiFetch("/api/muse-chat/replies", { method: "GET" });
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        if (ackedIds.has(item.id)) continue;
        appendFeedItem({
          dedupeKey: `muse_reply:${item.id}`,
          role: "muse",
          senderLabel: "✨ 메타 뮤즈 (Meta Muse)",
          text: item.reply,
          ts: item.replied_at || Math.floor(Date.now() / 1000),
        });
        await apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ id: item.id }),
        });
        ackedIds.add(item.id);
      }
      els.pollStatusText.textContent = `최근 확인: ${formatTime()} (25초마다 자동 확인)`;
    } catch (err) {
      els.pollStatusText.textContent = `확인 오류: ${err.message}`;
    } finally {
      isPolling = false;
    }
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollReplies, POLL_INTERVAL_MS);
  }

  els.settingsToggleBtn.addEventListener("click", () => {
    els.settingsPanel.classList.toggle("hidden");
    initGoogleButton();
  });

  els.saveSettingsBtn.addEventListener("click", () => {
    saveConfig({
      relayUrl: els.relayUrlInput.value.trim().replace(/\/+$/, ""),
      googleClientId: els.googleClientIdInput.value.trim(),
    });
    initGoogleButton();
    els.pollStatusText.textContent = "설정이 저장됐어요. Google 로그인을 진행해 주세요.";
  });

  els.logoutBtn.addEventListener("click", () => {
    setSessionToken("");
  });

  els.targetSelect.addEventListener("change", updateTargetHint);
  els.manualPollBtn.addEventListener("click", pollReplies);

  els.clearLocalFeedBtn.addEventListener("click", () => {
    sessionStorage.removeItem(SESSION_FEED_KEY);
    renderFeed();
  });

  els.composerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = els.messageInput.value.trim();
    if (!text) return;

    const target = els.targetSelect.value;
    els.sendBtn.disabled = true;

    try {
      if (target === "muse") {
        if (!getSessionToken()) {
          throw new Error("먼저 연결 설정에서 Google 로그인을 완료해 주세요.");
        }
        const res = await apiFetch("/api/muse-chat/send", {
          method: "POST",
          body: JSON.stringify({ message: text, source: "dashboard" }),
        });
        appendFeedItem({
          dedupeKey: `user_muse:${res.id}`,
          role: "user",
          senderLabel: "나 → ✨ 메타 뮤즈",
          text,
          ts: Math.floor(Date.now() / 1000),
        });
      } else {
        appendFeedItem({
          role: "user",
          senderLabel: "나 → 🥒 피클AI",
          text,
          ts: Math.floor(Date.now() / 1000),
        });
      }
      els.messageInput.value = "";
    } catch (err) {
      appendFeedItem({
        role: "pickle",
        senderLabel: "⚠️ 전송 실패",
        text: err.message,
        ts: Math.floor(Date.now() / 1000),
      });
    } finally {
      els.sendBtn.disabled = false;
    }
  });

  // Boot
  const cfg = loadConfig();
  els.relayUrlInput.value = cfg.relayUrl;
  els.googleClientIdInput.value = cfg.googleClientId;
  if (!cfg.relayUrl || !getSessionToken()) {
    els.settingsPanel.classList.remove("hidden");
  }
  updateAuthUI();
  updateTargetHint();
  renderFeed();
  startPolling();
  window.addEventListener("load", initGoogleButton);
})();
