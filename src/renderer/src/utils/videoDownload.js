/**
 * 桌面端视频下载：命名规则 + 取播放地址 + 调用主进程下载
 *
 * 命名：
 * - 电影：{名称}
 * - 其他（剧集/动漫/综艺/纪录片）：{名称}第{集}集
 */
import { getPlayUrl } from '../api/video';
import { API_BASE_URL, getApiBaseURL } from '../config/apiConfig';

/** 视频下载总开关；关闭后隐藏入口并拒绝发起下载 */
export const VIDEO_DOWNLOAD_ENABLED = false;

export function sanitizeDownloadBaseName(name) {
  let n = String(name || '').trim();
  n = n.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  n = n.replace(/\s+/g, ' ').trim();
  n = n.replace(/^\.+/, '');
  if (!n) n = '未命名';
  if (n.length > 160) n = n.slice(0, 160).trim();
  return n;
}

/**
 * @param {{ title: string, isMovie: boolean, episodeNumber?: string|number|null }} opts
 */
export function buildVideoDownloadFileName({ title, isMovie, episodeNumber }) {
  const base = sanitizeDownloadBaseName(title || '未命名');
  if (isMovie) {
    return base;
  }
  const ep = episodeNumber != null && episodeNumber !== '' ? String(episodeNumber) : '1';
  return `${base}第${ep}集`;
}

export function resolvePlayMediaUrl(playUrl) {
  if (!playUrl || typeof playUrl !== 'string') return '';
  const trimmed = playUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const base = getApiBaseURL() || API_BASE_URL;
  if (trimmed.startsWith('/')) {
    return `${base}${trimmed}`;
  }
  return `${base}/${trimmed}`;
}

function unwrapPlayUrlPayload(payload) {
  let data = payload;
  if (data && data.data) data = data.data;
  if (!data) return '';
  return data.play_url || data.url || '';
}

/**
 * 获取可下载的绝对播放地址
 */
export async function fetchDownloadablePlayUrl({ type, videoid, episodes }) {
  const params = { type, videoid };
  if (episodes != null && episodes !== '') {
    params.episodes = episodes;
  }
  const response = await getPlayUrl(params);
  const raw = unwrapPlayUrlPayload(response?.data ?? response);
  const absolute = resolvePlayMediaUrl(raw);
  if (!absolute) {
    throw new Error('无法获取播放地址');
  }
  return absolute;
}

/**
 * @param {{
 *   title: string,
 *   isMovie: boolean,
 *   episodeNumber?: string|number|null,
 *   type: string,
 *   videoid: string|number,
 *   onProgress?: (data: object) => void,
 * }} options
 */
export async function downloadVideoToDisk(options) {
  const {
    title,
    isMovie,
    episodeNumber = null,
    type,
    videoid,
    onProgress,
  } = options;

  if (!VIDEO_DOWNLOAD_ENABLED) {
    throw new Error('下载功能已禁用');
  }

  if (!window.electronAPI?.downloadVideo) {
    throw new Error('当前环境不支持下载（仅桌面客户端可用）');
  }

  const suggestedName = buildVideoDownloadFileName({
    title,
    isMovie,
    episodeNumber,
  });

  const playUrl = await fetchDownloadablePlayUrl({
    type,
    videoid,
    episodes: isMovie ? undefined : episodeNumber,
  });

  let unsubscribe = null;
  if (typeof onProgress === 'function' && window.electronAPI.onVideoDownloadProgress) {
    unsubscribe = window.electronAPI.onVideoDownloadProgress(onProgress);
  }

  try {
    let referer = '';
    try {
      referer = new URL(playUrl).origin + '/';
    } catch (_) {
      referer = '';
    }

    const result = await window.electronAPI.downloadVideo({
      url: playUrl,
      suggestedName,
      referer,
    });
    return result;
  } finally {
    if (typeof unsubscribe === 'function') {
      unsubscribe();
    }
  }
}

export function formatDownloadBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDownloadSpeed(bytesPerSec) {
  return `${formatDownloadBytes(bytesPerSec)}/s`;
}
