import { useEffect, useMemo, useState } from 'react';
import type { RiskLevel } from './types';
import { StoreProvider, useStore, VIEW_GLOBAL, VIEW_GLOBAL_LABEL, threadUnreadMessages } from './store';
import { buildSearchResults, WORKSPACE_LABEL } from './search';
import type { SearchHit } from './search';
import { canViewThread } from './permissions';
import { Highlight } from './ui';
import ProfilePage, { currentPerson } from './Profile';
import Overview from './workspaces/Overview';
import Team from './workspaces/Team';
import Board from './workspaces/Board';
import Risks from './workspaces/Risks';
import Approvals from './workspaces/Approvals';
import Retro from './workspaces/Retro';
import Threads from './workspaces/Threads';

type Tab = 'overview' | 'team' | 'board' | 'risks' | 'approvals' | 'retro' | 'threads';

// 侧栏导航分组：核心治理 / 协同与闭环 / 能力与配置（仅展示结构，不改任何工作区逻辑）
const TAB_GROUPS: { label: string; items: { id: Tab; label: string }[] }[] = [
  {
    label: '核心治理',
    items: [
      { id: 'overview', label: '全局总览' },
      { id: 'board', label: '部门看板与交接' },
      { id: 'risks', label: '跨部门风险' },
      { id: 'approvals', label: '跨部门裁决' },
    ],
  },
  {
    label: '协同与闭环',
    items: [
      { id: 'threads', label: '交接通信' },
      { id: 'retro', label: '复盘·权重' },
    ],
  },
  {
    label: '能力与配置',
    items: [
      { id: 'team', label: '接口人画像' },
    ],
  },
];

