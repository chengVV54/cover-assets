import { useMemo, useState } from 'react';
import type { AIRules, AppState } from '../types';
import { useStore, viewActor } from '../store';
import { deriveAllRisks, fmtDuration, fmtTime, skillGaps } from '../logic';
import { findBackupForDept, retroRuleSuggestions, rulesOf, type RuleKind } from '../ai';
import { AICard } from '../AICard';
import { RuleConflictPanel } from '../RuleConflictPanel';
import { Empty, Highlight } from '../ui';

const TL_TYPES = ['任务', '风险', '沟通', '升级', '裁决', '权重', '系统'];

function avgBlockHours(s: AppState): number {
  const blocked = s.tasks.filter((t) => t.status === 'blocked' && t.blockedSince);
  if (!blocked.length) return 0;
  return blocked.reduce((sum, t) => sum + (Date.now() - new Date(t.blockedSince!).getTime()) / 3600e3, 0) / blocked.length;
}

export default function Retro({ search, notify, onBackTeam }: { search: string; notify: (m: string) => void; onBackTeam: () => void }) {
  const { state, update, log } = useStore();
  const person = viewActor(state);
  const [tlType, setTlType] = useState('all');
  const [report, setReport] = useState('');
  const [diff, setDiff] = useState<{ skill: string; from: number; to: number }[]>([]);

  // ── AI 复盘生成规则：应用后写入 settings.aiRules，即时回流风险预测 / 推荐 ──
  const rules = useMemo(() => retroRuleSuggestions(state), [state]);
  const [ruleApplied, setRuleApplied] = useState<Record<RuleKind, boolean>>({ reminder: false, backup: false, weight: false });
  const [appliedRules, setAppliedRules] = useState<RuleKind[]>([]);
  function mergeRules(patch: Partial<AIRules>): AIRules {
    const cur = rulesOf(state);
    return {
      reminderHours: patch.reminderHours ?? cur.reminderHours,
      boostedSkills: patch.boostedSkills ?? cur.boostedSkills,
      backupDepts: patch.backupDepts ?? cur.backupDepts,
      notes: patch.notes ?? cur.notes,
      appliedAt: new Date().toISOString(),
    };
  }
  function applyRule(rule: (typeof rules)[number]) {
    const cur = rulesOf(state);
    if (rule.kind === 'reminder') {
      update((s) => ({ ...s, settings: { ...s.settings, aiRules: mergeRules({ reminderHours: rule.reminderHours }) } }));
      log('权重', 'AI 规则', `应用规则·提醒阈值 ${cur.reminderHours}h → ${rule.reminderHours}h（${person}）`);
      notify(`规则已生效：风险预测预警阈值调整为 ${rule.reminderHours}h`);
    } else if (rule.kind === 'weight') {
      const skills = rule.skills ?? [];
      update((s) => ({
        ...s,
        weights: s.weights.map((w) => (skills.includes(w.skill) && w.weight < 1.5 ? { ...w, weight: 1.5, updatedAt: new Date().toISOString() } : w)),
        settings: { ...s.settings, aiRules: mergeRules({ boostedSkills: [...new Set([...cur.boostedSkills, ...skills])] }) },
      }));
      log('权重', 'AI 规则', `应用规则·加权稀缺技能 ${skills.join('、')} → 1.5（${person}）`);
      notify(`规则已生效：${skills.join('、')} 权重↑，组队与接口人推荐排序同步更新`);
    } else {
      const ids = rule.deptIds ?? [];
      const notes = ids.map((id) => { const d = state.departments.find((x) => x.id === id); return d ? `${d.name} → 备份 ${findBackupForDept(state, id) ?? '待补'}` : id; });
      update((s) => ({ ...s, settings: { ...s.settings, aiRules: mergeRules({ backupDepts: [...new Set([...cur.backupDepts, ...ids])], notes: [...cur.notes, ...notes] }) } }));
      log('部门', 'AI 规则', `应用规则·备份接口人 ${ids.map((id) => state.departments.find((x) => x.id === id)?.name ?? id).join('、')}（${person}）`);
      notify('规则已生效：单点部门风险加权下调，已登记备份接口人');
    }
    setAppliedRules((p) => (p.includes(rule.kind) ? p : [...p, rule.kind]));
    setRuleApplied((p) => ({ ...p, [rule.kind]: true }));
  }

  const risks = useMemo(() => deriveAllRisks(state), [state]);
  const gaps = useMemo(() => skillGaps(state), [state]);
  const red = risks.filter((r) => r.level === 'red').length;
  const yellow = risks.filter((r) => r.level === 'yellow').length;
  const blockedNow = state.tasks.filter((t) => t.status === 'blocked').length;
  const blockEvents = state.auditLogs.filter((l) => l.type === '任务' && l.summary.includes('阻塞')).length;
  const ap = state.approvals.filter((a) => a.status === 'approved').length;
  const rj = state.approvals.filter((a) => a.status === 'rejected').length;
  const passRate = ap + rj ? Math.round((ap / (ap + rj)) * 100) : 0;
  const avgBlock = avgBlockHours(state);

  function applyRetro() {
    const targets = ['测试', '运维'];
    const changed = state.weights
      .filter((w) => targets.includes(w.skill) && w.weight < 1.5)
      .map((w) => ({ skill: w.skill, from: w.weight, to: 1.5 }));
    update((s) => ({
      ...s,
      weights: s.weights.map((w) => (targets.includes(w.skill) && w.weight < 1.5 ? { ...w, weight: 1.5, updatedAt: new Date().toISOString() } : w)),
    }));
    setDiff(changed);
    if (changed.length) log('权重', '复盘反哺', `应用复盘建议：${changed.map((c) => `${c.skill} ${c.from.toFixed(2)}→${c.to.toFixed(2)}`).join('、')}（${person}）`);
    notify(changed.length ? `复盘建议已应用：${changed.map((c) => c.skill + '→1.5').join('、')}，组队推荐与缺口即时更新` : '相关技能权重已是 1.5，无需调整');
  }

  function genReport() {
    const md = [
      `# 项目复盘报告`,
      `生成时间：${fmtTime(new Date().toISOString())} · 视角：${person}`,
      ``,
      `## 一、风险概览`,
      `- 活跃风险：红 ${red} / 黄 ${yellow}；当前阻塞任务 ${blockedNow} 个；阻塞相关操作 ${blockEvents} 次；平均阻塞时长 ${fmtDuration(avgBlock)}。`,
      ...risks.slice(0, 12).map((r) => `  - [${r.level === 'red' ? '红' : '黄'}] ${r.task.name}（${r.task.owner}）：${r.reason}`),
      ``,
      `## 二、沟通与升级`,
      ...state.communications.slice(0, 10).map((c) => `- ${fmtTime(c.createdAt)} [${c.channel}] ${c.text}`),
      ``,
      `## 三、裁决情况`,
      `- 通过率 ${passRate}%（通过 ${ap} / 驳回 ${rj}）。`,
      ...state.approvals.slice(0, 10).map((a) => `  - [${a.status === 'approved' ? '通过' : a.status === 'rejected' ? '驳回' : '待审'}] ${a.subject}（${a.requester}）`),
      ``,
      `## 四、技能权重与缺口`,
      `- 当前权重：` + state.weights.map((w) => `${w.skill}=${w.weight.toFixed(2)}`).join('，'),
      `- 高权重缺口：` + (gaps.length ? gaps.map((g) => `${g.skill}(w${g.weight.toFixed(2)})`).join('、') : '无'),
      `- 反哺建议：测试/运维 由 1.0 提升至 1.5，已可「应用复盘建议」生效。`,
    ].join('\n');
    setReport(md);
    log('系统', '复盘报告', '生成 Markdown 复盘报告');
    notify('复盘报告已生成，可复制');
  }

  function copyReport() {
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(report).then(() => notify('报告已复制'), () => notify('复制失败，请手动选择'));
    else notify('当前环境不支持剪贴板');
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `collab-risk-export-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('当前视图已导出为 JSON 文件');
  }
  function copyJson() {
    const txt = JSON.stringify(state, null, 2);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(() => notify('JSON 已复制到剪贴板'), () => notify('复制失败'));
    else notify('当前环境不支持剪贴板');
  }

  const searching = search.trim().length > 0;
  const timeline = state.auditLogs
    .filter((l) => (searching ? true : tlType === 'all' || l.type === tlType))
    .filter((l) => !searching || matches(l.summary, search) || matches(l.entity, search) || matches(l.actor, search))
    .slice(0, 60);

  return (
    <div className="stack">
      <div className="statrow">
        <div className="stat"><div className="k">{blockEvents}</div><div className="l">阻塞相关操作</div></div>
        <div className="stat"><div className="k" style={{ color: 'var(--red)' }}>{red}</div><div className="l">红级风险</div></div>
        <div className="stat"><div className="k" style={{ color: 'var(--yellow)' }}>{yellow}</div><div className="l">黄级风险</div></div>
        <div className="stat"><div className="k">{fmtDuration(avgBlock)}</div><div className="l">平均阻塞时长</div></div>
        <div className="stat"><div className="k">{passRate}%</div><div className="l">裁决通过率</div></div>
        <div className="stat"><div className="k">{gaps.length}</div><div className="l">高权重技能缺口</div></div>
      </div>

      <div className="grid side">
        <div className="panel">
          <h3>复盘反哺 · 权重调整</h3>
          <p className="hint">应用建议后，测试/运维技能权重 1.0 → 1.5，即时影响「组队与能力画像」的推荐排序与缺口判定。</p>
          <div className="chips mb">
            {state.weights.map((w) => <span key={w.skill} className={`chip ${w.weight !== 1 ? 'green' : ''}`}>{w.skill} w{w.weight.toFixed(2)}</span>)}
          </div>
          <div className="btnrow">
            <button className="btn primary" onClick={applyRetro}>应用复盘建议</button>
            <button className="btn" onClick={genReport}>生成复盘报告</button>
            <button className="btn ghost" onClick={onBackTeam}>回组队区验证推荐 →</button>
          </div>
          {diff.length > 0 && (
            <div className="retro-diff mt">
              <b>本轮反哺前后对比</b>
              <div className="chips">
                {diff.map((d) => <span key={d.skill} className="chip boost">{d.skill}<em>{d.from.toFixed(2)} → {d.to.toFixed(2)}</em></span>)}
              </div>
              <div className="small dim mt">下一轮生成推荐理由时，上述技能将标注「复盘提升，优先采纳」，并在接口人画像中高亮「本轮按复盘权重优先」。</div>
              <button className="btn sm ghost mt" onClick={onBackTeam}>去接口人画像查看优先标注 →</button>
            </div>
          )}
          {report && (
            <div className="mt">
              <div className="rec-card">{report}</div>
              <button className="btn sm mt" onClick={copyReport}>复制报告</button>
            </div>
          )}
        </div>

        <div className="panel rules">
          <h3>规则说明</h3>
          <details open><summary>红 / 黄判定</summary><ul><li>阻塞超 24h → 红；阻塞未超 24h → 黄。</li><li>进行中进度低于预期 → 黄。</li><li>前置未完成「等待前置」→ 按等待时长：超 24h 红，否则黄。</li><li>其余 → 绿。</li></ul></details>
          <details><summary>升级与裁决</summary><ul><li>升级单包含：超时时长、建议动作、接手角色。</li><li>管理层/负责人裁定通过后联动更新任务（解除阻塞 / 调整排期）。</li><li>所有处理写入审计日志。</li></ul></details>
          <details><summary>权重反哺</summary><ul><li>初始权重均为 1.0；复盘后目标技能可升至 1.5。</li><li>权重越高，组队推荐排序越靠前，能力矩阵同步标注。</li></ul></details>
        </div>
      </div>

      <div className="panel">
        <div className="row mb">
          <h3 className="grow">AI 复盘生成规则</h3>
          <span className="muted small">基于高频阻塞部门对 / 单点缺失 / 平均等待自动推导 · 应用即生效并回流</span>
        </div>
        <div className="rule-list">
          {rules.length === 0 && <Empty text="当前无新的规则建议：阻塞分布均衡、无单点缺口、无稀缺高权重技能" />}
          {rules.map((r) => (
            <AICard
              key={r.id}
              title={r.title}
              subtitle="AI 复盘规则建议"
              reasons={[r.detail]}
              impact={r.impact}
              action={r.kind === 'reminder' ? `写入 settings.aiRules.reminderHours = ${r.reminderHours}h`
                : r.kind === 'weight' ? `上调权重至 1.5：${(r.skills ?? []).join('、')}，并写入 boostedSkills`
                : `登记备份部门：${(r.deptIds ?? []).map((id) => state.departments.find((x) => x.id === id)?.name ?? id).join('、')}，并写入 backupDepts`}
              actions={[{ label: ruleApplied[r.kind] ? '已生效' : '应用规则', variant: 'primary', disabled: ruleApplied[r.kind], onClick: () => applyRule(r) }]}
              auditNote="应用后写入 settings.aiRules / weights + 审计；风险预测分数与推荐理由即时变化（人工确认，不静默改数据）"
            />
          ))}
        </div>
        {appliedRules.length > 0 && (
          <div className="rule-active">
            <b>规则已生效</b>
            <span className="chips">
              {appliedRules.map((k) => (
                <span key={k} className="badge green">
                  {k === 'reminder' ? `预警提前量 ${rulesOf(state).reminderHours}h` : k === 'weight' ? `加权 ${rulesOf(state).boostedSkills.join('、') || '—'}` : `备份 ${rulesOf(state).backupDepts.length} 个部门`}
                </span>
              ))}
            </span>
            <span className="muted small">已即时影响风险预测等级与推荐理由（看板/线程/风险区可复核）</span>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="row mb">
          <h3 className="grow">AI 规则冲突检测</h3>
          <span className="muted small">复盘建议规则与现行 settings.aiRules 冲突时，提示冲突点 / 影响范围 / 两种合并方案，选择合并即写回并即时生效</span>
        </div>
        <RuleConflictPanel notify={notify} />
      </div>

      <div className="panel">
        <div className="row">
          <h3 className="grow">导出当前视图</h3>
          <button className="btn sm" onClick={exportJson}>导出 JSON 文件</button>
          <button className="btn sm ghost" onClick={copyJson}>复制 JSON 文本</button>
        </div>
        <p className="hint">导出包含项目/成员/任务/依赖/风险/裁决/沟通/权重/审计/设置全量当前状态，可离线留档。</p>
      </div>

      <div className="panel">
        <div className="row mb">
          <h3 className="grow">全局时间线</h3>
          <span className="dim small">时间倒序 · 可按类型筛选</span>
        </div>
        <div className="filterbar">
          <button className={`btn sm ${tlType === 'all' ? 'primary' : 'ghost'}`} onClick={() => setTlType('all')}>全部</button>
          {TL_TYPES.map((tp) => <button key={tp} className={`btn sm ${tlType === tp ? 'primary' : 'ghost'}`} onClick={() => setTlType(tp)}>{tp}</button>)}
        </div>
        <div className="timeline-list">
          {timeline.length === 0 && <Empty text="暂无记录" />}
          {timeline.map((l) => (
            <div key={l.id} id={`hit-retro-${l.id}`} className="tl-item">
              <span className="tl-time">{fmtTime(l.ts)}</span>
              <span className={`tl-badge ${l.type}`}>{l.type}</span>
              <span className="grow small"><Highlight text={`${l.entity}`} query={search} /> · <Highlight text={l.summary} query={search} /> <span className="muted">· {l.actor}</span></span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function matches(text: string, q: string) {
  return q.trim() ? text.toLowerCase().includes(q.trim().toLowerCase()) : true;
}
