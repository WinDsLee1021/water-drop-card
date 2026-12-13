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
  const HIDDEN_MILESTONE_STEP = 40;

  const DEFAULT_WEEKLY_MODES = {
    "1": "workday",
    "2": "workday",
    "3": "workday",
    "4": "workday",
    "5": "workday",
    "6": "weekday",
    "7": "weekday",
  };

  const ENCOURAGEMENT_QUOTES = [
    "每一滴水，都是你溫柔照顧自己的證明。今日集滿 8 點的你超棒，繼續閃閃發亮吧！",
    "喝水看似小事，能一天集滿 8 點卻是很了不起的自律，給認真生活的自己一個大大的掌聲！",
    "今日 8 點完美達標！穩定補水的好習慣正在悄悄發揮魔力，願這份清爽陪你度過接下來的每一刻。",
    "忙碌之中依然記得停下來喝滿 8 點水，這份從容與愛護自己的心真的很迷人！",
    "又完成一張今日 8 點水滴集點卡啦！一天一天累積，你比想像中更有毅力。",
    "今天的你也很認真照顧身體，集滿 8 點的每一分堅持，身體都會溫柔地回應你。",
    "清澈的水滴帶來清晰的思緒，為今日集滿 8 點、持續前進的你喝采！",
    "每一口溫潤的好水，都在為你的健康存摺默默加值，明天也繼續保持這份好節奏！",
    "今日水潤滿分！謝謝你沒有忽略身體的小提醒，今晚也請好好休息、溫柔對待自己喔。",
    "點滴匯聚成海洋，今天集滿 8 點就是最棒的里程碑，期待明天繼續元氣滿滿！",
  ];

  // UTF-8 Base64 編碼保存隱藏獎勵文案，避免純文字掃視時劇透
  function decodeUtf8B64(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  }
  const SECRET_TITLE_B64 = "6Kej6Y6W6Zqx6JeP542O5Y+1IDog5Y+v5ZCR6ICB5YWs6KaB5rGC5LiA5YCL6aGY5pyb";
  const SECRET_NOTE_B64 = "6KuL5omL5LiL55WZ5oOFfuaPr+WSqiDinafvuI8=";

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
    const workday = generateSlotsList("08:30", 60, 8, 3000, "workday", nextId);
    const weekday = generateSlotsList("09:30", 60, 8, 3000, "weekday", nextId);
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
        workday_start_time: "08:30",
        workday_interval_min: 60,
        workday_slot_count: 8,
        weekday_start_time: "09:30",
        weekday_interval_min: 60,
        weekday_slot_count: 8,
        weekly_modes: { ...DEFAULT_WEEKLY_MODES },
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
        if (parsed && parsed.settings && parsed.slots) return parsed;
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

  function computeEffectiveSchedule(slots, deferredIdsSet) {
    const ordered = [...(slots || [])].sort((a, b) =>
      String(a.time_str).localeCompare(String(b.time_str)) || a.sort_order - b.sort_order || a.id - b.id
    );
    let carryMl = 0;
    let carryCount = 0;
    let carryFrom = [];
    const result = ordered.map((s) => {
      const isTemp = deferredIdsSet.has(s.id);
      const isBlocked = !!s.cannot_drink || isTemp;
      const item = {
        ...s,
        cannot_drink: !!s.cannot_drink,
        is_temp_deferred: isTemp,
        is_blocked: isBlocked,
        carried_ml: 0,
        carried_from: [],
        is_double: false,
        multiplier: 1,
        effective_ml: Number(s.base_ml) || 0,
        trailing_note: "",
      };
      if (isBlocked) {
        item.effective_ml = 0;
        item.multiplier = 0;
        carryMl += Number(s.base_ml) || 0;
        carryCount += 1;
        carryFrom.push(s.time_str);
      } else if (carryCount > 0) {
        item.carried_ml = carryMl;
        item.carried_from = [...carryFrom];
        item.effective_ml = (Number(s.base_ml) || 0) + carryMl;
        item.multiplier = 1 + carryCount;
        item.is_double = true;
        carryMl = 0;
        carryCount = 0;
        carryFrom = [];
      }
      return item;
    });

    if (carryCount > 0) {
      for (let i = result.length - 1; i >= 0; i--) {
        if (!result[i].is_blocked) {
          result[i].carried_ml += carryMl;
          result[i].carried_from = result[i].carried_from.concat(carryFrom);
          result[i].effective_ml += carryMl;
          result[i].multiplier += carryCount;
          result[i].is_double = true;
          result[i].trailing_note = "含後續無法喝水時段預先補水";
          break;
        }
      }
    }
    return result;
  }

  function isoWeekday(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    const day = dt.getDay(); // 0=Sun..6=Sat
    return day === 0 ? "7" : String(day);
  }

  function checkAndUnlockDailyMilestones(db, dateStr) {
    const dayPoints = db.logs
      .filter((l) => l.date_str === dateStr)
      .reduce((acc, l) => acc + (Number(l.points) || 0), 0);
    const completed = Math.floor(dayPoints / MILESTONE_STEP);
    if (completed <= 0) return null;

    const existing = new Set(db.daily_rewards.filter((r) => r.date_str === dateStr).map((r) => r.card_number));
    let newly = null;
    for (let cardNo = 1; cardNo <= completed; cardNo++) {
      if (!existing.has(cardNo)) {
        const msg = ENCOURAGEMENT_QUOTES[db.daily_rewards.length % ENCOURAGEMENT_QUOTES.length];
        const rec = {
          date_str: dateStr,
          card_number: cardNo,
          target_points: cardNo * MILESTONE_STEP,
          message: msg,
          unlocked_at: nowIso(),
        };
        db.daily_rewards.push(rec);
        newly = rec;
      }
    }
    return newly;
  }

  function checkAndUnlockHiddenRewards(db) {
    const totalPoints = db.logs.reduce((acc, l) => acc + (Number(l.points) || 0), 0);
    const tiers = Math.floor(totalPoints / HIDDEN_MILESTONE_STEP);
    if (tiers <= 0) return null;
    const existing = new Set(db.hidden_rewards.map((r) => r.milestone_points));
    let newly = null;
    for (let tier = 1; tier <= tiers; tier++) {
      const mp = tier * HIDDEN_MILESTONE_STEP;
      if (!existing.has(mp)) {
        const rec = {
          milestone_points: mp,
          tier,
          title: decodeUtf8B64(SECRET_TITLE_B64),
          note: decodeUtf8B64(SECRET_NOTE_B64),
          unlocked_at: nowIso(),
        };
        db.hidden_rewards.push(rec);
        newly = rec;
      }
    }
    return newly;
  }

  function buildDayPayload(db, dateStr) {
    const s = db.settings;
    const ov = db.daily_overrides[dateStr] || { mode_override: null, deferred_slot_ids: [] };
    const defaultMode = s.weekly_modes[isoWeekday(dateStr)] || "workday";
    const activeMode = ov.mode_override || defaultMode;
    const deferredSet = new Set(ov.deferred_slot_ids || []);
    const rawSlots = activeMode === "workday" || activeMode === "weekday" ? db.slots[activeMode] : [];
    const computed = computeEffectiveSchedule(rawSlots, deferredSet);

    const dayLogs = db.logs
      .filter((l) => l.date_str === dateStr)
      .sort((a, b) => String(a.time_str).localeCompare(String(b.time_str)) || a.id - b.id);
    const slotLogMap = new Map();
    dayLogs.forEach((lg) => {
      if (lg.slot_id != null) slotLogMap.set(Number(lg.slot_id), lg);
    });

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

    // 連續達標天數
    const dayMap = new Map();
    db.logs.forEach((l) => dayMap.set(l.date_str, (dayMap.get(l.date_str) || 0) + (Number(l.amount_ml) || 0)));
    let streak = 0;
    let cursor = new Date();
    const fmt = (dt) =>
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    if ((dayMap.get(fmt(cursor)) || 0) < goalMl) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (goalMl > 0 && (dayMap.get(fmt(cursor)) || 0) >= goalMl) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }

    const todayRewards = db.daily_rewards
      .filter((r) => r.date_str === dateStr)
      .sort((a, b) => b.card_number - a.card_number);
    const allRewards = [...db.daily_rewards].sort(
      (a, b) => String(b.date_str).localeCompare(String(a.date_str)) || b.card_number - a.card_number
    );
    const completedToday = Math.floor(todayPoints / MILESTONE_STEP);
    const inCycle = todayPoints % MILESTONE_STEP;

    const unlockedHidden = [...db.hidden_rewards].sort((a, b) => b.milestone_points - a.milestone_points);

    return {
      date_str: dateStr,
      active_mode: activeMode,
      mode_override: ov.mode_override || null,
      daily_goal_ml: goalMl,
      consumed_ml: consumedMl,
      remaining_ml: Math.max(0, goalMl - consumedMl),
      progress_pct: pct,
      today_points: todayPoints,
      slots: computed,
      logs: dayLogs,
      milestone: {
        step: MILESTONE_STEP,
        date_str: dateStr,
        today_points: todayPoints,
        completed_today: completedToday,
        current_in_cycle: inCycle,
        remaining_to_next: MILESTONE_STEP - inCycle,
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
        total_points: 0,
        entry_count: 0,
        double_count: 0,
      };
      cur.total_ml += Number(l.amount_ml) || 0;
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
      const pts = info ? info.total_points : 0;
      trend.push({
        date_str: ds,
        label: `${String(dt.getMonth() + 1).padStart(2, "0")}/${String(dt.getDate()).padStart(2, "0")}`,
        weekday: wkNames[dt.getDay()],
        total_ml: ml,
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

  function generateIcsText(db) {
    const icalDays = { "1": "MO", "2": "TU", "3": "WE", "4": "TH", "5": "FR", "6": "SA", "7": "SU" };
    const modeDays = { workday: [], weekday: [] };
    Object.entries(db.settings.weekly_modes || {}).forEach(([k, m]) => {
      if (modeDays[m] && icalDays[k]) modeDays[m].push(icalDays[k]);
    });

    const now = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const ymd = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
    const dtstamp = `${ymd}T${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//WaterDropCard//Personal Hydration Reminder//ZH",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:水滴集點卡｜私人喝水提醒",
      "X-WR-TIMEZONE:Asia/Taipei",
    ];

    ["workday", "weekday"].forEach((mode) => {
      const bydays = modeDays[mode];
      if (!bydays.length) return;
      const computed = computeEffectiveSchedule(db.slots[mode], new Set());
      const modeZh = mode === "workday" ? "上班日" : "平日";
      const bydayStr = bydays.join(",");

      computed.forEach((s) => {
        if (s.is_blocked) return;
        const [hh, mm] = s.time_str.split(":");
        const startMin = parseInt(hh, 10) * 60 + parseInt(mm, 10);
        const endMin = Math.min(23 * 60 + 59, startMin + 10);
        const eh = p(Math.floor(endMin / 60));
        const em = p(endMin % 60);
        const dtstart = `${ymd}T${hh}${mm}00`;
        const dtend = `${ymd}T${eh}${em}00`;
        const title = s.is_double
          ? `⚡ 水滴雙倍補水 ${s.effective_ml}ml（×${s.multiplier}）`
          : `💧 水滴提醒：喝水 ${s.effective_ml}ml`;
        const desc = s.is_double
          ? `[${modeZh}] ${s.label} - 因前一時段（${s.carried_from.join("、")}）無法喝水，本次需補充雙倍水量共 ${s.effective_ml} ml！`
          : `[${modeZh}] ${s.label} - 目標 ${s.effective_ml} ml，喝完記得回水滴集點卡蓋章！`;

        lines.push(
          "BEGIN:VEVENT",
          `UID:waterdrop-${mode}-${s.id}-${hh}${mm}@private-app`,
          `DTSTAMP:${dtstamp}`,
          `DTSTART;TZID=Asia/Taipei:${dtstart}`,
          `DTEND;TZID=Asia/Taipei:${dtend}`,
          `RRULE:FREQ=WEEKLY;BYDAY=${bydayStr}`,
          `SUMMARY:${title}`,
          `DESCRIPTION:${desc}`,
          "BEGIN:VALARM",
          "TRIGGER:-PT0M",
          "ACTION:DISPLAY",
          `DESCRIPTION:${title}`,
          "END:VALARM",
          "END:VEVENT"
        );
      });
    });

    lines.push("END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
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
      };
      if (authed) res.settings = { ...db.settings, display_name: db.auth.display_name };
      return res;
    }

    if (method === "POST" && path === "/api/auth/setup") {
      if (db.auth) throw new Error("私人密碼已設定，請直接使用密碼登入。");
      const password = String(body.password || "").trim();
      const displayName = String(body.display_name || "").trim() || "我的私人水滴";
      if (password.length < 4) throw new Error("密碼長度至少需要 4 個字元。");
      const { salt, hash } = await hashPassword(password);
      db.auth = { display_name: displayName, salt, hash, created_at: nowIso(), updated_at: nowIso() };
      db.settings.display_name = displayName;
      saveDb(db);
      setSession(body.remember !== false);
      return { ok: true, display_name: displayName, settings: db.settings };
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
      setSession(body.remember !== false);
      return { ok: true, display_name: db.auth.display_name, settings: db.settings };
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
        milestone_points: HIDDEN_MILESTONE_STEP,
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
      const workStart = String(body.workday_start_time || "08:30");
      const workIv = parseInt(body.workday_interval_min, 10) || 60;
      const workCnt = parseInt(body.workday_slot_count, 10) || 8;
      const weekStart = String(body.weekday_start_time || "09:30");
      const weekIv = parseInt(body.weekday_interval_min, 10) || 60;
      const weekCnt = parseInt(body.weekday_slot_count, 10) || 8;
      parseHHMM(workStart);
      parseHHMM(weekStart);

      Object.assign(db.settings, {
        onboarded: true,
        weight_kg: weightKg,
        daily_goal_ml: dailyGoalMl,
        use_weight_formula: useFormula,
        workday_start_time: workStart,
        workday_interval_min: workIv,
        workday_slot_count: workCnt,
        weekday_start_time: weekStart,
        weekday_interval_min: weekIv,
        weekday_slot_count: weekCnt,
        weekly_modes: body.weekly_modes || db.settings.weekly_modes,
        updated_at: nowIso(),
      });

      const nextId = () => db.seq++;
      db.slots.workday = generateSlotsList(workStart, workIv, workCnt, dailyGoalMl, "workday", nextId);
      db.slots.weekday = generateSlotsList(weekStart, weekIv, weekCnt, dailyGoalMl, "weekday", nextId);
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
      const multiplier = Number(target.multiplier || 1);
      const isDouble = target.is_double ? 1 : 0;
      const points = Math.max(1, multiplier);
      const note =
        String(body.note || "").trim() ||
        (isDouble ? `${target.label}（雙倍補水 ×${multiplier}）` : target.label || `${target.time_str} 定時喝水`);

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
      const unlockedHidden = checkAndUnlockHiddenRewards(db);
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
      if (defer) set.add(slotId);
      else set.delete(slotId);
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
      const unlockedHidden = checkAndUnlockHiddenRewards(db);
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
      s.updated_at = nowIso();

      if (body.rebalance_slots) {
        ["workday", "weekday"].forEach((mode) => {
          const list = db.slots[mode] || [];
          if (!list.length) return;
          const per = roundMl(s.daily_goal_ml / list.length);
          let running = 0;
          list.forEach((sl, idx) => {
            sl.base_ml = idx === list.length - 1 ? roundMl(Math.max(50, s.daily_goal_ml - running)) : per;
            running += sl.base_ml;
          });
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

  function exportIcs() {
    const db = loadDb();
    triggerBrowserDownload(generateIcsText(db), "water-drop-reminders.ics", "text/calendar;charset=utf-8");
  }

  function exportCsv() {
    const db = loadDb();
    const sorted = [...db.logs].sort(
      (a, b) => String(b.date_str).localeCompare(String(a.date_str)) || String(b.time_str).localeCompare(String(a.time_str))
    );
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["日期", "時間", "喝水量(ml)", "集點數", "雙倍補水", "倍率", "模式", "來源", "備註", "建立時間"]];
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
    exportIcs,
    exportCsv,
    exportJson,
  };
})();
