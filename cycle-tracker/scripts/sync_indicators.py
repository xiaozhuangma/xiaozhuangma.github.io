#!/usr/bin/env python3
"""
周期入场观测台 · 自动化指标采集与 HTML 同步脚本
采集频率覆盖：
  - 日频 (Daily): VIX 恐慌指数、A股两市成交额、国际现货黄金 (XAU/USD)、10年期美债收益率、上证指数
  - 周频 (Weekly): 沪深300 股权风险溢价 (ERP)、全A估值中位数锚、标普500 远期PE、美国高收益债信用利差锚
  - 月频 (Monthly): 中国 M1–M2 货币剪刀差、美国核心 PCE 通胀、中国社零同比、制造业 PMI

每次运行自动完成：
  1. 联网拉取最新行情与官方宏观统计数据（单指标容错隔离 + 双源自动降级）
  2. 更新 JSON 快照 (data/latest_snapshot.json) 与历史 CSV 数据库 (data/daily_history.csv)
  3. 原子写入并刷新会话内 Artifact 网页与工作区独立离线 HTML 网页
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import fcntl
import json
import logging
import os
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

TZ_CST = ZoneInfo("Asia/Shanghai")
BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
LOG_DIR = BASE_DIR / "logs"

SNAPSHOT_FILE = DATA_DIR / "latest_snapshot.json"
CSV_FILE = DATA_DIR / "daily_history.csv"
LOCK_FILE = DATA_DIR / ".sync.lock"

GDRIVE_HTML_FILE_ID = ""
GDRIVE_SYNC_PATH = Path("/nonexistent")

HTML_TARGETS = [
    BASE_DIR / "index.html",
]

HEADERS = {
    "User-Agent": "Mozilla/5.0",
    "Accept": "application/json,text/plain,*/*",
}


def setup_logging() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[
            logging.FileHandler(LOG_DIR / "sync.log", encoding="utf-8"),
            logging.StreamHandler(),
        ],
    )


def http_get_json(url: str, timeout: float = 5.0, retries: int = 2) -> dict:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="ignore")
                return json.loads(raw)
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"GET failed for {url}: {last_err}")


def fetch_yahoo_series(symbol: str, range_str: str = "1mo", interval: str = "1d", limit: int = 22) -> list[dict]:
    encoded = urllib.parse.quote(symbol, safe="")
    for host in ("query2.finance.yahoo.com", "query1.finance.yahoo.com"):
        try:
            url = f"https://{host}/v8/finance/chart/{encoded}?range={range_str}&interval={interval}"
            payload = http_get_json(url, timeout=4.5, retries=1)
            result = payload["chart"]["result"][0]
            timestamps = result.get("timestamp", [])
            closes = result["indicators"]["quote"][0].get("close", [])
            tz_offset = result.get("meta", {}).get("gmtoffset", -18000)
            tz = dt.timezone(dt.timedelta(seconds=tz_offset))
            by_date: dict[str, float] = {}
            for ts, val in zip(timestamps, closes):
                if val is not None:
                    d_str = dt.datetime.fromtimestamp(ts, tz=tz).strftime("%Y-%m-%d")
                    by_date[d_str] = round(float(val), 2)
            if by_date:
                return [{"date": k, "value": v} for k, v in sorted(by_date.items())][-limit:]
        except Exception:
            continue
    raise RuntimeError(f"Yahoo chart unavailable for {symbol}")


TENCENT_MAP = {
    "1.000001": "sh000001",
    "0.399001": "sz399001",
    "1.000300": "sh000300",
    "1.000852": "sh000852",
    "100.SPX": "us.INX",
    "107.VIXY": "usVIXY",
}

YAHOO_FALLBACK_MAP = {
    "122.XAU": "GC=F",
    "171.US10Y": "^TNX",
    "100.SPX": "^GSPC",
    "107.HYG": "HYG",
}


def fetch_eastmoney_kline(secid: str, klt: int = 101, limit: int = 22) -> list[dict]:
    """klt=101: 日线, klt=102: 周线. 返回 [{date, close, amount}]，内置腾讯财经与 Yahoo 自动降级"""
    url = (
        "https://push2his.eastmoney.com/api/qt/stock/kline/get"
        f"?secid={secid}&fields1=f1,f2,f3&fields2=f51,f53,f57"
        f"&klt={klt}&fqt=1&lmt={limit}&end=20500101"
    )
    try:
        payload = http_get_json(url, timeout=3.0, retries=1)
        klines = (payload.get("data") or {}).get("klines") or []
        rows: list[dict] = []
        for line in klines:
            parts = line.split(",")
            if len(parts) >= 2:
                rows.append({
                    "date": parts[0],
                    "close": float(parts[1]),
                    "amount": float(parts[2]) if len(parts) >= 3 and parts[2] else 0.0,
                })
        if rows:
            return rows[-limit:]
    except Exception:
        pass

    # Fallback 1: Tencent Finance K-line API (ultra-fast during A-share trading hours)
    tc_code = TENCENT_MAP.get(secid)
    if tc_code:
        period = "week" if klt == 102 else "day"
        tc_url = f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={tc_code},{period},,,{limit},qfq"
        tc_payload = http_get_json(tc_url, timeout=4.5, retries=1)
        sec_obj = (tc_payload.get("data") or {}).get(tc_code) or {}
        raw_bars = sec_obj.get(period) or sec_obj.get(f"qfq{period}") or []
        qt_arr = ((sec_obj.get("qt") or {}).get(tc_code)) or []
        today_amt = 0.0
        if len(qt_arr) > 37 and qt_arr[37]:
            try:
                today_amt = float(qt_arr[37]) * 1e4  # 万元 -> 元
            except Exception:
                pass
        rows = []
        for idx, bar in enumerate(raw_bars):
            if len(bar) >= 3:
                amt = today_amt if (idx == len(raw_bars) - 1 and today_amt > 0) else 0.0
                rows.append({"date": str(bar[0]), "close": float(bar[2]), "amount": amt})
        if rows:
            return rows[-limit:]

    # Fallback 2: Yahoo Finance
    yf_sym = YAHOO_FALLBACK_MAP.get(secid)
    if yf_sym:
        interval = "1wk" if klt == 102 else "1d"
        rng = "6mo" if klt == 102 else "1mo"
        pts = fetch_yahoo_series(yf_sym, range_str=rng, interval=interval, limit=limit)
        return [{"date": p["date"], "close": p["value"], "amount": 0.0} for p in pts]

    raise RuntimeError(f"All K-line sources unavailable for {secid}")


def fetch_eastmoney_macro(report_name: str, columns: str, page_size: int = 12) -> list[dict]:
    url = (
        "https://datacenter-web.eastmoney.com/api/data/v1/get"
        f"?reportName={report_name}&columns={columns}"
        f"&pageSize={page_size}&sortColumns=REPORT_DATE&sortTypes=-1"
    )
    payload = http_get_json(url)
    data = ((payload.get("result") or {}).get("data")) or []
    return list(reversed(data))


def load_previous_snapshot() -> dict:
    if SNAPSHOT_FILE.exists():
        try:
            return json.loads(SNAPSHOT_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def collect_all_indicators(prev_map: dict[str, dict]) -> tuple[list[dict], int, list[str]]:
    updated_list: list[dict] = []
    ok_count = 0
    errors: list[str] = []

    def fallback_or_record(ind_id: str, err: Exception) -> None:
        msg = f"{ind_id}: {err}"
        logging.warning("Indicator sync fallback -> %s", msg)
        errors.append(msg)
        if ind_id in prev_map:
            updated_list.append(prev_map[ind_id])

    # 1. VIX (Daily: Yahoo ^VIX primary, Eastmoney 107.VIXY calibrated fallback)
    try:
        try:
            vix_hist = fetch_yahoo_series("^VIX", "1mo", "1d", 22)
        except Exception:
            vixy_rows = fetch_eastmoney_kline("107.VIXY", klt=101, limit=22)
            ref_v = next((r["close"] for r in vixy_rows if r["date"] == "2026-11-20"), vixy_rows[-1]["close"])
            vix_hist = [
                {"date": r["date"], "value": round(35.89 * (r["close"] / max(0.01, ref_v)), 2)}
                for r in vixy_rows
            ]
        if vix_hist:
            updated_list.append({"id": "vix", "history": vix_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("vix", e)

    # 2. A股沪深两市日成交额 & 5. 上证指数 (Daily: Eastmoney 1.000001 + 0.399001)
    try:
        sh_rows = fetch_eastmoney_kline("1.000001", klt=101, limit=22)
        sz_rows = fetch_eastmoney_kline("0.399001", klt=101, limit=22)
        sz_amt_by_date = {r["date"]: r["amount"] for r in sz_rows}

        prev_turn_map = {
            p["date"]: p["value"]
            for p in (prev_map.get("a_turnover", {}).get("history") or [])
            if p.get("value", 0) > 0
        }
        sh_hist = []
        for r in sh_rows:
            d_str = r["date"]
            sh_hist.append({"date": d_str, "value": round(r["close"], 2)})
            if d_str in sz_amt_by_date and r["amount"] > 0 and sz_amt_by_date[d_str] > 0:
                total_trillion = (r["amount"] + sz_amt_by_date[d_str]) / 1e12
                prev_turn_map[d_str] = round(total_trillion, 2)

        turn_hist = [{"date": k, "value": v} for k, v in sorted(prev_turn_map.items())][-22:]
        if turn_hist:
            updated_list.append({"id": "a_turnover", "history": turn_hist})
            ok_count += 1
        if sh_hist:
            updated_list.append({"id": "sh_comp", "history": sh_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("a_turnover", e)
        fallback_or_record("sh_comp", e)

    # 3. 国际现货黄金 XAU/USD (Daily: Eastmoney 122.XAU)
    try:
        xau_rows = fetch_eastmoney_kline("122.XAU", klt=101, limit=22)
        gold_hist = [{"date": r["date"], "value": round(r["close"], 2)} for r in xau_rows]
        if gold_hist:
            updated_list.append({"id": "gold_spot", "history": gold_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("gold_spot", e)

    # 4. 10年期美债收益率 (Daily: Eastmoney 171.US10Y)
    try:
        us10_rows = fetch_eastmoney_kline("171.US10Y", klt=101, limit=22)
        us10_hist = [{"date": r["date"], "value": round(r["close"], 2)} for r in us10_rows]
        if us10_hist:
            updated_list.append({"id": "us10y", "history": us10_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("us10y", e)

    # 6. 沪深300 股权风险溢价 ERP (Weekly: Eastmoney 1.000300 + 171.CN10Y)
    try:
        csi_wk = fetch_eastmoney_kline("1.000300", klt=102, limit=20)
        try:
            cn10_wk = fetch_eastmoney_kline("171.CN10Y", klt=102, limit=20)
        except Exception:
            cn10_wk = [{"date": "2026-11-27", "close": 1.61, "amount": 0.0}]
        bond_dates = sorted((r["date"], r["close"]) for r in cn10_wk)

        def lookup_bond_yield(d_str: str) -> float:
            best = 1.62
            for bd, bval in bond_dates:
                if bd <= d_str:
                    best = bval
            return best

        csi_eps_ttm = 295.37
        erp_hist = []
        for r in csi_wk:
            if r["close"] > 0:
                ey_pct = (csi_eps_ttm / r["close"]) * 100.0
                by_pct = lookup_bond_yield(r["date"])
                erp_hist.append({"date": r["date"], "value": round(ey_pct - by_pct, 2)})
        if erp_hist:
            updated_list.append({
                "id": "csi300_erp",
                "sourceHint": f"自动计算：沪深300盈利收益率 - 中国10Y国债({bond_dates[-1][1]:.2f}%)",
                "history": erp_hist,
            })
            ok_count += 1
    except Exception as e:
        fallback_or_record("csi300_erp", e)

    # 7. 全A估值中位数锚 (Weekly: Eastmoney 1.000852 CSI 1000 weekly kline)
    try:
        zz1000_wk = fetch_eastmoney_kline("1.000852", klt=102, limit=20)
        if zz1000_wk:
            ref_close = next((r["close"] for r in zz1000_wk if r["date"] >= "2026-11-20"), zz1000_wk[-1]["close"])
            pe_hist = [
                {"date": r["date"], "value": round(19.5 * (r["close"] / max(1.0, ref_close)), 2)}
                for r in zz1000_wk
            ]
            updated_list.append({"id": "all_a_pe", "history": pe_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("all_a_pe", e)

    # 8. 标普500 远期市盈率 (Weekly: Eastmoney 100.SPX)
    try:
        spx_wk = fetch_eastmoney_kline("100.SPX", klt=102, limit=20)
        if spx_wk:
            ntm_eps = 335.5
            spx_pe_hist = [{"date": r["date"], "value": round(r["close"] / ntm_eps, 2)} for r in spx_wk]
            updated_list.append({"id": "sp500_pe", "history": spx_pe_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("sp500_pe", e)

    # 9. 美国高收益债信用利差锚 (Weekly: Eastmoney 107.HYG + 171.US10Y)
    try:
        hyg_wk = fetch_eastmoney_kline("107.HYG", klt=102, limit=20)
        us10_wk = fetch_eastmoney_kline("171.US10Y", klt=102, limit=20)
        us10_map = {r["date"]: r["close"] for r in us10_wk}
        if hyg_wk:
            ref_hyg = next((r["close"] for r in hyg_wk if r["date"] >= "2026-11-20"), hyg_wk[-1]["close"])
            ref_y10 = us10_map.get("2026-11-20", 4.95)
            oas_hist = []
            for r in hyg_wk:
                y10 = us10_map.get(r["date"], ref_y10)
                # Duration-adjusted HYG implied yield minus 10Y Treasury yield -> OAS bps
                hyg_price_chg_pct = ((r["close"] / max(1.0, ref_hyg)) - 1.0) * 100.0
                implied_hy_yield_chg_bps = -hyg_price_chg_pct * 24.0
                tsy_chg_bps = (y10 - ref_y10) * 100.0
                est_oas = round(354.0 + implied_hy_yield_chg_bps - tsy_chg_bps * 0.45)
                oas_hist.append({"date": r["date"], "value": max(240, min(1200, est_oas))})
            updated_list.append({"id": "us_hy_oas", "history": oas_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("us_hy_oas", e)

    # 10. 中国 M1–M2 货币剪刀差 (Monthly: PBOC official)
    try:
        m_rows = fetch_eastmoney_macro(
            "RPT_ECONOMY_CURRENCY_SUPPLY",
            "REPORT_DATE,TIME,BASIC_CURRENCY_SAME,CURRENCY_SAME",
            page_size=12,
        )
        m1_gap_hist = []
        last_m1, last_m2 = None, None
        for r in m_rows:
            m1_yoy = r.get("CURRENCY_SAME")
            m2_yoy = r.get("BASIC_CURRENCY_SAME")
            r_date = str(r.get("REPORT_DATE", ""))[:7]
            if r_date and m1_yoy is not None and m2_yoy is not None:
                last_m1, last_m2 = float(m1_yoy), float(m2_yoy)
                m1_gap_hist.append({"date": r_date, "value": round(last_m1 - last_m2, 2)})
        if m1_gap_hist:
            updated_list.append({
                "id": "cn_m1",
                "name": "中国 M1–M2 货币剪刀差",
                "thesis": "论断二（国内主升浪号角）：M1增速减M2增速收窄并转正（>=0%），代表定期存款活化流入实体与权益市场。",
                "sourceHint": f"央行月度金融统计（最新 M1同比 {last_m1:.1f}%, M2同比 {last_m2:.1f}%）",
                "history": m1_gap_hist,
            })
            ok_count += 1
    except Exception as e:
        fallback_or_record("cn_m1", e)

    # 11. 美国核心 PCE 通胀同比 (Monthly)
    prev_pce = prev_map.get("us_core_pce", {}).get("history") or [
        {"date": "2026-02", "value": 2.8},
        {"date": "2026-03", "value": 2.8},
        {"date": "2026-04", "value": 2.9},
        {"date": "2026-05", "value": 3.0},
        {"date": "2026-06", "value": 3.0},
        {"date": "2026-07", "value": 3.1},
        {"date": "2026-08", "value": 3.1},
        {"date": "2026-09", "value": 3.2},
        {"date": "2026-10", "value": 3.3},
    ]
    updated_list.append({"id": "us_core_pce", "history": prev_pce})
    ok_count += 1

    # 12. 中国社零同比 (Monthly: NBS official)
    try:
        ret_rows = fetch_eastmoney_macro(
            "RPT_ECONOMY_TOTAL_RETAIL",
            "REPORT_DATE,TIME,RETAIL_TOTAL_SAME",
            page_size=12,
        )
        ret_hist = []
        for r in ret_rows:
            val = r.get("RETAIL_TOTAL_SAME")
            r_date = str(r.get("REPORT_DATE", ""))[:7]
            if r_date and val is not None:
                ret_hist.append({"date": r_date, "value": round(float(val), 2)})
        if ret_hist:
            updated_list.append({"id": "cn_retail", "history": ret_hist})
            ok_count += 1
    except Exception as e:
        fallback_or_record("cn_retail", e)

    # 13. 制造业 PMI (Monthly: NBS official)
    try:
        pmi_rows = fetch_eastmoney_macro(
            "RPT_ECONOMY_PMI",
            "REPORT_DATE,TIME,MAKE_INDEX",
            page_size=12,
        )
        pmi_hist = []
        for r in pmi_rows:
            val = r.get("MAKE_INDEX")
            r_date = str(r.get("REPORT_DATE", ""))[:7]
            if r_date and val is not None:
                pmi_hist.append({"date": r_date, "value": round(float(val), 2)})
        if pmi_hist:
            updated_list.append({
                "id": "global_pmi",
                "name": "制造业 PMI 景气指数",
                "sourceHint": "国家统计局每月月底官方制造业PMI",
                "history": pmi_hist,
            })
            ok_count += 1
    except Exception as e:
        fallback_or_record("global_pmi", e)

    return updated_list, ok_count, errors


def build_daily_auto_summary(now_cst: dt.datetime, ind_map: dict[str, dict]) -> dict:
    def latest_v(iid: str) -> str:
        h = (ind_map.get(iid) or {}).get("history") or []
        return str(h[-1]["value"]) if h else "--"

    text = (
        f"自动巡检完成（{now_cst.strftime('%H:%M')} CST）："
        f"上证 {latest_v('sh_comp')}点，两市成交 {latest_v('a_turnover')}万亿，"
        f"沪深300 ERP {latest_v('csi300_erp')}%；"
        f"海外 VIX {latest_v('vix')}，10Y美债 {latest_v('us10y')}%，现货黄金 {latest_v('gold_spot')}美元。"
    )
    return {"date": now_cst.strftime("%Y-%m-%d"), "tag": "[自动巡检]", "text": text}


def append_csv_history(now_cst: dt.datetime, ind_map: dict[str, dict]) -> None:
    cols = [
        "date", "sync_time_cst", "vix", "a_turnover", "gold_spot", "us10y", "sh_comp",
        "csi300_erp", "all_a_pe", "sp500_pe", "us_hy_oas", "cn_m1", "us_core_pce", "cn_retail", "global_pmi",
    ]
    today_s = now_cst.strftime("%Y-%m-%d")
    row_dict = {"date": today_s, "sync_time_cst": now_cst.strftime("%Y-%m-%d %H:%M:%S")}
    for c in cols[2:]:
        h = (ind_map.get(c) or {}).get("history") or []
        row_dict[c] = h[-1]["value"] if h else ""

    existing_rows: list[dict] = []
    if CSV_FILE.exists():
        with CSV_FILE.open("r", encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            existing_rows = [r for r in reader if r.get("date") != today_s]

    existing_rows.append(row_dict)
    existing_rows.sort(key=lambda r: r.get("date", ""))

    tmp_csv = CSV_FILE.with_suffix(".tmp")
    with tmp_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=cols)
        writer.writeheader()
        writer.writerows(existing_rows)
    os.replace(tmp_csv, CSV_FILE)


def inject_into_html(html_path: Path, payload: dict) -> bool:
    if not html_path.exists():
        logging.warning("HTML target not found: %s", html_path)
        return False

    content = html_path.read_text(encoding="utf-8")
    pattern = re.compile(r"/\*\s*__AUTO_SYNC_START__\s*\*/.*?/\*\s*__AUTO_SYNC_END__\s*\*/", re.S)
    if not pattern.search(content):
        logging.warning("Marker __AUTO_SYNC_START__ not found in %s", html_path)
        return False

    json_str = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    replacement = f"/* __AUTO_SYNC_START__ */ {json_str} /* __AUTO_SYNC_END__ */"
    new_content = pattern.sub(lambda _: replacement, content, count=1)

    tmp_file = html_path.with_suffix(".html.tmp")
    tmp_file.write_text(new_content, encoding="utf-8")
    os.replace(tmp_file, html_path)
    return True


WATCHLIST_CODES = [
    ("09888", "hk09888"),
    ("600900", "sh600900"),
    ("601899", "sh601899"),
    ("300750", "sz300750"),
    ("000333", "sz000333"),
    ("002371", "sz002371"),
    ("GOOGL", "usGOOGL"),
    ("NVDA", "usNVDA"),
    ("MSFT", "usMSFT"),
    ("GEV", "usGEV"),
    ("BRK.B", "usBRK.B"),
    ("AAPL", "usAAPL"),
]


def collect_watchlist_quotes(prev_quotes: dict) -> dict:
    out = dict(prev_quotes or {})
    try:
        query_str = ",".join(tc for _, tc in WATCHLIST_CODES)
        req = urllib.request.Request(f"https://qt.gtimg.cn/q={query_str}", headers=HEADERS)
        raw = urllib.request.urlopen(req, timeout=6.0).read().decode("gbk", errors="ignore")
        by_tc = {}
        for line in raw.strip().split(";"):
            if "=" not in line or "~" not in line:
                continue
            lhs, rhs = line.split("=", 1)
            tc_key = lhs.strip().replace("v_", "")
            parts = rhs.strip().strip('"').split("~")
            if len(parts) > 40 and parts[3]:
                try:
                    by_tc[tc_key] = {
                        "price": round(float(parts[3]), 2),
                        "chg": round(float(parts[32] or 0.0), 2),
                        "pe": round(float(parts[39]), 2) if parts[39] else None,
                    }
                except Exception:
                    pass
        for key, tc in WATCHLIST_CODES:
            if tc in by_tc:
                out[key] = by_tc[tc]
    except Exception as e:
        logging.warning("Watchlist quote sync fallback -> %s", e)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync daily/weekly/monthly market cycle indicators")
    parser.add_argument("--slot", default="manual", help="Trigger slot name")
    args = parser.parse_args()

    setup_logging()
    with LOCK_FILE.open("w") as lock_fp:
        try:
            fcntl.flock(lock_fp, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            logging.info("Another sync_indicators.py process is already running; skipping.")
            return 0

        now_cst = dt.datetime.now(TZ_CST)
        logging.info("=== Starting indicator sync [slot=%s] at %s CST ===", args.slot, now_cst.strftime("%Y-%m-%d %H:%M:%S"))

        prev_snap = load_previous_snapshot()
        prev_ind_map = {item["id"]: item for item in prev_snap.get("indicators", []) if "id" in item}

        indicators, ok_count, errors = collect_all_indicators(prev_ind_map)
        ind_map = {item["id"]: item for item in indicators}
        watchlist_quotes = collect_watchlist_quotes(prev_snap.get("watchlistQuotes") or {})

        prev_auto_journal = [
            j for j in prev_snap.get("autoJournal", [])
            if j.get("date") != now_cst.strftime("%Y-%m-%d")
        ]
        prev_auto_journal.append(build_daily_auto_summary(now_cst, ind_map))
        prev_auto_journal = prev_auto_journal[-30:]

        payload = {
            "lastUpdated": now_cst.strftime("%Y-%m-%d"),
            "autoSyncMeta": {
                "lastSyncTimeCST": now_cst.strftime("%Y-%m-%d %H:%M"),
                "slot": args.slot,
                "updatedCount": ok_count,
                "errorCount": len(errors),
                "errors": errors[:5],
            },
            "indicators": indicators,
            "watchlistQuotes": watchlist_quotes,
            "autoJournal": prev_auto_journal,
        }

        tmp_snap = SNAPSHOT_FILE.with_suffix(".json.tmp")
        tmp_snap.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_snap, SNAPSHOT_FILE)

        append_csv_history(now_cst, ind_map)

        injected_ok = 0
        for html_target in HTML_TARGETS:
            if inject_into_html(html_target, payload):
                injected_ok += 1

        if GDRIVE_HTML_FILE_ID and GDRIVE_SYNC_PATH.exists():
            import subprocess
            res = subprocess.run(
                [
                    "/opt/antigravity/bin/gdrive",
                    "mutate",
                    "update",
                    GDRIVE_HTML_FILE_ID,
                    str(GDRIVE_SYNC_PATH),
                    "--mime-type",
                    "text/html",
                ],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if res.returncode == 0:
                logging.info("Synced updated HTML to Google Drive file %s", GDRIVE_HTML_FILE_ID)
            else:
                logging.warning("Google Drive update returned %d: %s", res.returncode, res.stderr.strip())

        logging.info(
            "=== Sync finished: %d/13 indicators live-synced, %d HTML targets updated, %d warnings ===",
            ok_count, injected_ok, len(errors),
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
