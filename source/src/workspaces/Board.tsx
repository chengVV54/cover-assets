import { useEffect, useMemo, useState } from 'react';
import type { AppState, Handoff, HandoffStatus, RiskLevel, Task } from '../types';
import { viewActor, useStore, withTaskUpdate } from '../store';
import { deptName, deriveTaskRisk, fmtDuration, fmtTime, handoffLevel, handoffWaitHours, taskRelevant, threadBlockingSummary, worse } from '../logic';
import { followupDigestText, handoffImpact, predictHandoffRisk, predictionSuggestedAction, recommendContact, followupDigest } from '../ai';
import { AICard } from '../AICard';
import { WhatIfPanel } from '../WhatIfPanel';
import { Empty, Highlight, LevelBadge, matches } from '../ui';

const STAGES = ['需求', '开发', '测试', '部署', '运营'];
const STATUS_LABEL: Record<Task['status'], string> = { todo: '待开始', doing: '进行中', blocked: '被阻塞', done: '已完成' };
const HANDOFF_ITEMS = ['提测包', '需求文档', '环境窗口', '测试报告'];

// 按 id 去重，保证同一条交接只渲染一次
function uniqById(list: Handoff[]): Handoff[] {
  const m = new Map<string, Handoff>();
  for (const h of list) if (h && !m.has(h.id)) m.set(h.id, h);
  return [...m.values()];
}

