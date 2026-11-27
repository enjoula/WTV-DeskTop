// pages/Profile.js
import React, { useState, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { fetchCurrentUser, logoutUser } from '../store/authSlice';
import { updateProfile, updateAvatar, getMessageUnreadCount } from '../api/user';
import { showCenterTip } from '../utils/tips';
import PasswordDialog from '../components/PasswordDialog';
import { processAvatarUrl } from '../config/apiConfig';

const Profile = () => {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { user, loading, error } = useSelector(state => state.auth);
  const [avatarError, setAvatarError] = useState(false);
  const [showPasswordDialog, setShowPasswordDialog] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState(null);
  const [appVersion, setAppVersion] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    // 获取当前用户信息
    dispatch(fetchCurrentUser());
  }, [dispatch]);

  useEffect(() => {
    let cancelled = false;
    getMessageUnreadCount()
      .then((response) => {
        if (cancelled) return;
        const resData = response?.data || {};
        if (resData.code === 0) {
          setUnreadCount(Number(resData.data?.unread_count) || 0);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // 展示用版本号：仅 x.y.z，不含打包日期
    if (window.electronAPI?.getAppVersion) {
      window.electronAPI.getAppVersion().then(v => {
        if (v) setAppVersion(String(v).split('-')[0]);
      }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (user) {
      // 设置头像URL，处理相对路径
      const avatar = user.avatar_url || user.avatar;
      if (avatar) {
        const processedUrl = processAvatarUrl(avatar);
        console.log('原始头像URL:', avatar);
        console.log('处理后的头像URL:', processedUrl);
        setAvatarUrl(processedUrl);
      } else {
        setAvatarUrl(null);
      }
      // 重置头像错误状态
      setAvatarError(false);
    }
  }, [user]);

  // 修改密码：必须同时提交旧密码，由服务端校验后再更新
  const handleChangePassword = async ({ oldPassword, newPassword }) => {
    try {
      const response = await updateProfile({
        old_password: oldPassword,
        password: newPassword,
      });
      const resData = response?.data || {};
      if (resData.code === 0) {
        showCenterTip('密码修改成功');
        setShowPasswordDialog(false);
        return;
      }
      if (resData.code === 401) {
        showCenterTip('账号在其它设备登录，当前设备已下线');
        setTimeout(() => {
          dispatch(logoutUser()).then(() => {
            navigate('/login');
          });
        }, 1000);
        return;
      }
      throw new Error(resData.message || '密码修改失败，请稍后重试');
    } catch (err) {
      if (err?.response) {
        const resData = err.response.data || {};
        if (resData.code === 401) {
          showCenterTip('账号在其它设备登录，当前设备已下线');
          setTimeout(() => {
            dispatch(logoutUser()).then(() => {
              navigate('/login');
            });
          }, 1000);
          return;
        }
        throw new Error(resData.message || err.message || '密码修改失败，请稍后重试');
      }
      throw err;
    }
  };

  // 更换头像
  const handleChangeAvatar = async () => {
    try {
      const response = await updateAvatar();
      const resData = response?.data || {};
      const code = resData.code;

      if (code === 0) {
        // 成功：从返回数据中获取新头像地址并立即更新显示
        // 尝试多种可能的数据结构
        const newAvatarUrl = resData.data?.avatar_url || 
                            resData.data?.avatar || 
                            resData.avatar_url || 
                            resData.avatar ||
                            (resData.data && typeof resData.data === 'string' ? resData.data : null);
        
        console.log('头像接口返回数据:', resData);
        console.log('提取的头像URL:', newAvatarUrl);
        
        if (newAvatarUrl) {
          // 处理头像URL，确保是完整URL
          const processedUrl = processAvatarUrl(newAvatarUrl);
          console.log('更换头像 - 原始URL:', newAvatarUrl);
          console.log('更换头像 - 处理后URL:', processedUrl);
          setAvatarUrl(processedUrl);
          setAvatarError(false);
          showCenterTip('头像更换成功');
          
          // 同时更新 Redux 中的用户信息
          dispatch(fetchCurrentUser());
        } else {
          // 如果没有返回头像地址，重新获取用户信息
          console.log('接口未返回头像URL，重新获取用户信息');
      dispatch(fetchCurrentUser());
          showCenterTip('头像更换成功');
        }
      } else if (code === 401) {
        showCenterTip('账号在其它设备登录，当前设备已下线');
        setTimeout(() => {
          dispatch(logoutUser()).then(() => {
            navigate('/login');
          });
        }, 1000);
      } else if (code === 400) {
        showCenterTip('操作太频繁，请在10分钟后尝试！');
      } else if (code === 500) {
        showCenterTip('头像生成失败，请稍后重试');
      } else {
        const errorMsg = resData.message || '更新失败，请稍后重试';
        showCenterTip(errorMsg);
      }
    } catch (err) {
      console.error('更新头像失败:', err);
      const resData = err?.response?.data || {};
      const code = resData.code;

      if (code === 401) {
        showCenterTip('账号在其它设备登录，当前设备已下线');
        setTimeout(() => {
          dispatch(logoutUser()).then(() => {
            navigate('/login');
          });
        }, 1000);
      } else if (code === 400) {
        showCenterTip('操作太频繁，请在10分钟后尝试！');
      } else if (code === 500) {
        showCenterTip('头像生成失败，请稍后重试');
      } else {
        const errorMsg = resData.message || err?.message || '更新失败，请稍后重试';
        showCenterTip(errorMsg);
      }
    }
  };

  const handleLogout = () => {
    dispatch(logoutUser()).then(() => {
      navigate('/login');
    });
  };

  if (loading) {
    return <div className="loading">加载中...</div>;
  }

  if (error) {
    return <div className="error-message">{error}</div>;
  }

  if (!user) {
    return <div className="error-message">请先登录</div>;
  }

  return (
    <div className="profile-page">
      <div className="profile-header-modern">
        <div className="profile-header-content">
          <h1 className="profile-title">个人中心</h1>
          <p className="profile-subtitle">管理您的账户信息和设置</p>
        </div>
      </div>
      
      <div className="profile-content-wrapper">
        <div className="profile-card profile-card-avatar">
          <div className="avatar-section-modern">
            <div className="avatar-wrapper">
              {avatarUrl && !avatarError ? (
                <div className="avatar-image-container">
                  <img 
                    src={avatarUrl} 
                    alt="头像"
                    className="avatar-image"
                    onError={() => {
                      setAvatarError(true);
                    }}
                  />
                  <div className="avatar-overlay"></div>
                </div>
              ) : (
                <div className="avatar-placeholder-modern">
                  <span className="avatar-initial">{(user?.username || '用')[0]}</span>
                </div>
              )}
              <button onClick={handleChangeAvatar} className="change-avatar-btn-modern">
                <span className="avatar-btn-icon">🔄</span>
                <span>换一换</span>
              </button>
            </div>
          </div>
        </div>
        
        <div className="profile-card profile-card-info">
          <div className="info-section-modern">
            <div className="info-section-header">
              <div className="info-section-icon">👤</div>
            <h2>基本信息</h2>
            </div>
            <div className="info-items-modern">
              <div className="info-item-modern">
                <div className="info-item-label">
                  <span className="info-icon">🆔</span>
                  <span>用户ID</span>
                </div>
                <div className="info-item-value">
                  <span className="info-value-text">{user.user_id || user.id || '未知'}</span>
                </div>
              </div>
              
              <div className="info-item-modern">
                <div className="info-item-label">
                  <span className="info-icon">✏️</span>
                  <span>账号</span>
                </div>
                <div className="info-item-value">
                  <span className="info-value-text">{user.username || '未知'}</span>
                </div>
              </div>
              
              <div className="info-item-modern">
                <div className="info-item-label">
                  <span className="info-icon">💻</span>
                  <span>设备信息</span>
                </div>
                <div className="info-item-value">
                  <span className="info-value-text device-badge">{user.devices?.device || '未知设备'}</span>
                </div>
              </div>
            </div>
          </div>
              </div>
              
        <div className="profile-card profile-card-messages">
          <div className="info-section-modern">
            <div className="info-section-header">
              <div className="info-section-icon">📨</div>
              <h2>系统消息</h2>
            </div>
            <div className="info-items-modern">
              <div className="info-item-modern">
                <div className="info-item-label">
                  <span className="info-icon">🔔</span>
                  <span>处理通知</span>
                  {unreadCount > 0 ? (
                    <span className="profile-unread-badge">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  ) : null}
                </div>
                <div className="info-item-value">
                  <button
                    type="button"
                    className="btn-primary-modern"
                    onClick={() => navigate('/messages')}
                  >
                    {unreadCount > 0 ? '查看未读' : '进入消息'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="profile-card profile-card-security">
          <div className="info-section-modern">
            <div className="info-section-header">
              <div className="info-section-icon">🔒</div>
              <h2>账户安全</h2>
            </div>
            <div className="info-items-modern">
              <div className="info-item-modern">
                <div className="info-item-label">
                  <span className="info-icon">🔑</span>
                  <span>用户密码</span>
                </div>
                <div className="info-item-value">
                  <div className="password-display-modern">
                    <span className="password-mask">••••••••</span>
                    <button onClick={() => setShowPasswordDialog(true)} className="btn-primary-modern">
                      <span>🔐</span> 修改密码
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="profile-card profile-card-about">
          <div className="info-section-modern">
            <div className="info-section-header">
              <div className="info-section-icon">📦</div>
              <h2>关于应用</h2>
            </div>
            <div className="info-items-modern">
              <div className="info-item-modern info-item-version-row">
                <div className="info-item-label">
                  <span className="info-icon">🏷️</span>
                  <span>当前版本</span>
                  <span className="info-value-text app-version-mono">
                    {appVersion ? `v${appVersion}` : '获取中…'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`check-update-inline-btn${checkingUpdate ? ' is-checking' : ''}`}
                  disabled={checkingUpdate}
                  onClick={() => {
                    if (typeof window.checkAppUpdateManual !== 'function') {
                      showCenterTip('检测更新暂不可用');
                      return;
                    }
                    setCheckingUpdate(true);
                    window.checkAppUpdateManual();
                    window.setTimeout(() => setCheckingUpdate(false), 1800);
                  }}
                >
                  {checkingUpdate ? '正在检测…' : '检测更新'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      
      <div className="profile-footer-modern">
        <button onClick={handleLogout} className="logout-button-modern">
          <span className="logout-icon">🚪</span>
          <span>退出登录</span>
        </button>
      </div>

      {/* 修改密码弹窗 */}
      {showPasswordDialog && (
        <PasswordDialog
          onClose={() => setShowPasswordDialog(false)}
          onConfirm={handleChangePassword}
        />
      )}
    </div>
  );
};

export default Profile;