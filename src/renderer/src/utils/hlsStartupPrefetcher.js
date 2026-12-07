/**
 * HLS 预取（对齐 Android HlsStartupPrefetcher）
 *
 * - 详情页拿到 play_url：过滤广告 → 最高码率 → 高并发囤片
 * - 播放中：连续超前缓存 < 3 分钟 → 补到约 6 分钟
 * - 下载走渲染进程 fetch（Chromium HTTP/2 多路复用），打满带宽；
 *   主进程 net.request 仅作回退（HTTP/1.1 少连接时往往只有几百 KB/s）
 * - 落盘 hlsCachePut 异步，不挡热缓存命中
 */

import { FilterLevel, filterM3u8Ads } from './m3u8AdFilter';

/** 起播先囤片数 */
const MAX_SEGMENTS = 10;
/** 起播并发（同 CDN 多片并行才能跑满带宽） */
const STARTUP_CONCURRENCY = 16;
/** 连续超前缓存低于此时长 → 触发补片 */
const REFILL_BELOW_SEC = 180;
/** 补片目标：当前位置往后囤到此时长（落磁盘；MSE 缓冲保持较短） */
const TARGET_AHEAD_SEC = 360;
/** 播中补片并发 */
const AHEAD_CONCURRENCY = 12;
/** 热缓存最多保留的分片数（磁盘仍有完整 LRU；播放器 Loader 只走热缓存命中） */
const HOT_CACHE_MAX = 96;
const BANDWIDTH_ATTR = /BANDWIDTH=(\d+)/i;

/** @type {Map<string, ArrayBuffer>} 热缓存：url → data */
const hotCache = new Map();
/** @type {Map<string, string>} path/name → full url */
const keyIndex = new Map();
/** 已知已在磁盘上的 url（避免重复 has IPC） */
const diskKnown = new Set();
/** @type {Map<string, Promise<boolean>>} 渲染进程下载去重 */
const fetchInFlight = new Map();

/** @type {{ url: string, startSec: number, endSec: number }[]} */
let segments = [];
let activeUrl = null;
let prefetchGeneration = 0;
let aheadRunning = false;
let aheadQueuedSec = null;
let aheadGeneration = 0;
let lastNotifiedSec = -1;
let playlistReadyPromise = null;
/** 已对某 playUrl 发起过起播预取（避免与播放器 onHlsPlayerStarting 抢 activeUrl 后被跳过） */
let startupPrefetchUrl = null;

function diskApi() {
  return typeof window !== 'undefined' ? window.electronAPI : null;
}

export function cancelHlsStartupPrefetch() {
  activeUrl = null;
  prefetchGeneration += 1;
  aheadGeneration += 1;
  segments = [];
  playlistReadyPromise = null;
  aheadQueuedSec = null;
  lastNotifiedSec = -1;
  startupPrefetchUrl = null;
  hotCache.clear();
  keyIndex.clear();
  diskKnown.clear();
  fetchInFlight.clear();
}

/**
 * 播放器即将拉流。
 * 不打断同 URL 的起播预取（继续落盘供 Loader 命中）；仅换源时 cancel。
 */
export function onHlsPlayerStarting(playUrl) {
  if (!playUrl) return;
  if (activeUrl && activeUrl !== playUrl) {
    cancelHlsStartupPrefetch();
  }
  activeUrl = playUrl;
  ensureSegmentTimeline(playUrl).catch(() => {});
}
/**
 * @param {string} playUrl
 * @param {{ skipUntilSec?: number }} [options]
 */
export function prefetchHlsStartup(playUrl, options = {}) {
  if (!isHlsUrl(playUrl)) return;
  const skipUntilSec = Number(options.skipUntilSec) || 0;
  // 同 URL 已发起过起播预取则跳过；注意：播放器可能先 onHlsPlayerStarting 设好 activeUrl，
  // 不能再用 activeUrl === playUrl 直接 return，否则详情页预取永远不会跑。
  if (startupPrefetchUrl === playUrl) return;
  if (activeUrl && activeUrl !== playUrl) {
    cancelHlsStartupPrefetch();
  }

  activeUrl = playUrl;
  startupPrefetchUrl = playUrl;
  const gen = prefetchGeneration;

  (async () => {
    try {
      if (shouldStop(playUrl, gen)) return;
      await ensureSegmentTimeline(playUrl);
      if (shouldStop(playUrl, gen) || !segments.length) return;

      const segmentUrls = pickStartupUrls(segments, MAX_SEGMENTS, skipUntilSec);
      if (!segmentUrls.length || shouldStop(playUrl, gen)) return;

      await mapPool(segmentUrls, STARTUP_CONCURRENCY, (u) => cacheOne(playUrl, u, gen), () => shouldStop(playUrl, gen));
    } catch (err) {
      console.warn('WTV HLS prefetch skip:', err?.message || err);
    }
  })();
}

