// pages/Messages.js
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  getMessages,
  markMessageRead,
  markAllMessagesRead,
} from '../api/user';
import { showCenterTip } from '../utils/tips';

const Messages = () => {
  const navigate = useNavigate();
  const { isAuthenticated } = useSelector((state) => state.auth);
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const pageSize = 20;

  const loadMessages = useCallback(async (targetPage = 1, append = false) => {
    setLoading(true);
    try {
      const response = await getMessages({ page: targetPage, size: pageSize });
      const resData = response?.data || {};
      if (resData.code !== 0) {
        throw new Error(resData.message || '加载消息失败');
      }
      const data = resData.data || {};
      const items = Array.isArray(data.list) ? data.list : [];
      setTotal(data.total || 0);
      setPage(data.page || targetPage);
      setList((prev) => (append ? [...prev, ...items] : items));
    } catch (err) {
      showCenterTip(err.message || '加载消息失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login', { replace: true });
      return;
    }
    loadMessages(1, false);
  }, [isAuthenticated, navigate, loadMessages]);

  const handleOpen = async (item) => {
    setExpandedId((prev) => (prev === item.id ? null : item.id));
    if (item.is_read) return;

    try {
      const response = await markMessageRead(item.id);
      const resData = response?.data || {};
      if (resData.code !== 0) {
        throw new Error(resData.message || '标记已读失败');
      }
      setList((prev) =>
        prev.map((msg) => (msg.id === item.id ? { ...msg, is_read: true } : msg))
      );
      window.dispatchEvent(new CustomEvent('wtv-messages-updated'));
    } catch (err) {
      showCenterTip(err.message || '标记已读失败');
    }
  };

  const handleMarkAll = async () => {
    setMarkingAll(true);
    try {
      const response = await markAllMessagesRead();
      const resData = response?.data || {};
      if (resData.code !== 0) {
        throw new Error(resData.message || '操作失败');
      }
      setList((prev) => prev.map((msg) => ({ ...msg, is_read: true })));
      window.dispatchEvent(new CustomEvent('wtv-messages-updated'));
      showCenterTip('已全部标为已读');
    } catch (err) {
      showCenterTip(err.message || '操作失败');
    } finally {
      setMarkingAll(false);
    }
  };

  const hasMore = list.length < total;
  const unreadCount = list.filter((item) => !item.is_read).length;

  return (
    <div className="messages-page">
      <div className="messages-header">
        <div>
          <h1 className="messages-title">系统消息</h1>
          <p className="messages-subtitle">反馈与搜索问题的处理通知</p>
        </div>
        <div className="messages-actions">
          <button
            type="button"
            className="messages-secondary-btn"
            onClick={() => navigate('/profile')}
          >
            返回个人中心
          </button>
          <button
            type="button"
            className="messages-primary-btn"
            disabled={markingAll || unreadCount === 0}
            onClick={handleMarkAll}
          >
            {markingAll ? '处理中…' : '全部已读'}
          </button>
        </div>
      </div>

      <div className="messages-list">
        {list.length === 0 && !loading ? (
          <div className="messages-empty">暂无系统消息</div>
        ) : (
          list.map((item) => {
            const expanded = expandedId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`messages-item${item.is_read ? '' : ' is-unread'}${expanded ? ' is-expanded' : ''}`}
                onClick={() => handleOpen(item)}
              >
                <div className="messages-item-top">
                  <span className="messages-item-dot" aria-hidden="true" />
                  <div className="messages-item-main">
                    <div className="messages-item-title-row">
                      <h3>{item.title}</h3>
                      <time>{item.created_at}</time>
                    </div>
                    <p className={`messages-item-content${expanded ? ' is-full' : ''}`}>
                      {item.content}
                    </p>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      <div className="messages-footer">
        {loading ? <span>加载中…</span> : null}
        {!loading && hasMore ? (
          <button
            type="button"
            className="messages-secondary-btn"
            onClick={() => loadMessages(page + 1, true)}
          >
            加载更多
          </button>
        ) : null}
        {!loading && !hasMore && list.length > 0 ? (
          <span className="messages-end">没有更多了</span>
        ) : null}
      </div>
    </div>
  );
};

export default Messages;
