import React from 'react';
import { Provider } from 'react-redux';
import { HashRouter as Router } from 'react-router-dom';
import store from './store';
import Routes from './Routes';
import { fetchAllFilters } from './store/videoSlice';
import { setToken, clearAuth, fetchCurrentUser } from './store/authSlice';
import { checkUpdate } from './api/app';
import UpdateDialog from './components/UpdateDialog';
import LoginDialog from './components/LoginDialog';
import { getDevicePlatformAsync } from './utils/platform';
import { syncFromPlayHistory } from './utils/playlist';
import { setPlaylist } from './store/videoSlice';
import { shouldForceUpdate } from './utils/appUpdate';
import { showCenterTip } from './utils/tips';
import './App.css';

function App() {
  const versionCodeRef = React.useRef(null);
  const platformRef = React.useRef(null);
  const versionNameRef = React.useRef(null);
  /** 本次打开（前台会话）是否已在首页触发过自动检测 */
  const checkedThisOpenRef = React.useRef(false);
  const checkingRef = React.useRef(false);
  const [version, setVersion] = React.useState(null);
  const [versionCode, setVersionCode] = React.useState(null);
  const [platform, setPlatform] = React.useState(null);
  const [updateInfo, setUpdateInfo] = React.useState(null);
  const [isForceUpdate, setIsForceUpdate] = React.useState(false);
  const [showUpdateDialog, setShowUpdateDialog] = React.useState(false);
  /** auto: 静默下完再弹；manual: 先弹窗展示内容，用户再下载/取消 */
  const [updateFlow, setUpdateFlow] = React.useState('auto');
  // 后台下载状态管理
  const [downloadState, setDownloadState] = React.useState('idle'); // idle, downloading, completed, error
  const [downloadedFilePath, setDownloadedFilePath] = React.useState(null);
  const [downloadProgress, setDownloadProgress] = React.useState(0);
  const [downloadedBytes, setDownloadedBytes] = React.useState(0);
  const [totalBytes, setTotalBytes] = React.useState(0);
  const [downloadSpeed, setDownloadSpeed] = React.useState(0);
  const [downloadErrorMessage, setDownloadErrorMessage] = React.useState(null);
  
  // 登录弹窗状态
  const [showLoginDialog, setShowLoginDialog] = React.useState(false);
  const [loginDialogConfig, setLoginDialogConfig] = React.useState({
    message: '',
    type: 'info',
    showCancel: true,
    showExtra: false,
    confirmText: '去登录',
    cancelText: '取消',
    extraText: '去注册',
    onConfirm: null,
    onCancel: null,
    onExtra: null,
  });

  // 后台下载更新（自动检测静默；手动检测时弹窗保持展示进度）
  const handleBackgroundDownload = React.useCallback(async (downloadUrl, fileName, options = {}) => {
    const { keepDialogVisible = false } = options;
    const maxRetryAttempts = 3;
    if (!window.electronAPI || !window.electronAPI.downloadUpdate) {
      console.error('下载 API 不可用');
      setDownloadState('error');
      setDownloadErrorMessage('下载功能不可用');
      if (!keepDialogVisible) {
        setShowUpdateDialog(false);
      }
      return;
    }

    try {
      if (!keepDialogVisible) {
        setShowUpdateDialog(false);
      }
      setDownloadState('downloading');
      setDownloadProgress(0);
      setDownloadedBytes(0);
      setTotalBytes(0);
      setDownloadErrorMessage(null);

      let lastError = null;
      for (let attempt = 1; attempt <= maxRetryAttempts; attempt += 1) {
        try {
          console.log(`开始后台静默下载更新文件（第 ${attempt}/${maxRetryAttempts} 次）:`, downloadUrl);
          const result = await window.electronAPI.downloadUpdate(downloadUrl, fileName);

          if (result.success) {
            setDownloadState('completed');
            setDownloadedFilePath(result.filePath);
            setDownloadProgress(100);
            console.log('后台下载完成，文件路径:', result.filePath);
            // 🔧 下载完成后，由 useEffect 自动显示弹窗
            return;
          }
          throw new Error('下载失败');
        } catch (attemptError) {
          lastError = attemptError;
          console.error(`后台下载第 ${attempt} 次失败:`, attemptError);
          if (attempt < maxRetryAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
      }
      throw lastError || new Error('下载失败');
    } catch (error) {
      console.error('后台下载失败:', error);
      setDownloadState('error');
      setDownloadErrorMessage(error.message || `下载失败，已重试 ${maxRetryAttempts} 次`);
      // 🔧 下载失败时，只有强制更新才显示弹窗
      // 非强制更新不显示，避免影响用户体验
    }
  }, []);

  // 监听下载进度
  React.useEffect(() => {
    if (!window.electronAPI || !window.electronAPI.onDownloadProgress) {
      return;
    }

    const cleanup = window.electronAPI.onDownloadProgress((data) => {
      console.log('收到下载进度:', data);
      setDownloadProgress(data.progress || 0);
      setDownloadedBytes(data.downloaded || 0);
      setTotalBytes(data.total || 0);
      if (data.speed !== undefined && data.speed !== null && data.speed > 0) {
        setDownloadSpeed(data.speed);
      }
    });

    return cleanup;
  }, []);

  // 跨窗口同步登录态：其他窗口登录/登出后，当前窗口自动同步
  React.useEffect(() => {
    const handleStorage = (event) => {
      if (event.key !== 'token') {
        return;
      }

      const nextToken = event.newValue || null;
      const currentToken = store.getState().auth?.token || null;
      if (nextToken === currentToken) {
        return;
      }

      if (nextToken) {
        store.dispatch(setToken(nextToken));
        store.dispatch(fetchCurrentUser()).catch(() => {});
      } else {
        store.dispatch(clearAuth());
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // 检查应用更新（manual=true 时给出 Toast 反馈）
  const handleCheckUpdate = React.useCallback(async (currentVersionCode, currentPlatform, options = {}) => {
    const { manual = false } = options;
    if (!currentVersionCode || !currentPlatform) {
      console.log('版本信息不完整，跳过更新检查');
      if (manual) showCenterTip('版本信息不完整，请稍后重试');
      return;
    }

    try {
      console.log('开始检查更新，平台:', currentPlatform, '版本码:', currentVersionCode, 'manual:', manual);
      const response = await checkUpdate(currentPlatform, currentVersionCode);

      let updateData = null;
      if (response.data?.data?.has_update !== undefined) {
        updateData = response.data.data;
      } else if (response.data?.has_update !== undefined) {
        updateData = response.data;
      } else if (response.has_update !== undefined) {
        updateData = response;
      }

      if (updateData && updateData.has_update) {
        if (!updateData.download_url) {
          console.error('更新数据缺少 download_url，无法进行更新');
          if (manual) showCenterTip('更新信息不完整，请稍后重试');
          return;
        }

        // 强制：is_force=true，或 version_code 百位变化（如 158→200）
        const isForce = shouldForceUpdate(
          updateData.is_force,
          currentVersionCode,
          updateData.version_code
        );

        console.log('检测到更新', {
          version_code: updateData.version_code,
          local_version_code: currentVersionCode,
          version_name: updateData.version_name,
          is_force: updateData.is_force,
          is_force_parsed: isForce,
          manual,
          platform: currentPlatform
        });

        const info = {
          version_code: updateData.version_code,
          version_name: updateData.version_name,
          download_url: updateData.download_url,
          update_content: updateData.update_content,
          file_size: updateData.file_size
        };

        setUpdateInfo(info);
        setIsForceUpdate(isForce);
        setDownloadState('idle');
        setDownloadedFilePath(null);

        if (manual) {
          // 手动检测：先展示更新内容，用户自行下载或取消
          setUpdateFlow('manual');
          setShowUpdateDialog(true);
        } else {
          // 自动检测：静默下载，下完再弹
          setUpdateFlow('auto');
          setShowUpdateDialog(false);
          const url = new URL(updateData.download_url);
          const fileName = url.pathname.split('/').pop() || `update-${updateData.version_name || Date.now()}.exe`;
          handleBackgroundDownload(updateData.download_url, fileName);
        }
      } else {
        console.log('当前已是最新版本，has_update:', updateData?.has_update);
        setUpdateInfo(null);
        setIsForceUpdate(false);
        setShowUpdateDialog(false);
        setDownloadState('idle');
        setUpdateFlow('auto');
        if (manual) showCenterTip('当前已是最新版本');
      }
    } catch (error) {
      console.error('检查更新失败:', error);
      if (manual) showCenterTip('检测更新失败，请稍后重试');
    }
  }, [handleBackgroundDownload, version]);

  const pendingHomeCheckRef = React.useRef(false);

  /**
   * 每次打开进首页检测一次；同一次前台会话内去重。
   * force/manual 可绕过去重（登录后再查、手动检测）。
   */
  const scheduleAppUpdateCheck = React.useCallback(async (options = {}) => {
    const { force = false, manual = false } = options;
    if (!force && !manual && checkedThisOpenRef.current) return;
    if (checkingRef.current) return;

    const code = versionCodeRef.current;
    const currentPlatform = platformRef.current;
    if (!code || !currentPlatform) {
      // 首页已触发但版本未就绪：就绪后补检
      if (!manual) pendingHomeCheckRef.current = true;
      console.log('更新检测：版本信息不完整，等待就绪');
      return;
    }

    if (!manual) {
      checkedThisOpenRef.current = true;
      pendingHomeCheckRef.current = false;
    }
    checkingRef.current = true;
    if (manual) showCenterTip('正在检测更新');

    try {
      await handleCheckUpdate(code, currentPlatform, { manual });
    } finally {
      checkingRef.current = false;
    }
  }, [handleCheckUpdate]);

  // 版本/平台就绪后，补跑首页待检
  React.useEffect(() => {
    if (!versionCode || !platform) return;
    if (pendingHomeCheckRef.current || window.__wtvOnHomeForUpdate) {
      scheduleAppUpdateCheck();
    }
  }, [versionCode, platform, scheduleAppUpdateCheck]);

  // 供 Routes / Profile 调用
  React.useEffect(() => {
    window.scheduleAppUpdateCheck = (opts) => {
      scheduleAppUpdateCheck(opts || {});
    };
    window.checkAppUpdateManual = () => {
      scheduleAppUpdateCheck({ force: true, manual: true });
    };
    window.markAppUpdateSessionOpen = () => {
      checkedThisOpenRef.current = false;
    };
    return () => {
      delete window.scheduleAppUpdateCheck;
      delete window.checkAppUpdateManual;
      delete window.markAppUpdateSessionOpen;
    };
  }, [scheduleAppUpdateCheck]);

  // 全局登录弹窗显示方法
  React.useEffect(() => {
    // 暴露全局方法供 client.js 调用
    window.showLoginDialog = (config) => {
      return new Promise((resolve) => {
        setLoginDialogConfig({
          message: config.message || '您还未登录，请先登录。',
          type: config.type || 'info',
          showCancel: config.showCancel !== false,
          showExtra: config.showExtra === true,
          confirmText: config.confirmText || '去登录',
          cancelText: config.cancelText || '取消',
          extraText: config.extraText || '去注册',
          onConfirm: () => {
            setShowLoginDialog(false);
            resolve(config.confirmValue !== undefined ? config.confirmValue : true);
            if (config.onConfirm) config.onConfirm();
          },
          onCancel: () => {
            setShowLoginDialog(false);
            resolve(config.cancelValue !== undefined ? config.cancelValue : false);
            if (config.onCancel) config.onCancel();
          },
          onExtra: () => {
            setShowLoginDialog(false);
            resolve(config.extraValue !== undefined ? config.extraValue : 'extra');
            if (config.onExtra) config.onExtra();
          },
        });
        setShowLoginDialog(true);
      });
    };

    // 暴露全局 alert 方法（用于警告提示）
    window.showLoginAlert = (message) => {
      return new Promise((resolve) => {
        setLoginDialogConfig({
          message: message || '您的账号已在其他设备登录且超过3台，请重新登录。',
          type: 'warning',
          showCancel: false,
          onConfirm: () => {
            setShowLoginDialog(false);
            resolve(true);
          },
          onCancel: null
        });
        setShowLoginDialog(true);
      });
    };

    return () => {
      // 清理全局方法
      delete window.showLoginDialog;
      delete window.showLoginAlert;
    };
  }, []);

  React.useEffect(() => {
    // 获取应用版本
    if (window.electronAPI && typeof window.electronAPI.getAppVersion === 'function') {
      window.electronAPI.getAppVersion().then(v => {
        setVersion(v);
        versionNameRef.current = v;
      }).catch(err => {
        console.log('获取应用版本失败:', err);
        setVersion('开发版本');
        versionNameRef.current = '开发版本';
      });
    } else {
      setVersion('开发版本');
      versionNameRef.current = '开发版本';
    }
    
    // 获取平台信息
    if (window.electronAPI && typeof window.electronAPI.getPlatform === 'function') {
      window.electronAPI.getPlatform().then(platform => {
        setPlatform(platform);
        console.log('应用平台:', platform);
      }).catch(err => {
        console.log('获取平台信息失败:', err);
      });
    }
    
    // 预初始化设备标识缓存（登录/注册 device：DeskTop-Mac-ARM/Intel、DeskTop-Win、DeskTop-Linux）
    getDevicePlatformAsync().then(device => {
      console.log('设备标识缓存已初始化:', device);
    }).catch(err => {
      console.error('初始化设备标识缓存失败:', err);
    });
    
    // 获取 VersionCode（用于版本检测和升级）
    if (window.electronAPI && typeof window.electronAPI.getVersionCode === 'function') {
      window.electronAPI.getVersionCode().then(code => {
        setVersionCode(code);
        console.log('应用 VersionCode:', code);
      }).catch(err => {
        console.log('获取 VersionCode 失败:', err);
      });
    }
    
    // 应用启动时获取所有筛选条件（只获取一次，防止 React.StrictMode 重复调用）
    const filtersState = store.getState().video.allFilters;
    if (!filtersState.loading && (!filtersState.data || Object.keys(filtersState.data).length === 0)) {
    console.log('App 初始化 - 开始获取所有筛选条件');
    store.dispatch(fetchAllFilters()).then(() => {
      console.log('App 初始化 - 筛选条件获取完成');
    }).catch(error => {
      console.error('App 初始化 - 获取筛选条件失败:', error);
    });
    } else {
      console.log('App 初始化 - 筛选条件已存在或正在加载，跳过重复调用');
    }
    
    // 📋 应用启动时，从播放记录同步到播放列表（确保历史播放记录也在播放列表中）
    try {
      const syncResult = syncFromPlayHistory();
      if (syncResult) {
        // 同步成功后，更新 Redux store 中的播放列表
        const { getPlaylist } = require('./utils/playlist');
        const playlist = getPlaylist();
        store.dispatch(setPlaylist(playlist));
        console.log('✅ 应用启动 - 播放记录已同步到播放列表，共', playlist.length, '个视频');
      }
    } catch (error) {
      console.warn('应用启动 - 从播放记录同步到播放列表失败（不影响应用使用）:', error);
    }
    
    // 调试信息：检查环境
    console.log('App 初始化');
    console.log('PUBLIC_URL:', process.env.PUBLIC_URL);
    console.log('NODE_ENV:', process.env.NODE_ENV);
    console.log('当前路径:', window.location.href);
  }, []);

  versionCodeRef.current = versionCode;
  platformRef.current = platform;
  if (version) versionNameRef.current = version;

  // 从后台回到前台：视为一次新的「打开」，允许下次进首页再检测
  React.useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkedThisOpenRef.current = false;
        console.log('应用回到前台，重置更新检测会话标记');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // 用户本次登录成功后 10 秒再检查一次；启动时已有登录态不算登录
  React.useEffect(() => {
    let wasAuthenticated = !!store.getState().auth?.isAuthenticated;
    let timer = null;

    const unsubscribe = store.subscribe(() => {
      const isAuthenticated = !!store.getState().auth?.isAuthenticated;
      if (isAuthenticated && !wasAuthenticated) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          console.log('用户登录 10 秒后，开始检查更新');
          scheduleAppUpdateCheck({ force: true });
        }, 10 * 1000);
      } else if (!isAuthenticated && timer) {
        clearTimeout(timer);
        timer = null;
      }
      wasAuthenticated = isAuthenticated;
    });

    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [scheduleAppUpdateCheck]);

  // 自动检测：下完再弹；手动检测由检测结果打开，勿在 idle 时强制重开（否则取消无效）
  React.useEffect(() => {
    if (!updateInfo) return;
    if (updateFlow === 'manual') {
      if (downloadState === 'completed' || downloadState === 'error') {
        setShowUpdateDialog(true);
      }
      return;
    }
    if (downloadState === 'completed') {
      console.log('下载完成，准备显示更新提示', { isForce: isForceUpdate });
      setShowUpdateDialog(true);
    } else if (downloadState === 'error') {
      if (isForceUpdate) {
        console.log('强制更新下载失败，显示错误提示');
        setShowUpdateDialog(true);
      } else {
        console.log('非强制更新下载失败，不显示提示');
        setShowUpdateDialog(false);
      }
    } else if (downloadState === 'downloading') {
      setShowUpdateDialog(false);
    }
  }, [downloadState, updateInfo, isForceUpdate, updateFlow]);

  // 手动弹窗内点「立即下载」：下载中保持弹窗，展示进度
  const handleDownload = React.useCallback(() => {
    if (!updateInfo?.download_url) return;
    const url = new URL(updateInfo.download_url);
    const fileName = url.pathname.split('/').pop() || `update-${updateInfo.version_name || Date.now()}.exe`;
    handleBackgroundDownload(updateInfo.download_url, fileName, {
      keepDialogVisible: updateFlow === 'manual',
    });
  }, [updateInfo, handleBackgroundDownload, updateFlow]);

  // 非强制：可取消 / 稍后安装；关闭后清状态，避免 effect 再次弹开
  const handleCloseUpdateDialog = React.useCallback(() => {
    if (isForceUpdate) {
      console.log('强制更新，不允许关闭对话框');
      return;
    }
    console.log('关闭更新对话框');
    setShowUpdateDialog(false);
    setUpdateInfo(null);
    setDownloadedFilePath(null);
    setDownloadProgress(0);
    setDownloadedBytes(0);
    setTotalBytes(0);
    setDownloadSpeed(0);
    setDownloadErrorMessage(null);
    setDownloadState('idle');
    setUpdateFlow('auto');
  }, [isForceUpdate]);

  // 调试：打印当前状态
  React.useEffect(() => {
    console.log('App 状态更新:', {
      showUpdateDialog,
      hasUpdateInfo: !!updateInfo,
      updateInfo: updateInfo ? {
        version_name: updateInfo.version_name,
        download_url: updateInfo.download_url ? '有' : '无'
      } : null,
      isForceUpdate,
      shouldShowDialog: updateInfo && ((isForceUpdate && updateInfo) || (showUpdateDialog && !isForceUpdate && updateInfo))
    });
  }, [showUpdateDialog, updateInfo, isForceUpdate]);

  return (
    <Provider store={store}>
      <Router
        future={{
          v7_startTransition: true,
          v7_relativeSplatPath: true
        }}
      >
        <div className="App">
          {/* 🔧 只有在强制更新且对话框显示时，才隐藏应用内容（下载过程中不隐藏） */}
          {!(isForceUpdate && showUpdateDialog) && <Routes />}
          {/* 更新对话框显示逻辑：
              1. 强制更新：下载完成后显示（isForceUpdate 为 true 且 updateInfo 存在且 showUpdateDialog 为 true）
              2. 非强制更新：下载完成后显示（showUpdateDialog 为 true 且 updateInfo 存在） */}
          {updateInfo && showUpdateDialog && (
            <UpdateDialog
              updateInfo={updateInfo}
              isForce={isForceUpdate}
              appPlatform={platform}
              onClose={handleCloseUpdateDialog}
              onDownload={handleDownload}
              downloadState={downloadState}
              downloadedFilePath={downloadedFilePath}
              downloadProgress={downloadProgress}
              downloadedBytes={downloadedBytes}
              totalBytes={totalBytes}
              downloadSpeed={downloadSpeed}
              downloadErrorMessage={downloadErrorMessage}
              onRetryDownload={() => {
                if (updateInfo?.download_url) {
                  const url = new URL(updateInfo.download_url);
                  const fileName = url.pathname.split('/').pop() || `update-${updateInfo.version_name || Date.now()}.exe`;
                  handleBackgroundDownload(updateInfo.download_url, fileName, {
                    keepDialogVisible: updateFlow === 'manual',
                  });
                }
              }}
            />
          )}
          {/* 登录提示弹窗 */}
          {showLoginDialog && (
            <LoginDialog
              message={loginDialogConfig.message}
              type={loginDialogConfig.type}
              showCancel={loginDialogConfig.showCancel}
              showExtra={loginDialogConfig.showExtra}
              confirmText={loginDialogConfig.confirmText}
              cancelText={loginDialogConfig.cancelText}
              extraText={loginDialogConfig.extraText}
              onConfirm={loginDialogConfig.onConfirm}
              onCancel={loginDialogConfig.onCancel}
              onExtra={loginDialogConfig.onExtra}
            />
          )}
          {/* 调试：显示状态信息 */}
          {process.env.NODE_ENV === 'development' && (
            <div style={{
              position: 'fixed',
              bottom: '10px',
              right: '10px',
              background: 'rgba(0,0,0,0.7)',
              color: 'white',
              padding: '10px',
              fontSize: '12px',
              zIndex: 99999,
              borderRadius: '4px'
            }}>
              <div>showUpdateDialog: {showUpdateDialog ? 'true' : 'false'}</div>
              <div>hasUpdateInfo: {updateInfo ? 'true' : 'false'}</div>
              <div>isForceUpdate: {isForceUpdate ? 'true' : 'false'}</div>
              {updateInfo && (
                <>
                  <div>version_name: {updateInfo.version_name || 'N/A'}</div>
                  <div>download_url: {updateInfo.download_url ? '有' : '无'}</div>
                </>
              )}
            </div>
          )}
          {/* 全局版本号展示（右下角） */}
          {version && (
            <div className="app-version-badge">
              V{version}
            </div>
          )}
        </div>
      </Router>
    </Provider>
  );
}

export default App;