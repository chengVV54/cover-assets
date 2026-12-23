// 多部门资源分配推演 UI：可解释对比卡片 + 各方延误/影响/代价 + 人工确认回写排期/接口人 + 审计。
// 管理层或相关参与部门方可「选择并应用」；未确认不改动数据，普通成员仅可查看。
import { useMemo, useState } from 'react';
import { addApproval, useStore, viewActor } from './store';
import { fmtDuration } from './logic';
import { LevelBadge } from './ui';
import type { AllocationPlan } from './resourceSim';
import { allocationReport } from './resourceSim';

function delayText(d: number): string {
  if (d < 0) return `▼ ${Math.abs(d)}h`;
  if (d > 0) return `▲ ${d}h`;
  return '持平';
}
function levelText(l: 'red' | 'yellow' | 'green'): string {
  return l === 'red' ? '高' : l === 'yellow' ? '中' : '低';
}

export function ResourceAllocPanel() {
  const { state, patchHandoff, log, update } = useStore();
  const view = state.settings.view;
  const globalView = view === 'pmo';
  const person = viewActor(state);
  const [pending, setPending] = useState<string | null>(null); // `${gid}|${kind}|${mode}`
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');

  const report = useMemo(() => allocationReport(state), [state]);

  function groupEditable(handoffIds: string[]): boolean {
    if (globalView) return true;
    return handoffIds.every((id) => {
      const h = state.handoffs.find((x) => x.id === id);
      return !!h && (h.deliverDeptId === view || h.receiveDeptId === view);
    });
  }

  function applyPlan(gid: string, groupHandoffIds: string[], plan: AllocationPlan) {
    if (!groupEditable(groupHandoffIds)) return;
    for (const a of plan.actions) patchHandoff(a.handoffId, a.patch);
    const summary =
      `采纳 AI 资源分配·「${plan.title}」：涉及 ${plan.rows.length} 条交接，` +
      `预计阻塞减少 ${plan.blockedReduction}h、净延误 ${plan.netDelayDelta >= 0 ? '+' : ''}${plan.netDelayDelta}h、` +
      `改善 ${plan.improvedCount}/顺延 ${plan.slippedCount}（最大顺延 ${plan.maxSlip}h）。${plan.actions.map((a) => a.note).join('；')}`;
    log('交接', `资源分配·${gid}`, summary, plan.rows[0] ? state.handoffs.find((h) => h.id === plan.rows[0].handoffId)?.projectId : undefined);
    setApplied((m) => ({ ...m, [`${gid}:${plan.kind}`]: `已应用「${plan.title}」并写入审计（${plan.actions.length} 项排期/接口人变更）` }));
    setPending(null);
    setMsg(`已按「${plan.title}」回写 ${plan.actions.length} 项排期/接口人并记录审计，可继续撤销或再推演。`);
  }

  function draftPlan(gid: string, plan: AllocationPlan) {
    const projectId = state.handoffs.find((h) => h.id === plan.rows[0]?.handoffId)?.projectId ?? '';
    update((s) => addApproval(s, {
      projectId,
      requester: person,
      type: plan.draft.type,
      subject: `【AI资源分配】${plan.draft.subject}`,
      reason: plan.draft.reason,
    }));
    log('裁决', `资源分配·${gid}`, `采纳 AI 资源分配·转为${plan.draft.type}草稿：${plan.draft.subject}`, projectId);
    setApplied((m) => ({ ...m, [`${gid}:${plan.kind}`]: '已生成批量裁决草稿，待确认（不改动交接）' }));
    setPending(null);
    setMsg('已生成裁决草稿并写入审计，可在「跨部门裁决」确认后生效。');
  }

  return (
    <div className="rap">
      {msg && <div className="rap-msg">✓ {msg}</div>}
      {report.length === 0 ? (
        <div className="muted rap-empty">当前没有多条交接争抢同一接口人或同一接收窗口的情况。</div>
      ) : (
        report.map(({ group, plans }) => {
          const editable = groupEditable(group.handoffIds);
          return (
            <div key={group.id} className="rap-group">
              <div className="rap-ghead">
                <span className="ai-chip">{group.kind === 'contact' ? '接口人争抢' : '接收窗口争抢'}</span>
                <b>{group.resourceLabel}</b>
                <span className="rap-tag">
                  {group.handoffIds.map((id) => {
                    const h = state.handoffs.find((x) => x.id === id);
                    return h ? <span key={id} className="tag">{h.item}</span> : null;
                  })}
                </span>
                {!editable && <span className="rap-lock">当前视角非该组参与方/管理层，仅可查看推演</span>}
              </div>

              <div className="rap-plans">
                {plans.map((plan) => {
                  const key = `${group.id}:${plan.kind}`;
                  const pend = `${group.id}|${plan.kind}`;
                  return (
                    <div key={plan.kind} className={`rap-plan ${plan.recommended ? 'rec' : ''}`}>
                      <div className="rap-ph">
                        <b>{plan.title}</b>
                        {plan.recommended && <span className="rap-badge">AI 推荐</span>}
                      </div>
                      <div className="rap-sum">{plan.summary}</div>

                      <div className="rap-stats">
                        <div className="rap-stat good"><em>预计阻塞减少</em><b>−{plan.blockedReduction}h</b></div>
                        <div className={`rap-stat ${plan.netDelayDelta <= 0 ? 'good' : 'bad'}`}><em>净延误</em><b>{plan.netDelayDelta >= 0 ? '+' : ''}{plan.netDelayDelta}h</b></div>
                        <div className="rap-stat"><em>最大顺延</em><b>{plan.maxSlip}h</b></div>
                        <div className="rap-stat"><em>改善/顺延</em><b>{plan.improvedCount}/{plan.slippedCount}</b></div>
                      </div>

                      <div className="rap-table">
                        <div className="rap-tr rap-th">
                          <span>交付方 / 接收方</span><span>接口人</span><span>等待变化</span><span>等级</span><span>影响任务</span>
                        </div>
                        {plan.rows.map((r) => (
                          <div key={r.handoffId} className={`rap-tr role-${r.role}`}>
                            <span className="rap-party">
                              <b>{r.deliverDept}<span className="arrow">→</span>{r.receiveDept}</b>
                              <em>{r.item}</em>
                            </span>
                            <span className="rap-contact">{r.contactFrom !== r.contactTo ? `${r.contactFrom}→${r.contactTo}` : r.contactFrom}</span>
                            <span className={`rap-delay ${r.delayDelta < 0 ? 'down' : r.delayDelta > 0 ? 'up' : ''}`}>
                              {fmtDuration(r.beforeWait)}→{fmtDuration(r.afterWait)} {delayText(r.delayDelta)}
                            </span>
                            <span className="rap-lv"><LevelBadge level={r.beforeLevel}>{levelText(r.beforeLevel)}</LevelBadge>→<LevelBadge level={r.afterLevel}>{levelText(r.afterLevel)}</LevelBadge></span>
                            <span className="rap-imp">{r.affectedTasks.length ? `${r.affectedTasks.length} 项` : '—'}</span>
                          </div>
                        ))}
                      </div>

                      <div className="rap-reasons">
                        <em>分配依据</em>
                        <ul>{plan.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>
                      </div>
                      <div className="rap-risk"><em>代价/风险</em>{plan.riskNote}</div>

                      {applied[key] ? (
                        <div className="rap-done">✓ {applied[key]}</div>
                      ) : !editable ? (
                        <div className="rap-noperm">无写回权限（未参与部门不可应用）</div>
                      ) : pending === pend ? (
                        <div className="rap-confirm">
                          <span>确认应用「{plan.title}」？将回写 {plan.actions.length} 条交接的排期/接口人并记录审计（不静默改数据）。</span>
                          <div className="btnrow">
                            <button className="btn sm primary" onClick={() => applyPlan(group.id, group.handoffIds, plan)}>确认并应用</button>
                            <button className="btn sm" onClick={() => { setPending(null); draftPlan(group.id, plan); }}>仅存为裁决草稿</button>
                            <button className="btn sm ghost" onClick={() => setPending(null)}>取消</button>
                          </div>
                        </div>
                      ) : (
                        <div className="rap-actions">
                          <button className="btn sm primary" onClick={() => setPending(pend)}>选择此方案</button>
                          <button className="btn sm ghost" onClick={() => draftPlan(group.id, plan)}>转为裁决草稿</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
      <div className="rap-foot">所有分配结论为可解释卡片，人工确认后回写排期/接口人并自动追加审计；未确认不改动任何业务数据。</div>
    </div>
  );
}
