import { decryptPortfolio, encryptDraft, decryptDraft, InvalidEnvelopeError, DecryptionError } from './crypto.js';

const ENCRYPTED_DRAFT_KEY = 'portfolio_locked_draft_v1';
const LEGACY_BACKUP_KEY = 'portfolio_locked_legacy_draft_v1';
const PRIVATE_KEYS = new Set(['wealth_dashboard_draft_v3', 'wealth_dashboard_base_hash_v3']);

// App storage remains synchronous. Only this serial queue may persist it, as ciphertext.
export function createPrivateStorage({ key, sourceCommit, storage, initial = {}, onError = () => {}, onSaved = () => {} }) {
  const memory = new Map(Object.entries(initial).filter(([name, value]) => PRIVATE_KEYS.has(name) && typeof value === 'string'));
  let activeKey = key;
  let closed = false;
  let saved = true;
  let queue = Promise.resolve();
  key = null;

  function persist() {
    if (closed) return;
    const snapshot = Object.fromEntries(memory);
    queue = queue.then(async () => {
      if (closed || !activeKey) return;
      const encrypted = await encryptDraft(activeKey, sourceCommit, snapshot);
      if (closed) return;
      storage.setItem(ENCRYPTED_DRAFT_KEY, JSON.stringify(encrypted));
      saved = true;
      onSaved();
    }).catch(() => {
      saved = false;
      onError();
    });
  }

  return {
    api: Object.freeze({
      getItem(name) { return closed ? null : memory.get(String(name)) ?? null; },
      setItem(name, value) {
        name = String(name);
        if (!PRIVATE_KEYS.has(name)) throw new TypeError('Unsupported private storage key.');
        if (closed) return;
        memory.set(name, String(value));
        persist();
      },
      removeItem(name) {
        name = String(name);
        if (closed || !PRIVATE_KEYS.has(name)) return;
        memory.delete(name);
        persist();
      },
    }),
    async flush() { await queue; return saved; },
    clear() { closed = true; activeKey = null; memory.clear(); },
  };
}

export function clearLegacyDrafts(storage) {
  for (const name of PRIVATE_KEYS) storage.removeItem(name);
}

export function readLegacyDrafts(storage) {
  const legacy = {};
  for (const name of PRIVATE_KEYS) {
    const value = storage.getItem(name);
    if (value !== null) legacy[name] = value;
  }
  return legacy;
}

export async function backupLegacyDrafts(storage, key, sourceCommit, kdf, legacy = readLegacyDrafts(storage)) {
  if (Object.keys(legacy).length === 0) return;
  const existing = storage.getItem(LEGACY_BACKUP_KEY);
  if (existing !== null) {
    // Never replace an earlier backup. Only remove plaintext when it is known
    // to be covered by the already persisted backup (e.g. an interrupted move).
    const backup = JSON.parse(existing);
    if (backup.version !== 1 || !backup.kdf || ['name', 'hash', 'iterations', 'salt'].some(name => backup.kdf[name] !== kdf[name])) {
      throw new Error('An earlier legacy backup must be preserved.');
    }
    const restored = await decryptDraft(key, sourceCommit, backup);
    if (!Object.entries(legacy).every(([name, value]) => restored[name] === value)) {
      throw new Error('An earlier legacy backup must be preserved.');
    }
  } else {
    const encrypted = await encryptDraft(key, sourceCommit, legacy);
    const serialized = JSON.stringify({ version: 1, ...encrypted, kdf: {
      name: kdf.name, hash: kdf.hash, iterations: kdf.iterations, salt: kdf.salt,
    } });
    storage.setItem(LEGACY_BACKUP_KEY, serialized);
    if (storage.getItem(LEGACY_BACKUP_KEY) !== serialized) throw new Error('Legacy backup was not persisted.');
  }
  clearLegacyDrafts(storage);
}

export async function restorePrivateDraft(storage, key, sourceCommit) {
  const raw = storage.getItem(ENCRYPTED_DRAFT_KEY);
  if (!raw) return {};
  try {
    const envelope = JSON.parse(raw);
    const restored = await decryptDraft(key, sourceCommit, envelope);
    return Object.fromEntries(Object.entries(restored).filter(([name, value]) => PRIVATE_KEYS.has(name) && typeof value === 'string'));
  } catch {
    // A new published data revision invalidates old browser drafts, as before.
    storage.removeItem(ENCRYPTED_DRAFT_KEY);
    return {};
  }
}

class ResourceLoadError extends Error {}

