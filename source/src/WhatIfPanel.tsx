// AI 交接路径模拟器（What-if）UI：可解释卡片 + 并排动作 + 人工确认写回 + 审计。
// 结论/理由/影响/可应用按钮均呈现，写回一律经「确认」二次点击，不静默改数据。
import { useState } from 'react';
import type { Handoff } from './types';
import { addApproval, useStore, viewActor, withTaskUpdate } from './store';
import { fmtDuration, handoffWaitHours } from './logic';
import { aiLevelText, aiLevelToRisk, predictHandoffRisk } from './ai';
import type { SimKind, SimPlan } from './whatif';
import { simulateHandoff } from './whatif';
import { LevelBadge } from './ui';

const H = 3.6e6;
function addHoursIso(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * H).toISOString();
}

function deltaText(p: SimPlan): string {
  if (p.levelDelta === 'improve') return '↓ 降低';
  if (p.levelDelta === 'worse') return '↑ 升高';
  return '→ 持平';
}

function levelOfPlan(p: SimPlan): 'red' | 'yellow' | 'green' {
  return p.after.level;
}

export function WhatIfPanel({ h, canEdit, notify, onClose }: {
  h: Handoff;
  canEdit: boolean;
  notify: (m: string) => void;
  onClose?: () => void;
}) {
  const { state, update, log, patchHandoff, addHandoff, addThreadMessage } = useStore();
  const view = state.settings.view;
  const person = viewActor(state);
  const [pending, setPending] = useState<SimKind | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});

  const plans = simulateHandoff(state, h);
  const base = predictHandoffRisk(state, h);
  const wait = handoffWaitHours(h);

  function threadFor(hid: string) {
    return state.threads.find((t) => t.handoffId === hid && t.status === 'open' && !t.archived);
  }

  function applyDirect(p: SimPlan) {
    const ap = p.apply;
    if (ap.patchHandoff) patchHandoff(h.id, ap.patchHandoff);
    if (ap.createHandoff) addHandoff(ap.createHandoff);
    if (ap.sendThread) {
      const th = threadFor(h.id);
      if (th) addThreadMessage(th.id, { sender: person, senderDeptId: view === 'pmo' ? undefined : view, text: `AI 模拟推演·${p.title}：${p.summary}`, tags: ['urgent'], reminderReadBy: [person] });
    }
    if (ap.extendTaskIds && ap.extendTaskIds.length) {
      const ext = ap.extendHours ?? 48;
      update((s) => {
        let n = s;
        for (const id of ap.extendTaskIds!) {
          const t = s.tasks.find((x) => x.id === id);
          if (!t) continue;
          n = withTaskUpdate(n, id, person, { dueDate: addHoursIso(t.dueDate, ext) }, `AI 模拟推演·顺延下游 ${ext}h（${h.item}）`, '任务');
        }
        return n;
      });
    }
    log(
      ap.extendTaskIds && ap.extendTaskIds.length ? '任务' : '交接',
      h.item,
      `采纳 AI 模拟推演·直接应用「${p.title}」：阻塞 ${fmtDuration(wait)}→${fmtDuration(p.after.waitHours)}，等级 ${aiLevelText(predictHandoffRisk(state, h).level)}→${levelBadgeText(p)}，预期减少延误 ${p.savedHours}h。${p.impact.deptPairs.join('，')}`,
      h.projectId,
    );
    setDone((d) => ({ ...d, [p.kind]: '已直接应用并写入审计' }));
    setPending(null);
    notify(`已「${p.title}」并写入审计（未静默改数据，可继续撤销或再推演）`);
  }

  function applyDraft(p: SimPlan) {
    const dft = p.apply.draft;
    if (!dft) return;
    update((s) => addApproval(s, {
      projectId: h.projectId,
      requester: person,
      handoffId: h.id,
      taskId: dft.taskId,
      type: dft.type,
      subject: `【AI模拟推演】${dft.subject}`,
      reason: `${dft.reason}\n模拟预测：阻塞 ${fmtDuration(wait)} → ${fmtDuration(p.after.waitHours)}，风险等级 ${deltaArrow(p)}，预期减少延误 ${p.savedHours}h；受影响 ${p.impact.deptPairs.join('，')}。`,
    }));
    log('裁决', h.item, `采纳 AI 模拟推演·转为${dft.type}草稿：${dft.subject}`, h.projectId);
    setDone((d) => ({ ...d, [p.kind]: '已转为草稿，进入裁决/排程待确认' }));
    setPending(null);
    notify(`已生成「${dft.type}」草稿并写入审计，可在「跨部门裁决」确认`);
  }

  function confirm(p: SimPlan, mode: 'direct' | 'draft') {
    if (mode === 'direct') applyDirect(p);
    else applyDraft(p);
  }

  return (
    <div className="wif-panel">
      <div className="wif-head">
        <span className="ai-chip">AI 交接路径模拟推演</span>
        <b className="wif-item">{h.item}</b>
        <span className="wif-base">当前：<LevelBadge level={aiLevelToRisk(base.level)}>{aiLevelText(base.level)}</LevelBadge> · 在途/阻塞 {fmtDuration(wait)} · 预测得分 {base.score}</span>
        {onClose && <button className="btn sm ghost" onClick={onClose}>收起</button>}
      </div>

      {plans.length === 0 ? (
        <div className="muted wif-empty">该交接当前无需要推演的风险（已完成或未进入预警窗口）。</div>
      ) : (
        <div className="wif-grid">
          {plans.map((p) => (
            <div key={p.kind} className={`wif-plan ${levelOfPlan(p)} ${p.levelDelta}`}>
              <div className="wif-plan-h">
                <b>{p.title}</b>
                <span className={`wif-delta ${p.levelDelta}`}>{deltaText(p)}</span>
              </div>
              <div className="wif-summary">{p.summary}</div>

              <div className="wif-metrics">
                <div className="wif-metric">
                  <span className="wif-k">阻塞时长</span>
                  <span className="wif-v">{fmtDuration(p.before.waitHours)} → <b>{fmtDuration(p.after.waitHours)}</b></span>
                </div>
                <div className="wif-metric">
                  <span className="wif-k">风险等级</span>
                  <span className="wif-v"><LevelBadge level={p.before.level}>{aiLevelTextOf(p.before.level)}</LevelBadge> → <LevelBadge level={p.after.level}>{aiLevelTextOf(p.after.level)}</LevelBadge></span>
                </div>
                <div className="wif-metric">
                  <span className="wif-k">减少延误</span>
                  <span className="wif-v"><b className="wif-save">-{p.savedHours}h</b></span>
                </div>
              </div>

              <div className="wif-block">
                <span className="wif-k">影响范围</span>
                <div className="wif-impact">
                  <div className="wif-line"><em>部门对</em>{p.impact.deptPairs.join('；') || '—'}</div>
                  <div className="wif-line"><em>任务</em>{p.impact.tasks.length ? p.impact.tasks.join('、') : '无在途接收任务'}</div>
                  <div className="wif-line"><em>里程碑</em>{p.impact.milestones.join('、') || '—'}</div>
                </div>
              </div>

              <div className="wif-block">
                <span className="wif-k">理由</span>
                <ul className="wif-reasons">{p.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
              </div>

              {done[p.kind] ? (
                <div className="wif-applied">✓ {done[p.kind]}</div>
              ) : !canEdit ? (
                <div className="wif-lock">当前视角无该交接编辑权限，仅可查看推演（未参与部门不可写回）</div>
              ) : pending === p.kind ? (
                <div className="wif-confirm">
                  <span>确认应用此方案？将写回数据并记录审计（不静默改数据）。</span>
                  <div className="btnrow">
                    {p.canDirect && <button className="btn sm primary" onClick={() => confirm(p, 'direct')}>确认直接应用</button>}
                    <button className="btn sm" onClick={() => confirm(p, 'draft')}>确认转草稿</button>
                    <button className="btn sm ghost" onClick={() => setPending(null)}>取消</button>
                  </div>
                </div>
              ) : (
                <div className="wif-actions">
                  {p.canDirect && <button className="btn sm primary" onClick={() => setPending(p.kind)}>{p.directLabel}</button>}
                  <button className="btn sm" onClick={() => setPending(p.kind)}>{p.draftLabel}</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="wif-foot">所有推演结论为可解释卡片，人工确认后写回并自动追加审计；未确认不改动任何业务数据。</div>
    </div>
  );
}

// 用于审计文案：把「改善/持平/恶化」转成可读箭头描述
function deltaArrow(p: SimPlan): string {
  if (p.levelDelta === 'improve') return `${aiLevelTextOf(p.before.level)} → ${aiLevelTextOf(p.after.level)}（降低）`;
  if (p.levelDelta === 'worse') return `${aiLevelTextOf(p.before.level)} → ${aiLevelTextOf(p.after.level)}（升高）`;
  return `${aiLevelTextOf(p.before.level)}（持平）`;
}

function levelBadgeText(p: SimPlan): string {
  return aiLevelTextOf(p.after.level);
}

function aiLevelTextOf(level: 'red' | 'yellow' | 'green'): string {
  return level === 'red' ? '高风险' : level === 'yellow' ? '中风险' : '低风险';
}
