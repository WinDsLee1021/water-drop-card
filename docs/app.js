/* ============================================================
   水滴集點卡｜私人喝水提醒 APP 前端互動引擎
   ============================================================ */

(() => {
  "use strict";

  const state = {
    backendMode: null, // 'server' | 'static'
    swReg: null,
    authenticated: false,
    hasPassword: false,
    displayName: "我的私人水滴",
    settings: null,
    today: null,
    schedules: { workday: [], weekday: [] },
    history: null,
    dbPath: "",
    activeTab: "card",
    schedEditMode: "workday",
    editingSlots: [],
    selectedHistoryDate: "",
    justStampedSlotId: null,
    notifiedSlots: new Set(),
    bannerSlotId: null,
    reminderTimer: null,
  };

  const WEEKDAYS_META = [
    { key: "1", label: "週一" },
    { key: "2", label: "週二" },
    { key: "3", label: "週三" },
    { key: "4", label: "週四" },
    { key: "5", label: "週五" },
    { key: "6", label: "週六" },
    { key: "7", label: "週日" },
  ];

  const MODE_LABEL = {
    workday: "上班日",
    weekday: "平日",
    off: "休息日",
  };

  // ==================== 工具函式 ====================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function formatNumber(n) {
    return Number(n || 0).toLocaleString("zh-TW");
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getLocalDateStr(daysAgo = 0) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getNowHHMM() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function hhmmToMin(hhmm) {
    const [h, m] = String(hhmm || "00:00").split(":").map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  function showToast(msg, type = "info") {
    const container = $("#toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      el.style.transition = "all 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  async function detectBackendMode() {
    if (state.backendMode) return state.backendMode;
    try {
      const res = await fetch("./api/auth/status", { credentials: "same-origin" });
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (res.ok && ct.includes("application/json")) {
        state.backendMode = "server";
        return "server";
      }
    } catch {
      // 靜態主機或離線
    }
    state.backendMode = window.WaterDropLocalBackend ? "static" : "server";
    return state.backendMode;
  }

  async function api(url, options = {}) {
    const mode = await detectBackendMode();
    if (mode === "static" && window.WaterDropLocalBackend) {
      return window.WaterDropLocalBackend.request(url, options);
    }
    const targetUrl = url.startsWith("/api/") ? `.${url}` : url;
    const opts = {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    };
    if (opts.body && typeof opts.body !== "string") {
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(targetUrl, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `請求失敗 (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" });
      state.swReg = reg;
      reg.update().catch(() => {});
      return reg;
    } catch {
      return null;
    }
  }

  async function dispatchSystemNotification(title, body, isDouble = false) {
    if (!("Notification" in window) || Notification.permission !== "granted") {
      return false;
    }
    const notifOpts = {
      body,
      icon: "./apple-touch-icon.png",
      badge: "./apple-touch-icon.png",
      tag: isDouble ? "water-drop-double" : "water-drop-normal",
      renotify: true,
    };
    // iOS 16.4+ 主畫面 PWA 必須透過 ServiceWorkerRegistration.showNotification 發送系統通知
    try {
      if ("serviceWorker" in navigator) {
        const reg = state.swReg || (await navigator.serviceWorker.ready);
        if (reg && typeof reg.showNotification === "function") {
          await reg.showNotification(title, notifOpts);
          return true;
        }
      }
    } catch {
      // 降級改用 window.Notification
    }
    try {
      new Notification(title, notifOpts);
      return true;
    } catch {
      return false;
    }
  }

  // ==================== Web Audio 水滴音效合成器 ====================
  function playWaterDropSound(isDouble = false) {
    if (state.settings && !state.settings.sound_enabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const playPlink = (startOffset, freqStart, freqEnd) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freqStart, now + startOffset);
        osc.frequency.exponentialRampToValueAtTime(freqEnd, now + startOffset + 0.14);
        gain.gain.setValueAtTime(0.001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(0.22, now + startOffset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + 0.26);
      };

      playPlink(0, 520, 1080);
      if (isDouble) {
        playPlink(0.18, 620, 1320);
        playPlink(0.36, 740, 1520);
      } else {
        playPlink(0.15, 680, 1280);
      }
      setTimeout(() => ctx.close().catch(() => {}), 900);
    } catch {
      // 瀏覽器自動播放限制時靜默略過
    }
  }

  function playMilestoneChime() {
    if (state.settings && !state.settings.sound_enabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5-E5-G5-C6 清亮慶祝和弦
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        const t0 = now + i * 0.1;
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.36);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.38);
      });
      setTimeout(() => ctx.close().catch(() => {}), 1100);
    } catch {
      // 靜默略過
    }
  }

  function playSecretFanfare() {
    if (state.settings && !state.settings.sound_enabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      // 夢幻流光大九和弦慶祝音階
      const notes = [523.25, 659.25, 783.99, 987.77, 1046.5, 1174.66, 1318.51];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = i % 2 === 0 ? "triangle" : "sine";
        const t0 = now + i * 0.085;
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.58);
      });
      setTimeout(() => ctx.close().catch(() => {}), 1600);
    } catch {
      // 靜默略過
    }
  }

  // ==================== 全螢幕物理灑花＋愛心金粉特效引擎 ====================
  let confettiRafId = null;
  let confettiParticles = [];

  function stopConfettiShower() {
    if (confettiRafId) {
      cancelAnimationFrame(confettiRafId);
      confettiRafId = null;
    }
    confettiParticles = [];
    const canvas = $("#confettiCanvas");
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.classList.add("hidden");
    }
  }

  function launchConfettiShower() {
    const canvas = $("#confettiCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth;
    const H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvas.classList.remove("hidden");

    const palette = ["#fb7185", "#f43f5e", "#fbbf24", "#fde047", "#38bdf8", "#c084fc", "#f97316", "#fda4af"];
    const spawn = (x, y, vx, vy, kind) => {
      confettiParticles.push({
        x,
        y,
        vx,
        vy,
        size: kind === "heart" ? 13 + Math.random() * 9 : 6 + Math.random() * 7,
        color: palette[Math.floor(Math.random() * palette.length)],
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.24,
        tilt: Math.random() * Math.PI * 2,
        vTilt: 0.08 + Math.random() * 0.14,
        drag: 0.985,
        gravity: kind === "heart" ? 0.12 : 0.22,
        life: 0,
        maxLife: 190 + Math.random() * 110,
        kind,
      });
    };

    // 左右雙側禮炮噴射
    for (let i = 0; i < 55; i++) {
      const angL = -Math.PI * (0.2 + Math.random() * 0.26);
      const spdL = 9 + Math.random() * 12;
      spawn(W * 0.08, H * 0.85, Math.cos(angL) * spdL, Math.sin(angL) * spdL, i % 6 === 0 ? "heart" : "ribbon");

      const angR = -Math.PI * (0.54 + Math.random() * 0.26);
      const spdR = 9 + Math.random() * 12;
      spawn(W * 0.92, H * 0.85, Math.cos(angR) * spdR, Math.sin(angR) * spdR, i % 6 === 0 ? "heart" : "ribbon");
    }

    // 頂部輕盈彩紙與星光飄落
    for (let i = 0; i < 42; i++) {
      spawn(
        Math.random() * W,
        -20 - Math.random() * H * 0.35,
        (Math.random() - 0.5) * 3,
        2 + Math.random() * 3.5,
        i % 5 === 0 ? "heart" : i % 4 === 0 ? "sparkle" : "ribbon"
      );
    }

    if (confettiRafId) return;

    const drawHeart = (x, y, sz, color, alpha, rot) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(rot * 0.3);
      ctx.fillStyle = color;
      const s = sz * 0.5;
      ctx.beginPath();
      ctx.moveTo(0, s * 0.35);
      ctx.bezierCurveTo(-s, -s * 0.45, -s * 1.15, s * 0.65, 0, s * 1.25);
      ctx.bezierCurveTo(s * 1.15, s * 0.65, s, -s * 0.45, 0, s * 0.35);
      ctx.fill();
      ctx.restore();
    };

    const tick = () => {
      ctx.clearRect(0, 0, W, H);
      for (let i = confettiParticles.length - 1; i >= 0; i--) {
        const p = confettiParticles[i];
        p.life += 1;
        p.vx *= p.drag;
        p.vy = p.vy * p.drag + p.gravity;
        p.x += p.vx + Math.sin(p.life * 0.08 + p.tilt) * 0.55;
        p.y += p.vy;
        p.rotation += p.vRot;
        p.tilt += p.vTilt;

        const alpha = Math.max(0, 1 - Math.max(0, (p.life - p.maxLife * 0.68) / (p.maxLife * 0.32)));
        if (p.life >= p.maxLife || p.y > H + 60 || alpha <= 0.01) {
          confettiParticles.splice(i, 1);
          continue;
        }

        if (p.kind === "heart") {
          drawHeart(p.x, p.y, p.size, p.color, alpha, p.rotation);
        } else if (p.kind === "sparkle") {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.fillStyle = "#fbbf24";
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.36, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.scale(1, Math.cos(p.tilt));
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size * 0.55, -p.size * 0.3, p.size * 1.1, p.size * 0.6);
          ctx.restore();
        }
      }

      if (confettiParticles.length > 0) {
        confettiRafId = requestAnimationFrame(tick);
      } else {
        stopConfettiShower();
      }
    };

    confettiRafId = requestAnimationFrame(tick);
  }

  // ==================== 頂部提醒橫幅 & 瀏覽器系統通知 ====================
  function showReminderBanner({ title, desc, isDouble = false, slotId = null }) {
    const banner = $("#reminderBanner");
    banner.classList.remove("hidden");
    banner.classList.toggle("is-double", isDouble);
    $("#reminderBannerIcon").textContent = isDouble ? "⚡" : "💧";
    $("#reminderBannerTitle").textContent = title;
    $("#reminderBannerDesc").textContent = desc;
    state.bannerSlotId = slotId;

    const stampBtn = $("#reminderBannerStampBtn");
    if (slotId) {
      stampBtn.classList.remove("hidden");
    } else {
      stampBtn.classList.add("hidden");
    }

    playWaterDropSound(isDouble);
    dispatchSystemNotification(title, desc, isDouble);
  }

  function hideReminderBanner() {
    $("#reminderBanner").classList.add("hidden");
    state.bannerSlotId = null;
  }

  // ==================== 驗證與初始化流程 ====================
  async function checkAuthAndBoot() {
    try {
      const status = await api("/api/auth/status");
      state.hasPassword = status.has_password;
      state.authenticated = status.authenticated;
      state.displayName = status.display_name || "我的私人水滴";

      if (!status.authenticated) {
        showAuthView(status.has_password);
      } else {
        await loadBootstrapAndShowApp();
      }
    } catch (err) {
      showToast(`無法連線至伺服器：${err.message}`, "error");
    }
  }

  function showAuthView(hasPassword) {
    stopReminderLoop();
    $("#appShell").classList.add("hidden");
    $("#onboardingModal").classList.add("hidden");
    $("#authView").classList.remove("hidden");

    const isCoarsePointer = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (hasPassword) {
      $("#authHeading").textContent = state.displayName || "水滴集點卡";
      $("#authSubtitle").textContent = "私人提醒空間已鎖定，請輸入您的登入密碼解鎖";
      $("#setupPasswordForm").classList.add("hidden");
      $("#loginPasswordForm").classList.remove("hidden");
      $("#loginPassword").value = "";
      $("#loginError").classList.add("hidden");
      if (!isCoarsePointer) setTimeout(() => $("#loginPassword").focus(), 60);
    } else {
      $("#authHeading").textContent = "水滴集點卡";
      $("#authSubtitle").textContent = "首次啟用！請先建立您的私人密碼，保護專屬喝水與集點紀錄";
      $("#loginPasswordForm").classList.add("hidden");
      $("#setupPasswordForm").classList.remove("hidden");
      $("#setupError").classList.add("hidden");
      if (!isCoarsePointer) setTimeout(() => $("#setupPassword").focus(), 60);
    }
  }

  async function loadBootstrapAndShowApp() {
    const data = await api(`/api/bootstrap?date=${encodeURIComponent(getLocalDateStr(0))}`);
    state.authenticated = true;
    state.settings = data.settings;
    state.displayName = data.settings.display_name || "我的私人水滴";
    state.today = data.today;
    state.schedules = data.schedules;
    state.history = data.history;
    state.dbPath = data.db_path || "";

    $("#authView").classList.add("hidden");
    $("#appShell").classList.remove("hidden");

    renderAll();
    startReminderLoop();

    if (!state.settings.onboarded) {
      openOnboardingModal();
    } else {
      $("#onboardingModal").classList.add("hidden");
      const params = new URLSearchParams(window.location.search);
      if (params.get("preview_secret") === "40") {
        window.history.replaceState({}, "", "/");
        api("/api/preview/hidden-reward")
          .then((reward) => setTimeout(() => openHiddenRewardModal(reward), 220))
          .catch(() => {});
      }
    }
  }

  function openOnboardingModal() {
    const s = state.settings;
    $("#obWeightKg").value = s.weight_kg || 60;
    $("#obWorkStart").value = s.workday_start_time || "08:30";
    $("#obWorkInterval").value = s.workday_interval_min || 60;
    $("#obWorkCount").value = s.workday_slot_count || 8;
    $("#obWeekStart").value = s.weekday_start_time || "09:30";
    $("#obWeekInterval").value = s.weekday_interval_min || 60;
    $("#obWeekCount").value = s.weekday_slot_count || 8;
    updateOnboardingGoalPreview();
    $("#onboardingModal").classList.remove("hidden");
  }

  function updateOnboardingGoalPreview() {
    const w = parseFloat($("#obWeightKg").value) || 0;
    const goal = Math.max(500, Math.round((w * 50) / 10) * 10);
    $("#obGoalPreview").textContent = `${formatNumber(goal)} ml`;
  }

  // ==================== 導覽切換 ====================
  function switchTab(tabName) {
    state.activeTab = tabName;
    $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
    $$(".nav-item, .bnav-item, .floating-settings-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.tab === tabName)
    );

    if (tabName === "schedule") {
      loadScheduleEditor(state.schedEditMode);
    } else if (tabName === "history") {
      renderHistory();
    } else if (tabName === "settings") {
      renderSettings();
    }
  }

  // ==================== 主畫面渲染 ====================
  function renderAll() {
    renderTopbar();
    renderTodayCard();
    renderWeeklyModes();
    loadScheduleEditor(state.schedEditMode);
    renderHistory();
    renderSettings();
  }

  function renderTopbar() {
    $("#sidebarOwnerName").textContent = state.displayName;
    const now = new Date();
    const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
    $("#topbarDateLabel").textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日（週${weekdays[now.getDay()]}）`;

    const mode = state.today?.active_mode || "workday";
    const badge = $("#topbarModeBadge");
    badge.textContent = MODE_LABEL[mode] || "上班日";
    badge.className = `mode-badge ${mode}`;
  }

  function renderTodayCard() {
    const t = state.today;
    const s = state.settings;
    if (!t || !s) return;

    const pct = Math.min(100, t.progress_pct);
    const circumference = 2 * Math.PI * 76; // 477.52
    const offset = circumference * (1 - pct / 100);
    $("#progressRingArc").style.strokeDashoffset = String(offset.toFixed(2));

    // 水波高度隨進度上昇
    const waveShiftY = Math.round((1 - pct / 100) * 120);
    $("#waterWavePath").setAttribute("transform", `translate(0, ${waveShiftY - 120})`);

    $("#heroPct").textContent = `${t.progress_pct}%`;
    $("#heroConsumedMl").textContent = `${formatNumber(t.consumed_ml)} ml`;
    $("#heroGoalMl").textContent = `目標 ${formatNumber(t.daily_goal_ml)} ml`;
    $("#heroFormulaHint").textContent = s.use_weight_formula
      ? `依體重 ${s.weight_kg} kg × 50 ml 自動計算`
      : `已自訂每日目標（體重 ${s.weight_kg} kg）`;

    $("#statRemainingMl").textContent = t.remaining_ml > 0 ? `${formatNumber(t.remaining_ml)} ml` : "今日達標 🎉";
    $("#statTodayPoints").textContent = `${t.today_points} / 8 點`;
    $("#statLifetimePoints").textContent = `${formatNumber(t.lifetime.total_points)} 點`;
    $("#statStreakDays").textContent = `${t.lifetime.streak_days} 天`;

    $$(".mode-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.dayMode === t.active_mode);
    });

    updateNextReminderInfo();
    renderMilestoneBar();
    renderStampGrid();
  }

  function renderMilestoneBar() {
    const m = state.today?.milestone;
    if (!m) return;

    const step = m.step || 8;
    const filled = m.today_points >= step ? step : m.current_in_cycle;
    $("#milestoneDots").innerHTML = Array.from({ length: step }, (_, i) => {
      const isFilled = i < filled;
      return `<span class="m-dot ${isFilled ? "filled" : ""}">${isFilled ? "💧" : i + 1}</span>`;
    }).join("");

    if (m.completed_today > 0) {
      $("#milestoneProgressText").textContent = `今日已集滿 ${step} 點！（明日 00:00 自動重置集點卡）`;
    } else {
      $("#milestoneProgressText").textContent = `${m.today_points} / ${step} 點（再集 ${m.remaining_to_next} 點解鎖鼓勵語）`;
    }

    const viewBtn = $("#openEncouragementWallBtn");
    const latestBox = $("#milestoneLatestQuote");
    if (m.total_unlocked_count > 0) {
      viewBtn.classList.remove("hidden");
      viewBtn.textContent = `💌 鼓勵收藏 (${m.total_unlocked_count})`;
    } else {
      viewBtn.classList.add("hidden");
    }

    if (m.today_reward) {
      latestBox.classList.remove("hidden");
      latestBox.textContent = `💌 今日集滿 ${step} 點鼓勵：「${m.today_reward.message}」`;
    } else {
      latestBox.classList.add("hidden");
    }
  }

  function openEncouragementModal(reward, isNewUnlock = false) {
    const m = state.today?.milestone;
    const allRewards = m?.unlocked_rewards || [];
    const target = reward || m?.today_reward || allRewards[0];
    if (!target) return;

    const step = m?.step || 8;
    $("#encBadge").textContent = isNewUnlock
      ? `🎉 今日集滿 ${target.target_points || step} 點！`
      : `💌 每日 ${step} 點鼓勵收藏`;
    $("#encTitle").textContent = `${target.date_str} 水滴集點卡達成`;
    $("#encQuoteText").textContent = target.message;
    $("#encMeta").textContent = `當日達 ${target.target_points || step} 點解鎖 · 集點卡每日 00:00 自動重置`;

    const histWrap = $("#encHistoryWrap");
    if (allRewards.length > 1) {
      histWrap.classList.remove("hidden");
      $("#encHistoryList").innerHTML = allRewards
        .map(
          (r) => `
          <div class="enc-history-item">
            <strong>${escapeHtml(r.date_str)}（${r.target_points}點）</strong>${escapeHtml(r.message)}
          </div>
        `
        )
        .join("");
    } else {
      histWrap.classList.add("hidden");
    }

    // 僅在已解鎖隱藏獎勵後，於收藏盒底部提供重溫入口（未達 40 點前完全隱藏）
    const hiddenList = state.today?.unlocked_hidden_rewards || [];
    const secretWrap = $("#encSecretWrap");
    if (hiddenList.length > 0) {
      secretWrap.classList.remove("hidden");
      secretWrap.innerHTML = `<button type="button" class="enc-secret-btn" id="reopenHiddenRewardBtn">🎁 重溫已解鎖的專屬許願券（${hiddenList[0].milestone_points} 點達成）</button>`;
      const reopenBtn = $("#reopenHiddenRewardBtn");
      if (reopenBtn) {
        reopenBtn.addEventListener("click", () => {
          closeEncouragementModal();
          openHiddenRewardModal(hiddenList[0]);
        });
      }
    } else {
      secretWrap.classList.add("hidden");
      secretWrap.innerHTML = "";
    }

    $("#encouragementModal").classList.remove("hidden");
    if (isNewUnlock) {
      playMilestoneChime();
    }
  }

  function closeEncouragementModal() {
    $("#encouragementModal").classList.add("hidden");
  }

  function openHiddenRewardModal(reward) {
    if (!reward) return;
    $("#hrPill").textContent = `✨ SECRET UNLOCKED · 累計 ${reward.milestone_points} 點達成 ✨`;
    $("#hrTitle").textContent = reward.title;
    const noteHtml = escapeHtml(reward.note).replace(/❤️/g, '<span class="hr-heart-beat">❤️</span>');
    $("#hrNote").innerHTML = noteHtml;
    $("#hiddenRewardModal").classList.remove("hidden");
    playSecretFanfare();
    launchConfettiShower();
  }

  function closeHiddenRewardModal() {
    $("#hiddenRewardModal").classList.add("hidden");
    stopConfettiShower();
  }

  function handleUnlockPopups(res, delayMs = 420) {
    if (res.unlocked_hidden_reward) {
      setTimeout(() => openHiddenRewardModal(res.unlocked_hidden_reward), delayMs);
    } else if (res.unlocked_reward) {
      setTimeout(() => openEncouragementModal(res.unlocked_reward, true), delayMs);
    }
  }

  function updateNextReminderInfo() {
    const t = state.today;
    const bar = $("#nextReminderBar");
    const txt = $("#nextReminderText");
    if (!t) return;

    if (t.active_mode === "off") {
      bar.classList.remove("is-double");
      txt.textContent = "今日設為休息日（不主動提醒），您仍可隨時點擊上方按鈕補記喝水。";
      return;
    }

    const nowMin = hhmmToMin(getNowHHMM());
    const pending = t.slots.filter((sl) => !sl.stamped && !sl.is_blocked);
    if (pending.length === 0) {
      bar.classList.remove("is-double");
      txt.textContent = "太棒了！今日所有排程時段都已完成蓋章集點 🎉";
      return;
    }

    const upcoming = pending.find((sl) => hhmmToMin(sl.time_str) >= nowMin) || pending[0];
    const diff = hhmmToMin(upcoming.time_str) - nowMin;
    bar.classList.toggle("is-double", !!upcoming.is_double);

    if (diff < 0) {
      txt.textContent = upcoming.is_double
        ? `⚡ 待補水時段 ${upcoming.time_str}（雙倍補水 ×${upcoming.multiplier} · ${upcoming.effective_ml} ml）尚未蓋章！`
        : `💧 時段 ${upcoming.time_str}（${upcoming.effective_ml} ml）已到點，記得喝水蓋章喔！`;
    } else {
      const h = Math.floor(diff / 60);
      const m = diff % 60;
      const countdown = h > 0 ? `${h} 小時 ${m} 分後` : m === 0 ? "就是現在" : `${m} 分鐘後`;
      txt.textContent = upcoming.is_double
        ? `⚡ 下一次提醒：${upcoming.time_str}（${countdown}）— 雙倍補水 ×${upcoming.multiplier} 共 ${upcoming.effective_ml} ml！`
        : `下一次提醒：${upcoming.time_str}（${countdown}）— ${upcoming.label || "定時喝水"} ${upcoming.effective_ml} ml`;
    }
  }

  function renderStampGrid() {
    const t = state.today;
    const grid = $("#stampCardGrid");
    if (!t) return;

    if (t.active_mode === "off") {
      grid.innerHTML = `<div class="card empty-state" style="grid-column: 1 / -1;">今日設定為「休息日（不提醒）」。若今日需要開啟集點提醒，可在上方切換為「上班日」或「平日」。</div>`;
      return;
    }

    if (!t.slots || t.slots.length === 0) {
      grid.innerHTML = `<div class="card empty-state" style="grid-column: 1 / -1;">尚未設定排程時段，請前往「提醒排程」新增喝水時間。</div>`;
      return;
    }

    grid.innerHTML = t.slots
      .map((slot) => {
        const cls = [
          "stamp-card",
          slot.stamped ? "is-stamped" : "",
          !slot.stamped && slot.is_double ? "is-double" : "",
          slot.is_blocked ? "is-blocked" : "",
        ]
          .filter(Boolean)
          .join(" ");

        let badgeHtml = "";
        if (slot.stamped) {
          badgeHtml = `<span class="stamp-badge stamped">已集點 +${slot.stamp_log?.points || 1}</span>`;
        } else if (slot.is_blocked) {
          badgeHtml = `<span class="stamp-badge blocked">${slot.is_temp_deferred ? "今日順延" : "無法喝水"}</span>`;
        } else if (slot.is_double) {
          badgeHtml = `<span class="stamp-badge double">⚡ 雙倍補水 ×${slot.multiplier}</span>`;
        }

        let bodyHtml = "";
        if (slot.is_blocked) {
          bodyHtml = `
            <div class="stamp-ml-detail">
              此時段標記為無法喝水（原 ${slot.base_ml} ml），水量已自動併入下一個可喝水時段進行雙倍補水。
            </div>
            <div class="stamp-actions">
              ${
                slot.is_temp_deferred
                  ? `<button class="btn btn-outline btn-sm" data-action="undefer" data-slot-id="${slot.id}">↩ 恢復此時段喝水</button>`
                  : `<span class="stamp-ml-detail">（固定受限時段，可於「提醒排程」調整）</span>`
              }
            </div>
          `;
        } else if (slot.stamped) {
          const lg = slot.stamp_log;
          const isJust = state.justStampedSlotId === slot.id;
          const doubleSealCls = lg.is_double ? "is-double-seal" : "";
          const fxHtml = isJust
            ? `
              <div class="stamp-fx-ring ${doubleSealCls}"></div>
              <span class="stamp-fx-particle p1">💧</span>
              <span class="stamp-fx-particle p2">✨</span>
              <span class="stamp-fx-particle p3">💧</span>
              <span class="stamp-fx-particle p4">✨</span>
              <span class="stamp-fx-particle p5">+${lg.points}點</span>
              <span class="stamp-fx-particle p6">💧</span>
            `
            : "";
          bodyHtml = `
            <div class="stamp-ml-row">
              <span class="stamp-ml-num">${formatNumber(lg.amount_ml)}</span>
              <span class="stamp-ml-detail">ml ${lg.is_double ? `(雙倍補水 ×${lg.multiplier})` : ""}</span>
            </div>
            <div class="stamped-seal-stage">
              ${fxHtml}
              <div class="stamped-ink-seal ${doubleSealCls} ${isJust ? "just-stamped" : ""}">
                <span class="seal-check-icon">${lg.is_double ? "⚡✓" : "💧✓"}</span>
                <span class="seal-main-label">已蓋章</span>
                <span class="seal-time-label">${escapeHtml(lg.time_str)}</span>
              </div>
              <div class="seal-sub-caption">永久保存 · 已獲得 +${lg.points} 點</div>
            </div>
          `;
        } else {
          const detailText = slot.is_double
            ? `原 ${slot.base_ml} ml + 順延 ${slot.carried_ml} ml（來自 ${slot.carried_from.join("、")}）${slot.trailing_note ? " · " + slot.trailing_note : ""}`
            : "建議單次喝水量";
          bodyHtml = `
            <div>
              <div class="stamp-ml-row">
                <span class="stamp-ml-num">${formatNumber(slot.effective_ml)}</span>
                <span class="stamp-ml-detail">ml</span>
              </div>
              <div class="stamp-ml-detail">${escapeHtml(detailText)}</div>
            </div>
            <div class="stamp-actions">
              <div class="stamp-circle-wrap">
                <button type="button" class="stamp-circle-btn ${slot.is_double ? "is-double" : ""}" data-action="stamp" data-slot-id="${slot.id}" aria-label="蓋章喝水">
                  <span class="stamp-btn-emblem">${slot.is_double ? "⚡" : "💧"}</span>
                  <span class="stamp-btn-text">${slot.is_double ? "雙倍蓋章" : "點我蓋章"}</span>
                  <span class="stamp-btn-pts">+${slot.is_double ? slot.multiplier : 1} 點</span>
                </button>
              </div>
              <button class="btn-defer-subtle" data-action="defer" data-slot-id="${slot.id}">
                ⏸ 此時段無法喝（順延至下次雙倍）
              </button>
            </div>
          `;
        }

        return `
          <article class="${cls}">
            <div class="stamp-top">
              <div>
                <div class="stamp-time">${escapeHtml(slot.time_str)}</div>
                <div class="stamp-label">${escapeHtml(slot.label || "定時喝水")}</div>
              </div>
              ${badgeHtml}
            </div>
            ${bodyHtml}
          </article>
        `;
      })
      .join("");
  }

  // ==================== 排程管理頁 ====================
  function renderWeeklyModes() {
    const wm = state.settings?.weekly_modes || {};
    const grid = $("#weeklyModesGrid");
    grid.innerHTML = WEEKDAYS_META.map((d) => {
      const mode = wm[d.key] || "workday";
      return `
        <button type="button" class="day-pill-btn ${mode}" data-weekday-key="${d.key}">
          <strong>${d.label}</strong>
          <span>${MODE_LABEL[mode] || mode}</span>
        </button>
      `;
    }).join("");
  }

  function computeLocalSchedulePreview(rawSlots) {
    const ordered = rawSlots
      .map((s, idx) => ({ ...s, _idx: idx }))
      .sort((a, b) => String(a.time_str).localeCompare(String(b.time_str)));
    let carryMl = 0;
    let carryCount = 0;
    const out = ordered.map((s) => {
      const item = { ...s, effective_ml: Number(s.base_ml) || 0, is_double: false, multiplier: 1 };
      if (s.cannot_drink) {
        item.effective_ml = 0;
        item.multiplier = 0;
        carryMl += Number(s.base_ml) || 0;
        carryCount += 1;
      } else if (carryCount > 0) {
        item.effective_ml = (Number(s.base_ml) || 0) + carryMl;
        item.multiplier = 1 + carryCount;
        item.is_double = true;
        carryMl = 0;
        carryCount = 0;
      }
      return item;
    });
    if (carryCount > 0) {
      for (let i = out.length - 1; i >= 0; i--) {
        if (!out[i].cannot_drink) {
          out[i].effective_ml += carryMl;
          out[i].multiplier += carryCount;
          out[i].is_double = true;
          break;
        }
      }
    }
    return out;
  }

  function loadScheduleEditor(mode) {
    state.schedEditMode = mode;
    $$(".seg-tab").forEach((b) => b.classList.toggle("active", b.dataset.schedMode === mode));
    $("#workdayDoubleHint").classList.toggle("hidden", mode !== "workday");

    const s = state.settings;
    if (s) {
      $("#schedStartTime").value = s[`${mode}_start_time`] || (mode === "workday" ? "08:30" : "09:30");
      $("#schedIntervalMin").value = s[`${mode}_interval_min`] || 60;
      $("#schedSlotCount").value = s[`${mode}_slot_count`] || 8;
    }

    state.editingSlots = (state.schedules[mode] || []).map((sl) => ({
      time_str: sl.time_str,
      base_ml: sl.base_ml,
      label: sl.label,
      cannot_drink: !!sl.cannot_drink,
    }));
    renderScheduleEditorList();
  }

  function renderScheduleEditorList() {
    const preview = computeLocalSchedulePreview(state.editingSlots);
    const list = $("#scheduleEditorList");

    const totalBase = preview.reduce((acc, s) => acc + (Number(s.base_ml) || 0), 0);
    $("#scheduleTotalPreview").textContent = `排程總計：${formatNumber(totalBase)} ml（目標 ${formatNumber(state.settings?.daily_goal_ml || 0)} ml）`;

    list.innerHTML = preview
      .map((s) => {
        const idx = s._idx;
        const rowCls = ["sched-row", s.cannot_drink ? "is-blocked" : "", s.is_double ? "is-double" : ""]
          .filter(Boolean)
          .join(" ");
        let tagHtml = `<span class="sched-preview-tag normal">實喝 ${s.effective_ml} ml</span>`;
        if (s.cannot_drink) {
          tagHtml = `<span class="sched-preview-tag blocked">順延至下時段</span>`;
        } else if (s.is_double) {
          tagHtml = `<span class="sched-preview-tag double">⚡ 雙倍 ×${s.multiplier}：${s.effective_ml} ml</span>`;
        }

        return `
          <div class="${rowCls}" data-edit-idx="${idx}">
            <input type="time" class="sched-input-time" value="${escapeHtml(s.time_str)}" aria-label="提醒時間" />
            <input type="number" class="sched-input-ml" min="50" max="2000" step="10" value="${s.base_ml}" aria-label="基礎水量" />
            <input type="text" class="sched-input-label" value="${escapeHtml(s.label)}" placeholder="時段備註" aria-label="時段備註" />
            ${tagHtml}
            <div class="sched-row-actions">
              <label class="cannot-toggle" title="開啟後此時段不提醒，水量併入下一時段雙倍補水">
                <input type="checkbox" class="sched-input-cannot" ${s.cannot_drink ? "checked" : ""} />
                <span>無法喝水</span>
              </label>
              <button type="button" class="btn-icon-ghost sched-del-btn" title="刪除此時段">🗑</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ==================== 喝水紀錄與趨勢頁 ====================
  function renderHistory() {
    const h = state.history;
    if (!h) return;

    $("#histTotalPoints").textContent = `${formatNumber(h.summary.total_points)} 點`;
    $("#histTotalLiters").textContent = `${(h.summary.total_ml / 1000).toFixed(2)} L`;
    $("#histReachedDays").textContent = `${h.summary.reached_days} 天`;
    $("#histAvg7Pct").textContent = `${h.summary.avg_7d_pct}%`;

    // 渲染近 14 天趨勢圖
    const maxMl = Math.max(h.daily_goal_ml || 2000, ...h.trend.map((d) => d.total_ml), 500);
    const trendEl = $("#trendChart");
    trendEl.innerHTML = h.trend
      .map((d) => {
        const barH = Math.max(d.total_ml > 0 ? 6 : 0, Math.min(100, Math.round((d.total_ml / maxMl) * 100)));
        const sel = state.selectedHistoryDate === d.date_str ? "selected" : "";
        return `
          <div class="trend-col ${d.reached ? "reached" : ""} ${sel}" data-trend-date="${d.date_str}" title="${d.date_str}：${formatNumber(d.total_ml)} ml (${d.pct}%)">
            <div class="trend-ml-tip">${d.total_ml > 0 ? `${Math.round(d.total_ml / 100) / 10}L` : ""}</div>
            <div class="trend-bar-wrap">
              <div class="trend-bar-fill" style="height: ${barH}%"></div>
            </div>
            <div class="trend-date-lbl">${d.label}<br/>(${d.weekday})</div>
          </div>
        `;
      })
      .join("");
    // 手機窄螢幕時自動捲動至最右側（優先顯示最新 7 天與今日）
    requestAnimationFrame(() => {
      if (trendEl.scrollWidth > trendEl.clientWidth) {
        trendEl.scrollLeft = trendEl.scrollWidth;
      }
    });

    $("#clearDateFilterBtn").classList.toggle("hidden", !state.selectedHistoryDate);
    renderHistoryTimeline();
  }

  function renderHistoryTimeline() {
    const h = state.history;
    if (!h) return;

    const dateFilter = state.selectedHistoryDate || $("#historyDateFilter").value;
    const kw = ($("#historySearchInput").value || "").trim().toLowerCase();

    const filtered = h.logs.filter((lg) => {
      if (dateFilter && lg.date_str !== dateFilter) return false;
      if (kw && !String(lg.note || "").toLowerCase().includes(kw) && !lg.date_str.includes(kw)) return false;
      return true;
    });

    $("#historyListTitle").textContent = dateFilter
      ? `${dateFilter} 喝水明細（共 ${filtered.length} 筆）`
      : `永久喝水歷程（共 ${filtered.length} 筆）`;

    const container = $("#historyTimeline");
    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">目前尚無符合條件的喝水紀錄。您可以點擊左上角「<strong>＋ 補記先前喝水</strong>」登錄過往的喝水資訊！</div>`;
      return;
    }

    // 依日期分組
    const groups = new Map();
    for (const lg of filtered) {
      if (!groups.has(lg.date_str)) groups.set(lg.date_str, []);
      groups.get(lg.date_str).push(lg);
    }

    const goal = h.daily_goal_ml || 3000;
    const sourceLabel = { stamp: "集點蓋章", backfill: "補記先前", extra: "額外補水" };

    container.innerHTML = Array.from(groups.entries())
      .map(([dateStr, items]) => {
        const dayMl = items.reduce((sum, x) => sum + Number(x.amount_ml), 0);
        const dayPts = items.reduce((sum, x) => sum + Number(x.points), 0);
        const pct = Math.round((dayMl / goal) * 100);
        const rowsHtml = items
          .map((lg) => {
            const src = lg.source || "stamp";
            return `
              <div class="history-log-item">
                <div class="log-left">
                  <span class="log-time-chip">${escapeHtml(lg.time_str)}</span>
                  <div>
                    <div class="log-note">${escapeHtml(lg.note || "喝水紀錄")}</div>
                    <div class="log-tags">
                      <span class="mini-tag ${src}">${sourceLabel[src] || src}</span>
                      ${lg.is_double ? `<span class="mini-tag double">⚡ 雙倍補水 ×${lg.multiplier}</span>` : ""}
                    </div>
                  </div>
                </div>
                <div class="log-right">
                  <span class="log-ml">${formatNumber(lg.amount_ml)} ml</span>
                  ${Number(lg.points) > 0 ? `<span class="log-pts">+${lg.points} 點</span>` : ""}
                  <div class="log-actions">
                    <button type="button" class="btn-icon-ghost" data-edit-log="${lg.id}" title="編輯紀錄">✏️</button>
                    <button type="button" class="btn-icon-ghost" data-del-log="${lg.id}" title="刪除紀錄">🗑</button>
                  </div>
                </div>
              </div>
            `;
          })
          .join("");

        return `
          <div class="history-day-group">
            <div class="history-day-head">
              <div class="history-day-title">📅 ${escapeHtml(dateStr)}</div>
              <div class="history-day-meta">
                <span class="accent-sky">${formatNumber(dayMl)} ml（${pct}%）</span>
                <span class="accent-emerald">共 ${dayPts} 點</span>
              </div>
            </div>
            ${rowsHtml}
          </div>
        `;
      })
      .join("");
  }

  // ==================== 設定頁渲染 ====================
  function renderSettings() {
    const s = state.settings;
    if (!s) return;

    $("#ntfyEnabledToggle").checked = !!s.ntfy_enabled;
    $("#ntfyTopicInput").value = s.ntfy_topic || "";
    $("#ntfyServerInput").value = s.ntfy_server || "https://ntfy.sh";
    $("#ntfyTokenInput").value = s.ntfy_token || "";
    updateNtfyBadge();

    $("#soundEnabledToggle").checked = !!s.sound_enabled;
    $("#setWeightKg").value = s.weight_kg;
    $("#setDailyGoalMl").value = s.daily_goal_ml;
    $("#setUseFormula").checked = !!s.use_weight_formula;
    $("#setDailyGoalMl").readOnly = !!s.use_weight_formula;
    $("#setWorkdayStart").value = s.workday_start_time;
    $("#setWeekdayStart").value = s.weekday_start_time;
    $("#secDisplayName").value = state.displayName;
    $("#dbPathInfo").textContent = `本機資料庫：${state.dbPath}（累計 ${state.history?.summary?.total_count || 0} 筆永久紀錄）`;

    updateNotifBadge();
  }

  function updateNtfyBadge() {
    const badge = $("#ntfyStatusBadge");
    if (!badge) return;
    const enabled = $("#ntfyEnabledToggle")?.checked;
    const topic = ($("#ntfyTopicInput")?.value || "").trim();
    if (enabled && topic) {
      badge.textContent = `已啟用 ✓ · ${topic}`;
    } else if (topic) {
      badge.textContent = `已填頻道（尚未啟用開關）`;
    } else {
      badge.textContent = "尚未設定頻道";
    }
  }

  function getNtfyScheduledKeySet() {
    try {
      const arr = JSON.parse(localStorage.getItem("wdc_ntfy_scheduled_keys") || "[]");
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function saveNtfyScheduledKeySet(set) {
    // 僅保留最新 150 筆避免膨脹
    const arr = Array.from(set).slice(-150);
    localStorage.setItem("wdc_ntfy_scheduled_keys", JSON.stringify(arr));
  }

  function getDraftNtfyConfig() {
    const s = state.settings || {};
    return {
      enabled: $("#ntfyEnabledToggle") ? $("#ntfyEnabledToggle").checked : !!s.ntfy_enabled,
      server_url: ($("#ntfyServerInput")?.value || s.ntfy_server || "https://ntfy.sh").trim().replace(/\/+$/, ""),
      topic: ($("#ntfyTopicInput")?.value || s.ntfy_topic || "").trim(),
      token: ($("#ntfyTokenInput")?.value ?? s.ntfy_token ?? "").trim(),
    };
  }

  async function sendNtfyPush({ title, message, priority = 3, tags = ["droplet"], delay = null, cfgOverride = null }) {
    const cfg = cfgOverride || getDraftNtfyConfig();
    if (!cfg.topic) {
      throw new Error("請先填入或點擊「🎲 隨機產生」建立 ntfy 專屬頻道名稱！");
    }
    return api("/api/ntfy/send", {
      method: "POST",
      body: {
        server_url: cfg.server_url || "https://ntfy.sh",
        topic: cfg.topic,
        token: cfg.token || "",
        title,
        message,
        priority,
        tags,
        delay: delay ? String(delay) : undefined,
        click_url: window.location.href.split("?")[0],
      },
    });
  }

  async function syncNext3DaysToNtfy() {
    const cfg = getDraftNtfyConfig();
    if (!cfg.topic) {
      showToast("請先填寫或隨機產生 ntfy 專屬頻道名稱！", "warn");
      return;
    }

    // 先自動儲存並啟用 ntfy 設定
    const saved = await api("/api/settings", {
      method: "PUT",
      body: {
        ntfy_enabled: true,
        ntfy_server: cfg.server_url || "https://ntfy.sh",
        ntfy_topic: cfg.topic,
        ntfy_token: cfg.token || "",
      },
    });
    state.settings = saved.settings;
    $("#ntfyEnabledToggle").checked = true;
    updateNtfyBadge();

    const btn = $("#ntfySyncScheduleBtn");
    const statusBox = $("#ntfySyncStatus");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ 正在預約未來 3 天推播...";

    const nowSec = Math.floor(Date.now() / 1000);
    const maxSec = nowSec + 71 * 3600; // ntfy.sh 最長支援 72 小時（3 天）內預約
    const scheduledKeys = getNtfyScheduledKeySet();
    let createdCount = 0;
    let skippedCount = 0;
    let lastTimeLabel = "";

    try {
      for (let dayOffset = 0; dayOffset < 3; dayOffset++) {
        const dt = new Date();
        dt.setDate(dt.getDate() + dayOffset);
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, "0");
        const d = String(dt.getDate()).padStart(2, "0");
        const dateStr = `${y}-${m}-${d}`;
        const dayInfo = dayOffset === 0 ? state.today : await api(`/api/day?date=${encodeURIComponent(dateStr)}`);
        if (!dayInfo || dayInfo.active_mode === "off") continue;

        for (const slot of dayInfo.slots || []) {
          if (slot.stamped || slot.is_blocked) continue;
          const [hh, mm] = String(slot.time_str).split(":").map(Number);
          const targetDate = new Date(y, Number(m) - 1, Number(d), hh, mm, 0);
          const targetSec = Math.floor(targetDate.getTime() / 1000);
          if (targetSec < nowSec + 20 || targetSec > maxSec) continue;

          const dedupKey = `${cfg.topic}|${dateStr}|${slot.time_str}|${slot.effective_ml}|${slot.is_double ? 2 : 1}`;
          if (scheduledKeys.has(dedupKey)) {
            skippedCount += 1;
            continue;
          }

          const title = slot.is_double
            ? `⚡ 雙倍補水提醒！請喝 ${slot.effective_ml} ml（×${slot.multiplier}）`
            : `💧 水滴提醒：喝水 ${slot.effective_ml} ml`;
          const message = slot.is_double
            ? `[${dateStr} ${slot.time_str}] ${slot.label || "定時補水"} — 因前一時段（${(slot.carried_from || []).join("、")}）無法喝水，本次需雙倍補水共 ${slot.effective_ml} ml！點此回集點卡蓋章。`
            : `[${dateStr} ${slot.time_str}] ${slot.label || "定時喝水"} — 目標 ${slot.effective_ml} ml，喝完點此回水滴集點卡蓋章集點！`;

          await sendNtfyPush({
            title,
            message,
            priority: slot.is_double ? 4 : 3,
            tags: slot.is_double ? ["zap", "droplet"] : ["droplet"],
            delay: String(targetSec),
            cfgOverride: cfg,
          });
          scheduledKeys.add(dedupKey);
          createdCount += 1;
          lastTimeLabel = `${dateStr} ${slot.time_str}`;
        }
      }

      saveNtfyScheduledKeySet(scheduledKeys);
      statusBox.classList.remove("hidden");
      if (createdCount > 0) {
        statusBox.textContent = `✅ 已成功預約 ${createdCount} 筆未來 3 天喝水推播至 ntfy 雲端（最晚至 ${lastTimeLabel}${skippedCount > 0 ? `，另有 ${skippedCount} 筆先前已預約自動略過` : ""}）。現在就算鎖屏或關掉網頁，iPhone 也會準時收到提醒！`;
        showToast(`⏰ 已同步 ${createdCount} 筆提醒至 ntfy 雲端！`, "success");
      } else if (skippedCount > 0) {
        statusBox.textContent = `✅ 未來 3 天內的 ${skippedCount} 筆喝水提醒皆已在 ntfy 雲端預約完成，無須重複建立！`;
        showToast("未來 3 天排程皆已同步完成！", "info");
      } else {
        statusBox.textContent = "目前未來 3 天內無待預約的新時段（請確認提醒排程是否已開啟）。";
        showToast("未來 3 天內無新的待預約時段", "warn");
      }
    } catch (err) {
      showToast(`預約同步失敗：${err.message}`, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  }

  function updateNotifBadge() {
    const badge = $("#notifStatusBadge");
    if (!("Notification" in window)) {
      badge.textContent = "通知狀態：此瀏覽器不支援（iPhone 請先加入主畫面）";
    } else {
      const p = Notification.permission;
      badge.textContent =
        p === "granted" ? "通知狀態：已開啟 ✓" : p === "denied" ? "通知狀態：已封鎖" : "通知狀態：尚未授權";
    }
    renderIosDiagnostics();
  }

  function renderIosDiagnostics() {
    const grid = $("#iosDiagGrid");
    const guide = $("#iosDiagGuide");
    if (!grid || !guide) return;

    const ua = navigator.userAgent || "";
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isStandalone =
      window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
    const isHttps = window.location.protocol === "https:" || window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
    const swReady = !!state.swReg || ("serviceWorker" in navigator && !!navigator.serviceWorker.controller);
    const notifSupported = "Notification" in window;
    const notifPerm = notifSupported ? Notification.permission : "unsupported";

    const items = [
      {
        label: "裝置與安全協定",
        ok: isHttps,
        val: `${isIOS ? "iOS" : "一般裝置"} · ${isHttps ? "HTTPS/本機 ✓" : "非 HTTPS"}`,
      },
      {
        label: "PWA 主畫面模式",
        ok: isStandalone,
        val: isStandalone ? "獨立 APP 模式 ✓" : isIOS ? "Safari 分頁（需加入主畫面）" : "一般瀏覽器分頁",
      },
      {
        label: "Service Worker",
        ok: swReady,
        val: swReady ? "已就緒 ✓" : "尚未啟用",
      },
      {
        label: "系統通知 API",
        ok: notifPerm === "granted",
        val:
          notifPerm === "granted"
            ? "已授權 ✓"
            : notifPerm === "default"
            ? "待點擊開啟"
            : notifPerm === "denied"
            ? "已封鎖"
            : "不支援（iOS 未加入主畫面）",
      },
    ];

    grid.innerHTML = items
      .map(
        (it) => `
        <div class="ios-diag-item">
          <span>${escapeHtml(it.label)}</span>
          <strong class="${it.ok ? "ios-badge-ok" : "ios-badge-warn"}">${escapeHtml(it.val)}</strong>
        </div>
      `
      )
      .join("");

    if (isIOS && !isStandalone) {
      guide.innerHTML =
        "💡 <strong>iPhone 最佳通知方案</strong>：請使用上方「<strong>📲 ntfy 手機推播串接</strong>」，鎖屏或關閉網頁皆可 100% 準時跳出 iOS 原生推播！（若亦想使用瀏覽器前景通知，可先點 Safari 分享 → 加入主畫面。）";
    } else if (isIOS && isStandalone && notifPerm === "granted") {
      guide.innerHTML =
        "✅ 已符合 <strong>iOS 獨立 PWA 前景通知條件</strong>！搭配上方「<strong>📲 ntfy 手機推播串接</strong>」，即可連鎖屏與背景時段都 100% 準時通知。";
    } else if (notifPerm === "granted") {
      guide.innerHTML =
        "✅ 目前環境已可正常發送瀏覽器系統通知；若要讓 iPhone 鎖屏也能收到準時通知，請設定上方 <strong>ntfy 手機推播</strong>！";
    } else {
      guide.innerHTML =
        "💡 推薦直接使用上方「<strong>📲 ntfy 手機推播串接</strong>」實現 iPhone 鎖屏準時提醒，亦可點擊開啟瀏覽器前景系統通知。";
    }
  }

  // ==================== 補記先前喝水彈窗 & 日期／時間選擇視窗 ====================
  const pickerState = {
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(), // 0-11
    tpHour: 10,
    tpMin: 0,
  };

  function formatDateWithWeekday(dateStr) {
    if (!dateStr) return "📅 請選擇日期";
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    const w = ["日", "一", "二", "三", "四", "五", "六"][dt.getDay()];
    return `📅 ${dateStr}（週${w}）`;
  }

  function setBackfillDate(dateStr) {
    $("#bfDate").value = dateStr;
    $("#bfDateDisplay").textContent = formatDateWithWeekday(dateStr);
  }

  function setBackfillTime(timeStr) {
    $("#bfTime").value = timeStr;
    $("#bfTimeDisplay").textContent = `🕒 ${timeStr}`;
  }

  function openDatePickerModal() {
    const cur = $("#bfDate").value || getLocalDateStr(0);
    const [y, m] = cur.split("-").map(Number);
    pickerState.calYear = y || new Date().getFullYear();
    pickerState.calMonth = (m || 1) - 1;
    renderDatePickerCalendar();
    $("#datePickerModal").classList.remove("hidden");
  }

  function closeDatePickerModal() {
    $("#datePickerModal").classList.add("hidden");
  }

  function renderDatePickerCalendar() {
    const y = pickerState.calYear;
    const m = pickerState.calMonth;
    $("#calMonthLabel").textContent = `${y}年 ${m + 1}月`;

    const firstDay = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const todayS = getLocalDateStr(0);
    const selectedS = $("#bfDate").value;

    const cells = [];
    for (let i = 0; i < firstDay; i++) {
      cells.push(`<button type="button" class="cal-day-cell is-empty" disabled></button>`);
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const ds = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const cls = [
        "cal-day-cell",
        ds === todayS ? "is-today" : "",
        ds === selectedS ? "is-selected" : "",
      ]
        .filter(Boolean)
        .join(" ");
      cells.push(`<button type="button" class="${cls}" data-cal-date="${ds}">${day}</button>`);
    }
    $("#calDaysGrid").innerHTML = cells.join("");
  }

  function openTimePickerModal() {
    const cur = $("#bfTime").value || "10:00";
    const [h, m] = cur.split(":").map(Number);
    pickerState.tpHour = Number.isFinite(h) ? h : 10;
    pickerState.tpMin = Number.isFinite(m) ? m : 0;
    renderTimePickerGrids();
    $("#timePickerModal").classList.remove("hidden");
  }

  function closeTimePickerModal() {
    $("#timePickerModal").classList.add("hidden");
  }

  function renderTimePickerGrids() {
    const hh = String(pickerState.tpHour).padStart(2, "0");
    const mm = String(pickerState.tpMin).padStart(2, "0");
    $("#tpPreviewVal").textContent = `${hh}:${mm}`;

    $("#tpHoursGrid").innerHTML = Array.from({ length: 24 }, (_, h) => {
      const label = String(h).padStart(2, "0");
      return `<button type="button" class="tp-cell-btn ${h === pickerState.tpHour ? "active" : ""}" data-tp-hour="${h}">${label}</button>`;
    }).join("");

    const minChoices = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
    $("#tpMinsGrid").innerHTML = minChoices
      .map((m) => {
        const label = String(m).padStart(2, "0");
        return `<button type="button" class="tp-cell-btn ${m === pickerState.tpMin ? "active" : ""}" data-tp-min="${m}">${label}</button>`;
      })
      .join("");
  }

  function openBackfillModal(editLog = null) {
    $("#backfillModal").classList.remove("hidden");
    if (editLog) {
      $("#backfillModalTitle").textContent = "✏️ 編輯喝水紀錄";
      $("#bfEditId").value = String(editLog.id);
      setBackfillDate(editLog.date_str);
      setBackfillTime(editLog.time_str);
      $("#bfAmountMl").value = editLog.amount_ml;
      $("#bfIsDouble").checked = !!editLog.is_double;
      $("#bfNote").value = editLog.note || "";
      $("#bfQuickDateRow").classList.add("hidden");
      $("#bfSubmitBtn").textContent = "儲存修改";
    } else {
      $("#backfillModalTitle").textContent = "＋ 補記先前喝水資訊";
      $("#bfEditId").value = "";
      setBackfillDate(getLocalDateStr(1)); // 預設選「昨天」方便補登先前資料
      setBackfillTime("10:00");
      $("#bfAmountMl").value = 0;
      $("#bfIsDouble").checked = false;
      $("#bfNote").value = "";
      $("#bfQuickDateRow").classList.remove("hidden");
      $("#bfSubmitBtn").textContent = "永久儲存紀錄";
    }
  }

  function closeBackfillModal() {
    closeDatePickerModal();
    closeTimePickerModal();
    $("#backfillModal").classList.add("hidden");
  }

  // ==================== 背景定時提醒迴圈（每 15 秒檢查） ====================
  function startReminderLoop() {
    stopReminderLoop();
    state.reminderTimer = setInterval(checkScheduledReminders, 15000);
  }

  function stopReminderLoop() {
    if (state.reminderTimer) {
      clearInterval(state.reminderTimer);
      state.reminderTimer = null;
    }
  }

  async function checkScheduledReminders() {
    if (!state.authenticated || !state.today) return;

    // 跨日 00:00 自動重置今日集點卡
    const todayDate = getLocalDateStr(0);
    if (state.today.date_str && state.today.date_str !== todayDate) {
      state.notifiedSlots.clear();
      try {
        await loadBootstrapAndShowApp();
        showToast("🌅 新的一天開始囉！今日集點卡已自動重置為 0 / 8 點", "info");
      } catch {
        // 網路暫時中斷則下次重試
      }
      return;
    }

    updateNextReminderInfo();

    if (state.today.active_mode === "off") return;
    const nowHHMM = getNowHHMM();

    for (const slot of state.today.slots) {
      if (slot.stamped || slot.is_blocked) continue;
      if (slot.time_str === nowHHMM) {
        const key = `${todayDate}_${slot.id}`;
        if (state.notifiedSlots.has(key)) continue;
        state.notifiedSlots.add(key);

        if (slot.is_double) {
          showReminderBanner({
            title: `⚡ 雙倍補水提醒！請喝 ${slot.effective_ml} ml（×${slot.multiplier}）`,
            desc: `因前一時段（${slot.carried_from.join("、")}）無法喝水，本次需加倍補水！喝完立即蓋章集 ${slot.multiplier} 點。`,
            isDouble: true,
            slotId: slot.id,
          });
        } else {
          showReminderBanner({
            title: `💧 喝水時間到！目標 ${slot.effective_ml} ml`,
            desc: `${slot.time_str} · ${slot.label || "定時喝水"} — 喝完點一下立即蓋章集點！`,
            isDouble: false,
            slotId: slot.id,
          });
        }

        // 若已開啟 ntfy 且該時段尚未由雲端預約過，於前景到點時同步發送 ntfy 推播（僅靜態模式，避免與本機背景守護重複）
        if (state.backendMode === "static" && state.settings?.ntfy_enabled && state.settings?.ntfy_topic) {
          const topic = state.settings.ntfy_topic.trim();
          const dedupKey = `${topic}|${todayDate}|${slot.time_str}|${slot.effective_ml}|${slot.is_double ? 2 : 1}`;
          const scheduled = getNtfyScheduledKeySet();
          if (!scheduled.has(dedupKey)) {
            scheduled.add(dedupKey);
            saveNtfyScheduledKeySet(scheduled);
            sendNtfyPush({
              title: slot.is_double
                ? `⚡ 雙倍補水提醒！請喝 ${slot.effective_ml} ml（×${slot.multiplier}）`
                : `💧 水滴提醒：喝水 ${slot.effective_ml} ml`,
              message: `${slot.time_str} · ${slot.label || "定時喝水"} — 喝完點此回水滴集點卡蓋章！`,
              priority: slot.is_double ? 4 : 3,
              tags: slot.is_double ? ["zap", "droplet"] : ["droplet"],
              cfgOverride: {
                enabled: true,
                server_url: state.settings.ntfy_server || "https://ntfy.sh",
                topic,
                token: state.settings.ntfy_token || "",
              },
            }).catch(() => {});
          }
        }
      }
    }
  }

  // ==================== 事件綁定 ====================
  function bindEvents() {
    // 顯示/隱藏密碼
    $$(".toggle-pw-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inp = document.getElementById(btn.dataset.target);
        if (!inp) return;
        inp.type = inp.type === "password" ? "text" : "password";
      });
    });

    // 首次設定私人密碼
    $("#setupPasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const display_name = $("#setupDisplayName").value.trim() || "我的私人水滴";
      const password = $("#setupPassword").value.trim();
      const confirm = $("#setupPasswordConfirm").value.trim();
      const remember = $("#setupRemember").checked;
      const errBox = $("#setupError");

      if (password.length < 4) {
        errBox.textContent = "密碼至少需要 4 個字元。";
        errBox.classList.remove("hidden");
        return;
      }
      if (password !== confirm) {
        errBox.textContent = "兩次輸入的密碼不一致，請重新確認。";
        errBox.classList.remove("hidden");
        return;
      }
      errBox.classList.add("hidden");
      try {
        await api("/api/auth/setup", {
          method: "POST",
          body: { display_name, password, remember },
        });
        showToast("私人密碼建立成功！歡迎使用水滴集點卡", "success");
        await loadBootstrapAndShowApp();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove("hidden");
      }
    });

    // 私人密碼登入
    $("#loginPasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const password = $("#loginPassword").value.trim();
      const remember = $("#loginRemember").checked;
      const errBox = $("#loginError");
      errBox.classList.add("hidden");
      try {
        await api("/api/auth/login", { method: "POST", body: { password, remember } });
        showToast("解鎖成功，歡迎回來！", "success");
        await loadBootstrapAndShowApp();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove("hidden");
        const card = $("#authCard");
        card.classList.remove("shake");
        void card.offsetWidth;
        card.classList.add("shake");
      }
    });

    // 登出 / 鎖定
    const doLogout = async () => {
      await api("/api/auth/logout", { method: "POST", body: {} });
      state.authenticated = false;
      hideReminderBanner();
      showToast("已鎖定私人水滴集點卡", "info");
      showAuthView(true);
    };
    $("#sidebarLockBtn").addEventListener("click", doLogout);
    $("#topbarLockBtn").addEventListener("click", doLogout);
    $("#settingsLogoutBtn").addEventListener("click", doLogout);

    // 導覽切換（含右下角懸浮設定鈕）
    $$(".nav-item, .bnav-item, .floating-settings-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // 初次體重與排程引導
    $("#obWeightKg").addEventListener("input", updateOnboardingGoalPreview);
    $("#onboardingForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/onboarding", {
          method: "POST",
          body: {
            weight_kg: parseFloat($("#obWeightKg").value),
            use_weight_formula: true,
            workday_start_time: $("#obWorkStart").value,
            workday_interval_min: parseInt($("#obWorkInterval").value, 10),
            workday_slot_count: parseInt($("#obWorkCount").value, 10),
            weekday_start_time: $("#obWeekStart").value,
            weekday_interval_min: parseInt($("#obWeekInterval").value, 10),
            weekday_slot_count: parseInt($("#obWeekCount").value, 10),
          },
        });
        $("#onboardingModal").classList.add("hidden");
        playWaterDropSound(false);
        showToast("專屬集點卡與每日喝水目標已建立！", "success");
        await loadBootstrapAndShowApp();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 今日模式切換（上班日 / 平日 / 休息）
    $$(".mode-chip").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.dayMode;
        try {
          const res = await api("/api/day/mode", {
            method: "POST",
            body: { date_str: getLocalDateStr(0), mode_override: mode },
          });
          state.today = res.today;
          renderTopbar();
          renderTodayCard();
          showToast(`今日已切換為「${MODE_LABEL[mode]}」模式`, "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    // 集點卡格子操作（蓋章 / 順延雙倍 / 恢復）
    $("#stampCardGrid").addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const action = btn.dataset.action;
      const slotId = parseInt(btn.dataset.slotId, 10);

      try {
        if (action === "stamp") {
          const slot = state.today.slots.find((s) => s.id === slotId);
          const res = await api("/api/stamps", {
            method: "POST",
            body: { date_str: getLocalDateStr(0), slot_id: slotId },
          });
          state.today = res.today;
          state.history = await api("/api/history?days=14");
          state.justStampedSlotId = slotId;
          playWaterDropSound(!!slot?.is_double);
          renderTodayCard();
          setTimeout(() => {
            if (state.justStampedSlotId === slotId) state.justStampedSlotId = null;
          }, 950);
          showToast(
            slot?.is_double
              ? `⚡ 雙倍補水完成！已蓋章 +${slot.multiplier} 點（${slot.effective_ml} ml）`
              : `💧 蓋章成功！已記錄 ${slot?.effective_ml || 0} ml（永久保存）`,
            "success"
          );
          handleUnlockPopups(res, 480);
        } else if (action === "defer" || action === "undefer") {
          const res = await api("/api/day/defer", {
            method: "POST",
            body: { date_str: getLocalDateStr(0), slot_id: slotId, defer: action === "defer" },
          });
          state.today = res.today;
          renderTodayCard();
          showToast(
            action === "defer"
              ? "⚡ 已將此時段順延，下一個提醒時段將自動改為雙倍補水！"
              : "已恢復此時段喝水排程",
            "warn"
          );
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 頂部提醒列按鈕
    $("#reminderBannerCloseBtn").addEventListener("click", hideReminderBanner);
    $("#reminderBannerStampBtn").addEventListener("click", async () => {
      if (!state.bannerSlotId) {
        hideReminderBanner();
        return;
      }
      try {
        const stampedId = state.bannerSlotId;
        const res = await api("/api/stamps", {
          method: "POST",
          body: { date_str: getLocalDateStr(0), slot_id: stampedId },
        });
        state.today = res.today;
        state.history = await api("/api/history?days=14");
        state.justStampedSlotId = stampedId;
        hideReminderBanner();
        playWaterDropSound(false);
        renderTodayCard();
        setTimeout(() => {
          if (state.justStampedSlotId === stampedId) state.justStampedSlotId = null;
        }, 950);
        showToast("💧 已完成即時蓋章集點！", "success");
        handleUnlockPopups(res, 480);
      } catch (err) {
        showToast(err.message, "error");
        hideReminderBanner();
      }
    });

    // 額外補水快捷鍵
    $$("[data-quick-ml]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ml = parseInt(btn.dataset.quickMl, 10);
        try {
          const res = await api("/api/logs", {
            method: "POST",
            body: {
              date_str: getLocalDateStr(0),
              time_str: getNowHHMM(),
              amount_ml: ml,
              points: 1,
              source: "extra",
              note: `額外補水 +${ml}ml`,
            },
          });
          state.today = res.today;
          state.history = res.history;
          playWaterDropSound(false);
          renderTodayCard();
          showToast(`💧 已加記額外補水 ${ml} ml (+1 點)`, "success");
          handleUnlockPopups(res, 380);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    // 回到分頁時若已跨日則立即自動重置今日集點卡
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.authenticated && state.today) {
        if (state.today.date_str !== getLocalDateStr(0)) {
          checkScheduledReminders();
        }
      }
    });

    // 隱藏獎勵視窗互動
    $("#hrReplayConfettiBtn").addEventListener("click", () => {
      playSecretFanfare();
      launchConfettiShower();
    });
    $("#closeHiddenRewardBtn").addEventListener("click", closeHiddenRewardModal);
    $("#hiddenRewardModal").addEventListener("click", (e) => {
      if (e.target === $("#hiddenRewardModal")) closeHiddenRewardModal();
    });

    // 集滿 8 點鼓勵彈窗開關
    $("#openEncouragementWallBtn").addEventListener("click", () => openEncouragementModal(null, false));
    $("#closeEncouragementBtn").addEventListener("click", closeEncouragementModal);
    $("#encouragementModal").addEventListener("click", (e) => {
      if (e.target === $("#encouragementModal")) closeEncouragementModal();
    });

    // 補記先前喝水彈窗開關
    $("#openBackfillFromCardBtn").addEventListener("click", () => openBackfillModal(null));
    $("#openBackfillBtn").addEventListener("click", () => openBackfillModal(null));
    $("#closeBackfillModalBtn").addEventListener("click", closeBackfillModal);
    $("#cancelBackfillBtn").addEventListener("click", closeBackfillModal);

    $$("[data-days-ago]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setBackfillDate(getLocalDateStr(parseInt(btn.dataset.daysAgo, 10)));
      });
    });

    // 點選喝水日期與時間跳出專屬選擇視窗
    $("#bfDateTrigger").addEventListener("click", openDatePickerModal);
    $("#closeDatePickerBtn").addEventListener("click", closeDatePickerModal);
    $("#datePickerModal").addEventListener("click", (e) => {
      if (e.target === $("#datePickerModal")) closeDatePickerModal();
    });
    $("#calPrevMonthBtn").addEventListener("click", () => {
      pickerState.calMonth -= 1;
      if (pickerState.calMonth < 0) {
        pickerState.calMonth = 11;
        pickerState.calYear -= 1;
      }
      renderDatePickerCalendar();
    });
    $("#calNextMonthBtn").addEventListener("click", () => {
      pickerState.calMonth += 1;
      if (pickerState.calMonth > 11) {
        pickerState.calMonth = 0;
        pickerState.calYear += 1;
      }
      renderDatePickerCalendar();
    });
    $("#calDaysGrid").addEventListener("click", (e) => {
      const cell = e.target.closest("[data-cal-date]");
      if (!cell) return;
      setBackfillDate(cell.dataset.calDate);
      closeDatePickerModal();
    });
    $$("[data-cal-quick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setBackfillDate(getLocalDateStr(parseInt(btn.dataset.calQuick, 10)));
        closeDatePickerModal();
      });
    });

    $("#bfTimeTrigger").addEventListener("click", openTimePickerModal);
    $("#closeTimePickerBtn").addEventListener("click", closeTimePickerModal);
    $("#cancelTimePickerBtn").addEventListener("click", closeTimePickerModal);
    $("#timePickerModal").addEventListener("click", (e) => {
      if (e.target === $("#timePickerModal")) closeTimePickerModal();
    });
    $("#tpHoursGrid").addEventListener("click", (e) => {
      const b = e.target.closest("[data-tp-hour]");
      if (!b) return;
      pickerState.tpHour = parseInt(b.dataset.tpHour, 10);
      renderTimePickerGrids();
    });
    $("#tpMinsGrid").addEventListener("click", (e) => {
      const b = e.target.closest("[data-tp-min]");
      if (!b) return;
      pickerState.tpMin = parseInt(b.dataset.tpMin, 10);
      renderTimePickerGrids();
    });
    $("#tpNowBtn").addEventListener("click", () => {
      const now = new Date();
      pickerState.tpHour = now.getHours();
      pickerState.tpMin = now.getMinutes();
      setBackfillTime(getNowHHMM());
      closeTimePickerModal();
    });
    $("#confirmTimePickerBtn").addEventListener("click", () => {
      const hh = String(pickerState.tpHour).padStart(2, "0");
      const mm = String(pickerState.tpMin).padStart(2, "0");
      setBackfillTime(`${hh}:${mm}`);
      closeTimePickerModal();
    });

    // 喝水量按鍵改為「按一下增加該 ml」累加模式
    $$("[data-bf-ml]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delta = parseInt(btn.dataset.bfMl, 10) || 0;
        const cur = parseInt($("#bfAmountMl").value, 10) || 0;
        const next = Math.min(5000, cur + delta);
        $("#bfAmountMl").value = next;
      });
    });
    $("#bfResetMlBtn").addEventListener("click", () => {
      $("#bfAmountMl").value = 0;
    });

    $("#backfillForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const editId = $("#bfEditId").value;
      const amountMl = parseInt($("#bfAmountMl").value, 10) || 0;
      if (amountMl < 10) {
        showToast("請點選上方喝水量按鍵或輸入至少 10 ml", "warn");
        return;
      }
      const payload = {
        date_str: $("#bfDate").value,
        time_str: $("#bfTime").value,
        amount_ml: amountMl,
        is_double: $("#bfIsDouble").checked,
        source: $("#bfDate").value < getLocalDateStr(0) ? "backfill" : "extra",
        note: $("#bfNote").value.trim(),
      };
      if (!editId) {
        payload.points = 0;
      }
      try {
        const res = editId
          ? await api(`/api/logs/${editId}`, { method: "PUT", body: payload })
          : await api("/api/logs", { method: "POST", body: payload });
        state.today = res.today;
        state.history = res.history;
        closeBackfillModal();
        playWaterDropSound(payload.is_double);
        renderTodayCard();
        renderHistory();
        showToast(editId ? "已更新該筆喝水紀錄" : `已永久補記 ${payload.date_str} 喝水 ${payload.amount_ml} ml！`, "success");
        if (!editId) {
          handleUnlockPopups(res, 380);
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 每週提醒日切換
    $("#weeklyModesGrid").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-weekday-key]");
      if (!btn) return;
      const key = btn.dataset.weekdayKey;
      const order = ["workday", "weekday", "off"];
      const cur = state.settings.weekly_modes[key] || "workday";
      const next = order[(order.indexOf(cur) + 1) % order.length];
      const updated = { ...state.settings.weekly_modes, [key]: next };

      try {
        const res = await api("/api/settings", {
          method: "PUT",
          body: { weekly_modes: updated },
        });
        state.settings = res.settings;
        state.today = res.today;
        renderWeeklyModes();
        renderTopbar();
        renderTodayCard();
        showToast(`週${WEEKDAYS_META.find((d) => d.key === key)?.label.slice(1)}已設為「${MODE_LABEL[next]}」`, "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 排程模式分頁切換
    $$(".seg-tab").forEach((btn) => {
      btn.addEventListener("click", () => loadScheduleEditor(btn.dataset.schedMode));
    });

    // 變更開始時間順移現有時段
    $("#shiftStartTimeBtn").addEventListener("click", async () => {
      try {
        const res = await api("/api/schedules/shift-start", {
          method: "POST",
          body: { mode: state.schedEditMode, start_time: $("#schedStartTime").value },
        });
        state.settings = res.settings;
        state.schedules[state.schedEditMode] = res.slots;
        state.today = await api(`/api/day?date=${encodeURIComponent(getLocalDateStr(0))}`);
        loadScheduleEditor(state.schedEditMode);
        renderTodayCard();
        showToast("已依新的開始喝水時間自動順移所有時段！", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 重新套用排程
    $("#regenerateScheduleBtn").addEventListener("click", async () => {
      try {
        const res = await api("/api/schedules/regenerate", {
          method: "POST",
          body: {
            mode: state.schedEditMode,
            start_time: $("#schedStartTime").value,
            interval_min: parseInt($("#schedIntervalMin").value, 10),
            slot_count: parseInt($("#schedSlotCount").value, 10),
          },
        });
        state.settings = res.settings;
        state.schedules[state.schedEditMode] = res.slots;
        state.today = await api(`/api/day?date=${encodeURIComponent(getLocalDateStr(0))}`);
        loadScheduleEditor(state.schedEditMode);
        renderTodayCard();
        showToast("已重新套用排程並均分每日喝水量！", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 排程列表即時編輯
    $("#scheduleEditorList").addEventListener("change", (e) => {
      const row = e.target.closest(".sched-row");
      if (!row) return;
      const idx = parseInt(row.dataset.editIdx, 10);
      const item = state.editingSlots[idx];
      if (!item) return;

      if (e.target.classList.contains("sched-input-time")) item.time_str = e.target.value;
      if (e.target.classList.contains("sched-input-ml")) item.base_ml = parseInt(e.target.value, 10) || 200;
      if (e.target.classList.contains("sched-input-label")) item.label = e.target.value;
      if (e.target.classList.contains("sched-input-cannot")) item.cannot_drink = e.target.checked;
      renderScheduleEditorList();
    });

    $("#scheduleEditorList").addEventListener("click", (e) => {
      const del = e.target.closest(".sched-del-btn");
      if (!del) return;
      if (state.editingSlots.length <= 1) {
        showToast("至少需保留一個喝水時段", "warn");
        return;
      }
      const row = del.closest(".sched-row");
      const idx = parseInt(row.dataset.editIdx, 10);
      state.editingSlots.splice(idx, 1);
      renderScheduleEditorList();
    });

    $("#addSlotBtn").addEventListener("click", () => {
      const last = state.editingSlots[state.editingSlots.length - 1];
      const nextMin = last ? Math.min(23 * 60 + 30, hhmmToMin(last.time_str) + 60) : 10 * 60;
      const hh = String(Math.floor(nextMin / 60)).padStart(2, "0");
      const mm = String(nextMin % 60).padStart(2, "0");
      state.editingSlots.push({
        time_str: `${hh}:${mm}`,
        base_ml: 250,
        label: `第 ${state.editingSlots.length + 1} 次喝水`,
        cannot_drink: false,
      });
      renderScheduleEditorList();
    });

    $("#saveScheduleBtn").addEventListener("click", async () => {
      try {
        const res = await api("/api/schedules", {
          method: "PUT",
          body: { mode: state.schedEditMode, slots: state.editingSlots },
        });
        state.settings = res.settings;
        state.schedules[state.schedEditMode] = res.slots;
        state.today = res.today;
        loadScheduleEditor(state.schedEditMode);
        renderTodayCard();
        showToast("排程已儲存並即時生效！", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 歷史趨勢柱狀圖點選篩選
    $("#trendChart").addEventListener("click", (e) => {
      const col = e.target.closest("[data-trend-date]");
      if (!col) return;
      const ds = col.dataset.trendDate;
      state.selectedHistoryDate = state.selectedHistoryDate === ds ? "" : ds;
      $("#historyDateFilter").value = state.selectedHistoryDate;
      renderHistory();
    });

    $("#clearDateFilterBtn").addEventListener("click", () => {
      state.selectedHistoryDate = "";
      $("#historyDateFilter").value = "";
      renderHistory();
    });

    $("#historyDateFilter").addEventListener("change", () => {
      state.selectedHistoryDate = $("#historyDateFilter").value;
      renderHistory();
    });

    $("#historySearchInput").addEventListener("input", renderHistoryTimeline);

    // 編輯與刪除歷史紀錄
    $("#historyTimeline").addEventListener("click", async (e) => {
      const editBtn = e.target.closest("[data-edit-log]");
      if (editBtn) {
        const id = parseInt(editBtn.dataset.editLog, 10);
        const log = state.history?.logs.find((x) => x.id === id);
        if (log) openBackfillModal(log);
        return;
      }
      const delBtn = e.target.closest("[data-del-log]");
      if (delBtn) {
        const id = parseInt(delBtn.dataset.delLog, 10);
        if (!window.confirm("確定要刪除此筆喝水紀錄嗎？")) return;
        try {
          const res = await api(`/api/logs/${id}`, { method: "DELETE" });
          state.today = res.today;
          state.history = res.history;
          renderTodayCard();
          renderHistory();
          showToast("已刪除該筆紀錄", "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      }
    });

    // 左下角設定頁互動（音效、測試提醒、系統通知）
    $("#soundEnabledToggle").addEventListener("change", async () => {
      const enabled = $("#soundEnabledToggle").checked;
      try {
        const res = await api("/api/settings", {
          method: "PUT",
          body: { sound_enabled: enabled },
        });
        state.settings = res.settings;
        if (enabled) playWaterDropSound(false);
        showToast(enabled ? "已開啟水滴提醒音效 🔊" : "已關閉提醒音效 🔇", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#testNormalReminderBtn").addEventListener("click", () => {
      showReminderBanner({
        title: "💧 測試提醒：該喝水囉！（350 ml）",
        desc: "這是一般時段的喝水提醒預覽，喝完後記得回集點卡蓋章累積點數！",
        isDouble: false,
      });
    });

    $("#testDoubleReminderBtn").addEventListener("click", () => {
      showReminderBanner({
        title: "⚡ 雙倍補水測試提醒！（×2 · 700 ml）",
        desc: "因為上一個上班日時段無法喝水，本次提醒自動加倍為雙倍水量並獲得 2 點水滴章！",
        isDouble: true,
      });
    });

    $("#requestNotifPermBtn").addEventListener("click", async () => {
      if (!("Notification" in window)) {
        showToast("此瀏覽器目前不支援系統通知（iPhone 請先用 Safari 加入主畫面再開啟）", "warn");
        renderIosDiagnostics();
        return;
      }
      await registerServiceWorker();
      const perm = await Notification.requestPermission();
      updateNotifBadge();
      if (perm === "granted") {
        showToast("系統通知已開啟！正在發送測試通知...", "success");
        await dispatchSystemNotification("💧 水滴集點卡通知已啟用", "系統通知設定完成，時間到將準時提醒您喝水！", false);
      } else {
        showToast("系統通知未獲授權，提醒將以畫面頂部橫幅與音效呈現", "warn");
      }
    });

    $("#testDelayedNotifBtn").addEventListener("click", async () => {
      if ("Notification" in window && Notification.permission === "default") {
        await registerServiceWorker();
        await Notification.requestPermission();
        updateNotifBadge();
      }
      showToast("⏱ 已啟動 5 秒倒數！現在可試著切換視窗或鎖屏觀察通知跳出...", "info");
      setTimeout(() => {
        showReminderBanner({
          title: "💧 5 秒延遲提醒測試成功！",
          desc: "如果您看到系統通知橫幅或頂部提醒列，代表目前裝置的通知通道運作正常！",
          isDouble: false,
        });
      }, 5000);
    });

    // ==================== ntfy 手機推播串接事件 ====================
    $("#ntfyRandomTopicBtn").addEventListener("click", () => {
      const chars = "abcdefghjkmnpqrstuvwxyz23456789";
      let rnd = "";
      for (let i = 0; i < 10; i++) rnd += chars[Math.floor(Math.random() * chars.length)];
      $("#ntfyTopicInput").value = `waterdrop-${rnd}`;
      $("#ntfyEnabledToggle").checked = true;
      updateNtfyBadge();
      showToast("已產生專屬私密頻道名稱！記得按「儲存 ntfy 設定」並貼到 iPhone ntfy App 訂閱", "success");
    });

    $("#ntfyCopyTopicBtn").addEventListener("click", async () => {
      const topic = ($("#ntfyTopicInput").value || "").trim();
      if (!topic) {
        showToast("請先輸入或點擊「🎲 隨機產生」頻道名稱", "warn");
        return;
      }
      try {
        await navigator.clipboard.writeText(topic);
        showToast(`已複製頻道名稱：${topic}`, "success");
      } catch {
        showToast(`頻道名稱為：${topic}（請長按複製）`, "info");
      }
    });

    $("#ntfyTopicInput").addEventListener("input", updateNtfyBadge);

    $("#ntfyEnabledToggle").addEventListener("change", async () => {
      const cfg = getDraftNtfyConfig();
      updateNtfyBadge();
      try {
        const res = await api("/api/settings", {
          method: "PUT",
          body: {
            ntfy_enabled: cfg.enabled,
            ntfy_server: cfg.server_url || "https://ntfy.sh",
            ntfy_topic: cfg.topic,
            ntfy_token: cfg.token,
          },
        });
        state.settings = res.settings;
        showToast(cfg.enabled ? "已開啟 ntfy 手機推播 📲" : "已關閉 ntfy 手機推播", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfySettingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const cfg = getDraftNtfyConfig();
      if (!cfg.topic) {
        showToast("請填入或隨機產生 ntfy 專屬頻道名稱！", "warn");
        return;
      }
      try {
        const res = await api("/api/settings", {
          method: "PUT",
          body: {
            ntfy_enabled: true,
            ntfy_server: cfg.server_url || "https://ntfy.sh",
            ntfy_topic: cfg.topic,
            ntfy_token: cfg.token,
          },
        });
        state.settings = res.settings;
        $("#ntfyEnabledToggle").checked = true;
        updateNtfyBadge();
        showToast(`ntfy 設定已儲存！（頻道：${cfg.topic}）`, "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfyTestNormalBtn").addEventListener("click", async () => {
      try {
        await sendNtfyPush({
          title: "💧 水滴集點卡｜ntfy 推播測試成功！",
          message: "太棒了！您的 iPhone 已成功串接水滴集點卡 ntfy 推播，時間到將準時提醒您喝水蓋章！",
          priority: 3,
          tags: ["droplet", "tada"],
        });
        playWaterDropSound(false);
        showToast("📲 已送出 ntfy 測試推播！請查看您的 iPhone 通知", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfyTestDoubleBtn").addEventListener("click", async () => {
      try {
        await sendNtfyPush({
          title: "⚡ 雙倍補水 ntfy 測試！（×2 · 700 ml）",
          message: "因為上一個上班日時段無法喝水，本次自動加倍為雙倍補水並獲得 2 點水滴章！",
          priority: 4,
          tags: ["zap", "droplet"],
        });
        playWaterDropSound(true);
        showToast("⚡ 已送出雙倍補水 ntfy 推播！請查看您的手機", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfyTestDelayedBtn").addEventListener("click", async () => {
      try {
        const targetSec = Math.floor(Date.now() / 1000) + 15;
        await sendNtfyPush({
          title: "🔒 15 秒鎖屏 ntfy 實測成功！",
          message: "即使手機鎖屏或關掉網頁，ntfy 雲端依然準時送達喝水提醒！💧",
          priority: 4,
          tags: ["bell", "droplet"],
          delay: String(targetSec),
        });
        showToast("⏱ 已向 ntfy 雲端預約 15 秒後推播！現在可鎖上 iPhone 螢幕等待實測", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfySyncScheduleBtn").addEventListener("click", syncNext3DaysToNtfy);

    // 靜態 GitHub Pages 模式下攔截匯出連結，直接於瀏覽器端產生 .csv / .json 檔案
    $$("[data-export]").forEach((link) => {
      link.addEventListener("click", async (e) => {
        const mode = await detectBackendMode();
        if (mode === "static" && window.WaterDropLocalBackend) {
          e.preventDefault();
          const kind = link.dataset.export;
          if (kind === "csv") {
            window.WaterDropLocalBackend.exportCsv();
            showToast("已下載 CSV 喝水紀錄表", "success");
          } else if (kind === "json") {
            window.WaterDropLocalBackend.exportJson();
            showToast("已下載完整 JSON 備份檔", "success");
          }
        }
      });
    });

    // 體重與每日目標連動
    const syncWeightGoal = () => {
      const useF = $("#setUseFormula").checked;
      $("#setDailyGoalMl").readOnly = useF;
      if (useF) {
        const w = parseFloat($("#setWeightKg").value) || 60;
        $("#setDailyGoalMl").value = Math.max(500, Math.round((w * 50) / 10) * 10);
      }
    };
    $("#setWeightKg").addEventListener("input", syncWeightGoal);
    $("#setUseFormula").addEventListener("change", syncWeightGoal);

    $("#settingsBodyForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const w = parseFloat($("#setWeightKg").value);
        const useF = $("#setUseFormula").checked;
        const goal = parseInt($("#setDailyGoalMl").value, 10);
        const rebalance = $("#setRebalanceSlots").checked;

        await api("/api/settings", {
          method: "PUT",
          body: {
            weight_kg: w,
            use_weight_formula: useF,
            daily_goal_ml: goal,
            rebalance_slots: rebalance,
          },
        });

        // 若開始時間有變動也同步順移
        const newWorkStart = $("#setWorkdayStart").value;
        const newWeekStart = $("#setWeekdayStart").value;
        if (newWorkStart && newWorkStart !== state.settings.workday_start_time) {
          await api("/api/schedules/shift-start", {
            method: "POST",
            body: { mode: "workday", start_time: newWorkStart },
          });
        }
        if (newWeekStart && newWeekStart !== state.settings.weekday_start_time) {
          await api("/api/schedules/shift-start", {
            method: "POST",
            body: { mode: "weekday", start_time: newWeekStart },
          });
        }

        await loadBootstrapAndShowApp();
        showToast("體重目標與開始喝水時間已更新！", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 修改密碼 / 私人名稱
    $("#changePasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await api("/api/auth/change-password", {
          method: "POST",
          body: {
            display_name: $("#secDisplayName").value.trim(),
            current_password: $("#secCurrentPw").value.trim(),
            new_password: $("#secNewPw").value.trim(),
          },
        });
        state.displayName = res.display_name;
        $("#secCurrentPw").value = "";
        $("#secNewPw").value = "";
        renderTopbar();
        showToast("私人名稱／密碼更新成功！", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  // ==================== 啟動 ====================
  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    registerServiceWorker().then(() => renderIosDiagnostics());
    checkAuthAndBoot();
  });
})();
