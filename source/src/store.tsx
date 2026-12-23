import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import type { ReactNode } from 'react';
import type { AppState, Approval, Department, Handoff, HandoffThread, Role, ThreadMessage } from './types';
import { createSeedState, normalizeState } from './seed';
import { clearLocal, fetchRemote, loadLocal, pushRemote, saveLocal } from './api';
import { idPrefix } from './logic';

// 兼容旧字段（不再驱动视角过滤，仅保留导出避免破坏引用）
export const ROLE_LABEL: Record<Role, string> = {
  boss: '管理层', lead: '项目负责人', hr: 'HR', dev: '开发', qa: '测试', ops: '运维',
};

// 当前部门视角下的署名（操作人 / 审计）
export function viewActor(s: AppState): string {
  if (s.settings.view === 'pmo') return '管理层/PMO';
  const d = s.departments.find((x) => x.id === s.settings.view);
  return d ? `${d.name}·${d.contact}` : '部门视角';
}

export const VIEW_GLOBAL = 'pmo';
export const VIEW_GLOBAL_LABEL = '管理层（全局）';

interface Ctx {
  state: AppState;
  dbReady: boolean;
  update: (fn: (s: AppState) => AppState) => void;
  setProject: (id: string) => void;
  setView: (v: string) => void;
  resetDemo: () => void;
  log: (type: string, entity: string, summary: string, projectId?: string) => void;
  addDepartment: (name: string, contact: string) => void;
  patchDepartment: (id: string, patch: Partial<Department>) => void;
  removeDepartment: (id: string) => void;
  moveDepartment: (id: string, dir: -1 | 1) => void;
  addHandoff: (h: Omit<Handoff, 'id' | 'updatedAt'>) => void;
  patchHandoff: (id: string, patch: Partial<Handoff>) => void;
  removeHandoff: (id: string) => void;
  addThread: (t: Omit<HandoffThread, 'id' | 'createdAt' | 'updatedAt' | 'messages'>) => string;
  patchThread: (id: string, patch: Partial<HandoffThread>) => void;
  removeThread: (id: string) => void;
  archiveThread: (id: string, reason?: string) => void;
  restoreThread: (id: string) => void;
  addThreadMessage: (threadId: string, msg: Omit<ThreadMessage, 'id' | 'ts' | 'updatedAt'>) => void;
  markThreadMessageRead: (threadId: string, msgId: string, reader: string) => void;
  completeThreadHandoff: (threadId: string) => boolean;
}

// 数据层派生：某线程对某人的未读紧急提醒（不落冗余字段，避免双写不一致）
export function threadUnreadMessages(s: AppState, threadId: string, personName: string): ThreadMessage[] {
  const th = s.threads.find((x) => x.id === threadId);
  if (!th || th.status === 'resolved') return [];
  return th.messages.filter(
    (m) => m.tags.includes('urgent') && m.sender !== personName && !(m.reminderReadBy ?? []).includes(personName),
  );
}

const StoreCtx = createContext<Ctx | null>(null);

