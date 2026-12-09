/**
 * Portfolio Ledger v3 Controller
 * - Full-stack cloud sync via /api/* with automatic offline file:// fallback
 * - Live quotes (HK/A/US stocks, ETFs, FX) & daily mutual fund NAV / intraday estimate
 * - Time-Weighted Return (TWR) unit NAV, Max Drawdown, XIRR & real benchmark overlays
 * - Monthly P&L Review Calendar, FX Attribution, Target Deviation & Rebalance Calculator
 * - Structured Trade & Review Journal with live post-mortem verification
 */

(function () {
  'use strict';

  const DRAFT_KEY = 'wealth_dashboard_draft_v3';
  const BASE_HASH_KEY = 'wealth_dashboard_base_hash_v3';
  const portfolioStorage = window.PORTFOLIO_PRIVATE_STORAGE || localStorage;

  const SECTOR_COLORS = {
    '港股核心个股': '#1f3a5f',
    '防守弹药池': '#2a786c',
    'A股核心宽基': '#4c6fa8',
    '危机对冲': '#c2903c',
    '高股息盾牌': '#715c7e',
    '海外权益': '#7a8fa6',
    '硬科技卫星': '#b85c42',
    '港币现金弹药': '#67a692'
  };

  const FALLBACK_COLORS = [
    '#1f3a5f', '#2a786c', '#4c6fa8', '#c2903c',
    '#715c7e', '#b85c42', '#7a8fa6', '#67a692', '#8c6d53'
  ];

  const BENCH_META = {
    csi300: { name: '沪深300', color: '#c2903c' },
    hstech: { name: '恒生科技', color: '#715c7e' },
    ndx100: { name: '纳斯达克100', color: '#2a786c' }
  };

  const ACTION_LABELS = {
    dca: '定投/加仓',
    trim: '减仓/止盈',
    rebalance: '再平衡',
    note: '投资复盘',
    init: '初始建仓'
  };

  const MOOD_OPTIONS = ['冷静', '乐观', '谨慎', '焦虑', '恐慌', 'FOMO'];

  const ICONS = {
    plus: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
    camera: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`,
    save: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`,
    sun: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
    moon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
    check: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    scale: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M5 8h14M7 8l-3 7h6l-3-7zM17 8l-3 7h6l-3-7z"/></svg>`,
    lock: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`
  };

  let state = null;
  let diskSnapshotStr = '';
  let hasUnsavedChanges = false;
  let serverOnline = false;
  let schedulerInfo = null;
  let benchmarkData = null;
  let saveTimer = null;
  let fundSearchTimer = null;

  const ui = {
    trendScope: 'twr',        // 'twr' | 'global' | 'alipay'
    activeBenchmarks: ['csi300'],
    donutMode: 'global',      // 'global' | 'alipay' | 'currency' | 'target'
    attribMode: 'day',        // 'day' | 'pct' | 'amount'
    activeTab: 'all',         // 'all' | 'alipay' | 'hsbc' | 'review' | 'snapshots' | 'logs'
    activeDonutIdx: -1,
    donutSlices: [],
    donutTotal: 0,
    reviewMonth: '',          // 'YYYY-MM'
    logFilterType: 'all',
    logFilterHolding: 'all',
    logFilterMood: 'all',
    isRefreshing: false
  };

  /* -------------------- Utilities -------------------- */
  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getLocalDateStr(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function fmt(n, dec = 2) {
    return Number(n || 0).toLocaleString('zh-CN', {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec
    });
  }

  function fmtSigned(n, prefix = '', dec = 2) {
    const num = Number(n || 0);
    const sign = num > 0 ? '+' : (num < 0 ? '-' : '');
    return `${sign}${prefix}${fmt(Math.abs(num), dec)}`;
  }

  function fmtPct(n, signed = true, dec = 2) {
    const num = Number(n || 0);
    const sign = signed && num > 0 ? '+' : (num < 0 ? '-' : '');
    return `${sign}${Math.abs(num).toFixed(dec)}%`;
  }

  function splitMoney(n) {
    const fixed = Number(n || 0).toFixed(2);
    const [intPart, decPart] = fixed.split('.');
    return {
      intStr: Number(intPart).toLocaleString('zh-CN'),
      decStr: '.' + decPart
    };
  }

  function pnlClass(n) {
    if (n > 0.0001) return 'up';
    if (n < -0.0001) return 'down';
    return 'muted';
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(window.__toastTimer);
    window.__toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function ensureStateDefaults(obj) {
    obj.version = Math.max(3, Number(obj.version || 3));
    obj.market = obj.market || {};
    if (!obj.market.fxHkdToCny) obj.market.fxHkdToCny = 0.8505;
    if (!obj.market.initialFxHkdToCny) obj.market.initialFxHkdToCny = 0.8505;
    if (!obj.market.fxUsdToCny) obj.market.fxUsdToCny = 7.20;
    obj.settings = obj.settings || { theme: 'light', colorMode: 'cn' };
    obj.thresholds = obj.thresholds || { maxSingleWeightPct: 35, minDryPowderPct: 15 };
    obj.sectorTargets = obj.sectorTargets || {
      '港股核心个股': 25,
      '防守弹药池': 20,
      'A股核心宽基': 18,
      '高股息盾牌': 10,
      '危机对冲': 10,
      '海外权益': 10,
      '硬科技卫星': 5,
      '港币现金弹药': 2
    };
    obj.holdings = Array.isArray(obj.holdings) ? obj.holdings : [];
    obj.snapshots = Array.isArray(obj.snapshots) ? obj.snapshots : [];
    obj.logs = (Array.isArray(obj.logs) ? obj.logs : []).map((lg, idx) => ({
      id: lg.id || `log-legacy-${idx}-${lg.date || '0'}`,
      ...lg
    }));
    recalculateTwrSnapshots(obj.snapshots);
    return obj;
  }

  function recalculateTwrSnapshots(snaps) {
    if (!Array.isArray(snaps) || snaps.length === 0) return;
    snaps.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    let prev = null;
    for (let i = 0; i < snaps.length; i++) {
      const sn = snaps[i];
      const val = Number(sn.totalValueCny || 0);
      const prin = Number(sn.totalPrincipalCny || 0);
      const transit = Number(sn.inTransitCny || 0);
      if (i === 0) {
        sn.unitNav = 1.0;
        sn.netCashFlowCny = 0;
        if (sn.dayPnlCny === undefined) sn.dayPnlCny = Number((val - prin).toFixed(2));
        if (sn.dayReturnPct === undefined) sn.dayReturnPct = prin > 0 ? Number((((val - prin) / prin) * 100).toFixed(3)) : 0;
      } else {
        const prevVal = Number(prev.totalValueCny || 0);
        const prevPrin = Number(prev.totalPrincipalCny || 0);
        const prevNav = Number(prev.unitNav || 1.0);
        const netCf = Number((prin - prevPrin).toFixed(2));
        const denom = prevVal > 10 ? prevVal : Math.max(prevVal + netCf, 1);
        const periodPnl = Number((val - prevVal - netCf).toFixed(2));
        const periodRet = periodPnl / denom;
        sn.netCashFlowCny = netCf;
        sn.unitNav = Number(Math.max(0.01, prevNav * (1 + periodRet)).toFixed(6));
        sn.dayPnlCny = periodPnl;
        sn.dayReturnPct = Number((periodRet * 100).toFixed(3));
      }
      prev = sn;
    }
  }

  /* -------------------- Data Loading & Cloud Persistence -------------------- */
  async function initData() {
    // 1. Try cloud backend first when served over http(s)
    if (!window.PORTFOLIO_PRIVATE_STORAGE && (location.protocol === 'http:' || location.protocol === 'https:')) {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (res.ok) {
          const remote = await res.json();
          if (remote && Array.isArray(remote.holdings)) {
            state = ensureStateDefaults(remote);
            serverOnline = true;
            diskSnapshotStr = JSON.stringify(state);
            hasUnsavedChanges = false;
            return;
          }
        }
      } catch (err) {
        console.warn('Backend unavailable, falling back to local data:', err);
      }
    }

    // 2. Offline file:// fallback
    if (!window.PORTFOLIO_DATA) {
      alert('未能加载数据文件 data/portfolio-data.js，请确认文件路径完整。');
      return;
    }

    const diskData = ensureStateDefaults(deepClone(window.PORTFOLIO_DATA));
    diskSnapshotStr = JSON.stringify(diskData);
    try {
      const savedBaseHash = portfolioStorage.getItem(BASE_HASH_KEY);
      const savedDraft = portfolioStorage.getItem(DRAFT_KEY);
      if (savedDraft && savedBaseHash === diskSnapshotStr) {
        state = ensureStateDefaults(JSON.parse(savedDraft));
        hasUnsavedChanges = JSON.stringify(state) !== diskSnapshotStr;
      } else {
        state = deepClone(diskData);
        hasUnsavedChanges = false;
        portfolioStorage.setItem(BASE_HASH_KEY, diskSnapshotStr);
        portfolioStorage.removeItem(DRAFT_KEY);
      }
    } catch (err) {
      state = deepClone(diskData);
      hasUnsavedChanges = false;
    }
  }

  async function loadAuxiliaryData() {
    // Load static benchmarks immediately if bundled (e.g. GitHub Pages)
    if (window.BENCHMARKS_DATA && window.BENCHMARKS_DATA.benchmarks) {
      benchmarkData = window.BENCHMARKS_DATA;
      if (ui.trendScope === 'twr') renderTrendChart();
    }
    if (!serverOnline) return;
    try {
      const fromDate = state.inceptionDate || (state.snapshots[0] && state.snapshots[0].date) || '2026-10-21';
      const [schedRes, benchRes] = await Promise.all([
        fetch('/api/scheduler/status', { cache: 'no-store' }).catch(() => null),
        fetch(`/api/benchmarks?from=${encodeURIComponent(fromDate)}`, { cache: 'no-store' }).catch(() => null)
      ]);
      if (schedRes && schedRes.ok) {
        schedulerInfo = await schedRes.json();
        renderSyncPill();
        renderSecurityButton();
      }
      if (benchRes && benchRes.ok) {
        benchmarkData = await benchRes.json();
        if (ui.trendScope === 'twr') renderTrendChart();
      }
    } catch (err) {
      console.warn('Auxiliary fetch error:', err);
    }
  }

  function persistState(silent = false, immediate = false) {
    recalculateTwrSnapshots(state.snapshots);
    state.updatedAt = new Date().toISOString();

    if (serverOnline) {
      hasUnsavedChanges = true;
      render();
      const doPush = async () => {
        try {
          const res = await fetch('/api/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(state)
          });
          if (res.ok) {
            const d = await res.json();
            if (d.updatedAt) state.updatedAt = d.updatedAt;
            hasUnsavedChanges = false;
            renderSyncPill();
            if (!silent) showToast('已自动同步保存到服务端');
          } else {
            showToast('云端保存失败，请检查登录状态');
          }
        } catch (err) {
          showToast('网络异常，未能同步到服务端');
        }
      };
      clearTimeout(saveTimer);
      if (immediate) doPush();
      else saveTimer = setTimeout(doPush, 350);
      return;
    }

    // Static hosting / offline localStorage persistence
    hasUnsavedChanges = true;
    try {
      portfolioStorage.setItem(BASE_HASH_KEY, diskSnapshotStr);
      portfolioStorage.setItem(DRAFT_KEY, JSON.stringify(state));
    } catch (err) {}
    render();
    if (!silent) showToast('已保存到当前浏览器（如需跨设备同步请导出数据文件）');
  }

  function normalizeTencentSymClient(ticker, currency = 'HKD') {
    if (!ticker) return null;
    const t = String(ticker).trim();
    if (!t) return null;
    if (/^(hk|sh|sz|us|wh)[a-z0-9._-]+$/i.test(t)) return t.slice(0, 2).toLowerCase() + t.slice(2);
    const up = t.toUpperCase();
    if (up.endsWith('.HK')) return 'hk' + up.slice(0, -3).padStart(5, '0');
    if (up.endsWith('.SH') || up.endsWith('.SS')) return 'sh' + up.split('.')[0];
    if (up.endsWith('.SZ')) return 'sz' + up.split('.')[0];
    if (up.endsWith('.US')) return 'us' + up.slice(0, -3);
    if (/^[A-Z][A-Z0-9.-]{0,6}$/.test(up)) return 'us' + up;
    return null;
  }

  function loadTencentJsonp(symbols) {
    return new Promise((resolve, reject) => {
      const unique = [...new Set(symbols.filter(Boolean))];
      if (!unique.length) return resolve({});
      const script = document.createElement('script');
      script.src = `https://qt.gtimg.cn/q=${unique.join(',')}&_t=${Date.now()}`;
      script.charset = 'gbk';
      const timer = setTimeout(() => {
        script.remove();
        reject(new Error('实时行情加载超时'));
      }, 9000);
      script.onload = () => {
        clearTimeout(timer);
        const out = {};
        unique.forEach(sym => {
          const raw = window['v_' + sym];
          if (!raw) return;
          const parts = String(raw).split('~');
          if (sym.startsWith('wh') && parts.length >= 15) {
            const rate = parseFloat(parts[3]);
            const prev = parseFloat(parts[6]) || rate;
            const chg = parseFloat(parts[13]) || 0;
            if (rate > 0) out[sym] = { price: rate, prevClose: prev, changePct: chg, quoteDate: (parts[parts.length - 1] || '').slice(0, 10) };
          } else if (parts.length > 33) {
            const px = parseFloat(parts[3]) || parseFloat(parts[4]) || 0;
            const prev = parseFloat(parts[4]) || px;
            const chg = parseFloat(parts[32]) || 0;
            const rt = String(parts[30] || '');
            let qd = getLocalDateStr();
            const m1 = rt.match(/(\d{4})[-/](\d{2})[-/](\d{2})/);
            const m2 = rt.match(/^(\d{4})(\d{2})(\d{2})/);
            if (m1) qd = `${m1[1]}-${m1[2]}-${m1[3]}`;
            else if (m2) qd = `${m2[1]}-${m2[2]}-${m2[3]}`;
            if (px > 0) out[sym] = { price: px, prevClose: prev, changePct: chg, quoteDate: qd, quoteTime: rt };
          }
        });
        script.remove();
        resolve(out);
      };
      script.onerror = () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error('无法连接实时行情源'));
      };
      document.head.appendChild(script);
    });
  }

  async function refreshMarketClientSide() {
    const syms = ['whHKDCNY'];
    const stockMap = {};
    const proxyMap = {};
    state.holdings.forEach(h => {
      if (h.type === 'stock') {
        const s = normalizeTencentSymClient(h.ticker, h.currency);
        if (s) { stockMap[h.id] = s; syms.push(s); }
      } else if (h.type === 'fund' && h.proxyTicker) {
        const s = normalizeTencentSymClient(h.proxyTicker, 'CNY');
        if (s) { proxyMap[h.id] = s; syms.push(s); }
      }
    });

    const quotes = await loadTencentJsonp(syms);
    const fxQ = quotes['whHKDCNY'];
    if (fxQ && fxQ.price > 0) {
      state.market.prevFxHkdToCny = Number(fxQ.prevClose || state.market.fxHkdToCny).toFixed(4) * 1;
      state.market.fxHkdToCny = Number(fxQ.price.toFixed(4));
      state.market.fxChangePct = Number(fxQ.changePct.toFixed(2));
    }
    const fx = Number(state.market.fxHkdToCny || 0.8505);
    const prevFx = Number(state.market.prevFxHkdToCny || fx);
    let updated = 0;

    state.holdings.forEach(h => {
      if (h.type === 'stock' && stockMap[h.id] && quotes[stockMap[h.id]]) {
        const q = quotes[stockMap[h.id]];
        h.price = Number(q.price.toFixed(3));
        h.prevClose = Number(q.prevClose.toFixed(3));
        h.dayChangePct = Number(q.changePct.toFixed(2));
        h.quoteDate = q.quoteDate;
        h.priceSource = 'live';
        const curFx = h.currency === 'HKD' ? fx : 1;
        const curPrevFx = h.currency === 'HKD' ? prevFx : 1;
        h.dayPnlCny = Number((Number(h.shares || 0) * (h.price * curFx - h.prevClose * curPrevFx)).toFixed(2));
        updated++;
      } else if (h.type === 'cash' && h.currency === 'HKD') {
        h.dayChangePct = prevFx > 0 ? Number((((fx - prevFx) / prevFx) * 100).toFixed(2)) : 0;
        h.dayPnlCny = Number((Number(h.marketValue || 0) * (fx - prevFx)).toFixed(2));
      } else if (h.type === 'fund' && proxyMap[h.id] && quotes[proxyMap[h.id]]) {
        const pq = quotes[proxyMap[h.id]];
        const baseNav = Number(h.nav || 0);
        if (baseNav > 0 && pq.quoteDate && (!h.navDate || pq.quoteDate > h.navDate)) {
          const ratio = Number(h.proxyRatio || 0.95);
          const estPct = Number((pq.changePct * ratio).toFixed(2));
          const estNav = Number((baseNav * (1 + estPct / 100)).toFixed(4));
          h.estNav = estNav;
          h.estPct = estPct;
          h.dayChangePct = estPct;
          h.priceSource = 'estimate';
          if (Number(h.shares || 0) > 0 && h.autoNav !== false) {
            const confVal = Number(h.shares) * estNav;
            h.marketValue = Number((confVal + Number(h.inTransit || 0)).toFixed(2));
            h.dayPnlCny = Number((confVal - Number(h.shares) * baseNav).toFixed(2));
          }
          updated++;
        }
      }
    });

    const nowIso = new Date().toISOString();
    state.market.lastSyncAt = `${getLocalDateStr()}T${new Date().toTimeString().slice(0, 8)}+08:00`;
    state.market.syncMode = state.holdings.some(h => h.priceSource === 'estimate') ? 'estimate' : 'official';
    state.updatedAt = nowIso;
    render();
    showToast(`实时行情已刷新（${updated} 项 · HKD/CNY ${fx.toFixed(4)}）`);
  }

  async function refreshMarket(recordSnapshot = false, customNote = null) {
    if (window.PORTFOLIO_PRIVATE_STORAGE) {
      if (typeof window.PORTFOLIO_REFRESH_LATEST === 'function') {
        return window.PORTFOLIO_REFRESH_LATEST();
      }
      showToast('请重新载入并解锁页面，以加载最新数据');
      return;
    }
    if (ui.isRefreshing) return;
    ui.isRefreshing = true;
    const btn = document.getElementById('refresh-btn');
    if (btn) btn.classList.add('is-loading');

    try {
      if (!serverOnline) {
        await refreshMarketClientSide();
        return;
      }
      const res = await fetch('/api/market/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordSnapshot,
          note: customNote,
          source: recordSnapshot && customNote ? 'manual' : 'auto'
        })
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || '刷新失败');
      }
      const data = await res.json();
      state = ensureStateDefaults(data.state);
      hasUnsavedChanges = false;
      render();
      const rpt = data.report || {};
      const modeDesc = rpt.estimateFunds > 0
        ? `盘中估值 ${rpt.estimateFunds} 只 · 官方净值 ${rpt.officialFunds} 只`
        : `官方净值 ${rpt.officialFunds} 只`;
      showToast(
        recordSnapshot
          ? `已同步最新行情并保存今日快照（${modeDesc}）`
          : `行情已更新 · ${modeDesc} · HKD/CNY ${Number(rpt.fxHkdToCny || 0).toFixed(4)}`
      );
      loadAuxiliaryData();
    } catch (err) {
      showToast('刷新行情失败：' + err.message);
    } finally {
      ui.isRefreshing = false;
      if (btn) btn.classList.remove('is-loading');
    }
  }

  function buildDataFileContent(dataObj) {
    return `/**\n * ============================================================\n *  个人投资仓位数据文件 (Portfolio Data Source v3)\n * ============================================================\n *  导出时间：${getLocalDateStr()} ${new Date().toTimeString().slice(0, 8)}\n * ============================================================\n */\n\nwindow.PORTFOLIO_DATA = ${JSON.stringify(dataObj, null, 2)};\n`;
  }

  async function saveToDataFile() {
    const content = buildDataFileContent(state);
    const blob = new Blob([content], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'portfolio-data.js';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('已导出最新 portfolio-data.js');
  }

  function exportJsonBackup() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `portfolio-backup-${getLocalDateStr()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('JSON 备份已导出');
  }

  function importJsonBackup(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const parsed = JSON.parse(e.target.result);
        if (!Array.isArray(parsed.holdings)) throw new Error('缺少 holdings 字段');
        state = ensureStateDefaults(parsed);
        closeDrawer();
        persistState(false, true);
        showToast('已从 JSON 恢复数据');
      } catch (err) {
        alert('导入失败：' + err.message);
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  }

  /* -------------------- Core Portfolio & Review Math -------------------- */
  function fxRateOf(currency) {
    if (currency === 'HKD') return Number(state.market.fxHkdToCny || 0.8505);
    if (currency === 'USD') return Number(state.market.fxUsdToCny || 7.20);
    return 1;
  }

  function costFxOf(h) {
    if (h.currency === 'CNY') return 1;
    if (h.avgFxCost) return Number(h.avgFxCost);
    if (h.currency === 'HKD') return Number(state.market.initialFxHkdToCny || 0.8505);
    if (h.currency === 'USD') return Number(state.market.initialFxUsdToCny || fxRateOf('USD'));
    return 1;
  }

  function effectivePriceOf(h) {
    if (h.type === 'stock') return Number(h.price || 0);
    if (h.type === 'fund') return Number(h.estNav || h.nav || 0);
    return 1;
  }

  function computeHolding(h) {
    const fx = fxRateOf(h.currency || 'CNY');
    const costFx = costFxOf(h);
    let valNative = 0;
    let prinNative = 0;
    let inTransitNative = 0;

    if (h.type === 'stock') {
      valNative = Number(h.shares || 0) * Number(h.price || 0);
      prinNative = Number(h.shares || 0) * Number(h.avgCost || 0);
    } else if (h.type === 'cash') {
      valNative = Number(h.marketValue || 0);
      prinNative = h.principal !== undefined ? Number(h.principal) : valNative;
    } else {
      valNative = Number(h.marketValue || 0);
      prinNative = Number(h.principal || 0);
      inTransitNative = Number(h.inTransit || 0);
    }

    const valCny = valNative * fx;
    const prinCny = prinNative * costFx;
    const inTransitCny = inTransitNative * fx;
    const pnlNative = valNative - prinNative;
    const pnlCny = valCny - prinCny;
    const assetPnlCny = pnlNative * fx;
    const fxPnlCny = (h.currency && h.currency !== 'CNY') ? prinNative * (fx - costFx) : 0;

    const confirmedPrinNative = Math.max(0, prinNative - inTransitNative);
    const rateBase = confirmedPrinNative > 0 ? confirmedPrinNative : prinNative;
    const yieldPct = (h.type === 'cash' || rateBase <= 0) ? 0 : (pnlNative / rateBase) * 100;

    const dayChangePct = Number(h.dayChangePct || 0);
    const dayPnlCny = Number(h.dayPnlCny || 0);

    return {
      ...h,
      fx,
      costFx,
      valNative,
      prinNative,
      inTransitNative,
      pnlNative,
      valCny,
      prinCny,
      inTransitCny,
      pnlCny,
      assetPnlCny,
      fxPnlCny,
      yieldPct,
      dayChangePct,
      dayPnlCny,
      effectiveNav: effectivePriceOf(h)
    };
  }

  function computeXirr(snapshots, currentVal) {
    if (!snapshots || snapshots.length < 2) return null;
    const ordered = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
    const startTs = new Date(ordered[0].date + 'T00:00:00').getTime();
    const endDateStr = ordered[ordered.length - 1].date;
    const endTs = Math.max(new Date(endDateStr + 'T00:00:00').getTime(), Date.now());
    const days = (endTs - startTs) / 86400000;
    if (days < 14) return null;

    const flows = [{ amount: -Number(ordered[0].totalPrincipalCny || ordered[0].totalValueCny), t: 0 }];
    for (let i = 1; i < ordered.length; i++) {
      const cf = Number(ordered[i].totalPrincipalCny || 0) - Number(ordered[i - 1].totalPrincipalCny || 0);
      if (Math.abs(cf) > 0.01) {
        const dt = (new Date(ordered[i].date + 'T00:00:00').getTime() - startTs) / (86400000 * 365);
        flows.push({ amount: -cf, t: Math.max(0, dt) });
      }
    }
    flows.push({ amount: currentVal, t: days / 365 });

    // Robust bisection XIRR (guaranteed convergence over [-99%, +500%])
    const npv = rate => flows.reduce((acc, fl) => acc + fl.amount / Math.pow(1 + rate, fl.t), 0);
    let lo = -0.99;
    let hi = 5.0;
    let fLo = npv(lo);
    let fHi = npv(hi);
    if (fLo * fHi > 0) return null;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      const fMid = npv(mid);
      if (Math.abs(fMid) < 1e-4) { lo = hi = mid; break; }
      if (fLo * fMid <= 0) { hi = mid; fHi = fMid; }
      else { lo = mid; fLo = fMid; }
    }
    return { pct: ((lo + hi) / 2) * 100, days: Math.round(days) };
  }

  function computeSummary() {
    const items = state.holdings.map(computeHolding);
    const alipayItems = items.filter(x => x.account === 'alipay');
    const hsbcItems = items.filter(x => x.account === 'hsbc');

    const totalVal = items.reduce((s, x) => s + x.valCny, 0);
    const totalPrin = items.reduce((s, x) => s + x.prinCny, 0);
    const totalPnl = items.reduce((s, x) => s + x.pnlCny, 0);
    const totalInTransit = items.reduce((s, x) => s + x.inTransitCny, 0);
    const totalConfirmedPrin = Math.max(0, totalPrin - totalInTransit);
    const dayPnlCny = items.reduce((s, x) => s + x.dayPnlCny, 0);
    const prevBase = totalVal - totalInTransit - dayPnlCny;
    const dayReturnPct = prevBase > 0 ? (dayPnlCny / prevBase) * 100 : 0;

    const fxPnlCny = items.reduce((s, x) => s + x.fxPnlCny, 0);
    const assetPnlCny = items.reduce((s, x) => s + x.assetPnlCny, 0);

    const alipayVal = alipayItems.reduce((s, x) => s + x.valCny, 0);
    const alipayPrin = alipayItems.reduce((s, x) => s + x.prinCny, 0);
    const alipayPnl = alipayItems.reduce((s, x) => s + x.pnlCny, 0);
    const alipayDayPnl = alipayItems.reduce((s, x) => s + x.dayPnlCny, 0);

    const hsbcVal = hsbcItems.reduce((s, x) => s + x.valCny, 0);
    const hsbcPrin = hsbcItems.reduce((s, x) => s + x.prinCny, 0);
    const hsbcPnl = hsbcItems.reduce((s, x) => s + x.pnlCny, 0);
    const hsbcFxPnl = hsbcItems.reduce((s, x) => s + x.fxPnlCny, 0);
    const hsbcStockPnl = hsbcItems.reduce((s, x) => s + x.assetPnlCny, 0);

    const dryPowder = items
      .filter(x => x.type === 'cash' || (x.sector && (x.sector.includes('弹药') || x.sector.includes('现金'))) || x.name.includes('短债'))
      .reduce((s, x) => s + x.valCny, 0);

    // Unified denominator: exclude in-transit funds so total yield matches per-fund yield
    const yieldBase = totalConfirmedPrin > 0 ? totalConfirmedPrin : totalPrin;
    const totalYieldPct = yieldBase > 0 ? (totalPnl / yieldBase) * 100 : 0;
    const sorted = [...items].sort((a, b) => b.valCny - a.valCny);

    // Compute live TWR Unit NAV & Max Drawdown from snapshots
    const snaps = [...(state.snapshots || [])].sort((a, b) => a.date.localeCompare(b.date));
    const navSeries = snaps.map(sn => Number(sn.unitNav || 1.0));
    let currentUnitNav = navSeries.length ? navSeries[navSeries.length - 1] : 1.0;

    if (snaps.length > 0) {
      const last = snaps[snaps.length - 1];
      const todayStr = getLocalDateStr();
      if (last.date < todayStr || Math.abs(totalVal - Number(last.totalValueCny || 0)) > 0.5) {
        const netCf = totalPrin - Number(last.totalPrincipalCny || 0);
        const deltaTransit = Math.max(0, totalInTransit - Number(last.inTransitCny || 0));
        const activeCf = netCf - Math.min(Math.max(0, netCf), deltaTransit);
        const denom = Math.max(1, Number(last.totalValueCny || 0) + 0.5 * activeCf);
        const ret = (totalVal - Number(last.totalValueCny || 0) - netCf) / denom;
        currentUnitNav = Math.max(0.01, currentUnitNav * (1 + ret));
        navSeries.push(currentUnitNav);
      }
    }

    let peak = 0;
    let maxDrawdownPct = 0;
    for (const v of navSeries) {
      if (v > peak) peak = v;
      if (peak > 0) {
        const dd = ((v - peak) / peak) * 100;
        if (dd < maxDrawdownPct) maxDrawdownPct = dd;
      }
    }
    const currentDdPct = peak > 0 ? ((currentUnitNav - peak) / peak) * 100 : 0;
    const twrPct = (currentUnitNav - 1) * 100;
    const xirr = computeXirr(snaps, totalVal);

    return {
      items, alipayItems, hsbcItems,
      totalVal, totalPrin, totalConfirmedPrin, totalPnl, totalInTransit, totalYieldPct,
      dayPnlCny, dayReturnPct, fxPnlCny, assetPnlCny,
      alipayVal, alipayPrin, alipayPnl, alipayDayPnl,
      hsbcVal, hsbcPrin, hsbcPnl, hsbcFxPnl, hsbcStockPnl,
      dryPowder,
      topHolding: sorted[0] || null,
      currentUnitNav, twrPct, maxDrawdownPct, currentDdPct, xirr
    };
  }

  /* -------------------- Appearance & Topbar -------------------- */
  function applyAppearance() {
    const theme = (state.settings && state.settings.theme) || 'light';
    const colorMode = (state.settings && state.settings.colorMode) || 'cn';
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-color-mode', colorMode);

    const themeBtn = document.getElementById('theme-btn');
    if (themeBtn) themeBtn.innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;

    const colorBtn = document.getElementById('color-btn');
    if (colorBtn) colorBtn.textContent = colorMode === 'intl' ? '绿涨红跌' : '红涨绿跌';
  }

  function toggleTheme() {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    persistState(true, true);
  }

  function toggleColorMode() {
    state.settings.colorMode = state.settings.colorMode === 'intl' ? 'cn' : 'intl';
    persistState(true, true);
  }

  function renderSecurityButton() {
    const btn = document.getElementById('security-btn');
    if (!btn) return;
    const on = Boolean(schedulerInfo && schedulerInfo.authEnabled);
    btn.classList.toggle('auth-on', on);
    btn.title = on ? '已开启访问密码保护 · 点击管理设置' : '定时更新、数据备份与访问密码设置';
  }

  function renderSyncPill() {
    const pill = document.getElementById('sync-pill');
    if (!pill) return;
    pill.classList.toggle('dirty', hasUnsavedChanges);
    const syncTime = state.market && state.market.lastSyncAt
      ? state.market.lastSyncAt.slice(5, 16).replace('T', ' ')
      : '';
    const isHostedStatic = !serverOnline && (location.protocol === 'http:' || location.protocol === 'https:');

    if (serverOnline) {
      const autoLabel = (state.market && state.market.autoSyncEnabled === false) ? '定时已停' : '每日自动更新';
      pill.innerHTML = hasUnsavedChanges
        ? `<span class="sync-dot"></span>正在同步至云端...`
        : `<span class="sync-dot"></span>${autoLabel}${syncTime ? ' · ' + syncTime : ''}`;
    } else if (isHostedStatic) {
      pill.innerHTML = hasUnsavedChanges
        ? `<span class="sync-dot"></span>本地已修改 · 点此导出备份`
        : `<span class="sync-dot"></span>7×24 云端自动更新${syncTime ? ' · ' + syncTime : ''}`;
    } else {
      pill.innerHTML = hasUnsavedChanges
        ? `<span class="sync-dot"></span>离线未导出 · 点此保存`
        : `<span class="sync-dot"></span>离线模式 · portfolio-data.js`;
    }
  }

  function renderTickerBar() {
    const bar = document.getElementById('ticker-bar');
    if (!bar) return;
    const fxVal = Number(state.market.fxHkdToCny || 0.8505);
    const fxChg = Number(state.market.fxChangePct || 0);
    const stocks = state.holdings.filter(h => h.type === 'stock');

    const stockHtml = stocks.map(st => {
      const shortCode = (st.ticker || st.name).replace(/^0/, '');
      const chg = Number(st.dayChangePct || 0);
      return `
        <span class="ticker-divider"></span>
        <label class="ticker-item" title="${esc(st.name)} · 点击数字可直接修改现价">
          <span>${esc(shortCode)}</span>
          <input class="ticker-input" data-stock-id="${esc(st.id)}" type="number" step="0.05" min="0" value="${Number(st.price || 0).toFixed(2)}" />
          ${chg ? `<span class="ticker-chg num ${pnlClass(chg)}">${fmtPct(chg, true, 1)}</span>` : ''}
        </label>
      `;
    }).join('');

    bar.innerHTML = `
      <label class="ticker-item" title="1 港元兑人民币实时汇率">
        <span>HKD/CNY</span>
        <input id="fx-input" class="ticker-input" type="number" step="0.0001" min="0.1" value="${fxVal.toFixed(4)}" />
        ${fxChg ? `<span class="ticker-chg num ${pnlClass(fxChg)}">${fmtPct(fxChg, true, 2)}</span>` : ''}
      </label>
      ${stockHtml}
    `;

    const fxEl = document.getElementById('fx-input');
    if (fxEl) {
      fxEl.addEventListener('change', e => {
        const v = parseFloat(e.target.value);
        if (v > 0) {
          state.market.fxHkdToCny = v;
          persistState();
        }
      });
    }
    bar.querySelectorAll('input[data-stock-id]').forEach(inp => {
      inp.addEventListener('change', e => {
        const v = parseFloat(e.target.value);
        const h = state.holdings.find(x => x.id === inp.dataset.stockId);
        if (h && v >= 0) {
          h.price = v;
          persistState();
        }
      });
    });
  }

  /* -------------------- Render Orchestrator -------------------- */
  function render() {
    applyAppearance();
    renderSyncPill();
    renderSecurityButton();
    renderTickerBar();
    const s = computeSummary();
    renderHero(s);
    renderTrendChart();
    renderAllocation(s);
    renderAttribution(s);
    renderWorkspace(s);
  }

  /* -------------------- Section 1: Hero Wealth Canvas -------------------- */
  function renderHero(s) {
    const m = splitMoney(s.totalVal);
    const alipayPct = s.totalVal > 0 ? (s.alipayVal / s.totalVal) * 100 : 0;
    const hsbcPct = s.totalVal > 0 ? (s.hsbcVal / s.totalVal) * 100 : 0;
    const dryPct = s.totalVal > 0 ? (s.dryPowder / s.totalVal) * 100 : 0;
    const pCls = pnlClass(s.totalPnl);
    const dCls = pnlClass(s.dayPnlCny);

    const hsbcCashCny = s.hsbcItems.filter(x => x.type === 'cash').reduce((a, b) => a + b.valCny, 0);
    const hsbcEquityPct = s.totalVal > 0 ? ((s.hsbcVal - hsbcCashCny) / s.totalVal) * 100 : 0;
    const alipayRiskPct = Math.max(0, 100 - hsbcEquityPct - dryPct);

    const mode = (state.market && state.market.syncMode) || 'official';
    const syncTimeShort = (state.market && state.market.lastSyncAt) ? state.market.lastSyncAt.slice(5, 16).replace('T', ' ') : '';
    const modeTag = mode === 'estimate'
      ? `<span class="live-mode-tag est">盘中估值 · ${esc(syncTimeShort)}</span>`
      : `<span class="live-mode-tag official">官方净值 · ${esc(syncTimeShort)}</span>`;

    const xirrDisplay = s.xirr
      ? `<span class="${pnlClass(s.xirr.pct)}">${fmtPct(s.xirr.pct, true, 1)}</span>`
      : `<span class="muted">建仓期</span>`;

    document.getElementById('hero-left').innerHTML = `
      <div>
        <div class="hero-eyebrow-row">
          <div class="eyebrow">总资产净值 · CNY</div>
          ${modeTag}
        </div>
        <div class="hero-networth-row num">
          <span class="hero-currency">¥</span>
          <span class="hero-int">${m.intStr}</span>
          <span class="hero-dec">${m.decStr}</span>
        </div>
        <div class="hero-pnl-line num">
          <span class="return-tag day-tag ${dCls === 'muted' ? 'neutral' : dCls}">今日 ${fmtSigned(s.dayPnlCny, '¥')} (${fmtPct(s.dayReturnPct)})</span>
          <span class="return-tag ${pCls}">累计 ${fmtSigned(s.totalPnl, '¥')} (${fmtPct(s.totalYieldPct)}${s.totalInTransit > 0 ? ' 剔除在途' : ''})</span>
          <span class="muted">本金 ¥${fmt(s.totalPrin)}</span>
          ${s.totalInTransit > 0 ? `<span class="transit-tag">在途 +¥${fmt(s.totalInTransit, 0)}</span>` : ''}
        </div>

        <div class="review-kpi-strip num">
          <div class="review-kpi" title="剔除定投进出金干扰后的真实组合单位净值（建仓日 = 1.0000）">
            <span class="review-kpi-label">组合净值 (TWR)</span>
            <span class="review-kpi-val ${pnlClass(s.twrPct)}">${s.currentUnitNav.toFixed(4)} <span style="font-size:11px;font-weight:500">(${fmtPct(s.twrPct, true, 1)})</span></span>
          </div>
          <div class="review-kpi" title="基于组合单位净值计算的历史峰值最大回撤">
            <span class="review-kpi-label">最大回撤</span>
            <span class="review-kpi-val ${s.maxDrawdownPct < -0.01 ? 'down' : 'muted'}">${s.maxDrawdownPct.toFixed(2)}%</span>
          </div>
          <div class="review-kpi" title="考虑每笔加仓时间权重的内部年化收益率 (XIRR)${s.xirr ? ` · 已运行 ${s.xirr.days} 天` : ''}">
            <span class="review-kpi-label">年化 XIRR${s.xirr ? ` (${s.xirr.days}天)` : ''}</span>
            <span class="review-kpi-val">${xirrDisplay}</span>
          </div>
          <div class="review-kpi" title="港币资产因 HKD/CNY 汇率波动产生的累计汇兑损益">
            <span class="review-kpi-label">港股汇兑损益</span>
            <span class="review-kpi-val ${pnlClass(s.fxPnlCny)}">${fmtSigned(s.fxPnlCny, '¥', 0)}</span>
          </div>
        </div>

        <div class="hero-submetrics">
          <div class="submetric">
            <span class="submetric-label">支付宝多资产 · ${alipayPct.toFixed(1)}%</span>
            <span class="submetric-val num">¥${fmt(s.alipayVal)}</span>
            <span class="submetric-meta num">
              <span class="${pnlClass(s.alipayPnl)}">${fmtSigned(s.alipayPnl, '¥', 0)}</span> · 今日 <span class="${pnlClass(s.alipayDayPnl)}">${fmtSigned(s.alipayDayPnl, '¥', 0)}</span>
            </span>
          </div>
          <div class="submetric">
            <span class="submetric-label">汇丰港股与储蓄 · ${hsbcPct.toFixed(1)}%</span>
            <span class="submetric-val num">¥${fmt(s.hsbcVal)}</span>
            <span class="submetric-meta num">
              股价 <span class="${pnlClass(s.hsbcStockPnl)}">${fmtSigned(s.hsbcStockPnl, '¥', 0)}</span> · 汇兑 <span class="${pnlClass(s.hsbcFxPnl)}">${fmtSigned(s.hsbcFxPnl, '¥', 0)}</span>
            </span>
          </div>
          <div class="submetric">
            <span class="submetric-label">可用防守弹药 · ${dryPct.toFixed(1)}%</span>
            <span class="submetric-val num">¥${fmt(s.dryPowder)}</span>
            <span class="submetric-meta num">短债 + 港币现金</span>
          </div>
        </div>
      </div>

      <div class="hero-bar-wrap">
        <div class="account-strip">
          <div class="account-strip-seg" style="width:${hsbcEquityPct.toFixed(1)}%; background:#1f3a5f"></div>
          <div class="account-strip-seg" style="width:${alipayRiskPct.toFixed(1)}%; background:#4c6fa8"></div>
          <div class="account-strip-seg" style="width:${dryPct.toFixed(1)}%; background:#2a786c"></div>
        </div>
        <div class="account-strip-legend num">
          <span><i class="dot-swatch" style="background:#1f3a5f"></i>汇丰港股 ${hsbcEquityPct.toFixed(1)}%</span>
          <span><i class="dot-swatch" style="background:#4c6fa8"></i>支付宝权益与黄金 ${alipayRiskPct.toFixed(1)}%</span>
          <span><i class="dot-swatch" style="background:#2a786c"></i>总防守弹药 ${dryPct.toFixed(1)}%</span>
        </div>
      </div>
    `;
  }

  /* -------------------- Section 1 Right: Trajectory + Benchmark Chart -------------------- */
  function toggleBenchmark(key) {
    const idx = ui.activeBenchmarks.indexOf(key);
    if (idx >= 0) ui.activeBenchmarks.splice(idx, 1);
    else ui.activeBenchmarks.push(key);
    renderTrendChart();
  }

  function renderTrendChart() {
    const snaps = [...(state.snapshots || [])].sort((a, b) => a.date.localeCompare(b.date));
    const stage = document.getElementById('trend-stage');
    const legendEl = document.getElementById('trend-legend');
    const titleEl = document.getElementById('trend-panel-title');

    document.querySelectorAll('#trend-seg .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.scope === ui.trendScope);
    });

    if (ui.trendScope === 'twr') {
      if (titleEl) titleEl.textContent = '组合净值走势与大盘基准对比';
      const benchBtns = Object.entries(BENCH_META).map(([k, meta]) => {
        const active = ui.activeBenchmarks.includes(k);
        return `<button class="bench-pill ${active ? 'active' : ''}" onclick="App.toggleBenchmark('${k}')"><i class="bench-dot" style="background:${meta.color}"></i>${meta.name}</button>`;
      }).join('');
      if (legendEl) {
        legendEl.innerHTML = `
          <span><i class="legend-stroke" style="background:var(--accent-line)"></i>组合净值 (TWR %)</span>
          ${benchBtns}
          <span class="muted" style="font-size:11px">◆ 操作打点</span>
        `;
      }
      renderTwrChart(stage, snaps);
    } else {
      if (titleEl) titleEl.textContent = ui.trendScope === 'alipay' ? '支付宝组合市值与本金走势' : '全账户市值与累计本金走势';
      if (legendEl) {
        legendEl.innerHTML = `
          <span><i class="legend-stroke" style="background:var(--accent-line)"></i>当前市值 (CNY)</span>
          <span><i class="legend-stroke" style="border-top:2px dashed var(--ink-muted); height:0"></i>累计本金 (CNY)</span>
        `;
      }
      renderValuePrincipalChart(stage, snaps, ui.trendScope === 'alipay');
    }
  }

  function renderTwrChart(stage, snaps) {
    if (snaps.length === 0) {
      stage.innerHTML = `<div class="muted" style="text-align:center; padding-top:88px; font-size:13px;">点击右上角「记快照」开启净值曲线</div>`;
      return;
    }

    const logByDate = new Map();
    (state.logs || []).forEach(lg => {
      if (!logByDate.has(lg.date)) logByDate.set(lg.date, []);
      logByDate.get(lg.date).push(lg);
    });

    const baseDate = snaps[0].date;
    const series = snaps.map(sn => ({
      date: sn.date,
      nav: Number(sn.unitNav || 1.0),
      retPct: (Number(sn.unitNav || 1.0) - 1) * 100,
      val: Number(sn.totalValueCny || 0),
      note: sn.note || '',
      logs: logByDate.get(sn.date) || []
    }));

    // Build normalized benchmark % series aligned to portfolio dates (and full benchmark timeline)
    const benchLines = [];
    const allDatesSet = new Set(series.map(d => d.date));
    const benchMapByKey = {};

    if (benchmarkData && benchmarkData.benchmarks) {
      for (const k of ui.activeBenchmarks) {
        const bm = benchmarkData.benchmarks[k];
        if (!bm || !bm.series || bm.series.length === 0) continue;
        // Find base close on or after baseDate
        const basePt = bm.series.find(p => p.date >= baseDate) || bm.series[0];
        if (!basePt || !basePt.close) continue;
        const pts = bm.series
          .filter(p => p.date >= baseDate)
          .map(p => ({ date: p.date, retPct: ((p.close / basePt.close) - 1) * 100 }));
        const map = new Map(pts.map(p => [p.date, p.retPct]));
        benchMapByKey[k] = map;
        benchLines.push({ key: k, name: BENCH_META[k].name, color: BENCH_META[k].color, pts, map });
      }
    }

    // Use calendar timestamp X-axis so multi-week gaps and daily benchmark curves align accurately!
    const allTimestamps = [
      ...series.map(d => new Date(d.date + 'T00:00:00').getTime()),
      ...benchLines.flatMap(b => b.pts.map(p => new Date(p.date + 'T00:00:00').getTime()))
    ];
    const minT = Math.min(...allTimestamps);
    const maxT = Math.max(...allTimestamps);
    const spanT = Math.max(86400000, maxT - minT);

    const allRetVals = [
      0,
      ...series.map(d => d.retPct),
      ...benchLines.flatMap(b => b.pts.map(p => p.retPct))
    ];
    let minV = Math.min(...allRetVals);
    let maxV = Math.max(...allRetVals);
    if (maxV - minV < 4) { minV -= 2; maxV += 2; }
    const padV = (maxV - minV) * 0.18;
    minV -= padV;
    maxV += padV;

    const W = 560, H = 210;
    const pad = { top: 20, right: 24, bottom: 30, left: 52 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const xOfDate = dtStr => {
      const t = new Date(dtStr + 'T00:00:00').getTime();
      return series.length === 1 && benchLines.length === 0
        ? pad.left + plotW / 2
        : pad.left + ((t - minT) / spanT) * plotW;
    };
    const yAt = v => pad.top + plotH - ((v - minV) / (maxV - minV)) * plotH;
    const poly = coords => coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

    const portCoords = series.map(d => [xOfDate(d.date), yAt(d.retPct)]);
    const zeroY = yAt(0);

    const grid = [0, 0.5, 1].map(t => {
      const v = minV + (maxV - minV) * t;
      const y = yAt(v);
      return `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" />
        <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="var(--ink-muted)">${fmtPct(v, true, 1)}</text>
      `;
    }).join('');

    const zeroLine = (minV < 0 && maxV > 0)
      ? `<line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${W - pad.right}" y2="${zeroY.toFixed(1)}" stroke="var(--border-strong)" stroke-dasharray="4 3" stroke-width="1" />`
      : '';

    const benchSvg = benchLines.map(b => {
      const coords = b.pts.map(p => [xOfDate(p.date), yAt(p.retPct)]);
      if (coords.length < 2) return '';
      return `<polyline points="${poly(coords)}" fill="none" stroke="${b.color}" stroke-width="1.5" stroke-opacity="0.78" stroke-linejoin="round" />`;
    }).join('');

    const areaPoly = series.length > 1
      ? `${portCoords[0][0].toFixed(1)},${zeroY.toFixed(1)} ${poly(portCoords)} ${portCoords[portCoords.length - 1][0].toFixed(1)},${zeroY.toFixed(1)}`
      : '';

    // Pixel-spaced X-axis ticks so adjacent dates (e.g. 11-23 & 11-24) never overlap
    const tickCandidates = [];
    const lastIdx = series.length - 1;
    const lastTickX = xOfDate(series[lastIdx].date);
    let prevAcceptedX = -999;
    series.forEach((d, i) => {
      const x = xOfDate(d.date);
      if (i === 0) {
        tickCandidates.push({ x, label: d.date.slice(5), anchor: 'start' });
        prevAcceptedX = x;
      } else if (i === lastIdx) {
        tickCandidates.push({ x, label: d.date.slice(5), anchor: 'end' });
      } else if (x - prevAcceptedX >= 52 && lastTickX - x >= 52) {
        tickCandidates.push({ x, label: d.date.slice(5), anchor: 'middle' });
        prevAcceptedX = x;
      }
    });
    const xTicks = tickCandidates
      .map(t => `<text x="${t.x.toFixed(1)}" y="${H - 8}" text-anchor="${t.anchor}" font-size="10.5" fill="var(--ink-muted)">${t.label}</text>`)
      .join('');

    // Trade marker diamonds on dates that have logs
    const tradeMarkers = (state.logs || [])
      .filter(lg => lg.date >= baseDate)
      .map(lg => {
        const cx = xOfDate(lg.date);
        return `<polygon points="${cx.toFixed(1)},${(pad.top + plotH - 9).toFixed(1)} ${(cx + 4).toFixed(1)},${(pad.top + plotH - 5).toFixed(1)} ${cx.toFixed(1)},${(pad.top + plotH - 1).toFixed(1)} ${(cx - 4).toFixed(1)},${(pad.top + plotH - 5).toFixed(1)}" fill="var(--amber)" opacity="0.85"><title>${esc(lg.date)} ${esc(lg.title)}</title></polygon>`;
      }).join('');

    const interactiveCols = series.map((d, i) => {
      const cx = xOfDate(d.date);
      const cy = yAt(d.retPct);
      return `
        <g class="trend-pt" data-idx="${i}" style="cursor:pointer">
          <line class="pt-guide" x1="${cx.toFixed(1)}" y1="${pad.top}" x2="${cx.toFixed(1)}" y2="${pad.top + plotH}" stroke="var(--border-strong)" stroke-dasharray="3 3" opacity="0" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.6" fill="var(--accent-line)" stroke="var(--surface)" stroke-width="2" />
          <rect x="${(cx - 24).toFixed(1)}" y="${pad.top}" width="48" height="${plotH}" fill="transparent" />
        </g>
      `;
    }).join('');

    const last = series[series.length - 1];
    const lastX = xOfDate(last.date);
    const lastY = yAt(last.retPct);
    const endLabel = `<text x="${(lastX - 6).toFixed(1)}" y="${Math.max(pad.top + 12, lastY - 9).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="var(--accent-line)">组合 ${fmtPct(last.retPct)}</text>`;

    stage.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="100%">
        <defs>
          <linearGradient id="twrAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent-line)" stop-opacity="0.14" />
            <stop offset="100%" stop-color="var(--accent-line)" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${grid}
        ${zeroLine}
        ${areaPoly ? `<polygon points="${areaPoly}" fill="url(#twrAreaGrad)" />` : ''}
        ${benchSvg}
        ${series.length > 1 ? `<polyline points="${poly(portCoords)}" fill="none" stroke="var(--accent-line)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />` : ''}
        ${tradeMarkers}
        ${endLabel}
        ${interactiveCols}
        ${xTicks}
      </svg>
      <div class="chart-tooltip" id="trend-tooltip"></div>
    `;

    const tip = document.getElementById('trend-tooltip');
    stage.querySelectorAll('.trend-pt').forEach(g => {
      g.addEventListener('mouseenter', () => {
        const d = series[Number(g.dataset.idx)];
        g.querySelector('.pt-guide').setAttribute('opacity', '1');
        const benchRows = benchLines.map(b => {
          // Find nearest bench value on or before d.date
          let bRet = b.map.get(d.date);
          if (bRet === undefined) {
            const prior = [...b.pts].reverse().find(p => p.date <= d.date);
            if (prior) bRet = prior.retPct;
          }
          if (bRet === undefined) return '';
          const alpha = d.retPct - bRet;
          return `
            <div class="num" style="display:flex; justify-content:space-between; gap:12px">
              <span style="color:${b.color}">${b.name}</span>
              <span>${fmtPct(bRet)} <span class="${pnlClass(alpha)}" style="font-size:10.5px">(α ${fmtPct(alpha, true, 1)})</span></span>
            </div>
          `;
        }).join('');

        tip.innerHTML = `
          <div style="font-weight:600; margin-bottom:4px">${esc(d.date)}</div>
          <div class="num" style="display:flex; justify-content:space-between; gap:14px">
            <span class="muted">组合净值</span><strong>${d.nav.toFixed(4)} (<span class="${pnlClass(d.retPct)}">${fmtPct(d.retPct)}</span>)</strong>
          </div>
          <div class="num" style="display:flex; justify-content:space-between; gap:14px">
            <span class="muted">总市值</span><span>¥${fmt(d.val)}</span>
          </div>
          ${benchRows}
          ${d.note ? `<div class="muted" style="margin-top:5px; font-size:11px; max-width:225px; white-space:normal">${esc(d.note)}</div>` : ''}
        `;
        tip.classList.add('visible');
      });
      g.addEventListener('mouseleave', () => {
        g.querySelector('.pt-guide').setAttribute('opacity', '0');
        tip.classList.remove('visible');
      });
    });
  }

  function renderValuePrincipalChart(stage, snaps, isAlipay) {
    if (snaps.length === 0) {
      stage.innerHTML = `<div class="muted" style="text-align:center; padding-top:88px; font-size:13px;">点击右上角「记快照」开启资产净值轨迹</div>`;
      return;
    }
    const series = snaps.map(d => ({
      date: d.date,
      val: isAlipay ? (d.alipayValueCny ?? d.totalValueCny) : d.totalValueCny,
      prin: isAlipay ? (d.alipayPrincipalCny ?? d.alipayValueCny ?? d.totalPrincipalCny) : d.totalPrincipalCny,
      note: d.note || ''
    }));

    const W = 560, H = 210;
    const pad = { top: 20, right: 24, bottom: 30, left: 56 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const allVals = series.flatMap(d => [d.val, d.prin]);
    let minV = Math.min(...allVals);
    let maxV = Math.max(...allVals);
    if (maxV - minV < 800) { minV -= 800; maxV += 800; }
    const padV = (maxV - minV) * 0.22;
    minV = Math.max(0, minV - padV);
    maxV = maxV + padV;

    const xAt = i => series.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (series.length - 1)) * plotW;
    const yAt = v => pad.top + plotH - ((v - minV) / (maxV - minV)) * plotH;
    const poly = coords => coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

    const valCoords = series.map((d, i) => [xAt(i), yAt(d.val)]);
    const prinCoords = series.map((d, i) => [xAt(i), yAt(d.prin)]);
    const areaPoly = series.length > 1
      ? `${xAt(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} ${poly(valCoords)} ${xAt(series.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)}`
      : '';

    const grid = [0, 0.5, 1].map(t => {
      const v = minV + (maxV - minV) * t;
      const y = yAt(v);
      const label = v >= 10000 ? `${(v / 10000).toFixed(2)}万` : `¥${fmt(v, 0)}`;
      return `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" />
        <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="var(--ink-muted)">${label}</text>
      `;
    }).join('');

    const xTicks = series.map((d, i) => {
      if (series.length > 6 && i !== 0 && i !== series.length - 1 && i % Math.ceil(series.length / 4) !== 0) return '';
      return `<text x="${xAt(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">${d.date.slice(5)}</text>`;
    }).join('');

    const interactiveCols = series.map((d, i) => {
      const cx = xAt(i);
      return `
        <g class="trend-pt" data-idx="${i}" style="cursor:pointer">
          <line class="pt-guide" x1="${cx.toFixed(1)}" y1="${pad.top}" x2="${cx.toFixed(1)}" y2="${pad.top + plotH}" stroke="var(--border-strong)" stroke-dasharray="3 3" opacity="0" />
          <circle cx="${cx.toFixed(1)}" cy="${yAt(d.prin).toFixed(1)}" r="3.5" fill="var(--surface)" stroke="var(--ink-muted)" stroke-width="1.8" />
          <circle cx="${cx.toFixed(1)}" cy="${yAt(d.val).toFixed(1)}" r="4.8" fill="var(--accent-line)" stroke="var(--surface)" stroke-width="2" />
          <rect x="${(cx - 24).toFixed(1)}" y="${pad.top}" width="48" height="${plotH}" fill="transparent" />
        </g>
      `;
    }).join('');

    const last = series[series.length - 1];
    const lastX = xAt(series.length - 1);
    const lastYVal = yAt(last.val);
    const lastYPrin = yAt(last.prin);
    const endLabels = `
      <text x="${(lastX - 4).toFixed(1)}" y="${(lastYPrin + (lastYPrin < lastYVal ? -10 : 16)).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="500" fill="var(--ink-muted)">本金 ¥${fmt(last.prin, 0)}</text>
      <text x="${(lastX - 4).toFixed(1)}" y="${(lastYVal + (lastYVal >= lastYPrin ? 16 : -10)).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="var(--accent-line)">市值 ¥${fmt(last.val, 0)}</text>
    `;

    stage.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="100%">
        <defs>
          <linearGradient id="heroAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent-line)" stop-opacity="0.16" />
            <stop offset="100%" stop-color="var(--accent-line)" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        ${grid}
        ${areaPoly ? `<polygon points="${areaPoly}" fill="url(#heroAreaGrad)" />` : ''}
        ${series.length > 1 ? `<polyline points="${poly(prinCoords)}" fill="none" stroke="var(--ink-muted)" stroke-width="1.6" stroke-dasharray="5 4" />` : ''}
        ${series.length > 1 ? `<polyline points="${poly(valCoords)}" fill="none" stroke="var(--accent-line)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />` : ''}
        ${endLabels}
        ${interactiveCols}
        ${xTicks}
      </svg>
      <div class="chart-tooltip" id="trend-tooltip"></div>
    `;

    const tip = document.getElementById('trend-tooltip');
    stage.querySelectorAll('.trend-pt').forEach(g => {
      g.addEventListener('mouseenter', () => {
        const d = series[Number(g.dataset.idx)];
        const pnl = d.val - d.prin;
        const pct = d.prin > 0 ? (pnl / d.prin) * 100 : 0;
        g.querySelector('.pt-guide').setAttribute('opacity', '1');
        tip.innerHTML = `
          <div style="font-weight:600; margin-bottom:4px">${esc(d.date)}</div>
          <div class="num" style="display:flex; justify-content:space-between; gap:14px"><span class="muted">市值</span><strong>¥${fmt(d.val)}</strong></div>
          <div class="num" style="display:flex; justify-content:space-between; gap:14px"><span class="muted">本金</span><span>¥${fmt(d.prin)}</span></div>
          <div class="num" style="display:flex; justify-content:space-between; gap:14px"><span class="muted">盈亏</span><span class="${pnlClass(pnl)}">${fmtSigned(pnl, '¥')} (${fmtPct(pct)})</span></div>
          ${d.note ? `<div class="muted" style="margin-top:5px; font-size:11px; max-width:210px; white-space:normal">${esc(d.note)}</div>` : ''}
        `;
        tip.classList.add('visible');
      });
      g.addEventListener('mouseleave', () => {
        g.querySelector('.pt-guide').setAttribute('opacity', '0');
        tip.classList.remove('visible');
      });
    });
  }

  /* -------------------- Section 2: Allocation & Target Deviation -------------------- */
  function renderAllocation(s) {
    document.querySelectorAll('#donut-seg .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === ui.donutMode);
    });

    const stage = document.getElementById('allocation-stage');

    if (ui.donutMode === 'target') {
      renderTargetDeviation(stage, s);
    } else {
      let groups = [];
      let total = 0;

      if (ui.donutMode === 'global') {
        const m = new Map();
        s.items.forEach(x => m.set(x.sector, (m.get(x.sector) || 0) + x.valCny));
        groups = [...m.entries()].map(([name, val]) => ({ name, val })).sort((a, b) => b.val - a.val);
        total = s.totalVal;
      } else if (ui.donutMode === 'alipay') {
        const m = new Map();
        s.alipayItems.forEach(x => m.set(x.sector, (m.get(x.sector) || 0) + x.valCny));
        groups = [...m.entries()].map(([name, val]) => ({ name, val })).sort((a, b) => b.val - a.val);
        total = s.alipayVal;
      } else {
        const hkd = s.items.filter(x => x.currency === 'HKD').reduce((a, b) => a + b.valCny, 0);
        const cny = s.items.filter(x => x.currency === 'CNY').reduce((a, b) => a + b.valCny, 0);
        const usd = s.items.filter(x => x.currency === 'USD').reduce((a, b) => a + b.valCny, 0);
        groups = [
          { name: 'HKD 港币敞口', val: hkd },
          { name: 'CNY 人民币敞口', val: cny },
          { name: 'USD 美元敞口', val: usd }
        ].filter(x => x.val > 0).sort((a, b) => b.val - a.val);
        total = s.totalVal;
      }

      const r = 74, cx = 92, cy = 92, circ = 2 * Math.PI * r;
      let offset = 0;
      const slices = groups.map((g, idx) => {
        const pct = total > 0 ? g.val / total : 0;
        const dash = pct * circ;
        const color = SECTOR_COLORS[g.name] || FALLBACK_COLORS[idx % FALLBACK_COLORS.length];
        const sl = { ...g, pct: pct * 100, dash, offset, color, idx };
        offset += dash;
        return sl;
      });
      ui.donutSlices = slices;
      ui.donutTotal = total;

      stage.innerHTML = `
        <div class="donut-layout">
          <div class="donut-stage">
            <svg id="donut-svg" viewBox="0 0 184 184" width="184" height="184">
              <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-subtle)" stroke-width="14"></circle>
              ${slices.map(sl => `
                <circle class="donut-arc" data-idx="${sl.idx}" cx="${cx}" cy="${cy}" r="${r}" fill="none"
                  stroke="${sl.color}" stroke-width="14" stroke-dasharray="${Math.max(0, sl.dash - 2.2)} ${circ}"
                  stroke-dashoffset="${-sl.offset}" transform="rotate(-90 ${cx} ${cy})"
                  style="cursor:pointer; transition: stroke-width 0.16s ease, opacity 0.16s ease;" />
              `).join('')}
            </svg>
            <div class="donut-readout" id="donut-readout"></div>
          </div>
          <div class="donut-list" id="donut-list">
            ${slices.map(sl => `
              <div class="donut-row" data-idx="${sl.idx}">
                <div class="donut-row-left">
                  <span class="donut-dot" style="background:${sl.color}"></span>
                  <span class="donut-name">${esc(sl.name)}</span>
                </div>
                <div class="donut-row-right num">
                  <span class="donut-amt">¥${fmt(sl.val, 0)}</span>
                  <span class="donut-pct">${sl.pct.toFixed(1)}%</span>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `;

      const bindHover = el => {
        el.addEventListener('mouseenter', () => { ui.activeDonutIdx = Number(el.dataset.idx); syncDonutHover(); });
        el.addEventListener('mouseleave', () => { ui.activeDonutIdx = -1; syncDonutHover(); });
      };
      stage.querySelectorAll('.donut-arc').forEach(bindHover);
      stage.querySelectorAll('.donut-row').forEach(bindHover);
      syncDonutHover();
    }

    // Risk signals + Rebalance Calculator button
    const top = s.topHolding;
    const topPct = top && s.totalVal > 0 ? (top.valCny / s.totalVal) * 100 : 0;
    const dryPct = s.totalVal > 0 ? (s.dryPowder / s.totalVal) * 100 : 0;
    const maxSingle = (state.thresholds && state.thresholds.maxSingleWeightPct) || 35;
    const minDry = (state.thresholds && state.thresholds.minDryPowderPct) || 15;

    document.getElementById('risk-footer').innerHTML = `
      <span class="risk-signal">
        <i class="signal-dot ${topPct > maxSingle ? 'warn' : 'ok'}"></i>
        最大单一 <strong>${esc(top ? top.name : '-')} ${topPct.toFixed(1)}%</strong>
      </span>
      <span class="risk-signal">
        <i class="signal-dot ${dryPct < minDry ? 'warn' : 'ok'}"></i>
        弹药水位 <strong class="num">${dryPct.toFixed(1)}%</strong>
      </span>
      <button class="btn btn-sm" onclick="App.openRebalanceDrawer()">${ICONS.scale} 定投再平衡</button>
    `;
  }

  function renderTargetDeviation(stage, s) {
    const targets = state.sectorTargets || {};
    const sectorMap = new Map();
    s.items.forEach(x => sectorMap.set(x.sector, (sectorMap.get(x.sector) || 0) + x.valCny));
    Object.keys(targets).forEach(k => { if (!sectorMap.has(k)) sectorMap.set(k, 0); });

    const rows = [...sectorMap.entries()].map(([sector, val]) => {
      const curPct = s.totalVal > 0 ? (val / s.totalVal) * 100 : 0;
      const tgtPct = Number(targets[sector] || 0);
      const diff = curPct - tgtPct;
      return { sector, val, curPct, tgtPct, diff, color: SECTOR_COLORS[sector] || '#4c6fa8' };
    }).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

    const maxScale = Math.max(40, ...rows.map(r => Math.max(r.curPct, r.tgtPct))) * 1.05;

    stage.innerHTML = `
      <div class="target-list">
        ${rows.map(r => {
          const curW = Math.min(100, (r.curPct / maxScale) * 100);
          const tgtLeft = Math.min(99, (r.tgtPct / maxScale) * 100);
          const cls = r.diff > 3 ? 'over' : (r.diff < -3 ? 'under' : 'ok');
          const lbl = r.diff > 3 ? `超配 +${r.diff.toFixed(1)}%` : (r.diff < -3 ? `低配 ${r.diff.toFixed(1)}%` : '接近目标');
          return `
            <div class="target-row">
              <div class="target-row-top">
                <span class="target-row-name"><span class="donut-dot" style="background:${r.color}"></span>${esc(r.sector)}</span>
                <span class="target-row-nums num">
                  <span>当前 <strong>${r.curPct.toFixed(1)}%</strong> / 目标 ${r.tgtPct.toFixed(0)}%</span>
                  <span class="dev-tag ${cls}">${lbl}</span>
                </span>
              </div>
              <div class="target-bar-track">
                <div class="target-bar-fill" style="width:${curW.toFixed(1)}%; background:${r.color}"></div>
                ${r.tgtPct > 0 ? `<div class="target-bar-marker" style="left:${tgtLeft.toFixed(1)}%" title="目标占比 ${r.tgtPct}%"></div>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function syncDonutHover() {
    const idx = ui.activeDonutIdx;
    document.querySelectorAll('#donut-svg .donut-arc').forEach(el => {
      const i = Number(el.dataset.idx);
      el.setAttribute('stroke-width', idx === i ? '18' : '14');
      el.style.opacity = (idx === -1 || idx === i) ? '1' : '0.32';
    });
    document.querySelectorAll('#donut-list .donut-row').forEach(el => {
      el.classList.toggle('active', Number(el.dataset.idx) === idx);
    });
    const readout = document.getElementById('donut-readout');
    if (!readout) return;
    const active = idx >= 0 ? ui.donutSlices[idx] : null;
    const title = active ? active.name : (ui.donutMode === 'alipay' ? '支付宝合计' : '全账户总计');
    const val = active ? active.val : ui.donutTotal;
    const pct = active ? `${active.pct.toFixed(1)}%` : '100%';
    readout.innerHTML = `
      <div class="donut-readout-name">${esc(title)}</div>
      <div class="donut-readout-val num">¥${fmt(val, 0)}</div>
      <div class="donut-readout-pct num">${pct}</div>
    `;
  }

  /* -------------------- Section 2 Right: Performance Attribution -------------------- */
  function renderAttribution(s) {
    document.querySelectorAll('#attrib-seg .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === ui.attribMode);
    });

    const invested = s.items.filter(x => x.type !== 'cash');
    const valOf = x => {
      if (ui.attribMode === 'day') return x.dayChangePct;
      if (ui.attribMode === 'pct') return x.yieldPct;
      return x.pnlCny;
    };
    const sorted = [...invested].sort((a, b) => valOf(b) - valOf(a));
    const maxAbs = Math.max(0.5, ...sorted.map(x => Math.abs(valOf(x))));

    document.getElementById('attrib-list').innerHTML = sorted.map(item => {
      const v = valOf(item);
      const w = Math.min(48, (Math.abs(v) / maxAbs) * 47);
      const isPos = v >= 0;
      const left = isPos ? 50 : 50 - w;
      const color = isPos ? 'var(--up)' : 'var(--down)';
      const shortName = item.name
        .replace(/ETF联接[AC]/g, '')
        .replace(/指数\(QDII\)/g, '')
        .replace(/混合\(QDII\)/g, '')
        .replace(/债券A/g, '')
        .replace(/中证红利低波动/g, '红利低波')
        .replace(/易方达|天弘|华夏|南方/g, '');
      const text = ui.attribMode === 'amount' ? fmtSigned(v, '¥', 0) : fmtPct(v);
      const tooltip = ui.attribMode === 'day'
        ? `${item.name}：今日 ${fmtPct(item.dayChangePct)} (${fmtSigned(item.dayPnlCny, '¥')})`
        : `${item.name}：累计 ${fmtSigned(item.pnlCny, '¥')} (${fmtPct(item.yieldPct)})`;

      return `
        <div class="attrib-row" title="${esc(tooltip)}">
          <div class="attrib-name">${esc(shortName || item.name)}</div>
          <div class="attrib-track">
            <div class="attrib-axis"></div>
            <div class="attrib-bar" style="left:${left.toFixed(1)}%; width:${Math.max(1.5, w).toFixed(1)}%; background:${color}"></div>
          </div>
          <div class="attrib-val num ${pnlClass(v)}">${text}</div>
        </div>
      `;
    }).join('');
  }

  /* -------------------- Section 3: Workspace -------------------- */
  function renderWorkspace(s) {
    const counts = {
      all: s.items.length,
      alipay: s.alipayItems.length,
      hsbc: s.hsbcItems.length,
      review: (state.snapshots || []).length,
      snapshots: (state.snapshots || []).length,
      logs: (state.logs || []).length
    };

    document.querySelectorAll('#workspace-tabs .etab').forEach(btn => {
      const t = btn.dataset.tab;
      btn.classList.toggle('active', t === ui.activeTab);
      const c = btn.querySelector('.etab-count');
      if (c) c.textContent = t === 'review' ? '' : counts[t];
    });

    const settleBtn = document.getElementById('settle-btn');
    if (settleBtn) {
      settleBtn.style.display = s.totalInTransit > 0 ? 'inline-flex' : 'none';
      settleBtn.innerHTML = `${ICONS.check} 结转在途 (¥${fmt(s.totalInTransit, 0)})`;
    }

    const calibBtn = document.getElementById('calibrate-btn');
    if (calibBtn) {
      const hasFunds = s.items.some(x => x.type === 'fund');
      const unconf = s.items.filter(x => x.type === 'fund' && x.sharesConfirmed === false).length;
      calibBtn.style.display = hasFunds ? 'inline-flex' : 'none';
      calibBtn.textContent = unconf > 0 ? `校准份额 (${unconf})` : '校准份额';
    }

    const body = document.getElementById('workspace-body');
    if (ui.activeTab === 'review') {
      renderReviewTab(body, s);
    } else if (ui.activeTab === 'snapshots') {
      renderSnapshotsTab(body);
    } else if (ui.activeTab === 'logs') {
      renderLogsTab(body, s);
    } else {
      renderHoldingsTable(body, s);
    }
  }

  function renderHoldingsTable(container, s) {
    const rows = ui.activeTab === 'alipay'
      ? s.alipayItems
      : (ui.activeTab === 'hsbc' ? s.hsbcItems : s.items);
    const sorted = [...rows].sort((a, b) => b.valCny - a.valCny);

    const scopeVal = sorted.reduce((a, b) => a + b.valCny, 0);
    const scopePrin = sorted.reduce((a, b) => a + b.prinCny, 0);
    const scopePnl = sorted.reduce((a, b) => a + b.pnlCny, 0);
    const scopeDayPnl = sorted.reduce((a, b) => a + b.dayPnlCny, 0);
    const scopeTransit = sorted.reduce((a, b) => a + b.inTransitCny, 0);
    const scopeConfirmed = Math.max(0, scopePrin - scopeTransit);
    const scopePct = (scopeConfirmed > 0 ? scopeConfirmed : scopePrin) > 0
      ? (scopePnl / (scopeConfirmed > 0 ? scopeConfirmed : scopePrin)) * 100
      : 0;

    container.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>标的与板块</th>
              <th class="right">当前市值</th>
              <th class="right">今日涨跌 / 盈亏</th>
              <th class="right">累计本金</th>
              <th class="right">持有盈亏 / 收益率</th>
              <th class="right">${ui.activeTab === 'alipay' ? '基金占比' : '组合占比'}</th>
              <th>净值 / 份额详情</th>
              <th class="right"></th>
            </tr>
          </thead>
          <tbody>
            ${sorted.map(item => {
              const weight = scopeVal > 0 ? (item.valCny / scopeVal) * 100 : 0;
              const isHkd = item.currency === 'HKD';
              const accLabel = item.account === 'alipay' ? '支付宝' : '汇丰';
              const codeDisplay = item.fundCode || item.ticker || '';

              let quoteBadge = '';
              if (item.type === 'fund') {
                quoteBadge = item.priceSource === 'estimate'
                  ? `<span class="quote-badge est" title="盘中参考跟踪ETF估值">估</span>`
                  : `<span class="quote-badge off" title="官方确认净值 (${esc(item.navDate || '')})">净</span>`;
              } else if (item.type === 'stock') {
                quoteBadge = `<span class="quote-badge live">实</span>`;
              }

              let detailHtml = '';
              if (item.type === 'fund') {
                const dotCls = item.dcaStatus === '定投中' ? 'on' : (item.dcaStatus === '未设' ? 'none' : 'stop');
                const navText = item.effectiveNav ? `净值 ${Number(item.effectiveNav).toFixed(4)}` : '';
                const shareText = item.shares ? `${fmt(item.shares, 2)} 份` : '';
                const unconf = item.sharesConfirmed === false
                  ? `<span class="unconfirmed-tag" onclick="App.openCalibrateSharesDrawer()" title="初始份额为反推估算值，点此输入支付宝真实份额">待校准</span>`
                  : '';
                detailHtml = `
                  <div><span class="status-text"><i class="status-dot ${dotCls}"></i>${esc(item.dcaStatus)}</span>${item.inTransitCny > 0 ? ` <span class="transit-tag">在途 +¥${fmt(item.inTransitCny, 0)}</span>` : ''}</div>
                  <div class="sub-val num">${navText}${shareText ? ' · ' + shareText : ''}${unconf}</div>
                `;
              } else if (item.type === 'stock') {
                detailHtml = `
                  <div class="num" style="font-size:12px">${item.shares}股 · 均价 ${fmt(item.avgCost, 3)}</div>
                  <div class="sub-val num">现价 ${fmt(item.price, 2)} ${item.currency}${item.quoteDate ? ' · ' + item.quoteDate.slice(5) : ''}</div>
                `;
              } else {
                detailHtml = `<span class="status-text"><i class="status-dot on"></i>活期储蓄</span>`;
              }

              return `
                <tr>
                  <td>
                    <div class="holding-title">${esc(item.name)}${codeDisplay ? `<span class="code-tag">${esc(codeDisplay)}</span>` : ''}</div>
                    <div class="holding-meta">
                      <i class="acc-dot ${item.account}"></i>
                      <span>${accLabel}</span>
                      <span>·</span>
                      <span>${esc(item.sector)}</span>
                    </div>
                  </td>
                  <td class="right num">
                    <div style="font-weight:600">¥${fmt(item.valCny)}</div>
                    ${isHkd ? `<div class="sub-val">HK$${fmt(item.valNative)}</div>` : ''}
                  </td>
                  <td class="right num">
                    ${item.type === 'cash'
                      ? (item.currency === 'CNY'
                          ? `<span class="muted">—</span>`
                          : `<div class="${pnlClass(item.dayPnlCny)}">${fmtSigned(item.dayPnlCny, '¥')}</div><div class="sub-val">汇兑</div>`)
                      : `<div class="${pnlClass(item.dayChangePct)}" style="font-weight:600">${fmtPct(item.dayChangePct)}${quoteBadge}</div>
                         <div class="sub-val ${pnlClass(item.dayPnlCny)}">${fmtSigned(item.dayPnlCny, '¥')}</div>`
                    }
                  </td>
                  <td class="right num">
                    <div>¥${fmt(item.prinCny)}</div>
                    ${isHkd ? `<div class="sub-val">HK$${fmt(item.prinNative)}</div>` : ''}
                  </td>
                  <td class="right num">
                    ${item.type === 'cash'
                      ? (item.currency !== 'CNY'
                          ? `<div class="${pnlClass(item.fxPnlCny)}">${fmtSigned(item.fxPnlCny, '¥')}</div><div class="sub-val">汇兑损益</div>`
                          : (Math.abs(item.pnlCny) > 0.01
                              ? `<div class="${pnlClass(item.pnlCny)}" style="font-weight:600">${fmtSigned(item.pnlCny, '¥')}</div><div class="sub-val">含已落袋盈利</div>`
                              : `<span class="muted">—</span>`))
                      : `<div class="${pnlClass(item.pnlCny)}" style="font-weight:600">${fmtSigned(item.pnlCny, '¥')}</div>
                         <div class="sub-val ${pnlClass(item.yieldPct)}">${fmtPct(item.yieldPct)}${isHkd ? ` (${fmtSigned(item.pnlNative, 'HK$', 0)})` : ''}</div>`
                    }
                  </td>
                  <td class="right num">
                    <div class="weight-cell">
                      <span>${weight.toFixed(1)}%</span>
                      <span class="weight-bar"><span class="weight-fill" style="width:${Math.min(100, weight).toFixed(1)}%"></span></span>
                    </div>
                  </td>
                  <td>${detailHtml}</td>
                  <td class="right">
                    <button class="btn btn-ghost btn-sm edit-trigger" onclick="App.openEditDrawer('${item.id}')">编辑</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
          <tfoot>
            <tr>
              <td>合计 (${sorted.length} 项)</td>
              <td class="right num">¥${fmt(scopeVal)}</td>
              <td class="right num ${pnlClass(scopeDayPnl)}">${fmtSigned(scopeDayPnl, '¥')}</td>
              <td class="right num">¥${fmt(scopePrin)}</td>
              <td class="right num ${pnlClass(scopePnl)}">${fmtSigned(scopePnl, '¥')} (${fmtPct(scopePct)})</td>
              <td class="right num">100.0%</td>
              <td colspan="2" class="right muted" style="font-weight:400; font-size:12px">实时汇率 1 HKD = ¥${Number(state.market.fxHkdToCny).toFixed(4)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;
  }

  /* -------------------- NEW Tab: Monthly P&L Calendar & Review Report -------------------- */
  function shiftReviewMonth(delta) {
    const base = ui.reviewMonth || getLocalDateStr().slice(0, 7);
    const [y, m] = base.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    ui.reviewMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    renderWorkspace(computeSummary());
  }

  function renderReviewTab(container, s) {
    const snaps = [...(state.snapshots || [])].sort((a, b) => a.date.localeCompare(b.date));
    if (!ui.reviewMonth) {
      ui.reviewMonth = (snaps.length ? snaps[snaps.length - 1].date : getLocalDateStr()).slice(0, 7);
    }
    const [year, month] = ui.reviewMonth.split('-').map(Number);
    const firstDay = new Date(year, month - 1, 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const startPad = (firstDay.getDay() + 6) % 7; // Mon = 0 .. Sun = 6

    const snapByDate = new Map(snaps.map(sn => [sn.date, sn]));
    const logDates = new Set((state.logs || []).map(l => l.date));

    const monthSnaps = snaps.filter(sn => sn.date.startsWith(ui.reviewMonth));
    const prevMonthLast = [...snaps].reverse().find(sn => sn.date < `${ui.reviewMonth}-01`);

    let monthNetCf = 0;
    let monthPnl = 0;
    let monthTwrPct = 0;
    let upDays = 0;
    let downDays = 0;
    let bestDay = null;
    let worstDay = null;

    if (monthSnaps.length > 0) {
      const startRef = prevMonthLast || monthSnaps[0];
      const endRef = monthSnaps[monthSnaps.length - 1];
      monthNetCf = Number(endRef.totalPrincipalCny || 0) - Number(startRef.totalPrincipalCny || 0);
      monthPnl = Number(endRef.totalValueCny || 0) - Number(startRef.totalValueCny || 0) - monthNetCf;
      const startNav = Number(startRef.unitNav || 1.0);
      const endNav = Number(endRef.unitNav || 1.0);
      monthTwrPct = startNav > 0 ? ((endNav / startNav) - 1) * 100 : 0;

      monthSnaps.forEach(sn => {
        const dp = Number(sn.dayPnlCny || 0);
        if (dp > 0.01) upDays++;
        else if (dp < -0.01) downDays++;
        if (!bestDay || dp > Number(bestDay.dayPnlCny || 0)) bestDay = sn;
        if (!worstDay || dp < Number(worstDay.dayPnlCny || 0)) worstDay = sn;
      });
    }

    const cellsHtml = [];
    for (let i = 0; i < startPad; i++) cellsHtml.push(`<div class="cal-cell empty"></div>`);
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const sn = snapByDate.get(dateStr);
      const hasLog = logDates.has(dateStr);
      if (sn) {
        const dp = Number(sn.dayPnlCny || 0);
        const dr = Number(sn.dayReturnPct || 0);
        const tileCls = dp > 0.01 ? 'up-tile' : (dp < -0.01 ? 'down-tile' : '');
        const txtCls = pnlClass(dp);
        cellsHtml.push(`
          <div class="cal-cell has-data ${tileCls}" title="${esc(dateStr)} · 总资产 ¥${fmt(sn.totalValueCny)} · 当日 ${fmtSigned(dp, '¥')} (${fmtPct(dr)})${sn.note ? ' · ' + esc(sn.note) : ''}" onclick="App.showDayDetail('${dateStr}')">
            <div class="cal-day-num num"><span>${day}</span>${hasLog ? '<i class="cal-trade-dot" title="当日有操作/复盘记录"></i>' : ''}</div>
            <div class="cal-pnl-val num ${txtCls}">${fmtSigned(dp, '¥', 0)}</div>
            <div class="cal-pnl-pct num ${txtCls}">${fmtPct(dr, true, 1)}</div>
          </div>
        `);
      } else {
        cellsHtml.push(`
          <div class="cal-cell" ${hasLog ? `style="cursor:pointer" onclick="App.showDayDetail('${dateStr}')"` : ''}>
            <div class="cal-day-num num"><span>${day}</span>${hasLog ? '<i class="cal-trade-dot" title="当日有操作/复盘记录"></i>' : ''}</div>
            <div class="muted" style="font-size:10px">—</div>
          </div>
        `);
      }
    }

    const invested = s.items.filter(x => x.type !== 'cash');
    const bestHolding = [...invested].sort((a, b) => b.pnlCny - a.pnlCny)[0];
    const worstHolding = [...invested].sort((a, b) => a.pnlCny - b.pnlCny)[0];

    container.innerHTML = `
      <div class="review-wrap">
        <div class="review-top-grid">
          <div class="cal-box">
            <div class="cal-head">
              <div>
                <div class="eyebrow">收益日历 · Daily P&amp;L Heatmap</div>
                <div class="cal-month-title num" style="margin-top:2px">${year} 年 ${month} 月</div>
              </div>
              <div style="display:flex; gap:6px">
                <button class="btn btn-sm" onclick="App.shiftReviewMonth(-1)">上月</button>
                <button class="btn btn-sm" onclick="App.shiftReviewMonth(1)">下月</button>
              </div>
            </div>
            <div class="cal-weekdays">
              <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
            </div>
            <div class="cal-cells">${cellsHtml.join('')}</div>
            <div class="muted" style="font-size:11.5px; margin-top:12px">
              每日自动记录收盘快照后会自动点亮对应日期；蓝色圆点表示当日有操作或复盘日志，点击任意日期可查看详情。
            </div>
          </div>

          <div class="month-report-box">
            <div class="eyebrow">阶段复盘小结 · ${year}-${String(month).padStart(2, '0')}</div>
            <div class="panel-title" style="margin-top:2px">月度归因与风控体检</div>

            <div class="review-summary-grid num">
              <div class="review-stat-box">
                <span class="review-stat-label">本月组合净值涨跌 (TWR)</span>
                <span class="review-stat-val ${pnlClass(monthTwrPct)}">${fmtPct(monthTwrPct)}</span>
                <span class="review-stat-sub">剔除本金加仓干扰</span>
              </div>
              <div class="review-stat-box">
                <span class="review-stat-label">本月净投入本金</span>
                <span class="review-stat-val">${fmtSigned(monthNetCf, '¥', 0)}</span>
                <span class="review-stat-sub">区间盈亏 ${fmtSigned(monthPnl, '¥', 0)}</span>
              </div>
              <div class="review-stat-box">
                <span class="review-stat-label">记录天数 / 胜率</span>
                <span class="review-stat-val">${monthSnaps.length} 天</span>
                <span class="review-stat-sub">正收益 ${upDays} 天 · 负收益 ${downDays} 天</span>
              </div>
              <div class="review-stat-box">
                <span class="review-stat-label">当前距历史高点回撤</span>
                <span class="review-stat-val ${s.currentDdPct < -0.01 ? 'down' : 'muted'}">${s.currentDdPct.toFixed(2)}%</span>
                <span class="review-stat-sub">历史最大回撤 ${s.maxDrawdownPct.toFixed(2)}%</span>
              </div>
            </div>

            <div class="fx-breakdown-box num">
              <div class="eyebrow" style="margin-bottom:2px">多维度盈亏拆解（建仓至今）</div>
              <div class="fx-row">
                <span class="muted">资产自身涨跌贡献</span>
                <strong class="${pnlClass(s.assetPnlCny)}">${fmtSigned(s.assetPnlCny, '¥')}</strong>
              </div>
              <div class="fx-row">
                <span class="muted">HKD/CNY 汇率波动贡献 (基准 ${Number(state.market.initialFxHkdToCny || 0.8505).toFixed(4)} → ${Number(state.market.fxHkdToCny).toFixed(4)})</span>
                <strong class="${pnlClass(s.fxPnlCny)}">${fmtSigned(s.fxPnlCny, '¥')}</strong>
              </div>
              ${bestHolding ? `<div class="fx-row"><span class="muted">累计最佳贡献</span><span class="${pnlClass(bestHolding.pnlCny)}">${esc(bestHolding.name)} (${fmtSigned(bestHolding.pnlCny, '¥', 0)})</span></div>` : ''}
              ${worstHolding ? `<div class="fx-row"><span class="muted">累计最大拖累</span><span class="${pnlClass(worstHolding.pnlCny)}">${esc(worstHolding.name)} (${fmtSigned(worstHolding.pnlCny, '¥', 0)})</span></div>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function showDayDetail(dateStr) {
    const sn = (state.snapshots || []).find(x => x.date === dateStr);
    const logs = (state.logs || []).filter(x => x.date === dateStr);
    const body = `
      ${sn ? `
        <div class="data-info-box num">
          <strong>${esc(dateStr)} 净值快照（${sn.source === 'auto' ? '自动同步' : '手动记录'}）</strong><br/>
          • 总资产市值：¥${fmt(sn.totalValueCny)} · 累计本金：¥${fmt(sn.totalPrincipalCny)}<br/>
          • 组合单位净值：${Number(sn.unitNav || 1).toFixed(4)}<br/>
          • 当日盈亏：<span class="${pnlClass(sn.dayPnlCny)}">${fmtSigned(sn.dayPnlCny, '¥')} (${fmtPct(sn.dayReturnPct)})</span><br/>
          ${sn.note ? `• 备注：${esc(sn.note)}` : ''}
        </div>
      ` : '<div class="muted">当日暂无净值快照。</div>'}
      ${logs.length ? logs.map(lg => `
        <div class="log-meta-block">
          <strong>${esc(ACTION_LABELS[lg.type] || '记录')} · ${esc(lg.title)}</strong>
          <div>${esc(lg.detail || '')}</div>
          ${lg.thesis ? `<div style="margin-top:4px">逻辑：${esc(lg.thesis)}</div>` : ''}
        </div>
      `).join('') : ''}
    `;
    openDrawer(`复盘详情 · ${dateStr}`, body, `<button class="btn" onclick="App.closeDrawer()">关闭</button>`);
  }

  /* -------------------- Snapshots Tab -------------------- */
  function renderSnapshotsTab(container) {
    const snaps = [...(state.snapshots || [])].sort((a, b) => b.date.localeCompare(a.date));
    container.innerHTML = `
      <div class="journal-wrap">
        <div class="journal-toolbar">
          <span class="muted" style="font-size:12.5px">系统每日定时自动记录收盘快照，也可以随时手动补充或修正备注</span>
          <div style="display:flex; gap:8px">
            ${serverOnline ? `<button class="btn btn-sm" onclick="App.refreshMarket(true)">拉取行情并更新今日快照</button>` : ''}
            <button class="btn btn-primary btn-sm" onclick="App.recordSnapshot()">${ICONS.camera} 手动记录今日快照</button>
          </div>
        </div>
        <div class="timeline-list">
          ${snaps.map(sn => {
            const pnl = Number(sn.totalValueCny || 0) - Number(sn.totalPrincipalCny || 0);
            const nav = Number(sn.unitNav || 1);
            const twr = (nav - 1) * 100;
            const srcBadge = sn.source === 'auto'
              ? `<span class="quote-badge est">自动</span>`
              : `<span class="quote-badge off">手动</span>`;
            return `
              <div class="timeline-item">
                <div class="timeline-date num">${esc(sn.date)} ${srcBadge}</div>
                <div>
                  <div class="timeline-title num">
                    总资产 ¥${fmt(sn.totalValueCny)}
                    <span class="muted" style="font-weight:400; font-size:12.5px">· 本金 ¥${fmt(sn.totalPrincipalCny)} · 净值 ${nav.toFixed(4)} (<span class="${pnlClass(twr)}">${fmtPct(twr)}</span>)</span>
                  </div>
                  <div class="timeline-detail">${esc(sn.note || '常规资产记录')}</div>
                </div>
                <div class="timeline-nums num">
                  <div class="${pnlClass(sn.dayPnlCny)}" style="font-weight:600">当日 ${fmtSigned(sn.dayPnlCny, '¥')} (${fmtPct(sn.dayReturnPct)})</div>
                  <div class="sub-val ${pnlClass(pnl)}">累计 ${fmtSigned(pnl, '¥')}</div>
                  <button class="btn btn-ghost btn-sm btn-danger" style="margin-top:4px" onclick="App.deleteSnapshot('${esc(sn.date)}')">删除</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  /* -------------------- Upgraded Structured Trade & Review Journal -------------------- */
  function renderLogsTab(container, s) {
    const holdingMap = new Map(s.items.map(x => [x.id, x]));
    let logs = [...(state.logs || [])].sort((a, b) => b.date.localeCompare(a.date));

    if (ui.logFilterType !== 'all') logs = logs.filter(l => l.type === ui.logFilterType);
    if (ui.logFilterHolding !== 'all') logs = logs.filter(l => l.holdingId === ui.logFilterHolding);
    if (ui.logFilterMood !== 'all') logs = logs.filter(l => l.mood === ui.logFilterMood);

    const holdingOpts = state.holdings.map(h =>
      `<option value="${esc(h.id)}" ${ui.logFilterHolding === h.id ? 'selected' : ''}>${esc(h.name)}</option>`
    ).join('');
    const moodOpts = MOOD_OPTIONS.map(m =>
      `<option value="${m}" ${ui.logFilterMood === m ? 'selected' : ''}>情绪：${m}</option>`
    ).join('');

    container.innerHTML = `
      <div class="journal-wrap">
        <div class="log-filter-bar">
          <div class="log-filter-left">
            <select class="filter-select" onchange="App.setLogFilter('type', this.value)">
              <option value="all" ${ui.logFilterType === 'all' ? 'selected' : ''}>全部类型</option>
              <option value="dca" ${ui.logFilterType === 'dca' ? 'selected' : ''}>定投/加仓</option>
              <option value="trim" ${ui.logFilterType === 'trim' ? 'selected' : ''}>减仓/止盈</option>
              <option value="note" ${ui.logFilterType === 'note' ? 'selected' : ''}>投资复盘</option>
              <option value="init" ${ui.logFilterType === 'init' ? 'selected' : ''}>初始建仓</option>
            </select>
            <select class="filter-select" onchange="App.setLogFilter('holding', this.value)">
              <option value="all">全部标的</option>
              ${holdingOpts}
            </select>
            <select class="filter-select" onchange="App.setLogFilter('mood', this.value)">
              <option value="all">全部情绪</option>
              ${moodOpts}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" onclick="App.openNoteDrawer(null)">${ICONS.plus} 写一条结构化复盘</button>
        </div>

        <div class="timeline-list">
          ${logs.length === 0 ? `<div class="muted" style="padding:28px 0; text-align:center">当前筛选条件下暂无记录</div>` : logs.map(lg => {
            const actLabel = ACTION_LABELS[lg.type] || '记录';
            // Post-mortem verification against live price/NAV
            let verifyHtml = '';
            if (lg.holdingId && Number(lg.priceAtAction) > 0) {
              const targetH = holdingMap.get(lg.holdingId);
              const nowPx = targetH ? targetH.effectiveNav : 0;
              if (nowPx > 0) {
                const diffPct = ((nowPx - Number(lg.priceAtAction)) / Number(lg.priceAtAction)) * 100;
                verifyHtml = `<span class="verify-pill num ${pnlClass(diffPct)}" title="操作时价格/净值 ${Number(lg.priceAtAction).toFixed(4)} → 当前 ${nowPx.toFixed(4)}">事后回看 ${fmtPct(diffPct)}</span>`;
              }
            }
            const hasMeta = lg.thesis || lg.exitRule;
            return `
              <div class="log-card">
                <div class="log-card-head">
                  <div class="log-card-left">
                    <span class="timeline-date num">${esc(lg.date)}</span>
                    <span class="action-pill ${esc(lg.type || '')}">${esc(actLabel)}</span>
                    <span class="timeline-title">${esc(lg.title)}</span>
                    ${lg.holdingName ? `<span class="muted" style="font-size:12px">· ${esc(lg.holdingName)}</span>` : ''}
                    ${lg.mood ? `<span class="mood-pill">${esc(lg.mood)}</span>` : ''}
                    ${verifyHtml}
                  </div>
                  <div style="display:flex; gap:4px">
                    <button class="btn btn-ghost btn-sm" onclick="App.openNoteDrawer('${esc(lg.id)}')">编辑</button>
                    <button class="btn btn-ghost btn-sm btn-danger" onclick="App.deleteLogById('${esc(lg.id)}')">删除</button>
                  </div>
                </div>
                ${lg.detail ? `<div class="timeline-detail">${esc(lg.detail)}</div>` : ''}
                ${hasMeta ? `
                  <div class="log-thesis-grid">
                    ${lg.thesis ? `<div class="log-meta-block"><strong>决策逻辑 / 买入理由</strong>${esc(lg.thesis)}</div>` : ''}
                    ${lg.exitRule ? `<div class="log-meta-block"><strong>止盈止损 / 纪律观察点</strong>${esc(lg.exitRule)}</div>` : ''}
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  /* -------------------- Drawers (Side Sheets) -------------------- */
  function openDrawer(title, bodyHtml, footerHtml) {
    document.getElementById('drawer-title').textContent = title;
    document.getElementById('drawer-body').innerHTML = bodyHtml;
    document.getElementById('drawer-foot').innerHTML = footerHtml;
    document.getElementById('drawer-overlay').classList.add('open');
    document.getElementById('drawer').classList.add('open');
  }

  function closeDrawer() {
    document.getElementById('drawer-overlay').classList.remove('open');
    document.getElementById('drawer').classList.remove('open');
  }

  /* ---- 1. Batch Fund Share Calibrator Drawer ---- */
  function openCalibrateSharesDrawer() {
    const funds = state.holdings.filter(h => h.type === 'fund');
    const body = `
      <div class="data-info-box">
        打开支付宝 → 基金持仓 → 点进每只基金查看<strong>「持有份额」</strong>并填入下方。校准后系统每天会自动按 <code>准确份额 × 最新净值</code> 精确重算市值与今日盈亏。
      </div>
      <div class="calib-list">
        ${funds.map(f => {
          const eff = effectivePriceOf(f);
          return `
            <div class="calib-row">
              <div style="min-width:0; flex:1">
                <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis">${esc(f.name)}</div>
                <div class="sub-val num">${esc(f.fundCode || '未设代码')} · 净值 ${eff ? eff.toFixed(4) : '-'} · ${f.sharesConfirmed ? '已校准' : '当前为估算值'}</div>
              </div>
              <input class="calib-share-input" data-fund-id="${esc(f.id)}" type="number" step="0.01" value="${Number(f.shares || 0).toFixed(2)}" />
            </div>
          `;
        }).join('')}
      </div>
    `;
    const foot = `
      <button class="btn" onclick="App.closeDrawer()">取消</button>
      <button class="btn btn-primary" onclick="App.submitCalibrateShares()">保存份额并重算市值</button>
    `;
    openDrawer('批量校准支付宝基金份额', body, foot);
  }

  function submitCalibrateShares() {
    let count = 0;
    document.querySelectorAll('.calib-share-input').forEach(inp => {
      const h = state.holdings.find(x => x.id === inp.dataset.fundId);
      const v = parseFloat(inp.value);
      if (h && !isNaN(v) && v >= 0) {
        h.shares = Number(v.toFixed(2));
        h.sharesConfirmed = true;
        const eff = effectivePriceOf(h);
        if (eff > 0) {
          h.marketValue = Number((h.shares * eff + Number(h.inTransit || 0)).toFixed(2));
        }
        count++;
      }
    });
    closeDrawer();
    persistState(false, true);
    showToast(`已校准 ${count} 只基金份额并重新计算市值`);
  }

  /* ---- 2. Target Allocation & Rebalance Calculator Drawer ---- */
  function openRebalanceDrawer() {
    const s = computeSummary();
    const sectors = [...new Set([...Object.keys(state.sectorTargets || {}), ...s.items.map(x => x.sector)])];
    const body = `
      <div class="data-info-box">
        输入本期计划投入的新增资金，系统会根据<strong>当前占比 vs 目标占比</strong>自动计算优先补仓方向，帮助你纪律化定投、避免追高。
      </div>
      <div class="form-row-2">
        <div class="field">
          <label>本期计划投入金额 (CNY)</label>
          <input id="rb-budget" type="number" step="100" value="3000" oninput="App.recomputeRebalancePreview()" />
        </div>
        <div class="field">
          <label>再平衡范围</label>
          <select id="rb-scope" onchange="App.recomputeRebalancePreview()">
            <option value="alipay" selected>仅支付宝多资产</option>
            <option value="global">全账户（含汇丰）</option>
          </select>
        </div>
      </div>

      <div class="field">
        <label>各板块目标占比 %（可随时调整后保存）</label>
        <div class="calib-list" id="rb-targets-editor">
          ${sectors.map(sec => `
            <div class="calib-row" style="padding:7px 10px">
              <span><span class="donut-dot" style="background:${SECTOR_COLORS[sec] || '#4c6fa8'}; margin-right:6px"></span>${esc(sec)}</span>
              <input class="rb-target-inp" data-sector="${esc(sec)}" type="number" step="1" min="0" max="100" value="${Number((state.sectorTargets || {})[sec] || 0)}" style="width:76px" oninput="App.recomputeRebalancePreview()" />
            </div>
          `).join('')}
        </div>
        <div class="field-hint num" id="rb-target-sum"></div>
      </div>

      <div class="field">
        <label>建议本期定投分配方案</label>
        <div class="rebal-list" id="rb-plan-output"></div>
      </div>
    `;
    const foot = `
      <button class="btn" onclick="App.closeDrawer()">关闭</button>
      <button class="btn btn-primary" onclick="App.saveRebalanceTargets()">保存目标占比</button>
    `;
    openDrawer('目标仓位与定投再平衡计算器', body, foot);
    recomputeRebalancePreview();
  }

  function recomputeRebalancePreview() {
    const budget = Math.max(0, parseFloat(document.getElementById('rb-budget')?.value) || 0);
    const scope = document.getElementById('rb-scope')?.value || 'alipay';
    const s = computeSummary();

    const tempTargets = {};
    let sumAll = 0;
    document.querySelectorAll('.rb-target-inp').forEach(inp => {
      const v = Math.max(0, parseFloat(inp.value) || 0);
      tempTargets[inp.dataset.sector] = v;
      sumAll += v;
    });

    const sumEl = document.getElementById('rb-target-sum');
    if (sumEl) {
      sumEl.innerHTML = `目标合计：<strong>${sumAll.toFixed(0)}%</strong> ${Math.abs(sumAll - 100) > 0.5 ? '<span class="up">（建议总和为 100%）</span>' : '✓'}`;
    }

    const poolItems = scope === 'alipay' ? s.alipayItems : s.items;
    const sectorVal = new Map();
    poolItems.forEach(x => sectorVal.set(x.sector, (sectorVal.get(x.sector) || 0) + x.valCny));
    const activeSectors = [...sectorVal.keys()];
    const rawTargetSum = activeSectors.reduce((acc, sec) => acc + (tempTargets[sec] || 0), 0) || 100;

    const currentTotal = poolItems.reduce((a, b) => a + b.valCny, 0);
    const futureTotal = currentTotal + budget;

    const gaps = activeSectors.map(sec => {
      const normPct = ((tempTargets[sec] || 0) / rawTargetSum) * 100;
      const curVal = sectorVal.get(sec) || 0;
      const idealVal = futureTotal * (normPct / 100);
      const deficit = Math.max(0, idealVal - curVal);
      return { sec, curVal, curPct: currentTotal > 0 ? (curVal / currentTotal) * 100 : 0, normPct, deficit };
    });

    const totalDeficit = gaps.reduce((a, b) => a + b.deficit, 0);
    const plan = gaps.map(g => ({
      ...g,
      addAmt: totalDeficit > 0 ? (g.deficit / totalDeficit) * budget : budget * (g.normPct / 100)
    })).sort((a, b) => b.addAmt - a.addAmt);

    const out = document.getElementById('rb-plan-output');
    if (!out) return;
    out.innerHTML = plan.map(p => `
      <div class="rebal-row num">
        <div>
          <div style="font-weight:600">${esc(p.sec)}</div>
          <div class="sub-val">当前 ${p.curPct.toFixed(1)}% → 目标 ${p.normPct.toFixed(1)}%</div>
        </div>
        <div style="text-align:right">
          <strong class="${p.addAmt > 1 ? 'up' : 'muted'}">${p.addAmt > 1 ? '+¥' + fmt(p.addAmt, 0) : '暂不追加'}</strong>
        </div>
      </div>
    `).join('');
  }

  function saveRebalanceTargets() {
    const next = {};
    document.querySelectorAll('.rb-target-inp').forEach(inp => {
      next[inp.dataset.sector] = Math.max(0, parseFloat(inp.value) || 0);
    });
    state.sectorTargets = next;
    closeDrawer();
    persistState(false, true);
  }

  /* ---- 3. Edit / Add Holding Drawer (with Eastmoney Fund Search) ---- */
  function openEditDrawer(id) {
    const h = id ? state.holdings.find(x => x.id === id) : null;
    const isStock = h && h.type === 'stock';
    const isCash = h && h.type === 'cash';

    const body = `
      <input type="hidden" id="ef-id" value="${esc(h ? h.id : '')}" />
      <div class="form-row-2">
        <div class="field">
          <label>所属账户</label>
          <select id="ef-account">
            <option value="alipay" ${!h || h.account === 'alipay' ? 'selected' : ''}>支付宝</option>
            <option value="hsbc" ${h && h.account === 'hsbc' ? 'selected' : ''}>汇丰账户</option>
          </select>
        </div>
        <div class="field">
          <label>资产类型</label>
          <select id="ef-type" onchange="App.syncEditDrawerFields()">
            <option value="fund" ${!h || h.type === 'fund' ? 'selected' : ''}>基金</option>
            <option value="stock" ${isStock ? 'selected' : ''}>个股 / ETF</option>
            <option value="cash" ${isCash ? 'selected' : ''}>现金 / 储蓄</option>
          </select>
        </div>
      </div>

      <div class="field">
        <label>资产名称（输入关键词可搜索基金代码）</label>
        <input id="ef-name" type="text" value="${esc(h ? h.name : '')}" placeholder="如：易方达沪深300ETF联接A" oninput="App.onFundNameInput(this.value)" />
        <div id="fund-search-box"></div>
      </div>

      <div class="form-row-2">
        <div class="field">
          <label>所属板块 / 定位</label>
          <input id="ef-sector" type="text" list="sector-list" value="${esc(h ? h.sector : 'A股核心宽基')}" />
          <datalist id="sector-list">
            <option value="防守弹药池"></option>
            <option value="A股核心宽基"></option>
            <option value="危机对冲"></option>
            <option value="高股息盾牌"></option>
            <option value="海外权益"></option>
            <option value="硬科技卫星"></option>
            <option value="港股核心个股"></option>
            <option value="港币现金弹药"></option>
          </datalist>
        </div>
        <div class="field">
          <label>计价币种</label>
          <select id="ef-currency">
            <option value="CNY" ${!h || h.currency === 'CNY' ? 'selected' : ''}>CNY 人民币</option>
            <option value="HKD" ${h && h.currency === 'HKD' ? 'selected' : ''}>HKD 港元</option>
            <option value="USD" ${h && h.currency === 'USD' ? 'selected' : ''}>USD 美元</option>
          </select>
        </div>
      </div>

      <div id="ef-fund-group" style="display:${isStock ? 'none' : 'flex'}; flex-direction:column; gap:14px">
        <div class="form-row-2" id="ef-fund-code-row" style="display:${isCash ? 'none' : 'grid'}">
          <div class="field">
            <label>6位基金代码（用于自动拉净值）</label>
            <input id="ef-fundcode" type="text" value="${esc(h ? (h.fundCode || '') : '')}" placeholder="如 110020" />
          </div>
          <div class="field">
            <label>持有份额（准确值）</label>
            <input id="ef-fundshares" type="number" step="0.01" value="${h && h.shares !== undefined ? h.shares : ''}" placeholder="对照支付宝填写" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="field">
            <label>当前市值 / 余额</label>
            <input id="ef-value" type="number" step="0.01" value="${h && h.marketValue !== undefined ? h.marketValue : ''}" />
          </div>
          <div class="field">
            <label>累计投入本金</label>
            <input id="ef-principal" type="number" step="0.01" value="${h && h.principal !== undefined ? h.principal : ''}" ${isCash ? 'disabled' : ''} />
          </div>
        </div>
        <div class="form-row-2">
          <div class="field">
            <label>本期在途 / 新增金额</label>
            <input id="ef-intransit" type="number" step="0.01" value="${h ? (h.inTransit || 0) : 0}" ${isCash ? 'disabled' : ''} />
          </div>
          <div class="field">
            <label>定投状态</label>
            <select id="ef-dca">
              <option value="定投中" ${!h || h.dcaStatus === '定投中' ? 'selected' : ''}>定投中</option>
              <option value="已停" ${h && h.dcaStatus === '已停' ? 'selected' : ''}>已停</option>
              <option value="未设" ${h && h.dcaStatus === '未设' ? 'selected' : ''}>未设</option>
              <option value="-" ${h && h.dcaStatus === '-' ? 'selected' : ''}>不适用</option>
            </select>
          </div>
        </div>
        <div class="field" id="ef-proxy-row" style="display:${isCash ? 'none' : 'flex'}">
          <label>盘中跟踪 ETF / 指数代理（可选，如 sh510310、usNDX）</label>
          <input id="ef-proxy" type="text" value="${esc(h ? (h.proxyTicker || '') : '')}" placeholder="留空则按每日官方净值更新" />
        </div>
        <label class="checkbox-line" id="ef-autonav-row" style="display:${isCash ? 'none' : 'flex'}">
          <input id="ef-autonav" type="checkbox" ${!h || h.autoNav !== false ? 'checked' : ''} />
          <span>启用每日自动净值同步（按 持有份额 × 最新净值 自动更新市值）</span>
        </label>
      </div>

      <div id="ef-stock-group" style="display:${isStock ? 'flex' : 'none'}; flex-direction:column; gap:14px">
        <div class="form-row-2">
          <div class="field">
            <label>持有股数</label>
            <input id="ef-shares" type="number" step="1" value="${h && h.shares !== undefined ? h.shares : ''}" />
          </div>
          <div class="field">
            <label>股票代码（自动拉实时行情）</label>
            <input id="ef-ticker" type="text" value="${esc(h ? (h.ticker || '') : '')}" placeholder="09888.HK / 600519.SH / AAPL" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="field">
            <label>买入均价</label>
            <input id="ef-avgcost" type="number" step="0.001" value="${h && h.avgCost !== undefined ? h.avgCost : ''}" />
          </div>
          <div class="field">
            <label>当前市价</label>
            <input id="ef-price" type="number" step="0.01" value="${h && h.price !== undefined ? h.price : ''}" />
          </div>
        </div>
        <div class="field">
          <label>建仓参考汇率（可选，用于拆分港股汇兑损益）</label>
          <input id="ef-avgfx" type="number" step="0.0001" value="${h && h.avgFxCost ? h.avgFxCost : (state.market.initialFxHkdToCny || 0.8505)}" />
        </div>
      </div>
    `;

    const foot = `
      ${h ? `<button class="btn btn-danger" style="margin-right:auto" onclick="App.deleteHolding('${esc(h.id)}')">删除</button>` : ''}
      <button class="btn" onclick="App.closeDrawer()">取消</button>
      <button class="btn btn-primary" onclick="App.submitHolding()">保存</button>
    `;
    openDrawer(h ? `编辑持仓 · ${h.name}` : '新增持仓资产', body, foot);
  }

  function onFundNameInput(val) {
    if (!serverOnline) return;
    const typeEl = document.getElementById('ef-type');
    const box = document.getElementById('fund-search-box');
    if (!box || !typeEl || typeEl.value !== 'fund') return;
    clearTimeout(fundSearchTimer);
    const q = val.trim();
    if (q.length < 2) { box.innerHTML = ''; return; }
    fundSearchTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/funds/search?q=${encodeURIComponent(q)}`);
        if (!res.ok) return;
        const data = await res.json();
        const items = (data.results || []).slice(0, 5);
        if (!items.length) { box.innerHTML = ''; return; }
        box.innerHTML = `<div class="search-suggest-list">${items.map(it => `
          <div class="search-suggest-item" onclick="App.pickSearchFund('${esc(it.code)}', '${esc(it.name)}')">
            <span>${esc(it.name)}</span>
            <span class="code-tag">${esc(it.code)}</span>
          </div>
        `).join('')}</div>`;
      } catch (e) {}
    }, 320);
  }

  function pickSearchFund(code, name) {
    const nameEl = document.getElementById('ef-name');
    const codeEl = document.getElementById('ef-fundcode');
    const box = document.getElementById('fund-search-box');
    if (nameEl) nameEl.value = name;
    if (codeEl) codeEl.value = code;
    if (box) box.innerHTML = '';
  }

  function syncEditDrawerFields() {
    const type = document.getElementById('ef-type').value;
    document.getElementById('ef-stock-group').style.display = type === 'stock' ? 'flex' : 'none';
    document.getElementById('ef-fund-group').style.display = type === 'stock' ? 'none' : 'flex';
    const isCash = type === 'cash';
    document.getElementById('ef-principal').disabled = isCash;
    document.getElementById('ef-intransit').disabled = isCash;
    document.getElementById('ef-fund-code-row').style.display = isCash ? 'none' : 'grid';
    document.getElementById('ef-proxy-row').style.display = isCash ? 'none' : 'flex';
    document.getElementById('ef-autonav-row').style.display = isCash ? 'none' : 'flex';
  }

  function submitHolding() {
    const id = document.getElementById('ef-id').value;
    const existing = id ? state.holdings.find(x => x.id === id) : null;
    const name = document.getElementById('ef-name').value.trim();
    if (!name) return alert('请填写资产名称');

    const type = document.getElementById('ef-type').value;
    const next = {
      ...(existing || {}),
      id: id || 'asset-' + Date.now(),
      account: document.getElementById('ef-account').value,
      type,
      name,
      sector: document.getElementById('ef-sector').value.trim() || '其他',
      currency: document.getElementById('ef-currency').value
    };

    if (type === 'stock') {
      next.shares = parseFloat(document.getElementById('ef-shares').value) || 0;
      next.avgCost = parseFloat(document.getElementById('ef-avgcost').value) || 0;
      next.price = parseFloat(document.getElementById('ef-price').value) || 0;
      next.ticker = document.getElementById('ef-ticker').value.trim();
      const avgFx = parseFloat(document.getElementById('ef-avgfx').value);
      if (avgFx > 0) next.avgFxCost = avgFx;
      next.dcaStatus = '-';
    } else if (type === 'cash') {
      const v = parseFloat(document.getElementById('ef-value').value) || 0;
      next.marketValue = v;
      next.principal = v;
      next.inTransit = 0;
      next.dcaStatus = '-';
    } else {
      next.fundCode = document.getElementById('ef-fundcode').value.trim();
      const sharesVal = parseFloat(document.getElementById('ef-fundshares').value);
      if (!isNaN(sharesVal) && sharesVal >= 0) {
        if (!existing || Math.abs(sharesVal - Number(existing.shares || 0)) > 0.001) {
          next.sharesConfirmed = true;
        }
        next.shares = sharesVal;
      }
      next.proxyTicker = document.getElementById('ef-proxy').value.trim();
      next.autoNav = Boolean(document.getElementById('ef-autonav').checked);
      next.marketValue = parseFloat(document.getElementById('ef-value').value) || 0;
      next.principal = parseFloat(document.getElementById('ef-principal').value) || 0;
      next.inTransit = parseFloat(document.getElementById('ef-intransit').value) || 0;
      next.dcaStatus = document.getElementById('ef-dca').value;
    }

    if (id) {
      const idx = state.holdings.findIndex(x => x.id === id);
      if (idx >= 0) state.holdings[idx] = next;
    } else {
      state.holdings.push(next);
    }

    closeDrawer();
    persistState(false, true);
  }

  function deleteHolding(id) {
    if (!confirm('确认删除这项持仓吗？')) return;
    state.holdings = state.holdings.filter(x => x.id !== id);
    closeDrawer();
    persistState(false, true);
  }

  /* ---- 4. Record DCA / Trade Drawer (with Structured Review Fields) ---- */
  function openDcaDrawer() {
    const opts = state.holdings.map(h =>
      `<option value="${esc(h.id)}">[${h.account === 'alipay' ? '支付宝' : '汇丰'}] ${esc(h.name)} (${h.currency})</option>`
    ).join('');
    const moodOpts = MOOD_OPTIONS.map(m => `<option value="${m}">${m}</option>`).join('');

    const body = `
      <div class="form-row-2">
        <div class="field">
          <label>操作日期</label>
          <input id="df-date" type="date" value="${getLocalDateStr()}" />
        </div>
        <div class="field">
          <label>操作标的</label>
          <select id="df-holding" onchange="App.syncDcaDrawerFields()">${opts}</select>
        </div>
      </div>
      <div class="form-row-2">
        <div class="field">
          <label id="df-amt-label">本次投入金额 (减仓填负数)</label>
          <input id="df-amt" type="number" step="0.01" placeholder="如：500" />
        </div>
        <div class="field">
          <label id="df-val-label">确认净值 / 成交价 (可选)</label>
          <input id="df-val" type="number" step="0.0001" placeholder="留空自动使用当前净值" />
        </div>
      </div>
      <label class="checkbox-line" id="df-transit-row">
        <input id="df-transit" type="checkbox" checked />
        <span>标记为「在途份额」（待基金确认后点「结转在途」自动按净值折算份额）</span>
      </label>
      <div class="form-row-2">
        <div class="field">
          <label>操作时情绪状态</label>
          <select id="df-mood">${moodOpts}</select>
        </div>
        <div class="field">
          <label>操作备注</label>
          <input id="df-note" type="text" placeholder="如：常规周定投 / 回调补仓" />
        </div>
      </div>
      <div class="field">
        <label>决策逻辑 / 买入理由（用于 30/90 天后事后复盘）</label>
        <textarea id="df-thesis" rows="2" placeholder="为什么做这笔操作？估值位置、仓位偏离度或定投纪律..."></textarea>
      </div>
      <div class="field">
        <label>止盈 / 纪律观察点（可选）</label>
        <input id="df-exit" type="text" placeholder="如：占比超过 25% 暂停定投 / 回撤 10% 加倍补仓" />
      </div>
    `;
    const foot = `
      <button class="btn" onclick="App.closeDrawer()">取消</button>
      <button class="btn btn-primary" onclick="App.submitDca()">确认记账并归档</button>
    `;
    openDrawer('记一笔定投 / 调仓', body, foot);
    syncDcaDrawerFields();
  }

  function syncDcaDrawerFields() {
    const h = state.holdings.find(x => x.id === document.getElementById('df-holding').value);
    if (!h) return;
    const isStock = h.type === 'stock';
    document.getElementById('df-amt-label').textContent = isStock ? '增减股数 (卖出填负数)' : `本次投入金额 (${h.currency}，减仓填负数)`;
    document.getElementById('df-val-label').textContent = isStock ? `本次成交单价 (${h.currency})` : `确认净值 (可选，当前 ${effectivePriceOf(h).toFixed(4)})`;
    document.getElementById('df-transit-row').style.display = h.type === 'fund' ? 'flex' : 'none';
  }

  function submitDca() {
    const id = document.getElementById('df-holding').value;
    const date = document.getElementById('df-date').value || getLocalDateStr();
    const amt = parseFloat(document.getElementById('df-amt').value);
    const valRaw = document.getElementById('df-val').value;
    const mood = document.getElementById('df-mood').value;
    const note = document.getElementById('df-note').value.trim();
    const thesis = document.getElementById('df-thesis').value.trim();
    const exitRule = document.getElementById('df-exit').value.trim();

    if (isNaN(amt) || amt === 0) return alert('请输入有效的金额或股数');
    const h = state.holdings.find(x => x.id === id);
    if (!h) return;

    let detail = '';
    let priceAtAction = effectivePriceOf(h);
    let amountCny = 0;

    if (h.type === 'stock') {
      const px = parseFloat(valRaw) || Number(h.price || 0);
      if (isNaN(px) || px <= 0) return alert('股票调仓请填写成交单价');
      const oldCost = h.shares * h.avgCost;
      const newShares = h.shares + amt;
      if (newShares > 0 && amt > 0) h.avgCost = (oldCost + amt * px) / newShares;
      h.shares = Math.max(0, newShares);
      h.price = px;
      priceAtAction = px;
      amountCny = Math.abs(amt * px) * fxRateOf(h.currency);
      detail = `${h.name} ${amt > 0 ? '买入' : '卖出'} ${Math.abs(amt)} 股 @ ${px} ${h.currency}${note ? ' · ' + note : ''}`;
    } else if (h.type === 'cash') {
      h.marketValue = Math.max(0, (h.marketValue || 0) + amt);
      h.principal = h.marketValue;
      amountCny = Math.abs(amt) * fxRateOf(h.currency);
      detail = `${h.name} ${amt > 0 ? '存入' : '取出'} ${Math.abs(amt)} ${h.currency}${note ? ' · ' + note : ''}`;
    } else {
      const navUsed = valRaw !== '' ? parseFloat(valRaw) : effectivePriceOf(h);
      priceAtAction = navUsed || 0;
      h.principal = Math.max(0, (h.principal || 0) + amt);
      h.marketValue = Math.max(0, (h.marketValue || 0) + amt);
      amountCny = Math.abs(amt) * fxRateOf(h.currency);
      const isTransit = document.getElementById('df-transit').checked && amt > 0;
      if (isTransit) {
        h.inTransit = (h.inTransit || 0) + amt;
      } else if (navUsed > 0) {
        h.shares = Number(Math.max(0, Number(h.shares || 0) + amt / navUsed).toFixed(2));
      }
      detail = `${h.name} ${amt > 0 ? '加仓' : '减仓'} ${fmtSigned(amt, h.currency === 'HKD' ? 'HK$' : '¥')}${navUsed ? ` (参考净值 ${navUsed.toFixed(4)})` : ''}${note ? ' · ' + note : ''}`;
    }

    state.logs.unshift({
      id: 'log-' + Date.now(),
      date,
      type: amt > 0 ? 'dca' : 'trim',
      title: amt > 0 ? '定投 / 加仓' : '减仓 / 赎回',
      detail,
      holdingId: h.id,
      holdingName: h.name,
      mood,
      thesis,
      exitRule,
      priceAtAction: priceAtAction || undefined,
      amountCny: Number(amountCny.toFixed(2))
    });

    closeDrawer();
    persistState(false, true);
  }

  /* ---- 5. Structured Review Note Drawer (Create & Edit) ---- */
  function openNoteDrawer(logId) {
    const lg = logId ? state.logs.find(x => x.id === logId) : null;
    const holdingOpts = `<option value="">不绑定单一标的（全组合复盘）</option>` +
      state.holdings.map(h => `<option value="${esc(h.id)}" ${lg && lg.holdingId === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('');
    const moodOpts = MOOD_OPTIONS.map(m => `<option value="${m}" ${lg && lg.mood === m ? 'selected' : ''}>${m}</option>`).join('');

    const body = `
      <input type="hidden" id="nf-id" value="${esc(lg ? lg.id : '')}" />
      <div class="form-row-2">
        <div class="field">
          <label>日期</label>
          <input id="nf-date" type="date" value="${esc(lg ? lg.date : getLocalDateStr())}" />
        </div>
        <div class="field">
          <label>记录类型</label>
          <select id="nf-type">
            <option value="note" ${!lg || lg.type === 'note' ? 'selected' : ''}>投资复盘</option>
            <option value="dca" ${lg && lg.type === 'dca' ? 'selected' : ''}>定投/加仓</option>
            <option value="trim" ${lg && lg.type === 'trim' ? 'selected' : ''}>减仓/止盈</option>
            <option value="rebalance" ${lg && lg.type === 'rebalance' ? 'selected' : ''}>仓位再平衡</option>
          </select>
        </div>
      </div>
      <div class="form-row-2">
        <div class="field">
          <label>关联标的（用于自动事后价格回看）</label>
          <select id="nf-holding">${holdingOpts}</select>
        </div>
        <div class="field">
          <label>当时情绪状态</label>
          <select id="nf-mood">${moodOpts}</select>
        </div>
      </div>
      <div class="field">
        <label>标题</label>
        <input id="nf-title" type="text" value="${esc(lg ? lg.title : '')}" placeholder="如：11月下旬组合回撤复盘" />
      </div>
      <div class="field">
        <label>市场观察 / 事件经过</label>
        <textarea id="nf-detail" rows="3" placeholder="记录当时的市场变化、操作明细或关键事件...">${esc(lg ? (lg.detail || '') : '')}</textarea>
      </div>
      <div class="field">
        <label>核心判断 / 决策逻辑</label>
        <textarea id="nf-thesis" rows="2" placeholder="当时为什么这么判断？支撑观点的核心依据是什么？">${esc(lg ? (lg.thesis || '') : '')}</textarea>
      </div>
      <div class="field">
        <label>下一步纪律 / 验证条件</label>
        <input id="nf-exit" type="text" value="${esc(lg ? (lg.exitRule || '') : '')}" placeholder="如：若跌破某位置再补仓 / 30天后复查该逻辑是否兑现" />
      </div>
    `;
    const foot = `
      <button class="btn" onclick="App.closeDrawer()">取消</button>
      <button class="btn btn-primary" onclick="App.submitNote()">保存复盘</button>
    `;
    openDrawer(lg ? '编辑复盘记录' : '写一条结构化投资复盘', body, foot);
  }

  function submitNote() {
    const id = document.getElementById('nf-id').value;
    const date = document.getElementById('nf-date').value || getLocalDateStr();
    const type = document.getElementById('nf-type').value;
    const holdingId = document.getElementById('nf-holding').value;
    const mood = document.getElementById('nf-mood').value;
    const title = document.getElementById('nf-title').value.trim() || '投资复盘';
    const detail = document.getElementById('nf-detail').value.trim();
    const thesis = document.getElementById('nf-thesis').value.trim();
    const exitRule = document.getElementById('nf-exit').value.trim();

    if (!detail && !thesis) return alert('请至少填写市场观察或决策逻辑');

    const h = holdingId ? state.holdings.find(x => x.id === holdingId) : null;
    const existing = id ? state.logs.find(x => x.id === id) : null;
    const next = {
      ...(existing || {}),
      id: id || 'log-' + Date.now(),
      date,
      type,
      title,
      detail,
      holdingId,
      holdingName: h ? h.name : '',
      mood,
      thesis,
      exitRule,
      priceAtAction: existing && existing.priceAtAction ? existing.priceAtAction : (h ? effectivePriceOf(h) : undefined)
    };

    if (id) {
      const idx = state.logs.findIndex(x => x.id === id);
      if (idx >= 0) state.logs[idx] = next;
    } else {
      state.logs.unshift(next);
    }

    closeDrawer();
    persistState(false, true);
  }

  /* ---- 6. Automation, Data Backup & Password Protection Drawer ---- */
  function openDataDrawer() {
    const autoOn = (state.market && state.market.autoSyncEnabled) !== false;
    const authOn = Boolean(schedulerInfo && schedulerInfo.authEnabled);
    const cronOn = Boolean(schedulerInfo && schedulerInfo.cronConfigured);
    const nextSlot = (schedulerInfo && schedulerInfo.nextSnapshotSlot) || '工作日 09:05 / 15:05 / 21:30 / 22:45 (UTC+8)';
    const lastSync = (state.market && state.market.lastSyncAt) ? state.market.lastSyncAt.replace('T', ' ') : '尚未同步';
    const recentLogs = (schedulerInfo && Array.isArray(schedulerInfo.recentLogs)) ? schedulerInfo.recentLogs : [];
    const isHostedStatic = !serverOnline && (location.protocol === 'http:' || location.protocol === 'https:');
    const modeDesc = serverOnline
      ? '云端全栈同步（手机/电脑实时共享）'
      : (isHostedStatic ? 'GitHub Pages 7×24 永久托管' : '离线文件模式');

    const body = `
      <div class="data-info-box">
        <strong>每日自动行情同步与快照引擎</strong><br/>
        • 运行模式：<code>${modeDesc}</code><br/>
        • 自动更新计划：<code>${serverOnline ? (cronOn ? '系统 Cron + 服务端调度 09:05 / 15:05 / 21:30 / 22:45' : '服务端内置调度器') : 'GitHub Actions 工作日 09:05 / 15:05 / 21:30 / 22:45 (UTC+8)'}</code><br/>
        • 最近官方同步：<code>${esc(lastSync)}</code><br/>
        ${serverOnline ? `• 下次定时快照：<code>${esc(nextSlot)}</code>` : '• 盘中刷新：点击顶部「刷新行情」可直连拉取港股、汇率与盘中 ETF 实时估值'}
      </div>

      ${recentLogs.length ? `
        <div class="field">
          <label>最近自动任务执行日志</label>
          <div class="data-info-box num" style="font-family:var(--font-mono); font-size:11px; line-height:1.55; max-height:126px; overflow-y:auto; padding:10px 12px">
            ${recentLogs.slice(0, 6).map(ln => `<div>${esc(ln)}</div>`).join('')}
          </div>
        </div>
      ` : ''}

      ${serverOnline ? `
        <label class="checkbox-line">
          <input id="auto-sync-toggle" type="checkbox" ${autoOn ? 'checked' : ''} onchange="App.toggleAutoSync(this.checked)" />
          <span>开启每日定时自动行情更新与收盘快照</span>
        </label>
        <button class="btn btn-primary" style="height:40px" onclick="App.closeDrawer(); App.refreshMarket(true);">
          立即拉取最新行情并更新今日快照
        </button>

        <div style="margin-top:6px; padding-top:14px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:10px">
          <div style="font-size:13px; font-weight:600; display:flex; align-items:center; gap:6px">
            ${ICONS.lock} 公网访问密码保护（${authOn ? '<span style="color:var(--teal)">已开启</span>' : '<span class="muted">未开启</span>'}）
          </div>
          ${authOn ? `
            <div class="field">
              <label>当前密码</label>
              <input id="pw-cur" type="password" placeholder="修改或关闭密码时必填" />
            </div>
          ` : ''}
          <div class="field">
            <label>${authOn ? '新密码（留空则关闭密码保护）' : '设置访问密码'}</label>
            <input id="pw-new" type="password" placeholder="${authOn ? '输入新密码，或留空关闭保护' : '建议设置 6 位以上私密密码'}" />
          </div>
          <div class="form-row-2">
            <button class="btn" onclick="App.savePasswordSetting()">${authOn ? '更新 / 关闭密码' : '开启密码保护'}</button>
            ${authOn ? `<button class="btn btn-danger" onclick="App.logoutSession()">退出当前登录</button>` : '<div></div>'}
          </div>
        </div>
      ` : ''}

      <div style="margin-top:6px; padding-top:14px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:10px">
        <div style="font-size:13px; font-weight:600">离线数据导出与备份</div>
        <button class="btn" onclick="App.saveToDataFile()">${ICONS.save} 导出最新 portfolio-data.js</button>
        <div class="form-row-2">
          <button class="btn" onclick="App.exportJsonBackup()">导出 JSON 备份</button>
          <button class="btn" onclick="document.getElementById('json-import').click()">导入 JSON 恢复</button>
        </div>
        <input id="json-import" type="file" accept=".json" style="display:none" onchange="App.importJsonBackup(event)" />
      </div>
    `;
    openDrawer('定时更新、安全密码与数据备份', body, `<button class="btn" onclick="App.closeDrawer()">关闭</button>`);
  }

  function toggleAutoSync(checked) {
    state.market.autoSyncEnabled = Boolean(checked);
    persistState(false, true);
  }

  async function savePasswordSetting() {
    const curEl = document.getElementById('pw-cur');
    const newEl = document.getElementById('pw-new');
    const currentPassword = curEl ? curEl.value : '';
    const newPassword = newEl ? newEl.value.trim() : '';
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword })
      });
      const data = await res.json();
      if (!res.ok) return alert(data.error || '设置失败');
      if (schedulerInfo) schedulerInfo.authEnabled = data.authEnabled;
      renderSecurityButton();
      closeDrawer();
      showToast(data.authEnabled ? '已开启访问密码保护' : '已关闭访问密码保护');
    } catch (err) {
      alert('请求失败：' + err.message);
    }
  }

  async function logoutSession() {
    await fetch('/api/auth/logout', { method: 'POST' });
    location.reload();
  }

  /* -------------------- Actions -------------------- */
  function recordSnapshot() {
    const s = computeSummary();
    const today = getLocalDateStr();
    const note = prompt(`记录 ${today} 净值快照（总资产 ¥${fmt(s.totalVal)}），可填写备注：`, '常规持仓复盘快照');
    if (note === null) return;

    const snap = {
      date: today,
      totalValueCny: Number(s.totalVal.toFixed(2)),
      totalPrincipalCny: Number(s.totalPrin.toFixed(2)),
      inTransitCny: Number(s.totalInTransit.toFixed(2)),
      alipayValueCny: Number(s.alipayVal.toFixed(2)),
      alipayPrincipalCny: Number(s.alipayPrin.toFixed(2)),
      hsbcValueCny: Number(s.hsbcVal.toFixed(2)),
      dayPnlCny: Number(s.dayPnlCny.toFixed(2)),
      dayReturnPct: Number(s.dayReturnPct.toFixed(3)),
      fxHkdToCny: Number(state.market.fxHkdToCny || 0.8505),
      source: 'manual',
      note: note.trim()
    };

    const idx = state.snapshots.findIndex(x => x.date === today);
    if (idx >= 0) state.snapshots[idx] = snap;
    else state.snapshots.push(snap);

    persistState(false, true);
    showToast(`已记录 ${today} 净值快照`);
  }

  function deleteSnapshot(date) {
    if (!confirm(`确认删除 ${date} 的快照吗？`)) return;
    state.snapshots = state.snapshots.filter(x => x.date !== date);
    persistState(false, true);
  }

  function deleteLogById(id) {
    if (!confirm('确认删除这条操作/复盘记录吗？')) return;
    state.logs = state.logs.filter(x => x.id !== id);
    persistState(false, true);
  }

  function settleInTransit() {
    const transitFunds = state.holdings.filter(h => h.inTransit > 0);
    if (!transitFunds.length) return;
    const summaryText = transitFunds.map(h => {
      const nav = effectivePriceOf(h);
      const addShares = nav > 0 ? (h.inTransit / nav).toFixed(2) : '?';
      return `• ${h.name}: ¥${fmt(h.inTransit)} → +${addShares} 份`;
    }).join('\n');

    if (!confirm(`确认将以下在途资金按当前最新净值折算为持有份额并清零在途？\n\n${summaryText}\n\n（确认后也可在「校准份额」中微调为支付宝精确份额）`)) return;

    transitFunds.forEach(h => {
      const nav = effectivePriceOf(h);
      if (nav > 0) {
        h.shares = Number((Number(h.shares || 0) + Number(h.inTransit || 0) / nav).toFixed(2));
      }
      h.inTransit = 0;
    });
    persistState(false, true);
    showToast('已结转全部在途资金并更新持有份额');
  }

  function setLogFilter(kind, val) {
    if (kind === 'type') ui.logFilterType = val;
    if (kind === 'holding') ui.logFilterHolding = val;
    if (kind === 'mood') ui.logFilterMood = val;
    renderWorkspace(computeSummary());
  }

  /* -------------------- Bootstrap -------------------- */
  window.App = {
    setTrendScope(scope) { ui.trendScope = scope; renderTrendChart(); },
    toggleBenchmark,
    setDonutMode(mode) { ui.donutMode = mode; ui.activeDonutIdx = -1; renderAllocation(computeSummary()); },
    setAttribMode(mode) { ui.attribMode = mode; renderAttribution(computeSummary()); },
    setActiveTab(tab) { ui.activeTab = tab; renderWorkspace(computeSummary()); },
    shiftReviewMonth,
    showDayDetail,
    setLogFilter,
    refreshMarket,
    toggleTheme,
    toggleColorMode,
    toggleAutoSync,
    savePasswordSetting,
    logoutSession,
    openEditDrawer,
    onFundNameInput,
    pickSearchFund,
    syncEditDrawerFields,
    submitHolding,
    deleteHolding,
    openCalibrateSharesDrawer,
    submitCalibrateShares,
    openRebalanceDrawer,
    recomputeRebalancePreview,
    saveRebalanceTargets,
    openDcaDrawer,
    syncDcaDrawerFields,
    submitDca,
    openNoteDrawer,
    submitNote,
    openDataDrawer,
    closeDrawer,
    saveToDataFile,
    exportJsonBackup,
    importJsonBackup,
    recordSnapshot,
    deleteSnapshot,
    deleteLogById,
    settleInTransit,
    ICONS
  };

  async function bootstrap() {
    document.getElementById('drawer-overlay').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });

    await initData();
    if (!state) return;
    render();
    loadAuxiliaryData();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
})();
