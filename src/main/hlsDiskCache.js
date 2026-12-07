/**
 * HLS 分片磁盘缓存（对齐 Android Media3VideoCache）
 *
 * - 目录：userData/hls-segment-cache
 * - 上限约 2GB，LRU 淘汰
 * - 只存「完整分片」；半截临时文件写入失败则丢弃
 */

const { app, net } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');

const MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024;
const INDEX_NAME = 'index.json';
const TEMP_SUFFIX = '.part';

/** @type {{ version: number, entries: Record<string, { file: string, size: number, at: number }> }|null} */
let index = null;
let indexDirty = false;
let indexFlushTimer = null;
/** @type {Map<string, Promise<Buffer|null>>} */
const inFlight = new Map();

function cacheRoot() {
  return path.join(app.getPath('userData'), 'hls-segment-cache');
}

function indexPath() {
  return path.join(cacheRoot(), INDEX_NAME);
}

function ensureDirSync() {
  const root = cacheRoot();
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
}

function loadIndex() {
  if (index) return index;
  ensureDirSync();
  try {
    const raw = fs.readFileSync(indexPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.entries) {
      index = { version: 1, entries: parsed.entries || {} };
      return index;
    }
  } catch (_) { /* ignore */ }
  index = { version: 1, entries: {} };
  return index;
}

function scheduleFlushIndex() {
  indexDirty = true;
  if (indexFlushTimer) return;
  indexFlushTimer = setTimeout(() => {
    indexFlushTimer = null;
    flushIndexSync();
  }, 800);
}

function flushIndexSync() {
  if (!indexDirty || !index) return;
  try {
    ensureDirSync();
    fs.writeFileSync(indexPath(), JSON.stringify(index), 'utf8');
    indexDirty = false;
  } catch (err) {
    console.warn('[hlsDiskCache] flush index failed', err?.message || err);
  }
}

/** CDN 签名参数常变：用 path + 稳定 query（去掉常见签名字段）做 key */
function cacheKeyForUrl(url) {
  let pathname = url;
  let search = '';
  try {
    const u = new URL(url);
    pathname = u.pathname || url;
    const params = new URLSearchParams(u.search || '');
    for (const drop of [
      'sign', 'signature', 'expires', 'expire', 'token', 'auth_key',
      't', 'ts', 'timestamp', 'key', 'us', 'uhash',
    ]) {
      params.delete(drop);
    }
    const kept = params.toString();
    search = kept ? `?${kept}` : '';
  } catch (_) { /* ignore */ }
  return crypto.createHash('sha1').update(`${pathname}${search}`).digest('hex');
}

function filePathForKey(key) {
  return path.join(cacheRoot(), `${key}.seg`);
}

function touchEntry(key, size) {
  const idx = loadIndex();
  const prev = idx.entries[key];
  idx.entries[key] = {
    file: `${key}.seg`,
    size: size || prev?.size || 0,
    at: Date.now(),
  };
  scheduleFlushIndex();
}

function totalBytes() {
  const idx = loadIndex();
  let sum = 0;
  for (const e of Object.values(idx.entries)) {
    sum += Number(e.size) || 0;
  }
  return sum;
}

function evictIfNeeded(extraBytes = 0) {
  const idx = loadIndex();
  let used = totalBytes() + Math.max(0, extraBytes);
  if (used <= MAX_CACHE_BYTES) return;

  const ordered = Object.entries(idx.entries).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
  for (const [key, entry] of ordered) {
    if (used <= MAX_CACHE_BYTES * 0.9) break;
    try {
      const fp = path.join(cacheRoot(), entry.file || `${key}.seg`);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    } catch (_) { /* ignore */ }
    used -= Number(entry.size) || 0;
    delete idx.entries[key];
    indexDirty = true;
  }
  scheduleFlushIndex();
}

async function has(url) {
  if (!url) return false;
  const key = cacheKeyForUrl(url);
  const idx = loadIndex();
  const entry = idx.entries[key];
  if (!entry) return false;
  const fp = filePathForKey(key);
  try {
    const st = await fsp.stat(fp);
    if (!st.isFile() || st.size <= 0) {
      delete idx.entries[key];
      indexDirty = true;
      scheduleFlushIndex();
      return false;
    }
    if (entry.size && st.size !== entry.size) {
      // 半截或不一致：丢掉
      await removeKey(key);
      return false;
    }
    touchEntry(key, st.size);
    return true;
  } catch (_) {
    delete idx.entries[key];
    indexDirty = true;
    scheduleFlushIndex();
    return false;
  }
}

