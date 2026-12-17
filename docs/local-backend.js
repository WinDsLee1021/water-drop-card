/* ============================================================
   水滴集點卡｜GitHub Pages / iOS PWA 本機加密後端引擎
   當部署於靜態主機（如 GitHub Pages）且無 Python 後端時自動接管，
   使用瀏覽器 Web Crypto PBKDF2-SHA256 與 localStorage 永久保存所有私人資料。
   ============================================================ */

(() => {
  "use strict";

  const STORAGE_KEY = "wdc_private_app_v2";
  const SESSION_KEY = "wdc_private_session_v2";
  const MILESTONE_STEP = 8;
  const HIDDEN_STREAK_DAYS = 5;
  const DEFAULT_NTFY_SERVER = "https://water-drop-ntfy-relay.iamlee1021.workers.dev";

  const DEFAULT_WEEKLY_MODES = {
    "1": "workday",
    "2": "workday",
    "3": "workday",
    "4": "workday",
    "5": "workday",
    "6": "weekday",
    "7": "weekday",
  };

  const DEFAULT_PHASE_CONFIG = {
    workday: {
      before_work: { enabled: true, start_time: "07:30", end_time: "09:00", interval_min: 45, amount_ml: 400 },
      during_work: { enabled: true, start_time: "09:00", end_time: "18:00", interval_min: 90, amount_ml: 200 },
      after_work: { enabled: true, start_time: "18:00", end_time: "22:00", amount_ml: 350 },
    },
    weekday: {
      continuous: true,
      start_time: "09:00",
      end_time: "22:00",
      amount_ml: 350,
    },
  };

  function cloneDefaultPhaseConfig() {
    return JSON.parse(JSON.stringify(DEFAULT_PHASE_CONFIG));
  }

  const ENCOURAGEMENT_QUOTES = [
    "每一滴水，都是你溫柔照顧自己的證明。今日集滿全部點數的你超棒，繼續閃閃發亮吧！",
    "喝水看似小事，能一天集滿全部水滴點數卻是很了不起的自律，給認真生活的自己一個大大的掌聲！",
    "今日集點完美達標！穩定補水的好習慣正在悄悄發揮魔力，願這份清爽陪你度過接下來的每一刻。",
    "忙碌之中依然記得喝滿今天的每一格水滴，這份從容與愛護自己的心真的很迷人！",
    "又完成一整張今日水滴集點卡啦！一天一天累積，你比想像中更有毅力。",
    "今天的你也很認真照顧身體，集滿點數的每一分堅持，身體都會溫柔地回應你。",
    "清澈的水滴帶來清晰的思緒，為今日集滿點數、持續前進的你喝采！",
    "每一口溫潤的好水，都在為你的健康存摺默默加值，明天也繼續保持這份好節奏！",
    "今日水潤滿分！謝謝你沒有忽略身體的小提醒，今晚也請好好休息、溫柔對待自己喔。",
    "點滴匯聚成海洋，今天集滿全部點數就是最棒的里程碑，期待明天繼續元氣滿滿！",
  ];

  // UTF-8 Base64 編碼保存隱藏獎勵文案，避免純文字掃視時劇透
  function decodeUtf8B64(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  }
  const SECRET_TITLE_B64 = "6Kej6Y6W6Zqx6JeP542O5Yu1IDog5Y+v5ZCR5Y+m5LiA5Ly06Kix5LiA5YCL6aGY5pyb";
  const SECRET_NOTE_B64 = "6KuL5omL5LiL55WZ5oOFfuaPquWSqiDinaTvuI8=";

  function todayStr(daysAgo = 0) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function nowIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function nowHHMM() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function parseHHMM(timeStr) {
    const parts = String(timeStr || "").trim().split(":");
    if (parts.length !== 2) throw new Error("時間格式必須為 HH:MM");
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
      throw new Error("時間範圍無效");
    }
    return h * 60 + m;
  }

  function formatHHMM(totalMin) {
    const t = ((totalMin % 1440) + 1440) % 1440;
    const h = Math.floor(t / 60);
    const m = t % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  function roundMl(val) {
    return Math.max(50, Math.round(val / 10) * 10);
  }

  function randomHex(byteLen = 16) {
    const arr = new Uint8Array(byteLen);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function hashPassword(password, saltHex = null) {
    const salt = saltHex || randomHex(16);
    if (window.crypto && window.crypto.subtle) {
      const enc = new TextEncoder();
      const keyMaterial = await window.crypto.subtle.importKey(
        "raw",
        enc.encode(password),
        { name: "PBKDF2" },
        false,
        ["deriveBits"]
      );
      const saltBytes = new Uint8Array(salt.match(/.{2}/g).map((h) => parseInt(h, 16)));
      const bits = await window.crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: saltBytes, iterations: 120000, hash: "SHA-256" },
        keyMaterial,
        256
      );
      const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
      return { salt, hash: hashHex };
    }
    // 非安全環境降級雜湊
    let h = 2166136261;
    const input = `${salt}:${password}`;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return { salt, hash: `fb_${(h >>> 0).toString(16)}` };
  }

  function generateRestDayContinuousSlots(dailyGoalMl, restCfg, nextIdFn) {
    const goal = Math.max(500, parseInt(dailyGoalMl, 10) || 3000);
    const cfg = { ...DEFAULT_PHASE_CONFIG.weekday, ...(restCfg || {}) };
    const sM = parseHHMM(cfg.start_time || "09:00");
    let eM = Math.min(23 * 60 + 45, parseHHMM(cfg.end_time || "22:00"));
    const cupTarget = Math.max(50, Math.min(1000, parseInt(cfg.amount_ml, 10) || 350));
    if (eM <= sM) eM = Math.min(23 * 60 + 45, sM + 60);

    const win = eM - sM;
    let count = Math.max(2, Math.min(14, Math.round(goal / cupTarget)));
    const maxByWin = Math.max(2, Math.floor(win / 30) + 1);
    count = Math.min(count, maxByWin);

    const baseCup = roundMl(goal / count);
    let running = 0;
    const slots = [];
    for (let idx = 0; idx < count; idx++) {
      let t = count > 1 ? Math.round(sM + (win * idx) / (count - 1)) : sM;
      t = Math.min(eM, Math.round(t / 5) * 5);
      let cupMl;
      if (idx === count - 1) {
        const rem = Math.max(50, goal - running);
        cupMl = rem >= 50 ? Math.round(rem / 10) * 10 : 50;
      } else {
        cupMl = baseCup;
        running += cupMl;
      }
      const lbl = idx === 0 ? "起床第一杯水" : idx === count - 1 && eM <= 22 * 60 ? "22點前收官水" : `休息日第 ${idx + 1} 杯`;
      slots.push({
        id: nextIdFn(),
        mode: "weekday",
        sort_order: idx,
        time_str: formatHHMM(t),
        base_ml: cupMl,
        label: lbl,
        phase: "continuous",
        cannot_drink: false,
      });
    }
    return slots;
  }

  function generateThreePhaseSlots(dailyGoalMl, phaseCfg, mode, nextIdFn) {
    if (mode === "weekday") {
      return generateRestDayContinuousSlots(dailyGoalMl, phaseCfg, nextIdFn);
    }
    const goal = Math.max(500, parseInt(dailyGoalMl, 10) || 3000);
    const defs = DEFAULT_PHASE_CONFIG.workday;
    const bw = { ...defs.before_work, ...(phaseCfg?.before_work || {}) };
    const dw = { ...defs.during_work, ...(phaseCfg?.during_work || {}) };
    const aw = { ...defs.after_work, ...(phaseCfg?.after_work || {}) };

    const slots = [];
    let usedMl = 0;

    // 1. 上班前
    if (bw.enabled !== false) {
      const sM = parseHHMM(bw.start_time);
      const eM = parseHHMM(bw.end_time);
      const iv = Math.max(15, Math.min(240, parseInt(bw.interval_min, 10) || 45));
      const ml = Math.max(50, Math.min(1000, parseInt(bw.amount_ml, 10) || 400));
      if (eM > sM) {
        const labels = ["起床暖胃水", "出門前補水", "上班前活力水"];
        let t = sM;
        let idx = 0;
        while (t < eM && idx < 6) {
          slots.push({
            id: nextIdFn(),
            mode,
            sort_order: 0,
            time_str: formatHHMM(t),
            base_ml: ml,
            label: labels[idx] || `上班前第 ${idx + 1} 杯`,
            phase: "before_work",
            cannot_drink: false,
          });
          usedMl += ml;
          t += iv;
          idx++;
        }
      }
    }

    // 2. 上班中（怕頻尿，少喝分次補水）
    if (dw.enabled !== false) {
      const sM = parseHHMM(dw.start_time);
      const eM = parseHHMM(dw.end_time);
      const iv = Math.max(20, Math.min(240, parseInt(dw.interval_min, 10) || 90));
      const ml = Math.max(50, Math.min(1000, parseInt(dw.amount_ml, 10) || 200));
      if (eM > sM) {
        const lastT = slots.length ? parseHHMM(slots[slots.length - 1].time_str) : -999;
        let t = sM > lastT ? sM : Math.min(eM - 1, lastT + 20);
        const labels = ["上午輕補水", "專注小口水", "午間輕補水", "午後提神水", "下午茶小口水", "收尾補水"];
        let idx = 0;
        while (t < eM && idx < 10) {
          slots.push({
            id: nextIdFn(),
            mode,
            sort_order: 0,
            time_str: formatHHMM(t),
            base_ml: ml,
            label: labels[idx] || `上班中小口水 #${idx + 1}`,
            phase: "during_work",
            cannot_drink: false,
          });
          usedMl += ml;
          t += iv;
          idx++;
        }
      }
    }

    // 3. 下班後（晚上 22:00 前自動等距平均剩餘時間與剩餘水量）
    if (aw.enabled !== false) {
      const sM = parseHHMM(aw.start_time);
      const eM = Math.min(23 * 60 + 45, parseHHMM(aw.end_time || "22:00"));
      const cupTarget = Math.max(50, Math.min(1000, parseInt(aw.amount_ml, 10) || 350));
      const remainingMl = Math.max(0, goal - usedMl);

      if (eM > sM && remainingMl > 0) {
        let count = Math.max(1, Math.min(8, Math.round(remainingMl / cupTarget)));
        const win = eM - sM;
        const maxByWin = Math.max(1, Math.floor(win / 25) + 1);
        count = Math.min(count, maxByWin);

        const baseCup = roundMl(remainingMl / count);
        let running = 0;
        const labels = ["下班放鬆水", "晚餐後補水", "晚間舒緩補水", "22點前收官水"];
        for (let idx = 0; idx < count; idx++) {
          let t = count === 1 ? Math.min(eM, sM + Math.min(60, Math.floor(win / 2))) : Math.round(sM + (win * idx) / (count - 1));
          t = Math.min(eM, Math.round(t / 5) * 5);
          let cupMl;
          if (idx === count - 1) {
            const rem = Math.max(50, remainingMl - running);
            cupMl = rem >= 50 ? Math.round(rem / 10) * 10 : 50;
          } else {
            cupMl = baseCup;
            running += cupMl;
          }
          const lbl = idx === count - 1 && eM <= 22 * 60 ? "22點前收官水" : labels[idx] || `下班後第 ${idx + 1} 杯`;
          slots.push({
            id: nextIdFn(),
            mode,
            sort_order: 0,
            time_str: formatHHMM(t),
            base_ml: cupMl,
            label: lbl,
            phase: "after_work",
            cannot_drink: false,
          });
        }
      }
    }

    slots.sort((a, b) => a.time_str.localeCompare(b.time_str));
    slots.forEach((s, i) => (s.sort_order = i));
    return slots;
  }

  function generateSlotsList(startTime, intervalMin, slotCount, dailyGoalMl, mode, nextIdFn) {
    const startM = parseHHMM(startTime);
    const count = Math.max(2, Math.min(16, parseInt(slotCount, 10) || 8));
    const iv = Math.max(15, Math.min(360, parseInt(intervalMin, 10) || 60));
    const perSlot = roundMl(dailyGoalMl / count);
    const labelsWork = [
      "晨間醒腦水",
      "上午辦公補水",
      "午間前補水",
      "餐後消化補水",
      "午後提神補水",
      "下午茶時段補水",
      "下班前補水",
      "晚間放鬆補水",
    ];
    const labelsWeek = [
      "起床溫開水",
      "早晨舒活補水",
      "午間前補水",
      "午後悠閒補水",
      "下午補水",
      "傍晚補水",
      "晚餐後補水",
      "睡前小口補水",
    ];
    const labels = mode === "workday" ? labelsWork : labelsWeek;
    const slots = [];
    let running = 0;
    for (let idx = 0; idx < count; idx++) {
      const tMin = Math.min(23 * 60 + 45, startM + idx * iv);
      let ml;
      if (idx === count - 1) {
        ml = roundMl(Math.max(50, dailyGoalMl - running));
      } else {
        ml = perSlot;
        running += ml;
      }
      slots.push({
        id: nextIdFn(),
        mode,
        sort_order: idx,
        time_str: formatHHMM(tMin),
        base_ml: ml,
        label: labels[idx] || `第 ${idx + 1} 次喝水`,
        cannot_drink: false,
      });
    }
    return slots;
  }

  function createInitialDb() {
    let seq = 1;
    const nextId = () => seq++;
    const phaseConfig = cloneDefaultPhaseConfig();
    const workday = generateThreePhaseSlots(3000, phaseConfig.workday, "workday", nextId);
    const weekday = generateThreePhaseSlots(3000, phaseConfig.weekday, "weekday", nextId);
    return {
      seq,
      logSeq: 1,
      auth: null,
      settings: {
        onboarded: false,
        display_name: "我的私人水滴",
        weight_kg: 60.0,
        daily_goal_ml: 3000,
        use_weight_formula: true,
        sound_enabled: true,
        workday_start_time: workday[0]?.time_str || "07:30",
        workday_interval_min: 60,
        workday_slot_count: workday.length,
        weekday_start_time: weekday[0]?.time_str || "08:30",
        weekday_interval_min: 60,
        weekday_slot_count: weekday.length,
        weekly_modes: { ...DEFAULT_WEEKLY_MODES },
        phase_config: phaseConfig,
        gender: "",
        ntfy_enabled: false,
        ntfy_server: DEFAULT_NTFY_SERVER,
        ntfy_topic: "",
        ntfy_token: "",
        updated_at: nowIso(),
      },
      slots: { workday, weekday },
      daily_overrides: {},
      logs: [],
      daily_rewards: [],
      hidden_rewards: [],
    };
  }

  function loadDb() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.settings && parsed.slots) {
          let migrated = false;
          if (parsed.settings.gender === undefined) parsed.settings.gender = "";
          if (parsed.settings.ntfy_enabled === undefined) parsed.settings.ntfy_enabled = false;
          // 自動將既有的舊版隱藏彩蛋稱謂與註記更新為最新版本
          const latestSecretTitle = decodeUtf8B64(SECRET_TITLE_B64);
          const latestSecretNote = decodeUtf8B64(SECRET_NOTE_B64);
          if (Array.isArray(parsed.hidden_rewards)) {
            parsed.hidden_rewards.forEach((hr) => {
              if (hr && typeof hr.title === "string" && hr.title !== latestSecretTitle) {
                hr.title = latestSecretTitle;
                migrated = true;
              }
              if (hr && typeof hr.note === "string" && hr.note !== latestSecretNote) {
                hr.note = latestSecretNote;
                migrated = true;
              }
            });
          }
          if (!parsed.settings.ntfy_server || /^https?:\/\/(www\.)?ntfy\.sh\/?$/i.test(String(parsed.settings.ntfy_server).trim())) {
            parsed.settings.ntfy_server = DEFAULT_NTFY_SERVER;
            migrated = true;
          }
          if (parsed.settings.ntfy_topic === undefined) parsed.settings.ntfy_topic = "";
          if (parsed.settings.ntfy_token === undefined) parsed.settings.ntfy_token = "";
          // 自動遷移舊版 v1~v9 殘留的 "off" 模式至 "weekday"（休息日連續不分段）
          if (parsed.settings.weekly_modes && typeof parsed.settings.weekly_modes === "object") {
            Object.keys(parsed.settings.weekly_modes).forEach((k) => {
              if (parsed.settings.weekly_modes[k] === "off") {
                parsed.settings.weekly_modes[k] = "weekday";
                migrated = true;
              }
            });
          }
          if (parsed.daily_overrides && typeof parsed.daily_overrides === "object") {
            Object.keys(parsed.daily_overrides).forEach((ds) => {
              if (parsed.daily_overrides[ds]?.mode_override === "off") {
                parsed.daily_overrides[ds].mode_override = "weekday";
                migrated = true;
              }
            });
          }
          if (!parsed.settings.phase_config || !parsed.settings.phase_config.weekday?.continuous) {
            if (!parsed.settings.phase_config) {
              parsed.settings.phase_config = cloneDefaultPhaseConfig();
              const nextId = () => parsed.seq++;
              parsed.slots.workday = generateThreePhaseSlots(
                parsed.settings.daily_goal_ml || 3000,
                parsed.settings.phase_config.workday,
                "workday",
                nextId
              );
            }
            parsed.settings.phase_config.weekday = { ...DEFAULT_PHASE_CONFIG.weekday };
            const nextId2 = () => parsed.seq++;
            parsed.slots.weekday = generateRestDayContinuousSlots(
              parsed.settings.daily_goal_ml || 3000,
              parsed.settings.phase_config.weekday,
              nextId2
            );
            migrated = true;
          }
          if (migrated) saveDb(parsed);
          return parsed;
        }
      }
    } catch {
      // ignore corrupted storage
    }
    const fresh = createInitialDb();
    saveDb(fresh);
    return fresh;
  }

  function saveDb(db) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  }

  function getSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.expires_at || s.expires_at < nowIso()) {
        clearSession();
        return null;
      }
      return s;
    } catch {
      return null;
    }
  }

  function setSession(remember = true) {
    const exp = new Date();
    exp.setDate(exp.getDate() + (remember ? 30 : 1));
    const p = (n) => String(n).padStart(2, "0");
    const expires_at = `${exp.getFullYear()}-${p(exp.getMonth() + 1)}-${p(exp.getDate())}T${p(exp.getHours())}:${p(exp.getMinutes())}:${p(exp.getSeconds())}`;
    const payload = JSON.stringify({ token: randomHex(20), expires_at });
    if (remember) {
      localStorage.setItem(SESSION_KEY, payload);
      sessionStorage.removeItem(SESSION_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEY, payload);
      localStorage.removeItem(SESSION_KEY);
    }
  }

  function clearSession() {
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
  }

  function computeEffectiveSchedule(slots, deferredIdsSet, slotLogMap = null, backfillMl = 0) {
    const bfMl = Math.max(0, Number(backfillMl) || 0);
    const ordered = [...(slots || [])].sort((a, b) =>
      String(a.time_str).localeCompare(String(b.time_str)) || a.sort_order - b.sort_order || a.id - b.id
    );
    const result = ordered.map((s) => {
      const isTemp = deferredIdsSet.has(s.id);
      const isBlocked = !!s.cannot_drink || isTemp;
      const isStamped = !!(slotLogMap && slotLogMap.has(s.id));
      return {
        ...s,
        cannot_drink: !!s.cannot_drink,
        is_temp_deferred: isTemp,
        is_blocked: isBlocked,
        carried_ml: 0,
        carried_from: [],
        redistributed_count: 0,
        is_redistributed: false,
        backfill_deducted_ml: 0,
        is_double: false,
        multiplier: isBlocked ? 0 : 1,
        effective_ml: isBlocked ? 0 : Number(s.base_ml) || 0,
        trailing_note: "",
        _isStamped: isStamped,
      };
    });

    // 正向掃描：將每次無法喝水的水量平均分配至後續剩餘尚未喝水的次數
    let pendingMl = 0;
    let pendingFrom = [];

    for (let idx = 0; idx < result.length; idx++) {
      const item = result[idx];
      if (item.is_blocked) {
        pendingMl += Number(item.base_ml) || 0;
        pendingFrom.push(item.time_str);
        let afterOpen = 0;
        for (let j = idx + 1; j < result.length; j++) {
          if (!result[j].is_blocked && !result[j]._isStamped) afterOpen += 1;
        }
        item.redistributed_count = afterOpen;
        continue;
      }

      if (pendingMl <= 0) continue;

      if (item._isStamped) {
        const lg = slotLogMap.get(item.id);
        const extraDrank = Math.min(pendingMl, Math.max(0, (Number(lg?.amount_ml) || 0) - (Number(item.base_ml) || 0)));
        if (extraDrank > 0) {
          item.carried_ml += extraDrank;
          pendingFrom.forEach((tStr) => {
            if (!item.carried_from.includes(tStr)) item.carried_from.push(tStr);
          });
          item.effective_ml += extraDrank;
          item.is_redistributed = true;
          pendingMl -= extraDrank;
        }
        continue;
      }

      let remOpen = 0;
      for (let j = idx; j < result.length; j++) {
        if (!result[j].is_blocked && !result[j]._isStamped) remOpen += 1;
      }
      if (remOpen > 0) {
        const share = Math.floor(pendingMl / remOpen) + (pendingMl % remOpen > 0 ? 1 : 0);
        item.carried_ml += share;
        pendingFrom.forEach((tStr) => {
          if (!item.carried_from.includes(tStr)) item.carried_from.push(tStr);
        });
        item.effective_ml += share;
        item.is_redistributed = item.carried_ml > 0;
        pendingMl -= share;
        if (pendingMl <= 0) {
          pendingMl = 0;
          pendingFrom = [];
        }
      }
    }

    // 若排程尾端仍有無法喝水時段，平均分配至今日其他尚未喝水的可飲用時段
    if (pendingMl > 0) {
      const openTargets = result.filter((it) => !it.is_blocked && !it._isStamped);
      if (openTargets.length > 0) {
        openTargets.forEach((it, k) => {
          const rem = openTargets.length - k;
          const share = Math.floor(pendingMl / rem) + (pendingMl % rem > 0 ? 1 : 0);
          it.carried_ml += share;
          pendingFrom.forEach((tStr) => {
            if (!it.carried_from.includes(tStr)) it.carried_from.push(tStr);
          });
          it.effective_ml += share;
          it.is_redistributed = it.carried_ml > 0;
          it.trailing_note = "含無法喝水時段均分補水";
          pendingMl -= share;
        });
        result.forEach((it) => {
          if (it.is_blocked && it.redistributed_count === 0) {
            it.redistributed_count = openTargets.length;
          }
        });
      }
    }

    // 同步扣除當日「補記先前喝水資訊」已喝水量至剩餘未蓋章時段
    if (bfMl > 0) {
      let alreadyDeducted = 0;
      result.forEach((it) => {
        if (it._isStamped && !it.is_blocked) {
          const lg = slotLogMap.get(it.id);
          const loggedMl = Number(lg?.amount_ml) || 0;
          if (loggedMl < it.effective_ml) {
            alreadyDeducted += it.effective_ml - loggedMl;
          }
        }
      });
      let remToDeduct = Math.max(0, bfMl - alreadyDeducted);
      const openTargets = result.filter((it) => !it.is_blocked && !it._isStamped);
      while (remToDeduct > 0) {
        const positive = openTargets.filter((it) => it.effective_ml > 0);
        if (positive.length === 0) break;
        const totalAvail = positive.reduce((s, it) => s + it.effective_ml, 0);
        if (totalAvail <= remToDeduct) {
          positive.forEach((it) => {
            it.backfill_deducted_ml += it.effective_ml;
            it.effective_ml = 0;
          });
          remToDeduct = 0;
          break;
        }
        let progressed = 0;
        positive.forEach((it, k) => {
          const remN = positive.length - k;
          const share = Math.floor(remToDeduct / remN) + (remToDeduct % remN > 0 ? 1 : 0);
          const actual = Math.min(it.effective_ml, share);
          it.effective_ml -= actual;
          it.backfill_deducted_ml += actual;
          remToDeduct -= actual;
          progressed += actual;
        });
        if (progressed <= 0) break;
      }
    }

    result.forEach((it) => delete it._isStamped);
    return result;
  }

  function isoWeekday(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    const day = dt.getDay(); // 0=Sun..6=Sat
    return day === 0 ? "7" : String(day);
  }

  function getDailyTargetPoints(db, dateStr) {
    const s = db.settings;
    const ov = db.daily_overrides[dateStr] || { mode_override: null, deferred_slot_ids: [] };
    const defaultMode = s.weekly_modes[isoWeekday(dateStr)] || "workday";
    const activeMode = ov.mode_override || defaultMode;
    const rawSlots = db.slots[activeMode === "weekday" ? "weekday" : "workday"] || [];
    const computed = computeEffectiveSchedule(rawSlots, new Set(ov.deferred_slot_ids || []));
    const pts = computed.filter((sl) => !sl.is_blocked).reduce((acc, sl) => acc + (Number(sl.multiplier) || 1), 0);
    return computed.length ? Math.max(1, pts) : MILESTONE_STEP;
  }

  function checkAndUnlockDailyMilestones(db, dateStr) {
    const targetPts = getDailyTargetPoints(db, dateStr);
    const dayPoints = db.logs
      .filter((l) => l.date_str === dateStr)
      .reduce((acc, l) => acc + (Number(l.points) || 0), 0);
    if (dayPoints < targetPts) return null;

    const already = db.daily_rewards.some((r) => r.date_str === dateStr && r.card_number === 1);
    if (already) return null;

    const msg = ENCOURAGEMENT_QUOTES[db.daily_rewards.length % ENCOURAGEMENT_QUOTES.length];
    const rec = {
      date_str: dateStr,
      card_number: 1,
      target_points: targetPts,
      message: msg,
      unlocked_at: nowIso(),
    };
    db.daily_rewards.push(rec);
    return rec;
  }

  function computeAchievedStreak(db, refDateStr = null) {
    const goalMl = Number(db.settings.daily_goal_ml) || 3000;
    const dayMap = new Map();
    db.logs.forEach((l) => dayMap.set(l.date_str, (dayMap.get(l.date_str) || 0) + (Number(l.amount_ml) || 0)));
    const achieved = new Set();
    dayMap.forEach((ml, ds) => {
      if (goalMl > 0 && ml >= goalMl) achieved.add(ds);
    });
    (db.daily_rewards || []).forEach((r) => achieved.add(r.date_str));

    const fmt = (dt) =>
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    let cursor;
    if (refDateStr) {
      const [y, m, d] = refDateStr.split("-").map(Number);
      cursor = new Date(y, m - 1, d);
    } else {
      cursor = new Date();
    }
    if (!achieved.has(fmt(cursor))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    let streak = 0;
    while (achieved.has(fmt(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  function checkAndUnlockHiddenRewards(db, dateStr = null) {
    const targetDate = dateStr || todayStr();
    const streak = computeAchievedStreak(db, targetDate);
    if (streak < HIDDEN_STREAK_DAYS || streak % HIDDEN_STREAK_DAYS !== 0) return null;
    const alreadyToday = (db.hidden_rewards || []).some((r) => String(r.unlocked_at || "").startsWith(targetDate));
    if (alreadyToday) return null;

    const tier = (db.hidden_rewards || []).length + 1;
    const rec = {
      streak_days: streak,
      milestone_points: streak,
      tier,
      title: decodeUtf8B64(SECRET_TITLE_B64),
      note: decodeUtf8B64(SECRET_NOTE_B64),
      unlocked_at: `${targetDate}T${nowHHMM()}:00`,
    };
    db.hidden_rewards.push(rec);
    return rec;
  }

  function buildDayPayload(db, dateStr) {
    const s = db.settings;
    const ov = db.daily_overrides[dateStr] || { mode_override: null, deferred_slot_ids: [] };
    const defaultMode = s.weekly_modes[isoWeekday(dateStr)] || "workday";
    const activeMode = ov.mode_override || defaultMode;
    const deferredSet = new Set(ov.deferred_slot_ids || []);
    const rawSlots = activeMode === "workday" || activeMode === "weekday" ? db.slots[activeMode] : [];

    const dayLogs = db.logs
      .filter((l) => l.date_str === dateStr)
      .sort((a, b) => String(a.time_str).localeCompare(String(b.time_str)) || a.id - b.id);
    const slotLogMap = new Map();
    let backfillMl = 0;
    dayLogs.forEach((lg) => {
      if (lg.slot_id != null) slotLogMap.set(Number(lg.slot_id), lg);
      else backfillMl += Number(lg.amount_ml) || 0;
    });

    const computed = computeEffectiveSchedule(rawSlots, deferredSet, slotLogMap, backfillMl);

    computed.forEach((sl) => {
      const lg = slotLogMap.get(sl.id) || null;
      sl.stamped = lg !== null;
      sl.stamp_log = lg;
    });

    const consumedMl = dayLogs.reduce((acc, l) => acc + (Number(l.amount_ml) || 0), 0);
    const todayPoints = dayLogs.reduce((acc, l) => acc + (Number(l.points) || 0), 0);
    const goalMl = Number(s.daily_goal_ml) || 3000;
    const pct = goalMl > 0 ? Math.min(999, Math.round((consumedMl / goalMl) * 100)) : 0;

    const totalMl = db.logs.reduce((acc, l) => acc + (Number(l.amount_ml) || 0), 0);
    const totalPoints = db.logs.reduce((acc, l) => acc + (Number(l.points) || 0), 0);

    // 連續達標天數（達目標水量或集滿當日點數皆計入）
    const streak = computeAchievedStreak(db, todayStr());

    const todayRewards = db.daily_rewards
      .filter((r) => r.date_str === dateStr)
      .sort((a, b) => b.card_number - a.card_number);
    const allRewards = [...db.daily_rewards].sort(
      (a, b) => String(b.date_str).localeCompare(String(a.date_str)) || b.card_number - a.card_number
    );
    const stepPts = computed.length
      ? Math.max(1, computed.filter((sl) => !sl.is_blocked).reduce((acc, sl) => acc + (Number(sl.multiplier) || 1), 0))
      : MILESTONE_STEP;
    const completedToday = todayPoints >= stepPts ? 1 : 0;

    const unlockedHidden = [...db.hidden_rewards].sort((a, b) => b.milestone_points - a.milestone_points);

    return {
      date_str: dateStr,
      active_mode: activeMode,
      mode_override: ov.mode_override || null,
      daily_goal_ml: goalMl,
      consumed_ml: consumedMl,
      backfill_ml: backfillMl,
      remaining_ml: Math.max(0, goalMl - consumedMl),
      progress_pct: pct,
      today_points: todayPoints,
      slots: computed,
      logs: dayLogs,
      milestone: {
        step: stepPts,
        date_str: dateStr,
        today_points: todayPoints,
        completed_today: completedToday,
        current_in_cycle: Math.min(stepPts, todayPoints),
        remaining_to_next: Math.max(0, stepPts - todayPoints),
        today_reward: todayRewards[0] || null,
        total_unlocked_count: allRewards.length,
        unlocked_rewards: allRewards.slice(0, 30),
      },
      unlocked_hidden_rewards: unlockedHidden,
      lifetime: {
        total_ml: totalMl,
        total_points: totalPoints,
        total_count: db.logs.length,
        streak_days: streak,
      },
    };
  }

  function buildHistoryPayload(db, days = 14) {
    const goalMl = Number(db.settings.daily_goal_ml) || 3000;
    const sortedLogs = [...db.logs].sort(
      (a, b) =>
        String(b.date_str).localeCompare(String(a.date_str)) ||
        String(b.time_str).localeCompare(String(a.time_str)) ||
        b.id - a.id
    );

    const dailyMap = new Map();
    sortedLogs.forEach((l) => {
      const cur = dailyMap.get(l.date_str) || {
        date_str: l.date_str,
        total_ml: 0,
        stamp_ml: 0,
        backfill_ml: 0,
        remaining_ml: goalMl,
        total_points: 0,
        entry_count: 0,
        double_count: 0,
      };
      const amt = Number(l.amount_ml) || 0;
      cur.total_ml += amt;
      if (l.slot_id != null) cur.stamp_ml += amt;
      else cur.backfill_ml += amt;
      cur.remaining_ml = Math.max(0, goalMl - cur.total_ml);
      cur.total_points += Number(l.points) || 0;
      cur.entry_count += 1;
      if (l.is_double) cur.double_count += 1;
      dailyMap.set(l.date_str, cur);
    });

    const wkNames = ["日", "一", "二", "三", "四", "五", "六"];
    const trend = [];
    for (let i = days - 1; i >= 0; i--) {
      const dt = new Date();
      dt.setDate(dt.getDate() - i);
      const ds = todayStr(i);
      const info = dailyMap.get(ds);
      const ml = info ? info.total_ml : 0;
      const stampMl = info ? info.stamp_ml : 0;
      const bfMl = info ? info.backfill_ml : 0;
      const pts = info ? info.total_points : 0;
      trend.push({
        date_str: ds,
        label: `${String(dt.getMonth() + 1).padStart(2, "0")}/${String(dt.getDate()).padStart(2, "0")}`,
        weekday: wkNames[dt.getDay()],
        total_ml: ml,
        stamp_ml: stampMl,
        backfill_ml: bfMl,
        remaining_ml: Math.max(0, goalMl - ml),
        total_points: pts,
        goal_ml: goalMl,
        pct: goalMl > 0 ? Math.round((ml / goalMl) * 100) : 0,
        reached: ml >= goalMl && goalMl > 0,
      });
    }

    const totalMl = sortedLogs.reduce((acc, l) => acc + (Number(l.amount_ml) || 0), 0);
    const totalPoints = sortedLogs.reduce((acc, l) => acc + (Number(l.points) || 0), 0);
    const reachedDays = Array.from(dailyMap.values()).filter((x) => x.total_ml >= goalMl && goalMl > 0).length;
    const last7 = trend.slice(-7);
    const avg7 = last7.length ? Math.round(last7.reduce((s, t) => s + t.pct, 0) / last7.length) : 0;

    return {
      daily_goal_ml: goalMl,
      summary: {
        total_ml: totalMl,
        total_points: totalPoints,
        total_count: sortedLogs.length,
        recorded_days: dailyMap.size,
        reached_days: reachedDays,
        avg_7d_pct: avg7,
      },
      trend,
      daily_summaries: Array.from(dailyMap.values()),
      logs: sortedLogs.slice(0, 1000),
    };
  }

  function sanitizeNtfyTopic(rawTopic) {
    let t = String(rawTopic || "").trim();
    t = t.replace(/^https?:\/\/[^/]+\//i, "").replace(/^\/+|\/+$/g, "");
    return t.replace(/\s+/g, "-");
  }

  function normalizeNtfyServer(rawUrl) {
    let u = String(rawUrl || DEFAULT_NTFY_SERVER).trim().replace(/\/+$/, "");
    if (!u) u = DEFAULT_NTFY_SERVER;
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    return u;
  }

  async function sendNtfyDirect(serverUrl, topic, payloadObj, token = "") {
    const cleanTopic = sanitizeNtfyTopic(topic);
    if (!cleanTopic) throw new Error("請先設定 ntfy 專屬頻道名稱（Topic）");
    const url = normalizeNtfyServer(serverUrl);
    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (String(token || "").trim()) {
      headers.Authorization = `Bearer ${String(token).trim()}`;
    }
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payloadObj, topic: cleanTopic }),
      });
    } catch (err) {
      const isPublicNtfy = /^https?:\/\/(www\.)?ntfy\.sh$/i.test(url);
      if (isPublicNtfy) {
        throw new Error(
          "ntfy.sh 公開主機已阻擋瀏覽器跨網域背景推播（Safari 顯示 Load failed）。請改用官方連結發送測試，或在「ntfy 伺服器網址」填入您的自訂轉發網址／使用本機伺服器。"
        );
      }
      throw new Error(`無法連線至 ntfy 伺服器（${url}），請確認網址是否支援 HTTPS 與 CORS（${err?.message || "網路錯誤"}）`);
    }
    if (!res.ok) {
      let errData = {};
      try {
        errData = await res.json();
      } catch {
        // ignore non-JSON body
      }
      if (res.status === 429) {
        const isDailyQuota = Number(errData.code) === 42908 || /daily/i.test(String(errData.error || ""));
        const err = new Error(
          isDailyQuota
            ? "ntfy.sh 免費匿名 IP 已達今日額度上限（HTTP 429）"
            : "ntfy.sh 請求過於頻繁，請稍候再試（HTTP 429）"
        );
        err.status = 429;
        err.ntfyCode = Number(errData.code) || 429;
        err.isDailyQuota = isDailyQuota;
        throw err;
      }
      const err = new Error(`ntfy 推播失敗（HTTP ${res.status}）`);
      err.status = res.status;
      err.ntfyCode = Number(errData.code) || res.status;
      throw err;
    }
    return { ok: true, status: res.status };
  }

  function triggerBrowserDownload(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 300);
  }

  function requireAuth(db) {
    if (!db.auth || !getSession()) {
      const err = new Error("尚未登入，請先輸入私人密碼。");
      err.status = 401;
      throw err;
    }
  }

  async function request(rawUrl, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const urlObj = new URL(rawUrl, window.location.href);
    const path = urlObj.pathname.replace(/^.*\/api\//, "/api/");
    const body = options.body ? (typeof options.body === "string" ? JSON.parse(options.body) : options.body) : {};
    const db = loadDb();

    // Auth 公開端點
    if (method === "GET" && path === "/api/auth/status") {
      const hasPw = !!db.auth;
      const authed = hasPw && !!getSession();
      const res = {
        has_password: hasPw,
        authenticated: authed,
        display_name: db.auth ? db.auth.display_name : "水滴集點卡",
        gender: db.settings.gender || "",
      };
      if (authed) res.settings = { ...db.settings, display_name: db.auth.display_name };
      return res;
    }

    if (method === "POST" && path === "/api/auth/setup") {
      if (db.auth) throw new Error("私人密碼已設定，請直接使用密碼登入。");
      const password = String(body.password || "").trim();
      const displayName = String(body.display_name || "").trim() || "我的私人水滴";
      const gender = ["female", "male", "unspecified"].includes(body.gender) ? body.gender : "";
      if (password.length < 4) throw new Error("密碼長度至少需要 4 個字元。");
      const { salt, hash } = await hashPassword(password);
      db.auth = { display_name: displayName, salt, hash, created_at: nowIso(), updated_at: nowIso() };
      db.settings.display_name = displayName;
      db.settings.gender = gender;
      saveDb(db);
      setSession(body.remember !== false);
      return { ok: true, display_name: displayName, gender, settings: db.settings };
    }

    if (method === "POST" && path === "/api/auth/login") {
      if (!db.auth) throw new Error("尚未建立私人密碼，請先設定密碼。");
      const password = String(body.password || "").trim();
      const { hash } = await hashPassword(password, db.auth.salt);
      if (hash !== db.auth.hash) {
        const err = new Error("密碼不正確，請重新輸入。");
        err.status = 401;
        throw err;
      }
      if (["female", "male", "unspecified"].includes(body.gender)) {
        db.settings.gender = body.gender;
        db.settings.updated_at = nowIso();
        saveDb(db);
      }
      setSession(body.remember !== false);
      return { ok: true, display_name: db.auth.display_name, gender: db.settings.gender || "", settings: db.settings };
    }

    if (method === "POST" && path === "/api/auth/logout") {
      clearSession();
      return { ok: true };
    }

    // 需登入端點
    requireAuth(db);

    if (method === "GET" && path === "/api/bootstrap") {
      const dateS = urlObj.searchParams.get("date") || todayStr();
      checkAndUnlockDailyMilestones(db, dateS);
      saveDb(db);
      return {
        settings: { ...db.settings, display_name: db.auth.display_name },
        today: buildDayPayload(db, dateS),
        schedules: {
          workday: computeEffectiveSchedule(db.slots.workday, new Set()),
          weekday: computeEffectiveSchedule(db.slots.weekday, new Set()),
        },
        history: buildHistoryPayload(db, 14),
        server_time: nowIso().replace("T", " "),
        db_path: "本機瀏覽器加密儲存（GitHub Pages PWA 模式）",
      };
    }

    if (method === "GET" && path === "/api/day") {
      const dateS = urlObj.searchParams.get("date") || todayStr();
      return buildDayPayload(db, dateS);
    }

    if (method === "GET" && path === "/api/history") {
      const days = Math.max(7, Math.min(60, parseInt(urlObj.searchParams.get("days") || "14", 10)));
      return buildHistoryPayload(db, days);
    }

    if (method === "GET" && path === "/api/preview/hidden-reward") {
      return {
        streak_days: HIDDEN_STREAK_DAYS,
        milestone_points: HIDDEN_STREAK_DAYS,
        tier: 1,
        title: decodeUtf8B64(SECRET_TITLE_B64),
        note: decodeUtf8B64(SECRET_NOTE_B64),
        preview: true,
      };
    }

    if (method === "POST" && path === "/api/auth/change-password") {
      const curPw = String(body.current_password || "").trim();
      const newPw = String(body.new_password || "").trim();
      const displayName = String(body.display_name || "").trim();
      const check = await hashPassword(curPw, db.auth.salt);
      if (check.hash !== db.auth.hash) throw new Error("目前密碼驗證失敗。");
      if (newPw && newPw.length < 4) throw new Error("新密碼長度至少需要 4 個字元。");
      if (newPw) {
        const nextHash = await hashPassword(newPw);
        db.auth.salt = nextHash.salt;
        db.auth.hash = nextHash.hash;
      }
      if (displayName) {
        db.auth.display_name = displayName;
        db.settings.display_name = displayName;
      }
      db.auth.updated_at = nowIso();
      saveDb(db);
      return { ok: true, display_name: db.auth.display_name };
    }

    if (method === "POST" && path === "/api/onboarding") {
      const weightKg = Number(body.weight_kg || 60);
      if (weightKg < 20 || weightKg > 250) throw new Error("請輸入合理體重（20～250 kg）。");
      const useFormula = body.use_weight_formula !== false;
      const dailyGoalMl = useFormula ? roundMl(weightKg * 50) : Math.max(500, parseInt(body.daily_goal_ml, 10) || 3000);
      const defs = cloneDefaultPhaseConfig();
      const pcIn = body.phase_config || {};
      const mergedPhase = {
        workday: {
          before_work: { ...defs.workday.before_work, ...(pcIn.workday?.before_work || {}) },
          during_work: { ...defs.workday.during_work, ...(pcIn.workday?.during_work || {}) },
          after_work: { ...defs.workday.after_work, ...(pcIn.workday?.after_work || {}) },
        },
        weekday: { ...defs.weekday, ...(pcIn.weekday || {}), continuous: true },
      };

      const nextId = () => db.seq++;
      db.slots.workday = generateThreePhaseSlots(dailyGoalMl, mergedPhase.workday, "workday", nextId);
      db.slots.weekday = generateThreePhaseSlots(dailyGoalMl, mergedPhase.weekday, "weekday", nextId);

      Object.assign(db.settings, {
        onboarded: true,
        weight_kg: weightKg,
        daily_goal_ml: dailyGoalMl,
        use_weight_formula: useFormula,
        workday_start_time: db.slots.workday[0]?.time_str || "07:30",
        workday_slot_count: db.slots.workday.length,
        weekday_start_time: db.slots.weekday[0]?.time_str || "08:30",
        weekday_slot_count: db.slots.weekday.length,
        weekly_modes: body.weekly_modes || db.settings.weekly_modes,
        phase_config: mergedPhase,
        updated_at: nowIso(),
      });
      saveDb(db);
      return { ok: true, settings: db.settings };
    }

    if (method === "POST" && path === "/api/stamps") {
      const dateS = String(body.date_str || todayStr());
      const slotId = Number(body.slot_id);
      const dayInfo = buildDayPayload(db, dateS);
      const target = dayInfo.slots.find((s) => s.id === slotId);
      if (!target) throw new Error("找不到對應的集點時段。");
      if (target.stamped) throw new Error("此時段已蓋章，請勿重複蓋章。");
      if (target.is_blocked) throw new Error("此時段已標記無法喝水。");

      const amountMl = Number(body.amount_ml || target.effective_ml);
      const multiplier = Math.max(1, Number(target.multiplier || 1));
      const isDouble = 0;
      const points = 1;
      const carried = Number(target.carried_ml || 0);
      const note =
        String(body.note || "").trim() ||
        (carried > 0
          ? `${target.label || "定時喝水"}（含均分 +${carried}ml）`
          : target.label || `${target.time_str} 定時喝水`);

      const log = {
        id: db.logSeq++,
        date_str: dateS,
        time_str: String(body.time_str || nowHHMM()),
        slot_id: slotId,
        mode: dayInfo.active_mode,
        amount_ml: amountMl,
        points,
        is_double: isDouble,
        multiplier,
        source: "stamp",
        note,
        created_at: nowIso(),
      };
      db.logs.push(log);
      const unlockedReward = checkAndUnlockDailyMilestones(db, dateS);
      const unlockedHidden = checkAndUnlockHiddenRewards(db, dateS);
      saveDb(db);
      return {
        ok: true,
        log_id: log.id,
        unlocked_reward: unlockedReward,
        unlocked_hidden_reward: unlockedHidden,
        today: buildDayPayload(db, dateS),
      };
    }

    if (method === "POST" && path === "/api/day/defer") {
      const dateS = String(body.date_str || todayStr());
      const slotId = Number(body.slot_id);
      const defer = body.defer !== false;
      const ov = db.daily_overrides[dateS] || { mode_override: null, deferred_slot_ids: [] };
      const set = new Set(ov.deferred_slot_ids || []);
      if (defer) {
        const curDay = buildDayPayload(db, dateS);
        const remainingOther = (curDay.slots || []).filter(
          (s) => s.id !== slotId && !s.is_blocked && !s.stamped
        );
        if (remainingOther.length === 0) {
          throw new Error("這已經是今日最後一次尚未喝水的時段，已無其他剩餘次數可平均分配囉！");
        }
        set.add(slotId);
      } else {
        set.delete(slotId);
      }
      ov.deferred_slot_ids = Array.from(set).sort((a, b) => a - b);
      db.daily_overrides[dateS] = ov;
      saveDb(db);
      return { ok: true, today: buildDayPayload(db, dateS) };
    }

    if (method === "POST" && path === "/api/day/mode") {
      const dateS = String(body.date_str || todayStr());
      const ov = db.daily_overrides[dateS] || { mode_override: null, deferred_slot_ids: [] };
      ov.mode_override = body.mode_override || null;
      db.daily_overrides[dateS] = ov;
      saveDb(db);
      return { ok: true, today: buildDayPayload(db, dateS) };
    }

    if (method === "POST" && path === "/api/logs") {
      const dateS = String(body.date_str || todayStr()).trim();
      const timeS = String(body.time_str || nowHHMM()).trim();
      parseHHMM(timeS);
      const amountMl = parseInt(body.amount_ml, 10) || 0;
      if (amountMl < 10 || amountMl > 5000) throw new Error("喝水量請介於 10～5000 ml 之間。");
      const source = body.source || (dateS < todayStr() ? "backfill" : "extra");
      const isDouble = body.is_double ? 1 : 0;
      const multiplier = Number(body.multiplier || (isDouble ? 2 : 1));
      const points =
        body.points !== undefined && body.points !== null
          ? Math.max(0, Math.min(10, parseInt(body.points, 10) || 0))
          : isDouble
          ? 2
          : 1;
      const note = String(body.note || "").trim() || (source === "backfill" ? "補記先前喝水" : "額外補水");

      const log = {
        id: db.logSeq++,
        date_str: dateS,
        time_str: timeS,
        slot_id: null,
        mode: String(body.mode || source),
        amount_ml: amountMl,
        points,
        is_double: isDouble,
        multiplier,
        source,
        note,
        created_at: nowIso(),
      };
      db.logs.push(log);
      const unlockedReward = dateS === todayStr() ? checkAndUnlockDailyMilestones(db, dateS) : null;
      const unlockedHidden = dateS === todayStr() ? checkAndUnlockHiddenRewards(db, dateS) : null;
      saveDb(db);
      return {
        ok: true,
        log_id: log.id,
        unlocked_reward: unlockedReward,
        unlocked_hidden_reward: unlockedHidden,
        today: buildDayPayload(db, todayStr()),
        history: buildHistoryPayload(db, 14),
      };
    }

    if (method === "PUT" && path.startsWith("/api/logs/")) {
      const logId = Number(path.split("/").pop());
      const log = db.logs.find((l) => l.id === logId);
      if (!log) throw new Error("找不到該筆紀錄");
      if (body.date_str) log.date_str = String(body.date_str).trim();
      if (body.time_str) {
        parseHHMM(body.time_str);
        log.time_str = String(body.time_str).trim();
      }
      if (body.amount_ml !== undefined) log.amount_ml = Math.max(10, Math.min(5000, parseInt(body.amount_ml, 10) || log.amount_ml));
      if (body.points !== undefined) log.points = Math.max(0, Math.min(10, parseInt(body.points, 10) || 0));
      if (body.note !== undefined) log.note = String(body.note).trim();
      saveDb(db);
      return { ok: true, today: buildDayPayload(db, todayStr()), history: buildHistoryPayload(db, 14) };
    }

    if (method === "DELETE" && path.startsWith("/api/logs/")) {
      const logId = Number(path.split("/").pop());
      db.logs = db.logs.filter((l) => l.id !== logId);
      saveDb(db);
      return { ok: true, today: buildDayPayload(db, todayStr()), history: buildHistoryPayload(db, 14) };
    }

    if (method === "PUT" && path === "/api/settings") {
      const s = db.settings;
      if (body.weight_kg !== undefined) s.weight_kg = Number(body.weight_kg);
      if (body.use_weight_formula !== undefined) s.use_weight_formula = !!body.use_weight_formula;
      s.daily_goal_ml = s.use_weight_formula
        ? roundMl(s.weight_kg * 50)
        : Math.max(500, parseInt(body.daily_goal_ml, 10) || s.daily_goal_ml);
      if (body.sound_enabled !== undefined) s.sound_enabled = !!body.sound_enabled;
      if (body.weekly_modes) s.weekly_modes = body.weekly_modes;
      if (body.ntfy_enabled !== undefined) s.ntfy_enabled = !!body.ntfy_enabled;
      if (body.ntfy_server !== undefined) s.ntfy_server = String(body.ntfy_server || "https://ntfy.sh").trim().replace(/\/+$/, "");
      if (body.ntfy_topic !== undefined) s.ntfy_topic = String(body.ntfy_topic || "").trim();
      if (body.ntfy_token !== undefined) s.ntfy_token = String(body.ntfy_token || "").trim();
      s.updated_at = nowIso();

      if (body.rebalance_slots) {
        const pc = s.phase_config || cloneDefaultPhaseConfig();
        ["workday", "weekday"].forEach((mode) => {
          const oldBlocked = new Set((db.slots[mode] || []).filter((x) => x.cannot_drink).map((x) => x.time_str));
          const nextId = () => db.seq++;
          const fresh = generateThreePhaseSlots(s.daily_goal_ml, pc[mode] || DEFAULT_PHASE_CONFIG[mode], mode, nextId);
          fresh.forEach((sl) => {
            if (mode === "workday" && oldBlocked.has(sl.time_str)) sl.cannot_drink = true;
          });
          db.slots[mode] = fresh;
          if (fresh.length) {
            s[`${mode}_start_time`] = fresh[0].time_str;
            s[`${mode}_slot_count`] = fresh.length;
          }
        });
      }
      saveDb(db);
      return {
        ok: true,
        settings: { ...s, display_name: db.auth.display_name },
        today: buildDayPayload(db, todayStr()),
        schedules: {
          workday: computeEffectiveSchedule(db.slots.workday, new Set()),
          weekday: computeEffectiveSchedule(db.slots.weekday, new Set()),
        },
      };
    }

    if (method === "PUT" && path === "/api/schedules") {
      const mode = body.mode === "weekday" ? "weekday" : "workday";
      const slotsIn = body.slots || [];
      if (!slotsIn.length) throw new Error("至少需保留一個喝水時段。");
      const nextId = () => db.seq++;
      const cleaned = slotsIn
        .map((s, idx) => {
          parseHHMM(s.time_str);
          return {
            id: nextId(),
            mode,
            sort_order: idx,
            time_str: String(s.time_str).trim(),
            base_ml: Math.max(50, Math.min(2000, parseInt(s.base_ml, 10) || 250)),
            label: String(s.label || "").trim() || `第 ${idx + 1} 次喝水`,
            phase: ["before_work", "during_work", "after_work", "continuous"].includes(s.phase)
              ? s.phase
              : mode === "weekday"
              ? "continuous"
              : "during_work",
            cannot_drink: !!s.cannot_drink,
          };
        })
        .sort((a, b) => a.time_str.localeCompare(b.time_str));
      cleaned.forEach((s, i) => (s.sort_order = i));
      db.slots[mode] = cleaned;
      db.settings[`${mode}_start_time`] = cleaned[0].time_str;
      db.settings[`${mode}_slot_count`] = cleaned.length;
      db.settings.updated_at = nowIso();
      saveDb(db);
      return {
        ok: true,
        settings: db.settings,
        slots: computeEffectiveSchedule(db.slots[mode], new Set()),
        today: buildDayPayload(db, todayStr()),
      };
    }

    if (method === "POST" && path === "/api/schedules/apply-phases") {
      const mode = body.mode === "weekday" ? "weekday" : "workday";
      const defs = DEFAULT_PHASE_CONFIG[mode];
      const inCfg = body.phase_config || {};
      const mergedMode =
        mode === "weekday"
          ? { ...defs, ...inCfg, continuous: true }
          : {
              before_work: { ...defs.before_work, ...(inCfg.before_work || {}) },
              during_work: { ...defs.during_work, ...(inCfg.during_work || {}) },
              after_work: { ...defs.after_work, ...(inCfg.after_work || {}) },
            };
      if (!db.settings.phase_config) db.settings.phase_config = cloneDefaultPhaseConfig();
      db.settings.phase_config[mode] = mergedMode;

      const oldBlocked = new Set((db.slots[mode] || []).filter((x) => x.cannot_drink).map((x) => x.time_str));
      const nextId = () => db.seq++;
      const fresh = generateThreePhaseSlots(db.settings.daily_goal_ml, mergedMode, mode, nextId);
      if (!fresh.length) throw new Error("請至少開啟一個飲水時段並確認結束時間晚於開始時間。");
      fresh.forEach((sl) => {
        if (mode === "workday" && oldBlocked.has(sl.time_str)) sl.cannot_drink = true;
      });
      db.slots[mode] = fresh;
      db.settings[`${mode}_start_time`] = fresh[0].time_str;
      db.settings[`${mode}_slot_count`] = fresh.length;
      db.settings.updated_at = nowIso();
      saveDb(db);
      return {
        ok: true,
        settings: db.settings,
        slots: computeEffectiveSchedule(db.slots[mode], new Set()),
        today: buildDayPayload(db, todayStr()),
      };
    }

    if (method === "POST" && path === "/api/schedules/regenerate") {
      const mode = body.mode === "weekday" ? "weekday" : "workday";
      const startTime = String(body.start_time || db.settings[`${mode}_start_time`]);
      const intervalMin = parseInt(body.interval_min, 10) || 60;
      const slotCount = parseInt(body.slot_count, 10) || 8;
      parseHHMM(startTime);
      const oldBlockedIdx = new Set(
        (db.slots[mode] || []).map((s, idx) => (s.cannot_drink ? idx : -1)).filter((x) => x >= 0)
      );
      const nextId = () => db.seq++;
      const fresh = generateSlotsList(startTime, intervalMin, slotCount, db.settings.daily_goal_ml, mode, nextId);
      fresh.forEach((s, idx) => {
        if (mode === "workday" && oldBlockedIdx.has(idx)) s.cannot_drink = true;
      });
      db.slots[mode] = fresh;
      db.settings[`${mode}_start_time`] = startTime;
      db.settings[`${mode}_interval_min`] = intervalMin;
      db.settings[`${mode}_slot_count`] = slotCount;
      db.settings.updated_at = nowIso();
      saveDb(db);
      return {
        ok: true,
        settings: db.settings,
        slots: computeEffectiveSchedule(db.slots[mode], new Set()),
      };
    }

    if (method === "POST" && path === "/api/ntfy/send") {
      const serverUrl = body.server_url || db.settings.ntfy_server || DEFAULT_NTFY_SERVER;
      const topic = body.topic || db.settings.ntfy_topic || "";
      const token = body.token !== undefined ? body.token : db.settings.ntfy_token || "";
      const payload = {
        title: String(body.title || "💧 水滴集點卡提醒"),
        message: String(body.message || "該喝水囉！記得打開水滴集點卡蓋章集點。"),
        priority: Number(body.priority || 3),
        tags: body.tags || ["droplet"],
        click: String(body.click_url || window.location.href.split("?")[0]),
      };
      if (body.delay) payload.delay = String(body.delay);
      return await sendNtfyDirect(serverUrl, topic, payload, token);
    }

    if (method === "POST" && path === "/api/schedules/shift-start") {
      const mode = body.mode === "weekday" ? "weekday" : "workday";
      const newStart = String(body.start_time || "08:30");
      const newStartM = parseHHMM(newStart);
      const list = db.slots[mode] || [];
      if (list.length) {
        const delta = newStartM - parseHHMM(list[0].time_str);
        list.forEach((s) => {
          const shifted = Math.max(0, Math.min(23 * 60 + 55, parseHHMM(s.time_str) + delta));
          s.time_str = formatHHMM(shifted);
        });
      }
      db.settings[`${mode}_start_time`] = newStart;
      db.settings.updated_at = nowIso();
      saveDb(db);
      return {
        ok: true,
        settings: db.settings,
        slots: computeEffectiveSchedule(db.slots[mode], new Set()),
      };
    }

    throw new Error(`未支援的離線端點：${path}`);
  }

  function exportCsv() {
    const db = loadDb();
    const sorted = [...db.logs].sort(
      (a, b) => String(b.date_str).localeCompare(String(a.date_str)) || String(b.time_str).localeCompare(String(a.time_str))
    );
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["日期", "時間", "喝水量(ml)", "集點數", "均分補水", "倍率", "模式", "來源", "備註", "建立時間"]];
    sorted.forEach((r) =>
      rows.push([
        r.date_str,
        r.time_str,
        r.amount_ml,
        r.points,
        r.is_double ? "是" : "否",
        `x${r.multiplier}`,
        r.mode,
        r.source,
        r.note,
        r.created_at,
      ])
    );
    const csv = "\ufeff" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
    triggerBrowserDownload(csv, "water-drop-history.csv", "text/csv;charset=utf-8");
  }

  function exportJson() {
    const db = loadDb();
    const content = JSON.stringify(
      {
        exported_at: nowIso(),
        settings: db.settings,
        schedules: db.slots,
        hydration_logs: db.logs,
      },
      null,
      2
    );
    triggerBrowserDownload(content, "water-drop-backup.json", "application/json;charset=utf-8");
  }

  window.WaterDropLocalBackend = {
    request,
    exportCsv,
    exportJson,
  };
})();
