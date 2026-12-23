import { useMemo, useState } from 'react';
import type { AppState, Approval, ApprovalStatus, Handoff, Task } from '../types';
import { addApproval, useStore, viewActor, withTaskUpdate } from '../store';
import { deptName, fmtTime } from '../logic';
import { Empty, Highlight, matches } from '../ui';

const STATUS_TAB: { key: ApprovalStatus; label: string }[] = [
  { key: 'pending', label: '待裁决' },
  { key: 'approved', label: '已裁定' },
  { key: 'rejected', label: '已驳回' },
];
// 跨部门裁决类型（对齐部门交接场景）
const TYPES = ['处理延期', '换接口人', '追加资源', '调整交付顺序'];

export default function Approvals({ search, notify }: { search: string; notify: (m: string) => void }) {
  const { state, update, log } = useStore();
  const view = state.settings.view;
  const globalView = view === 'pmo';
  const person = viewActor(state);
  const depts = state.departments;
  const canRule = globalView; // 管理层/PMO 负责跨部门裁决；部门视角提交裁决

  const [tab, setTab] = useState<ApprovalStatus>('pending');
  const [type, setType] = useState('all');
  const [commentId, setCommentId] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [nf, setNf] = useState({ handoffId: '', type: TYPES[0], subject: '', reason: '' });

  const openHandoffs = useMemo(() => state.handoffs.filter((h) => h.status !== 'done'), [state.handoffs]);
  const hOf = (id?: string) => (id ? state.handoffs.find((x) => x.id === id) : undefined);
  const hRoute = (h: Handoff) => `${deptName(h.deliverDeptId, depts)} → ${deptName(h.receiveDeptId, depts)} · ${h.item}`;

  // 部门视角下仅显示与本部门相关的裁决（涉及本部门交接或本部门任务）
  function relevance(a: Approval): boolean {
    if (globalView) return true;
    const h = hOf(a.handoffId);
    if (h) return h.deliverDeptId === view || h.receiveDeptId === view;
    const t = a.taskId ? state.tasks.find((x) => x.id === a.taskId) : undefined;
    if (t) return t.departmentId === view;
    return false;
  }

  const searching = search.trim().length > 0;

  // 共享过滤基集（不含状态 tab）：先按 部门视角 +（项目 + 类型，或搜索）过滤，
  // tab 计数与渲染列表都从这同一份 base 派生，二者永远一致。
  function passFilters(a: Approval, includeDept: boolean): boolean {
    if (includeDept && !relevance(a)) return false;
    if (searching) return matches(search, a.subject, a.requester, a.reason, a.type);
    if (state.settings.activeProjectId !== 'all' && a.projectId !== state.settings.activeProjectId) return false;
    if (type !== 'all' && a.type !== type) return false;
    return true;
  }

  const base = useMemo(
    () => state.approvals.filter((a) => passFilters(a, true)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.approvals, state.handoffs, state.tasks, state.settings.activeProjectId, type, search, searching, view, globalView],
  );
  // 同筛选、但忽略部门视角的全量（用于「全局共 N 条」标注）
  const baseGlobal = useMemo(
    () => (globalView ? base : state.approvals.filter((a) => passFilters(a, false))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [globalView, base, state.approvals, state.settings.activeProjectId, type, search, searching],
  );
  // 计数按状态在 base 上统计，与列表同源
  const counts = useMemo(() => ({
    pending: base.filter((a) => a.status === 'pending').length,
    approved: base.filter((a) => a.status === 'approved').length,
    rejected: base.filter((a) => a.status === 'rejected').length,
  }), [base]);
  // 列表 = base 再按当前 tab 的状态过滤（搜索模式同样遵循当前 tab，确保计数=列表）
  const list = useMemo(() => base.filter((a) => a.status === tab), [base, tab]);

  // 裁决通过后的联动：交接顺延/换接口人（并推进状态）+ 任务排期/解阻塞
  function applyEffects(a: Approval, s: AppState, cm: string): AppState {
    let next = s;
    if (a.taskId) {
      const t = s.tasks.find((x) => x.id === a.taskId);
      if (t) {
        let patch: Partial<Task> = {};
        if (a.type === '处理延期') patch = { dueDate: new Date(Date.now() + 2 * 24 * 3600e3).toISOString() };
        else if (a.type === '解除阻塞') patch = { status: 'doing', blockedReason: undefined, blockedSince: undefined };
        if (patch.status || patch.dueDate) next = withTaskUpdate(next, a.taskId, person, patch, `跨部门裁决联动任务：${a.subject}`, '裁决');
      }
    }
    const h = a.handoffId ? next.handoffs.find((x) => x.id === a.handoffId) : undefined;
    if (h) {
      const hp: Partial<Handoff> = {};
      if (a.type === '换接口人' && cm.trim()) hp.contact = cm.trim();
      if (a.type === '处理延期' || a.type === '调整交付顺序') {
        hp.dueDate = new Date(new Date(h.dueDate).getTime() + 2 * 24 * 3600e3).toISOString();
        if (h.status === 'pending') hp.status = 'delivering';
      }
      if (a.type === '追加资源' && h.status === 'pending') hp.status = 'delivering';
      // 兜底：任何交接相关裁决通过，至少推进状态，保证联动可见
      if (Object.keys(hp).length === 0 && h.status === 'pending') hp.status = 'delivering';
      if (Object.keys(hp).length) next = { ...next, handoffs: next.handoffs.map((x) => (x.id === a.handoffId ? { ...x, ...hp, updatedAt: new Date().toISOString() } : x)) };
    }
    return next;
  }


  function decide(a: Approval, approve: boolean) {
    const cm = comment.trim() || (approve ? '同意' : '不同意');
    update((s) => {
      const decided: AppState = { ...s, approvals: s.approvals.map((x) => (x.id === a.id ? { ...x, status: (approve ? 'approved' : 'rejected') as ApprovalStatus, comment: cm, decidedAt: new Date().toISOString() } : x)) };
      const afterEffect = approve ? applyEffects(a, decided, cm) : decided;
      const logs = [{ id: 'l' + Date.now(), ts: new Date().toISOString(), actor: person, type: '裁决', entity: a.subject, summary: `${approve ? '裁定通过' : '驳回'}跨部门裁决：${a.subject}（意见：${cm}）`, projectId: a.projectId }, ...afterEffect.auditLogs].slice(0, 400);
      return { ...afterEffect, auditLogs: logs };
    });
    setComment(''); setCommentId(null);
    notify(approve ? '已裁定通过，联动交接/任务与审计已更新' : '已驳回，已记录审计');
  }

  function createRuling() {
    if (!nf.subject.trim()) { notify('请填写裁决主题'); return; }
    update((s) => {
      const h = nf.handoffId ? s.handoffs.find((x) => x.id === nf.handoffId) : undefined;
      const projectId = h?.projectId ?? (s.settings.activeProjectId === 'all' ? (s.projects[0]?.id ?? '') : s.settings.activeProjectId);
      const relatedTask = h ? s.tasks.find((t) => t.projectId === h.projectId && t.departmentId === h.receiveDeptId) : undefined;
      return addApproval(s, {
        projectId,
        requester: person,
        taskId: relatedTask?.id,
        handoffId: nf.handoffId || undefined,
        type: nf.type,
        subject: nf.subject.trim(),
        reason: nf.reason.trim() || (h ? `涉及交接：${hRoute(h)}` : '跨部门事项'),
      });
    });
    log('裁决', nf.subject.trim(), `提交跨部门裁决：${nf.subject.trim()}`, nf.handoffId ? hOf(nf.handoffId)?.projectId : undefined);
    notify('跨部门裁决已提交，待管理层/PMO 裁定');
    setNf({ handoffId: '', type: TYPES[0], subject: '', reason: '' });
    setShowCreate(false);
  }

  return (
    <div className="stack">
      <div className="panel apx-intro">
        <b>跨部门裁决说明</b>
        <p className="hint">
          PMO / 管理层在此对<b>跨部门阻塞</b>拍板：处理延期、换接口人、追加资源、调整交付顺序。<br />
          部门视角可针对未完成的跨部门交接<b>提交裁决</b>；切换到「管理层（全局）」视角后，PMO/管理层可点<b>通过/驳回并填写意见</b>。<br />
          <b>通过</b>后自动联动：更新对应交接的状态或接口人、必要时顺延交付，并追加审计日志；<b>驳回</b>保留原交接状态并记录意见。
        </p>
        {!globalView && <div className="btnrow mt"><span className="badge yellow">当前为部门视角：可提交裁决，待管理层/PMO 裁定</span></div>}
      </div>

      <div className="filterbar panel">
        {STATUS_TAB.map((t) => (
          <button key={t.key} className={`btn sm ${tab === t.key ? 'primary' : 'ghost'}`} onClick={() => setTab(t.key)}>{t.label} {counts[t.key] ?? 0}</button>
        ))}
        <span style={{ width: 10 }} />
        <label className="ctl">裁决类型
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">全部</option>
            {TYPES.map((tp) => <option key={tp} value={tp}>{tp}</option>)}
          </select>
        </label>
        <span className="grow" />
        {!globalView && baseGlobal.length !== base.length && (
          <span className="dim small">当前视角 {base.length} 条 · 全局共 {baseGlobal.length} 条</span>
        )}
        <button className="btn sm primary" onClick={() => setShowCreate((v) => !v)}>{showCreate ? '收起' : '＋ 新建跨部门裁决'}</button>
        {!canRule && <span className="badge yellow">部门视角仅可提交；管理层/PMO 视角负责裁决</span>}
      </div>

      {showCreate && (
        <div className="panel">
          <div className="row mb"><b className="grow">提交跨部门裁决</b><span className="dim small">选择关联的未完成交接，裁决通过后自动顺延交付或更换接口人</span></div>
          <div className="ho-form">
            <select value={nf.handoffId} onChange={(e) => setNf((f) => ({ ...f, handoffId: e.target.value }))}>
              <option value="">（无关联交接）</option>
              {openHandoffs.map((h) => <option key={h.id} value={h.id}>{hRoute(h)}</option>)}
            </select>
            <select value={nf.type} onChange={(e) => setNf((f) => ({ ...f, type: e.target.value }))}>
              {TYPES.map((tp) => <option key={tp} value={tp}>{tp}</option>)}
            </select>
            <input type="text" placeholder="裁决主题" value={nf.subject} onChange={(e) => setNf((f) => ({ ...f, subject: e.target.value }))} style={{ flex: 1, minWidth: 160 }} />
            <button className="btn sm primary" onClick={createRuling}>提交裁决</button>
          </div>
          <textarea style={{ minHeight: 48, marginTop: 8 }} placeholder="裁决理由（换接口人时，通过后意见即作为新接口人姓名）" value={nf.reason} onChange={(e) => setNf((f) => ({ ...f, reason: e.target.value }))} />
        </div>
      )}

      {list.length === 0 ? (
        <div className="panel"><Empty text={globalView ? '没有匹配的跨部门裁决' : '本部门相关的跨部门裁决为空'} /></div>
      ) : list.map((a) => {
        const task = a.taskId ? state.tasks.find((t) => t.id === a.taskId) : undefined;
        const project = state.projects.find((p) => p.id === a.projectId);
        const h = hOf(a.handoffId);
        return (
          <div key={a.id} id={`hit-approvals-${a.id}`} className="card">
            <div className="row">
              <span className="badge blue">{a.type}</span>
              <b className="grow"><Highlight text={a.subject} query={search} /></b>
              <span className={`badge ${a.status === 'approved' ? 'green' : a.status === 'rejected' ? 'red' : 'yellow'}`}>
                {a.status === 'approved' ? '已裁定' : a.status === 'rejected' ? '已驳回' : '待裁决'}
              </span>
            </div>
            <div className="t-meta">
              <span>发起人 <Highlight text={a.requester} query={search} /></span>
              <span>项目 {project?.name ?? a.projectId}</span>
              <span>涉及部门 <b>{h ? hRoute(h) : deptName(task?.departmentId, depts)}</b></span>
              {task && <span>关联任务 <Highlight text={task.name} query={search} /></span>}
              <span>提交 {fmtTime(a.createdAt)}</span>
            </div>
            <div className="small dim mt"><span className="muted">裁决说明：</span><Highlight text={a.reason} query={search} /></div>
            {a.decidedAt && <div className="small mt"><span className="muted">裁定 {fmtTime(a.decidedAt)}：</span>{a.comment}</div>}

            {canRule && a.status === 'pending' && (
              <div className="expand">
                {commentId === a.id ? (
                  <div className="drawer">
                    <textarea style={{ minHeight: 54 }} placeholder="填写裁决意见（换接口人类型可填写新接口人姓名）…" value={comment} onChange={(e) => setComment(e.target.value)} />
                    <div className="btnrow mt">
                      <button className="btn sm primary" onClick={() => decide(a, true)}>裁定通过并联动</button>
                      <button className="btn sm danger" onClick={() => decide(a, false)}>驳回</button>
                      <button className="btn sm ghost" onClick={() => { setCommentId(null); setComment(''); }}>取消</button>
                    </div>
                  </div>
                ) : (
                  <div className="btnrow">
                    <button className="btn sm" onClick={() => { setCommentId(a.id); setComment(''); }}>填写意见并裁定</button>
                    <button className="btn sm primary" onClick={() => decide(a, true)}>快速裁定</button>
                    <button className="btn sm danger" onClick={() => decide(a, false)}>快速驳回</button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