function Shell() {
  const { state, setProject, setView, resetDemo, dbReady } = useStore();
  const [tab, setTab] = useState<Tab>('overview');
  const [search, setSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<RiskLevel | null>(null);
  const [handoffPair, setHandoffPair] = useState<{ deliverId: string; receiveId: string } | null>(null);
  const [toast, setToast] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [focus, setFocus] = useState<{ ids: string[]; tick: number } | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  const notify = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(''), 1800);
  };

  const results = useMemo(() => buildSearchResults(state, search), [state, search]);

  // 定位候选锚点：工作区通用 hit-{tab}-{id}；看板交接行另有 ho-row-{id}
  function candidateIds(tab: string, id: string): string[] {
    return [`hit-${tab}-${id}`, ...(tab === 'board' ? [`ho-row-${id}`] : [])];
  }

  function locate(hit: SearchHit) {
    setTab(hit.tab);
    setSearchOpen(false);
    setFocus((prev) => ({ ids: candidateIds(hit.tab, hit.id), tick: (prev?.tick ?? 0) + 1 }));
  }

  function onSearchChange(v: string) {
    setSearch(v);
    setSearchOpen(true);
    if (!v.trim()) setFocus(null);
  }

  // 点击结果后：切换到对应工作区并滚动定位到该卡片（保留高亮）
  useEffect(() => {
    if (!focus) return;
    let el: HTMLElement | null = null;
    let timer = 0;
    const raf = requestAnimationFrame(() => {
      for (const id of focus.ids) {
        el = document.getElementById(id);
        if (el) break;
      }
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('located');
        timer = window.setTimeout(() => el?.classList.remove('located'), 2200);
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      el?.classList.remove('located');
    };
  }, [focus]);

  const view = state.settings.view;
  const enabledDepts = useMemo(() => state.departments.filter((d) => d.enabled).sort((a, b) => a.sort - b.sort), [state.departments]);
  const viewOptions = useMemo(
    () => [{ id: VIEW_GLOBAL, name: VIEW_GLOBAL_LABEL }, ...enabledDepts.map((d) => ({ id: d.id, name: `${d.name} · ${d.contact}` }))],
    [enabledDepts],
  );
  const options = useMemo(() => [{ id: 'all', name: '全部项目' }, ...state.projects], [state.projects]);

  // 当前身份（由部门视角推导）与未读提醒数
  const person = useMemo(() => currentPerson(state), [state]);
  const unreadCount = useMemo(() => {
    const view = state.settings.view;
    // 只统计当前身份「可见」线程的未读提醒，与个人页/列表口径一致；未参与部门不计入。
    return state.threads
      .filter((t) => t.status === 'open')
      .filter((t) => canViewThread(state, view, person, t))
      .reduce((n, t) => n + threadUnreadMessages(state, t.id, person.name).length, 0);
  }, [state, person]);

  return (
    <div className="app-shell">
      <aside className={`sidebar${navOpen ? ' open' : ''}`}>
        <div className="brand-block">
          <span className="brand-mark">◈</span>
          <div className="brand-txt">
            <b>协作与风险治理中心</b>
            <span>跨部门交接收口 · 轻量协同</span>
          </div>
        </div>
        <nav className="nav">
          {TAB_GROUPS.map((g) => (
            <div key={g.label} className="nav-group">
              <div className="nav-group-label">{g.label}</div>
              {g.items.map((t) => (
                <button
                  key={t.id}
                  className={`nav-item${tab === t.id ? ' active' : ''}`}
                  onClick={() => { setTab(t.id); setNavOpen(false); }}
                >
                  {t.label}
                  {t.id === 'threads' && unreadCount > 0 && <span className="nav-badge">{unreadCount}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="muted small">{dbReady ? '数据已就绪' : '载入中…'} · 演示模式可切换视角</div>
          <button
            className="btn sm ghost"
            title="恢复到初始演示数据（清空本地与远端持久化）"
            onClick={() => { if (window.confirm('确认重置演示数据？所有本地/远端修改将回退到初始 seed。')) { resetDemo(); notify('已重置演示数据 · 回到初始主线'); setTab('overview'); } }}
          >重置演示数据</button>
        </div>
      </aside>
      {navOpen && <div className="nav-mask" onClick={() => setNavOpen(false)} />}

      <div className="content">
        <header className="topbar">
          <button className="btn sm ghost nav-toggle" onClick={() => setNavOpen((v) => !v)} title="展开导航">☰</button>
          <label className="ctl inline">
            项目
            <select value={state.settings.activeProjectId} onChange={(e) => setProject(e.target.value)}>
              {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
          <label className="ctl inline">
            部门视角
            <select value={view} onChange={(e) => { setView(e.target.value); notify(e.target.value === VIEW_GLOBAL ? '已切换到管理层（全局），总览/看板/风险/裁决/时间线/交接均按全量展示' : `已切换到「${enabledDepts.find((d) => d.id === e.target.value)?.name ?? ''}」部门视角，看板/风险/裁决/时间线按本部门交接过滤`); }}>
              {viewOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
          <div className="search-wrap">
            <div className="search-box">
              <span className="icon">⌕</span>
              <input
                placeholder="搜索交接 / 任务 / 线程 / 人员…"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                onFocus={() => setSearchOpen(true)}
              />
              {search && <button className="btn sm ghost" onClick={() => onSearchChange('')}>清除</button>}
            </div>
            {searchOpen && search.trim() && (
              <div className="search-results">
                <div className="sr-head">共 {results.length} 条匹配 · 点击跳转到对应工作区并定位</div>
                {results.length === 0 ? (
                  <div className="sr-empty">没有匹配「{search}」的结果</div>
                ) : (
                  <div className="sr-list">
                    {results.map((h, i) => (
                      <button key={`${h.tab}-${h.id}-${i}`} className="sr-item" onClick={() => locate(h)}>
                        <span className={`sr-ws ws-${h.tab}`}>{WORKSPACE_LABEL[h.tab]}</span>
                        <span className="sr-type">{h.type}</span>
                        <span className="sr-main">
                          <span className="sr-title"><Highlight text={h.title} query={search} /></span>
                          <span className="sr-sub"><Highlight text={h.subtitle} query={search} /></span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <span className="spacer" />
          <button className="ident" onClick={() => setProfileOpen(true)} title="打开个人页">
            <span className="ident-avatar">{person.name.slice(0, 1)}</span>
            <span className="ident-txt">
              <b>{person.name}</b>
              <span className="ident-sub">{person.deptName}{person.isContact ? ' · 部门接口人' : ''}</span>
            </span>
            {unreadCount > 0 && <span className="ident-badge">{unreadCount}</span>}
          </button>
        </header>

      <main className="main">
        {tab === 'overview' && (
          <Overview
            search={search}
            onOpenBoard={(pid) => { setProject(pid); setTab('board'); }}
            onOpenRisks={(level) => { setRiskFilter(level); setTab('risks'); }}
            onOpenRetro={() => setTab('retro')}
            onOpenApprovals={() => setTab('approvals')}
            onOpenHandoffs={(deliverId, receiveId, pid) => { setHandoffPair({ deliverId, receiveId }); if (pid) setProject(pid); setTab('board'); notify('已跳转到该部门对的交接列表'); }}
            notify={notify}
          />
        )}
        {tab === 'team' && <Team search={search} notify={notify} />}
        {tab === 'board' && <Board search={search} handoffPair={handoffPair} onClearHandoffPair={() => setHandoffPair(null)} notify={notify} />}
        {tab === 'risks' && <Risks search={search} initialFilter={riskFilter} notify={notify} />}
        {tab === 'approvals' && <Approvals search={search} notify={notify} />}
        {tab === 'retro' && <Retro search={search} notify={notify} onBackTeam={() => setTab('team')} />}
        {tab === 'threads' && <Threads search={search} notify={notify} focus={focus} />}
      </main>
      </div>

      {profileOpen && (
        <ProfilePage
          onClose={() => setProfileOpen(false)}
          onLocate={(t, id) => {
            setTab(t);
            setProfileOpen(false);
            setFocus((prev) => ({ ids: candidateIds(t, id), tick: (prev?.tick ?? 0) + 1 }));
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
