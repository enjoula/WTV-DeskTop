// utils/appUpdate.js
// 更新判定 / 首页路由判断（与 Android ApkUpdateInfo 对齐）

/** 首页类路由：进这些页才触发「打开进首页」自动检测 */
export function isHomeUpdateRoute(pathname = '') {
  const path = String(pathname || '').split('?')[0];
  return path === '/' || path === '/home' || path.startsWith('/videos/');
}

/** version_code 的百位：158 → 1，200 → 2，99 → 0 */
export function versionCodeHundreds(versionCode) {
  const n = Number(versionCode);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n / 100);
}

export function parseIsForceFlag(raw) {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const v = raw.toLowerCase();
    return v === 'true' || v === '1';
  }
  if (typeof raw === 'number') return raw === 1;
  return false;
}

/**
 * 强制更新仅两种策略：
 * 1. 接口 is_force === true
 * 2. 本地与远端 version_code 的百位发生变化（如 158→200）
 */
export function shouldForceUpdate(isForce, localVersionCode, remoteVersionCode) {
  if (parseIsForceFlag(isForce)) return true;
  const localH = versionCodeHundreds(localVersionCode);
  const remoteH = versionCodeHundreds(remoteVersionCode);
  if (localH === null || remoteH === null) return false;
  return localH !== remoteH;
}