function initializeUnlock() {
  const form = document.getElementById('portfolio-unlock-form');
  const passwordField = document.getElementById('portfolio-password');
  const submit = document.getElementById('portfolio-unlock-submit');
  const status = document.getElementById('portfolio-unlock-status');
  const screen = document.getElementById('portfolio-lock-screen');
  const ledgerRoot = document.getElementById('ledger-root');
  const lockButton = document.getElementById('portfolio-lock-button');
  const storageStatus = document.getElementById('portfolio-private-storage-status');
  if (!form || !passwordField || !submit || !status || !screen || !ledgerRoot || !lockButton) return;

  let storageController = null;
  let loading = false;
  let locking = false;
  let activeScript = null;
  let legacyMigrationPending = false;
  // Access can be denied by browser settings; that must not prevent unlocking.
  const persistentStorage = {
    getItem(name) { return window.localStorage.getItem(name); },
    setItem(name, value) { window.localStorage.setItem(name, value); },
    removeItem(name) { window.localStorage.removeItem(name); },
  };

  function storageWarning(message = '浏览器暂时无法保存加密草稿。本次修改可能尚未保存，请导出备份后再关闭页面。') {
    if (!storageStatus) return;
    storageStatus.textContent = message;
    storageStatus.hidden = false;
  }
  function storageSaved() { if (storageStatus && !legacyMigrationPending) storageStatus.hidden = true; }
  function setStatus(text, state = '') {
    status.textContent = text;
    status.dataset.state = state;
  }
  function clearPlaintext() {
    passwordField.value = '';
    ledgerRoot.hidden = true;
    ledgerRoot.replaceChildren();
    lockButton.hidden = true;
    delete window.PORTFOLIO_DATA;
    delete window.BENCHMARKS_DATA;
    delete window.PORTFOLIO_PRIVATE_STORAGE;
    delete window.App;
    storageController?.clear();
    storageController = null;
  }
  async function lockAndReload() {
    if (locking) return;
    locking = true;
    lockButton.disabled = true;
    passwordField.value = '';
    ledgerRoot.hidden = true;
    try { await storageController?.flush(); } finally {
      clearPlaintext();
      location.reload();
    }
  }
  lockButton.addEventListener('click', lockAndReload);
  // In this deployment, refresh loads a newly published encrypted snapshot.
  window.PORTFOLIO_REFRESH_LATEST = lockAndReload;

  try {
    if (Object.keys(readLegacyDrafts(persistentStorage)).length > 0) {
      setStatus('检测到旧版浏览器草稿，解锁后会先加密备份。');
    }
  } catch { storageWarning(); }
  if (!globalThis.crypto?.subtle) {
    setStatus('当前浏览器不支持安全解锁。请使用新版浏览器并通过 HTTPS 打开。', 'error');
    submit.disabled = true;
    passwordField.disabled = true;
    return;
  }
  submit.disabled = false;

  function loadApp() {
    return new Promise((resolve, reject) => {
      activeScript = document.createElement('script');
      activeScript.src = new URL('./assets/app.js', document.baseURI).href;
      activeScript.onload = resolve;
      activeScript.onerror = () => reject(new ResourceLoadError('Application resource unavailable.'));
      document.head.appendChild(activeScript);
    });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (loading || locking) return;
    let password = passwordField.value;
    if (!password) { passwordField.focus(); return; }
    passwordField.value = '';
    passwordField.removeAttribute('aria-invalid');
    loading = true;
    submit.disabled = true;
    passwordField.disabled = true;
    form.setAttribute('aria-busy', 'true');
    setStatus('正在安全解锁…');
    try {
      let envelope;
      try {
        const result = await fetch(new URL('./data/portfolio.enc.json', document.baseURI), { cache: 'no-store', credentials: 'same-origin' });
        if (!result.ok) throw new ResourceLoadError('Encrypted resource unavailable.');
        try { envelope = await result.json(); } catch { throw new InvalidEnvelopeError('Invalid encrypted resource.'); }
      } catch (error) {
        if (error instanceof InvalidEnvelopeError) throw error;
        throw new ResourceLoadError('Encrypted resource unavailable.');
      }
      const unlocked = await decryptPortfolio(envelope, password);
      password = '';
      let initial = {};
      try { initial = await restorePrivateDraft(persistentStorage, unlocked.key, unlocked.sourceCommit); } catch { storageWarning(); }
      try {
        const legacy = readLegacyDrafts(persistentStorage);
        if (Object.keys(legacy).length > 0) {
          if (!initial.wealth_dashboard_draft_v3 || !initial.wealth_dashboard_base_hash_v3) initial = legacy;
          try {
            await backupLegacyDrafts(persistentStorage, unlocked.key, unlocked.sourceCommit, envelope.kdf, legacy);
          } catch {
            legacyMigrationPending = true;
            storageWarning('旧版草稿暂未完成加密备份，原草稿已保留。请在解锁后导出备份。');
          }
        }
      } catch { storageWarning(); }
      storageController = createPrivateStorage({
        key: unlocked.key, sourceCommit: unlocked.sourceCommit, storage: persistentStorage, initial,
        onError: storageWarning, onSaved: storageSaved,
      });
      window.PORTFOLIO_PRIVATE_STORAGE = storageController.api;
      window.PORTFOLIO_DATA = unlocked.payload.portfolio;
      window.BENCHMARKS_DATA = unlocked.payload.benchmarks;
      unlocked.key = null;
      await loadApp();
      screen.hidden = true;
      ledgerRoot.hidden = false;
      lockButton.hidden = false;
      lockButton.textContent = '锁定';
      lockButton.title = '保存加密草稿并锁定账本';
      setStatus('');
    } catch (error) {
      storageController?.clear();
      storageController = null;
      delete window.PORTFOLIO_DATA;
      delete window.BENCHMARKS_DATA;
      delete window.PORTFOLIO_PRIVATE_STORAGE;
      delete window.App;
      activeScript?.remove();
      activeScript = null;
      ledgerRoot.hidden = true;
      if (error instanceof ResourceLoadError) setStatus('网页数据加载失败，请检查网络后重试。', 'error');
      else if (error instanceof InvalidEnvelopeError) setStatus('加密数据格式异常，请重新加载页面后重试。', 'error');
      else {
        setStatus('密码不正确，或加密数据校验未通过。请检查密码后重试。', 'error');
        if (error instanceof DecryptionError) passwordField.setAttribute('aria-invalid', 'true');
      }
    } finally {
      password = '';
      passwordField.value = '';
      loading = false;
      submit.disabled = false;
      passwordField.disabled = false;
      form.removeAttribute('aria-busy');
      if (!screen.hidden) passwordField.focus();
    }
  });

  // Do not allow browser back/forward cache to restore a decrypted page.
  window.addEventListener('pagehide', clearPlaintext);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initializeUnlock, { once: true });
  else initializeUnlock();
}
