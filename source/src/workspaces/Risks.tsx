import { useMemo, useState } from 'react';
import type { DerivedRisk, Handoff, RiskLevel } from '../types';
import { viewActor, useStore, withTaskUpdate, addApproval } from '../store';
import { buildRulingDraft, deptName, deriveAllRisks, fmtDuration, fmtTime, taskRelevant, threadBlockingSummary } from '../logic';
import { followupDigest, followupDigestText, handoffImpact, mergeRules, predictHandoffRisk, predictionSuggestedAction, recommendContact, rulesOf, schedulingSuggestions, selfHealSuggestions, type SchedAction, type SelfHeal } from '../ai';
import { AICard } from '../AICard';
import { WhatIfPanel } from '../WhatIfPanel';
import { Empty, Highlight, LevelBadge, matches } from '../ui';

const RULING_TYPE_OPTIONS = ['处理延期', '换接口人', '追加资源', '调整交付顺序'];

interface RulingForm {
  type: string; subject: string; reason: string; handoffId?: string; taskId?: string;
  stuck: string; waiting: string; item: string; duration: string; downstream: string[]; actions: string[];
}

export default function Risks({ search, initialFilter, notify }: { search: string; initialFilter: RiskLevel | null; notify: (m: string) => void }) {
  const { state, update, log, patchHandoff, addHandoff, addThreadMessage } = useStore();
  const view = state.settings.view;
  const globalView = view === 'pmo';
  const person = viewActor(state);
  const [filter, setFilter] = useState<RiskLevel | 'all'>(initialFilter ?? 'all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [assignee, setAssignee] = useState('');
  const [rulingTask, setRulingTask] = useState<string | null>(null);
  const [ruling, setRuling] = useState<RulingForm | null>(null);

  function incomingHandoffs(r: DerivedRisk) {
    return state.handoffs.filter((h) => h.projectId === r.task.projectId && h.receiveDeptId === r.task.departmentId && h.status !== 'done');
  }
  // 优先返回带线程阻塞摘要的在途交接（最贴合当前阻塞点），否则取第一条在途 incoming。
  function incomingHandoff(r: DerivedRisk) {
    const list = incomingHandoffs(r);
    return list.find((h) => threadBlockingSummary(state, h.id)) ?? list[0];
  }
  function openRuling(r: DerivedRisk) {
    const h = incomingHandoff(r);
    if (h) {
      const d = buildRulingDraft(state, h.id, { taskId: r.task.id, extraReason: r.reason });
      setRuling({
        type: d?.type ?? '处理延期',
        subject: d?.subject ?? `风险裁决：${r.task.name}`,
        reason: d?.reason ?? r.reason,
        handoffId: h.id,
        taskId: r.task.id,
        stuck: d?.stuckDept ?? deptName(r.task.departmentId, state.departments),
        waiting: d?.waitingDept ?? r.task.owner,
        item: d?.waitItem ?? h.item,
        duration: d?.durationText ?? fmtDuration(r.durationHours),
        downstream: d?.downstream ?? (r.downstreamDepts ?? []),
        actions: d?.suggestedActions ?? [],
      });
    } else {
      setRuling({
        type: '处理延期',
        subject: `风险裁决：${r.task.name}`,
        reason: r.reason,
        taskId: r.task.id,
        stuck: deptName(r.task.departmentId, state.departments),
        waiting: r.task.owner,
        item: r.task.blockedReason ?? '当前阻塞',
        duration: fmtDuration(r.durationHours),
        downstream: r.downstreamDepts ?? [],
        actions: ['明确阻塞解除时间', '补位人力或顺延 2 天', '超时升级管理层'],
      });
    }
    setRulingTask(r.task.id);
  }
  function submitRuling() {
    if (!ruling) return;
    const t = state.tasks.find((x) => x.id === ruling.taskId);
    update((s) => addApproval(s, {
      projectId: t?.projectId ?? (state.settings.activeProjectId !== 'all' ? state.settings.activeProjectId : (state.projects[0]?.id ?? '')),
      requester: person, taskId: ruling.taskId, riskId: ruling.taskId, handoffId: ruling.handoffId,
      type: ruling.type, subject: ruling.subject.trim() || '风险裁决', reason: ruling.reason.trim(),
    }));
    log('裁决', ruling.subject.trim() || '风险裁决', `生成跨部门裁决申请：${ruling.type}（卡在 ${ruling.stuck}${ruling.item ? '，等待「' + ruling.item + '」' : ''}）`, t?.projectId);
    notify('裁决申请已生成（默认管理层裁定），进入跨部门裁决');
    setRuling(null); setRulingTask(null);
  }

  const suppressed = (taskId: string) => {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return false;
    return state.risks.some((r) => r.taskId === taskId && r.status === 'resolved' && new Date(r.updatedAt) >= new Date(task.updatedAt));
  };

  const searching = search.trim().length > 0;
  const active = useMemo(
    () => deriveAllRisks(state).filter((r) => {
      if (suppressed(r.task.id)) return false;
      if (searching) return matches(search, r.task.name, r.task.owner, r.reason, r.task.blockedReason, deptName(r.task.departmentId, state.departments), r.waitDeliverDept);
      if (!globalView && !taskRelevant(r.task, view, state)) return false;
      if (state.settings.activeProjectId !== 'all' && r.task.projectId !== state.settings.activeProjectId) return false;
      if (filter !== 'all' && r.level !== filter) return false;
      return matches(search, r.task.name, r.task.owner, r.reason, r.task.blockedReason);
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, filter, search, globalView, view, searching],
  );
  const resolvedList = state.risks.filter((r) => r.status === 'resolved');

  function communicate(r: DerivedRisk, text: string) {
    if (!text.trim()) { notify('请输入沟通内容'); return; }
    update((s) => ({
      ...s,
      communications: [{ id: 'c' + Date.now(), taskId: r.task.id, riskId: r.task.id, channel: '沟通', text: text.trim(), createdAt: new Date().toISOString() }, ...s.communications],
    }));
    log('沟通', r.task.name, `就「${r.task.name}」风险发起沟通：${text.trim()}`, r.task.projectId);
    notify('沟通记录已就地生成');
    setMsg('');
  }
  function escalate(r: DerivedRisk) {
    const suggested = r.kind === 'blocked' ? '协调上游或改派人力，48h 内解除阻塞' : r.kind === 'waiting' ? '推动前置任务完成或调整排期' : '补测或增派人力追回进度';
    update((s) => addApproval(withTaskUpdate(s, r.task.id, person, {}, `升级处理：${r.reason}`, '升级'), {
      projectId: r.task.projectId, requester: person, taskId: r.task.id, riskId: r.task.id, type: '升级处理',
      subject: `升级：${r.task.name}`,
      reason: `超时 ${fmtDuration(r.durationHours)}；建议动作：${suggested}；接手角色：项目负责人/运维。`,
    }));
    log('升级', r.task.name, `升级风险「${r.task.name}」（${fmtDuration(r.durationHours)}），生成升级单`, r.task.projectId);
    notify('已生成升级单并进入跨部门裁决');
  }
  function assign(r: DerivedRisk, name: string) {
    if (!name) { notify('请选择接手人'); return; }
    update((s) => withTaskUpdate(s, r.task.id, person, { owner: name }, `指派接手人：${r.task.owner} → ${name}`, '风险'));
    log('风险', r.task.name, `指派接手人 ${name}`, r.task.projectId);
    notify(`已指派 ${name} 接手并记录历史`);
    setAssignee('');
  }
  function resolve(r: DerivedRisk) {
    update((s) => ({
      ...s,
      risks: [{ id: 'r' + Date.now(), taskId: r.task.id, level: 'green', reason: `已处理：${r.reason}`, startedAt: r.startedAt, status: 'resolved', updatedAt: new Date().toISOString() }, ...s.risks],
    }));
    log('风险', r.task.name, `风险「${r.task.name}」标记为已处理，移出活跃列表并保留记录`, r.task.projectId);
    notify('风险已解决，移出活跃列表并保留记录');
  }

  // ── AI 主动治理（人工确认后写回）──
  function copyText(text: string, okMsg: string) {
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => notify(okMsg), () => notify(text));
    else notify(text);
  }
  function threadForHandoff(hid: string) {
    return state.threads.find((t) => t.handoffId === hid && t.status === 'open' && !t.archived);
  }
  function adoptRc(h: Handoff, name: string) {
    patchHandoff(h.id, { contact: name });
    log('交接', h.item, `采纳 AI 推荐接口人：${h.contact} → ${name}`, h.projectId);
    notify(`已采纳推荐接口人「${name}」，回写交接并记录审计`);
  }
  function applyScheduling(h: Handoff, action: SchedAction) {
    if (action.kind === 'remind') {
      const th = threadForHandoff(h.id);
      if (th) {
        addThreadMessage(th.id, { sender: person, senderDeptId: view === 'pmo' ? undefined : view, text: `系统催办建议：${action.detail}`, tags: ['urgent'], reminderReadBy: [person] });
        log('线程', th.title, `应用 AI 排程建议·催办：${action.title}`, h.projectId);
        notify('已在线程内生成 AI 催办提醒（未读角标已联动）');
      } else {
        log('交接', h.item, `AI 排程建议·催办（该交接暂无线程）：${action.detail}`, h.projectId);
        notify('已记录催办建议（该交接暂无线程，可先建线程）');
      }
      return;
    }
    if (action.kind === 'extendDownstream') {
      update((s) => {
        let n = s;
        for (const id of action.targetTaskIds) {
          const t = s.tasks.find((x) => x.id === id);
          if (!t) continue;
          n = withTaskUpdate(n, id, person, { dueDate: new Date(Date.now() + 2 * 864e5).toISOString() }, `应用 AI 排程：顺延下游 2 天（${h.item}）`, '任务');
        }
        return n;
      });
      log('任务', h.item, `应用 AI 排程建议·顺延下游 ${action.targetTaskIds.length} 个任务`, h.projectId);
      notify('已顺延下游排期并写入审计');
      return;
    }
    if (action.kind === 'splitHandoff') {
      addHandoff({ projectId: h.projectId, deliverDeptId: h.deliverDeptId, receiveDeptId: h.receiveDeptId, item: `${h.item}·拆分`, contact: h.contact, status: 'pending', dueDate: new Date(Date.now() + 1 * 864e5).toISOString() });
      log('交接', h.item, '应用 AI 排程建议·拆分交接节点', h.projectId);
      notify('已新增拆分交接节点，看板已更新');
      return;
    }
    if (action.kind === 'reorder') {
      patchHandoff(h.id, { status: 'delivering', dueDate: new Date(Date.now() + 12 * 3600e3).toISOString() });
      log('交接', h.item, '应用 AI 排程建议·调整交付顺序（转交付中并收紧交付点）', h.projectId);
      notify('已调整交付顺序并收紧交付点');
      return;
    }
    if (action.kind === 'tuneReminder' && action.reminderHours) {
      update((s) => ({ ...s, settings: { ...s.settings, aiRules: mergeRules(rulesOf(s), { reminderHours: action.reminderHours }) } }));
      log('权重', 'AI 规则', `应用 AI 排程建议·预警提前量 → ${action.reminderHours}h（${h.item}）`, h.projectId);
      notify(`预警提前量已调整为 ${action.reminderHours}h，风险预测即时更新`);
    }
  }
  function applyHeal(sug: SelfHeal) {
    if (sug.type === 'recruitContact') {
      if (sug.draft) copyText(sug.draft, '补招/备份接口人需求卡已复制');
      else copyText(`【补招需求卡】补齐高权重技能缺口：${sug.title}；影响：${sug.impact}；建议纳入接口人画像候选解析。`, '补招需求卡已复制');
      return;
    }
    if (sug.type === 'escalateRuling' && sug.taskId) {
      const t = state.tasks.find((x) => x.id === sug.taskId);
      if (!t) return;
      update((s) => addApproval(s, { projectId: t.projectId, requester: person, taskId: t.id, riskId: t.id, type: '追加资源', subject: `自愈升级：${t.name}`, reason: `${sug.trigger}；建议追加资源 / 协调上游解除阻塞。` }));
      log('裁决', t.name, '应用 AI 自愈：升级裁决', t.projectId);
      notify('已生成升级裁决申请，进入跨部门裁决');
      return;
    }
    if (sug.type === 'reorderHandoff' && sug.handoffId) {
      const h = state.handoffs.find((x) => x.id === sug.handoffId);
      if (!h) return;
      patchHandoff(h.id, { status: 'delivering', dueDate: new Date(Date.now() + 12 * 3600e3).toISOString() });
      log('交接', h.item, '应用 AI 自愈·调整交付顺序', h.projectId);
      notify('已调整交付顺序并记录审计');
    }
  }
  function taskComms(taskId: string) {
    return state.communications.filter((c) => c.taskId === taskId).slice(0, 8);
  }

  return (
    <div className="stack">
      <div className="filterbar panel">
        <span className="dim small">活跃风险（任务自动推导）</span>
        {(['all', 'red', 'yellow'] as const).map((f) => (
          <button key={f} className={`btn sm ${filter === f ? 'primary' : 'ghost'}`} onClick={() => setFilter(f)}>
            {f === 'all' ? '全部' : f === 'red' ? '红' : '黄'}
          </button>
        ))}
        <span className="grow" />
        <span className="dim small">红 {active.filter((r) => r.level === 'red').length} · 黄 {active.filter((r) => r.level === 'yellow').length}</span>
      </div>

      {active.length === 0 ? (
        <div className="panel"><Empty text={globalView ? '当前没有活跃风险，系统会随任务与跨部门交接实时生成' : '本部门交接相关范围内暂无活跃风险'} /></div>
      ) : active.map((r) => {
        const open = openId === r.task.id;
        const comms = taskComms(r.task.id);
        return (
          <div key={r.task.id} id={`hit-risks-${r.task.id}`} className={`card task-card ${r.level}`}>
            <div className="row">
              <LevelBadge level={r.level} />
              <b className="grow"><Highlight text={r.task.name} query={search} /></b>
              <span className="dim small">{fmtDuration(r.durationHours)}</span>
              <button className="btn sm ghost" onClick={() => setOpenId(open ? null : r.task.id)}>{open ? '收起' : '处理'}</button>
            </div>
            <div className="t-meta">
              <span>卡在 <b>{deptName(r.stuckDept === '—' ? undefined : r.task.departmentId, state.departments)}</b></span>
              <span>责任人 <Highlight text={r.task.owner} query={search} /></span>
              <span>类型 {r.kind === 'blocked' ? '阻塞' : r.kind === 'waiting' ? '等待交付' : '进度滞后'}</span>
              <span>持续 {fmtDuration(r.durationHours)}</span>
            </div>
            <div className="risk-grid mt">
              <div><span className="muted">卡在哪个部门：</span>{deptName(r.task.departmentId, state.departments)}</div>
              <div><span className="muted">等哪个部门交付什么：</span>{r.waitDeliverDept ? <><Highlight text={`${r.waitDeliverDept} 交付 ${r.waitItem ?? ''}`} query={search} /></> : (r.kind === 'blocked' ? '本部门内部阻塞' : '—')}</div>
              <div><span className="muted">对接人：</span>{r.waitContact ? <Highlight text={r.waitContact} query={search} /> : r.task.owner}</div>
              <div><span className="muted">下游受影响部门：</span>{r.downstreamDepts && r.downstreamDepts.length ? r.downstreamDepts.join('、') : (r.downstream.length ? r.downstream.map((d) => deptName(d.departmentId, state.departments)).filter((x) => x !== '—').join('、') || '本部门内部' : '无')}</div>
              <div><span className="muted">持续时长：</span>{fmtDuration(r.durationHours)}（{fmtTime(r.startedAt)} 起）</div>
            </div>
            <div className="small dim mt"><span className="muted">风险说明：</span><Highlight text={r.reason} query={search} /></div>
            {r.downstream.length > 0 && (
              <div className="chips mt"><span className="dim small">下游受影响任务：</span>{r.downstream.map((d) => <span key={d.id} className="tag">{d.name}</span>)}</div>
            )}
            {(() => {
              const h = incomingHandoff(r);
              const s = h ? threadBlockingSummary(state, h.id) : null;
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
                <div className="drawer">
                  <div className="small muted mb">就地发起沟通（自动生成带时间话术）</div>
                  <textarea style={{ minHeight: 60 }} placeholder="输入沟通要点，系统会带上时间戳记录…" value={msg} onChange={(e) => setMsg(e.target.value)} />
                  <div className="btnrow mt">
                    <button className="btn sm" onClick={() => communicate(r, msg)}>记录沟通</button>
                    <button className="btn sm" onClick={() => escalate(r)}>升级处理（生成升级单）</button>
                    <button className="btn sm primary" onClick={() => openRuling(r)}>{rulingTask === r.task.id && ruling ? '收起裁决申请' : '生成裁决申请'}</button>
                  </div>

                  {rulingTask === r.task.id && ruling && (
                    <div className="ruling-drawer">
                      <div className="row mb"><b className="grow">跨部门裁决申请（自动带入，可编辑后提交）</b><span className="badge blue">默认裁定方：管理层/PMO</span><button className="btn sm ghost" onClick={() => { setRuling(null); setRulingTask(null); }}>取消</button></div>
                      <div className="risk-grid mb">
                        <div><span className="muted">卡在哪个部门：</span>{ruling.stuck}</div>
                        <div><span className="muted">等待交接物：</span>{ruling.item}{ruling.waiting ? `（${ruling.waiting} 等待）` : ''}</div>
                        <div><span className="muted">持续时长：</span>{ruling.duration}</div>
                        <div><span className="muted">下游受影响部门：</span>{ruling.downstream.length ? ruling.downstream.join('、') : '无下游'}</div>
                        {ruling.actions.length > 0 && <div className="ruling-actions"><span className="muted">建议动作：</span>{ruling.actions.map((x, i) => <span key={i} className="tag">{x}</span>)}</div>}
                      </div>
                      <div className="ho-form">
                        <select value={ruling.type} onChange={(e) => setRuling((f) => f ? { ...f, type: e.target.value } : f)}>
                          {RULING_TYPE_OPTIONS.map((tp) => <option key={tp} value={tp}>{tp}</option>)}
                        </select>
                        <input type="text" value={ruling.subject} onChange={(e) => setRuling((f) => f ? { ...f, subject: e.target.value } : f)} style={{ flex: 1, minWidth: 200 }} />
                      </div>
                      <textarea style={{ minHeight: 56, marginTop: 8 }} value={ruling.reason} onChange={(e) => setRuling((f) => f ? { ...f, reason: e.target.value } : f)} />
                      <div className="btnrow mt">
                        <button className="btn sm primary" onClick={submitRuling}>提交裁决申请（进入跨部门裁决）</button>
                        <span className="dim small">提交后计入裁决中心，计数与列表同源不受影响</span>
                      </div>
                    </div>
                  )}
                  {comms.length > 0 && (
                    <div className="timeline-list mt">
                      {comms.map((c) => (
                        <div key={c.id} className="tl-item">
                          <span className="tl-time">{fmtTime(c.createdAt)}</span>
                          <span className={`tl-badge ${c.channel === '升级' ? '升级' : '沟通'}`}>{c.channel}</span>
                          <span className="grow small">{c.text}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {(() => {
                    const h = incomingHandoff(r);
                    const pred = h ? predictHandoffRisk(state, h) : null;
                    const rec = h ? recommendContact(state, h) : null;
                    const sched = h ? schedulingSuggestions(state, h) : [];
                    const digest = h ? followupDigest(state, { handoffId: h.id }) : null;
                    const heals = selfHealSuggestions(state).filter((s) => s.taskId === r.task.id || (h && s.handoffId === h.id) || s.deptId === r.task.departmentId);
                    return (
                      <div className="ai-cards">
                        <div className="ai-block-h"><b>AI 主动治理 · 可解释</b><span className="muted small">以下写回均需人工确认，不静默改数据</span></div>
                        {pred && (
                          <AICard
                            title="交接风险预测"
                            subtitle="AI 可解释闭环"
                            level={pred.level}
                            score={pred.score}
                            reasons={pred.reasons}
                            impact={h ? handoffImpact(state, h) : deptName(r.task.departmentId, state.departments)}
                            action={predictionSuggestedAction(pred.level, rec && !rec.isCurrent ? rec.name : undefined)}
                            extras={rec && !rec.isCurrent ? (
                              <div className="ai-row"><span className="ai-k">推荐接口人</span>
                                <div className="ai-rec-list">
                                  <div><b style={{ color: 'var(--accent)' }}>{rec.name}</b></div>
                                  <div>{rec.reasons.map((x, i) => <span key={i} className="ai-chip">{x}</span>)}</div>
                                </div>
                              </div>
                            ) : undefined}
                            actions={h && rec && !rec.isCurrent ? [{ label: '采纳推荐接口人', variant: 'primary', onClick: () => adoptRc(h, rec.name) }] : undefined}
                            auditNote="采纳后：patchHandoff.contact + 交接审计（人工确认，不静默改数据）"
                          />
                        )}
                        {h && h.status !== 'done' && (
                          <WhatIfPanel h={h} canEdit={view === 'pmo' || h.deliverDeptId === view || h.receiveDeptId === view} notify={notify} />
                        )}
                        {h && sched.map((a, i) => (
                          <AICard
                            key={`sc-${i}`}
                            title={a.title}
                            subtitle="AI 排程建议"
                            reasons={[a.detail]}
                            impact={a.kind === 'extendDownstream' ? `顺延 ${a.targetTaskIds.length} 个下游任务 dueDate`
                              : a.kind === 'reorder' ? `收紧交接「${h.item}」dueDate 并转交付中`
                              : a.kind === 'tuneReminder' ? `settings.aiRules.reminderHours → ${a.reminderHours}h（影响后续所有预测）`
                              : a.kind === 'splitHandoff' ? '新增拆分交接节点'
                              : `催办 @${h.contact}`}
                            actions={[{ label: '应用排程建议', variant: 'primary', onClick: () => applyScheduling(h, a) }]}
                            auditNote="点击应用即人工确认，写回并记录审计（不静默改数据）"
                          />
                        ))}
                        {heals.map((s) => (
                          <AICard
                            key={s.id}
                            title={s.title}
                            subtitle="AI 自愈建议"
                            reasons={[`触发原因：${s.trigger}`]}
                            impact={`${s.impact} · 预计减少阻塞 ${s.expectedReduceHours}h`}
                            actions={[{ label: s.type === 'recruitContact' ? '生成补招卡草稿' : '应用（直接提交）', variant: 'primary', onClick: () => applyHeal(s) }]}
                            auditNote={s.type === 'recruitContact' ? '复制补招需求卡到剪贴板，不改动数据' : '应用后写入交接/裁决与审计（人工确认）'}
                          />
                        ))}
                        {digest && (
                          <AICard
                            title="催办 / 进展摘要"
                            subtitle="可复制"
                            reasons={digest.todos}
                            action={digest.statement}
                            extras={<div className="ai-row"><span className="ai-k">摘要</span><span className="ai-v">{digest.summary}</span></div>}
                            actions={[{ label: '复制催办文本', onClick: () => copyText(followupDigestText(digest), '催办/进展摘要已复制') }]}
                            auditNote="仅复制到剪贴板，不改动业务数据"
                          />
                        )}
                      </div>
                    );
                  })()}
                </div>
                <div className="btnrow">
                  <label className="ctl">指派接手人
                    <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                      <option value="">选择成员…</option>
                      {state.members.map((m) => <option key={m.id} value={m.name}>{m.name}（{m.role}）</option>)}
                    </select>
                  </label>
                  <button className="btn sm" style={{ marginTop: 18 }} onClick={() => assign(r, assignee)}>指派</button>
                  <span className="grow" />
                  <button className="btn sm primary" onClick={() => resolve(r)}>标记已解决</button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {resolvedList.length > 0 && (
        <div className="panel">
          <h3>已处理记录</h3>
          <div className="timeline-list mt">
            {resolvedList.map((r) => {
              const t = state.tasks.find((x) => x.id === r.taskId);
              return (
                <div key={r.id} className="tl-item">
                  <span className="tl-time">{fmtTime(r.updatedAt)}</span>
                  <span className="tl-badge">已处理</span>
                  <span className="grow small">{t?.name ?? r.taskId} · <span className="muted">{r.reason}</span></span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
