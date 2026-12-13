(() => {
  const SESSION_TOKEN_KEY = "agent_desk_session_token_v1";
  const AGENT_CLEAR_MARKER_KEY = "agent_desk_agent_clear_ts_v1";
  const CONFIG_KEY = "agent_desk_config_v1";
  const POLL_INTERVAL_MS = 25000;

  const AGENT_META = {
    pickle: { avatar: "🥒", name: "피클AI" },
    orchestrator: { avatar: "🥒", name: "피클AI (오케스트레이터)" },
    muse: { avatar: "✨", name: "메타 뮤즈" },
    instinct: { avatar: "⚡", name: "인스팅트" },
    hark: { avatar: "📌", name: "하크" },
    system: { avatar: "⚙️", name: "시스템" },
  };

  const TARGET_HINTS = {
    all: "오케스트레이터(피클AI)가 분업 배정 후 각 비서와 함께 처리합니다.",
    pickle: "피클AI(오케스트레이터)에게 직접 지시합니다.",
    muse: "메타 뮤즈 큐(/api/muse-chat/send)로 전달합니다.",
    instinct: "인스팅트 분업 작업으로 올립니다 (피클AI 메일/브릿지 연계).",
    hark: "하크 워크스페이스 작업으로 올립니다.",
  };

  const els = {
    authStatus: document.getElementById("authStatus"),
    settingsToggleBtn: document.getElementById("settingsToggleBtn"),
    settingsPanel: document.getElementById("settingsPanel"),
    relayUrlInput: document.getElementById("relayUrlInput"),
    googleClientIdInput: document.getElementById("googleClientIdInput"),
    saveSettingsBtn: document.getElementById("saveSettingsBtn"),
    googleSignInContainer: document.getElementById("googleSignInContainer"),
    logoutBtn: document.getElementById("logoutBtn"),
    agentFeedStatus: document.getElementById("agentFeedStatus"),
    agentRefreshBtn: document.getElementById("agentRefreshBtn"),
    agentClearBtn: document.getElementById("agentClearBtn"),
    agentChatStream: document.getElementById("agentChatStream"),
    agentComposerForm: document.getElementById("agentComposerForm"),
    targetSelect: document.getElementById("targetSelect"),
    targetHint: document.getElementById("targetHint"),
    agentMessageInput: document.getElementById("agentMessageInput"),
    agentSendBtn: document.getElementById("agentSendBtn"),
  };

  let pollTimer = null;
  let isFetching = false;
  let latestItems = [];
  let latestPosts = [];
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

  function updateAuthUI() {
    if (getSessionToken()) {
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
    const val = els.targetSelect.value;
    els.targetHint.textContent = TARGET_HINTS[val] || "";
  }

  function formatTime(ts) {
    const d = ts ? new Date(ts * 1000) : new Date();
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function formatDateLabel(ts) {
    const d = ts ? new Date(ts * 1000) : new Date();
    return d.toLocaleDateString("ko-KR", {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "short",
    });
  }

  function getClearTs() {
    return Number(sessionStorage.getItem(AGENT_CLEAR_MARKER_KEY) || "0") || 0;
  }

  function targetPrefix(target) {
    if (!target || target === "all") return "[전체 분업] ";
    const meta = AGENT_META[target];
    return meta ? `[→ ${meta.name}] ` : "";
  }

  function renderChatStream() {
    const clearTs = getClearTs();
    const events = [];

    for (const item of latestItems) {
      const createdAt = item.created_at || 0;
      if (createdAt > clearTs) {
        events.push({
          sortTs: createdAt,
          sortId: `${item.id}_0`,
          side: "mine",
          ts: createdAt,
          text: `${targetPrefix(item.target)}${item.message}`,
          readLabel: item.status === "done" ? "읽음" : "1",
        });
      }
      if (item.status === "done" && item.reply) {
        const repliedAt = item.replied_at || createdAt;
        if (repliedAt > clearTs) {
          const senderKey = (item.target && item.target !== "all" ? item.target : "muse");
          const meta = AGENT_META[senderKey] || AGENT_META.muse;
          events.push({
            sortTs: repliedAt,
            sortId: `${item.id}_1`,
            side: "theirs",
            senderKey,
            avatar: meta.avatar,
            senderName: meta.name,
            ts: repliedAt,
            text: item.reply,
            readLabel: item.acked ? "읽음" : "",
          });
        }
      }
    }

    for (const post of latestPosts) {
      const ts = post.created_at || 0;
      if (ts > clearTs) {
        const senderKey = post.sender || "pickle";
        const meta = AGENT_META[senderKey] || AGENT_META.pickle;
        events.push({
          sortTs: ts,
          sortId: post.id || `p_${ts}`,
          side: "theirs",
          senderKey,
          avatar: meta.avatar,
          senderName: meta.name,
          ts,
          text: post.message,
          readLabel: "",
        });
      }
    }

    events.sort((a, b) => a.sortTs - b.sortTs || a.sortId.localeCompare(b.sortId));

    els.agentChatStream.innerHTML = "";
    if (!events.length) {
      const empty = document.createElement("div");
      empty.className = "kakao-empty";
      empty.textContent = "표시할 대화가 없어요. 아래에서 에이전트들에게 지시를 내려보세요.";
      els.agentChatStream.appendChild(empty);
      return;
    }

    let prevDate = "";
    for (const msg of events) {
      const dateStr = formatDateLabel(msg.ts);
      if (dateStr !== prevDate) {
        prevDate = dateStr;
        const div = document.createElement("div");
        div.className = "kakao-date-divider";
        div.textContent = dateStr;
        els.agentChatStream.appendChild(div);
      }

      const row = document.createElement("div");
      row.className = `kakao-row ${msg.side}${msg.senderKey ? ` sender-${msg.senderKey}` : ""}`;

      const bubbleWrap = document.createElement("div");
      bubbleWrap.className = "kakao-bubble-wrap";

      const bubble = document.createElement("div");
      bubble.className = "kakao-bubble";
      bubble.textContent = msg.text;

      const meta = document.createElement("div");
      meta.className = "kakao-meta";
      if (msg.readLabel) {
        const readEl = document.createElement("span");
        readEl.className = "kakao-read";
        readEl.textContent = msg.readLabel;
        meta.appendChild(readEl);
      }
      const timeEl = document.createElement("span");
      timeEl.textContent = formatTime(msg.ts);
      meta.appendChild(timeEl);

      bubbleWrap.append(bubble, meta);

      if (msg.side === "theirs") {
        const avatar = document.createElement("div");
        avatar.className = "kakao-avatar";
        avatar.textContent = msg.avatar;

        const col = document.createElement("div");
        col.className = "kakao-col";
        const sender = document.createElement("div");
        sender.className = "kakao-sender";
        sender.textContent = msg.senderName;
        col.append(sender, bubbleWrap);
        row.append(avatar, col);
      } else {
        const col = document.createElement("div");
        col.className = "kakao-col";
        col.appendChild(bubbleWrap);
        row.appendChild(col);
      }

      els.agentChatStream.appendChild(row);
    }
    els.agentChatStream.scrollTop = els.agentChatStream.scrollHeight;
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

  async function ackUnackedReplies() {
    const data = await apiFetch("/api/muse-chat/replies", { method: "GET" });
    const items = Array.isArray(data.items) ? data.items : [];
    for (const item of items) {
      if (ackedIds.has(item.id)) continue;
      await apiFetch("/api/muse-chat/ack", {
        method: "POST",
        body: JSON.stringify({ id: item.id }),
      });
      ackedIds.add(item.id);
    }
  }

  async function fetchFeed() {
    if (isFetching || !getSessionToken() || !loadConfig().relayUrl) {
      return;
    }
    isFetching = true;
    try {
      const data = await apiFetch("/api/agent-chat/feed", { method: "GET" });
      latestItems = Array.isArray(data.items) ? data.items : [];
      latestPosts = Array.isArray(data.posts) ? data.posts : [];
      renderChatStream();
      await ackUnackedReplies();
      els.agentFeedStatus.textContent = `최근 갱신: ${formatTime()} (25초마다 자동 갱신)`;
    } catch (err) {
      els.agentFeedStatus.textContent = `갱신 오류: ${err.message}`;
    } finally {
      isFetching = false;
    }
  }

  async function handleGoogleCredential(response) {
    try {
      const data = await apiFetch("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ id_token: response.credential }),
      });
      setSessionToken(data.token);
      els.settingsPanel.classList.add("hidden");
      await fetchFeed();
    } catch (err) {
      els.agentFeedStatus.textContent = `로그인 실패: ${err.message}`;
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
    els.agentFeedStatus.textContent = "설정이 저장됐어요. Google 로그인을 진행해 주세요.";
  });

  els.logoutBtn.addEventListener("click", () => {
    setSessionToken("");
  });

  els.targetSelect.addEventListener("change", updateTargetHint);
  els.agentRefreshBtn.addEventListener("click", fetchFeed);

  els.agentClearBtn.addEventListener("click", () => {
    const maxItemTs = latestItems.reduce(
      (acc, x) => Math.max(acc, x.created_at || 0, x.replied_at || 0),
      0
    );
    const maxPostTs = latestPosts.reduce((acc, p) => Math.max(acc, p.created_at || 0), 0);
    const latestTs = Math.max(maxItemTs, maxPostTs, Math.floor(Date.now() / 1000));
    sessionStorage.setItem(AGENT_CLEAR_MARKER_KEY, String(latestTs));
    renderChatStream();
  });

  els.agentComposerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = els.agentMessageInput.value.trim();
    if (!text) return;
    if (!getSessionToken()) {
      els.settingsPanel.classList.remove("hidden");
      els.agentFeedStatus.textContent = "먼저 설정에서 Google 로그인을 해주세요.";
      return;
    }
    const target = els.targetSelect.value || "all";
    els.agentSendBtn.disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: text, source: "agent_chat", target }),
      });
      els.agentMessageInput.value = "";
      await fetchFeed();
    } catch (err) {
      els.agentFeedStatus.textContent = `전송 실패: ${err.message}`;
    } finally {
      els.agentSendBtn.disabled = false;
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
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(fetchFeed, POLL_INTERVAL_MS);
  fetchFeed();
  window.addEventListener("load", initGoogleButton);
})();
