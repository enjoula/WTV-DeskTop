// components/Header.js
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import { logoutUser, fetchCurrentUser } from '../store/authSlice';
import { processAvatarUrl } from '../config/apiConfig';
import { didEnterHomeOrMine, fetchUnreadCountCoalesced, setLastUnreadCount } from '../utils/messageUnread';
import PlatformIcon from './PlatformIcon';

const Header = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useDispatch();
  const { isAuthenticated, user } = useSelector(state => state.auth);
  const { currentCategory } = useSelector(state => state.video || {});
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const dropdownRef = useRef(null);
  const prevPathRef = useRef('');

  const refreshUnreadCount = useCallback(async () => {
    if (!isAuthenticated) {
      setUnreadCount(0);
      return;
    }
    const count = await fetchUnreadCountCoalesced();
    setUnreadCount(count);
  }, [isAuthenticated]);

  // 仅在进入首页 / 我的 时请求未读数（另受 5 分钟节流）
  useEffect(() => {
    if (!isAuthenticated) {
      setUnreadCount(0);
      prevPathRef.current = location.pathname;
      return;
    }
    if (didEnterHomeOrMine(prevPathRef.current, location.pathname)) {
      refreshUnreadCount();
    }
    prevPathRef.current = location.pathname;
  }, [isAuthenticated, location.pathname, refreshUnreadCount]);

  // 消息页已读后仅本地清角标，不再打 unread-count
  useEffect(() => {
    const onUpdated = () => {
      setLastUnreadCount(0);
      setUnreadCount(0);
    };
    window.addEventListener('wtv-messages-updated', onUpdated);
    return () => window.removeEventListener('wtv-messages-updated', onUpdated);
  }, []);

  const handleLogout = () => {
    dispatch(logoutUser()).then(() => {
      navigate('/login');
    });
  };

  const toggleMenu = () => {
    setIsMenuOpen(!isMenuOpen);
  };

  // 应用启动时，如果用户已登录但没有用户信息，自动获取用户信息
  React.useEffect(() => {
    if (isAuthenticated && !user) {
      dispatch(fetchCurrentUser()).catch(err => {
        console.error('获取用户信息失败:', err);
      });
    }
  }, [isAuthenticated, user, dispatch]);

  // 当用户信息变化时，重置头像错误状态
  React.useEffect(() => {
    setAvatarError(false);
  }, [user?.avatar_url, user?.avatar]);

  // 不再自动获取收藏列表，只在用户进入收藏列表页面时获取

  // 点击外部区域关闭菜单
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (isMenuOpen && dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsMenuOpen(false);
      }
    };

    if (isMenuOpen) {
      // 添加事件监听器
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('touchstart', handleClickOutside);
    }

    // 清理函数：移除事件监听器
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [isMenuOpen]);

  /** 在分类列表页再次点击当前分类标题：回到第一页并刷新（由 VideoList 监听自定义事件） */
  const handleCategoryNavClick = (path, e) => {
    const pathname = location.pathname.replace(/\/$/, '') || '/';
    const target = path.replace(/\/$/, '') || '/';
    if (pathname === target) {
      e.preventDefault();
      const category = path.replace(/^\/videos\//, '').replace(/\/$/, '');
      window.dispatchEvent(
        new CustomEvent('wtv:video-list-reset', { detail: { category } })
      );
    }
  };

  const isActive = (path) => {
    const { pathname } = location;
    // 列表页：严格匹配自身路径或其子路径，避免 /videos/tv 和 /videos/tvshow 同时高亮
    if (pathname === path || pathname.startsWith(`${path}/`)) return true;
    // 详情页：根据当前记录的分类高亮
    if (pathname.startsWith('/video/') && currentCategory) {
      if (path === '/videos/movies' && currentCategory === 'movies') return true;
      if (path === '/videos/tv' && currentCategory === 'tv') return true;
      if (path === '/videos/anime' && currentCategory === 'anime') return true;
      if (path === '/videos/tvshow' && currentCategory === 'tvshow') return true;
      if (path === '/videos/documentary' && currentCategory === 'documentary') return true;
    }
    return false;
  };

  return (
    <header className="app-header">
      <div className="header-content">
        <Link to="/" className="logo">
          <img 
            src="/logo.svg" 
            alt="看视频 - WTV" 
            className="logo-image"
            onError={(e) => {
              // 如果logo.svg不存在，隐藏图片，只显示文字
              e.target.style.display = 'none';
            }}
          />
          <h1>看视频</h1>
        </Link>
        
        <nav className="main-nav">
          <Link
            to="/videos/movies"
            className={isActive('/videos/movies') ? 'active' : ''}
            onClick={(e) => handleCategoryNavClick('/videos/movies', e)}
          >
            <PlatformIcon className="nav-icon" iconName="movie" fallback="🎬" />
            <span className="nav-text">电影</span>
          </Link>
          <Link
            to="/videos/tv"
            className={isActive('/videos/tv') ? 'active' : ''}
            onClick={(e) => handleCategoryNavClick('/videos/tv', e)}
          >
            <PlatformIcon className="nav-icon" iconName="tv" fallback="📺" />
            <span className="nav-text">电视剧</span>
          </Link>
          <Link
            to="/videos/anime"
            className={isActive('/videos/anime') ? 'active' : ''}
            onClick={(e) => handleCategoryNavClick('/videos/anime', e)}
          >
            <PlatformIcon className="nav-icon" iconName="anime" fallback="🎨" />
            <span className="nav-text">动漫</span>
          </Link>
          <Link
            to="/videos/tvshow"
            className={isActive('/videos/tvshow') ? 'active' : ''}
            onClick={(e) => handleCategoryNavClick('/videos/tvshow', e)}
          >
            <PlatformIcon className="nav-icon" iconName="variety" fallback="🎪" />
            <span className="nav-text">综艺</span>
          </Link>
          <Link
            to="/videos/documentary"
            className={isActive('/videos/documentary') ? 'active' : ''}
            onClick={(e) => handleCategoryNavClick('/videos/documentary', e)}
          >
            <PlatformIcon className="nav-icon" iconName="documentary" fallback="📽️" />
            <span className="nav-text">纪录片</span>
          </Link>
        </nav>
        
        <div className="header-actions">
          <Link to="/search" className="search-link" aria-label="搜索">
            <PlatformIcon className="search-icon-header" iconName="search" fallback="🔍" />
          </Link>
          
          {isAuthenticated ? (
            <div className="user-menu">
              <div className="user-dropdown" ref={dropdownRef}>
                <button className="user-dropdown-toggle" onClick={toggleMenu}>
                  <div className="user-toggle-content">
                    <div className="user-avatar-wrap">
                      <div className="user-avatar">
                        {(user?.avatar_url || user?.avatar) && !avatarError ? (
                          <img
                            src={processAvatarUrl(user.avatar_url || user.avatar)}
                            alt={user?.username || '用户头像'}
                            onError={(e) => {
                              console.error('Header头像加载失败:', user.avatar_url || user.avatar);
                              console.error('处理后的URL:', processAvatarUrl(user.avatar_url || user.avatar));
                              setAvatarError(true);
                            }}
                            onLoad={() => {
                              console.log('Header头像加载成功:', processAvatarUrl(user.avatar_url || user.avatar));
                            }}
                            crossOrigin="anonymous"
                          />
                        ) : (
                          <span>
                            {(user?.username || '用')[0]}
                          </span>
                        )}
                      </div>
                      {unreadCount > 0 ? (
                        <span className="header-avatar-unread-dot" aria-label={`未读消息 ${unreadCount} 条`} />
                      ) : null}
                    </div>
                    <span className="user-name">
                      {user?.username || '用户'}
                    </span>
                  </div>
                </button>
                {isMenuOpen && (
                  <div className="user-dropdown-menu">
                    <Link to="/profile" onClick={toggleMenu}>个人中心</Link>
                    <Link to="/messages" onClick={toggleMenu} className="header-messages-link">
                      系统消息
                      {unreadCount > 0 ? (
                        <span className="header-unread-badge">
                          {unreadCount > 99 ? '99+' : unreadCount}
                        </span>
                      ) : null}
                    </Link>
                    <Link to="/favorites" onClick={toggleMenu}>我的收藏</Link>
                    <Link to="/play-history" onClick={toggleMenu}>播放记录</Link>
                    <button onClick={() => { handleLogout(); toggleMenu(); }}>退出登录</button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="auth-links">
              <Link
                to="/login"
                state={{
                  from: {
                    pathname: location.pathname,
                    search: location.search,
                    hash: location.hash,
                  },
                }}
              >
                登录
              </Link>
              <Link to="/register">注册</Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default Header;