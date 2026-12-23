// 组织级交接健康度与瓶颈图谱 UI：可解释卡片（评分/构成/瓶颈图谱/Top3）+ 一键生成治理规则草稿 / 补招卡草稿。
// 写回需人工确认，并追加审计；仅管理层（全局视角）可生成草稿，其余只读。
import { useState } from 'react';
import { addApproval, useStore, viewActor } from './store';
import { fmtDuration } from './logic';
import { rulesOf } from './ai';
import { LevelBadge } from './ui';
import { buildHealthDraft, gradeText, gradeTone, healthReport } from './healthMap';
import type { HealthRecommendation } from './healthMap';

export function HealthMapPanel({ notify }: { notify: (m: string) => void }) {
  const { state, update, log } = useStore();
  const view = state.settings.view;
  const canManage = view === 'pmo';
  const person = viewActor(state);
  const [pending, setPending] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});

  const rep = healthReport(state);
  const tone = gradeTone(rep.grade);

  function commit(rec: HealthRecommendation) {
    const draft = buildHealthDraft(state, rec);
    if (!draft) return;
    if (draft.kind === 'rule' && draft.ruleDraft) {
      update((s) => {
        const cur = rulesOf(s);
        return { ...s, settings: { ...s.settings, aiRules: { ...cur, notes: [...cur.notes, draft.ruleDraft!.note], appliedAt: new Date().toISOString() } } };
      });
      log('权重', 'AI 规则', draft.audit, state.settings.activeProjectId === 'all' ? undefined : state.settings.activeProjectId);
      setDone((d) => ({ ...d, [rec.id]: '已生成下一周期治理规则草稿（写入 aiRules.notes，未直接改活动阈值）' }));
      notify('已生成治理规则草稿并记录审计（可在规则区复核）');
    } else if (draft.kind === 'recruit' && draft.recruitDraft) {
      const rd = draft.recruitDraft;
      update((s) => addApproval(s, { projectId: rd.projectId, requester: person, type: rd.type, subject: `【健康度·补招卡】${rd.subject}`, reason: rd.reason }));
      log('裁决', rd.subject, draft.audit, rd.projectId);
      setDone((d) => ({ ...d, [rec.id]: '已生成补招卡草稿（进入跨部门裁决中心待核准）' }));
      notify('已生成补招卡草稿，进入「跨部门裁决」待核准');
    }
    setPending(null);
  }

  return (
    <div className="hm">
      <div className="hm-top">
        <div className={`hm-score tone-${tone}`}>
          <span className="hm-num">{rep.score}</span>
          <span className="hm-grade">{rep.grade} · {gradeText(rep.grade)}</span>
        </div>
        <div className="hm-sum">
          <div className="hm-summary">{rep.summary}</div>
          <div className="hm-chips">
            <span className="tag">在途 {rep.activeCount}</span>
            <span className="tag">超时 {rep.overdueCount}（{Math.round(rep.overdueRate * 100)}%）</span>
            <span className="tag">阻塞部门对 {rep.pairs.filter((p) => p.overdue > 0 || p.red > 0).length}</span>
            <span className="tag">单点部门 {rep.singlePoints.length}</span>
          </div>
        </div>
      </div>

      <div className="hm-factors">
        {rep.factors.map((f) => (
          <div key={f.label} className="hm-factor">
            <div className="hm-factor-h"><b>{f.label}</b><span className={f.penalty > 0 ? 'hm-pen' : 'hm-pen ok'}>{f.penalty > 0 ? `−${f.penalty}` : '无扣分'}</span></div>
            <div className="hm-factor-d muted small">{f.detail}</div>
          </div>
        ))}
      </div>

      <div className="hm-graph">
        <div className="hm-col">
          <div className="hm-col-h">高频阻塞部门对</div>
          {rep.pairs.filter((p) => p.overdue > 0 || p.red > 0).length === 0 && <div className="muted small hm-none">无显著阻塞部门对</div>}
          {rep.pairs.filter((p) => p.overdue > 0 || p.red > 0).slice(0, 5).map((p) => (
            <div key={`${p.projectId}|${p.deliverDeptId}|${p.receiveDeptId}`} className="hm-row">
              <b>{p.deliverDept}<span className="arrow">→</span>{p.receiveDept}</b>
              <span className="hm-metric">{p.overdue} 超时 / {p.open} 在途</span>
              <span className="hm-wait">{fmtDuration(p.avgWaitHours)}</span>
              {p.red > 0 && <LevelBadge level="red">红{p.red}</LevelBadge>}
            </div>
          ))}
        </div>

        <div className="hm-col">
          <div className="hm-col-h">单点瓶颈接口人</div>
          {rep.singlePoints.length === 0 && <div className="muted small hm-none">无单点瓶颈（均有备份或多接口人）</div>}
          {rep.singlePoints.slice(0, 5).map((s) => (
            <div key={s.deptId} className="hm-row">
              <b>{s.deptName} · {s.contact}</b>
              <span className="hm-metric">池 {s.poolSize} 人 / {s.activeCount} 在途</span>
              <span className="hm-wait">负载 {s.load}%</span>
              {s.backupCandidate
                ? <span className="tag">建议备份/补招：{s.backupCandidate}</span>
                : <span className="tag warn">建议补招备份接口人</span>}
            </div>
          ))}
        </div>

        <div className="hm-col">
          <div className="hm-col-h">最易超时交接物</div>
          {rep.timeoutItems.filter((t) => t.overdue > 0).length === 0 && <div className="muted small hm-none">无超时交接物</div>}
          {rep.timeoutItems.slice(0, 5).map((t) => (
            <div key={t.item} className="hm-row">
              <b>{t.item}</b>
              <span className="hm-metric">{t.overdue}/{t.total} 超时</span>
              <span className="hm-wait">{Math.round(t.overdueRate * 100)}%</span>
            </div>
          ))}
        </div>
      </div>

      <div className="hm-recs">
        <div className="hm-recs-h">Top3 改善建议</div>
        {rep.top3.map((rec) => (
          <div key={rec.id} className={`hm-rec kind-${rec.kind}`}>
            <div className="hm-rec-h">
              <span className={`ai-chip${rec.kind === 'recruit' ? ' recruit' : ''}`}>{rec.kind === 'recruit' ? '补招卡' : '治理规则'}</span>
              <b>{rec.title}</b>
            </div>
            <div className="hm-rec-why">{rec.why}</div>
            {rec.kind === 'rule' && rec.ruleReminderHours != null && (
              <div className="hm-rec-note muted small">草案：预警提前量 → {rec.ruleReminderHours}h（写入下一周期规则，不即刻改活动阈值）</div>
            )}
            {rec.kind === 'recruit' && rec.recruit && (
              <div className="hm-rec-note muted small">补招/备份：{rec.recruit.deptName}{rec.recruit.skills.length ? ` · ${rec.recruit.skills.join('、')}` : ''}{rec.recruit.suggestedBackup ? ` · 内部可配 ${rec.recruit.suggestedBackup}` : ''}</div>
            )}
            {done[rec.id] ? (
              <div className="hm-rec-done">✓ {done[rec.id]}</div>
            ) : !canManage ? (
              <div className="hm-rec-lock">仅管理层（全局视角）可生成草稿，其余只读</div>
            ) : pending === rec.id ? (
              <div className="hm-rec-confirm">
                <span>确认生成该草稿？将写入并记录审计（不静默改数据）。</span>
                <div className="btnrow">
                  <button className="btn sm primary" onClick={() => commit(rec)}>确认生成</button>
                  <button className="btn sm ghost" onClick={() => setPending(null)}>取消</button>
                </div>
              </div>
            ) : (
              <div className="hm-rec-actions">
                <button className="btn sm primary" onClick={() => setPending(rec.id)}>
                  {rec.kind === 'recruit' ? '一键生成补招卡草稿' : '一键生成治理规则草稿'}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="hm-foot">结论均由数据派生 + 现行 aiRules，可逐项复核；草稿需人工确认并写入审计。</div>
    </div>
  );
}
