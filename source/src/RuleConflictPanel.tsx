// AI 规则冲突检测 UI：可解释卡片呈现冲突点 / 影响范围 / 两种合并方案；
// 选择合并 → 人工确认 → 写回 settings.aiRules 并审计（后续预测/推荐因统一读 rulesOf 即时生效）。
import { useState } from 'react';
import { useStore, viewActor } from './store';
import { rulesOf } from './ai';
import { CONFLICT_KIND_LABEL, applyMerge, detectRuleConflicts } from './ruleConflict';
import type { RuleConflict } from './ruleConflict';

export function RuleConflictPanel({ notify }: { notify: (m: string) => void }) {
  const { state, update, log } = useStore();
  const person = viewActor(state);
  const [pending, setPending] = useState<string | null>(null); // `${conflictId}:${index}`
  const [applied, setApplied] = useState<Record<string, string>>({});

  const conflicts = detectRuleConflicts(state);

  function commit(conflict: RuleConflict, idx: 0 | 1) {
    const cur = rulesOf(state);
    const { rules, audit } = applyMerge(cur, conflict, idx);
    update((s) => ({ ...s, settings: { ...s.settings, aiRules: rules } }));
    log('权重', 'AI 规则', `${audit}（${person}）`, state.settings.activeProjectId === 'all' ? undefined : state.settings.activeProjectId);
    setApplied((a) => ({ ...a, [conflict.id]: `已按「${conflict.merges[idx].label}」合并生效并写入审计` }));
    setPending(null);
    notify('规则冲突已合并，后续风险预测/推荐按新 aiRules 生效');
  }

  if (conflicts.length === 0) {
    return <div className="rc-empty muted small">复盘建议规则与现行 aiRules 无冲突。</div>;
  }

  return (
    <div className="rc">
      {conflicts.map((c) => {
        const doneNote = applied[c.id];
        return (
          <div key={c.id} className={`rc-card ${doneNote ? 'done' : ''}`}>
            <div className="rc-h">
              <span className="ai-chip">规则冲突 · {CONFLICT_KIND_LABEL[c.kind]}</span>
              <b>{c.ruleTitle}</b>
            </div>
            <div className="rc-point">{c.conflictPoint}</div>
            <div className="rc-vals">
              <span className="rc-cur">现行：{c.currentValue}</span>
              <span className="rc-arrow">→</span>
              <span className="rc-pro">复盘：{c.proposedValue}</span>
            </div>
            <div className="rc-impact"><em>影响范围</em>{c.impactScope}</div>
            {doneNote ? (
              <div className="rc-done">✓ {doneNote}</div>
            ) : (
              <div className="rc-merges">
                {c.merges.map((m, i) => {
                  const key = `${c.id}:${i}`;
                  return (
                    <div key={i} className="rc-merge">
                      <div className="rc-merge-h"><b>{m.label}</b></div>
                      <div className="rc-merge-d muted small">{m.desc}</div>
                      {pending === key ? (
                        <div className="rc-confirm">
                          <span>确认按该方案合并？将写回 aiRules 并记录审计。</span>
                          <div className="btnrow">
                            <button className="btn sm primary" onClick={() => commit(c, i as 0 | 1)}>确认合并</button>
                            <button className="btn sm ghost" onClick={() => setPending(null)}>取消</button>
                          </div>
                        </div>
                      ) : (
                        <button className="btn sm primary" onClick={() => setPending(key)}>选择此方案</button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <div className="rc-foot">合并需人工确认，写入 settings.aiRules 后即时影响风险预测等级与推荐理由（看板/线程/风险区可复核）。</div>
    </div>
  );
}