export default function Board({ search, handoffPair, onClearHandoffPair, notify }: {
  search: string;
  handoffPair: { deliverId: string; receiveId: string } | null;
  onClearHandoffPair: () => void;
  notify: (m: string) => void;
}) {
  const { state, update, addHandoff, patchHandoff, removeHandoff, log } = useStore();
  const view = state.settings.view;
  const globalView = view === 'pmo';
  const person = viewActor(state);
  const deptNameOf = (id?: string) => deptName(id, state.departments);

  const [owner, setOwner] = useState('all');
  const [stage, setStage] = useState('all');
  const [level, setLevel] = useState<'all' | RiskLevel>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [showHandoff, setShowHandoff] = useState(false);
  // 定位并展开某条交接的编辑态（tick 便于重复点击同一条也能滚动定位）
  const [focusHo, setFocusHo] = useState<{ id: string; tick: number } | null>(null);
  const editHoId = focusHo?.id ?? null;
  const setEditHo = (id: string | null) => setFocusHo((prev) => (id ? { id, tick: (prev?.tick ?? 0) + 1 } : null));

  const levelOf = (t: Task): RiskLevel => (t.status === 'done' ? 'green' : deriveTaskRisk(t, state).level);

  const searching = search.trim().length > 0;
  const scoped = useMemo(() => {
    if (searching) return state.tasks.filter((t) => matches(search, t.name, t.owner, t.stage, t.detail, t.blockedReason, deptNameOf(t.departmentId)));
    return state.tasks.filter((t) => {
      if (state.settings.activeProjectId !== 'all' && t.projectId !== state.settings.activeProjectId) return false;
      if (!globalView && !taskRelevant(t, view, state)) return false;
      if (owner !== 'all' && t.owner !== owner) return false;
      if (stage !== 'all' && t.stage !== stage) return false;
      if (level !== 'all' && levelOf(t) !== level) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, globalView, view, owner, stage, level, search, searching]);

  const enabledDepts = useMemo(() => state.departments.filter((d) => d.enabled).sort((a, b) => a.sort - b.sort), [state.departments]);
  const laneDepts = globalView ? enabledDepts : enabledDepts.filter((d) => d.id === view || state.handoffs.some((h) => (h.deliverDeptId === view || h.receiveDeptId === view) && (h.deliverDeptId === d.id || h.receiveDeptId === d.id)));

  const handoffsShown = useMemo(() => {
    return uniqById(state.handoffs)
      .filter((h) => (searching ? matches(search, h.item, deptNameOf(h.deliverDeptId), deptNameOf(h.receiveDeptId), h.contact) : (globalView || h.deliverDeptId === view || h.receiveDeptId === view) && (state.settings.activeProjectId === 'all' || h.projectId === state.settings.activeProjectId)))
      .filter((h) => !handoffPair || (h.deliverDeptId === handoffPair.deliverId && h.receiveDeptId === handoffPair.receiveId))
      .sort((a, b) => (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0) || handoffWaitHours(b) - handoffWaitHours(a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.handoffs, searching, search, globalView, view, state.settings.activeProjectId, handoffPair]);

  useEffect(() => { if (handoffPair) setShowHandoff(true); }, [handoffPair]);

  // 定位交接行：打开面板 + 滚动 + 高亮
  useEffect(() => {
    if (!focusHo) return;
    setShowHandoff(true);
    const el = document.getElementById(`ho-row-${focusHo.id}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('located');
      const t = window.setTimeout(() => el.classList.remove('located'), 2200);
      return () => window.clearTimeout(t);
    }
  }, [focusHo]);

  function focusHandoff(h: Handoff) {
    onClearHandoffPair();
    setEditHo(h.id);
  }

  function mutateTask(id: string, patch: Partial<Task>, action: string) {
    update((s) => withTaskUpdate(s, id, person, patch, action, '任务'));
  }
  function advance(t: Task) {
    const p = Math.min(100, t.progress + 10);
    const next: Partial<Task> = { progress: p };
    if (p >= 100) { next.status = 'done'; next.blockedReason = undefined; next.blockedSince = undefined; }
    else if (t.status === 'todo') next.status = 'doing';
    mutateTask(t.id, next, `推进进度 ${t.progress}% → ${p}%`);
    notify(`「${t.name}」进度推进至 ${p}%，风险与总览已重算`);
  }
  function block(t: Task, reason: string) {
    if (!reason.trim()) { notify('请填写阻塞原因'); return; }
    mutateTask(t.id, { status: 'blocked', blockedReason: reason.trim(), blockedSince: new Date().toISOString() }, `标记阻塞：${reason.trim()}`);
    notify(`「${t.name}」已标记阻塞，将计入风险推导`);
  }
  function unblock(t: Task) { mutateTask(t.id, { status: t.progress >= 100 ? 'done' : 'doing', blockedReason: undefined, blockedSince: undefined }, '解除阻塞'); notify(`「${t.name}」阻塞已解除`); }
  function setOwnerOf(t: Task, name: string) { mutateTask(t.id, { owner: name }, `负责人变更 ${t.owner} → ${name}`); notify(`负责人已更新为 ${name}`); }
  function setDue(t: Task, date: string) { mutateTask(t.id, { dueDate: new Date(date).toISOString() }, `截止时间调整为 ${date}`); notify('截止时间已更新'); }
  function addDep(t: Task, depTaskId: string) {
    if (!depTaskId || depTaskId === t.id) return;
    if (state.dependencies.some((d) => d.taskId === t.id && d.depTaskId === depTaskId)) { notify('该前置依赖已存在'); return; }
    update((s): AppState => {
      const withDep = { ...s, dependencies: [...s.dependencies, { id: 'd' + Date.now(), taskId: t.id, depTaskId, createdAt: new Date().toISOString() }] };
      return withTaskUpdate(withDep, t.id, person, {}, `新增前置依赖：${s.tasks.find((x) => x.id === depTaskId)?.name ?? depTaskId}`, '任务');
    });
    notify('已添加前置依赖，等待状态与风险已重算');
  }
  function delDep(depId: string) { update((s) => ({ ...s, dependencies: s.dependencies.filter((d) => d.id !== depId) })); }

  return (
    <div className="stack">
      <div className="filterbar panel">
        <label className="ctl">负责人
          <select value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="all">全部</option>
            {state.members.map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}
          </select>
        </label>
        <label className="ctl">阶段
          <select value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="all">全部</option>
            {STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="ctl">风险级别
          <select value={level} onChange={(e) => setLevel(e.target.value as RiskLevel | 'all')}>
            <option value="all">全部</option>
            <option value="red">红</option>
            <option value="yellow">黄</option>
            <option value="green">绿</option>
          </select>
        </label>
        <span className="grow" />
        <button className="btn sm" onClick={() => setShowHandoff((v) => !v)}>{showHandoff ? '收起交接' : `跨部门交接 (${handoffsShown.length})`}</button>
        <span className="dim small">{searching ? '搜索模式 · 跨部门全量' : globalView ? '管理层（全局）· 全部门段' : `部门视角 · 仅本部门交接相关`}</span>
      </div>

      {showHandoff && <HandoffPanel items={handoffsShown} state={state} view={view} person={person} search={search} addHandoff={addHandoff} patchHandoff={patchHandoff} removeHandoff={removeHandoff} deptNameOf={deptNameOf} notify={notify} handoffPair={handoffPair} onClearPair={onClearHandoffPair} editId={editHoId} setEditId={setEditHo} onAdopt={(h, name) => { patchHandoff(h.id, { contact: name }); log('交接', h.item, `采纳 AI 推荐接口人：${h.contact} → ${name}（${deptName(h.deliverDeptId, state.departments)} → ${deptName(h.receiveDeptId, state.departments)}），写入审计`, h.projectId); notify(`已采纳推荐接口人「${name}」，交接接口人已回写并记录审计`); }} />}

      {laneDepts.map((dept) => {
        const items = scoped.filter((t) => t.departmentId === dept.id);
        const counts = (['todo', 'doing', 'blocked', 'done'] as Task['status'][]).map((s) => ({ s, n: items.filter((t) => t.status === s).length }));
        const deptRed = items.filter((t) => levelOf(t) === 'red').length;
        return (
          <div key={dept.id} className="panel lane">
            <div className="lane-head">
              <b>{dept.name}</b>
              <span className="badge blue">接口人 {dept.contact}</span>
              <span className="grow" />
              {counts.map((c) => <span key={c.s} className="tag">{STATUS_LABEL[c.s]} {c.n}</span>)}
              {deptRed > 0 && <span className="badge red">红阻塞 {deptRed}</span>}
            </div>
            <div className="lane-cards">
              {items.map((t) => (
                <TaskCard key={t.id} task={t} state={state} search={search} open={openId === t.id}
                  canEdit={globalView || t.departmentId === view || t.owner === person}
                  onToggle={() => setOpenId(openId === t.id ? null : t.id)}
                  onAdvance={() => advance(t)} onBlock={block} onUnblock={() => unblock(t)}
                  onOwner={setOwnerOf} onDue={setDue} onAddDep={addDep} onDelDep={delDep} levelOf={levelOf} onOpenHandoff={focusHandoff} />
              ))}
              {items.length === 0 && <Empty text="该部门在当前范围无任务" />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function HandoffPanel({ items, state, view, person, search, addHandoff, patchHandoff, removeHandoff, deptNameOf, notify, handoffPair, onClearPair, editId, setEditId, onAdopt }: {
  items: Handoff[]; state: AppState; view: string; person: string; search: string;
  addHandoff: (h: Omit<Handoff, 'id' | 'updatedAt'>) => void;
  patchHandoff: (id: string, patch: Partial<Handoff>) => void;
  removeHandoff: (id: string) => void;
  deptNameOf: (id?: string) => string; notify: (m: string) => void;
  handoffPair: { deliverId: string; receiveId: string } | null; onClearPair: () => void;
  editId: string | null; setEditId: (id: string | null) => void;
  onAdopt: (h: Handoff, name: string) => void;
}) {
  const depts = state.departments.filter((d) => d.enabled).sort((a, b) => a.sort - b.sort);
  const [form, setForm] = useState({ deliverDeptId: depts[0]?.id ?? '', receiveDeptId: depts[1]?.id ?? '', item: HANDOFF_ITEMS[0], contact: state.departments.find((d) => d.id === depts[0]?.id)?.contact ?? '', status: 'pending' as HandoffStatus, projectId: state.settings.activeProjectId === 'all' ? (state.projects[0]?.id ?? '') : state.settings.activeProjectId, dueDate: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10) });
  const [draft, setDraft] = useState({ deliverDeptId: '', receiveDeptId: '', item: HANDOFF_ITEMS[0], contact: '', status: 'pending' as HandoffStatus, dueDate: '' });
  const [aiOpen, setAiOpen] = useState<Record<string, boolean>>({});
  const [simOpen, setSimOpen] = useState<Record<string, boolean>>({});

  // 合并列表与聚焦项（即便不在当前筛选/项目内，被点选编辑的交接也能出现在面板中），并按 id 去重
  const rows = useMemo(() => {
    const focus = editId ? state.handoffs.find((h) => h.id === editId) : undefined;
    return uniqById(focus ? [...items, focus] : items);
  }, [items, editId, state.handoffs]);

  function create() {
    if (!form.deliverDeptId || !form.receiveDeptId || form.deliverDeptId === form.receiveDeptId) { notify('交付/接收部门需不同'); return; }
    addHandoff({ ...form, dueDate: new Date(form.dueDate).toISOString() });
    notify(`已新增交接：${deptNameOf(form.deliverDeptId)} → ${deptNameOf(form.receiveDeptId)} 交付「${form.item}」`);
  }

  function startEdit(h: Handoff) {
    setEditId(h.id);
    setDraft({ deliverDeptId: h.deliverDeptId, receiveDeptId: h.receiveDeptId, item: h.item, contact: h.contact, status: h.status, dueDate: h.dueDate.slice(0, 10) });
  }
  function saveEdit(h: Handoff) {
    if (draft.deliverDeptId === draft.receiveDeptId) { notify('交付/接收部门需不同'); return; }
    patchHandoff(h.id, {
      deliverDeptId: draft.deliverDeptId,
      receiveDeptId: draft.receiveDeptId,
      item: draft.item,
      contact: draft.contact.trim() || h.contact,
      status: draft.status,
      dueDate: new Date(draft.dueDate).toISOString(),
    });
    setEditId(null);
    notify('交接已更新，任务卡/风险区/总览/搜索索引已同步');
  }
  function del(h: Handoff) {
    removeHandoff(h.id);
    if (editId === h.id) setEditId(null);
    notify(`已删除交接「${h.item}」，任务卡/风险区/总览/搜索索引已同步`);
  }

  return (
    <div className="panel">
      <div className="row mb">
        <b className="grow">跨部门交接（驱动「等待某部门交付」）</b>
        {handoffPair && <button className="btn sm ghost" onClick={() => { onClearPair(); }}>清除部门对筛选：{deptNameOf(handoffPair.deliverId)} → {deptNameOf(handoffPair.receiveId)}</button>}
      </div>
      <div className="ho-form-wrap">
        {(view === 'pmo') && (
          <div className="ho-form">
            <select value={form.deliverDeptId} onChange={(e) => { const id = e.target.value; setForm((f) => ({ ...f, deliverDeptId: id, contact: state.departments.find((d) => d.id === id)?.contact ?? f.contact })); }}>
              {depts.map((d) => <option key={d.id} value={d.id}>交付:{d.name}</option>)}
            </select>
            <span className="arrow">→</span>
            <select value={form.receiveDeptId} onChange={(e) => setForm((f) => ({ ...f, receiveDeptId: e.target.value }))}>
              {depts.map((d) => <option key={d.id} value={d.id}>接收:{d.name}</option>)}
            </select>
            <select value={form.item} onChange={(e) => setForm((f) => ({ ...f, item: e.target.value }))}>
              {HANDOFF_ITEMS.map((it) => <option key={it} value={it}>{it}</option>)}
            </select>
            <select value={form.projectId} onChange={(e) => setForm((f) => ({ ...f, projectId: e.target.value }))}>
              {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input type="text" placeholder="接口人" value={form.contact} onChange={(e) => setForm((f) => ({ ...f, contact: e.target.value }))} style={{ width: 90 }} />
            <input type="date" value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} />
            <button className="btn sm primary" onClick={create}>新增交接</button>
            <span className="muted small">· 仅管理层（全局）可新增交接</span>
          </div>
        )}
      </div>
      <div className="ho-list mt">
        {rows.length === 0 && <Empty text="没有相关交接" />}
        {rows.map((h) => {
          const lv = handoffLevel(h);
          const rel = view === 'pmo' || h.deliverDeptId === view || h.receiveDeptId === view;
          const editing = editId === h.id;
          return (
            <div key={h.id} id={`ho-row-${h.id}`} className={`ho-item ${lv} ${rel ? '' : 'far'}`}>
              {editing ? (
                <div className="ho-edit">
                  <div className="ho-form">
                    <select value={draft.deliverDeptId} onChange={(e) => setDraft((d) => ({ ...d, deliverDeptId: e.target.value }))}>
                      {state.departments.map((dp) => <option key={dp.id} value={dp.id}>交付:{dp.name}</option>)}
                    </select>
                    <span className="arrow">→</span>
                    <select value={draft.receiveDeptId} onChange={(e) => setDraft((d) => ({ ...d, receiveDeptId: e.target.value }))}>
                      {state.departments.map((dp) => <option key={dp.id} value={dp.id}>接收:{dp.name}</option>)}
                    </select>
                    <select value={draft.item} onChange={(e) => setDraft((d) => ({ ...d, item: e.target.value }))}>
                      {HANDOFF_ITEMS.map((it) => <option key={it} value={it}>{it}</option>)}
                    </select>
                    <input type="text" placeholder="接口人" value={draft.contact} onChange={(e) => setDraft((d) => ({ ...d, contact: e.target.value }))} style={{ width: 90 }} />
                    <select value={draft.status} onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value as HandoffStatus }))}>
                      <option value="pending">待交付</option>
                      <option value="delivering">交付中</option>
                      <option value="done">已交付</option>
                    </select>
                    <input type="date" value={draft.dueDate} onChange={(e) => setDraft((d) => ({ ...d, dueDate: e.target.value }))} />
                    <button className="btn sm primary" onClick={() => saveEdit(h)}>保存</button>
                    <button className="btn sm ghost" onClick={() => setEditId(null)}>取消</button>
                  </div>
                </div>
              ) : (
                <>
                  <span className={`dot ${lv}`} />
                  <span className="ho-route"><b><Highlight text={deptNameOf(h.deliverDeptId)} query={search} /></b> → <Highlight text={deptNameOf(h.receiveDeptId)} query={search} /></span>
                  <span className="ho-item-name"><Highlight text={h.item} query={search} /></span>
                  <span className="ho-contact">接口人 <Highlight text={h.contact} query={search} /></span>
                  <span className="ho-due">截止 {fmtTime(h.dueDate)}{lv !== 'green' && h.status !== 'done' ? ` · ${lv === 'red' ? '超时' : '等待'} ${fmtDuration(handoffWaitHours(h))}` : ''}</span>
                  <span className={`tag ${h.status === 'done' ? 'on' : ''}`}>{h.status === 'done' ? '已交付' : h.status === 'delivering' ? '交付中' : '待交付'}</span>
                  <span className="grow" />
                  {rel && <button className="btn sm" onClick={() => startEdit(h)}>编辑</button>}
                  {rel && person && <button className="btn sm ghost" onClick={() => { addHandoff({ projectId: h.projectId, deliverDeptId: h.deliverDeptId, receiveDeptId: h.receiveDeptId, item: h.item, contact: h.contact, status: h.status, dueDate: h.dueDate }); }}>复制</button>}
                  {rel && <button className="btn sm danger" onClick={() => del(h)}>删除</button>}
                  {!rel && <span className="muted small">非本部门交接 · 仅可查看</span>}
                  <button className="btn sm ghost" onClick={() => setAiOpen((m) => ({ ...m, [h.id]: !m[h.id] }))}>AI 治理</button>
                  {h.status !== 'done' && <button className="btn sm ghost" onClick={() => setSimOpen((m) => ({ ...m, [h.id]: !m[h.id] }))}>模拟推演</button>}
                  {simOpen[h.id] && h.status !== 'done' && <WhatIfPanel h={h} canEdit={rel} notify={notify} onClose={() => setSimOpen((m) => ({ ...m, [h.id]: false }))} />}
                  {aiOpen[h.id] && (() => {
                    const pred = predictHandoffRisk(state, h);
                    const rec = recommendContact(state, h);
                    const digest = followupDigest(state, { handoffId: h.id });
                    const showAdopt = !!rec && !rec.isCurrent && rel;
                    return (
                      <>
                        <AICard
                          title="交接风险预测"
                          subtitle="AI 可解释"
                          level={pred.level}
                          score={pred.score}
                          reasons={pred.reasons}
                          impact={handoffImpact(state, h)}
                          action={predictionSuggestedAction(pred.level, rec && !rec.isCurrent ? rec.name : undefined)}
                          extras={rec ? (
                            <div className="ai-row"><span className="ai-k">推荐接口人</span>
                              <div className="ai-rec-list">
                                <div><b style={{ color: 'var(--accent)' }}>{rec.name}</b>{rec.isCurrent ? ' · 与当前接口人一致' : ''}</div>
                                <div>{rec.reasons.map((x, i) => <span key={i} className="ai-chip">{x}</span>)}</div>
                              </div>
                            </div>
                          ) : undefined}
                          actions={showAdopt ? [{ label: '采纳推荐接口人', variant: 'primary', onClick: (e) => { e?.stopPropagation?.(); onAdopt(h, rec!.name); setAiOpen((m) => ({ ...m, [h.id]: false })); } }] : undefined}
                          auditNote="采纳后：patchHandoff.contact + 交接审计（人工确认，不静默改数据）"
                        />
                        {digest && (
                          <AICard
                            title="催办 / 进展摘要"
                            subtitle="可复制"
                            reasons={digest.todos}
                            action={digest.statement}
                            extras={<div className="ai-row"><span className="ai-k">摘要</span><span className="ai-v">{digest.summary}</span></div>}
                            actions={[{ label: '复制催办文本', onClick: () => { const txt = followupDigestText(digest); if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(() => notify('催办/进展摘要已复制'), () => notify(txt)); else notify(txt); } }]}
                            auditNote="仅复制到剪贴板，不改动业务数据"
                          />
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface CardProps {
  task: Task;
  state: AppState;
  search: string;
  open: boolean;
  canEdit: boolean;
  levelOf: (t: Task) => RiskLevel;
  onToggle: () => void;
  onAdvance: () => void;
  onBlock: (t: Task, reason: string) => void;
  onUnblock: () => void;
  onOwner: (t: Task, name: string) => void;
  onDue: (t: Task, date: string) => void;
  onAddDep: (t: Task, depId: string) => void;
  onDelDep: (depId: string) => void;
  onOpenHandoff: (h: Handoff) => void;
}

function TaskCard({ task: t, state, search, open, canEdit, levelOf, onToggle, onAdvance, onBlock, onUnblock, onOwner, onDue, onAddDep, onDelDep, onOpenHandoff }: CardProps) {
  const [reason, setReason] = useState('');
  const [depPick, setDepPick] = useState('');
  const lvl = levelOf(t);
  const derived = deriveTaskRisk(t, state);
  const deps = state.dependencies.filter((d) => d.taskId === t.id);
  const depTasks = deps.map((d) => ({ d, task: state.tasks.find((x) => x.id === d.depTaskId) }));
  const overall: RiskLevel = t.status === 'done' ? 'green' : worse(lvl, 'green');

  const deptNameOf = (id?: string) => deptName(id, state.departments);
  // 按 handoffId 去重：同一条交接只渲染一次
  const inHandoffs = uniqById(state.handoffs.filter((h) => h.projectId === t.projectId && h.receiveDeptId === t.departmentId && h.status !== 'done'));
  const outHandoffs = uniqById(state.handoffs.filter((h) => h.projectId === t.projectId && h.deliverDeptId === t.departmentId && h.status !== 'done'));

  return (
    <div className={`task-card ${t.status === 'done' ? 'done' : overall}`} id={`hit-board-${t.id}`}>
      <div className="row" onClick={onToggle} style={{ cursor: 'pointer' }}>
        <span className="grow t-name"><Highlight text={t.name} query={search} /></span>
        {t.status !== 'done' && <LevelBadge level={overall} />}
        {derived.kind === 'waiting' && derived.waitDeliverDept && <span className="badge yellow">等待{derived.waitDeliverDept}交付</span>}
        <span className="muted">{open ? '▾' : '▸'}</span>
      </div>
      <div className="t-meta">
        <span><Highlight text={deptNameOf(t.departmentId)} query={search} /></span>
        <span>负责人 <Highlight text={t.owner} query={search} /></span>
        <span>{t.stage}</span>
        <span>截止 {fmtTime(t.dueDate)}</span>
      </div>
      <div className="bar"><i style={{ width: `${t.progress}%` }} /><em style={{ left: `${t.expectedProgress}%` }} /></div>

      <div className="iface mt">
        <span className="iface-dot" />对外接口
        {inHandoffs.map((h) => <span key={h.id} className={`iface-tag click ${handoffLevel(h)}`} title="点击定位并编辑该交接" onClick={(e) => { e.stopPropagation(); onOpenHandoff(h); }}>◀ 等 {deptNameOf(h.deliverDeptId)} 交付「{h.item}」</span>)}
        {outHandoffs.map((h) => <span key={h.id} className="iface-tag out click" title="点击定位并编辑该交接" onClick={(e) => { e.stopPropagation(); onOpenHandoff(h); }}>▶ 向 {deptNameOf(h.receiveDeptId)} 交付「{h.item}」</span>)}
        {inHandoffs.length === 0 && outHandoffs.length === 0 && <span className="muted small">无对外交接节点</span>}
      </div>

      {(() => {
        const s = inHandoffs.map((h) => threadBlockingSummary(state, h.id)).find(Boolean);
        if (!s) return null;
        return (
          <div className={`t-summary ${s.level}`} title="来自交接线程的最新阻塞摘要（同步）">
            <span className="muted">线程阻塞摘要{ s.signals.length ? ` · ${s.signals.join(' / ')}` : ''}</span>
            <div>{s.text}</div>
          </div>
        );
      })()}

      {open && (
        <div className="expand">
          {t.detail && <div className="kv"><span className="k">说明</span><span>{t.detail}</span></div>}
          <div className="kv"><span className="k">风险推导</span><span>{derived.reason}{derived.durationHours > 0 ? ` · ${fmtDuration(derived.durationHours)}` : ''}</span></div>
          {derived.downstreamDepts && derived.downstreamDepts.length > 0 && <div className="kv"><span className="k">下游部门</span><span>{derived.downstreamDepts.join('、')}</span></div>}
          {canEdit && (
            <>
              <div className="btnrow">
                {t.status !== 'done' && <button className="btn sm" onClick={onAdvance}>推进进度 10%</button>}
                {t.status !== 'blocked' && t.status !== 'done' && (
                  <span className="btnrow" style={{ gap: 4 }}>
                    <input className="input-sm" placeholder="阻塞原因" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <button className="btn sm danger" onClick={() => { onBlock(t, reason); setReason(''); }}>标记阻塞</button>
                  </span>
                )}
                {t.status === 'blocked' && <button className="btn sm" onClick={onUnblock}>解除阻塞</button>}
              </div>
              <div className="btnrow">
                <label className="ctl">负责人
                  <select value={t.owner} onChange={(e) => onOwner(t, e.target.value)}>
                    {state.members.map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}
                  </select>
                </label>
                <label className="ctl">截止
                  <input type="date" value={new Date(t.dueDate).toISOString().slice(0, 10)} onChange={(e) => onDue(t, e.target.value)} />
                </label>
              </div>
              <div className="btnrow">
                <label className="ctl">添加前置依赖
                  <select value={depPick} onChange={(e) => setDepPick(e.target.value)}>
                    <option value="">选择任务…</option>
                    {state.tasks.filter((x) => x.id !== t.id && x.projectId === t.projectId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </label>
                <button className="btn sm" onClick={() => { onAddDep(t, depPick); setDepPick(''); }}>添加</button>
              </div>
              {depTasks.length > 0 && (
                <div className="chips">
                  {depTasks.map(({ d, task: dt }) => (
                    <span key={d.id} className={`chip ${dt && dt.status === 'done' ? 'green' : ''}`}>
                      依赖：{deptNameOf(dt?.departmentId)}·{dt?.name ?? d.depTaskId}
                      <span className="x" onClick={() => onDelDep(d.id)}>✕</span>
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
          {t.history.length > 0 && (
            <div>
              <div className="small muted mb">历史记录（时间 + 操作人）</div>
              <div className="timeline-list">
                {t.history.slice(0, 6).map((h, i) => (
                  <div key={i} className="tl-item">
                    <span className="tl-time">{fmtTime(h.ts)}</span>
                    <span className="grow small">{h.action} <span className="muted">· {h.actor}</span></span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
