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
    gender: "",
    settings: null,
    today: null,
    schedules: { workday: [], weekday: [] },
    history: null,
    dbPath: "",
    activeTab: "card",
    schedEditMode: "workday",
    editingSlots: [],
    selectedHistoryDate: "",
    pieRange: "today",
    justStampedSlotId: null,
    armedStampSlotId: null,
    armedStampTimer: null,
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
    weekday: "休息日",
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

  // 點擊最後一杯喝水蓋章時的輕盈撒花小動畫
  function launchMiniConfetti() {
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

    const palette = ["#f59e0b", "#fb7185", "#38bdf8", "#34d399", "#f472b6", "#fbbf24"];
    for (let i = 0; i < 46; i++) {
      const ang = -Math.PI * (0.15 + Math.random() * 0.7);
      const spd = 5 + Math.random() * 8.5;
      confettiParticles.push({
        x: W * (0.3 + Math.random() * 0.4),
        y: H * 0.56,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 2,
        size: i % 5 === 0 ? 12 + Math.random() * 6 : 6 + Math.random() * 5,
        color: palette[Math.floor(Math.random() * palette.length)],
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.24,
        tilt: Math.random() * Math.PI * 2,
        vTilt: 0.1 + Math.random() * 0.12,
        drag: 0.98,
        gravity: 0.22,
        life: 0,
        maxLife: 110 + Math.random() * 55,
        kind: i % 6 === 0 ? "heart" : i % 5 === 0 ? "sparkle" : "ribbon",
      });
    }

    if (confettiRafId) return;

    const drawHeart = (x, y, sz, color, alpha, rot) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(rot * 0.3);
      ctx.fillStyle = color;
      const s = sz * 0.48;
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
        p.x += p.vx + Math.sin(p.life * 0.09 + p.tilt) * 0.45;
        p.y += p.vy;
        p.rotation += p.vRot;
        p.tilt += p.vTilt;

        const alpha = Math.max(0, 1 - Math.max(0, (p.life - p.maxLife * 0.6) / (p.maxLife * 0.4)));
        if (p.life >= p.maxLife || p.y > H + 50 || alpha <= 0.01) {
          confettiParticles.splice(i, 1);
          continue;
        }
        if (p.kind === "heart") {
          drawHeart(p.x, p.y, p.size, p.color, alpha, p.rotation);
        } else if (p.kind === "sparkle") {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = "#fbbf24";
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * 0.32, 0, Math.PI * 2);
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

  // ==================== 進入 APP 水滴漣漪開機動畫控制 ====================
  const splashBootStart = performance.now();
  let splashDismissed = false;
  let splashDismissTimer = null;

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function triggerAuthEntrance() {
    const card = $("#authCard");
    if (!card) return;
    card.classList.remove("auth-card-exit", "auth-card-enter");
    void card.offsetWidth;
    card.classList.add("auth-card-enter");
  }

  function playUnlockWaterRipple() {
    if (prefersReducedMotion()) return;
    const ripple = document.createElement("div");
    ripple.className = "unlock-water-ripple";
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 740);
  }

  function triggerAppEntrance({ withUnlockRipple = false } = {}) {
    const shell = $("#appShell");
    if (!shell) return;
    shell.classList.remove("app-entering");
    void shell.offsetWidth;
    shell.classList.add("app-entering");
    if (withUnlockRipple) playUnlockWaterRipple();
    setTimeout(() => shell.classList.remove("app-entering"), 900);
  }

  function dismissLaunchSplash({ immediate = false, onReveal = null } = {}) {
    const splash = $("#appSplash");
    if (!splash || splashDismissed) {
      if (typeof onReveal === "function") onReveal();
      return;
    }

    const minDuration = prefersReducedMotion() ? 180 : 1220;
    const elapsed = performance.now() - splashBootStart;
    const waitMs = immediate ? 0 : Math.max(0, minDuration - elapsed);

    const runFadeOut = () => {
      if (splashDismissed) return;
      splashDismissed = true;
      if (splashDismissTimer) {
        clearTimeout(splashDismissTimer);
        splashDismissTimer = null;
      }
      if (typeof onReveal === "function") onReveal();
      splash.classList.add("splash-leaving");
      setTimeout(() => {
        splash.classList.add("splash-done");
      }, prefersReducedMotion() ? 160 : 460);
    };

    if (waitMs > 0) {
      if (splashDismissTimer) clearTimeout(splashDismissTimer);
      splashDismissTimer = setTimeout(runFadeOut, waitMs);
    } else {
      runFadeOut();
    }
  }

  function animateAuthExit() {
    return new Promise((resolve) => {
      const card = $("#authCard");
      if (!card || prefersReducedMotion()) {
        resolve();
        return;
      }
      card.classList.remove("auth-card-enter");
      card.classList.add("auth-card-exit");
      setTimeout(() => {
        card.classList.remove("auth-card-exit");
        resolve();
      }, 230);
    });
  }

  // ==================== 驗證與初始化流程 ====================
  async function checkAuthAndBoot() {
    try {
      const status = await api("/api/auth/status");
      state.hasPassword = status.has_password;
      state.authenticated = status.authenticated;
      state.displayName = status.display_name || "我的私人水滴";
      state.gender = status.gender || status.settings?.gender || "";

      if (!status.authenticated) {
        showAuthView(status.has_password, { deferEntrance: true });
        dismissLaunchSplash({ onReveal: () => triggerAuthEntrance() });
      } else {
        await loadBootstrapAndShowApp({ deferEntrance: true });
        dismissLaunchSplash({ onReveal: () => triggerAppEntrance() });
      }
    } catch (err) {
      dismissLaunchSplash({ immediate: true });
      showToast(`無法連線至伺服器：${err.message}`, "error");
    }
  }

  function setAuthGenderSelection(group, val) {
    const clean = ["female", "male", "unspecified"].includes(val) ? val : "";
    const input = $(group === "setup" ? "#setupGender" : "#loginGender");
    if (input) input.value = clean;
    $$(`.gender-picker-grid[data-gender-group="${group}"] .gender-pill-btn`).forEach((btn) => {
      const active = btn.dataset.genderVal === clean;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", active ? "true" : "false");
    });
  }

  function showAuthView(hasPassword, { deferEntrance = false } = {}) {
    stopReminderLoop();
    $("#appShell").classList.add("hidden");
    $("#onboardingModal").classList.add("hidden");
    $("#authView").classList.remove("hidden");
    if (!deferEntrance) triggerAuthEntrance();

    const isCoarsePointer = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (hasPassword) {
      $("#authHeading").textContent = state.displayName || "水滴集點卡";
      $("#authSubtitle").textContent = "私人提醒空間已鎖定，請輸入您的登入密碼解鎖";
      $("#setupPasswordForm").classList.add("hidden");
      $("#loginPasswordForm").classList.remove("hidden");
      $("#loginPassword").value = "";
      $("#loginError").classList.add("hidden");
      setAuthGenderSelection("login", state.gender || state.settings?.gender || "");
      if (!isCoarsePointer) setTimeout(() => $("#loginPassword").focus(), deferEntrance ? 1350 : 60);
    } else {
      $("#authHeading").textContent = "水滴集點卡";
      $("#authSubtitle").textContent = "首次啟用！請先建立您的私人密碼，保護專屬喝水與集點紀錄";
      $("#loginPasswordForm").classList.add("hidden");
      $("#setupPasswordForm").classList.remove("hidden");
      $("#setupError").classList.add("hidden");
      setAuthGenderSelection("setup", state.gender || "");
      if (!isCoarsePointer) setTimeout(() => $("#setupPassword").focus(), deferEntrance ? 1350 : 60);
    }
  }

  async function loadBootstrapAndShowApp({ deferEntrance = false, withUnlockRipple = false } = {}) {
    const data = await api(`/api/bootstrap?date=${encodeURIComponent(getLocalDateStr(0))}`);
    state.authenticated = true;
    state.settings = data.settings;
    state.displayName = data.settings.display_name || "我的私人水滴";
    state.gender = data.settings.gender || state.gender || "";
    state.today = data.today;
    state.schedules = data.schedules;
    state.history = data.history;
    state.dbPath = data.db_path || "";

    $("#authView").classList.add("hidden");
    $("#appShell").classList.remove("hidden");

    renderAll();
    if (!deferEntrance) triggerAppEntrance({ withUnlockRipple });
    startReminderLoop();
    scheduleNextSingleNtfy({ silent: true });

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
    const s = state.settings || {};
    const pc = s.phase_config?.workday || {};
    const bw = pc.before_work || { start_time: "07:30", end_time: "09:00", interval_min: 45, amount_ml: 400 };
    const dw = pc.during_work || { start_time: "09:00", end_time: "18:00", interval_min: 90, amount_ml: 200 };
    const aw = pc.after_work || { start_time: "18:00", end_time: "22:00", amount_ml: 350 };

    $("#obWeightKg").value = s.weight_kg || 60;
    $("#obBeforeStart").value = bw.start_time || "07:30";
    $("#obBeforeEnd").value = bw.end_time || "09:00";
    $("#obBeforeInterval").value = bw.interval_min || 45;
    $("#obBeforeMl").value = bw.amount_ml || 400;
    $("#obDuringStart").value = dw.start_time || "09:00";
    $("#obDuringEnd").value = dw.end_time || "18:00";
    $("#obDuringInterval").value = dw.interval_min || 90;
    $("#obDuringMl").value = dw.amount_ml || 200;
    $("#obAfterStart").value = aw.start_time || "18:00";
    $("#obAfterEnd").value = aw.end_time || "22:00";
    $("#obAfterMl").value = aw.amount_ml || 350;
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

    const stepPts = t.milestone?.step || t.slots?.length || 8;
    $("#statRemainingMl").textContent = t.remaining_ml > 0 ? `${formatNumber(t.remaining_ml)} ml` : "今日達標 🎉";
    $("#statTodayPoints").textContent = `${t.today_points} / ${stepPts} 點`;
    $("#statLifetimePoints").textContent = `${formatNumber(t.lifetime.total_points)} 點`;
    $("#statStreakDays").textContent = `${t.lifetime.streak_days} 天`;

    const normalizedMode = t.active_mode === "workday" ? "workday" : "weekday";
    $$(".mode-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.dayMode === normalizedMode);
    });

    // 依今日模式動態切換可愛集點卡圖例（上班日三段 vs 休息日連續不分段）
    const legendEl = $("#bookletLegend");
    if (legendEl) {
      legendEl.innerHTML =
        normalizedMode === "workday"
          ? `<span class="phase-dot before_work">🌅 上班前</span>
             <span class="phase-dot during_work">💼 上班中（少喝防頻尿）</span>
             <span class="phase-dot after_work">🌙 下班後（22:00前喝完）</span>`
          : `<span class="phase-dot continuous">☀️ 休息日連續不分段（輕鬆均分至 22:00 前喝完）</span>`;
    }

    updateNextReminderInfo();
    renderQuickStampDock();
    renderMilestoneBar();
    renderStampGrid();
  }

  function renderMilestoneBar() {
    const m = state.today?.milestone;
    if (!m) return;

    const step = m.step || 8;
    const filled = Math.min(step, m.today_points);
    $("#milestoneDots").innerHTML = Array.from({ length: step }, (_, i) => {
      const isFilled = i < filled;
      return `<span class="m-dot ${isFilled ? "filled" : ""}">${isFilled ? "💧" : i + 1}</span>`;
    }).join("");

    if (m.completed_today > 0) {
      $("#milestoneProgressText").textContent = `🎉 今日點數全部集滿！（明日 00:00 自動重置集點卡）`;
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
      latestBox.textContent = `💌 今日集滿點數鼓勵：「${m.today_reward.message}」`;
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
      ? `🎉 今日點數全部集滿（${target.target_points || step} 點）！`
      : `💌 每日集滿點數鼓勵收藏`;
    $("#encTitle").textContent = `${target.date_str} 水滴集點卡完美達標`;
    $("#encQuoteText").textContent = target.message;
    $("#encMeta").textContent = `當日集滿 ${target.target_points || step} 點解鎖 · 集點卡每日 00:00 自動重置`;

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

    // 僅在已解鎖隱藏獎勵後，於收藏盒底部提供重溫入口（連續 5 天達成前完全隱藏）
    const hiddenList = state.today?.unlocked_hidden_rewards || [];
    const secretWrap = $("#encSecretWrap");
    if (hiddenList.length > 0) {
      const days = hiddenList[0].streak_days || hiddenList[0].milestone_points || 5;
      secretWrap.classList.remove("hidden");
      secretWrap.innerHTML = `<button type="button" class="enc-secret-btn" id="reopenHiddenRewardBtn">🎁 重溫已解鎖的專屬許願券（連續 ${days} 天達成）</button>`;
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
    const days = reward.streak_days || reward.milestone_points || 5;
    $("#hrPill").textContent = `✨ SECRET UNLOCKED · 連續 ${days} 天達成 ✨`;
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

  function getNextActionableSlot() {
    const t = state.today;
    if (!t || t.active_mode === "off") return null;
    const slots = t.slots || [];
    const pending = slots.filter((sl) => !sl.stamped && !sl.is_blocked);
    if (pending.length === 0) return null;
    // 優先取「時間已到尚未蓋章」的第一格，否則取接下來最近的一格，讓大拇指依序蓋章最直覺
    return pending[0];
  }

  function renderQuickStampDock() {
    const t = state.today;
    const dock = $("#quickStampDock");
    const metaEl = $("#quickStampMeta");
    const btnWrap = $("#quickStampBtnWrap");
    const deferBtn = $("#quickDeferBtn");
    if (!t || !dock || !metaEl || !btnWrap) return;

    const slots = t.slots || [];
    const nextSlot = getNextActionableSlot();

    if (!nextSlot) {
      dock.classList.add("is-all-done");
      if (deferBtn) deferBtn.classList.add("hidden");
      metaEl.innerHTML = `<div class="quick-done-sub">所有水滴格皆已蓋完！過往紀錄已永久保存於「喝水紀錄」。</div>`;
      btnWrap.innerHTML = `
        <div class="quick-done-seal" aria-label="今日全部蓋章完成">
          <span class="seal-check-icon">💧✓</span>
          <span class="seal-main-label">全部達標</span>
        </div>
      `;
      return;
    }

    dock.classList.remove("is-all-done");
    const idx = slots.findIndex((s) => s.id === nextSlot.id);
    const stepNo = String(idx + 1).padStart(2, "0");
    const phase = t.active_mode === "weekday" ? "continuous" : nextSlot.phase || "during_work";
    const pMeta = PHASE_META[phase] || PHASE_META.during_work;
    const isArmed = state.armedStampSlotId === nextSlot.id;
    const hasCarried = (nextSlot.carried_ml || 0) > 0;
    const bfDeducted = Number(nextSlot.backfill_deducted_ml) || 0;

    const tagBits = [`<span class="cute-phase-pill ${phase}">${pMeta.short}</span>`];
    if (hasCarried) tagBits.push(`<span class="cute-phase-pill double">💧 均分 +${nextSlot.carried_ml}ml</span>`);
    if (bfDeducted > 0) tagBits.push(`<span class="cute-phase-pill continuous">已扣補記 -${bfDeducted}ml</span>`);

    metaEl.innerHTML = `
      <div class="quick-cup-row">
        <span class="quick-cup-step">第 ${stepNo} 杯</span>
        <strong class="quick-cup-time">${escapeHtml(nextSlot.time_str)}</strong>
        <strong class="quick-cup-ml">${nextSlot.effective_ml === 0 && bfDeducted > 0 ? "0ml 達標" : `${formatNumber(nextSlot.effective_ml)} ml`}</strong>
      </div>
      <div class="quick-cup-tags">
        ${tagBits.join("")}
        <span class="quick-cup-label">${escapeHtml(nextSlot.label || "定時喝水")}</span>
      </div>
    `;

    if (deferBtn) {
      deferBtn.classList.remove("hidden");
      deferBtn.dataset.slotId = String(nextSlot.id);
    }

    btnWrap.innerHTML = `
      <button type="button" class="stamp-circle-btn quick-stamp-circle ${isArmed ? "confirm-armed" : ""}" data-action="stamp" data-slot-id="${nextSlot.id}" aria-label="連按兩次立即蓋章喝水">
        ${
          isArmed
            ? `<span class="stamp-armed-icon">👆</span>
               <span class="stamp-btn-text">再按一次</span>
               <span class="stamp-btn-pts">確認蓋章</span>`
            : `${getKawaiiDropSvg(false)}
               <span class="stamp-btn-text">立即蓋章</span>
               <span class="stamp-btn-pts">連按2次 · +1點</span>`
        }
      </button>
    `;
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
    const hasCarried = (upcoming.carried_ml || 0) > 0;
    bar.classList.toggle("is-double", hasCarried);

    if (diff < 0) {
      txt.textContent = hasCarried
        ? `💧 待補水時段 ${upcoming.time_str}（${upcoming.effective_ml} ml，含均分 +${upcoming.carried_ml} ml）尚未蓋章！`
        : `💧 時段 ${upcoming.time_str}（${upcoming.effective_ml} ml）已到點，記得喝水蓋章喔！`;
    } else {
      const h = Math.floor(diff / 60);
      const m = diff % 60;
      const countdown = h > 0 ? `${h} 小時 ${m} 分後` : m === 0 ? "就是現在" : `${m} 分鐘後`;
      txt.textContent = hasCarried
        ? `💧 下一次提醒：${upcoming.time_str}（${countdown}）— ${upcoming.effective_ml} ml（含均分 +${upcoming.carried_ml} ml）`
        : `下一次提醒：${upcoming.time_str}（${countdown}）— ${upcoming.label || "定時喝水"} ${upcoming.effective_ml} ml`;
    }
  }

  const PHASE_META = {
    before_work: { short: "🌅 上班前", badge: "🌅 上班前" },
    during_work: { short: "💼 上班中", badge: "💼 上班中" },
    after_work: { short: "🌙 下班後", badge: "🌙 下班後" },
    continuous: { short: "☀️ 休息日", badge: "☀️ 休息日" },
  };

  function getKawaiiDropSvg(isDouble = false) {
    const bodyFill = isDouble ? "#f59e0b" : "#0ea5e9";
    const blushFill = isDouble ? "#fda4af" : "#fda4af";
    return `
      <svg class="cute-kawaii-svg" viewBox="0 0 48 48" aria-hidden="true">
        <path d="M24 4 C24 4 9 20 9 31 C9 39.5 15.7 45 24 45 C32.3 45 39 39.5 39 31 C39 20 24 4 24 4 Z" fill="${bodyFill}"/>
        <ellipse cx="18" cy="20" rx="2.6" ry="5" transform="rotate(-20 18 20)" fill="rgba(255,255,255,0.48)"/>
        <circle cx="18.5" cy="30" r="2.2" fill="#0f172a"/>
        <circle cx="29.5" cy="30" r="2.2" fill="#0f172a"/>
        <circle cx="19.2" cy="29.3" r="0.75" fill="#ffffff"/>
        <circle cx="30.2" cy="29.3" r="0.75" fill="#ffffff"/>
        <ellipse cx="14.5" cy="33" rx="2.6" ry="1.5" fill="${blushFill}" opacity="0.85"/>
        <ellipse cx="33.5" cy="33" rx="2.6" ry="1.5" fill="${blushFill}" opacity="0.85"/>
        <path d="M20.5 34 Q24 37.2 27.5 34" fill="none" stroke="#0f172a" stroke-width="2" stroke-linecap="round"/>
      </svg>
    `;
  }

  function renderStampGrid() {
    const t = state.today;
    const grid = $("#stampCardGrid");
    const countPill = $("#bookletStampCount");
    const serialEl = $("#bookletSerialNo");
    if (!t) return;

    if (serialEl) {
      serialEl.textContent = `NO. ${t.date_str || getLocalDateStr(0)}`;
    }
    const totalCount = (t.slots || []).filter((s) => !s.is_blocked).length;
    const stampedCount = (t.slots || []).filter((s) => s.stamped).length;
    if (countPill) {
      countPill.textContent = `已蓋 ${stampedCount} / ${totalCount} 格`;
    }

    if (t.active_mode === "off") {
      grid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;">今日尚未開啟提醒，可在上方切換為「上班日」或「休息日」。</div>`;
      return;
    }

    if (!t.slots || t.slots.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;">尚未設定排程時段，請前往「提醒排程」設定三大飲水時段。</div>`;
      return;
    }

    grid.innerHTML = t.slots
      .map((slot, idx) => {
        const phase = t.active_mode === "weekday" ? "continuous" : slot.phase || "during_work";
        const pMeta = PHASE_META[phase] || PHASE_META.during_work;
        const isLast = idx === t.slots.length - 1;
        const isArmed = state.armedStampSlotId === slot.id;
        const hasCarried = (slot.carried_ml || 0) > 0;
        const cls = [
          "cute-stamp-node",
          `phase-${phase}`,
          slot.stamped ? "is-stamped" : "",
          !slot.stamped && hasCarried ? "is-double" : "",
          slot.is_blocked ? "is-blocked" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const phasePillHtml = hasCarried && !slot.stamped
          ? `<span class="cute-phase-pill double">💧 均分 +${slot.carried_ml}ml</span>`
          : `<span class="cute-phase-pill ${phase}">${pMeta.short}</span>`;

        let bodyHtml = "";
        if (slot.is_blocked) {
          const distCount = Number(slot.redistributed_count) || 0;
          const distText =
            distCount > 0
              ? `原 ${slot.base_ml}ml 已平均分配至剩餘 ${distCount} 次`
              : `原 ${slot.base_ml}ml 已平均分配至今日剩餘次數`;
          bodyHtml = `
            <div class="cute-time-ml">
              <span class="cute-time">${escapeHtml(slot.time_str)}</span>
              <span class="cute-ml">均分</span>
            </div>
            <div class="cute-slot-sub">${distText}</div>
            <div class="stamp-actions">
              ${
                slot.is_temp_deferred
                  ? `<button class="btn btn-outline btn-sm" data-action="undefer" data-slot-id="${slot.id}">↩ 恢復</button>`
                  : `<span class="cute-slot-sub">（固定受限）</span>`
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
              <span class="stamp-fx-particle p3">💖</span>
              <span class="stamp-fx-particle p4">✨</span>
              <span class="stamp-fx-particle p5">+${lg.points}點</span>
              <span class="stamp-fx-particle p6">💧</span>
            `
            : "";
          bodyHtml = `
            <div class="cute-time-ml">
              <span class="cute-time">${escapeHtml(slot.time_str)}</span>
              <span class="cute-ml">${formatNumber(lg.amount_ml)}ml</span>
            </div>
            <div class="stamped-seal-stage">
              ${fxHtml}
              <div class="stamped-ink-seal ${doubleSealCls} ${isJust ? "just-stamped" : ""}">
                <span class="seal-check-icon">${lg.is_double ? "⚡✓" : "💧✓"}</span>
                <span class="seal-main-label">已喝完</span>
                <span class="seal-time-label">${escapeHtml(lg.time_str)}</span>
              </div>
            </div>
          `;
        } else {
          const bfDeducted = Number(slot.backfill_deducted_ml) || 0;
          const extraNotes = [];
          if (hasCarried) extraNotes.push(`含均分 +${slot.carried_ml}ml`);
          if (bfDeducted > 0) extraNotes.push(slot.effective_ml === 0 ? "已由補記扣抵完畢" : `已扣補記 -${bfDeducted}ml`);
          const subSuffix = extraNotes.length ? `（${extraNotes.join(" · ")}）` : "";
          bodyHtml = `
            <div class="cute-time-ml">
              <span class="cute-time">${escapeHtml(slot.time_str)}</span>
              <span class="cute-ml">${slot.effective_ml === 0 && bfDeducted > 0 ? "0ml 達標" : `${formatNumber(slot.effective_ml)}ml`}</span>
            </div>
            <div class="cute-slot-sub">${escapeHtml(slot.label || "定時喝水")}${subSuffix}</div>
            ${isLast ? `<span class="cute-goal-flag">🏁 22:00前達標</span>` : ""}
            <div class="stamp-actions">
              <div class="stamp-circle-wrap">
                <button type="button" class="stamp-circle-btn ${isArmed ? "confirm-armed" : ""}" data-action="stamp" data-slot-id="${slot.id}" aria-label="連按兩次蓋章喝水">
                  ${
                    isArmed
                      ? `<span class="stamp-armed-icon">👆</span>
                         <span class="stamp-btn-text">再按一次</span>
                         <span class="stamp-btn-pts">確認蓋章</span>`
                      : `${getKawaiiDropSvg(false)}
                         <span class="stamp-btn-text">點我蓋章</span>
                         <span class="stamp-btn-pts">連按2次 · +1點</span>`
                  }
                </button>
              </div>
              <button class="btn-defer-subtle" data-action="defer" data-slot-id="${slot.id}">
                ⏸ 無法喝（均分剩餘）
              </button>
            </div>
          `;
        }

        const stepStr = String(idx + 1).padStart(2, "0");
        return `
          <article class="${cls}">
            ${!isLast ? `<span class="cute-trail-connector ${slot.stamped ? "done" : ""}" aria-hidden="true">➜</span>` : ""}
            <div class="cute-node-head">
              <span class="cute-step-num">${slot.stamped ? "✓" : stepStr}</span>
              ${phasePillHtml}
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
    const out = ordered.map((s) => ({
      ...s,
      effective_ml: s.cannot_drink ? 0 : Number(s.base_ml) || 0,
      carried_ml: 0,
      is_redistributed: false,
      is_double: false,
      multiplier: s.cannot_drink ? 0 : 1,
    }));

    let pendingMl = 0;
    for (let i = 0; i < out.length; i++) {
      if (out[i].cannot_drink) {
        pendingMl += Number(out[i].base_ml) || 0;
        continue;
      }
      if (pendingMl <= 0) continue;
      let remOpen = 0;
      for (let j = i; j < out.length; j++) {
        if (!out[j].cannot_drink) remOpen += 1;
      }
      if (remOpen > 0) {
        const share = Math.floor(pendingMl / remOpen) + (pendingMl % remOpen > 0 ? 1 : 0);
        out[i].carried_ml += share;
        out[i].effective_ml += share;
        out[i].is_redistributed = out[i].carried_ml > 0;
        pendingMl -= share;
      }
    }

    if (pendingMl > 0) {
      const openTargets = out.filter((it) => !it.cannot_drink);
      openTargets.forEach((it, k) => {
        const rem = openTargets.length - k;
        const share = Math.floor(pendingMl / rem) + (pendingMl % rem > 0 ? 1 : 0);
        it.carried_ml += share;
        it.effective_ml += share;
        it.is_redistributed = it.carried_ml > 0;
        pendingMl -= share;
      });
    }
    return out;
  }

  function getDraftPhaseConfigFromUI() {
    if (state.schedEditMode === "weekday") {
      return {
        continuous: true,
        start_time: $("#restStartTime").value || "09:00",
        end_time: $("#restEndTime").value || "22:00",
        amount_ml: parseInt($("#restAmountMl").value, 10) || 350,
      };
    }
    return {
      before_work: {
        enabled: true,
        start_time: $("#phBeforeStart").value || "07:30",
        end_time: $("#phBeforeEnd").value || "09:00",
        interval_min: parseInt($("#phBeforeInterval").value, 10) || 45,
        amount_ml: parseInt($("#phBeforeMl").value, 10) || 400,
      },
      during_work: {
        enabled: true,
        start_time: $("#phDuringStart").value || "09:00",
        end_time: $("#phDuringEnd").value || "18:00",
        interval_min: parseInt($("#phDuringInterval").value, 10) || 90,
        amount_ml: parseInt($("#phDuringMl").value, 10) || 200,
      },
      after_work: {
        enabled: true,
        start_time: $("#phAfterStart").value || "18:00",
        end_time: $("#phAfterEnd").value || "22:00",
        amount_ml: parseInt($("#phAfterMl").value, 10) || 350,
      },
    };
  }

  function updatePhaseLivePreview() {
    const goal = Number(state.settings?.daily_goal_ml || 3000);

    // 休息日：連續不分段即時試算
    if (state.schedEditMode === "weekday") {
      if (!$("#restStartTime")) return;
      const sM = hhmmToMin($("#restStartTime").value || "09:00");
      const eM = Math.max(sM + 60, hhmmToMin($("#restEndTime").value || "22:00"));
      const cup = Math.max(50, parseInt($("#restAmountMl").value, 10) || 350);
      const win = eM - sM;
      let count = Math.max(2, Math.min(14, Math.round(goal / cup)));
      count = Math.min(count, Math.max(2, Math.floor(win / 30) + 1));
      const avgMin = count > 1 ? Math.round(win / (count - 1)) : 0;
      const perMl = Math.max(50, Math.round(goal / count / 10) * 10);

      $("#restPreviewBadge").textContent = `連續 ${count} 次 · 每約 ${avgMin} 分`;
      $("#phaseAutoSummaryText").innerHTML =
        `☀️ <strong>休息日連續不分段預覽（目標 ${formatNumber(goal)} ml）</strong>：從 ${$("#restStartTime").value || "09:00"} 至 ${$("#restEndTime").value || "22:00"} 連續安排 <strong>${count} 格</strong>集點（平均每 ${avgMin} 分鐘喝約 ${perMl} ml，合計 ${formatNumber(goal)} ml）。`;
      return;
    }

    if (!$("#phBeforeStart")) return;
    const cfg = getDraftPhaseConfigFromUI();

    // 1. 上班前
    const bStart = hhmmToMin(cfg.before_work.start_time);
    const bEnd = hhmmToMin(cfg.before_work.end_time);
    const bIv = Math.max(15, cfg.before_work.interval_min);
    let bCount = 0;
    let lastT = -999;
    if (bEnd > bStart) {
      for (let t = bStart; t < bEnd && bCount < 6; t += bIv) {
        bCount++;
        lastT = t;
      }
    }
    const bMl = bCount * cfg.before_work.amount_ml;

    // 2. 上班中
    const dStart = hhmmToMin(cfg.during_work.start_time);
    const dEnd = hhmmToMin(cfg.during_work.end_time);
    const dIv = Math.max(20, cfg.during_work.interval_min);
    let dCount = 0;
    if (dEnd > dStart) {
      const firstD = dStart > lastT ? dStart : Math.min(dEnd - 1, lastT + 20);
      for (let t = firstD; t < dEnd && dCount < 10; t += dIv) dCount++;
    }
    const dMl = dCount * cfg.during_work.amount_ml;

    // 3. 下班後（自動平均剩餘時間與剩餘應喝水量）
    const aStart = hhmmToMin(cfg.after_work.start_time);
    const aEnd = hhmmToMin(cfg.after_work.end_time);
    const remMl = Math.max(0, goal - bMl - dMl);
    const win = Math.max(0, aEnd - aStart);
    let aCount = 0;
    let aAvgMin = 0;
    if (remMl > 0 && win > 0) {
      aCount = Math.max(1, Math.min(8, Math.round(remMl / Math.max(50, cfg.after_work.amount_ml))));
      aCount = Math.min(aCount, Math.max(1, Math.floor(win / 25) + 1));
      aAvgMin = aCount > 1 ? Math.round(win / (aCount - 1)) : 0;
    }

    $("#phasePreviewBefore").textContent = `${bCount} 次 · ${formatNumber(bMl)} ml`;
    $("#phasePreviewDuring").textContent = `${dCount} 次 · ${formatNumber(dMl)} ml`;
    $("#phasePreviewAfter").textContent =
      remMl > 0
        ? `剩餘 ${formatNumber(remMl)} ml · ${aCount} 次`
        : "前兩段已達標 ✓";

    const total = bMl + dMl + remMl;
    const afterDesc =
      remMl > 0 && aCount > 0
        ? `下班後自動補完 <strong>${formatNumber(remMl)} ml</strong>（${aCount} 次${aAvgMin > 0 ? `，平均每 ${aAvgMin} 分鐘` : ""}，${cfg.after_work.end_time} 前喝完）`
        : `前兩段已達每日目標（${formatNumber(bMl + dMl)} ml）`;

    $("#phaseAutoSummaryText").innerHTML =
      `📊 <strong>智慧分配預覽（目標 ${formatNumber(goal)} ml）</strong>：上班前 ${formatNumber(bMl)} ml ＋ 上班中 ${formatNumber(dMl)} ml ＋ ${afterDesc}，共 <strong>${bCount + dCount + aCount} 格</strong>集點（合計 ${formatNumber(total)} ml）。`;
  }

  function loadScheduleEditor(mode) {
    state.schedEditMode = mode;
    $$(".seg-tab").forEach((b) => b.classList.toggle("active", b.dataset.schedMode === mode));
    $("#workdayDoubleHint").classList.toggle("hidden", mode !== "workday");

    const isRest = mode === "weekday";
    $("#workdayPhasePanel")?.classList.toggle("hidden", isRest);
    $("#restdayContinuousPanel")?.classList.toggle("hidden", !isRest);

    const pc = state.settings?.phase_config?.[mode] || {};
    if (isRest) {
      if ($("#restStartTime")) {
        $("#restStartTime").value = pc.start_time || "09:00";
        $("#restEndTime").value = pc.end_time || "22:00";
        $("#restAmountMl").value = pc.amount_ml || 350;
      }
      if ($("#applyPhaseScheduleBtn")) {
        $("#applyPhaseScheduleBtn").textContent = "✨ 套用休息日連續不分段排程";
      }
    } else {
      const bw = pc.before_work || { start_time: "07:30", end_time: "09:00", interval_min: 45, amount_ml: 400 };
      const dw = pc.during_work || { start_time: "09:00", end_time: "18:00", interval_min: 90, amount_ml: 200 };
      const aw = pc.after_work || { start_time: "18:00", end_time: "22:00", amount_ml: 350 };
      if ($("#phBeforeStart")) {
        $("#phBeforeStart").value = bw.start_time;
        $("#phBeforeEnd").value = bw.end_time;
        $("#phBeforeInterval").value = bw.interval_min;
        $("#phBeforeMl").value = bw.amount_ml;
        $("#phDuringStart").value = dw.start_time;
        $("#phDuringEnd").value = dw.end_time;
        $("#phDuringInterval").value = dw.interval_min;
        $("#phDuringMl").value = dw.amount_ml;
        $("#phAfterStart").value = aw.start_time;
        $("#phAfterEnd").value = aw.end_time;
        $("#phAfterMl").value = aw.amount_ml;
      }
      if ($("#applyPhaseScheduleBtn")) {
        $("#applyPhaseScheduleBtn").textContent = "✨ 套用上班日三段並自動平均剩餘時間";
      }
    }
    updatePhaseLivePreview();

    state.editingSlots = (state.schedules[mode] || []).map((sl) => ({
      time_str: sl.time_str,
      base_ml: sl.base_ml,
      label: sl.label,
      phase: isRest ? "continuous" : sl.phase || "during_work",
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
        const ph = s.phase || "during_work";
        const rowCls = ["sched-row", s.cannot_drink ? "is-blocked" : "", (s.carried_ml || 0) > 0 ? "is-double" : ""]
          .filter(Boolean)
          .join(" ");
        let tagHtml = `<span class="sched-preview-tag normal">實喝 ${s.effective_ml} ml</span>`;
        if (s.cannot_drink) {
          tagHtml = `<span class="sched-preview-tag blocked">均分至剩餘次數</span>`;
        } else if ((s.carried_ml || 0) > 0) {
          tagHtml = `<span class="sched-preview-tag double">💧 含均分 +${s.carried_ml}ml：${s.effective_ml} ml</span>`;
        }

        return `
          <div class="${rowCls}" data-edit-idx="${idx}">
            <input type="time" class="sched-input-time" value="${escapeHtml(s.time_str)}" aria-label="提醒時間" />
            <input type="number" class="sched-input-ml" min="50" max="2000" step="10" value="${s.base_ml}" aria-label="基礎水量" />
            <div style="display:flex; gap:6px; min-width:0;">
              ${
                state.schedEditMode === "weekday"
                  ? `<span class="cute-phase-pill continuous" style="align-self:center; flex-shrink:0;">☀️ 連續</span>`
                  : `<select class="sched-phase-select" style="width:112px; flex-shrink:0;" aria-label="所屬時段">
                       <option value="before_work" ${ph === "before_work" ? "selected" : ""}>🌅 上班前</option>
                       <option value="during_work" ${ph === "during_work" ? "selected" : ""}>💼 上班中</option>
                       <option value="after_work" ${ph === "after_work" ? "selected" : ""}>🌙 下班後</option>
                     </select>`
              }
              <input type="text" class="sched-input-label" value="${escapeHtml(s.label)}" placeholder="時段備註" aria-label="時段備註" />
            </div>
            ${tagHtml}
            <div class="sched-row-actions">
              <label class="cannot-toggle" title="開啟後此時段不提醒，該次水量平均分配至剩餘喝水次數">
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

  // ==================== 喝水紀錄與趨勢頁（百分比圓餅圖＋滑動明細） ====================
  function renderTrendPieChart() {
    const h = state.history;
    const stage = $("#trendPieStage");
    if (!h || !stage) return;

    const goalPerDay = h.daily_goal_ml || 3000;
    const trend = h.trend || [];
    const selectedDate = state.selectedHistoryDate;

    let scopeTitle = "";
    let centerSub = "";
    let totalGoal = goalPerDay;
    let stampMl = 0;
    let backfillMl = 0;
    let totalMl = 0;
    let reachedDaysCount = null;
    let rangeDaysCount = 1;

    if (selectedDate) {
      const found = trend.find((d) => d.date_str === selectedDate);
      const dayLogs = (h.logs || []).filter((lg) => lg.date_str === selectedDate);
      stampMl = found?.stamp_ml != null
        ? Number(found.stamp_ml)
        : dayLogs.filter((l) => l.slot_id != null).reduce((s, l) => s + (Number(l.amount_ml) || 0), 0);
      backfillMl = found?.backfill_ml != null
        ? Number(found.backfill_ml)
        : dayLogs.filter((l) => l.slot_id == null).reduce((s, l) => s + (Number(l.amount_ml) || 0), 0);
      totalMl = found ? Number(found.total_ml) : stampMl + backfillMl;
      totalGoal = goalPerDay;
      scopeTitle = `${selectedDate} 單日喝水達成比例`;
      centerSub = `${selectedDate.slice(5).replace("-", "/")} 達成率`;
    } else if (state.pieRange === "7d" || state.pieRange === "14d") {
      const slice = state.pieRange === "7d" ? trend.slice(-7) : trend;
      rangeDaysCount = slice.length || (state.pieRange === "7d" ? 7 : 14);
      totalGoal = goalPerDay * rangeDaysCount;
      stampMl = slice.reduce((s, d) => s + (Number(d.stamp_ml) || 0), 0);
      backfillMl = slice.reduce((s, d) => s + (Number(d.backfill_ml) || 0), 0);
      totalMl = slice.reduce((s, d) => s + (Number(d.total_ml) || 0), 0);
      reachedDaysCount = slice.filter((d) => d.reached).length;
      scopeTitle = `近 ${rangeDaysCount} 天累計喝水達成比例（達標 ${reachedDaysCount} / ${rangeDaysCount} 天）`;
      centerSub = `近 ${rangeDaysCount} 天達成率`;
    } else {
      const todayDs = getLocalDateStr(0);
      const todayItem = trend.find((d) => d.date_str === todayDs) || trend[trend.length - 1];
      stampMl = Number(todayItem?.stamp_ml) || 0;
      backfillMl = Number(todayItem?.backfill_ml) || 0;
      totalMl = Number(todayItem?.total_ml) || 0;
      totalGoal = goalPerDay;
      scopeTitle = `今日（${todayDs}）喝水達成比例`;
      centerSub = "今日達成率";
    }

    const remainingMl = Math.max(0, totalGoal - totalMl);
    const overMl = Math.max(0, totalMl - totalGoal);
    const totalPct = totalGoal > 0 ? Math.round((totalMl / totalGoal) * 100) : 0;

    // 圓餅各分區佔目標百分比（總圓周以 100% 為上限呈現）
    const denom = Math.max(totalGoal, totalMl, 1);
    const stampShare = totalMl >= totalGoal ? stampMl / denom : stampMl / Math.max(totalGoal, 1);
    const backfillShare = totalMl >= totalGoal ? backfillMl / denom : backfillMl / Math.max(totalGoal, 1);
    const remainShare = totalMl >= totalGoal ? 0 : remainingMl / Math.max(totalGoal, 1);

    const stampPctLabel = totalGoal > 0 ? Math.round((stampMl / totalGoal) * 100) : 0;
    const backfillPctLabel = totalGoal > 0 ? Math.round((backfillMl / totalGoal) * 100) : 0;
    const remainPctLabel = totalGoal > 0 ? Math.max(0, 100 - Math.min(100, totalPct)) : 0;

    const r = 64;
    const circ = 2 * Math.PI * r;
    const stampLen = Math.max(0, Math.min(circ, stampShare * circ));
    const backfillLen = Math.max(0, Math.min(circ - stampLen, backfillShare * circ));
    const remainLen = Math.max(0, circ - stampLen - backfillLen);

    $$(".pie-range-btn").forEach((b) => {
      b.classList.toggle("active", !selectedDate && b.dataset.pieRange === state.pieRange);
    });

    stage.innerHTML = `
      <div class="pie-donut-wrap">
        <svg class="pie-donut-svg" viewBox="0 0 168 168" aria-label="喝水百分比圓餅圖">
          <circle cx="84" cy="84" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="22" />
          ${
            stampLen > 0.5
              ? `<circle cx="84" cy="84" r="${r}" fill="none" stroke="#0ea5e9" stroke-width="22"
                   stroke-dasharray="${stampLen.toFixed(2)} ${(circ - stampLen).toFixed(2)}"
                   stroke-dashoffset="0" transform="rotate(-90 84 84)" />`
              : ""
          }
          ${
            backfillLen > 0.5
              ? `<circle cx="84" cy="84" r="${r}" fill="none" stroke="#10b981" stroke-width="22"
                   stroke-dasharray="${backfillLen.toFixed(2)} ${(circ - backfillLen).toFixed(2)}"
                   stroke-dashoffset="${(-stampLen).toFixed(2)}" transform="rotate(-90 84 84)" />`
              : ""
          }
          ${
            remainLen > 0.5 && totalMl === 0
              ? `<circle cx="84" cy="84" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="22" />`
              : ""
          }
        </svg>
        <div class="pie-donut-center">
          <div class="pie-center-pct ${totalPct >= 100 ? "is-reached" : ""}">${totalPct}%</div>
          <div class="pie-center-sub">${escapeHtml(centerSub)}</div>
        </div>
      </div>

      <div class="pie-legend-panel">
        <div class="pie-scope-title">${escapeHtml(scopeTitle)}</div>
        <div class="pie-scope-sub">
          已喝 <strong>${formatNumber(totalMl)} ml</strong> ／ 目標 ${formatNumber(totalGoal)} ml
          ${
            remainingMl > 0
              ? `· <span class="pie-rem-highlight">剩餘 ${formatNumber(remainingMl)} ml</span>`
              : `· <span class="pie-ok-highlight">🎉 已達標${overMl > 0 ? `（超標 +${formatNumber(overMl)} ml）` : ""}</span>`
          }
        </div>

        <div class="pie-legend-list">
          <div class="pie-legend-row">
            <span class="pie-swatch swatch-stamp"></span>
            <span class="pie-row-name">💧 集點蓋章喝水</span>
            <strong class="pie-row-pct accent-sky">${stampPctLabel}%</strong>
            <span class="pie-row-ml">${formatNumber(stampMl)} ml</span>
          </div>
          <div class="pie-legend-row">
            <span class="pie-swatch swatch-backfill"></span>
            <span class="pie-row-name">📝 補記先前喝水</span>
            <strong class="pie-row-pct accent-emerald">${backfillPctLabel}%</strong>
            <span class="pie-row-ml">${formatNumber(backfillMl)} ml</span>
          </div>
          <div class="pie-legend-row">
            <span class="pie-swatch swatch-remain"></span>
            <span class="pie-row-name">🫧 剩餘應喝水量</span>
            <strong class="pie-row-pct">${remainPctLabel}%</strong>
            <span class="pie-row-ml">${remainingMl > 0 ? `${formatNumber(remainingMl)} ml` : "0 ml（達標）"}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderHistory() {
    const h = state.history;
    if (!h) return;

    $("#histTotalPoints").textContent = `${formatNumber(h.summary.total_points)} 點`;
    $("#histTotalLiters").textContent = `${(h.summary.total_ml / 1000).toFixed(2)} L`;
    $("#histReachedDays").textContent = `${h.summary.reached_days} 天`;
    $("#histAvg7Pct").textContent = `${h.summary.avg_7d_pct}%`;

    renderTrendPieChart();

    // 渲染近 14 天每日百分比小圓餅（水平滑動列）
    const trendEl = $("#trendChart");
    const miniR = 17;
    const miniCirc = 2 * Math.PI * miniR;
    trendEl.innerHTML = h.trend
      .map((d) => {
        const clampedPct = Math.max(0, Math.min(100, Number(d.pct) || 0));
        const fillLen = (clampedPct / 100) * miniCirc;
        const strokeColor = d.reached ? "#10b981" : clampedPct > 0 ? "#0ea5e9" : "#cbd5e1";
        const sel = state.selectedHistoryDate === d.date_str ? "selected" : "";
        return `
          <button type="button" class="mini-pie-item ${d.reached ? "reached" : ""} ${sel}" data-trend-date="${d.date_str}" title="${d.date_str}：${formatNumber(d.total_ml)} ml (${d.pct}%)">
            <div class="mini-pie-ring-wrap">
              <svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true">
                <circle cx="22" cy="22" r="${miniR}" fill="none" stroke="#e2e8f0" stroke-width="5.5" />
                ${
                  fillLen > 0.2
                    ? `<circle cx="22" cy="22" r="${miniR}" fill="none" stroke="${strokeColor}" stroke-width="5.5"
                         stroke-linecap="round"
                         stroke-dasharray="${fillLen.toFixed(2)} ${(miniCirc - fillLen).toFixed(2)}"
                         transform="rotate(-90 22 22)" />`
                    : ""
                }
              </svg>
              <span class="mini-pie-pct">${d.pct > 999 ? "999" : d.pct}%</span>
            </div>
            <div class="mini-pie-date">${d.label}<span>(${d.weekday})</span></div>
          </button>
        `;
      })
      .join("");

    // 自動捲動至最右側（優先顯示最新 7 天與今日）
    requestAnimationFrame(() => {
      if (trendEl.scrollWidth > trendEl.clientWidth && !state.selectedHistoryDate) {
        trendEl.scrollLeft = trendEl.scrollWidth;
      }
    });

    $("#clearDateFilterBtn").classList.toggle("hidden", !state.selectedHistoryDate);
    renderHistoryTimeline();
  }

  function updateTimelineSwipeCounter() {
    const container = $("#historyTimeline");
    const counter = $("#timelineSwipeCounter");
    const cards = container ? container.querySelectorAll(".history-day-group") : [];
    if (!counter || cards.length === 0) return;
    if (cards.length === 1) {
      counter.textContent = "1 / 1";
      return;
    }
    const firstWidth = cards[0].getBoundingClientRect().width + 14;
    const idx = Math.min(cards.length, Math.max(1, Math.round(container.scrollLeft / Math.max(firstWidth, 1)) + 1));
    counter.textContent = `${idx} / ${cards.length}`;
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
      : `喝水明細（共 ${filtered.length} 筆）`;

    const container = $("#historyTimeline");
    const swipeBar = $("#timelineSwipeBar");
    if (filtered.length === 0) {
      if (swipeBar) swipeBar.classList.add("hidden");
      container.classList.remove("is-single");
      container.innerHTML = `<div class="empty-state" style="width:100%;">目前尚無符合條件的喝水紀錄。您可以點擊左上角「<strong>＋ 補記先前喝水</strong>」登錄過往的喝水資訊！</div>`;
      return;
    }

    // 依日期分組
    const groups = new Map();
    for (const lg of filtered) {
      if (!groups.has(lg.date_str)) groups.set(lg.date_str, []);
      groups.get(lg.date_str).push(lg);
    }

    const entries = Array.from(groups.entries());
    const goal = h.daily_goal_ml || 3000;
    const sourceLabel = { stamp: "集點蓋章", backfill: "補記先前", extra: "補記喝水" };

    container.classList.toggle("is-single", entries.length === 1);
    if (swipeBar) {
      swipeBar.classList.remove("hidden");
      $("#timelineSwipeHint").textContent =
        entries.length > 1
          ? `👈 左右滑動切換日期（共 ${entries.length} 天）`
          : `↕️ 上下滑動檢視當日共 ${filtered.length} 筆喝水明細`;
      const navEl = swipeBar.querySelector(".timeline-swipe-nav");
      if (navEl) navEl.classList.toggle("hidden", entries.length <= 1);
      $("#timelinePrevBtn").disabled = entries.length <= 1;
      $("#timelineNextBtn").disabled = entries.length <= 1;
    }

    container.innerHTML = entries
      .map(([dateStr, items]) => {
        const dayMl = items.reduce((sum, x) => sum + Number(x.amount_ml), 0);
        const dayPts = items.reduce((sum, x) => sum + Number(x.points), 0);
        const remMl = Math.max(0, goal - dayMl);
        const pct = Math.round((dayMl / goal) * 100);
        const rowsHtml = items
          .map((lg) => {
            const src = lg.source || "stamp";
            return `
              <div class="history-log-item">
                <div class="log-row-top">
                  <div class="log-row-top-left">
                    <span class="log-time-chip">${escapeHtml(lg.time_str)}</span>
                    <span class="mini-tag ${src}">${sourceLabel[src] || src}</span>
                    ${lg.is_double ? `<span class="mini-tag double">💧 均分補水</span>` : ""}
                  </div>
                  <div class="log-row-top-right">
                    <span class="log-ml">${formatNumber(lg.amount_ml)} ml</span>
                    ${Number(lg.points) > 0 ? `<span class="log-pts">+${lg.points} 點</span>` : ""}
                  </div>
                </div>
                <div class="log-row-bottom">
                  <div class="log-note">${escapeHtml(lg.note || "喝水紀錄")}</div>
                  <div class="log-actions">
                    <button type="button" class="btn-log-action" data-edit-log="${lg.id}" title="編輯紀錄" aria-label="編輯紀錄">✏️</button>
                    <button type="button" class="btn-log-action is-del" data-del-log="${lg.id}" title="刪除紀錄" aria-label="刪除紀錄">🗑</button>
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
                <span class="accent-sky">已喝 ${formatNumber(dayMl)} ml（${pct}%）</span>
                <span class="${remMl === 0 ? "accent-emerald" : "accent-amber"}">${remMl === 0 ? "🎉 已達標" : `剩餘 ${formatNumber(remMl)} ml`}</span>
                <span class="accent-emerald">${dayPts} 點</span>
              </div>
            </div>
            <div class="history-day-scroll">
              ${rowsHtml}
            </div>
          </div>
        `;
      })
      .join("");

    container.scrollLeft = 0;
    updateTimelineSwipeCounter();
  }

  // ==================== 設定頁渲染 ====================
  function renderSettings() {
    const s = state.settings;
    if (!s) return;

    $("#ntfyEnabledToggle").checked = !!s.ntfy_enabled;
    $("#ntfyTopicInput").value = s.ntfy_topic || "";
    $("#ntfyServerInput").value = s.ntfy_server || getDefaultNtfyServer();
    $("#ntfyTokenInput").value = s.ntfy_token || "";
    updateNtfyBadge();
    renderNtfyNextScheduledBanner();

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

  const DEFAULT_STATIC_NTFY_SERVER = "https://water-drop-ntfy-relay.iamlee1021.workers.dev";

  function getDefaultNtfyServer() {
    return state.backendMode === "static" ? DEFAULT_STATIC_NTFY_SERVER : "https://ntfy.sh";
  }

  function sanitizeNtfyTopicClient(rawTopic) {
    let t = String(rawTopic || "").trim();
    t = t.replace(/^https?:\/\/[^/]+\//i, "").replace(/^\/+|\/+$/g, "");
    return t.replace(/\s+/g, "-");
  }

  function normalizeNtfyServerClient(rawUrl) {
    const fallback = getDefaultNtfyServer();
    let u = String(rawUrl || fallback).trim().replace(/\/+$/, "");
    if (!u) u = fallback;
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    return u;
  }

  function getDraftNtfyConfig() {
    const s = state.settings || {};
    const fallback = getDefaultNtfyServer();
    return {
      enabled: $("#ntfyEnabledToggle") ? $("#ntfyEnabledToggle").checked : !!s.ntfy_enabled,
      server_url: normalizeNtfyServerClient($("#ntfyServerInput")?.value || s.ntfy_server || fallback),
      topic: sanitizeNtfyTopicClient($("#ntfyTopicInput")?.value || s.ntfy_topic || ""),
      token: ($("#ntfyTokenInput")?.value ?? s.ntfy_token ?? "").trim(),
    };
  }

  function isPublicNtfyStaticMode(serverUrl) {
    const u = normalizeNtfyServerClient(serverUrl);
    return state.backendMode === "static" && /^https?:\/\/(www\.)?ntfy\.sh$/i.test(u);
  }

  function buildNtfyOfficialGetUrl({ server_url, topic, title, message, priority = 3, tags = ["droplet"], delay = null, click_url = null }) {
    const base = normalizeNtfyServerClient(server_url);
    const cleanTopic = sanitizeNtfyTopicClient(topic);
    const params = new URLSearchParams();
    params.set("message", String(message || "該喝水囉！記得打開水滴集點卡蓋章集點。"));
    if (title) params.set("title", String(title));
    if (priority) params.set("priority", String(priority));
    if (Array.isArray(tags) && tags.length) params.set("tags", tags.join(","));
    if (delay) params.set("delay", String(delay));
    if (click_url) params.set("click", String(click_url));
    return `${base}/${encodeURIComponent(cleanTopic)}/publish?${params.toString()}`;
  }

  const CLOUDFLARE_WORKER_SNIPPET = `export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const body = await request.text();
    const res = await fetch("https://ntfy.sh", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body,
    });
    return new Response(await res.text(), { status: res.status, headers: { ...cors, "Content-Type": "application/json" } });
  },
};`;

  function showPublicNtfyStaticGuide(actionLabel = "推播通知") {
    const cfg = getDraftNtfyConfig();
    if (!cfg.topic) {
      showToast("請先填入或點擊「🎲 隨機產生」建立 ntfy 專屬頻道名稱！", "warn");
      return;
    }
    if ($("#ntfyTopicInput") && $("#ntfyTopicInput").value.trim() !== cfg.topic) {
      $("#ntfyTopicInput").value = cfg.topic;
    }
    const statusBox = $("#ntfySyncStatus");
    if (statusBox) {
      statusBox.classList.remove("hidden");
      statusBox.innerHTML = `
        <div class="ntfy-guide-result">
          <strong>⚠️ ntfy.sh 公開主機已封鎖來自 GitHub Pages 的直接推播（錯誤碼 40399）</strong>
          <p>您的頻道 <code>${escapeHtml(cfg.topic)}</code> 設定正確，但 <code>ntfy.sh</code> 防火牆會阻擋所有 <code>github.io</code> 網站發起的「${escapeHtml(actionLabel)}」。請擇一使用以下 100% 可用方式：</p>
          <div class="ntfy-guide-actions">
            <button type="button" id="copyCfWorkerBtn" class="btn btn-primary btn-sm">📋 複製免費 Cloudflare Worker 轉發碼</button>
            <button type="button" id="fallbackLocalNotifBtn" class="btn btn-soft-primary btn-sm">🔔 立即測試本機通知與音效</button>
            <a class="btn btn-outline btn-sm" href="https://ntfy.sh/app" target="_blank" rel="noopener noreferrer">🌐 開啟 ntfy.sh 網頁版</a>
          </div>
          <p class="ntfy-guide-sub">💡 <strong>推薦永久解法：</strong>將 15 行轉發碼免費部署至 Cloudflare Worker，再把 Worker 網址貼入上方「<strong>ntfy 伺服器網址</strong>」欄位儲存，即可在 iPhone 線上版直接一鍵測試與同步未來 3 天鎖屏推播！（或於電腦開啟本機版 <code>start.bat</code> 直連推播）</p>
        </div>
      `;
      const copyBtn = $("#copyCfWorkerBtn");
      if (copyBtn) {
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(CLOUDFLARE_WORKER_SNIPPET);
            showToast("已複製 15 行 Cloudflare Worker 轉發程式碼！部署後貼上網址即可一鍵推播", "success");
          } catch {
            showToast("複製失敗，請改用電腦瀏覽器或請助手協助部署 Worker", "warn");
          }
        });
      }
      const fallbackBtn = $("#fallbackLocalNotifBtn");
      if (fallbackBtn) {
        fallbackBtn.addEventListener("click", () => {
          showReminderBanner({
            title: "💧 水滴集點卡｜本機通知測試成功！",
            desc: "目前裝置的畫面提醒與水滴音效運作正常；搭配 Cloudflare Worker 或本機伺服器即可啟用鎖屏推播！",
            isDouble: false,
          });
        });
      }
    }
    showToast("公開 ntfy.sh 封鎖 github.io 直接推播，已顯示可用解決方式！", "warn");
  }

  async function sendNtfyPush({ title, message, priority = 3, tags = ["droplet"], delay = null, cfgOverride = null }) {
    const cfg = cfgOverride || getDraftNtfyConfig();
    const cleanTopic = sanitizeNtfyTopicClient(cfg.topic);
    if (!cleanTopic) {
      throw new Error("請先填入或點擊「🎲 隨機產生」建立 ntfy 專屬頻道名稱！");
    }
    return api("/api/ntfy/send", {
      method: "POST",
      body: {
        server_url: normalizeNtfyServerClient(cfg.server_url || "https://ntfy.sh"),
        topic: cleanTopic,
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

  let nextNtfyScheduleInFlight = false;

  function renderNtfyNextScheduledBanner() {
    const statusBox = $("#ntfySyncStatus");
    if (!statusBox) return;
    const s = state.settings;
    if (!s?.ntfy_enabled || !s?.ntfy_topic) return;
    try {
      const raw = localStorage.getItem("wdc_ntfy_next_scheduled_info");
      if (!raw) return;
      const info = JSON.parse(raw);
      if (!info || info.topic !== sanitizeNtfyTopicClient(s.ntfy_topic)) return;
      const nowSec = Math.floor(Date.now() / 1000);
      if (info.targetSec && info.targetSec < nowSec - 60) return;
      statusBox.classList.remove("hidden");
      statusBox.textContent = `✅ 自動接力已就緒｜已預約下一筆通知：${info.dateStr} ${info.timeStr}（${formatNumber(info.ml)} ml · ${info.label || "定時喝水"}）`;
    } catch {
      // ignore
    }
  }

  async function scheduleNextSingleNtfy({ silent = true, showSuccessToast = false } = {}) {
    if (nextNtfyScheduleInFlight) return;
    if (!state.authenticated) return;
    const s = state.settings || {};
    const cfg = {
      enabled: !!s.ntfy_enabled,
      server_url: normalizeNtfyServerClient(s.ntfy_server || getDefaultNtfyServer()),
      topic: sanitizeNtfyTopicClient(s.ntfy_topic || ""),
      token: String(s.ntfy_token || "").trim(),
    };
    if (!cfg.enabled || !cfg.topic) return;
    if (isPublicNtfyStaticMode(cfg.server_url)) return;

    nextNtfyScheduleInFlight = true;
    const nowSec = Math.floor(Date.now() / 1000);
    const maxSec = nowSec + 48 * 3600;
    const scheduledKeys = getNtfyScheduledKeySet();

    const findFirstUpcomingForOffset = async (dayOffset) => {
      const dt = new Date();
      dt.setDate(dt.getDate() + dayOffset);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, "0");
      const d = String(dt.getDate()).padStart(2, "0");
      const dateStr = `${y}-${m}-${d}`;
      const dayInfo = dayOffset === 0 ? state.today : await api(`/api/day?date=${encodeURIComponent(dateStr)}`);
      if (!dayInfo || dayInfo.active_mode === "off") return null;
      for (const slot of dayInfo.slots || []) {
        if (slot.stamped || slot.is_blocked) continue;
        const [hh, mm] = String(slot.time_str).split(":").map(Number);
        const targetDate = new Date(y, Number(m) - 1, Number(d), hh, mm, 0);
        const targetSec = Math.floor(targetDate.getTime() / 1000);
        if (targetSec < nowSec + 20 || targetSec > maxSec) continue;
        return { slot, dateStr, targetSec };
      }
      return null;
    };

    try {
      // 只找當下最接近的「下一筆」尚未蓋章且未到點時段（若今日皆已結束，自動接力預約明日第 1 杯）
      const nextItem = (await findFirstUpcomingForOffset(0)) || (await findFirstUpcomingForOffset(1));
      if (!nextItem) return;

      const { slot, dateStr, targetSec } = nextItem;
      const hasCarried = (slot.carried_ml || 0) > 0;
      const dedupKey = `${cfg.topic}|${dateStr}|${slot.time_str}|${slot.effective_ml}|${hasCarried ? 1 : 0}`;

      const infoObj = {
        topic: cfg.topic,
        dateStr,
        timeStr: slot.time_str,
        ml: slot.effective_ml,
        label: slot.label || "定時喝水",
        targetSec,
      };

      if (scheduledKeys.has(dedupKey)) {
        try {
          localStorage.setItem("wdc_ntfy_next_scheduled_info", JSON.stringify(infoObj));
        } catch {
          // ignore
        }
        renderNtfyNextScheduledBanner();
        return;
      }

      const title = hasCarried
        ? `💧 均分補水提醒！請喝 ${slot.effective_ml} ml（含均分 +${slot.carried_ml} ml）`
        : `💧 水滴提醒：喝水 ${slot.effective_ml} ml`;
      const message = hasCarried
        ? `[${dateStr} ${slot.time_str}] ${slot.label || "定時補水"} — 因先前時段（${(slot.carried_from || []).join("、")}）無法喝水，水量已平均分配至剩餘次數，本次目標共 ${slot.effective_ml} ml！喝完蓋章即自動預約下一杯。`
        : `[${dateStr} ${slot.time_str}] ${slot.label || "定時喝水"} — 目標 ${slot.effective_ml} ml，喝完打開水滴集點卡蓋章即自動預約下一杯！`;

      const pushArgs = {
        title,
        message,
        priority: hasCarried ? 4 : 3,
        tags: ["droplet"],
        delay: String(targetSec),
        cfgOverride: cfg,
      };

      try {
        await sendNtfyPush(pushArgs);
      } catch (firstErr) {
        if (firstErr?.status === 429 && !firstErr?.isDailyQuota) {
          await new Promise((r) => setTimeout(r, 1500));
          await sendNtfyPush(pushArgs);
        } else {
          throw firstErr;
        }
      }

      scheduledKeys.add(dedupKey);
      saveNtfyScheduledKeySet(scheduledKeys);
      try {
        localStorage.setItem("wdc_ntfy_next_scheduled_info", JSON.stringify(infoObj));
      } catch {
        // ignore
      }
      renderNtfyNextScheduledBanner();

      if (showSuccessToast) {
        showToast(`⏰ 已自動預約下一筆推播：${dateStr} ${slot.time_str}（${formatNumber(slot.effective_ml)} ml）`, "success");
      }
    } catch (err) {
      if (!silent) {
        const statusBox = $("#ntfySyncStatus");
        if (err?.status === 429 && statusBox) {
          statusBox.classList.remove("hidden");
          statusBox.innerHTML = `
            <div class="ntfy-guide-result">
              <strong>⚠️ 自動預約下一筆暫遇 ntfy 共用 IP 額度上限（HTTP 429）</strong>
              <p>下次開啟 App 或蓋章時會自動重試預約；若想長期穩定接收，可點下方領取免費個人 <code>tk_...</code> 權杖：</p>
              <div class="ntfy-guide-actions">
                <a class="btn btn-primary btn-sm" href="https://ntfy.sh/signup" target="_blank" rel="noopener noreferrer">🔑 免費註冊 ntfy.sh</a>
                <a class="btn btn-outline btn-sm" href="https://ntfy.sh/account" target="_blank" rel="noopener noreferrer">📋 領取 tk_...</a>
              </div>
            </div>
          `;
        } else {
          showToast(`自動預約下一筆失敗：${err.message}`, "warn");
        }
      }
    } finally {
      nextNtfyScheduleInFlight = false;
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

  function openBackfillModal(editLog = null, defaultDate = null) {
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
      setBackfillDate(defaultDate || state.selectedHistoryDate || getLocalDateStr(0));
      setBackfillTime(getNowHHMM());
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
        showToast("🌅 新的一天開始囉！今日集點卡已自動重置", "info");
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

        const hasCarried = (slot.carried_ml || 0) > 0;
        if (hasCarried) {
          showReminderBanner({
            title: `💧 均分補水提醒！目標 ${slot.effective_ml} ml（含均分 +${slot.carried_ml} ml）`,
            desc: `因先前時段（${slot.carried_from.join("、")}）無法喝水，水量已平均分配至剩餘次數！喝完立即蓋章集點。`,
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
          const dedupKey = `${topic}|${todayDate}|${slot.time_str}|${slot.effective_ml}|${hasCarried ? 1 : 0}`;
          const scheduled = getNtfyScheduledKeySet();
          if (!scheduled.has(dedupKey)) {
            scheduled.add(dedupKey);
            saveNtfyScheduledKeySet(scheduled);
            sendNtfyPush({
              title: hasCarried
                ? `💧 均分補水提醒！請喝 ${slot.effective_ml} ml（含均分 +${slot.carried_ml} ml）`
                : `💧 水滴提醒：喝水 ${slot.effective_ml} ml`,
              message: `${slot.time_str} · ${slot.label || "定時喝水"} — 喝完點此回水滴集點卡蓋章！`,
              priority: hasCarried ? 4 : 3,
              tags: ["droplet"],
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

    // 登入／初次設定性別選擇按鈕
    $$(".gender-picker-grid").forEach((grid) => {
      grid.addEventListener("click", (e) => {
        const btn = e.target.closest(".gender-pill-btn");
        if (!btn) return;
        const group = grid.dataset.genderGroup;
        const val = btn.dataset.genderVal || "";
        const curInput = $(group === "setup" ? "#setupGender" : "#loginGender");
        const nextVal = curInput && curInput.value === val ? "" : val;
        setAuthGenderSelection(group, nextVal);
      });
    });

    // 首次設定私人密碼
    $("#setupPasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const display_name = $("#setupDisplayName").value.trim() || "我的私人水滴";
      const gender = $("#setupGender")?.value || "";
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
          body: { display_name, gender, password, remember },
        });
        state.gender = gender;
        showToast("私人密碼建立成功！歡迎使用水滴集點卡", "success");
        await animateAuthExit();
        await loadBootstrapAndShowApp({ withUnlockRipple: true });
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove("hidden");
      }
    });

    // 私人密碼登入
    $("#loginPasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const password = $("#loginPassword").value.trim();
      const gender = $("#loginGender")?.value || "";
      const remember = $("#loginRemember").checked;
      const errBox = $("#loginError");
      errBox.classList.add("hidden");
      try {
        await api("/api/auth/login", { method: "POST", body: { password, gender, remember } });
        if (gender) state.gender = gender;
        showToast("解鎖成功，歡迎回來！", "success");
        await animateAuthExit();
        await loadBootstrapAndShowApp({ withUnlockRipple: true });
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

    // 初次體重與三大時段排程引導
    $("#obWeightKg").addEventListener("input", updateOnboardingGoalPreview);
    $("#onboardingForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const workPhase = {
          before_work: {
            enabled: true,
            start_time: $("#obBeforeStart").value,
            end_time: $("#obBeforeEnd").value,
            interval_min: parseInt($("#obBeforeInterval").value, 10) || 45,
            amount_ml: parseInt($("#obBeforeMl").value, 10) || 400,
          },
          during_work: {
            enabled: true,
            start_time: $("#obDuringStart").value,
            end_time: $("#obDuringEnd").value,
            interval_min: parseInt($("#obDuringInterval").value, 10) || 90,
            amount_ml: parseInt($("#obDuringMl").value, 10) || 200,
          },
          after_work: {
            enabled: true,
            start_time: $("#obAfterStart").value,
            end_time: $("#obAfterEnd").value,
            amount_ml: parseInt($("#obAfterMl").value, 10) || 350,
          },
        };
        await api("/api/onboarding", {
          method: "POST",
          body: {
            weight_kg: parseFloat($("#obWeightKg").value),
            use_weight_formula: true,
            phase_config: { workday: workPhase },
          },
        });
        $("#onboardingModal").classList.add("hidden");
        playWaterDropSound(false);
        showToast("三大時段排程與可愛連續集點卡已建立！", "success");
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
          scheduleNextSingleNtfy({ silent: true });
          showToast(`今日已切換為「${MODE_LABEL[mode]}」模式`, "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    // 集點卡與首屏快速蓋章區共用操作（連續按兩次防誤觸蓋章 / 無法喝均分 / 恢復）
    const clearArmedStamp = () => {
      if (state.armedStampTimer) {
        clearTimeout(state.armedStampTimer);
        state.armedStampTimer = null;
      }
      state.armedStampSlotId = null;
    };

    const handleSlotActionClick = async (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const action = btn.dataset.action;
      const slotId = parseInt(btn.dataset.slotId, 10);
      if (!slotId) return;

      try {
        if (action === "stamp") {
          // 防誤觸：第 1 下進入 2.5 秒亮環確認狀態，第 2 下才真正送出蓋章
          if (state.armedStampSlotId !== slotId) {
            clearArmedStamp();
            state.armedStampSlotId = slotId;
            renderQuickStampDock();
            renderStampGrid();
            state.armedStampTimer = setTimeout(() => {
              if (state.armedStampSlotId === slotId) {
                state.armedStampSlotId = null;
                state.armedStampTimer = null;
                renderQuickStampDock();
                renderStampGrid();
              }
            }, 2500);
            return;
          }

          clearArmedStamp();
          const prevSlots = state.today.slots || [];
          const slotIndex = prevSlots.findIndex((s) => s.id === slotId);
          const slot = prevSlots[slotIndex];
          const isLastCupSlot = slotIndex >= 0 && slotIndex === prevSlots.length - 1;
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

          // 點擊最後一杯（或蓋完今日最後一格）觸發輕盈撒花小動畫！
          const remainingUnstamped = (state.today.slots || []).filter((s) => !s.is_blocked && !s.stamped).length;
          if ((isLastCupSlot || remainingUnstamped === 0) && !res.unlocked_hidden_reward) {
            launchMiniConfetti();
            playMilestoneChime();
          }

          showToast(
            isLastCupSlot || remainingUnstamped === 0
              ? `🎉 太棒了！今日最後一杯喝水完成（${slot?.effective_ml || 0} ml）！`
              : (slot?.carried_ml || 0) > 0
              ? `💧 均分補水完成！已蓋章 +1 點（${slot.effective_ml} ml，含均分 +${slot.carried_ml} ml）`
              : `💧 蓋章成功！已記錄 ${slot?.effective_ml || 0} ml（永久保存）`,
            "success"
          );
          handleUnlockPopups(res, 560);
          scheduleNextSingleNtfy({ silent: true });
        } else if (action === "defer" || action === "undefer") {
          clearArmedStamp();
          const res = await api("/api/day/defer", {
            method: "POST",
            body: { date_str: getLocalDateStr(0), slot_id: slotId, defer: action === "defer" },
          });
          state.today = res.today;
          renderTodayCard();
          scheduleNextSingleNtfy({ silent: true });
          showToast(
            action === "defer"
              ? "💧 已標記無法喝水，本次水量已平均分配至剩餘喝水次數！"
              : "已恢復此時段喝水排程",
            "info"
          );
        }
      } catch (err) {
        clearArmedStamp();
        showToast(err.message, "error");
      }
    };

    $("#stampCardGrid").addEventListener("click", handleSlotActionClick);
    $("#quickStampDock")?.addEventListener("click", handleSlotActionClick);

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
    $("#openBackfillFromCardBtn").addEventListener("click", () => openBackfillModal(null, getLocalDateStr(0)));
    $("#openBackfillBtn").addEventListener("click", () => openBackfillModal(null, state.selectedHistoryDate || getLocalDateStr(0)));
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
        const goalMl = state.history?.daily_goal_ml || state.today?.daily_goal_ml || 3000;
        const daySum = (state.history?.daily_summaries || []).find((x) => x.date_str === payload.date_str);
        const dayTotalMl = daySum ? Number(daySum.total_ml) : payload.amount_ml;
        const dayRemMl = Math.max(0, goalMl - dayTotalMl);
        const remMsg =
          dayRemMl === 0
            ? "該日總喝水量已達標 🎉"
            : `該日剩餘應喝已同步扣除為 ${formatNumber(dayRemMl)} ml`;
        showToast(
          editId
            ? `已更新 ${payload.date_str} 紀錄（${remMsg}）`
            : `已補記 ${payload.date_str} 喝水 ${formatNumber(payload.amount_ml)} ml！${remMsg}`,
          "success"
        );
        if (!editId) {
          handleUnlockPopups(res, 380);
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // 每週提醒日切換（上班日 ↔ 休息日）
    $("#weeklyModesGrid").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-weekday-key]");
      if (!btn) return;
      const key = btn.dataset.weekdayKey;
      const cur = state.settings.weekly_modes[key] || "workday";
      const next = cur === "workday" ? "weekday" : "workday";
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

    // 上班日三段 ＆ 休息日連續即時試算與套用
    [
      "#phBeforeStart",
      "#phBeforeEnd",
      "#phBeforeInterval",
      "#phBeforeMl",
      "#phDuringStart",
      "#phDuringEnd",
      "#phDuringInterval",
      "#phDuringMl",
      "#phAfterStart",
      "#phAfterEnd",
      "#phAfterMl",
      "#restStartTime",
      "#restEndTime",
      "#restAmountMl",
    ].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener("input", updatePhaseLivePreview);
    });

    $("#applyPhaseScheduleBtn").addEventListener("click", async () => {
      try {
        const phaseCfg = getDraftPhaseConfigFromUI();
        const res = await api("/api/schedules/apply-phases", {
          method: "POST",
          body: { mode: state.schedEditMode, phase_config: phaseCfg },
        });
        state.settings = res.settings;
        state.schedules[state.schedEditMode] = res.slots;
        state.today = res.today || (await api(`/api/day?date=${encodeURIComponent(getLocalDateStr(0))}`));
        loadScheduleEditor(state.schedEditMode);
        renderTodayCard();
        scheduleNextSingleNtfy({ silent: true });
        playWaterDropSound(false);
        showToast("✨ 已套用三大時段並自動平均 22:00 前剩餘喝水時間！", "success");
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
      if (e.target.classList.contains("sched-phase-select")) item.phase = e.target.value;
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
        phase: "during_work",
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

    // 圓餅圖統計範圍切換（今日 / 近 7 天 / 近 14 天）
    $$(".pie-range-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.pieRange = btn.dataset.pieRange || "today";
        state.selectedHistoryDate = "";
        $("#historyDateFilter").value = "";
        renderHistory();
      });
    });

    // 近 14 天每日小圓餅點選篩選
    $("#trendChart").addEventListener("click", (e) => {
      const col = e.target.closest("[data-trend-date]");
      if (!col) return;
      const ds = col.dataset.trendDate;
      state.selectedHistoryDate = state.selectedHistoryDate === ds ? "" : ds;
      $("#historyDateFilter").value = state.selectedHistoryDate;
      renderHistory();
    });

    // 喝水明細滑動控制（左右箭頭與捲動進度更新）
    $("#historyTimeline").addEventListener("scroll", updateTimelineSwipeCounter, { passive: true });
    $("#timelinePrevBtn")?.addEventListener("click", () => {
      const el = $("#historyTimeline");
      const card = el?.querySelector(".history-day-group");
      const step = card ? card.getBoundingClientRect().width + 14 : 360;
      el?.scrollBy({ left: -step, behavior: "smooth" });
    });
    $("#timelineNextBtn")?.addEventListener("click", () => {
      const el = $("#historyTimeline");
      const card = el?.querySelector(".history-day-group");
      const step = card ? card.getBoundingClientRect().width + 14 : 360;
      el?.scrollBy({ left: step, behavior: "smooth" });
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
        title: "💧 均分補水測試提醒！（420 ml，含均分 +70 ml）",
        desc: "因為先前時段無法喝水，該次水量已平均分配至剩餘喝水次數，輕鬆補齊今日目標！",
        isDouble: true,
      });
    });

    $("#requestNotifPermBtn").addEventListener("click", async () => {
      if (!("Notification" in window)) {
        showToast("此瀏覽器目前不支援系統通知（iPhone 請先用 Safari 加入主畫面再開啟）", "warn");
        renderIosDiagnostics();
        return;
      }
      // iOS 16.4+ PWA 規定：必須於點擊手勢當下同步呼叫 Notification.requestPermission()（不可先 await）
      let perm;
      try {
        perm = await Notification.requestPermission();
      } catch {
        perm = Notification.permission;
      }
      await registerServiceWorker();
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
        try {
          await Notification.requestPermission();
        } catch {
          // ignore
        }
        await registerServiceWorker();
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
        showToast(cfg.enabled ? "已開啟 ntfy 自動接力推播 📲" : "已關閉 ntfy 手機推播", "info");
        if (cfg.enabled && cfg.topic) {
          scheduleNextSingleNtfy({ silent: false, showSuccessToast: true });
        }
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
            ntfy_server: cfg.server_url || getDefaultNtfyServer(),
            ntfy_topic: cfg.topic,
            ntfy_token: cfg.token,
          },
        });
        state.settings = res.settings;
        $("#ntfyEnabledToggle").checked = true;
        updateNtfyBadge();
        showToast(`ntfy 設定已儲存！（頻道：${cfg.topic}）`, "success");
        scheduleNextSingleNtfy({ silent: false, showSuccessToast: true });
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfyTestNormalBtn").addEventListener("click", async () => {
      const cfg = getDraftNtfyConfig();
      if (isPublicNtfyStaticMode(cfg.server_url)) {
        showPublicNtfyStaticGuide("立即測試推播");
        return;
      }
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
      const cfg = getDraftNtfyConfig();
      if (isPublicNtfyStaticMode(cfg.server_url)) {
        showPublicNtfyStaticGuide("均分補水測試推播");
        return;
      }
      try {
        await sendNtfyPush({
          title: "💧 均分補水 ntfy 測試！（420 ml，含均分 +70 ml）",
          message: "因為先前時段無法喝水，該次水量已平均分配至今日剩餘喝水次數，喝完記得蓋章！",
          priority: 4,
          tags: ["droplet"],
        });
        playWaterDropSound(true);
        showToast("💧 已送出均分補水 ntfy 推播！請查看您的手機", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#ntfyTestDelayedBtn").addEventListener("click", async () => {
      const targetSec = Math.floor(Date.now() / 1000) + 15;
      const cfg = getDraftNtfyConfig();
      if (isPublicNtfyStaticMode(cfg.server_url)) {
        showPublicNtfyStaticGuide("15 秒鎖屏預約推播");
        return;
      }
      try {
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
    const splash = $("#appSplash");
    if (splash) {
      splash.addEventListener("click", () => {
        dismissLaunchSplash({
          immediate: true,
          onReveal: () => {
            if (state.authenticated) triggerAppEntrance();
            else triggerAuthEntrance();
          },
        });
      });
      // 保險計時器：最長 2.6 秒必定收起開機動畫，絕不卡畫面
      setTimeout(() => {
        if (!splashDismissed) dismissLaunchSplash({ immediate: true });
      }, 2600);
    }
    bindEvents();
    registerServiceWorker().then(() => renderIosDiagnostics());
    checkAuthAndBoot();
  });
})();