/**
 * 播放进度回调：超前缓存 < 3 分钟则补到约 6 分钟。
 * @param {number} currentSec
 */
export function notifyHlsPlaybackPosition(currentSec) {
  if (!activeUrl || !isHlsUrl(activeUrl)) return;
  const t = Math.max(0, Number(currentSec) || 0);
  // 大跨度 seek：打断旧窗口补片，立刻按新位点重拉
  if (lastNotifiedSec >= 0 && Math.abs(t - lastNotifiedSec) > 15) {
    aheadGeneration += 1;
  }
  lastNotifiedSec = t;
  aheadQueuedSec = t;
  if (aheadRunning) return;
  aheadRunning = true;

  (async () => {
    try {
      await ensureSegmentTimeline(activeUrl);
      while (aheadQueuedSec != null && activeUrl) {
        const pos = aheadQueuedSec;
        aheadQueuedSec = null;
        await refillAhead(pos);
      }
    } catch (err) {
      console.warn('WTV HLS ahead prefetch skip:', err?.message || err);
    } finally {
      aheadRunning = false;
      if (aheadQueuedSec != null && activeUrl) {
        notifyHlsPlaybackPosition(aheadQueuedSec);
      }
    }
  })();
}

/**
 * 同步：热缓存或已知落盘（不发起 IPC）。
 * @param {string} url
 */
export function isHlsSegmentMemoryCached(url) {
  if (!url) return false;
  if (getHot(url)) return true;
  if (diskKnown.has(url)) return true;
  return false;
}

/**
 * 播放器 Loader 专用：只按完整 URL 取热缓存（禁止短文件名模糊匹配，避免串剧）。
 * 绝不走 IPC。
 * @param {string} url
 * @returns {ArrayBuffer|null}
 */
export function takeHotCachedHlsSegment(url) {
  if (!url || !hotCache.has(url)) return null;
  const buf = hotCache.get(url);
  if (!buf || !buf.byteLength) return null;
  // LRU：挪到末尾
  hotCache.delete(url);
  hotCache.set(url, buf);
  return buf.slice(0);
}

/**
 * 播放器网络拉到的分片：记入热缓存 + diskKnown，供后续 Loader 热命中。
 * @param {string} url
 * @param {ArrayBuffer|ArrayBufferView} [data]
 */
export function markHlsSegmentCached(url, data) {
  if (!url) return;
  diskKnown.add(url);
  indexKeys(url);
  if (!data) return;
  try {
    let buf = null;
    if (data instanceof ArrayBuffer) {
      buf = data;
    } else if (ArrayBuffer.isView(data) && data.buffer) {
      buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }
    if (buf && buf.byteLength > 0) putHot(url, buf);
  } catch (_) { /* ignore */ }
}

/**
 * Loader 异步命中缓存（热缓存 → has → 读盘）
 * 未命中时先 hlsCacheHas，避免无意义整段 read IPC。
 * @param {string} url
 * @returns {Promise<ArrayBuffer|null>}
 */
export async function getCachedHlsSegment(url) {
  if (!url) return null;
  const hot = getHot(url);
  if (hot) return hot.slice(0);

  const api = diskApi();
  if (!api?.hlsCacheRead) return null;
  try {
    if (!diskKnown.has(url)) {
      if (api.hlsCacheHas) {
        const ok = await api.hlsCacheHas(url);
        if (!ok) return null;
        diskKnown.add(url);
        indexKeys(url);
      }
    }
    const data = await api.hlsCacheRead(url);
    if (!data) {
      diskKnown.delete(url);
      return null;
    }
    const buf = data instanceof ArrayBuffer ? data : (data.buffer || null);
    if (!buf || !buf.byteLength) {
      diskKnown.delete(url);
      return null;
    }
    putHot(url, buf);
    diskKnown.add(url);
    indexKeys(url);
    return buf.slice(0);
  } catch (err) {
    console.warn('WTV HLS disk read skip:', err?.message || err);
    return null;
  }
}

function getHot(url) {
  for (const key of uriIndexKeys(url)) {
    const full = keyIndex.get(key) || (hotCache.has(key) ? key : null);
    if (full && hotCache.has(full)) {
      const buf = hotCache.get(full);
      // LRU：挪到末尾
      hotCache.delete(full);
      hotCache.set(full, buf);
      return buf;
    }
  }
  return null;
}

function isHlsUrl(playUrl) {
  return typeof playUrl === 'string' && playUrl.toLowerCase().includes('m3u8');
}

function shouldStop(playUrl, gen) {
  return activeUrl !== playUrl || gen !== prefetchGeneration;
}

