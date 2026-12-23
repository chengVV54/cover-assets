import type { AppState, HandoffThread } from './types';
import { deriveAllRisks } from './logic';
import { canViewThread } from './permissions';

export type SearchTab = 'overview' | 'team' | 'board' | 'risks' | 'approvals' | 'retro' | 'threads';

export interface SearchHit {
  tab: SearchTab;
  type: string;
  id: string; // 目标实体 id（成员用姓名），用于卡片锚点定位
  title: string;
  subtitle: string;
}

export const WORKSPACE_LABEL: Record<SearchTab, string> = {
  overview: '全局总览',
  team: '部门接口人画像',
  board: '部门看板与交接',
  risks: '跨部门风险',
  approvals: '跨部门裁决',
  retro: '复盘与时间线',
  threads: '交接通信',
};

const STATUS_TEXT: Record<string, string> = {
  todo: '待开始', doing: '进行中', blocked: '被阻塞', done: '已完成',
  approved: '已通过', rejected: '已驳回', pending: '待裁决',
};

function has(q: string, ...fields: (string | undefined)[]): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return false;
  return fields.some((f) => f && f.toLowerCase().includes(s));
}

// 跨角色 / 跨区搜索：不受当前视角过滤限制，扫描全部实体并归类到所在工作区。
export function buildSearchResults(state: AppState, query: string): SearchHit[] {
  const q = query.trim();
  if (!q) return [];

  // 当前身份（由 state.settings.view 推导）：线程检索只命中该身份可见的线程。
  const view = state.settings.view;
  const isPmo = view === 'pmo';
  const personDept = isPmo ? undefined : state.departments.find((d) => d.id === view);
  const person = {
    name: isPmo ? '管理层/PMO' : (personDept?.contact ?? '未配置接口人'),
    deptId: isPmo ? null : (personDept?.id ?? null),
    deptName: isPmo ? '管理层（全局）' : (personDept?.name ?? '未知部门'),
    isContact: !!personDept?.contact,
    isPmo,
  };

  const hits: SearchHit[] = [];
  const cap: Record<SearchTab, number> = { overview: 6, team: 8, board: 10, risks: 10, approvals: 8, retro: 14, threads: 10 };
  const used: Record<SearchTab, number> = { overview: 0, team: 0, board: 0, risks: 0, approvals: 0, retro: 0, threads: 0 };
  const push = (h: SearchHit) => {
    if (used[h.tab] < cap[h.tab]) {
      used[h.tab] += 1;
      hits.push(h);
    }
  };

  // 项目（总览）
  for (const p of state.projects) {
    if (has(q, p.name, p.owner, p.overview, p.period, p.status))
      push({ tab: 'overview', type: '项目', id: p.id, title: p.name, subtitle: `负责人 ${p.owner} · ${p.period} · ${p.status}` });
  }

  // 成员（组队与能力画像）
  for (const m of state.members) {
    if (has(q, m.name, m.role, m.dept, ...m.skills))
      push({ tab: 'team', type: '成员', id: m.name, title: m.name, subtitle: `${m.role} · ${m.dept} · ${m.skills.join('、')}` });
  }

  // 部门（部门接口人能力画像）
  for (const d of state.departments) {
    if (has(q, d.name, d.contact))
      push({ tab: 'team', type: d.enabled ? '部门' : '部门·停用', id: d.id, title: d.name, subtitle: `接口人 ${d.contact} · 排序 ${d.sort}` });
  }

  // 任务（任务看板与依赖链）
  for (const t of state.tasks) {
    if (has(q, t.name, t.owner, t.stage, t.detail, t.blockedReason)) {
      const proj = state.projects.find((p) => p.id === t.projectId)?.name ?? '';
      push({ tab: 'board', type: '任务', id: t.id, title: t.name, subtitle: `${proj} · ${t.owner} · ${STATUS_TEXT[t.status] ?? t.status}` });
    }
  }

  // 风险（风险·沟通·升级，来自任务自动推导，覆盖全部角色）
  for (const r of deriveAllRisks(state)) {
    if (has(q, r.reason, r.task.name, r.task.owner, r.task.blockedReason))
      push({ tab: 'risks', type: r.level === 'red' ? '风险 · 红' : '风险 · 黄', id: r.task.id, title: r.task.name, subtitle: r.reason });
  }

  // 裁决（裁决中心，含已通过 / 驳回）
  for (const a of state.approvals) {
    if (has(q, a.subject, a.requester, a.reason, a.type))
      push({ tab: 'approvals', type: `裁决 · ${STATUS_TEXT[a.status] ?? a.status}`, id: a.id, title: a.subject, subtitle: `${a.requester} · ${a.type}` });
  }

  // 跨部门交接（部门看板与交接）
  const dName = (id: string) => state.departments.find((d) => d.id === id)?.name ?? id;
  for (const h of state.handoffs) {
    if (has(q, h.item, dName(h.deliverDeptId), dName(h.receiveDeptId), h.contact, h.status))
      push({
        tab: 'board', type: `交接 · ${h.status === 'done' ? '已交付' : h.status === 'delivering' ? '交付中' : '待交付'}`,
        id: h.id, title: h.item, subtitle: `${dName(h.deliverDeptId)} → ${dName(h.receiveDeptId)} · 接口人 ${h.contact}`,
      });
  }

  // 交接线程（交接通信）：仅在当前身份可见线程内检索（线程标题 / 关联交接物 / 消息与提醒内容）
  const aName = (id?: string) => id ? state.approvals.find((a) => a.id === id)?.subject : undefined;
  const visibleThreads: HandoffThread[] = state.threads.filter((th) => canViewThread(state, view, person, th));
  for (const th of visibleThreads) {
    const ho = th.handoffId ? state.handoffs.find((h) => h.id === th.handoffId) : undefined;
    const msgText = th.messages.map((m) => m.text).join(' ');
    if (has(q, th.title, ho?.item, aName(th.approvalId), msgText)) {
      const dNames = th.deptIds.map(dName).join('、');
      push({
        tab: 'threads',
        type: `线程 · ${th.status === 'resolved' ? '已闭环' : '进行中'}`,
        id: th.id,
        title: th.title,
        subtitle: `${ho ? `交接物「${ho.item}」` : `裁决「${aName(th.approvalId) ?? ''}」`} · ${dNames} · ${th.messages.length} 条消息`,
      });
    }
  }

  // 时间线 / 复盘（审计日志）
  for (const l of state.auditLogs) {
    if (has(q, l.summary, l.entity, l.actor))
      push({ tab: 'retro', type: `时间线 · ${l.type}`, id: l.id, title: l.entity, subtitle: l.summary });
  }

  return hits;
}
