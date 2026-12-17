#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
水滴集點卡 — 私人喝水提醒與集點 APP 後端伺服器
零外部相依（僅使用 Python 標準函式庫 + SQLite），提供：
- 私人密碼建立、登入、登出、修改密碼（PBKDF2-HMAC-SHA256 + HttpOnly Session Cookie）
- 體重 × 50ml 每日喝水目標計算與初次引導
- 上班日／平日獨立排程（自訂開始喝水時間、間隔、次數、每週提醒日）
- 當次「無法喝水」或臨時順延 → 自動將該次水量平均分配至今日剩餘尚未喝水的次數
- 永久保存、永不重置的 SQLite 喝水集點紀錄與「補記先前喝水資訊」
- CSV / JSON 紀錄匯出 & 手機行事曆 `.ics` 提醒檔匯出
"""

from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import mimetypes
import os
import secrets
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "docs"
DATA_DIR = BASE_DIR / "data"
DB_PATH = Path(os.environ.get("WATER_DROP_DB", str(DATA_DIR / "water_drop.db")))
SESSION_COOKIE_NAME = "wdc_session"
PBKDF2_ITERATIONS = 200_000

DEFAULT_WEEKLY_MODES = {
    "1": "workday",  # 週一
    "2": "workday",  # 週二
    "3": "workday",  # 週三
    "4": "workday",  # 週四
    "5": "workday",  # 週五
    "6": "weekday",  # 週六（平日／休假日）
    "7": "weekday",  # 週日（平日／休假日）
}

DEFAULT_PHASE_CONFIG = {
    "workday": {
        "before_work": {
            "enabled": True,
            "start_time": "07:30",
            "end_time": "09:00",
            "interval_min": 45,
            "amount_ml": 400,
        },
        "during_work": {
            "enabled": True,
            "start_time": "09:00",
            "end_time": "18:00",
            "interval_min": 90,
            "amount_ml": 200,
        },
        "after_work": {
            "enabled": True,
            "start_time": "18:00",
            "end_time": "22:00",
            "amount_ml": 350,
        },
    },
    "weekday": {
        "continuous": True,
        "start_time": "09:00",
        "end_time": "22:00",
        "amount_ml": 350,
    },
}

ENCOURAGEMENT_QUOTES = [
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
]

MILESTONE_STEP = 8
HIDDEN_STREAK_DAYS = 5
HIDDEN_REWARD_TITLE = "解鎖隱藏獎勵 : 可向另一伴許一個願望"
HIDDEN_REWARD_NOTE = "請手下留情~揪咪 ❤️"


def now_local() -> datetime:
    return datetime.now()


def today_str() -> str:
    return now_local().strftime("%Y-%m-%d")


def iso_now() -> str:
    return now_local().isoformat(timespec="seconds")


def get_conn() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def hash_password(password: str, salt_hex: str | None = None) -> tuple[str, str]:
    if salt_hex is None:
        salt_hex = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        bytes.fromhex(salt_hex),
        PBKDF2_ITERATIONS,
    )
    return salt_hex, dk.hex()


def verify_password(password: str, salt_hex: str, expected_hash: str) -> bool:
    _, computed = hash_password(password, salt_hex)
    return hmac.compare_digest(computed, expected_hash)


def parse_hhmm(time_str: str) -> int:
    parts = time_str.strip().split(":")
    if len(parts) != 2:
        raise ValueError("時間格式必須為 HH:MM")
    h, m = int(parts[0]), int(parts[1])
    if not (0 <= h <= 23 and 0 <= m <= 59):
        raise ValueError("時間範圍無效")
    return h * 60 + m


def format_hhmm(total_minutes: int) -> str:
    total_minutes = total_minutes % (24 * 60)
    h, m = divmod(total_minutes, 60)
    return f"{h:02d}:{m:02d}"


def round_ml(val: float) -> int:
    # 四捨五入至 10 ml，且最少 50 ml
    rounded = int(round(val / 10.0) * 10)
    return max(50, rounded)


def generate_rest_day_continuous_slots(
    daily_goal_ml: int,
    rest_cfg: dict[str, Any],
) -> list[dict[str, Any]]:
    """
    休息日（連續不分段）：依每日總喝水量、起迄時間（預設 09:00～22:00）與期望單次喝水量，
    連續等距平均分配喝水時間，於 22:00 前舒服喝完。
    """
    daily_goal_ml = max(500, int(daily_goal_ml))
    cfg = {**DEFAULT_PHASE_CONFIG["weekday"], **(rest_cfg or {})}
    s_m = parse_hhmm(str(cfg.get("start_time", "09:00")))
    e_m = min(23 * 60 + 45, parse_hhmm(str(cfg.get("end_time", "22:00"))))
    cup_target = max(50, min(1000, int(cfg.get("amount_ml", 350))))
    if e_m <= s_m:
        e_m = min(23 * 60 + 45, s_m + 60)

    win = e_m - s_m
    count = max(2, min(14, int(round(daily_goal_ml / float(cup_target)))))
    max_by_win = max(2, (win // 30) + 1)
    count = min(count, max_by_win)

    base_cup = round_ml(daily_goal_ml / count)
    running = 0
    slots: list[dict[str, Any]] = []
    for idx in range(count):
        t = int(round(s_m + (win * idx) / float(count - 1))) if count > 1 else s_m
        t = min(e_m, int(round(t / 5.0) * 5))
        if idx == count - 1:
            rem = max(50, daily_goal_ml - running)
            cup_ml = int(round(rem / 10.0) * 10) if rem >= 50 else 50
        else:
            cup_ml = base_cup
            running += cup_ml
        lbl = "起床第一杯水" if idx == 0 else ("22點前收官水" if idx == count - 1 and e_m <= 22 * 60 else f"休息日第 {idx + 1} 杯")
        slots.append(
            {
                "sort_order": idx,
                "time_str": format_hhmm(t),
                "base_ml": cup_ml,
                "label": lbl,
                "phase": "continuous",
                "cannot_drink": 0,
            }
        )
    return slots


def generate_three_phase_slots(
    daily_goal_ml: int,
    phase_cfg: dict[str, Any],
    mode: str = "workday",
) -> list[dict[str, Any]]:
    """
    - 上班日（workday）：依三大飲水時段（上班前 / 上班中 / 下班後）產生排程，22:00 前平均喝完
    - 休息日（weekday）：連續不分段平均分配至 22:00 前喝完
    """
    if mode == "weekday":
        return generate_rest_day_continuous_slots(daily_goal_ml, phase_cfg)
    daily_goal_ml = max(500, int(daily_goal_ml))
    defaults = DEFAULT_PHASE_CONFIG["workday"]
    bw = {**defaults["before_work"], **(phase_cfg.get("before_work") or {})}
    dw = {**defaults["during_work"], **(phase_cfg.get("during_work") or {})}
    aw = {**defaults["after_work"], **(phase_cfg.get("after_work") or {})}

    slots: list[dict[str, Any]] = []
    used_ml = 0

    # 1. 上班前
    if bw.get("enabled", True):
        s_m = parse_hhmm(str(bw["start_time"]))
        e_m = parse_hhmm(str(bw["end_time"]))
        iv = max(15, min(240, int(bw.get("interval_min", 45))))
        ml = max(50, min(1000, int(bw.get("amount_ml", 400))))
        if e_m > s_m:
            t = s_m
            idx_p = 0
            labels = ["起床暖胃水", "出門前補水", "上班前活力水"]
            while t < e_m and idx_p < 6:
                slots.append(
                    {
                        "time_str": format_hhmm(t),
                        "base_ml": ml,
                        "label": labels[idx_p] if idx_p < len(labels) else f"上班前第 {idx_p + 1} 杯",
                        "phase": "before_work",
                        "cannot_drink": 0,
                    }
                )
                used_ml += ml
                t += iv
                idx_p += 1

    # 2. 上班中（怕頻尿，少喝分次補水）
    if dw.get("enabled", True):
        s_m = parse_hhmm(str(dw["start_time"]))
        e_m = parse_hhmm(str(dw["end_time"]))
        iv = max(20, min(240, int(dw.get("interval_min", 90))))
        ml = max(50, min(1000, int(dw.get("amount_ml", 200))))
        if e_m > s_m:
            # 避免與上班前最後一杯時間完全重疊
            last_t = parse_hhmm(slots[-1]["time_str"]) if slots else -999
            t = s_m if s_m > last_t else min(e_m - 1, last_t + 20)
            idx_p = 0
            labels = ["上午輕補水", "專注小口水", "午間輕補水", "午後提神水", "下午茶小口水", "收尾補水"]
            while t < e_m and idx_p < 10:
                slots.append(
                    {
                        "time_str": format_hhmm(t),
                        "base_ml": ml,
                        "label": labels[idx_p] if idx_p < len(labels) else f"上班中小口水 #{idx_p + 1}",
                        "phase": "during_work",
                        "cannot_drink": 0,
                    }
                )
                used_ml += ml
                t += iv
                idx_p += 1

    # 3. 下班後（晚上 22:00 前自動平均剩餘時間與剩餘應喝水量！）
    if aw.get("enabled", True):
        s_m = parse_hhmm(str(aw["start_time"]))
        e_m = min(23 * 60 + 45, parse_hhmm(str(aw.get("end_time", "22:00"))))
        target_cup_ml = max(50, min(1000, int(aw.get("amount_ml", 350))))
        remaining_ml = max(0, daily_goal_ml - used_ml)

        if e_m > s_m and remaining_ml > 0:
            count = max(1, min(8, int(round(remaining_ml / float(target_cup_ml)))))
            window = e_m - s_m
            # 確保相鄰間隔至少 25 分鐘（避免過於密集）
            max_by_window = max(1, (window // 25) + 1)
            count = min(count, max_by_window)

            base_cup = round_ml(remaining_ml / count)
            running = 0
            labels = ["下班放鬆水", "晚餐後補水", "晚間舒緩補水", "22點前收官水"]
            for idx_p in range(count):
                if count == 1:
                    t = min(e_m, s_m + min(60, window // 2))
                else:
                    t = int(round(s_m + (window * idx_p) / float(count - 1)))
                # 四捨五入時間至 5 分鐘刻度（尾杯精準不超過截止時間 e_m）
                t = min(e_m, int(round(t / 5.0) * 5))
                if idx_p == count - 1:
                    cup_ml = max(50, remaining_ml - running)
                    cup_ml = int(round(cup_ml / 10.0) * 10) if cup_ml >= 50 else 50
                else:
                    cup_ml = base_cup
                    running += cup_ml
                lbl = (
                    "22點前收官水"
                    if (idx_p == count - 1 and e_m <= 22 * 60)
                    else (labels[idx_p] if idx_p < len(labels) else f"下班後第 {idx_p + 1} 杯")
                )
                slots.append(
                    {
                        "time_str": format_hhmm(t),
                        "base_ml": cup_ml,
                        "label": lbl,
                        "phase": "after_work",
                        "cannot_drink": 0,
                    }
                )

    slots.sort(key=lambda x: x["time_str"])
    for i, s in enumerate(slots):
        s["sort_order"] = i
    return slots


def generate_slots_list(
    start_time: str,
    interval_min: int,
    slot_count: int,
    daily_goal_ml: int,
    mode: str,
) -> list[dict[str, Any]]:
    start_m = parse_hhmm(start_time)
    slot_count = max(2, min(16, int(slot_count)))
    interval_min = max(15, min(360, int(interval_min)))
    per_slot = round_ml(daily_goal_ml / slot_count)
    # 調整最後一杯使加總貼近每日目標
    slots: list[dict[str, Any]] = []
    default_labels_work = [
        "晨間醒腦水",
        "上午辦公補水",
        "午間前補水",
        "餐後消化補水",
        "午後提神補水",
        "下午茶時段補水",
        "下班前補水",
        "晚間放鬆補水",
    ]
    default_labels_week = [
        "起床溫開水",
        "早晨舒活補水",
        "午間前補水",
        "午後悠閒補水",
        "下午補水",
        "傍晚補水",
        "晚餐後補水",
        "睡前小口補水",
    ]
    labels = default_labels_work if mode == "workday" else default_labels_week
    running_sum = 0
    for idx in range(slot_count):
        t_min = min(23 * 60 + 45, start_m + idx * interval_min)
        if idx == slot_count - 1:
            ml = max(50, daily_goal_ml - running_sum)
            ml = round_ml(ml)
        else:
            ml = per_slot
            running_sum += ml
        label = labels[idx] if idx < len(labels) else f"第 {idx + 1} 次喝水"
        slots.append(
            {
                "sort_order": idx,
                "time_str": format_hhmm(t_min),
                "base_ml": ml,
                "label": label,
                "cannot_drink": 0,
            }
        )
    return slots


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS app_auth (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                display_name TEXT NOT NULL DEFAULT '我的私人水滴',
                password_salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                onboarded INTEGER NOT NULL DEFAULT 0,
                weight_kg REAL NOT NULL DEFAULT 60.0,
                daily_goal_ml INTEGER NOT NULL DEFAULT 3000,
                use_weight_formula INTEGER NOT NULL DEFAULT 1,
                sound_enabled INTEGER NOT NULL DEFAULT 1,
                workday_start_time TEXT NOT NULL DEFAULT '08:30',
                workday_interval_min INTEGER NOT NULL DEFAULT 60,
                workday_slot_count INTEGER NOT NULL DEFAULT 8,
                weekday_start_time TEXT NOT NULL DEFAULT '09:30',
                weekday_interval_min INTEGER NOT NULL DEFAULT 60,
                weekday_slot_count INTEGER NOT NULL DEFAULT 8,
                weekly_modes_json TEXT NOT NULL,
                ntfy_enabled INTEGER NOT NULL DEFAULT 0,
                ntfy_server TEXT NOT NULL DEFAULT 'https://ntfy.sh',
                ntfy_topic TEXT NOT NULL DEFAULT '',
                ntfy_token TEXT NOT NULL DEFAULT '',
                phase_config_json TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS schedule_slots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mode TEXT NOT NULL CHECK (mode IN ('workday', 'weekday')),
                sort_order INTEGER NOT NULL,
                time_str TEXT NOT NULL,
                base_ml INTEGER NOT NULL,
                label TEXT NOT NULL DEFAULT '',
                phase TEXT NOT NULL DEFAULT 'during_work',
                cannot_drink INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS daily_overrides (
                date_str TEXT PRIMARY KEY,
                mode_override TEXT,
                deferred_slot_ids_json TEXT NOT NULL DEFAULT '[]'
            );

            CREATE TABLE IF NOT EXISTS hydration_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_str TEXT NOT NULL,
                time_str TEXT NOT NULL,
                slot_id INTEGER,
                mode TEXT NOT NULL DEFAULT 'workday',
                amount_ml INTEGER NOT NULL,
                points INTEGER NOT NULL DEFAULT 1,
                is_double INTEGER NOT NULL DEFAULT 0,
                multiplier INTEGER NOT NULL DEFAULT 1,
                source TEXT NOT NULL DEFAULT 'stamp',
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_logs_date ON hydration_logs(date_str DESC, time_str DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_slots_mode ON schedule_slots(mode, sort_order);

            CREATE TABLE IF NOT EXISTS daily_encouragement_rewards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_str TEXT NOT NULL,
                card_number INTEGER NOT NULL,
                target_points INTEGER NOT NULL,
                message TEXT NOT NULL,
                unlocked_at TEXT NOT NULL,
                UNIQUE(date_str, card_number)
            );

            CREATE TABLE IF NOT EXISTS hidden_rewards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                milestone_points INTEGER NOT NULL UNIQUE,
                title TEXT NOT NULL,
                note TEXT NOT NULL,
                unlocked_at TEXT NOT NULL
            );
            """
        )

        # 舊版資料庫自動補齊 ntfy 與三大時段欄位（不影響既有私人資料）
        existing_cols = {r["name"] for r in conn.execute("PRAGMA table_info(user_settings)").fetchall()}
        migrations = [
            ("ntfy_enabled", "INTEGER NOT NULL DEFAULT 0"),
            ("ntfy_server", "TEXT NOT NULL DEFAULT 'https://ntfy.sh'"),
            ("ntfy_topic", "TEXT NOT NULL DEFAULT ''"),
            ("ntfy_token", "TEXT NOT NULL DEFAULT ''"),
            ("phase_config_json", "TEXT NOT NULL DEFAULT ''"),
            ("gender", "TEXT NOT NULL DEFAULT ''"),
        ]
        need_phase_upgrade = "phase_config_json" not in existing_cols
        for col, col_def in migrations:
            if col not in existing_cols:
                conn.execute(f"ALTER TABLE user_settings ADD COLUMN {col} {col_def}")

        slot_cols = {r["name"] for r in conn.execute("PRAGMA table_info(schedule_slots)").fetchall()}
        if "phase" not in slot_cols:
            conn.execute("ALTER TABLE schedule_slots ADD COLUMN phase TEXT NOT NULL DEFAULT 'during_work'")
            need_phase_upgrade = True

        # 建立預設設定列
        row = conn.execute("SELECT id, daily_goal_ml, phase_config_json FROM user_settings WHERE id = 1").fetchone()
        if row is None:
            phase_json = json.dumps(DEFAULT_PHASE_CONFIG, ensure_ascii=False)
            conn.execute(
                """
                INSERT INTO user_settings (
                    id, onboarded, weight_kg, daily_goal_ml, use_weight_formula,
                    sound_enabled, workday_start_time, workday_interval_min, workday_slot_count,
                    weekday_start_time, weekday_interval_min, weekday_slot_count,
                    weekly_modes_json, phase_config_json, updated_at
                ) VALUES (1, 0, 60.0, 3000, 1, 1, '07:30', 60, 11, '08:30', 60, 10, ?, ?, ?)
                """,
                (json.dumps(DEFAULT_WEEKLY_MODES, ensure_ascii=False), phase_json, iso_now()),
            )
            # 建立預設三大時段排程（上班前 / 上班中少喝防頻尿 / 下班後 22:00 前平均喝完）
            for mode in ("workday", "weekday"):
                default_slots = generate_three_phase_slots(3000, DEFAULT_PHASE_CONFIG[mode], mode)
                for s in default_slots:
                    conn.execute(
                        """
                        INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (mode, s["sort_order"], s["time_str"], s["base_ml"], s["label"], s["phase"], s["cannot_drink"]),
                    )
        elif need_phase_upgrade or not (row["phase_config_json"] or "").strip():
            # 既有用戶無痛升級至三大飲水時段模式（完整保留密碼、體重與歷史紀錄）
            goal_ml = int(row["daily_goal_ml"] or 3000)
            phase_json = json.dumps(DEFAULT_PHASE_CONFIG, ensure_ascii=False)
            conn.execute(
                "UPDATE user_settings SET phase_config_json = ?, updated_at = ? WHERE id = 1",
                (phase_json, iso_now()),
            )
            for mode in ("workday", "weekday"):
                conn.execute("DELETE FROM schedule_slots WHERE mode = ?", (mode,))
                upgraded_slots = generate_three_phase_slots(goal_ml, DEFAULT_PHASE_CONFIG[mode], mode)
                for s in upgraded_slots:
                    conn.execute(
                        """
                        INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (mode, s["sort_order"], s["time_str"], s["base_ml"], s["label"], s["phase"], s["cannot_drink"]),
                    )
                if upgraded_slots:
                    conn.execute(
                        f"UPDATE user_settings SET {mode}_start_time = ?, {mode}_slot_count = ? WHERE id = 1",
                        (upgraded_slots[0]["time_str"], len(upgraded_slots)),
                    )
        else:
            # 若休息日（weekday）仍是舊版三段設定，自動平滑升級為連續不分段
            try:
                cur_pc = json.loads(row["phase_config_json"])
            except Exception:
                cur_pc = {}
            if not (cur_pc.get("weekday") or {}).get("continuous"):
                goal_ml = int(row["daily_goal_ml"] or 3000)
                cur_pc["weekday"] = dict(DEFAULT_PHASE_CONFIG["weekday"])
                conn.execute(
                    "UPDATE user_settings SET phase_config_json = ?, updated_at = ? WHERE id = 1",
                    (json.dumps(cur_pc, ensure_ascii=False), iso_now()),
                )
                conn.execute("DELETE FROM schedule_slots WHERE mode = 'weekday'")
                rest_slots = generate_rest_day_continuous_slots(goal_ml, cur_pc["weekday"])
                for s in rest_slots:
                    conn.execute(
                        """
                        INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        ("weekday", s["sort_order"], s["time_str"], s["base_ml"], s["label"], s["phase"], s["cannot_drink"]),
                    )
                if rest_slots:
                    conn.execute(
                        "UPDATE user_settings SET weekday_start_time = ?, weekday_slot_count = ? WHERE id = 1",
                        (rest_slots[0]["time_str"], len(rest_slots)),
                    )
        # 自動將既有的舊版隱藏彩蛋稱謂同步更新為「另一伴」
        conn.execute(
            "UPDATE hidden_rewards SET title = ? WHERE title != ?",
            (HIDDEN_REWARD_TITLE, HIDDEN_REWARD_TITLE),
        )
        conn.commit()
    finally:
        conn.close()


def get_settings_dict(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM user_settings WHERE id = 1").fetchone()
    auth = conn.execute("SELECT display_name, created_at FROM app_auth WHERE id = 1").fetchone()
    weekly_modes = json.loads(row["weekly_modes_json"])
    try:
        phase_config = json.loads(row["phase_config_json"]) if row["phase_config_json"] else DEFAULT_PHASE_CONFIG
    except Exception:
        phase_config = DEFAULT_PHASE_CONFIG
    return {
        "onboarded": bool(row["onboarded"]),
        "display_name": auth["display_name"] if auth else "我的私人水滴",
        "gender": row["gender"] if "gender" in row.keys() and row["gender"] else "",
        "weight_kg": float(row["weight_kg"]),
        "daily_goal_ml": int(row["daily_goal_ml"]),
        "use_weight_formula": bool(row["use_weight_formula"]),
        "sound_enabled": bool(row["sound_enabled"]),
        "workday_start_time": row["workday_start_time"],
        "workday_interval_min": int(row["workday_interval_min"]),
        "workday_slot_count": int(row["workday_slot_count"]),
        "weekday_start_time": row["weekday_start_time"],
        "weekday_interval_min": int(row["weekday_interval_min"]),
        "weekday_slot_count": int(row["weekday_slot_count"]),
        "weekly_modes": weekly_modes,
        "phase_config": phase_config,
        "ntfy_enabled": bool(row["ntfy_enabled"]),
        "ntfy_server": row["ntfy_server"] or "https://ntfy.sh",
        "ntfy_topic": row["ntfy_topic"] or "",
        "ntfy_token": row["ntfy_token"] or "",
        "updated_at": row["updated_at"],
    }


def get_slots_for_mode(conn: sqlite3.Connection, mode: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM schedule_slots WHERE mode = ? ORDER BY time_str ASC, sort_order ASC, id ASC",
        (mode,),
    ).fetchall()
    return [
        {
            "id": int(r["id"]),
            "mode": r["mode"],
            "sort_order": int(r["sort_order"]),
            "time_str": r["time_str"],
            "base_ml": int(r["base_ml"]),
            "label": r["label"],
            "phase": r["phase"] if "phase" in r.keys() and r["phase"] else "during_work",
            "cannot_drink": bool(r["cannot_drink"]),
        }
        for r in rows
    ]


def compute_effective_schedule(
    slots: list[dict[str, Any]],
    deferred_ids: set[int] | None = None,
    slot_logs: dict[int, dict[str, Any]] | None = None,
    backfill_ml: int = 0,
) -> list[dict[str, Any]]:
    """
    依時間順序計算每個時段的實際建議喝水量。
    1. 若某時段為固定「無法喝水」或今日臨時無法飲水，其水量會平均分配至剩餘尚未喝水的次數。
    2. 若該日有透過「補記先前喝水資訊」登記額外水量（backfill_ml），亦會同步平均扣除於剩餘尚未喝水的集點格目標水量，確保與當日剩餘應喝總量一致。
    """
    deferred_ids = deferred_ids or set()
    slot_logs = slot_logs or {}
    backfill_ml = max(0, int(backfill_ml or 0))
    ordered = sorted(slots, key=lambda x: (x["time_str"], x["sort_order"], x["id"]))
    result: list[dict[str, Any]] = []

    for s in ordered:
        is_temp_deferred = s["id"] in deferred_ids
        is_fixed_blocked = bool(s["cannot_drink"])
        is_blocked = is_fixed_blocked or is_temp_deferred
        is_stamped = s["id"] in slot_logs
        item = dict(s)
        item["is_temp_deferred"] = is_temp_deferred
        item["is_blocked"] = is_blocked
        item["carried_ml"] = 0
        item["carried_from"] = []
        item["redistributed_count"] = 0
        item["is_redistributed"] = False
        item["backfill_deducted_ml"] = 0
        item["is_double"] = False
        item["multiplier"] = 0 if is_blocked else 1
        item["effective_ml"] = 0 if is_blocked else int(s["base_ml"])
        item["trailing_note"] = ""
        item["_is_stamped"] = is_stamped
        result.append(item)

    # 正向掃描：將每次無法喝水的水量平均分配至後續剩餘未喝次數
    pending_ml = 0
    pending_from: list[str] = []

    for idx, item in enumerate(result):
        if item["is_blocked"]:
            pending_ml += int(item["base_ml"])
            pending_from.append(item["time_str"])
            after_open = sum(
                1
                for j in range(idx + 1, len(result))
                if not result[j]["is_blocked"] and not result[j]["_is_stamped"]
            )
            item["redistributed_count"] = after_open
            continue

        if pending_ml <= 0:
            continue

        if item["_is_stamped"]:
            # 已蓋章的格子保留當初實際喝下的額外水量，避免重複分配
            logged_ml = int(slot_logs[item["id"]]["amount_ml"])
            extra_drank = min(pending_ml, max(0, logged_ml - int(item["base_ml"])))
            if extra_drank > 0:
                item["carried_ml"] += extra_drank
                for t_str in pending_from:
                    if t_str not in item["carried_from"]:
                        item["carried_from"].append(t_str)
                item["effective_ml"] += extra_drank
                item["is_redistributed"] = True
                pending_ml -= extra_drank
            continue

        rem_open = sum(
            1
            for j in range(idx, len(result))
            if not result[j]["is_blocked"] and not result[j]["_is_stamped"]
        )
        if rem_open > 0:
            share = pending_ml // rem_open + (1 if pending_ml % rem_open > 0 else 0)
            item["carried_ml"] += share
            for t_str in pending_from:
                if t_str not in item["carried_from"]:
                    item["carried_from"].append(t_str)
            item["effective_ml"] += share
            item["is_redistributed"] = item["carried_ml"] > 0
            pending_ml -= share
            if pending_ml <= 0:
                pending_ml = 0
                pending_from = []

    # 若排程尾端仍有無法喝水時段，平均分配至今日其他尚未喝水的可飲用時段
    if pending_ml > 0:
        open_targets = [it for it in result if not it["is_blocked"] and not it["_is_stamped"]]
        if open_targets:
            for k, it in enumerate(open_targets):
                rem = len(open_targets) - k
                share = pending_ml // rem + (1 if pending_ml % rem > 0 else 0)
                it["carried_ml"] += share
                for t_str in pending_from:
                    if t_str not in it["carried_from"]:
                        it["carried_from"].append(t_str)
                it["effective_ml"] += share
                it["is_redistributed"] = it["carried_ml"] > 0
                it["trailing_note"] = "含無法喝水時段均分補水"
                pending_ml -= share
            for it in result:
                if it["is_blocked"] and it["redistributed_count"] == 0:
                    it["redistributed_count"] = len(open_targets)

    # 同步扣除當日「補記先前喝水資訊」已喝水量至剩餘未蓋章時段（避免重複提醒已喝過的水量）
    if backfill_ml > 0:
        already_deducted = 0
        for it in result:
            if it["_is_stamped"] and not it["is_blocked"]:
                logged_ml = int(slot_logs[it["id"]]["amount_ml"])
                expected_before_bf = int(it["effective_ml"])
                if logged_ml < expected_before_bf:
                    already_deducted += expected_before_bf - logged_ml
        rem_to_deduct = max(0, backfill_ml - already_deducted)
        open_targets = [it for it in result if not it["is_blocked"] and not it["_is_stamped"]]
        while rem_to_deduct > 0:
            positive = [it for it in open_targets if it["effective_ml"] > 0]
            if not positive:
                break
            total_avail = sum(it["effective_ml"] for it in positive)
            if total_avail <= rem_to_deduct:
                for it in positive:
                    it["backfill_deducted_ml"] += it["effective_ml"]
                    it["effective_ml"] = 0
                rem_to_deduct = 0
                break
            progressed = 0
            for k, it in enumerate(positive):
                rem_n = len(positive) - k
                share = rem_to_deduct // rem_n + (1 if rem_to_deduct % rem_n > 0 else 0)
                actual = min(it["effective_ml"], share)
                it["effective_ml"] -= actual
                it["backfill_deducted_ml"] += actual
                rem_to_deduct -= actual
                progressed += actual
            if progressed <= 0:
                break

    for item in result:
        item.pop("_is_stamped", None)

    return result


def get_day_mode(conn: sqlite3.Connection, date_str: str, settings: dict[str, Any]) -> tuple[str, str | None, set[int]]:
    dt = datetime.strptime(date_str, "%Y-%m-%d")
    weekday_key = str(dt.isoweekday())  # 1=Mon .. 7=Sun
    default_mode = settings["weekly_modes"].get(weekday_key, "workday")
    ov = conn.execute(
        "SELECT mode_override, deferred_slot_ids_json FROM daily_overrides WHERE date_str = ?",
        (date_str,),
    ).fetchone()
    mode_override = ov["mode_override"] if ov and ov["mode_override"] else None
    if mode_override == "off":
        mode_override = "weekday"
    if default_mode == "off":
        default_mode = "weekday"
    deferred_ids = set(json.loads(ov["deferred_slot_ids_json"])) if ov else set()
    active_mode = mode_override or default_mode
    return active_mode, mode_override, deferred_ids


def get_daily_target_points(conn: sqlite3.Connection, date_str: str) -> int:
    """計算指定日期的集點卡總應集點數（每天集滿點數即領鼓勵）。"""
    settings = get_settings_dict(conn)
    active_mode, _, deferred_ids = get_day_mode(conn, date_str, settings)
    if active_mode not in ("workday", "weekday"):
        active_mode = "weekday"
    raw_slots = get_slots_for_mode(conn, active_mode)
    computed = compute_effective_schedule(raw_slots, deferred_ids)
    pts = sum(int(s["multiplier"]) for s in computed if not s["is_blocked"])
    return max(1, pts) if computed else MILESTONE_STEP


def check_and_unlock_milestones(conn: sqlite3.Connection, date_str: str | None = None) -> dict[str, Any] | None:
    """每日集點卡：當指定日期的當日點數集滿「今日全部應集點數」時，解鎖並保存該日鼓勵的話。"""
    target_date = date_str or today_str()
    target_pts = get_daily_target_points(conn, target_date)
    row = conn.execute(
        "SELECT COALESCE(SUM(points), 0) AS day_points FROM hydration_logs WHERE date_str = ?",
        (target_date,),
    ).fetchone()
    day_points = int(row["day_points"])
    if day_points < target_pts:
        return None

    existing = conn.execute(
        "SELECT id FROM daily_encouragement_rewards WHERE date_str = ? AND card_number = 1",
        (target_date,),
    ).fetchone()
    if existing:
        return None

    total_unlocked = int(conn.execute("SELECT COUNT(*) FROM daily_encouragement_rewards").fetchone()[0])
    msg = ENCOURAGEMENT_QUOTES[total_unlocked % len(ENCOURAGEMENT_QUOTES)]
    ts = iso_now()
    conn.execute(
        """
        INSERT INTO daily_encouragement_rewards (date_str, card_number, target_points, message, unlocked_at)
        VALUES (?, 1, ?, ?, ?)
        """,
        (target_date, target_pts, msg, ts),
    )
    conn.commit()
    return {
        "date_str": target_date,
        "card_number": 1,
        "target_points": target_pts,
        "message": msg,
        "unlocked_at": ts,
    }


def get_milestone_status(conn: sqlite3.Connection, date_str: str, today_points: int, target_points: int) -> dict[str, Any]:
    step = max(1, int(target_points))
    completed_today = 1 if today_points >= step else 0
    remaining = max(0, step - today_points)

    today_rows = conn.execute(
        """
        SELECT date_str, card_number, target_points, message, unlocked_at
        FROM daily_encouragement_rewards
        WHERE date_str = ?
        ORDER BY card_number DESC
        """,
        (date_str,),
    ).fetchall()
    all_rows = conn.execute(
        """
        SELECT date_str, card_number, target_points, message, unlocked_at
        FROM daily_encouragement_rewards
        ORDER BY date_str DESC, card_number DESC
        LIMIT 30
        """
    ).fetchall()
    today_rewards = [dict(r) for r in today_rows]
    all_rewards = [dict(r) for r in all_rows]

    return {
        "step": step,
        "date_str": date_str,
        "today_points": today_points,
        "completed_today": completed_today,
        "current_in_cycle": min(step, today_points),
        "remaining_to_next": remaining,
        "today_reward": today_rewards[0] if today_rewards else None,
        "total_unlocked_count": len(all_rewards),
        "unlocked_rewards": all_rewards,
    }


def compute_achieved_streak(conn: sqlite3.Connection, ref_date_str: str | None = None) -> int:
    """計算截至指定日期（預設今日）的連續達標天數（當日喝水量達目標，或集滿當日全部點數皆算達標）。"""
    settings = get_settings_dict(conn)
    goal_ml = int(settings["daily_goal_ml"])
    daily_totals = conn.execute(
        "SELECT date_str, SUM(amount_ml) AS ml FROM hydration_logs GROUP BY date_str"
    ).fetchall()
    achieved_dates = {r["date_str"] for r in daily_totals if goal_ml > 0 and int(r["ml"]) >= goal_ml}
    reward_dates = {
        r["date_str"] for r in conn.execute("SELECT DISTINCT date_str FROM daily_encouragement_rewards").fetchall()
    }
    achieved_dates |= reward_dates

    cursor_dt = datetime.strptime(ref_date_str, "%Y-%m-%d").date() if ref_date_str else now_local().date()
    if cursor_dt.strftime("%Y-%m-%d") not in achieved_dates:
        cursor_dt -= timedelta(days=1)
    streak = 0
    while cursor_dt.strftime("%Y-%m-%d") in achieved_dates:
        streak += 1
        cursor_dt -= timedelta(days=1)
    return streak


def check_and_unlock_hidden_rewards(conn: sqlite3.Connection, date_str: str | None = None) -> dict[str, Any] | None:
    """隱藏獎勵：連續達成 5 天（5、10、15...）悄悄解鎖，達標前絕不預先顯示。"""
    target_date = date_str or today_str()
    streak = compute_achieved_streak(conn, target_date)
    if streak < HIDDEN_STREAK_DAYS or (streak % HIDDEN_STREAK_DAYS) != 0:
        return None

    # 避免同一天重複觸發
    already_today = conn.execute(
        "SELECT id FROM hidden_rewards WHERE substr(unlocked_at, 1, 10) = ?",
        (target_date,),
    ).fetchone()
    if already_today:
        return None

    # 使用唯一鍵（避免跨週期重複達 5 天時受限於 UNIQUE(milestone_points)）
    tier = int(conn.execute("SELECT COUNT(*) FROM hidden_rewards").fetchone()[0]) + 1
    unique_key = tier * 1000 + streak
    ts = f"{target_date}T{now_local().strftime('%H:%M:%S')}"
    conn.execute(
        """
        INSERT INTO hidden_rewards (milestone_points, title, note, unlocked_at)
        VALUES (?, ?, ?, ?)
        """,
        (unique_key, HIDDEN_REWARD_TITLE, HIDDEN_REWARD_NOTE, ts),
    )
    conn.commit()
    return {
        "streak_days": streak,
        "milestone_points": streak,
        "tier": tier,
        "title": HIDDEN_REWARD_TITLE,
        "note": HIDDEN_REWARD_NOTE,
        "unlocked_at": ts,
    }


def get_unlocked_hidden_rewards(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT id, milestone_points, title, note, unlocked_at FROM hidden_rewards ORDER BY id DESC"
    ).fetchall()
    out = []
    for r in rows:
        mp = int(r["milestone_points"])
        days = mp % 1000 if mp >= 1000 else mp
        out.append(
            {
                "streak_days": days,
                "milestone_points": days,
                "title": r["title"],
                "note": r["note"],
                "unlocked_at": r["unlocked_at"],
            }
        )
    return out


def build_day_payload(conn: sqlite3.Connection, date_str: str) -> dict[str, Any]:
    settings = get_settings_dict(conn)
    active_mode, mode_override, deferred_ids = get_day_mode(conn, date_str, settings)

    raw_slots = get_slots_for_mode(conn, active_mode) if active_mode in ("workday", "weekday") else []

    logs_rows = conn.execute(
        "SELECT * FROM hydration_logs WHERE date_str = ? ORDER BY time_str ASC, id ASC",
        (date_str,),
    ).fetchall()
    logs = [dict(r) for r in logs_rows]

    # 建立 slot_id -> log 對應，並統計當日「補記先前喝水資訊」水量
    slot_logs: dict[int, dict[str, Any]] = {}
    backfill_ml = 0
    for lg in logs:
        if lg["slot_id"] is not None:
            slot_logs[int(lg["slot_id"])] = lg
        else:
            backfill_ml += int(lg["amount_ml"])

    computed_slots = compute_effective_schedule(raw_slots, deferred_ids, slot_logs, backfill_ml)

    for s in computed_slots:
        lg = slot_logs.get(s["id"])
        s["stamped"] = lg is not None
        s["stamp_log"] = lg

    consumed_ml = sum(int(lg["amount_ml"]) for lg in logs)
    today_points = sum(int(lg["points"]) for lg in logs)
    goal_ml = int(settings["daily_goal_ml"])
    pct = min(999, round((consumed_ml / goal_ml) * 100)) if goal_ml > 0 else 0

    # 全期統計（永不重置）
    totals = conn.execute(
        "SELECT COALESCE(SUM(amount_ml), 0) AS total_ml, COALESCE(SUM(points), 0) AS total_points, COUNT(*) AS total_count FROM hydration_logs"
    ).fetchone()

    # 計算連續達標天數（達目標水量或集滿當日點數皆計入）
    streak = compute_achieved_streak(conn, today_str())

    daily_target_pts = max(1, sum(int(s["multiplier"]) for s in computed_slots if not s["is_blocked"])) if computed_slots else MILESTONE_STEP
    total_pts = int(totals["total_points"])
    milestone = get_milestone_status(conn, date_str, today_points, daily_target_pts)
    unlocked_hidden = get_unlocked_hidden_rewards(conn)

    return {
        "date_str": date_str,
        "active_mode": active_mode,
        "mode_override": mode_override,
        "daily_goal_ml": goal_ml,
        "consumed_ml": consumed_ml,
        "backfill_ml": backfill_ml,
        "remaining_ml": max(0, goal_ml - consumed_ml),
        "progress_pct": pct,
        "today_points": today_points,
        "slots": computed_slots,
        "logs": logs,
        "milestone": milestone,
        "unlocked_hidden_rewards": unlocked_hidden,
        "lifetime": {
            "total_ml": int(totals["total_ml"]),
            "total_points": total_pts,
            "total_count": int(totals["total_count"]),
            "streak_days": streak,
        },
    }


def build_history_payload(conn: sqlite3.Connection, days: int = 14) -> dict[str, Any]:
    settings = get_settings_dict(conn)
    goal_ml = int(settings["daily_goal_ml"])
    logs_rows = conn.execute(
        "SELECT * FROM hydration_logs ORDER BY date_str DESC, time_str DESC, id DESC LIMIT 1000"
    ).fetchall()
    logs = [dict(r) for r in logs_rows]

    # 按日期彙總（含集點蓋章與補記喝水分項）
    daily_rows = conn.execute(
        """
        SELECT date_str,
               SUM(amount_ml) AS total_ml,
               SUM(CASE WHEN slot_id IS NOT NULL THEN amount_ml ELSE 0 END) AS stamp_ml,
               SUM(CASE WHEN slot_id IS NULL THEN amount_ml ELSE 0 END) AS backfill_ml,
               SUM(points) AS total_points,
               COUNT(*) AS entry_count,
               SUM(CASE WHEN is_double = 1 THEN 1 ELSE 0 END) AS double_count
        FROM hydration_logs
        GROUP BY date_str
        ORDER BY date_str DESC
        """
    ).fetchall()
    daily_map = {}
    for r in daily_rows:
        d_item = dict(r)
        d_item["remaining_ml"] = max(0, goal_ml - int(d_item["total_ml"]))
        daily_map[d_item["date_str"]] = d_item

    # 近 N 天趨勢（由舊到新）
    trend: list[dict[str, Any]] = []
    today_d = now_local().date()
    for i in range(days - 1, -1, -1):
        d = today_d - timedelta(days=i)
        ds = d.strftime("%Y-%m-%d")
        info = daily_map.get(ds)
        ml = int(info["total_ml"]) if info else 0
        stamp_ml = int(info["stamp_ml"]) if info else 0
        bf_ml = int(info["backfill_ml"]) if info else 0
        pts = int(info["total_points"]) if info else 0
        trend.append(
            {
                "date_str": ds,
                "label": d.strftime("%m/%d"),
                "weekday": ["一", "二", "三", "四", "五", "六", "日"][d.weekday()],
                "total_ml": ml,
                "stamp_ml": stamp_ml,
                "backfill_ml": bf_ml,
                "remaining_ml": max(0, goal_ml - ml),
                "total_points": pts,
                "goal_ml": goal_ml,
                "pct": round((ml / goal_ml) * 100) if goal_ml > 0 else 0,
                "reached": ml >= goal_ml and goal_ml > 0,
            }
        )

    totals = conn.execute(
        "SELECT COALESCE(SUM(amount_ml), 0) AS total_ml, COALESCE(SUM(points), 0) AS total_points, COUNT(*) AS total_count FROM hydration_logs"
    ).fetchone()
    reached_days = sum(1 for info in daily_map.values() if int(info["total_ml"]) >= goal_ml and goal_ml > 0)
    avg_7 = round(sum(t["pct"] for t in trend[-7:]) / 7) if len(trend) >= 7 else 0

    return {
        "daily_goal_ml": goal_ml,
        "summary": {
            "total_ml": int(totals["total_ml"]),
            "total_points": int(totals["total_points"]),
            "total_count": int(totals["total_count"]),
            "recorded_days": len(daily_map),
            "reached_days": reached_days,
            "avg_7d_pct": avg_7,
        },
        "trend": trend,
        "daily_summaries": list(daily_map.values()),
        "logs": logs,
    }


def send_ntfy_message(
    server_url: str,
    topic: str,
    title: str,
    message: str,
    priority: int = 3,
    tags: list[str] | None = None,
    click_url: str = "https://windslee1021.github.io/water-drop-card/",
    delay: str | None = None,
    token: str = "",
) -> tuple[bool, int, str]:
    topic = (topic or "").strip()
    if not topic:
        return False, 400, "請先設定 ntfy 專屬頻道名稱（Topic）"
    url = (server_url or "https://ntfy.sh").strip().rstrip("/")
    payload: dict[str, Any] = {
        "topic": topic,
        "title": title,
        "message": message,
        "priority": priority,
        "tags": tags or ["droplet"],
    }
    if click_url:
        payload["click"] = click_url
    if delay:
        payload["delay"] = str(delay)

    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "WaterDropCard/2.0",
    }
    if token.strip():
        headers["Authorization"] = f"Bearer {token.strip()}"

    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            return True, resp.status, ""
    except urllib.error.HTTPError as e:
        return False, e.code, f"ntfy 回應 HTTP {e.code}"
    except Exception as exc:
        return False, 0, str(exc)


class NtfyBackgroundDaemon(threading.Thread):
    """本機伺服器運作時，即使關閉瀏覽器仍依今日排程準時透過 ntfy 推播至手機。"""

    def __init__(self) -> None:
        super().__init__(daemon=True)
        self.sent_keys: set[str] = set()

    def run(self) -> None:
        while True:
            time.sleep(20)
            try:
                conn = get_conn()
                try:
                    settings = get_settings_dict(conn)
                    if not settings["ntfy_enabled"] or not settings["ntfy_topic"].strip():
                        continue
                    ds = today_str()
                    now_hm = now_local().strftime("%H:%M")
                    day_info = build_day_payload(conn, ds)
                    if day_info["active_mode"] == "off":
                        continue
                    for slot in day_info["slots"]:
                        if slot["stamped"] or slot["is_blocked"]:
                            continue
                        if slot["time_str"] != now_hm:
                            continue
                        key = f"{ds}_{slot['id']}_{slot['time_str']}"
                        if key in self.sent_keys:
                            continue
                        self.sent_keys.add(key)
                        if slot.get("carried_ml", 0) > 0:
                            title = f"💧 均分補水提醒！請喝 {slot['effective_ml']} ml（含均分 +{slot['carried_ml']} ml）"
                            msg = (
                                f"因先前時段（{', '.join(slot['carried_from'])}）無法喝水，"
                                f"水量已平均分配至剩餘次數，本次目標共 {slot['effective_ml']} ml，喝完記得打開水滴集點卡蓋章！"
                            )
                            prio = 4
                            tags = ["droplet"]
                        else:
                            title = f"💧 水滴提醒：該喝水囉！（{slot['effective_ml']} ml）"
                            msg = f"{slot['time_str']} · {slot['label'] or '定時喝水'} — 目標 {slot['effective_ml']} ml，喝完點一下集點蓋章！"
                            prio = 3
                            tags = ["droplet"]
                        send_ntfy_message(
                            settings["ntfy_server"],
                            settings["ntfy_topic"],
                            title,
                            msg,
                            priority=prio,
                            tags=tags,
                            token=settings["ntfy_token"],
                        )
                finally:
                    conn.close()
            except Exception:
                pass


class WaterDropHandler(BaseHTTPRequestHandler):
    server_version = "WaterDropCard/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # 簡潔紀錄至 stderr
        sys.stderr.write(f"[{now_local().strftime('%H:%M:%S')}] {self.address_string()} - {format % args}\n")

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _send_json(
        self,
        data: Any,
        status: int = 200,
        extra_headers: list[tuple[str, str]] | None = None,
    ) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
        extra_headers: list[tuple[str, str]] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _get_session_token(self) -> str | None:
        cookie_hdr = self.headers.get("Cookie", "")
        if not cookie_hdr:
            return None
        c = cookies.SimpleCookie()
        try:
            c.load(cookie_hdr)
        except Exception:
            return None
        morsel = c.get(SESSION_COOKIE_NAME)
        return morsel.value if morsel else None

    def _is_authenticated(self, conn: sqlite3.Connection) -> bool:
        token = self._get_session_token()
        if not token:
            return False
        row = conn.execute(
            "SELECT token, expires_at FROM sessions WHERE token = ?",
            (token,),
        ).fetchone()
        if not row:
            return False
        if row["expires_at"] < iso_now():
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            conn.commit()
            return False
        return True

    def _create_session_cookie(self, conn: sqlite3.Connection, remember: bool = True) -> tuple[str, str]:
        token = secrets.token_urlsafe(32)
        days = 30 if remember else 1
        expires_dt = now_local() + timedelta(days=days)
        conn.execute(
            "INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)",
            (token, iso_now(), expires_dt.isoformat(timespec="seconds")),
        )
        conn.commit()
        max_age = days * 86400
        cookie_val = f"{SESSION_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}"
        return ("Set-Cookie", cookie_val)

    def _clear_session_cookie(self, conn: sqlite3.Connection) -> tuple[str, str]:
        token = self._get_session_token()
        if token:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            conn.commit()
        return ("Set-Cookie", f"{SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")

    def _require_auth(self, conn: sqlite3.Connection) -> bool:
        if not self._is_authenticated(conn):
            self._send_json({"error": "尚未登入，請先輸入私人密碼。"}, status=401)
            return False
        return True

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path.startswith("/api/"):
            self._handle_api_get(path, qs)
            return

        # 靜態檔案服務
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        file_path = (STATIC_DIR / rel).resolve()
        if not str(file_path).startswith(str(STATIC_DIR.resolve())) or not file_path.is_file():
            file_path = STATIC_DIR / "index.html"
        ctype, _ = mimetypes.guess_type(str(file_path))
        if file_path.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif file_path.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif file_path.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif file_path.suffix == ".json":
            ctype = "application/json; charset=utf-8"
        elif file_path.suffix == ".svg":
            ctype = "image/svg+xml"
        else:
            ctype = ctype or "application/octet-stream"
        self._send_bytes(
            file_path.read_bytes(),
            ctype,
            extra_headers=[("Cache-Control", "no-cache")],
        )

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        self._handle_api_post(parsed.path)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        self._handle_api_put(parsed.path)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        self._handle_api_delete(parsed.path)

    def _handle_api_get(self, path: str, qs: dict[str, list[str]]) -> None:
        conn = get_conn()
        try:
            if path == "/api/auth/status":
                auth_row = conn.execute("SELECT display_name, created_at FROM app_auth WHERE id = 1").fetchone()
                has_pw = auth_row is not None
                authed = self._is_authenticated(conn) if has_pw else False
                s_row = conn.execute("SELECT gender FROM user_settings WHERE id = 1").fetchone()
                payload: dict[str, Any] = {
                    "has_password": has_pw,
                    "authenticated": authed,
                    "display_name": auth_row["display_name"] if auth_row else "水滴集點卡",
                    "gender": s_row["gender"] if s_row and s_row["gender"] else "",
                }
                if authed:
                    payload["settings"] = get_settings_dict(conn)
                self._send_json(payload)
                return

            if not self._require_auth(conn):
                return

            if path == "/api/bootstrap":
                date_s = (qs.get("date") or [today_str()])[0]
                check_and_unlock_milestones(conn, date_s)
                settings = get_settings_dict(conn)
                day = build_day_payload(conn, date_s)
                workday_slots = compute_effective_schedule(get_slots_for_mode(conn, "workday"), set())
                weekday_slots = compute_effective_schedule(get_slots_for_mode(conn, "weekday"), set())
                history = build_history_payload(conn, days=14)
                self._send_json(
                    {
                        "settings": settings,
                        "today": day,
                        "schedules": {
                            "workday": workday_slots,
                            "weekday": weekday_slots,
                        },
                        "history": history,
                        "server_time": now_local().strftime("%Y-%m-%d %H:%M:%S"),
                        "db_path": str(DB_PATH),
                    }
                )
                return

            if path == "/api/day":
                date_s = (qs.get("date") or [today_str()])[0]
                self._send_json(build_day_payload(conn, date_s))
                return

            if path == "/api/history":
                days = int((qs.get("days") or ["14"])[0])
                self._send_json(build_history_payload(conn, days=max(7, min(60, days))))
                return

            if path == "/api/preview/hidden-reward":
                self._send_json(
                    {
                        "streak_days": HIDDEN_STREAK_DAYS,
                        "milestone_points": HIDDEN_STREAK_DAYS,
                        "tier": 1,
                        "title": HIDDEN_REWARD_TITLE,
                        "note": HIDDEN_REWARD_NOTE,
                        "preview": True,
                    }
                )
                return

            if path == "/api/export/csv":
                rows = conn.execute(
                    "SELECT date_str, time_str, amount_ml, points, is_double, multiplier, mode, source, note, created_at FROM hydration_logs ORDER BY date_str DESC, time_str DESC, id DESC"
                ).fetchall()
                buf = io.StringIO()
                buf.write("\ufeff")  # UTF-8 BOM 方便 Excel 直接開啟不亂碼
                writer = csv.writer(buf)
                writer.writerow(["日期", "時間", "喝水量(ml)", "集點數", "均分補水", "倍率", "模式", "來源", "備註", "建立時間"])
                for r in rows:
                    writer.writerow(
                        [
                            r["date_str"],
                            r["time_str"],
                            r["amount_ml"],
                            r["points"],
                            "是" if r["is_double"] else "否",
                            f"x{r['multiplier']}",
                            r["mode"],
                            r["source"],
                            r["note"],
                            r["created_at"],
                        ]
                    )
                self._send_bytes(
                    buf.getvalue().encode("utf-8"),
                    "text/csv; charset=utf-8",
                    extra_headers=[
                        ("Content-Disposition", 'attachment; filename="water-drop-history.csv"'),
                        ("Cache-Control", "no-store"),
                    ],
                )
                return

            if path == "/api/export/json":
                settings = get_settings_dict(conn)
                logs = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM hydration_logs ORDER BY date_str DESC, time_str DESC, id DESC"
                    ).fetchall()
                ]
                workday_slots = get_slots_for_mode(conn, "workday")
                weekday_slots = get_slots_for_mode(conn, "weekday")
                body = json.dumps(
                    {
                        "exported_at": iso_now(),
                        "settings": settings,
                        "schedules": {"workday": workday_slots, "weekday": weekday_slots},
                        "hydration_logs": logs,
                    },
                    ensure_ascii=False,
                    indent=2,
                ).encode("utf-8")
                self._send_bytes(
                    body,
                    "application/json; charset=utf-8",
                    extra_headers=[
                        ("Content-Disposition", 'attachment; filename="water-drop-backup.json"'),
                        ("Cache-Control", "no-store"),
                    ],
                )
                return

            self._send_json({"error": "找不到指定的 API 端點"}, status=404)
        except Exception as exc:
            self._send_json({"error": f"伺服器錯誤：{exc}"}, status=500)
        finally:
            conn.close()

    def _handle_api_post(self, path: str) -> None:
        conn = get_conn()
        try:
            body = self._read_json()

            if path == "/api/auth/setup":
                existing = conn.execute("SELECT id FROM app_auth WHERE id = 1").fetchone()
                if existing is not None:
                    self._send_json({"error": "私人密碼已設定，請直接使用密碼登入。"}, status=400)
                    return
                password = str(body.get("password", "")).strip()
                display_name = str(body.get("display_name", "")).strip() or "我的私人水滴"
                gender = str(body.get("gender", "")).strip()
                if gender not in ("female", "male", "unspecified"):
                    gender = ""
                remember = bool(body.get("remember", True))
                if len(password) < 4:
                    self._send_json({"error": "密碼長度至少需要 4 個字元。"}, status=400)
                    return
                salt, pw_hash = hash_password(password)
                ts = iso_now()
                conn.execute(
                    "INSERT INTO app_auth (id, display_name, password_salt, password_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)",
                    (display_name, salt, pw_hash, ts, ts),
                )
                if gender:
                    conn.execute("UPDATE user_settings SET gender = ?, updated_at = ? WHERE id = 1", (gender, ts))
                conn.commit()
                cookie_hdr = self._create_session_cookie(conn, remember=remember)
                self._send_json(
                    {"ok": True, "display_name": display_name, "settings": get_settings_dict(conn)},
                    extra_headers=[cookie_hdr],
                )
                return

            if path == "/api/auth/login":
                auth_row = conn.execute("SELECT * FROM app_auth WHERE id = 1").fetchone()
                if auth_row is None:
                    self._send_json({"error": "尚未建立私人密碼，請先設定密碼。"}, status=400)
                    return
                password = str(body.get("password", "")).strip()
                gender = str(body.get("gender", "")).strip()
                remember = bool(body.get("remember", True))
                if not verify_password(password, auth_row["password_salt"], auth_row["password_hash"]):
                    self._send_json({"error": "密碼不正確，請重新輸入。"}, status=401)
                    return
                if gender in ("female", "male", "unspecified"):
                    conn.execute("UPDATE user_settings SET gender = ?, updated_at = ? WHERE id = 1", (gender, iso_now()))
                    conn.commit()
                cookie_hdr = self._create_session_cookie(conn, remember=remember)
                self._send_json(
                    {
                        "ok": True,
                        "display_name": auth_row["display_name"],
                        "settings": get_settings_dict(conn),
                    },
                    extra_headers=[cookie_hdr],
                )
                return

            if path == "/api/auth/logout":
                cookie_hdr = self._clear_session_cookie(conn)
                self._send_json({"ok": True}, extra_headers=[cookie_hdr])
                return

            if not self._require_auth(conn):
                return

            if path == "/api/auth/change-password":
                auth_row = conn.execute("SELECT * FROM app_auth WHERE id = 1").fetchone()
                current_pw = str(body.get("current_password", "")).strip()
                new_pw = str(body.get("new_password", "")).strip()
                display_name = str(body.get("display_name", "")).strip()
                if not verify_password(current_pw, auth_row["password_salt"], auth_row["password_hash"]):
                    self._send_json({"error": "目前密碼驗證失敗。"}, status=400)
                    return
                if new_pw and len(new_pw) < 4:
                    self._send_json({"error": "新密碼長度至少需要 4 個字元。"}, status=400)
                    return
                salt, pw_hash = (
                    hash_password(new_pw) if new_pw else (auth_row["password_salt"], auth_row["password_hash"])
                )
                new_name = display_name or auth_row["display_name"]
                conn.execute(
                    "UPDATE app_auth SET display_name = ?, password_salt = ?, password_hash = ?, updated_at = ? WHERE id = 1",
                    (new_name, salt, pw_hash, iso_now()),
                )
                conn.commit()
                self._send_json({"ok": True, "display_name": new_name})
                return

            if path == "/api/onboarding":
                weight_kg = float(body.get("weight_kg", 60.0))
                if not (20.0 <= weight_kg <= 250.0):
                    self._send_json({"error": "請輸入合理體重（20～250 kg）。"}, status=400)
                    return
                use_formula = bool(body.get("use_weight_formula", True))
                daily_goal_ml = (
                    round_ml(weight_kg * 50.0)
                    if use_formula
                    else max(500, int(body.get("daily_goal_ml", round_ml(weight_kg * 50.0))))
                )
                workday_start = str(body.get("workday_start_time", "08:30"))
                workday_interval = int(body.get("workday_interval_min", 60))
                workday_count = int(body.get("workday_slot_count", 8))
                weekday_start = str(body.get("weekday_start_time", "09:30"))
                weekday_interval = int(body.get("weekday_interval_min", 60))
                weekday_count = int(body.get("weekday_slot_count", 8))
                weekly_modes = body.get("weekly_modes") or DEFAULT_WEEKLY_MODES

                # 驗證時間格式
                parse_hhmm(workday_start)
                parse_hhmm(weekday_start)

                phase_config_in = body.get("phase_config")
                merged_phase_cfg = {
                    "workday": {
                        "before_work": {**DEFAULT_PHASE_CONFIG["workday"]["before_work"], **((phase_config_in or {}).get("workday", {}).get("before_work") or {})},
                        "during_work": {**DEFAULT_PHASE_CONFIG["workday"]["during_work"], **((phase_config_in or {}).get("workday", {}).get("during_work") or {})},
                        "after_work": {**DEFAULT_PHASE_CONFIG["workday"]["after_work"], **((phase_config_in or {}).get("workday", {}).get("after_work") or {})},
                    },
                    "weekday": {
                        **DEFAULT_PHASE_CONFIG["weekday"],
                        **((phase_config_in or {}).get("weekday") or {}),
                        "continuous": True,
                    },
                }

                conn.execute(
                    """
                    UPDATE user_settings
                    SET onboarded = 1,
                        weight_kg = ?,
                        daily_goal_ml = ?,
                        use_weight_formula = ?,
                        weekly_modes_json = ?,
                        phase_config_json = ?,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (
                        weight_kg,
                        daily_goal_ml,
                        1 if use_formula else 0,
                        json.dumps(weekly_modes, ensure_ascii=False),
                        json.dumps(merged_phase_cfg, ensure_ascii=False),
                        iso_now(),
                    ),
                )
                # 依三大時段設定重新產生上班日與平日排程
                for mode in ("workday", "weekday"):
                    conn.execute("DELETE FROM schedule_slots WHERE mode = ?", (mode,))
                    new_slots = generate_three_phase_slots(daily_goal_ml, merged_phase_cfg[mode], mode)
                    for s in new_slots:
                        conn.execute(
                            """
                            INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            """,
                            (mode, s["sort_order"], s["time_str"], s["base_ml"], s["label"], s["phase"], s["cannot_drink"]),
                        )
                    if new_slots:
                        conn.execute(
                            f"UPDATE user_settings SET {mode}_start_time = ?, {mode}_slot_count = ? WHERE id = 1",
                            (new_slots[0]["time_str"], len(new_slots)),
                        )
                conn.commit()
                self._send_json({"ok": True, "settings": get_settings_dict(conn)})
                return

            if path == "/api/stamps":
                date_s = str(body.get("date_str") or today_str())
                slot_id = int(body["slot_id"])
                day_info = build_day_payload(conn, date_s)
                target_slot = next((s for s in day_info["slots"] if s["id"] == slot_id), None)
                if target_slot is None:
                    self._send_json({"error": "找不到對應的集點時段。"}, status=404)
                    return
                if target_slot["stamped"]:
                    self._send_json({"error": "此時段已蓋章，資料永久保留不會重複蓋章。"}, status=409)
                    return
                if target_slot["is_blocked"]:
                    self._send_json({"error": "此時段已標記無法喝水，請先取消無法喝水標記再蓋章。"}, status=400)
                    return

                amount_ml = int(body.get("amount_ml") or target_slot["effective_ml"])
                multiplier = max(1, int(target_slot["multiplier"]))
                is_double = 0
                points = 1
                time_s = str(body.get("time_str") or now_local().strftime("%H:%M"))
                note = str(body.get("note") or "").strip()
                if not note:
                    carried = int(target_slot.get("carried_ml") or 0)
                    note = (
                        f"{target_slot['label'] or '定時喝水'}（含均分 +{carried}ml）"
                        if carried > 0
                        else (target_slot["label"] or f"{target_slot['time_str']} 定時喝水")
                    )

                cur = conn.execute(
                    """
                    INSERT INTO hydration_logs (
                        date_str, time_str, slot_id, mode, amount_ml, points,
                        is_double, multiplier, source, note, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'stamp', ?, ?)
                    """,
                    (
                        date_s,
                        time_s,
                        slot_id,
                        day_info["active_mode"],
                        amount_ml,
                        points,
                        is_double,
                        multiplier,
                        note,
                        iso_now(),
                    ),
                )
                conn.commit()
                unlocked_reward = check_and_unlock_milestones(conn, date_s)
                unlocked_hidden = check_and_unlock_hidden_rewards(conn, date_s)
                self._send_json(
                    {
                        "ok": True,
                        "log_id": cur.lastrowid,
                        "unlocked_reward": unlocked_reward,
                        "unlocked_hidden_reward": unlocked_hidden,
                        "today": build_day_payload(conn, date_s),
                    }
                )
                return

            if path == "/api/day/defer":
                date_s = str(body.get("date_str") or today_str())
                slot_id = int(body["slot_id"])
                defer = bool(body.get("defer", True))
                ov = conn.execute(
                    "SELECT mode_override, deferred_slot_ids_json FROM daily_overrides WHERE date_str = ?",
                    (date_s,),
                ).fetchone()
                deferred = set(json.loads(ov["deferred_slot_ids_json"])) if ov else set()
                mode_ov = ov["mode_override"] if ov else None
                if defer:
                    # 確保至少還有 1 個剩餘未蓋章時段可均分水量
                    cur_day = build_day_payload(conn, date_s)
                    remaining_other = [
                        s for s in cur_day["slots"]
                        if s["id"] != slot_id and not s["is_blocked"] and not s["stamped"]
                    ]
                    if not remaining_other:
                        self._send_json(
                            {"error": "這已經是今日最後一次尚未喝水的時段，已無其他剩餘次數可平均分配囉！"},
                            status=400,
                        )
                        return
                    deferred.add(slot_id)
                else:
                    deferred.discard(slot_id)
                conn.execute(
                    """
                    INSERT INTO daily_overrides (date_str, mode_override, deferred_slot_ids_json)
                    VALUES (?, ?, ?)
                    ON CONFLICT(date_str) DO UPDATE SET deferred_slot_ids_json = excluded.deferred_slot_ids_json
                    """,
                    (date_s, mode_ov, json.dumps(sorted(deferred))),
                )
                conn.commit()
                self._send_json({"ok": True, "today": build_day_payload(conn, date_s)})
                return

            if path == "/api/day/mode":
                date_s = str(body.get("date_str") or today_str())
                mode_override = body.get("mode_override")  # 'workday' | 'weekday' | 'off' | None
                if mode_override not in (None, "", "workday", "weekday", "off"):
                    self._send_json({"error": "無效的日期模式。"}, status=400)
                    return
                mode_val = mode_override if mode_override else None
                ov = conn.execute(
                    "SELECT deferred_slot_ids_json FROM daily_overrides WHERE date_str = ?",
                    (date_s,),
                ).fetchone()
                deferred_json = ov["deferred_slot_ids_json"] if ov else "[]"
                conn.execute(
                    """
                    INSERT INTO daily_overrides (date_str, mode_override, deferred_slot_ids_json)
                    VALUES (?, ?, ?)
                    ON CONFLICT(date_str) DO UPDATE SET mode_override = excluded.mode_override
                    """,
                    (date_s, mode_val, deferred_json),
                )
                conn.commit()
                self._send_json({"ok": True, "today": build_day_payload(conn, date_s)})
                return

            if path == "/api/logs":
                # 新增「額外喝水」或「補記先前喝水資訊」
                date_s = str(body.get("date_str") or today_str()).strip()
                datetime.strptime(date_s, "%Y-%m-%d")  # 驗證日期格式
                time_s = str(body.get("time_str") or now_local().strftime("%H:%M")).strip()
                parse_hhmm(time_s)
                amount_ml = int(body.get("amount_ml", 250))
                if not (10 <= amount_ml <= 5000):
                    self._send_json({"error": "喝水量請介於 10～5000 ml 之間。"}, status=400)
                    return
                source = str(body.get("source") or ("backfill" if date_s < today_str() else "extra"))
                if source not in ("extra", "backfill", "stamp"):
                    source = "backfill"
                is_double = 1 if bool(body.get("is_double", False)) else 0
                multiplier = int(body.get("multiplier", 2 if is_double else 1))
                points = int(body.get("points", 2 if is_double else 1))
                points = max(0, min(10, points))
                mode = str(body.get("mode") or source)
                note = str(body.get("note") or "").strip()
                if not note:
                    note = "補記先前喝水" if source == "backfill" else "額外補水"

                cur = conn.execute(
                    """
                    INSERT INTO hydration_logs (
                        date_str, time_str, slot_id, mode, amount_ml, points,
                        is_double, multiplier, source, note, created_at
                    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (date_s, time_s, mode, amount_ml, points, is_double, multiplier, source, note, iso_now()),
                )
                conn.commit()
                unlocked_reward = check_and_unlock_milestones(conn, date_s) if date_s == today_str() else None
                unlocked_hidden = check_and_unlock_hidden_rewards(conn, date_s) if date_s == today_str() else None
                self._send_json(
                    {
                        "ok": True,
                        "log_id": cur.lastrowid,
                        "unlocked_reward": unlocked_reward,
                        "unlocked_hidden_reward": unlocked_hidden,
                        "today": build_day_payload(conn, today_str()),
                        "history": build_history_payload(conn, days=14),
                    }
                )
                return

            if path == "/api/schedules/apply-phases":
                mode = str(body.get("mode", "workday"))
                if mode not in ("workday", "weekday"):
                    self._send_json({"error": "模式必須為 workday 或 weekday。"}, status=400)
                    return
                settings = get_settings_dict(conn)
                full_phase = dict(settings.get("phase_config") or DEFAULT_PHASE_CONFIG)
                mode_cfg_in = body.get("phase_config") or {}
                defaults = DEFAULT_PHASE_CONFIG[mode]
                if mode == "weekday":
                    merged_mode = {**defaults, **mode_cfg_in, "continuous": True}
                else:
                    merged_mode = {
                        "before_work": {**defaults["before_work"], **(mode_cfg_in.get("before_work") or {})},
                        "during_work": {**defaults["during_work"], **(mode_cfg_in.get("during_work") or {})},
                        "after_work": {**defaults["after_work"], **(mode_cfg_in.get("after_work") or {})},
                    }
                full_phase[mode] = merged_mode

                old_blocked_times = {s["time_str"] for s in get_slots_for_mode(conn, mode) if s["cannot_drink"]}
                new_slots = generate_three_phase_slots(int(settings["daily_goal_ml"]), merged_mode, mode)
                if not new_slots:
                    self._send_json({"error": "請至少開啟一個飲水時段並確認結束時間晚於開始時間。"}, status=400)
                    return

                conn.execute("DELETE FROM schedule_slots WHERE mode = ?", (mode,))
                for s in new_slots:
                    cannot = 1 if (mode == "workday" and s["time_str"] in old_blocked_times) else 0
                    conn.execute(
                        """
                        INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (mode, s["sort_order"], s["time_str"], s["base_ml"], s["label"], s["phase"], cannot),
                    )
                conn.execute(
                    f"""
                    UPDATE user_settings
                    SET phase_config_json = ?, {mode}_start_time = ?, {mode}_slot_count = ?, updated_at = ?
                    WHERE id = 1
                    """,
                    (
                        json.dumps(full_phase, ensure_ascii=False),
                        new_slots[0]["time_str"],
                        len(new_slots),
                        iso_now(),
                    ),
                )
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "settings": get_settings_dict(conn),
                        "slots": compute_effective_schedule(get_slots_for_mode(conn, mode), set()),
                        "today": build_day_payload(conn, today_str()),
                    }
                )
                return

            if path == "/api/schedules/regenerate":
                mode = str(body.get("mode", "workday"))
                if mode not in ("workday", "weekday"):
                    self._send_json({"error": "模式必須為 workday 或 weekday。"}, status=400)
                    return
                settings = get_settings_dict(conn)
                start_time = str(body.get("start_time") or settings[f"{mode}_start_time"])
                interval_min = int(body.get("interval_min") or settings[f"{mode}_interval_min"])
                slot_count = int(body.get("slot_count") or settings[f"{mode}_slot_count"])
                parse_hhmm(start_time)

                # 保留既有的 cannot_drink 索引位置（若次數相符）
                old_slots = get_slots_for_mode(conn, mode)
                old_blocked_idx = {i for i, s in enumerate(old_slots) if s["cannot_drink"]}

                new_slots = generate_slots_list(
                    start_time, interval_min, slot_count, int(settings["daily_goal_ml"]), mode
                )
                conn.execute("DELETE FROM schedule_slots WHERE mode = ?", (mode,))
                for idx, s in enumerate(new_slots):
                    cannot = 1 if (mode == "workday" and idx in old_blocked_idx) else 0
                    conn.execute(
                        """
                        INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, cannot_drink)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (mode, s["sort_order"], s["time_str"], s["base_ml"], s["label"], cannot),
                    )
                conn.execute(
                    f"""
                    UPDATE user_settings
                    SET {mode}_start_time = ?, {mode}_interval_min = ?, {mode}_slot_count = ?, updated_at = ?
                    WHERE id = 1
                    """,
                    (start_time, interval_min, slot_count, iso_now()),
                )
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "settings": get_settings_dict(conn),
                        "slots": compute_effective_schedule(get_slots_for_mode(conn, mode), set()),
                    }
                )
                return

            if path == "/api/ntfy/send":
                settings = get_settings_dict(conn)
                server_url = str(body.get("server_url") or settings["ntfy_server"] or "https://ntfy.sh")
                topic = str(body.get("topic") or settings["ntfy_topic"] or "").strip()
                token = str(body.get("token") if "token" in body else settings["ntfy_token"] or "")
                title = str(body.get("title") or "💧 水滴集點卡提醒")
                message = str(body.get("message") or "該喝水囉！記得打開水滴集點卡蓋章集點。")
                priority = int(body.get("priority", 3))
                tags = body.get("tags") or ["droplet"]
                delay = body.get("delay")
                click_url = str(body.get("click_url") or "https://windslee1021.github.io/water-drop-card/")

                ok, status_code, err_msg = send_ntfy_message(
                    server_url,
                    topic,
                    title,
                    message,
                    priority=priority,
                    tags=tags,
                    click_url=click_url,
                    delay=str(delay) if delay else None,
                    token=token,
                )
                if not ok:
                    self._send_json({"error": err_msg or "ntfy 推播發送失敗"}, status=400 if status_code == 400 else 502)
                    return
                self._send_json({"ok": True, "status": status_code})
                return

            if path == "/api/schedules/shift-start":
                # 變更「開始喝水時間」時自動順移現有時段（Gemini Turn 2 規格）
                mode = str(body.get("mode", "workday"))
                if mode not in ("workday", "weekday"):
                    self._send_json({"error": "無效模式"}, status=400)
                    return
                new_start = str(body.get("start_time", "08:30"))
                new_start_m = parse_hhmm(new_start)
                old_slots = get_slots_for_mode(conn, mode)
                if old_slots:
                    old_first_m = parse_hhmm(old_slots[0]["time_str"])
                    delta = new_start_m - old_first_m
                    for s in old_slots:
                        shifted = max(0, min(23 * 60 + 55, parse_hhmm(s["time_str"]) + delta))
                        conn.execute(
                            "UPDATE schedule_slots SET time_str = ? WHERE id = ?",
                            (format_hhmm(shifted), s["id"]),
                        )
                conn.execute(
                    f"UPDATE user_settings SET {mode}_start_time = ?, updated_at = ? WHERE id = 1",
                    (new_start, iso_now()),
                )
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "settings": get_settings_dict(conn),
                        "slots": compute_effective_schedule(get_slots_for_mode(conn, mode), set()),
                    }
                )
                return

            self._send_json({"error": "找不到指定的 API 端點"}, status=404)
        except ValueError as ve:
            self._send_json({"error": str(ve)}, status=400)
        except Exception as exc:
            self._send_json({"error": f"伺服器錯誤：{exc}"}, status=500)
        finally:
            conn.close()

    def _handle_api_put(self, path: str) -> None:
        conn = get_conn()
        try:
            if not self._require_auth(conn):
                return
            body = self._read_json()

            if path == "/api/settings":
                current = get_settings_dict(conn)
                weight_kg = float(body.get("weight_kg", current["weight_kg"]))
                use_formula = bool(body.get("use_weight_formula", current["use_weight_formula"]))
                if use_formula:
                    daily_goal_ml = round_ml(weight_kg * 50.0)
                else:
                    daily_goal_ml = max(500, int(body.get("daily_goal_ml", current["daily_goal_ml"])))
                sound_enabled = bool(body.get("sound_enabled", current["sound_enabled"]))
                weekly_modes = body.get("weekly_modes", current["weekly_modes"])
                ntfy_enabled = bool(body.get("ntfy_enabled", current["ntfy_enabled"]))
                ntfy_server = str(body.get("ntfy_server", current["ntfy_server"]) or "https://ntfy.sh").strip().rstrip("/")
                ntfy_topic = str(body.get("ntfy_topic", current["ntfy_topic"]) or "").strip()
                ntfy_token = str(body.get("ntfy_token", current["ntfy_token"]) or "").strip()
                rebalance = bool(body.get("rebalance_slots", False))

                conn.execute(
                    """
                    UPDATE user_settings
                    SET weight_kg = ?, daily_goal_ml = ?, use_weight_formula = ?,
                        sound_enabled = ?, weekly_modes_json = ?,
                        ntfy_enabled = ?, ntfy_server = ?, ntfy_topic = ?, ntfy_token = ?,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (
                        weight_kg,
                        daily_goal_ml,
                        1 if use_formula else 0,
                        1 if sound_enabled else 0,
                        json.dumps(weekly_modes, ensure_ascii=False),
                        1 if ntfy_enabled else 0,
                        ntfy_server,
                        ntfy_topic,
                        ntfy_token,
                        iso_now(),
                    ),
                )

                if rebalance:
                    phase_cfg = current.get("phase_config") or DEFAULT_PHASE_CONFIG
                    for mode in ("workday", "weekday"):
                        old_blocked = {s["time_str"] for s in get_slots_for_mode(conn, mode) if s["cannot_drink"]}
                        new_slots = generate_three_phase_slots(daily_goal_ml, phase_cfg.get(mode, DEFAULT_PHASE_CONFIG[mode]), mode)
                        if new_slots:
                            conn.execute("DELETE FROM schedule_slots WHERE mode = ?", (mode,))
                            for s in new_slots:
                                cannot = 1 if (mode == "workday" and s["time_str"] in old_blocked) else 0
                                conn.execute(
                                    """
                                    INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                                    VALUES (?, ?, ?, ?, ?, ?, ?)
                                    """,
                                    (mode, s["sort_order"], s["time_str"], s["base_ml"], s["label"], s["phase"], cannot),
                                )
                            conn.execute(
                                f"UPDATE user_settings SET {mode}_start_time = ?, {mode}_slot_count = ? WHERE id = 1",
                                (new_slots[0]["time_str"], len(new_slots)),
                            )

                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "settings": get_settings_dict(conn),
                        "today": build_day_payload(conn, today_str()),
                        "schedules": {
                            "workday": compute_effective_schedule(get_slots_for_mode(conn, "workday"), set()),
                            "weekday": compute_effective_schedule(get_slots_for_mode(conn, "weekday"), set()),
                        },
                    }
                )
                return

            if path == "/api/schedules":
                mode = str(body.get("mode", "workday"))
                if mode not in ("workday", "weekday"):
                    self._send_json({"error": "無效的排程模式"}, status=400)
                    return
                slots_in = body.get("slots") or []
                if not slots_in:
                    self._send_json({"error": "至少需保留一個喝水時段。"}, status=400)
                    return

                cleaned = []
                for idx, s in enumerate(slots_in):
                    t = str(s.get("time_str", "09:00")).strip()
                    parse_hhmm(t)
                    ml = max(50, min(2000, int(s.get("base_ml", 250))))
                    label = str(s.get("label", "")).strip() or f"第 {idx + 1} 次喝水"
                    phase = str(s.get("phase", "continuous" if mode == "weekday" else "during_work"))
                    if phase not in ("before_work", "during_work", "after_work", "continuous"):
                        phase = "continuous" if mode == "weekday" else "during_work"
                    cannot = 1 if bool(s.get("cannot_drink", False)) else 0
                    cleaned.append({"time_str": t, "base_ml": ml, "label": label, "phase": phase, "cannot_drink": cannot})

                cleaned.sort(key=lambda x: x["time_str"])
                conn.execute("DELETE FROM schedule_slots WHERE mode = ?", (mode,))
                for idx, s in enumerate(cleaned):
                    conn.execute(
                        """
                        INSERT INTO schedule_slots (mode, sort_order, time_str, base_ml, label, phase, cannot_drink)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (mode, idx, s["time_str"], s["base_ml"], s["label"], s["phase"], s["cannot_drink"]),
                    )
                # 同步更新該模式開始時間與次數
                conn.execute(
                    f"UPDATE user_settings SET {mode}_start_time = ?, {mode}_slot_count = ?, updated_at = ? WHERE id = 1",
                    (cleaned[0]["time_str"], len(cleaned), iso_now()),
                )
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "settings": get_settings_dict(conn),
                        "slots": compute_effective_schedule(get_slots_for_mode(conn, mode), set()),
                        "today": build_day_payload(conn, today_str()),
                    }
                )
                return

            if path.startswith("/api/logs/"):
                log_id = int(path.rsplit("/", 1)[-1])
                existing = conn.execute("SELECT * FROM hydration_logs WHERE id = ?", (log_id,)).fetchone()
                if not existing:
                    self._send_json({"error": "找不到該筆紀錄"}, status=404)
                    return
                date_s = str(body.get("date_str", existing["date_str"])).strip()
                datetime.strptime(date_s, "%Y-%m-%d")
                time_s = str(body.get("time_str", existing["time_str"])).strip()
                parse_hhmm(time_s)
                amount_ml = max(10, min(5000, int(body.get("amount_ml", existing["amount_ml"]))))
                points = max(0, min(10, int(body.get("points", existing["points"]))))
                note = str(body.get("note", existing["note"])).strip()
                conn.execute(
                    "UPDATE hydration_logs SET date_str = ?, time_str = ?, amount_ml = ?, points = ?, note = ? WHERE id = ?",
                    (date_s, time_s, amount_ml, points, note, log_id),
                )
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "today": build_day_payload(conn, today_str()),
                        "history": build_history_payload(conn, days=14),
                    }
                )
                return

            self._send_json({"error": "找不到指定的 API 端點"}, status=404)
        except ValueError as ve:
            self._send_json({"error": str(ve)}, status=400)
        except Exception as exc:
            self._send_json({"error": f"伺服器錯誤：{exc}"}, status=500)
        finally:
            conn.close()

    def _handle_api_delete(self, path: str) -> None:
        conn = get_conn()
        try:
            if not self._require_auth(conn):
                return
            if path.startswith("/api/logs/"):
                log_id = int(path.rsplit("/", 1)[-1])
                conn.execute("DELETE FROM hydration_logs WHERE id = ?", (log_id,))
                conn.commit()
                self._send_json(
                    {
                        "ok": True,
                        "today": build_day_payload(conn, today_str()),
                        "history": build_history_payload(conn, days=14),
                    }
                )
                return
            self._send_json({"error": "找不到指定的 API 端點"}, status=404)
        except Exception as exc:
            self._send_json({"error": f"伺服器錯誤：{exc}"}, status=500)
        finally:
            conn.close()


def run_server(host: str = "127.0.0.1", port: int = 8765) -> None:
    init_db()
    NtfyBackgroundDaemon().start()
    httpd = ThreadingHTTPServer((host, port), WaterDropHandler)
    print(f"💧 水滴集點卡 私人提醒 APP 模擬站已啟動：http://{host}:{port}", flush=True)
    print(f"📦 SQLite 資料庫位置：{DB_PATH}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止水滴集點卡伺服器。", flush=True)
    finally:
        httpd.server_close()


if __name__ == "__main__":
    port_arg = int(os.environ.get("WATER_DROP_PORT", sys.argv[1] if len(sys.argv) > 1 else "8765"))
    run_server(host="127.0.0.1", port=port_arg)