async function ensureSegmentTimeline(playUrl) {
  if (!playUrl || !isHlsUrl(playUrl)) return;
  if (activeUrl === playUrl && segments.length > 0) return;
  if (playlistReadyPromise && activeUrl === playUrl) {
    await playlistReadyPromise;
    return;
  }

  const gen = prefetchGeneration;
  const task = (async () => {
    const mediaPlaylistUrl = await resolveMediaPlaylistUrl(playUrl);
    if (!mediaPlaylistUrl || shouldStop(playUrl, gen)) return;
    const { finalUrl, text } = await readPlaylist(mediaPlaylistUrl);
    if (!text || shouldStop(playUrl, gen)) return;
    const filtered = filterM3u8Ads(text, FilterLevel.STRONG, finalUrl);
    const parsed = parseMediaSegments(filtered.split('\n'), finalUrl);
    if (shouldStop(playUrl, gen)) return;
    segments = parsed;
  })();

  playlistReadyPromise = task.finally(() => {
    if (playlistReadyPromise === task) playlistReadyPromise = null;
  });
  await playlistReadyPromise;
}

function pickStartupUrls(list, limit, skipUntilSec) {
  const skipUntil = Math.max(0, Number(skipUntilSec) || 0);
  const result = [];
  for (const seg of list) {
    if (result.length >= limit) break;
    if (skipUntil > 0 && seg.endSec <= skipUntil + 0.05) continue;
    result.push(seg.url);
  }
  return result;
}

function isWarmCached(url) {
  return !!(url && (hotCache.has(url) || diskKnown.has(url)));
}

function computeContinuousAheadSec(currentSec) {
  if (!segments.length) return 0;
  let i = segments.findIndex((s) => s.endSec > currentSec + 0.05);
  if (i < 0) return 0;
  // 同步判断，避免补片前串行 has IPC 拖死吞吐
  if (!isWarmCached(segments[i].url)) return 0;
  let coveredEnd = currentSec;
  while (i < segments.length && isWarmCached(segments[i].url)) {
    coveredEnd = Math.max(coveredEnd, segments[i].endSec);
    i += 1;
  }
  return Math.max(0, coveredEnd - currentSec);
}

async function refillAhead(currentSec) {
  const playUrl = activeUrl;
  if (!playUrl || !segments.length) return;
  const gen = prefetchGeneration;
  const aheadGen = aheadGeneration;
  const ahead = computeContinuousAheadSec(currentSec);
  if (ahead >= REFILL_BELOW_SEC) return;

  const startIdx = segments.findIndex((s) => s.endSec > currentSec + 0.05);
  if (startIdx < 0) return;

  const pending = [];
  for (let i = startIdx; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.startSec - currentSec >= TARGET_AHEAD_SEC) break;
    if (!isWarmCached(seg.url)) pending.push(seg.url);
    if (seg.endSec - currentSec >= TARGET_AHEAD_SEC) break;
  }
  if (!pending.length || shouldStop(playUrl, gen) || aheadGen !== aheadGeneration) return;

  await mapPool(
    pending,
    AHEAD_CONCURRENCY,
    (u) => cacheOne(playUrl, u, gen),
    () => shouldStop(playUrl, gen) || aheadGen !== aheadGeneration
  );
}

/** 滑动窗口并发：始终保持 concurrency 路在飞，比分批 await 更能打满带宽 */
async function mapPool(items, concurrency, worker, shouldAbort) {
  if (!items.length) return;
  let next = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const run = async () => {
    while (next < items.length) {
      if (shouldAbort && shouldAbort()) return;
      const idx = next;
      next += 1;
      await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: limit }, () => run()));
}

async function cacheOne(playUrl, url, gen) {
  if (!url || shouldStop(playUrl, gen)) return false;
  if (hotCache.has(url)) return true;

  const inflight = fetchInFlight.get(url);
  if (inflight) return inflight;

  const job = (async () => {
    const api = diskApi();
    try {
      if (shouldStop(playUrl, gen)) return false;

      // 已标记落盘：读盘预热热缓存，不占外网
      if (diskKnown.has(url) && api?.hlsCacheRead) {
        const data = await api.hlsCacheRead(url);
        if (data && data.byteLength > 0 && activeUrl === playUrl) {
          const buf = data instanceof ArrayBuffer ? data : null;
          if (buf) {
            putHot(url, buf);
            return true;
          }
        }
      }

      // 优先渲染进程 fetch（HTTP/2 多路复用，同 host 多片可跑到数十 MB/s）
      try {
        const buf = await fetchBinary(url);
        if (!buf || !buf.byteLength || activeUrl !== playUrl || shouldStop(playUrl, gen)) {
          return false;
        }
        putHot(url, buf);
        diskKnown.add(url);
        indexKeys(url);
        if (api?.hlsCachePut) {
          // 落盘不阻塞继续拉下一片
          api.hlsCachePut(url, buf).catch(() => {});
        }
        return true;
      } catch (fetchErr) {
        // 回退主进程下载（部分源 CORS/证书异常时）
        if (!api?.hlsCacheFetch) throw fetchErr;
        const data = await api.hlsCacheFetch(url);
        if (!data || !data.byteLength || activeUrl !== playUrl) return false;
        const buf = data instanceof ArrayBuffer ? data : null;
        if (!buf) return false;
        putHot(url, buf);
        diskKnown.add(url);
        indexKeys(url);
        return true;
      }
    } catch (err) {
      console.warn('WTV HLS prefetch segment skip:', url, err?.message || err);
      return false;
    } finally {
      fetchInFlight.delete(url);
    }
  })();

  fetchInFlight.set(url, job);
  return job;
}