async function read(url) {
  if (!url) return null;
  const key = cacheKeyForUrl(url);
  if (!(await has(url))) return null;
  try {
    const buf = await fsp.readFile(filePathForKey(key));
    touchEntry(key, buf.byteLength);
    return buf;
  } catch (err) {
    console.warn('[hlsDiskCache] read failed', err?.message || err);
    await removeKey(key);
    return null;
  }
}

async function put(url, data) {
  if (!url || !data) return false;
  const key = cacheKeyForUrl(url);
  const size = data.byteLength || data.length || 0;
  if (size <= 0) return false;
  ensureDirSync();
  evictIfNeeded(size);
  const fp = filePathForKey(key);
  const tmp = fp + TEMP_SUFFIX;
  try {
    await fsp.writeFile(tmp, Buffer.from(data));
    await fsp.rename(tmp, fp);
    touchEntry(key, size);
    return true;
  } catch (err) {
    console.warn('[hlsDiskCache] put failed', err?.message || err);
    try { await fsp.unlink(tmp); } catch (_) { /* ignore */ }
    return false;
  }
}

async function removeKey(key) {
  const idx = loadIndex();
  delete idx.entries[key];
  indexDirty = true;
  scheduleFlushIndex();
  try {
    await fsp.unlink(filePathForKey(key));
  } catch (_) { /* ignore */ }
  try {
    await fsp.unlink(filePathForKey(key) + TEMP_SUFFIX);
  } catch (_) { /* ignore */ }
}

async function remove(url) {
  if (!url) return;
  await removeKey(cacheKeyForUrl(url));
}

/**
 * 下载完整分片并落盘。同一 URL 并发下载会复用同一 Promise。
 * 已在盘上则直接读出，避免渲染进程再走一次 read IPC。
 * @returns {Promise<Buffer|null>}
 */
async function fetchAndStore(url) {
  if (!url) return null;
  if (await has(url)) {
    return read(url);
  }
  const existing = inFlight.get(url);
  if (existing) return existing;

  const job = (async () => {
    try {
      const buf = await downloadBuffer(url);
      if (!buf || buf.byteLength <= 0) return null;
      const ok = await put(url, buf);
      return ok ? buf : null;
    } catch (err) {
      console.warn('[hlsDiskCache] fetch failed', url, err?.message || err);
      return null;
    } finally {
      inFlight.delete(url);
    }
  })();

  inFlight.set(url, job);
  return job;
}

function bufferToArrayBuffer(buf) {
  if (!buf || !buf.byteLength) return null;
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function downloadBuffer(url) {
  return new Promise((resolve, reject) => {
    try {
      const request = net.request({ method: 'GET', url });
      const chunks = [];
      let total = 0;
      request.on('response', (response) => {
        const status = response.statusCode || 0;
        if (status >= 400) {
          reject(new Error(`HTTP ${status}`));
          return;
        }
        response.on('data', (chunk) => {
          chunks.push(chunk);
          total += chunk.length;
        });
        response.on('end', () => {
          resolve(Buffer.concat(chunks, total));
        });
        response.on('error', reject);
      });
      request.on('error', reject);
      request.end();
    } catch (err) {
      reject(err);
    }
  });
}

function registerIpc(ipcMain) {
  loadIndex();
  ipcMain.handle('hls-cache-has', async (_e, url) => has(url));
  ipcMain.handle('hls-cache-read', async (_e, url) => {
    const buf = await read(url);
    if (!buf) return null;
    // 传给渲染进程：拷贝到独立 ArrayBuffer，避免 Node Buffer 池共享问题
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });
  ipcMain.handle('hls-cache-put', async (_e, url, data) => {
    if (!data) return false;
    return put(url, data);
  });
  // 返回 ArrayBuffer：一次 IPC 完成下载/读盘 + 供渲染进程直接入热缓存
  ipcMain.handle('hls-cache-fetch', async (_e, url) => {
    const buf = await fetchAndStore(url);
    return bufferToArrayBuffer(buf);
  });
  ipcMain.handle('hls-cache-remove', async (_e, url) => {
    await remove(url);
    return true;
  });
  ipcMain.handle('hls-cache-clear', async () => {
    const idx = loadIndex();
    const keys = Object.keys(idx.entries);
    for (const key of keys) {
      await removeKey(key);
    }
    idx.entries = {};
    indexDirty = true;
    flushIndexSync();
    return true;
  });

  app.on('before-quit', () => {
    flushIndexSync();
  });
}

module.exports = {
  registerIpc,
  has,
  read,
  put,
  remove,
  fetchAndStore,
  cacheKeyForUrl,
};
