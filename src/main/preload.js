// preload.js
const { contextBridge, ipcRenderer } = require('electron');

function readVideoDataSync() {
  try {
    return ipcRenderer.sendSync('get-video-data-sync');
  } catch (_) {
    return null;
  }
}

const initialVideoData = readVideoDataSync();

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getVersionCode: () => ipcRenderer.invoke('get-version-code'),
  getInternalVersion: () => ipcRenderer.invoke('get-internal-version'),
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  /** 登录/注册 device：DeskTop-Mac-ARM / DeskTop-Mac-Intel / DeskTop-Win / DeskTop-Linux */
  getDevice: () => ipcRenderer.invoke('get-device'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openVideoWindow: (videoId, videoData) => ipcRenderer.invoke('open-video-window', videoId, videoData),
  openPlayerWindow: (videoId, videoData, episodeNumber) => ipcRenderer.invoke('open-player-window', videoId, videoData, episodeNumber),
  openPageWindow: (path, title) => ipcRenderer.invoke('open-page-window', path, title),
  updateVideoWindowTitle: (title) => ipcRenderer.invoke('update-video-window-title', title),
  getVideoData: () => ipcRenderer.invoke('get-video-data'),
  getVideoDataSync: () => {
    const live = readVideoDataSync();
    return live != null ? live : initialVideoData;
  },
  /** 播放窗切集时通知其它窗口同步选中集数 */
  notifyPlayerEpisodeChanged: (videoId, episodeNumber) => {
    ipcRenderer.send('player-episode-changed', { videoId, episodeNumber });
  },
  onPlayerEpisodeChanged: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('player-episode-changed', handler);
    return () => {
      ipcRenderer.removeListener('player-episode-changed', handler);
    };
  },
  downloadUpdate: (downloadUrl, fileName) => ipcRenderer.invoke('download-update', downloadUrl, fileName),
  installUpdate: (filePath) => ipcRenderer.invoke('install-update', filePath),
  onDownloadProgress: (callback) => {
    // 必须按 handler 移除，禁止 removeAllListeners，否则会清掉 App 侧进度监听
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('download-progress', handler);
    return () => {
      ipcRenderer.removeListener('download-progress', handler);
    };
  },
  /** 下载电影/剧集（当前已禁用，不暴露可用 API） */
  downloadVideo: null,
  cancelVideoDownload: null,
  showDownloadedFile: null,
  onVideoDownloadProgress: null,
  isFullScreen: () => ipcRenderer.invoke('is-full-screen'),
  setFullScreen: (flag) => ipcRenderer.invoke('set-full-screen', flag),
  /** 窗口进入/退出系统全屏时同步到渲染进程 */
  onFullscreenChanged: (callback) => {
    const handler = (_event, isFull) => callback(!!isFull);
    ipcRenderer.on('fullscreen-changed', handler);
    return () => {
      ipcRenderer.removeListener('fullscreen-changed', handler);
    };
  },
  /** 渲染进程日志转发到主进程终端（开发时搜 WTV_PLAY_LOG） */
  wtvRendererLog: (tag, payload) => {
    try {
      ipcRenderer.send('wtv-renderer-log', tag, payload);
    } catch (_) {
      /* ignore */
    }
  },
  notifyPopupReady: () => {
    try {
      ipcRenderer.send('popup-ready');
    } catch (_) { /* ignore */ }
  },
  /** HLS 分片磁盘缓存（主进程 userData/hls-segment-cache，约 2GB LRU） */
  hlsCacheHas: (url) => ipcRenderer.invoke('hls-cache-has', url),
  hlsCacheRead: (url) => ipcRenderer.invoke('hls-cache-read', url),
  hlsCachePut: (url, data) => ipcRenderer.invoke('hls-cache-put', url, data),
  hlsCacheFetch: (url) => ipcRenderer.invoke('hls-cache-fetch', url),
  hlsCacheRemove: (url) => ipcRenderer.invoke('hls-cache-remove', url),
  hlsCacheClear: () => ipcRenderer.invoke('hls-cache-clear'),
});
