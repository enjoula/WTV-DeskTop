// 站内信未读数：仅在进入首页 / 我的 时允许请求；距上次调用不足 5 分钟则复用缓存

import { getMessageUnreadCount } from '../api/user';

const MIN_INTERVAL_MS = 5 * 60 * 1000;

export function isHomeRoute(pathname = '') {
  const path = String(pathname).replace(/\/$/, '') || '/';
  return path === '/' || path === '/home' || path.startsWith('/videos');
}

export function isMineRoute(pathname = '') {
  const path = String(pathname).replace(/\/$/, '') || '/';
  return path === '/profile';
}

/** 是否处于允许拉取未读数的页面 */
export function isUnreadCountRoute(pathname = '') {
  return isHomeRoute(pathname) || isMineRoute(pathname);
}

/**
 * 是否刚进入首页或我的（从其它分区切进来，或首次落在这两类页）
 */
export function didEnterHomeOrMine(prevPathname, nextPathname) {
  const nextHome = isHomeRoute(nextPathname);
  const nextMine = isMineRoute(nextPathname);
  if (!nextHome && !nextMine) return false;

  if (prevPathname == null || prevPathname === '') return true;

  const prevHome = isHomeRoute(prevPathname);
  const prevMine = isMineRoute(prevPathname);

  if (nextHome && !prevHome) return true;
  if (nextMine && !prevMine) return true;
  return false;
}

let inflight = null;
let lastCallAt = 0;
let lastCount = 0;

/**
 * 合并并发请求；距上次真实调用不足 5 分钟则直接返回缓存
 */
export async function fetchUnreadCountCoalesced(_routeKey = 'default') {
  const now = Date.now();
  if (lastCallAt > 0 && now - lastCallAt < MIN_INTERVAL_MS) {
    return lastCount;
  }
  if (inflight) {
    return inflight;
  }

  lastCallAt = now;
  inflight = getMessageUnreadCount()
    .then((response) => {
      const resData = response?.data || {};
      if (resData.code === 0) {
        lastCount = Number(resData.data?.unread_count) || 0;
      }
      return lastCount;
    })
    .catch(() => lastCount)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function getLastUnreadCount() {
  return lastCount;
}

/** 本地已读后更新缓存，不重置 5 分钟节流 */
export function setLastUnreadCount(count) {
  lastCount = Number(count) || 0;
}
