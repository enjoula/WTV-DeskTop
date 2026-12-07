// pages/VideoList.js
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import { 
  fetchMovies, 
  fetchTVShows, 
  fetchAnime, 
  fetchVarietyShows, 
  fetchDocumentaries,
  filterVideoList,
  clearFilterResults,
  setCurrentCategory,
} from '../store/videoSlice';
import FilterPanel from '../components/FilterPanel';
import VideoImage from '../components/VideoImage';
import StarRating from '../components/StarRating';

const hasSelectedFilters = (filters = {}) =>
  Object.keys(filters).some((key) => filters[key] && filters[key] !== '');

const buildFilterRequestParams = (category, filters, pageNum) => {
  const filterMapping = {
    regions: 'country',
    years: 'year',
    genres: 'tags',
  };
  const typeMapping = {
    movies: 'movie',
    tv: 'tv',
    anime: 'anime',
    tvshow: 'tvshow',
    documentary: 'doc',
  };

  return Object.entries(filters).reduce((acc, [key, value]) => {
    if (value && value !== '') {
      const apiKey = filterMapping[key] || key;
      acc[apiKey] = value;
    }
    return acc;
  }, {
    type: typeMapping[category] || category,
    page: pageNum,
    size: 10,
  });
};

const VideoList = () => {
  const { category } = useParams();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const pageStorageKey = useCallback((targetCategory) => `videoList.page.${targetCategory}`, []);
  const scrollStorageKey = useCallback((targetCategory) => `videoList.scroll.${targetCategory}`, []);
  const readStoredNumber = useCallback((key) => {
    if (!key) {
      return null;
    }
    const rawValue = sessionStorage.getItem(key);
    if (rawValue === null) {
      return null;
    }
    const parsed = Number(rawValue);
    return Number.isFinite(parsed) ? parsed : null;
  }, []);
  const [page, setPage] = useState(() => {
    const storedPage = readStoredNumber(pageStorageKey(category));
    return storedPage && storedPage > 0 ? storedPage : 1;
  });
  const [activeFilters, setActiveFilters] = useState({});
  const { movies, tvShows, anime, varietyShows, documentaries, filterResults } = useSelector(state => state.video);
  const loadingRef = useRef(false); // 防止重复加载
  const observerInstance = useRef(null); // Intersection Observer 实例
  const categoryFetchedRef = useRef(null); // 记录已获取的分类，防止重复调用
  const fetchingRef = useRef(false); // 防止同一分类同时发起多个请求
  // 当前分类最近一次由用户滚动产生的位置
  const lastScrollYRef = useRef(0);
  // 标记当前分类是否已完成滚动恢复，避免数据追加时重复触发
  const restoredCategoryRef = useRef(null);
  const filtersActive = hasSelectedFilters(activeFilters);
  
  // 有筛选项时始终展示筛选结果（含加载中），避免翻页 loading 时切回未筛选列表导致乱跳
  const getCategoryData = () => {
    if (filtersActive) {
      return filterResults;
    }
    
    switch (category) {
      case 'movies': return movies;
      case 'tv': return tvShows;
      case 'anime': return anime;
      case 'tvshow': return varietyShows;
      case 'documentary': return documentaries;
      default: return movies;
    }
  };
  
  const categoryData = getCategoryData();
  
  // 调试：打印当前状态
  useEffect(() => {
    console.log('VideoList 状态更新:', {
      category,
      page,
      dataLength: categoryData.data.length,
      pagination: categoryData.pagination,
      loading: categoryData.loading,
      hasNext: categoryData.pagination?.has_next,
      total: categoryData.pagination?.total
    });
  }, [category, page, categoryData.data.length, categoryData.pagination, categoryData.loading]);
  
  // 分类切换时重置恢复标记：恢复完成前产生的滚动（新页面高度变化导致的位置截断）不记录
  useEffect(() => {
    restoredCategoryRef.current = null;
  }, [category]);

  // 只记录用户在本分类下真实滚动产生的位置。
  // 离开时不能读 window.scrollY：此时新页面已渲染，滚动位置可能已被更短的内容截断。
  useEffect(() => {
    let rafId = null;
    const persistScroll = () => {
      rafId = null;
      sessionStorage.setItem(scrollStorageKey(category), String(lastScrollYRef.current));
    };
    const handleScroll = () => {
      if (restoredCategoryRef.current !== category) {
        return;
      }
      lastScrollYRef.current = window.scrollY;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(persistScroll);
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (restoredCategoryRef.current === category) {
        sessionStorage.setItem(scrollStorageKey(category), String(lastScrollYRef.current));
      }
    };
  }, [category, scrollStorageKey]);
  
  // 分类切换后仅恢复一次滚动位置，避免加载下一页时重复触发导致“回顶”
  useEffect(() => {
    if (restoredCategoryRef.current === category) {
      return;
    }

    const savedPosition = readStoredNumber(scrollStorageKey(category)) || 0;
    const shouldWaitForData =
      savedPosition > 0 && categoryData.data.length === 0 && !categoryData.error;

    if (shouldWaitForData) {
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      window.scrollTo({ top: savedPosition, left: 0, behavior: 'auto' });
      lastScrollYRef.current = savedPosition;
      restoredCategoryRef.current = category;
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [category, categoryData.data.length, categoryData.error, readStoredNumber, scrollStorageKey]);
  
  useEffect(() => {
    // 记录当前分类，用于详情页顶部高亮
    dispatch(setCurrentCategory(category));

    // 筛选态由 filterVideoList 负责，不要再拉未筛选列表，否则会和筛选翻页互相抢数据
    if (filtersActive) {
      return;
    }

    // 防止重复调用：如果正在获取同一分类的数据，跳过
    if (fetchingRef.current && categoryFetchedRef.current === category) {
      console.log('正在获取该分类数据，跳过重复调用:', category);
      return;
    }

    // 防止重复调用：如果当前分类已经获取过数据，且数据不为空且不在加载中，则不重复调用
    if (categoryFetchedRef.current === category && categoryData.data.length > 0 && !categoryData.loading) {
      console.log('分类数据已存在，跳过重复调用:', category);
      return;
    }

    // 如果数据正在加载中，不重复调用
    if (categoryData.loading) {
      console.log('数据正在加载中，跳过重复调用:', category);
      return;
    }

    // 切换分类时的处理
    if (categoryFetchedRef.current !== category) {
      // 如果新类别没有数据，才需要获取
      if (categoryData.data.length === 0) {
        // 重置页码
        setPage(1);
        sessionStorage.setItem(pageStorageKey(category), '1');
        // 重置加载状态
        loadingRef.current = false;
        
        // 标记当前分类已开始获取
        categoryFetchedRef.current = category;
        fetchingRef.current = true;
        
        // 获取数据后，滚动位置会在专门的 useEffect 中恢复
      } else {
        // 如果已有数据，标记分类并返回（滚动位置由专门的 useEffect 处理）
        categoryFetchedRef.current = category;
        fetchingRef.current = false;
        return; // 已有数据，不需要重新获取
      }
    } else {
      // 同一分类，标记并继续
      categoryFetchedRef.current = category;
      fetchingRef.current = true;
    }
    
    // 根据类别获取数据
    const fetchData = (pageNum) => {
      const params = { page: pageNum, size: 10 }; // API文档使用 size 而不是 page_size
      let fetchPromise;
      switch (category) {
        case 'movies':
          fetchPromise = dispatch(fetchMovies(params));
          break;
        case 'tv':
          fetchPromise = dispatch(fetchTVShows(params));
          break;
        case 'anime':
          fetchPromise = dispatch(fetchAnime(params));
          break;
        case 'tvshow':
          fetchPromise = dispatch(fetchVarietyShows(params));
          break;
        case 'documentary':
          fetchPromise = dispatch(fetchDocumentaries(params));
          break;
        default:
          fetchPromise = dispatch(fetchMovies(params));
      }
      
      // 请求完成后清除 fetching 标志（滚动位置由专门的 useEffect 处理）
      fetchPromise.finally(() => {
        fetchingRef.current = false;
      });
    };
    
    fetchData(1);
  }, [category, dispatch, categoryData.loading, categoryData.data.length, pageStorageKey, filtersActive]);

  // 同步当前页码（来自分页信息或本地缓存）
  useEffect(() => {
    const currentPage = categoryData.pagination?.page;
    if (currentPage && currentPage !== page) {
      setPage(currentPage);
    }
    // 筛选翻页的页码不要写回未筛选列表的缓存，避免取消筛选后页码乱跳
    if (filtersActive) {
      return;
    }
    if (currentPage) {
      sessionStorage.setItem(pageStorageKey(category), String(currentPage));
      return;
    }
    const storedPage = readStoredNumber(pageStorageKey(category));
    if (storedPage && storedPage !== page) {
      setPage(storedPage);
    }
  }, [category, categoryData.pagination?.page, page, pageStorageKey, readStoredNumber, filtersActive]);
  
  // 懒加载：加载更多数据
  const loadMore = useCallback(() => {
    // 防止重复加载
    if (loadingRef.current || categoryData.loading) {
      return;
    }

    const pagination = categoryData.pagination || {};
    const hasNext = pagination.has_next !== undefined ? pagination.has_next : 
                   (pagination.total > 0 ? categoryData.data.length < pagination.total : true);
    
    // 如果没有下一页，不加载
    if (!hasNext) {
      return;
    }

    console.log('懒加载触发，加载更多数据');
    loadingRef.current = true;

    // 筛选态翻页：始终走筛选接口，页码只依赖筛选结果分页
    if (filtersActive) {
      const nextPage = (filterResults.pagination?.page || page || 1) + 1;
      console.log('加载筛选结果的下一页:', nextPage);
      setPage(nextPage);
      dispatch(filterVideoList(buildFilterRequestParams(category, activeFilters, nextPage))).finally(() => {
        loadingRef.current = false;
      });
      return;
    }
    
    const currentPage = categoryData.pagination?.page || page || 1;
    const nextPage = currentPage + 1;
    console.log('加载下一页:', nextPage);
    setPage(nextPage);
    sessionStorage.setItem(pageStorageKey(category), String(nextPage));
    
    // 现在 reducer 已经支持追加数据了
    const params = { page: nextPage, size: 10 }; // API文档使用 size 而不是 page_size
    console.log('请求参数:', params);
    
    const fetchPromise = (() => {
      switch (category) {
        case 'movies':
          return dispatch(fetchMovies(params));
        case 'tv':
          return dispatch(fetchTVShows(params));
        case 'anime':
          return dispatch(fetchAnime(params));
        case 'tvshow':
          return dispatch(fetchVarietyShows(params));
        case 'documentary':
          return dispatch(fetchDocumentaries(params));
        default:
          return dispatch(fetchMovies(params));
      }
    })();

    fetchPromise.finally(() => {
      loadingRef.current = false;
    });
  }, [category, page, categoryData, activeFilters, filtersActive, filterResults.pagination?.page, dispatch, pageStorageKey]);

  // 始终保持 loadMore 最新引用，避免 Observer 闭包捕获过期值
  const loadMoreRef = useRef(loadMore);
  useEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);

  // 懒加载：callback ref，DOM 元素挂载时创建 Observer，卸载时销毁
  // 避免依赖数据状态重建 Observer，防止每次追加数据后立即触发下一页加载
  const observerTargetCallback = useCallback((node) => {
    // 先销毁旧的 Observer
    if (observerInstance.current) {
      observerInstance.current.disconnect();
      observerInstance.current = null;
    }
    if (!node) return;

    observerInstance.current = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          loadMoreRef.current();
        }
      },
      { root: null, rootMargin: '100px', threshold: 0.1 }
    );
    observerInstance.current.observe(node);
  }, []); // 空依赖：callback ref 本身不需要重建
  
  // 处理筛选条件改变，自动应用筛选
  const handleFilterChange = (newFilters) => {
    setActiveFilters(newFilters);
    setPage(1); // 重置到第一页
    loadingRef.current = false;
    // 换筛选时回到顶部，避免沿用上一列表的滚动位置造成观感跳动
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    lastScrollYRef.current = 0;
    sessionStorage.setItem(scrollStorageKey(category), '0');
    sessionStorage.setItem(pageStorageKey(category), '1');
    
    // 如果有筛选条件，使用筛选接口；否则加载原始数据
    if (hasSelectedFilters(newFilters)) {
      dispatch(filterVideoList(buildFilterRequestParams(category, newFilters, 1)));
    } else {
      dispatch(clearFilterResults());
      // 没有筛选条件，加载原始数据
      const params = { page: 1, size: 10 };
      switch (category) {
        case 'movies':
          dispatch(fetchMovies(params));
          break;
        case 'tv':
          dispatch(fetchTVShows(params));
          break;
        case 'anime':
          dispatch(fetchAnime(params));
          break;
        case 'tvshow':
          dispatch(fetchVarietyShows(params));
          break;
        case 'documentary':
          dispatch(fetchDocumentaries(params));
          break;
        default:
          dispatch(fetchMovies(params));
      }
    }
  };

  const handleFilterChangeRef = useRef(handleFilterChange);
  handleFilterChangeRef.current = handleFilterChange;

  // 顶部导航：在当前列表页再次点击同一分类标题时，回到第一页并重新请求
  useEffect(() => {
    const onListReset = (e) => {
      if (e.detail?.category !== category) return;
      sessionStorage.setItem(scrollStorageKey(category), '0');
      sessionStorage.setItem(pageStorageKey(category), '1');
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      lastScrollYRef.current = 0;
      restoredCategoryRef.current = category;
      loadingRef.current = false;
      handleFilterChangeRef.current(activeFilters);
    };
    window.addEventListener('wtv:video-list-reset', onListReset);
    return () => window.removeEventListener('wtv:video-list-reset', onListReset);
  }, [category, activeFilters, scrollStorageKey, pageStorageKey]);
  
  // 切换分类时重置筛选条件
  useEffect(() => {
    setActiveFilters({});
    dispatch(clearFilterResults());
  }, [category, dispatch]);
  
  return (
    <div className="video-list-page">
      <div className="filter-section">
        <FilterPanel 
          type={category} 
          onFilterChange={handleFilterChange}
        />
      </div>
      
      {categoryData.error && <div className="error-message">{categoryData.error}</div>}
      
      {categoryData.data.length === 0 && !categoryData.loading && (
        <div className="no-results">
          <p>暂无相关视频</p>
        </div>
      )}
      
      <div className="video-grid">
        {categoryData.data.map(video => (
          <div key={video.id} className="video-card">
            <div 
              onClick={() => {
                // 在新窗口打开视频详情页
                if (window.electronAPI && window.electronAPI.openVideoWindow) {
                  window.electronAPI.openVideoWindow(video.id, video);
                } else {
                  // 降级处理：如果没有 Electron API，使用 navigate（开发环境可能用到）
                  navigate(`/video/${video.id}`, { state: { video } });
                }
              }}
              className="video-card-link"
              style={{ cursor: 'pointer' }}
            >
              <div className="video-card-image">
                <VideoImage src={video.cover_url} alt={video.title} />
                {(video.is_update === 1 || video.is_update === true || video.is_new === 1 || video.is_new === true) && <span className="new-badge">新</span>}
                {(video.score || video.rating) && (
                  <div className="video-rating-overlay">
                    <StarRating score={parseFloat(video.score || video.rating || 0)} />
                  </div>
                )}
              </div>
              <div className="video-card-content">
                <h3 className="video-title">{video.title}</h3>
                <div className="video-card-meta">
                  {video.release_date && (
                    <div className="video-release-date">
                      <span className="meta-label">首映:</span> <span className="meta-value">{video.release_date}</span>
                  </div>
                )}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
      
      {/* 懒加载指示器 */}
      {categoryData.data.length > 0 && (
        <>
          {/* 加载中的提示 */}
          {categoryData.loading && (
            <div className="loading" style={{ padding: '20px', textAlign: 'center' }}>
              加载中...
            </div>
          )}
          
          {/* Intersection Observer 目标元素 */}
          {(() => {
            const pagination = categoryData.pagination || {};
            const hasNext = pagination.has_next !== undefined ? pagination.has_next : 
                           (pagination.total > 0 ? categoryData.data.length < pagination.total : true);
            
            if (!hasNext) {
              return (
                <div style={{ padding: '20px', textAlign: 'center', color: '#999' }}>
                  已加载全部
                </div>
              );
            }
            
            // 返回一个不可见的观察目标元素
            return (
              <div 
                ref={observerTargetCallback}
                style={{ 
                  height: '20px', 
                  width: '100%',
                  visibility: 'hidden'
                }}
              />
            );
          })()}
        </>
      )}
    </div>
  );
};

export default VideoList;