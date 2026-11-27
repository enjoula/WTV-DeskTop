/**
 * 视频下载（直链 / HLS m3u8 分片合并）
 * 输出：直链保留原扩展名；HLS 合并为 .ts（通用播放器可播）
 */
const { app, dialog, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');

/** 视频下载总开关；与渲染进程 VIDEO_DOWNLOAD_ENABLED 保持一致 */
const VIDEO_DOWNLOAD_ENABLED = false;

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** @type {Map<string, { cancelled: boolean, requests: Set<any> }>} */
const activeDownloads = new Map();

function createDownloadId() {
  return `vd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeFileName(name) {
  let n = String(name || '').trim();
  n = n.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  n = n.replace(/\s+/g, ' ').trim();
  n = n.replace(/^\.+/, '');
  if (!n || n === '.' || n === '..') {
    n = `video-${Date.now()}`;
  }
  // Windows 文件名最长约 255；留余量给扩展名
  if (n.length > 180) {
    n = n.slice(0, 180).trim();
  }
  return n;
}

function ensureExt(fileName, ext) {
  const base = sanitizeFileName(fileName.replace(/\.[^.]+$/, ''));
  const cleanExt = String(ext || '').replace(/^\./, '') || 'ts';
  return `${base}.${cleanExt}`;
}

function guessExtFromUrl(url) {
  try {
    const pathname = decodeURIComponent(new URL(url).pathname || '');
    const ext = path.extname(pathname).toLowerCase().replace(/^\./, '');
    if (['mp4', 'mkv', 'flv', 'webm', 'mov', 'm4v', 'ts', 'm2ts'].includes(ext)) {
      return ext;
    }
  } catch (_) {
    /* ignore */
  }
  return null;
}

function isHlsUrl(url) {
  const lower = String(url || '').toLowerCase();
  return lower.includes('.m3u8') || lower.includes('m3u8') || lower.includes('proxy-m3u8');
}

function resolveUrl(base, relative) {
  try {
    return new URL(relative, base).toString();
  } catch (_) {
    return relative;
  }
}

function sendProgress(sender, payload) {
  try {
    if (sender && !sender.isDestroyed()) {
      sender.send('video-download-progress', payload);
    }
  } catch (_) {
    /* ignore */
  }
}

function getDownloadsDir() {
  try {
    return app.getPath('downloads');
  } catch (_) {
    return app.getPath('userData');
  }
}

/**
 * HTTP(S) GET，支持跳转；返回 Buffer 或写入 stream
 */
function httpGet(url, options = {}) {
  const {
    headers = {},
    timeout = 60000,
    maxRedirects = 8,
    signal,
  } = options;

  return new Promise((resolve, reject) => {
    let settled = false;
    let redirects = 0;
    let currentUrl = url;
    /** @type {any} */
    let currentReq = null;

    const cleanupSignal = () => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(err);
    };

    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      resolve(value);
    };

    const onAbort = () => {
      try {
        currentReq?.destroy?.();
      } catch (_) {
        /* ignore */
      }
      fail(new Error('下载已取消'));
    };

    if (signal) {
      if (signal.aborted) {
        fail(new Error('下载已取消'));
        return;
      }
      signal.addEventListener('abort', onAbort);
    }

    const doRequest = () => {
      let urlObj;
      try {
        urlObj = new URL(currentUrl);
      } catch (e) {
        fail(new Error(`无效的下载地址: ${currentUrl}`));
        return;
      }

      const client = urlObj.protocol === 'https:' ? https : http;
      const reqHeaders = {
        'User-Agent': DEFAULT_UA,
        Accept: '*/*',
        Connection: 'keep-alive',
        ...headers,
      };

      currentReq = client.get(
        currentUrl,
        {
          headers: reqHeaders,
          timeout,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirects >= maxRedirects) {
              fail(new Error('重定向次数过多'));
              return;
            }
            redirects += 1;
            currentUrl = resolveUrl(currentUrl, res.headers.location);
            doRequest();
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            fail(new Error(`下载失败，HTTP ${status}`));
            return;
          }

          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            chunks.push(chunk);
            size += chunk.length;
            if (typeof options.onData === 'function') {
              options.onData(chunk, size, parseInt(res.headers['content-length'] || '0', 10));
            }
          });
          res.on('end', () => {
            succeed({
              buffer: Buffer.concat(chunks),
              headers: res.headers,
              url: currentUrl,
              status,
            });
          });
          res.on('error', fail);
        }
      );

      currentReq.on('timeout', () => {
        currentReq.destroy();
        fail(new Error('请求超时'));
      });
      currentReq.on('error', fail);

      if (options.trackRequest && typeof options.trackRequest === 'function') {
        options.trackRequest(currentReq);
      }
    };

    doRequest();
  });
}

function parseM3u8(content, playlistUrl) {
  const lines = String(content || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (isMaster) {
    const variants = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
      const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/i);
      const bandwidth = bandwidthMatch ? parseInt(bandwidthMatch[1], 10) : 0;
      const next = lines[i + 1];
      if (!next || next.startsWith('#')) continue;
      variants.push({
        bandwidth,
        url: resolveUrl(playlistUrl, next),
      });
    }
    variants.sort((a, b) => b.bandwidth - a.bandwidth);
    return { type: 'master', variants };
  }

  const segments = [];
  let hasKey = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-KEY')) {
      hasKey = true;
      continue;
    }
    if (line.startsWith('#')) continue;
    segments.push(resolveUrl(playlistUrl, line));
  }
  return { type: 'media', segments, hasKey };
}

async function downloadSegmentsToFile({
  segments,
  filePath,
  headers,
  downloadId,
  sender,
  fileName,
  concurrency = 4,
}) {
  const state = activeDownloads.get(downloadId);
  const total = segments.length;
  let completed = 0;
  let downloadedBytes = 0;
  let lastUpdateTime = Date.now();
  let lastDownloadedBytes = 0;
  let lastReportedSpeed = 0;

  const tmpDir = path.join(
    app.getPath('temp'),
    `wtv-dl-${downloadId}`
  );
  fs.mkdirSync(tmpDir, { recursive: true });

  const report = (extra = {}) => {
    const now = Date.now();
    const timeDiff = (now - lastUpdateTime) / 1000;
    if (timeDiff >= 0.4) {
      lastReportedSpeed = (downloadedBytes - lastDownloadedBytes) / Math.max(timeDiff, 0.001);
      lastUpdateTime = now;
      lastDownloadedBytes = downloadedBytes;
    }
    const progress = total > 0 ? (completed / total) * 100 : 0;
    sendProgress(sender, {
      downloadId,
      fileName,
      status: 'downloading',
      progress: Math.min(progress, 99.5),
      downloaded: downloadedBytes,
      total: 0,
      speed: lastReportedSpeed,
      segmentCompleted: completed,
      segmentTotal: total,
      ...extra,
    });
  };

  const downloadOne = async (index) => {
    if (state?.cancelled) {
      throw new Error('下载已取消');
    }
    const segUrl = segments[index];
    const partPath = path.join(tmpDir, `${String(index).padStart(6, '0')}.part`);
    const result = await httpGet(segUrl, {
      headers,
      timeout: 90000,
      trackRequest: (req) => {
        if (state) state.requests.add(req);
      },
      onData: (chunk) => {
        downloadedBytes += chunk.length;
      },
    });
    if (state?.cancelled) {
      throw new Error('下载已取消');
    }
    fs.writeFileSync(partPath, result.buffer);
    completed += 1;
    report();
    return partPath;
  };

  try {
    const partPaths = new Array(total);
    let nextIndex = 0;

    const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
      while (true) {
        if (state?.cancelled) throw new Error('下载已取消');
        const index = nextIndex;
        nextIndex += 1;
        if (index >= total) break;
        partPaths[index] = await downloadOne(index);
      }
    });

    await Promise.all(workers);

    // 按序合并
    const out = fs.createWriteStream(filePath, { highWaterMark: 2 * 1024 * 1024 });
    await new Promise((resolve, reject) => {
      out.on('error', reject);
      (async () => {
        try {
          for (let i = 0; i < total; i += 1) {
            if (state?.cancelled) throw new Error('下载已取消');
            const part = partPaths[i];
            const data = fs.readFileSync(part);
            if (!out.write(data)) {
              await new Promise((r) => out.once('drain', r));
            }
          }
          out.end();
          out.on('finish', resolve);
        } catch (err) {
          out.destroy();
          reject(err);
        }
      })();
    });

    sendProgress(sender, {
      downloadId,
      fileName,
      status: 'downloading',
      progress: 100,
      downloaded: downloadedBytes,
      total: downloadedBytes,
      speed: 0,
      segmentCompleted: total,
      segmentTotal: total,
    });

    return { filePath, totalBytes: fs.statSync(filePath).size };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

async function downloadDirectFile({
  url,
  filePath,
  headers,
  downloadId,
  sender,
  fileName,
}) {
  const state = activeDownloads.get(downloadId);
  let downloadedBytes = 0;
  let totalBytes = 0;
  let lastUpdateTime = Date.now();
  let lastDownloadedBytes = 0;
  let lastReportedSpeed = 0;
  let lastProgressUpdateTime = 0;

  const file = fs.createWriteStream(filePath, { highWaterMark: 2 * 1024 * 1024 });

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        file.destroy();
      } catch (_) {
        /* ignore */
      }
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (_) {
        /* ignore */
      }
      reject(err);
    };

    let urlObj;
    try {
      urlObj = new URL(url);
    } catch (e) {
      fail(new Error(`无效的下载地址: ${url}`));
      return;
    }

    const client = urlObj.protocol === 'https:' ? https : http;
    const request = client.get(
      url,
      {
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: '*/*',
          Connection: 'keep-alive',
          ...headers,
        },
        timeout: 60000,
      },
      (response) => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.resume();
          // 简单跟一次重定向：递归改用 httpGet 写文件较复杂，这里手动再请求
          request.destroy();
          downloadDirectFile({
            url: resolveUrl(url, response.headers.location),
            filePath,
            headers,
            downloadId,
            sender,
            fileName,
          })
            .then(resolve)
            .catch(fail);
          return;
        }

        if (status !== 200) {
          response.resume();
          fail(new Error(`下载失败，HTTP ${status}`));
          return;
        }

        totalBytes = parseInt(response.headers['content-length'] || '0', 10);

        response.on('data', (chunk) => {
          if (state?.cancelled) {
            response.destroy();
            fail(new Error('下载已取消'));
            return;
          }
          downloadedBytes += chunk.length;
          if (!file.write(chunk)) {
            response.pause();
            file.once('drain', () => response.resume());
          }

          const now = Date.now();
          const timeDiff = (now - lastUpdateTime) / 1000;
          if (timeDiff >= 0.5) {
            lastReportedSpeed = (downloadedBytes - lastDownloadedBytes) / timeDiff;
            lastUpdateTime = now;
            lastDownloadedBytes = downloadedBytes;
          }
          if (now - lastProgressUpdateTime >= 400) {
            const progress = totalBytes > 0 ? (downloadedBytes / totalBytes) * 100 : 0;
            sendProgress(sender, {
              downloadId,
              fileName,
              status: 'downloading',
              progress: Math.min(progress, 99.5),
              downloaded: downloadedBytes,
              total: totalBytes,
              speed: lastReportedSpeed,
            });
            lastProgressUpdateTime = now;
          }
        });

        response.on('end', () => {
          file.end();
        });
        response.on('error', fail);
      }
    );

    if (state) state.requests.add(request);

    request.on('error', fail);
    request.on('timeout', () => {
      request.destroy();
      fail(new Error('请求超时'));
    });

    file.on('finish', () => {
      if (settled) return;
      settled = true;
      try {
        const stats = fs.statSync(filePath);
        if (stats.size <= 0) {
          fail(new Error('下载的文件为空'));
          return;
        }
        sendProgress(sender, {
          downloadId,
          fileName,
          status: 'downloading',
          progress: 100,
          downloaded: stats.size,
          total: stats.size,
          speed: 0,
        });
        resolve({ filePath, totalBytes: stats.size });
      } catch (err) {
        fail(err);
      }
    });
    file.on('error', fail);
  });
}

/**
 * 弹出保存对话框并下载
 * @param {Electron.IpcMainInvokeEvent} event
 * @param {{ url: string, suggestedName: string, referer?: string }} payload
 */
async function startVideoDownload(event, payload = {}) {
  if (!VIDEO_DOWNLOAD_ENABLED) {
    throw new Error('下载功能已禁用');
  }

  const { url, suggestedName, referer } = payload;
  if (!url || typeof url !== 'string') {
    throw new Error('缺少下载地址');
  }

  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  const hls = isHlsUrl(url);
  const urlExt = guessExtFromUrl(url);
  const defaultExt = hls ? 'ts' : urlExt || 'mp4';
  const defaultName = ensureExt(suggestedName || `video-${Date.now()}`, defaultExt);
  const defaultPath = path.join(getDownloadsDir(), defaultName);

  const filters = hls
    ? [{ name: 'MPEG-TS 视频', extensions: ['ts'] }, { name: '所有文件', extensions: ['*'] }]
    : [
        { name: '视频文件', extensions: [defaultExt] },
        { name: '所有文件', extensions: ['*'] },
      ];

  const { canceled, filePath } = await dialog.showSaveDialog(senderWindow || undefined, {
    title: '保存视频',
    defaultPath,
    filters,
  });

  if (canceled || !filePath) {
    return { success: false, cancelled: true };
  }

  const downloadId = createDownloadId();
  const state = { cancelled: false, requests: new Set() };
  activeDownloads.set(downloadId, state);

  const fileName = path.basename(filePath);
  const headers = {};
  if (referer) {
    headers.Referer = referer;
    try {
      headers.Origin = new URL(referer).origin;
    } catch (_) {
      /* ignore */
    }
  } else {
    try {
      headers.Referer = new URL(url).origin + '/';
    } catch (_) {
      /* ignore */
    }
  }

  sendProgress(event.sender, {
    downloadId,
    fileName,
    status: 'starting',
    progress: 0,
    downloaded: 0,
    total: 0,
    speed: 0,
  });

  try {
    let result;
    if (hls) {
      sendProgress(event.sender, {
        downloadId,
        fileName,
        status: 'parsing',
        progress: 0,
        downloaded: 0,
        total: 0,
        speed: 0,
      });

      const playlistRes = await httpGet(url, {
        headers,
        timeout: 30000,
        trackRequest: (req) => state.requests.add(req),
      });
      if (state.cancelled) throw new Error('下载已取消');

      let playlistText = playlistRes.buffer.toString('utf8');
      let playlistUrl = playlistRes.url || url;
      let parsed = parseM3u8(playlistText, playlistUrl);

      if (parsed.type === 'master') {
        if (!parsed.variants.length) {
          throw new Error('未找到可用清晰度');
        }
        const best = parsed.variants[0];
        const mediaRes = await httpGet(best.url, {
          headers,
          timeout: 30000,
          trackRequest: (req) => state.requests.add(req),
        });
        if (state.cancelled) throw new Error('下载已取消');
        playlistText = mediaRes.buffer.toString('utf8');
        playlistUrl = mediaRes.url || best.url;
        parsed = parseM3u8(playlistText, playlistUrl);
      }

      if (parsed.type !== 'media' || !parsed.segments.length) {
        throw new Error('播放列表中没有视频分片');
      }
      if (parsed.hasKey) {
        // 仍尝试下载合并；加密流可能无法直接播放
        console.warn('[videoDownload] 检测到 EXT-X-KEY，合并后可能无法直接播放');
      }

      result = await downloadSegmentsToFile({
        segments: parsed.segments,
        filePath,
        headers,
        downloadId,
        sender: event.sender,
        fileName,
        concurrency: 4,
      });
    } else {
      result = await downloadDirectFile({
        url,
        filePath,
        headers,
        downloadId,
        sender: event.sender,
        fileName,
      });
    }

    if (state.cancelled) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (_) {
        /* ignore */
      }
      throw new Error('下载已取消');
    }

    sendProgress(event.sender, {
      downloadId,
      fileName,
      status: 'completed',
      progress: 100,
      downloaded: result.totalBytes,
      total: result.totalBytes,
      speed: 0,
      filePath: result.filePath,
    });

    return {
      success: true,
      downloadId,
      filePath: result.filePath,
      totalBytes: result.totalBytes,
    };
  } catch (error) {
    sendProgress(event.sender, {
      downloadId,
      fileName,
      status: 'error',
      progress: 0,
      downloaded: 0,
      total: 0,
      speed: 0,
      error: error.message || '下载失败',
    });
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) {
      /* ignore */
    }
    throw error;
  } finally {
    activeDownloads.delete(downloadId);
  }
}

function cancelVideoDownload(_event, downloadId) {
  const state = activeDownloads.get(downloadId);
  if (!state) return { success: false };
  state.cancelled = true;
  for (const req of state.requests) {
    try {
      req.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  return { success: true };
}

function showDownloadedFile(_event, filePath) {
  const { shell } = require('electron');
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('文件不存在');
  }
  shell.showItemInFolder(filePath);
  return { success: true };
}

module.exports = {
  VIDEO_DOWNLOAD_ENABLED,
  startVideoDownload,
  cancelVideoDownload,
  showDownloadedFile,
  sanitizeFileName,
  ensureExt,
};