export function useStore(): Ctx {
  const c = useContext(StoreCtx);
  if (!c) throw new Error('useStore must be used within StoreProvider');
  return c;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef<{ state: AppState; hadLocal: boolean } | null>(null);
  if (!initialRef.current) {
    const raw = loadLocal();
    initialRef.current = raw
      ? { state: normalizeState(raw), hadLocal: true }
      : { state: createSeedState(), hadLocal: false };
  }
  const [state, setState] = useState<AppState>(initialRef.current.state);
  const [dbReady, setDbReady] = useState(false);
  const firstSync = useRef(true);
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 首次挂载：本地无数据时尝试读远端托管库
  useEffect(() => {
    if (!initialRef.current?.hadLocal) {
      fetchRemote().then((r) => {
        if (r) setState(normalizeState(r));
        setDbReady(true);
      });
    } else {
      setDbReady(true);
    }
  }, []);

  // 状态变化：先写本地，再防抖写穿远端
  useEffect(() => {
    saveLocal(state);
    if (firstSync.current) {
      firstSync.current = false;
      return;
    }
    if (pushTimer.current) clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(() => void pushRemote(state), 400);
  }, [state]);

  const update = useCallback((fn: (s: AppState) => AppState) => {
    setState((prev) => fn(prev));
  }, []);

  const log = useCallback((type: string, entity: string, summary: string, projectId?: string) => {
    setState((prev) => ({
      ...prev,
      auditLogs: [
        { id: idPrefix('l'), ts: new Date().toISOString(), actor: viewActor(prev), type, entity, summary, projectId },
        ...prev.auditLogs,
      ].slice(0, 400),
    }));
  }, []);

  const setProject = useCallback((id: string) => {
    setState((prev) => ({ ...prev, settings: { ...prev.settings, activeProjectId: id } }));
  }, []);

  const setView = useCallback((v: string) => {
    setState((prev) => ({ ...prev, settings: { ...prev.settings, view: v } }));
  }, []);

  const addDepartment = useCallback((name: string, contact: string) => {
    setState((prev) => {
      const maxSort = prev.departments.reduce((m, d) => Math.max(m, d.sort), 0);
      const dept: Department = { id: idPrefix('d'), name, contact, sort: maxSort + 1, enabled: true, updatedAt: new Date().toISOString() };
      const logs = [{ id: idPrefix('l'), ts: dept.updatedAt, actor: viewActor(prev), type: '部门', entity: name, summary: `新增部门「${name}」，接口人 ${contact}` }];
      return { ...prev, departments: [...prev.departments, dept], auditLogs: [...logs, ...prev.auditLogs].slice(0, 400) };
    });
  }, []);

  const patchDepartment = useCallback((id: string, patch: Partial<Department>) => {
    setState((prev) => ({
      ...prev,
      departments: prev.departments.map((d) => (d.id === id ? { ...d, ...patch, updatedAt: new Date().toISOString() } : d)),
    }));
  }, []);

  const removeDepartment = useCallback((id: string) => {
    setState((prev) => {
      const dept = prev.departments.find((d) => d.id === id);
      const logs = dept ? [{ id: idPrefix('l'), ts: new Date().toISOString(), actor: viewActor(prev), type: '部门', entity: dept.name, summary: `删除部门「${dept.name}」` }] : [];
      return {
        ...prev,
        departments: prev.departments.filter((d) => d.id !== id),
        handoffs: prev.handoffs.filter((h) => h.deliverDeptId !== id && h.receiveDeptId !== id),
        settings: { ...prev.settings, view: prev.settings.view === id ? VIEW_GLOBAL : prev.settings.view },
        auditLogs: [...logs, ...prev.auditLogs].slice(0, 400),
      };
    });
  }, []);

  const moveDepartment = useCallback((id: string, dir: -1 | 1) => {
    setState((prev) => {
      const sorted = [...prev.departments].sort((a, b) => a.sort - b.sort);
      const i = sorted.findIndex((d) => d.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= sorted.length) return prev;
      [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
      const reordered = sorted.map((d, idx) => ({ ...d, sort: idx + 1 }));
      return { ...prev, departments: reordered };
    });
  }, []);

  const addHandoff = useCallback((h: Omit<Handoff, 'id' | 'updatedAt'>) => {
    setState((prev) => {
      const hn: Handoff = { ...h, id: idPrefix('h'), updatedAt: new Date().toISOString() };
      const dn = (x: string) => prev.departments.find((d) => d.id === x)?.name ?? x;
      const logs = [{ id: idPrefix('l'), ts: hn.updatedAt, actor: viewActor(prev), type: '交接', entity: hn.item, summary: `新建交接：${dn(hn.deliverDeptId)} → ${dn(hn.receiveDeptId)} 交付「${hn.item}」`, projectId: hn.projectId }];
      return { ...prev, handoffs: [hn, ...prev.handoffs], auditLogs: [...logs, ...prev.auditLogs].slice(0, 400) };
    });
  }, []);

  const patchHandoff = useCallback((id: string, patch: Partial<Handoff>) => {
    setState((prev) => ({
      ...prev,
      handoffs: prev.handoffs.map((h) => (h.id === id ? { ...h, ...patch, updatedAt: new Date().toISOString() } : h)),
    }));
  }, []);

  const removeHandoff = useCallback((id: string) => {
    setState((prev) => ({ ...prev, handoffs: prev.handoffs.filter((h) => h.id !== id) }));
  }, []);

  // ── 交接线程（增量）：新建返回线程 id，便于创建后直接跳转定位 ──
  const addThread = useCallback((t: Omit<HandoffThread, 'id' | 'createdAt' | 'updatedAt' | 'messages'>) => {
    const tid = idPrefix('t');
    setState((prev) => {
      const now = new Date().toISOString();
      const th: HandoffThread = { ...t, id: tid, messages: [], createdAt: now, updatedAt: now };
      const dn = (x: string) => prev.departments.find((d) => d.id === x)?.name ?? x;
      const bound = th.handoffId ? prev.handoffs.find((h) => h.id === th.handoffId) : undefined;
      const entity = bound ? `交接「${bound.item}」` : `裁决「${prev.approvals.find((a) => a.id === th.approvalId)?.subject ?? ''}」`;
      const logs = [{ id: idPrefix('l'), ts: now, actor: viewActor(prev), type: '线程', entity: th.title, summary: `创建交接线程：${entity}，参与 ${th.deptIds.map(dn).join('、')}`, projectId: th.projectId }];
      return { ...prev, threads: [th, ...prev.threads], auditLogs: [...logs, ...prev.auditLogs].slice(0, 400) };
    });
    return tid;
  }, []);

  const patchThread = useCallback((id: string, patch: Partial<HandoffThread>) => {
    setState((prev) => ({
      ...prev,
      threads: prev.threads.map((x) => (x.id === id ? { ...x, ...patch, updatedAt: new Date().toISOString() } : x)),
    }));
  }, []);

  const removeThread = useCallback((id: string) => {
    setState((prev) => ({ ...prev, threads: prev.threads.filter((x) => x.id !== id) }));
  }, []);

  // 软删/归档：仅置 archived 标记并写审计，保留全部消息与历史（不物理删除）
  const archiveThread = useCallback((id: string, reason?: string) => {
    setState((prev) => {
      const th = prev.threads.find((x) => x.id === id);
      if (!th) return prev;
      const now = new Date().toISOString();
      const logs = [{ id: idPrefix('l'), ts: now, actor: viewActor(prev), type: '线程', entity: th.title, summary: `归档/软删除线程：${th.title}${reason ? `（${reason}）` : ''}`, projectId: th.projectId }];
      return {
        ...prev,
        threads: prev.threads.map((x) => (x.id === id ? { ...x, archived: true, archivedAt: now, archivedBy: viewActor(prev), updatedAt: now } : x)),
        auditLogs: [...logs, ...prev.auditLogs].slice(0, 400),
      };
    });
  }, []);

  // 恢复已归档线程（仅移除标记，写审计）
  const restoreThread = useCallback((id: string) => {
    setState((prev) => {
      const th = prev.threads.find((x) => x.id === id);
      if (!th) return prev;
      const now = new Date().toISOString();
      const logs = [{ id: idPrefix('l'), ts: now, actor: viewActor(prev), type: '线程', entity: th.title, summary: `恢复线程：${th.title}`, projectId: th.projectId }];
      return {
        ...prev,
        threads: prev.threads.map((x) => (x.id === id ? { ...x, archived: false, archivedAt: undefined, archivedBy: undefined, updatedAt: now } : x)),
        auditLogs: [...logs, ...prev.auditLogs].slice(0, 400),
      };
    });
  }, []);

  // 发消息：写入线程并附审计；带 urgent 即生成未读提醒（对侧标记已读前计入个人页未读数）
  const addThreadMessage = useCallback((threadId: string, msg: Omit<ThreadMessage, 'id' | 'ts' | 'updatedAt'>) => {
    setState((prev) => {
      const th = prev.threads.find((x) => x.id === threadId);
      if (!th) return prev;
      const now = new Date().toISOString();
      const full: ThreadMessage = { ...msg, id: idPrefix('m'), ts: now, updatedAt: now };
      const tagNote = msg.tags.length ? ` [${msg.tags.join('·')}]` : '';
      const logs = [{ id: idPrefix('l'), ts: now, actor: msg.sender, type: '线程', entity: th.title, summary: `${msg.sender} 发布：${msg.text.slice(0, 40)}${tagNote}`, projectId: th.projectId }];
      return {
        ...prev,
        threads: prev.threads.map((x) => (x.id === threadId ? { ...x, messages: [...x.messages, full], updatedAt: now } : x)),
        auditLogs: [...logs, ...prev.auditLogs].slice(0, 400),
      };
    });
  }, []);

  const markThreadMessageRead = useCallback((threadId: string, msgId: string, reader: string) => {
    setState((prev) => {
      const now = new Date().toISOString();
      const th = prev.threads.find((x) => x.id === threadId);
      const msg = th?.messages.find((m) => m.id === msgId);
      const logs = th && msg ? [{ id: idPrefix('l'), ts: now, actor: reader, type: '线程', entity: th.title, summary: `${reader} 标记已读提醒：${msg.text.slice(0, 40)}`, projectId: th.projectId }] : [];
      return {
        ...prev,
        threads: prev.threads.map((x) => x.id !== threadId ? x : {
          ...x,
          messages: x.messages.map((m) => m.id === msgId ? { ...m, reminderReadBy: [...new Set([...(m.reminderReadBy ?? []), reader])], updatedAt: now } : m),
          updatedAt: now,
        }),
        auditLogs: [...logs, ...prev.auditLogs].slice(0, 400),
      };
    });
  }, []);

  // 线程内确认交接处理完成：回写 handoff 状态 + 线程闭环 + 审计（看板红黄/风险/总览/时间线随之联动）
  const completeThreadHandoff = useCallback((threadId: string) => {
    const th = state.threads.find((x) => x.id === threadId);
    const h = th?.handoffId ? state.handoffs.find((x) => x.id === th.handoffId) : undefined;
    if (!th || th.status === 'resolved' || !h) return false;
    setState((prev) => {
      const now = new Date().toISOString();
      const logs = [{ id: idPrefix('l'), ts: now, actor: viewActor(prev), type: '线程', entity: th.title, summary: `线程确认交接「${h.item}」已交付：状态回写看板并闭环线程`, projectId: th.projectId }];
      return {
        ...prev,
        handoffs: prev.handoffs.map((x) => (x.id === h.id ? { ...x, status: 'done' as const, updatedAt: now } : x)),
        threads: prev.threads.map((x) => (x.id === th.id ? { ...x, status: 'resolved' as const, resolvedAt: now, updatedAt: now } : x)),
        auditLogs: [...logs, ...prev.auditLogs].slice(0, 400),
      };
    });
    return true;
  }, [state.threads, state.handoffs]);

  const resetDemo = useCallback(() => {
    clearLocal();
    const fresh = createSeedState();
    setState(fresh);
    firstSync.current = true;
    void pushRemote(fresh);
  }, []);

  const value = useMemo(
    () => ({
      state, dbReady, update, setProject, setView, resetDemo, log,
      addDepartment, patchDepartment, removeDepartment, moveDepartment,
      addHandoff, patchHandoff, removeHandoff,
      addThread, patchThread, removeThread, archiveThread, restoreThread, addThreadMessage, markThreadMessageRead, completeThreadHandoff,
    }),
    [state, dbReady, update, setProject, setView, resetDemo, log, addDepartment, patchDepartment, removeDepartment, moveDepartment, addHandoff, patchHandoff, removeHandoff, addThread, patchThread, removeThread, archiveThread, restoreThread, addThreadMessage, markThreadMessageRead, completeThreadHandoff],
  );

  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

// 追加一条任务历史 + 审计（组合工具）
export function withTaskUpdate(
  prev: AppState,
  taskId: string,
  actor: string,
  patch: Partial<AppState['tasks'][number]>,
  historyAction: string,
  type: string,
): AppState {
  const tasks = prev.tasks.map((t) => {
    if (t.id !== taskId) return t;
    const next = { ...t, ...patch, updatedAt: new Date().toISOString() };
    next.history = [{ ts: next.updatedAt, actor, action: historyAction }, ...t.history];
    return next;
  });
  const changed = tasks.find((t) => t.id === taskId);
  const logs = [
    { id: idPrefix('l'), ts: new Date().toISOString(), actor, type, entity: changed?.name ?? taskId, summary: historyAction, projectId: changed?.projectId },
    ...prev.auditLogs,
  ].slice(0, 400);
  return { ...prev, tasks, auditLogs: logs };
}

export function addApproval(prev: AppState, a: Omit<Approval, 'id' | 'createdAt' | 'status'>): AppState {
  const approval: Approval = { ...a, id: idPrefix('a'), status: 'pending', createdAt: new Date().toISOString() };
  const logs = [
    { id: idPrefix('l'), ts: approval.createdAt, actor: a.requester, type: '裁决', entity: a.subject, summary: `提交裁决：${a.subject}`, projectId: a.projectId },
    ...prev.auditLogs,
  ].slice(0, 400);
  return { ...prev, approvals: [approval, ...prev.approvals], auditLogs: logs };
}