function putHot(url, buffer) {
  if (!url || !buffer) return;
  if (hotCache.has(url)) hotCache.delete(url);
  hotCache.set(url, buffer);
  indexKeys(url);
  while (hotCache.size > HOT_CACHE_MAX) {
    const oldest = hotCache.keys().next().value;
    hotCache.delete(oldest);
  }
}

function indexKeys(url) {
  for (const key of uriIndexKeys(url)) {
    keyIndex.set(key, url);
  }
}

async function resolveMediaPlaylistUrl(playUrl) {
  const { finalUrl, text } = await readPlaylist(playUrl);
  if (!text) return null;
  return pickMediaPlaylistUrl(text.split('\n'), finalUrl);
}

async function readPlaylist(url) {
  const res = await fetch(url, { credentials: 'omit', mode: 'cors' });
  if (!res.ok) throw new Error(`playlist HTTP ${res.status}`);
  const text = await res.text();
  const finalUrl = res.url || url;
  return { finalUrl, text };
}

async function fetchBinary(url) {
  const res = await fetch(url, { credentials: 'omit', mode: 'cors' });
  if (!res.ok) throw new Error(`segment HTTP ${res.status}`);
  return res.arrayBuffer();
}

/** Master 按 BANDWIDTH 取最高清媒体清单 */
export function pickMediaPlaylistUrl(lines, playUrl) {
  const variants = [];
  let pendingBandwidth = -1;
  let pendingResolution = false;
  let expectVariantUri = false;
  for (const raw of lines) {
    const line = String(raw || '').trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      expectVariantUri = true;
      const m = line.match(BANDWIDTH_ATTR);
      pendingBandwidth = m ? Number(m[1]) || -1 : -1;
      pendingResolution = /RESOLUTION=/i.test(line);
      continue;
    }
    if (line.startsWith('#')) continue;
    if (expectVariantUri) {
      variants.push({
        bandwidth: pendingBandwidth,
        hasResolution: pendingResolution,
        uri: line,
      });
      expectVariantUri = false;
    }
  }
  if (!variants.length) return playUrl;
  const pool = variants.some((v) => v.hasResolution)
    ? variants.filter((v) => v.hasResolution)
    : variants;
  let best = pool[0];
  for (const v of pool) {
    if (v.bandwidth > best.bandwidth) best = v;
  }
  return resolveAgainst(playUrl, best.uri);
}

/** 解析已过滤媒体清单为带时间轴的分片列表 */
export function parseMediaSegments(filteredLines, playlistUrl) {
  const result = [];
  let elapsedSec = 0;
  let pendingDur = 0;
  for (const raw of filteredLines) {
    const line = String(raw || '').trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const sec = Number(line.substring(line.indexOf(':') + 1).split(',')[0].trim());
      pendingDur = Number.isFinite(sec) && sec > 0 ? sec : 0;
      continue;
    }
    if (line.startsWith('#')) continue;
    if (line.toLowerCase().includes('.m3u8')) continue;
    const dur = pendingDur > 0 ? pendingDur : 5;
    pendingDur = 0;
    const startSec = elapsedSec;
    const endSec = elapsedSec + dur;
    result.push({
      url: resolveAgainst(playlistUrl, line),
      startSec,
      endSec,
    });
    elapsedSec = endSec;
  }
  return result;
}

export function mediaSegmentUrls(filteredLines, playlistUrl, limit, skipUntilSec = 0) {
  return pickStartupUrls(
    parseMediaSegments(filteredLines, playlistUrl),
    limit,
    skipUntilSec
  );
}

function resolveAgainst(baseUrl, ref) {
  try {
    return new URL(ref, baseUrl).toString();
  } catch (_) {
    return ref;
  }
}

function uriIndexKeys(url) {
  const keys = [url];
  try {
    const u = new URL(url);
    const path = u.pathname || '';
    const q = u.search || '';
    if (path) keys.push(path + q);
    const name = path.split('/').pop();
    if (name) keys.push(name + q);
  } catch (_) { /* ignore */ }
  return keys;
}
