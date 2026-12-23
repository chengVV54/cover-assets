import { useEffect, useMemo, useRef, useState } from 'react';
import { addApproval, useStore, viewActor, threadUnreadMessages } from '../store';
import { currentPerson } from '../Profile';
import { buildRulingDraft, deptName, fmtDuration, fmtTime, handoffDownstreamDepts, handoffLevel, handoffWaitHours, threadBlockingSummary, threadLinkedTasks } from '../logic';
import { followupDigest, followupDigestText, handoffImpact, predictHandoffRisk, predictionSuggestedAction, recommendContact } from '../ai';
import { AICard } from '../AICard';
import { NegotiationAgent } from '../NegotiationAgent';
import { Empty, LevelBadge, matches } from '../ui';
import { canViewThread, canCreateThread, canEditThread, canDeleteThread, canManageParticipants, canSpeakThread } from '../permissions';
import type { HandoffThread, ThreadMessage, ThreadTag } from '../types';

// 交接通信（第七工作区）：会话必须绑定一条交接或裁决，只讨论对外接口节点。
// 不做普通 IM：无闲聊群、无独立通讯录、不做部门内部管理。
// 权限/参与人可见性统一走 permissions.ts；删除为软删/归档，保留历史与审计。

const TAG_LABEL: Record<ThreadTag, string> = {
  blockReason: '阻塞原因',
  needDeliver: '需谁交付',
  deadline: '截止时间',
  urgent: '紧急提醒',
  needSupport: '待支援',
  freeSupport: '空闲可支援',
  negotiation: 'AI协商',
};
const TAG_ORDER: ThreadTag[] = ['blockReason', 'needDeliver', 'deadline', 'urgent', 'needSupport', 'freeSupport'];
const GLOBAL_DEPT = 'pmo'; // deptIds 中出现该值表示「管理层」已加入参与人

interface Props {
  search: string;
  notify: (m: string) => void;
  focus: { ids: string[]; tick: number } | null;
}

