const ITERATIONS = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const SHA_PATTERN = /^[a-fA-F0-9]{40}$/;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export class InvalidEnvelopeError extends Error {
  constructor() {
    super('加密数据格式无效，请稍后刷新重试。');
    this.name = 'InvalidEnvelopeError';
  }
}

export class DecryptionError extends Error {
  constructor() {
    super('无法解锁，请检查密码或数据完整性。');
    this.name = 'DecryptionError';
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function invalidUnless(condition) {
  if (!condition) throw new InvalidEnvelopeError();
}

function webCrypto() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error('当前浏览器不支持安全解密，请使用新版浏览器通过 HTTPS 打开。');
  }
  return globalThis.crypto;
}

function fromBase64(value, byteLength) {
  invalidUnless(typeof value === 'string' && value.length > 0 && value.length % 4 === 0);
  invalidUnless(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value));
  let binary;
  try {
    binary = atob(value);
    invalidUnless(btoa(binary) === value);
  } catch {
    throw new InvalidEnvelopeError();
  }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  invalidUnless(byteLength === undefined || bytes.byteLength === byteLength);
  return bytes;
}

function toBase64(bytes) {
  let binary = '';
  // Avoid spreading a large ciphertext into a function's argument list.
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

function validateSha(value) {
  invalidUnless(typeof value === 'string' && SHA_PATTERN.test(value));
  return value;
}

function portfolioMetadata(envelope) {
  invalidUnless(isObject(envelope) && envelope.version === 1);
  const sourceCommit = validateSha(envelope.sourceCommit);
  invalidUnless(typeof envelope.generatedAt === 'string' && ISO_PATTERN.test(envelope.generatedAt));
  invalidUnless(Number.isFinite(Date.parse(envelope.generatedAt)));
  invalidUnless(isObject(envelope.kdf) && envelope.kdf.name === 'PBKDF2');
  invalidUnless(envelope.kdf.hash === 'SHA-256' && envelope.kdf.iterations === ITERATIONS);
  invalidUnless(isObject(envelope.cipher) && envelope.cipher.name === 'AES-GCM');
  const salt = fromBase64(envelope.kdf.salt, 16);
  const iv = fromBase64(envelope.cipher.iv, 12);
  const data = fromBase64(envelope.cipher.data);
  invalidUnless(data.byteLength >= 16);
  return { sourceCommit, salt, iv, data };
}

function validPayload(payload) {
  if (!isObject(payload) || !isObject(payload.portfolio) || !isObject(payload.benchmarks)) return false;
  const portfolio = payload.portfolio;
  if (!Array.isArray(portfolio.holdings) || !portfolio.holdings.every(isObject)) return false;
  for (const key of ['snapshots', 'logs']) {
    if (key in portfolio && (!Array.isArray(portfolio[key]) || !portfolio[key].every(isObject))) return false;
  }
  return isObject(payload.benchmarks.benchmarks) && Object.values(payload.benchmarks.benchmarks).every(index =>
    isObject(index) && (!('series' in index) || Array.isArray(index.series)));
}

function validDraft(mapObject) {
  return isObject(mapObject) && Object.values(mapObject).every(value => typeof value === 'string');
}

export async function deriveKey(password, saltBytes) {
  if (typeof password !== 'string' || password.length === 0) throw new DecryptionError();
  invalidUnless(saltBytes instanceof Uint8Array && saltBytes.byteLength === 16);
  const crypto = webCrypto();
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: saltBytes },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function decryptPortfolio(envelope, password) {
  const { sourceCommit, salt, iv, data } = portfolioMetadata(envelope);
  const key = await deriveKey(password, salt);
  let payload;
  try {
    const plaintext = await webCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(`portfolio-ledger:v1:${sourceCommit}`), tagLength: 128 },
      key,
      data,
    );
    payload = JSON.parse(decoder.decode(plaintext));
    if (!validPayload(payload)) throw new Error('Invalid payload.');
  } catch {
    throw new DecryptionError();
  }
  return { payload, key, sourceCommit };
}

export async function encryptDraft(key, sourceCommit, mapObject) {
  validateSha(sourceCommit);
  invalidUnless(validDraft(mapObject));
  const crypto = webCrypto();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(`portfolio-ledger:draft:v1:${sourceCommit}`), tagLength: 128 },
    key,
    encoder.encode(JSON.stringify(mapObject)),
  );
  return { sourceCommit, iv: toBase64(iv), data: toBase64(new Uint8Array(ciphertext)) };
}

export async function decryptDraft(key, sourceCommit, envelope) {
  validateSha(sourceCommit);
  invalidUnless(isObject(envelope) && envelope.sourceCommit === sourceCommit);
  const iv = fromBase64(envelope.iv, 12);
  const data = fromBase64(envelope.data);
  invalidUnless(data.byteLength >= 16);
  try {
    const plaintext = await webCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(`portfolio-ledger:draft:v1:${sourceCommit}`), tagLength: 128 },
      key,
      data,
    );
    const mapObject = JSON.parse(decoder.decode(plaintext));
    if (!validDraft(mapObject)) throw new Error('Invalid draft.');
    return mapObject;
  } catch {
    throw new DecryptionError();
  }
}