export default function Threads({ search, notify, focus }: Props) {
  const { state, update, addThread, patchThread, patchHandoff, archiveThread, restoreThread, addThreadMessage, markThreadMessageRead, completeThreadHandoff, log } = useStore();
  const person = useMemo(() => currentPerson(state), [state]);
  const view = state.settings.view;

  const enabledDepts = state.departments.filter((d) => d.enabled).sort((a, b) => a.sort - b.sort);

  // 新建权限：仅部门接口人 / 交接相关方 / 管理层
  const canCreate = canCreateThread(state, view, person);

  // ── 参与人展示辅助 ──
  const contactOf = (id: string) => (id === GLOBAL_DEPT ? '管理层' : state.departments.find((d) => d.id === id)?.contact);
  const participantLabel = (id: string) => (id === GLOBAL_DEPT ? '管理层' : `${deptName(id, state.departments)}·${contactOf(id) ?? '—'}`);
  const deptAbbr = (id: string) => (id === GLOBAL_DEPT ? 'PMO' : (deptName(id, state.departments).slice(0, 1) || '?'));
  const participantCount = (th: HandoffThread) => th.deptIds.length;

  // 视角可见性过滤：仅渲染 canViewThread 为 true 的线程；已归档默认隐藏（除非勾选「显示已归档」）。
  const [showArchived, setShowArchived] = useState(false);
  const visible = useMemo(
    () =>
      state.threads
        .filter((th) => canViewThread(state, view, person, th))
        .filter((th) => (showArchived ? true : !th.archived))
        .filter((th) =>
          matches(search, th.title, th.handoffId ? state.handoffs.find((h) => h.id === th.handoffId)?.item : undefined, th.messages.map((m) => m.text).join(' ')),
        ),
    [state, view, person, search, showArchived],
  );

  const [selId, setSelId] = useState<string | null>(visible[0]?.id ?? null);
  // 右侧选中态实时校验：仅当当前选中线程对当前身份可见且未被隐藏归档时才保留，否则自动落到第一条可见线程；都没有则为空态（切换视角/移出参与人后不残留上一次内容）。
  const sel = (() => {
    const byId = selId ? state.threads.find((t) => t.id === selId) ?? null : null;
    if (byId && canViewThread(state, view, person, byId) && (showArchived || !byId.archived)) return byId;
    return visible[0] ?? null;
  })();

  // 搜索命中定位：切换选中并滚动
  useEffect(() => {
    if (!search) return;
    const hit = visible[0];
    if (hit) setSelId(hit.id);
  }, [search, visible]);

  // 从搜索结果/个人页跳转：仅当目标线程在当前身份可见时才选中；无权则提示且不跳转（防越权定位）。
  useEffect(() => {
    if (!focus) return;
    const anchor = focus.ids.find((i) => i.startsWith('hit-threads-'));
    if (!anchor) return;
    const tid = anchor.slice('hit-threads-'.length);
    const target = state.threads.find((t) => t.id === tid);
    if (!target) return;
    if (!canViewThread(state, view, person, target)) {
      notify('无权访问该线程：不在当前身份的可见范围内');
      return;
    }
    setSelId(tid);
  }, [focus]);

  // ── 新建线程 ──
  const [creating, setCreating] = useState(false);
  const [bindKind, setBindKind] = useState<'handoff' | 'approval'>('handoff');
  const [bindId, setBindId] = useState('');
  const [title, setTitle] = useState('');
  const [deptIds, setDeptIds] = useState<string[]>([]);
  const [createDeadline, setCreateDeadline] = useState('');

  const bindable = useMemo(() => {
    const hOpen = state.handoffs.filter((h) => h.status !== 'done');
    const aOpen = state.approvals.filter((a) => a.status === 'pending');
    const inScope = (pid: string) => state.settings.activeProjectId === 'all' || state.settings.activeProjectId === pid;
    return {
      handoffs: bindKind === 'handoff' ? hOpen.filter((h) => inScope(h.projectId)) : hOpen,
      approvals: aOpen,
    };
  }, [state.handoffs, state.approvals, bindKind, state.settings.activeProjectId]);

  // 姓名 → 部门 id（用于裁决发起方派生）
  function resolveReqDept(name?: string): string | undefined {
    if (!name) return undefined;
    const d = state.departments.find((x) => x.contact === name);
    if (d) return d.id;
    const m = state.members.find((x) => x.name === name);
    return m ? state.departments.find((x) => x.name === m.dept)?.id : undefined;
  }
  // 绑定对象的默认参与人：交接=交付/接收方；裁决=关联交接两端 + 发起方部门 + 管理层
  function defaultParticipants(kind: 'handoff' | 'approval', id: string): string[] {
    const set = new Set<string>();
    if (!id) return [];
    if (kind === 'handoff') {
      const h = state.handoffs.find((x) => x.id === id);
      if (h) { set.add(h.deliverDeptId); set.add(h.receiveDeptId); }
    } else {
      const a = state.approvals.find((x) => x.id === id);
      if (a) {
        if (a.handoffId) {
          const ah = state.handoffs.find((x) => x.id === a.handoffId);
          if (ah) { set.add(ah.deliverDeptId); set.add(ah.receiveDeptId); }
        }
        const rd = resolveReqDept(a.requester);
        if (rd) set.add(rd);
        set.add(GLOBAL_DEPT);
      }
    }
    if (person.deptId) set.add(person.deptId); // 创建者本人部门默认参与，保证可自见/发言
    return [...set];
  }

  function resetCreate() {
    setCreating(false); setBindKind('handoff'); setBindId(''); setTitle(''); setDeptIds([]); setCreateDeadline('');
  }

  function doCreate() {
    if (!canCreate) { notify('当前身份无新建线程权限'); return; }
    if (!bindId) { notify(bindKind === 'handoff' ? '请先选择要绑定的交接' : '请先选择要绑定的裁决'); return; }
    if (deptIds.length === 0) { notify('请至少选择一位参与部门接口人'); return; }
    const th: Omit<HandoffThread, 'id' | 'createdAt' | 'updatedAt' | 'messages'> = {
      projectId: state.settings.activeProjectId === 'all'
        ? (bindKind === 'handoff' ? state.handoffs.find((h) => h.id === bindId)?.projectId ?? '' : state.approvals.find((a) => a.id === bindId)?.projectId ?? '')
        : state.settings.activeProjectId,
      title: title.trim() || (bindKind === 'handoff'
        ? `${state.handoffs.find((h) => h.id === bindId)?.item ?? ''}·协同`
        : `${state.approvals.find((a) => a.id === bindId)?.subject ?? ''}·协同`),
      handoffId: bindKind === 'handoff' ? bindId : undefined,
      approvalId: bindKind === 'approval' ? bindId : undefined,
      deptIds,
      deadline: createDeadline || undefined,
      status: 'open',
      createdBy: viewActor(state),
    };
    const id = addThread(th);
    setSelId(id);
    resetCreate();
    notify('已创建交接线程（已绑定' + (bindKind === 'handoff' ? '交接' : '裁决') + ` · ${deptIds.length} 位参与接口人，写入审计）`);
  }

  // ── 编辑线程（标题 / 绑定对象 / 参与人 / 截止时间）──
  const [editing, setEditing] = useState(false);
  const [eTitle, setETitle] = useState('');
  const [eDeadline, setEDeadline] = useState('');
  const [eBindKind, setEBindKind] = useState<'handoff' | 'approval'>('handoff');
  const [eBindId, setEBindId] = useState('');
  const [eDeptIds, setEDeptIds] = useState<string[]>([]);

  // 切换线程时退出编辑态
  useEffect(() => {
    setEditing(false);
  }, [selId]);

  function startEdit() {
    if (!sel) return;
    if (!canEditThread(state, view, person, sel)) { notify('当前身份无权修改该线程'); return; }
    setETitle(sel.title);
    setEDeadline(sel.deadline ?? '');
    setEBindKind(sel.approvalId ? 'approval' : 'handoff');
    setEBindId(sel.handoffId ?? sel.approvalId ?? '');
    setEDeptIds([...sel.deptIds]);
    setEditing(true);
  }

  function saveEdit() {
    if (!sel) return;
    if (!canEditThread(state, view, person, sel)) { notify('当前身份无权修改该线程'); return; }
    const nextTitle = eTitle.trim() || sel.title;
    patchThread(sel.id, {
      title: nextTitle,
      deadline: eDeadline || undefined,
      handoffId: eBindKind === 'handoff' ? eBindId || undefined : undefined,
      approvalId: eBindKind === 'approval' ? eBindId || undefined : undefined,
      deptIds: eDeptIds,
    });
    log('线程', nextTitle, `${person.name} 编辑线程：标题/绑定/参与人/截止时间（参与 ${eDeptIds.length} 方）`);
    setEditing(false);
    notify('已保存线程修改（写入审计）');
  }

  // ── 软删/归档 与 恢复 ──
  function onDelete() {
    if (!sel) return;
    if (!canDeleteThread(view, person, sel)) { notify('仅创建者或管理层可删除线程'); return; }
    if (!confirm('删除（归档）该线程？保留历史与审计，可从「显示已归档」恢复。')) return;
    archiveThread(sel.id, `${person.name} 删除归档`);
    notify('线程已归档（软删），历史与审计保留');
  }
  function onRestore() {
    if (!sel) return;
    if (!canDeleteThread(view, person, sel)) { notify('仅创建者或管理层可恢复线程'); return; }
    restoreThread(sel.id);
    notify('已恢复线程（移出已归档）');
  }

  // ── 发消息 ──
  const [text, setText] = useState('');
  const [tags, setTags] = useState<ThreadTag[]>([]);
  const [needDeliverDeptId, setNeedDeliverDeptId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [taskId, setTaskId] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  function toggleTag(t: ThreadTag) {
    setTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }

  function send() {
    if (!sel) return;
    if (!canSpeakThread(state, view, person, sel)) { notify('当前身份仅可查看，无法发言'); return; }
    if (!text.trim()) { notify('消息不能为空'); return; }
    // 走 store 动作：写线程 + 审计一体化；urgent 标签即生成未读提醒，发送人自动已读
    addThreadMessage(sel.id, {
      sender: person.name,
      senderDeptId: person.deptId ?? undefined,
      text: text.trim(),
      tags,
      needDeliverDeptId: tags.includes('needDeliver') ? needDeliverDeptId || undefined : undefined,
      deadline: tags.includes('deadline') ? deadline || undefined : undefined,
      taskId: taskId || undefined,
      reminderReadBy: tags.includes('urgent') ? [person.name] : undefined,
    });
    if (tags.includes('urgent')) notify('已发送并生成未读提醒（对侧可在线程或个人页标记已读）');
    else notify('消息已写入线程并关联交接/裁决，审计已记录');
    setText(''); setTags([]); setNeedDeliverDeptId(''); setDeadline(''); setTaskId('');
    requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }));
  }

  function markRead(m: ThreadMessage) {
    if (!sel) return;
    if (!canSpeakThread(state, view, person, sel)) { notify('当前身份仅可查看，无法标记已读'); return; }
    markThreadMessageRead(sel.id, m.id, person.name);
    notify('已标记为已读（写入审计）');
  }

  // 对接交接处理完成：store 动作回写 handoff=done + 线程闭环 + 审计（联动看板红黄计数/风险/总览/时间线）
  function completeHandoff() {
    if (!sel) return;
    if (!canEditThread(state, view, person, sel)) { notify('当前身份无权回写该交接'); return; }
    if (completeThreadHandoff(sel.id)) notify('已回写交接状态为「已交付」：看板/风险/总览/时间线联动更新');
    else notify('未能回写：该线程未绑定在途交接或已闭环');
  }

  // 手动闭环（不改动交接，仅关闭讨论）
  function closeThread() {
    if (!sel) return;
    if (!canEditThread(state, view, person, sel)) { notify('当前身份无权闭环该线程'); return; }
    patchThread(sel.id, { status: 'resolved', resolvedAt: new Date().toISOString() });
    log('线程', sel.title, `${person.name} 将线程标记为已闭环（未改动绑定交接）`);
    notify('线程已标记闭环');
  }

  // ── 生成裁决申请（就地展开、自动带入阻塞上下文，可编辑后提交进跨部门裁决）──
  interface RulingForm {
    type: string; subject: string; reason: string; handoffId: string; taskId?: string;
    stuck: string; waiting: string; item: string; duration: string; downstream: string[]; actions: string[]; ruler: string;
  }
  const [ruling, setRuling] = useState<RulingForm | null>(null);
  function genRuling() {
    if (!sel) return;
    if (!canEditThread(state, view, person, sel)) { notify('当前身份无权生成裁决申请'); return; }
    const bindHo = sel.handoffId ?? (sel.approvalId ? state.approvals.find((a) => a.id === sel.approvalId)?.handoffId : undefined);
    if (!bindHo) { notify('该线程未关联可裁决的交接，无法自动生成'); return; }
    const d = buildRulingDraft(state, bindHo, { taskId: threadLinkedTasks(state, sel)[0]?.id });
    if (!d) { notify('未找到关联交接'); return; }
    setRuling({ type: d.type, subject: d.subject, reason: d.reason, handoffId: bindHo, taskId: d.taskId, stuck: d.stuckDept, waiting: d.waitingDept, item: d.waitItem, duration: d.durationText, downstream: d.downstream, actions: d.suggestedActions, ruler: d.ruler });
    notify('已带入阻塞 / 等待交接物 / 持续时长 / 下游影响 / 建议动作，可编辑后提交');
  }
  function submitRuling() {
    if (!sel || !ruling) return;
    update((s) => addApproval(s, {
      projectId: sel.projectId, requester: viewActor(state), taskId: ruling.taskId,
      handoffId: ruling.handoffId, type: ruling.type, subject: ruling.subject.trim() || `${ruling.type}：${ruling.stuck}→${ruling.waiting}「${ruling.item}」`,
      reason: ruling.reason.trim() || `涉及交接：${ruling.stuck}→${ruling.waiting}「${ruling.item}」`,
    }));
    notify('已生成跨部门裁决申请（默认管理层/PMO 裁定），进入裁决中心');
    setRuling(null);
  }

  const projectTasks = sel
    ? state.tasks.filter((t) => t.projectId === sel.projectId && t.status !== 'done')
    : [];

  return (
    <div className="th-wrap">
      <div className="th-side">
        <div className="th-side-h">
          <b>交接线程</b>
          {canCreate && <button className="btn sm" onClick={() => setCreating((v) => !v)}>{creating ? '取消' : '＋ 新建'}</button>}
        </div>
        <label className="th-archtoggle muted small">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          显示已归档
        </label>
        <div className="th-boundary muted small">
          仅记录对外接口节点的协同：会话必须绑定一条交接或裁决，并至少选择一位参与接口人。部门内部事务请用原有工具，这里不做闲聊群、通讯录和部门内任务管理。
        </div>
        {creating && canCreate && (
          <div className="th-create card">
            <label className="ctl col">
              绑定类型
              <select value={bindKind} onChange={(e) => { const k = e.target.value as 'handoff' | 'approval'; setBindKind(k); setBindId(''); setDeptIds([]); }}>
                <option value="handoff">交接（Handoff）</option>
                <option value="approval">裁决（Approval）</option>
              </select>
            </label>
            <label className="ctl col">
              绑定对象
              <select value={bindId} onChange={(e) => { const v = e.target.value; setBindId(v); setDeptIds(defaultParticipants(bindKind, v)); }}>
                <option value="">请选择…</option>
                {bindKind === 'handoff'
                  ? bindable.handoffs.map((h) => <option key={h.id} value={h.id}>「{h.item}」{deptName(h.deliverDeptId, state.departments)}→{deptName(h.receiveDeptId, state.departments)}·{h.contact}</option>)
                  : bindable.approvals.map((a) => <option key={a.id} value={a.id}>「{a.subject}」{a.type}·{a.requester}</option>)}
              </select>
            </label>
            <label className="ctl col">
              线程标题（留空自动生成）
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：环境窗口·催办" />
            </label>
            <label className="ctl col">
              截止时间（可选）
              <input type="datetime-local" value={createDeadline} onChange={(e) => setCreateDeadline(e.target.value)} />
            </label>
            <div className="ctl col">
              参与部门接口人（至少一位）
              <div className="th-deptpick">
                <label className={`th-deptchip${deptIds.includes(GLOBAL_DEPT) ? ' on' : ''}`}>
                  <input type="checkbox" checked={deptIds.includes(GLOBAL_DEPT)}
                    onChange={(e) => setDeptIds((prev) => (e.target.checked ? [...prev, GLOBAL_DEPT] : prev.filter((x) => x !== GLOBAL_DEPT)))} />
                  管理层
                </label>
                {enabledDepts.map((d) => (
                  <label key={d.id} className={`th-deptchip${deptIds.includes(d.id) ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={deptIds.includes(d.id)}
                      onChange={(e) => setDeptIds((prev) => (e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id)))}
                    />
                    {d.name}·{d.contact}
                  </label>
                ))}
              </div>
            </div>
            <button className="btn sm primary" onClick={doCreate}>创建线程</button>
          </div>
        )}
        {visible.length === 0 ? (
          <Empty text={search ? `没有匹配「${search}」的线程` : '当前身份无可查看线程 · 先在看板创建交接，再回来开线程'} />
        ) : (
          <div className="th-list">
            {visible.map((t) => {
              const h = t.handoffId ? state.handoffs.find((x) => x.id === t.handoffId) : undefined;
              const a = t.approvalId ? state.approvals.find((x) => x.id === t.approvalId) : undefined;
              const unreadCount = canSpeakThread(state, view, person, t) ? threadUnreadMessages(state, t.id, person.name).length : 0;
              const item = h ? h.item : (a ? `裁决：${a.subject}` : '—');
              const waiter = h ? deptName(h.receiveDeptId, state.departments) : (a ? a.requester : '—');
              const st = t.archived ? '已归档' : t.status === 'resolved' ? '已闭环' : h ? (h.status === 'delivering' ? '交付中' : '待交付') : a ? '裁决中' : '进行中';
              return (
                <button key={t.id} id={`hit-threads-${t.id}`} className={`th-item${sel?.id === t.id ? ' on' : ''}`} onClick={() => setSelId(t.id)}>
                  <div className="th-item-top">
                    <span className="th-item-t">{t.title}</span>
                    <span className={`th-st${t.archived ? ' done' : t.status === 'resolved' ? ' done' : h && handoffLevel(h) === 'red' ? ' red' : ''}`}>{st}</span>
                  </div>
                  <div className="th-item-row"><i>交接物</i>{item}</div>
                  <div className="th-item-row"><i>等待方</i>{waiter}</div>
                  <div className="th-item-s muted small">
                    <i>{participantCount(t)} 方</i>{t.deptIds.map(deptAbbr).join('/') || '—'} · {t.messages.length} 条
                  </div>
                  {unreadCount > 0 && <span className="th-unread">{unreadCount}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {!sel ? (
        <div className="th-main card"><Empty text="当前身份无可查看线程 · 请切换到部门视角或加入某个交接/裁决的参与人" /></div>
      ) : (() => {
        const h = sel.handoffId ? state.handoffs.find((x) => x.id === sel.handoffId) : undefined;
        const a = sel.approvalId ? state.approvals.find((x) => x.id === sel.approvalId) : undefined;
        const waitHours = h && h.status !== 'done' ? handoffWaitHours(h) : 0;
        const ageHours = (Date.now() - new Date(sel.createdAt).getTime()) / 3600e3;
        const waiter = h ? deptName(h.receiveDeptId, state.departments) : (a ? a.requester : '—');
        const canEdit = canEditThread(state, view, person, sel);
        const canManage = canManageParticipants(state, view, person, sel);
        const canDelete = canDeleteThread(view, person, sel);
        const canSpeak = canSpeakThread(state, view, person, sel);
        const linked = threadLinkedTasks(state, sel);
        const tsum = sel.handoffId ? threadBlockingSummary(state, sel.handoffId) : null;
        const downDepts = h ? handoffDownstreamDepts(state, h) : [];
        return (
          <div className="th-main card">
            <div className="th-head">
              <div className="th-head-l">
                <div className="th-title">{sel.title}</div>
                <div className="th-fields">
                  <span className="th-field"><i>交接物</i>{h ? h.item : (a ? `裁决：${a.subject}` : '—')}</span>
                  <span className="th-field"><i>交付方→接收方</i>{h ? `${deptName(h.deliverDeptId, state.departments)} → ${deptName(h.receiveDeptId, state.departments)}` : '—'}</span>
                  <span className="th-field"><i>等待方</i>{waiter}</span>
                  <span className="th-field"><i>关联任务</i>{linked.length ? linked.map((t) => t.name).join('、') : '—'}</span>
                  <span className="th-field"><i>下游受影响部门</i>{h ? (downDepts.length ? downDepts.join('、') : '无下游') : '—'}</span>
                  <span className="th-field"><i>参与人（{sel.deptIds.length}）</i>{sel.deptIds.map(participantLabel).join('、') || '—'}</span>
                  <span className="th-field"><i>截止时间</i>{sel.deadline ? fmtTime(sel.deadline) : '未设'}</span>
                  <span className="th-field"><i>阻塞/持续时长</i>{h && h.status !== 'done' ? (waitHours > 0 ? `超时 ${fmtDuration(waitHours)}` : `在途 ${fmtDuration(ageHours)}`) : `线程存续 ${fmtDuration(ageHours)}`}</span>
                  <span className="th-field"><i>当前状态</i>
                    {sel.archived ? <span className="badge">已归档</span> : sel.status === 'resolved' ? <span className="badge green">已闭环</span> : (h ? <LevelBadge level={handoffLevel(h)}>{h.status === 'delivering' ? '交付中' : '待交付'}</LevelBadge> : (a ? <span className="badge yellow">裁决{a.status === 'pending' ? '待处理' : a.status}</span> : <span className="badge">进行中</span>))}
                  </span>
                </div>
              </div>
              <div className="th-head-r">
                {canEdit && h && h.status !== 'done' && sel.status === 'open' && !sel.archived && (
                  <button className="btn sm primary" onClick={completeHandoff}>交接已处理完成 · 回写状态</button>
                )}
                {canEdit && !editing && sel.status === 'open' && !sel.archived && (sel.handoffId || sel.approvalId) && !ruling && (
                  <button className="btn sm" onClick={genRuling}>生成裁决申请</button>
                )}
                {canEdit && !editing && sel.status === 'open' && !sel.archived && (
                  <button className="btn sm" onClick={closeThread}>标记已闭环</button>
                )}
                {(canEdit || canManage) && !editing && !sel.archived && (
                  <button className="btn sm" onClick={startEdit}>编辑</button>
                )}
                {canDelete && !sel.archived && (
                  <button className="btn sm ghost" onClick={onDelete}>删除（归档）</button>
                )}
                {canDelete && sel.archived && (
                  <button className="btn sm ghost" onClick={onRestore}>恢复线程</button>
                )}
              </div>
            </div>

            {tsum && sel.status === 'open' && (
              <div className={`th-summary ${tsum.level}`}>
                <span className="th-summary-h"><LevelBadge level={tsum.level} />交接阻塞摘要</span>
                <span className="th-summary-b">{tsum.text}</span>
                <span className="th-summary-m muted small">来源消息 {fmtTime(tsum.time)}{tsum.taskId ? ` · 关联任务 ${state.tasks.find((t) => t.id === tsum.taskId)?.name ?? ''}` : ''} · 已同步至看板任务卡与风险区</span>
              </div>
            )}

            {h && sel.status === 'open' && (() => {
              const pred = predictHandoffRisk(state, h);
              const rec = recommendContact(state, h);
              const digest = followupDigest(state, { threadId: sel.id, handoffId: h.id });
              return (
                <div className="ai-cards">
                  <AICard
                    title="交接风险预测"
                    subtitle="AI 可解释闭环"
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
                    actions={rec && !rec.isCurrent ? [{ label: '采纳推荐接口人', variant: 'primary', disabled: !canEdit, onClick: () => { patchHandoff(h.id, { contact: rec.name }); log('交接', h.item, `线程内采纳 AI 推荐接口人：${h.contact} → ${rec.name}`, sel.projectId); notify(`已采纳推荐接口人「${rec.name}」，回写交接与审计`); } }] : undefined}
                    auditNote={canEdit ? '采纳后：patchHandoff.contact + 交接审计（人工确认，不静默改数据）' : '当前身份只读旁观，写回入口不可用'}
                  />
                  {digest && (
                    <AICard
                      title="催办 / 进展摘要"
                      subtitle="可复制"
                      reasons={digest.todos}
                      action={digest.statement}
                      extras={<div className="ai-row"><span className="ai-k">摘要</span><span className="ai-v">{digest.summary}</span></div>}
                      actions={[{ label: '复制催办文本', onClick: () => { const txt = followupDigestText(digest); if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(() => notify('催办/进展摘要已复制到剪贴板'), () => notify(txt)); else notify(txt); } }]}
                      auditNote="仅复制到剪贴板，不改动业务数据"
                    />
                  )}
                  <NegotiationAgent
                    h={h}
                    thread={sel}
                    canEdit={canEdit}
                    canSpeak={canSpeak}
                    sender={person.name}
                    senderDeptId={person.deptId ?? undefined}
                    notify={notify}
                  />
                </div>
              );
            })()}

            {ruling && (
              <div className="th-ruling card">
                <div className="row mb"><b className="grow">生成跨部门裁决申请（自动带入，可编辑）</b><span className="badge blue">默认裁定方：{ruling.ruler}</span><button className="btn sm ghost" onClick={() => setRuling(null)}>取消</button></div>
                <div className="risk-grid mb">
                  <div><span className="muted">卡在哪个部门：</span>{ruling.stuck}</div>
                  <div><span className="muted">等待交接物：</span>{ruling.item}（{ruling.waiting} 等待）</div>
                  <div><span className="muted">持续时长：</span>{ruling.duration}</div>
                  <div><span className="muted">下游受影响部门：</span>{ruling.downstream.length ? ruling.downstream.join('、') : '无下游'}</div>
                  <div className="ruling-actions"><span className="muted">建议动作：</span>{ruling.actions.map((x, i) => <span key={i} className="tag">{x}</span>)}</div>
                </div>
                <div className="ho-form">
                  <select value={ruling.type} onChange={(e) => setRuling((r) => r ? { ...r, type: e.target.value } : r)}>
                    {['处理延期', '换接口人', '追加资源', '调整交付顺序'].map((tp) => <option key={tp} value={tp}>{tp}</option>)}
                  </select>
                  <input type="text" value={ruling.subject} onChange={(e) => setRuling((r) => r ? { ...r, subject: e.target.value } : r)} style={{ flex: 1, minWidth: 200 }} />
                </div>
                <textarea style={{ minHeight: 56, marginTop: 8 }} value={ruling.reason} onChange={(e) => setRuling((r) => r ? { ...r, reason: e.target.value } : r)} />
                <div className="btnrow mt">
                  <button className="btn sm primary" onClick={submitRuling}>提交裁决申请（进入跨部门裁决）</button>
                  <span className="dim small">提交后自动计入裁决中心，计数与列表同源不受影响</span>
                </div>
              </div>
            )}

            {editing && canEdit && (
              <div className="th-edit card">
                <label className="ctl col">
                  线程标题
                  <input value={eTitle} onChange={(e) => setETitle(e.target.value)} />
                </label>
                <label className="ctl col">
                  截止时间
                  <input type="datetime-local" value={eDeadline} onChange={(e) => setEDeadline(e.target.value)} />
                </label>
                <div className="ctl row">
                  <label className="ctl inline">
                    绑定类型
                    <select value={eBindKind} onChange={(e) => { const k = e.target.value as 'handoff' | 'approval'; setEBindKind(k); setEBindId(''); }}>
                      <option value="handoff">交接</option>
                      <option value="approval">裁决</option>
                    </select>
                  </label>
                  <label className="ctl inline">
                    绑定对象
                    <select value={eBindId} onChange={(e) => { const v = e.target.value; setEBindId(v); setEDeptIds(defaultParticipants(eBindKind, v)); }}>
                      <option value="">未绑定…</option>
                      {eBindKind === 'handoff'
                        ? state.handoffs.map((hh) => <option key={hh.id} value={hh.id}>「{hh.item}」{deptName(hh.deliverDeptId, state.departments)}→{deptName(hh.receiveDeptId, state.departments)}</option>)
                        : state.approvals.map((aa) => <option key={aa.id} value={aa.id}>「{aa.subject}」{aa.type}·{aa.requester}</option>)}
                    </select>
                  </label>
                </div>
                {canManage && (
                  <div className="ctl col">
                    参与人（邀请 / 移出；移出后立即不可见且不可发言）
                    <div className="th-deptpick">
                      <label className={`th-deptchip${eDeptIds.includes(GLOBAL_DEPT) ? ' on' : ''}`}>
                        <input type="checkbox" checked={eDeptIds.includes(GLOBAL_DEPT)}
                          onChange={(e) => setEDeptIds((prev) => (e.target.checked ? [...prev, GLOBAL_DEPT] : prev.filter((x) => x !== GLOBAL_DEPT)))} />
                        管理层
                      </label>
                      {enabledDepts.map((d) => (
                        <label key={d.id} className={`th-deptchip${eDeptIds.includes(d.id) ? ' on' : ''}`}>
                          <input type="checkbox" checked={eDeptIds.includes(d.id)}
                            onChange={(e) => setEDeptIds((prev) => (e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id)))} />
                          {d.name}·{d.contact}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                <div className="ctl row">
                  <button className="btn sm primary" onClick={saveEdit}>保存修改</button>
                  <button className="btn sm ghost" onClick={() => setEditing(false)}>取消</button>
                </div>
              </div>
            )}

            <div className="th-msgs" ref={listRef}>
              {sel.messages.length === 0 && <Empty text="线程还没有消息。发送结构化消息：阻塞原因 / 需谁交付 / 截止时间 / 紧急提醒 / 待支援 / 空闲可支援" />}
              {sel.messages.map((m) => {
                const isMine = m.sender === person.name;
                const isReminder = m.tags.includes('urgent');
                const readByMe = m.reminderReadBy?.includes(person.name) ?? false;
                return (
                  <div key={m.id} className={`th-msg${isMine ? ' mine' : ''}`}>
                    <div className="th-msg-h">
                      <b>{m.sender}</b>
                      {m.senderDeptId && <span className="muted small">{deptName(m.senderDeptId, state.departments)}</span>}
                      <span className="muted small">{fmtTime(m.ts)}</span>
                      {m.tags.map((t) => <span key={t} className={`th-tag${t === 'urgent' ? ' red' : t === 'freeSupport' ? ' green' : t === 'negotiation' ? ' negotiation' : ''}`}>{TAG_LABEL[t]}</span>)}
                      {isReminder && !isMine && canSpeak && (readByMe
                        ? <span className="muted small">已读</span>
                        : <button className="btn xs ghost" onClick={() => markRead(m)}>标记已读</button>)}
                    </div>
                    <div className="th-msg-b">{m.text}</div>
                    {(m.needDeliverDeptId || m.deadline || m.taskId) && (
                      <div className="th-msg-meta muted small">
                        {m.needDeliverDeptId && <>需交付方：{deptName(m.needDeliverDeptId, state.departments)}</>}
                        {m.deadline && <> · 截止：{fmtTime(m.deadline)}</>}
                        {m.taskId && <> · 关联任务：{state.tasks.find((t) => t.id === m.taskId)?.name ?? m.taskId}</>}
                        {sel.handoffId && <> · 关联交接：{h?.item}</>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {sel.archived ? (
              <div className="muted small th-resolved">该线程已归档（软删除）：保留历史与审计{canDelete ? '，可点「恢复线程」还原。' : '。'}</div>
            ) : sel.status === 'resolved' ? (
              <div className="muted small th-resolved">线程已闭环（交接完成回写后自动归档，审计已记录）。</div>
            ) : canSpeak ? (
              <div className="th-compose">
                <div className="th-tagrow">
                  {TAG_ORDER.map((t) => (
                    <button key={t} className={`th-tagbtn${tags.includes(t) ? ' on' : ''}`} onClick={() => toggleTag(t)}>{TAG_LABEL[t]}</button>
                  ))}
                </div>
                <div className="th-extra">
                    {tags.includes('needDeliver') && (
                      <select value={needDeliverDeptId} onChange={(e) => setNeedDeliverDeptId(e.target.value)}>
                        <option value="">需谁交付…</option>
                        {enabledDepts.map((d) => <option key={d.id} value={d.id}>{d.name}·{d.contact}</option>)}
                      </select>
                    )}
                    {tags.includes('deadline') && (
                      <input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
                    )}
                    <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                      <option value="">关联任务（可选）…</option>
                      {projectTasks.map((t) => <option key={t.id} value={t.id}>{t.name}·{t.owner}</option>)}
                    </select>
                  </div>
                <div className="th-input">
                  <textarea
                    rows={2}
                    placeholder={`以 ${person.name} 的身份发布对外接口协同…`}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                  <button className="btn primary" onClick={send}>发送</button>
                </div>
              </div>
            ) : (
              <div className="th-compose th-spectate">
                <div className="th-input">
                  <textarea rows={2} disabled placeholder="当前身份仅可查看，无法发言" value="" />
                  <button className="btn primary" disabled>发送</button>
                </div>
                <div className="muted small">当前身份仅可查看，无法发言（未被加入参与人）。</div>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
