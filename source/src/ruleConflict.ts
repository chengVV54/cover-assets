// AI 规则冲突检测——纯函数引擎，不依赖 React / store。
// 当「复盘建议规则」与「现有 settings.aiRules」口径冲突（阈值不一致 / 重复登记 / 重复加权）时，
// 产出：冲突点 + 影响范围 + 两种合并方案；选择合并后给出新 AIRules（UI 人工确认写回 + 审计），
// 因预测/推荐统一读 rulesOf(state)，合并后即时生效。
import type { AIRules, AppState } from './types';
import { deptName } from './logic';
import { retroRuleSuggestions, rulesOf, type RuleSuggestion } from './ai';

export interface MergeOption {
  label: string;
  desc: string;
  note: string;
  patch: Partial<AIRules>;
}
export interface RuleConflict {
  id: string;
  kind: 'reminder' | 'backup' | 'weight';
  ruleTitle: string;
  conflictPoint: string;
  currentValue: string;
  proposedValue: string;
  impactScope: string;
  merges: [MergeOption, MergeOption];
}

export function detectRuleConflicts(state: AppState, suggestions?: RuleSuggestion[]): RuleConflict[] {
  const cur = rulesOf(state);
  const sugg = suggestions ?? retroRuleSuggestions(state);
  const out: RuleConflict[] = [];

  for (const r of sugg) {
    if (r.kind === 'reminder' && r.reminderHours != null && r.reminderHours !== cur.reminderHours) {
      const now = cur.reminderHours;
      const hr = r.reminderHours;
      const mid = Math.min(now, hr);
      out.push({
        id: 'conflict-reminder', kind: 'reminder', ruleTitle: r.title,
        conflictPoint: `预警阈值口径冲突：现行 aiRules 为 ${now}h，复盘规则建议 ${hr}h，二者将触发不同的风险预测时机`,
        currentValue: `${now}h`, proposedValue: `${hr}h`,
        impactScope: r.impact || '所有在途交接的风险预测时机与等级、催办提醒',
        merges: [
          { label: '采用复盘新值（覆盖）', desc: `把 aiRules.reminderHours 从 ${now}h 调整为 ${hr}h，后续预测/提醒统一按新阈值`, note: `复盘合并：预警阈值 ${now}→${hr}h`, patch: { reminderHours: hr, notes: [...cur.notes, `复盘合并：预警阈值 ${now}→${hr}h`] } },
          { label: '折中取更早预警（保守）', desc: `取二者较小 ${mid}h（更早发现风险，不激进放宽），保留现值语义`, note: `复盘折中：预警阈值取 ${mid}h`, patch: { reminderHours: mid, notes: [...cur.notes, `复盘折中：预警阈值取 ${mid}h`] } },
        ],
      });
    }

    if (r.kind === 'backup') {
      const ids = r.deptIds ?? [];
      const dup = ids.filter((id) => cur.backupDepts.includes(id));
      const add = ids.filter((id) => !cur.backupDepts.includes(id));
      if (dup.length) {
        const nameOf = (id: string) => deptName(id, state.departments);
        out.push({
          id: 'conflict-backup', kind: 'backup', ruleTitle: r.title,
          conflictPoint: `备份口径冲突：${dup.map(nameOf).join('、')} 已登记在 aiRules.backupDepts，复盘规则再次要求登记（重复生效）`,
          currentValue: `已备份 ${cur.backupDepts.length} 个部门`, proposedValue: `建议备份 ${ids.length} 个（重复 ${dup.length}）`,
          impactScope: r.impact || '对应部门单点风险加权',
          merges: [
            { label: '去重仅补新登记', desc: add.length ? `只新增 ${add.map(nameOf).join('、')}，已登记部门保持不变` : '全部已登记，本次仅刷新说明、不重复添加', note: `去重登记备份：${add.map(nameOf).join('、') || '（无新增）'}`, patch: { backupDepts: [...new Set([...cur.backupDepts, ...add])], notes: [...cur.notes, `去重登记备份：${add.map(nameOf).join('、') || '（无新增）'}`] } },
            { label: '按复盘清单覆盖', desc: `以复盘建议 ${ids.map(nameOf).join('、')} 为准重设 backupDepts（可能移除历史额外项）`, note: `按复盘重设备份：${ids.map(nameOf).join('、')}`, patch: { backupDepts: [...ids], notes: [...cur.notes, `按复盘重设备份：${ids.map(nameOf).join('、')}`] } },
          ],
        });
      }
    }

    if (r.kind === 'weight') {
      const skills = r.skills ?? [];
      const dup = skills.filter((s) => cur.boostedSkills.includes(s));
      const add = skills.filter((s) => !cur.boostedSkills.includes(s));
      if (dup.length) {
        out.push({
          id: 'conflict-weight', kind: 'weight', ruleTitle: r.title,
          conflictPoint: `加权口径冲突：${dup.join('、')} 已在 aiRules.boostedSkills，复盘规则再次建议上调（重复加权）`,
          currentValue: `已加权 ${cur.boostedSkills.join('、') || '无'}`, proposedValue: `建议加权 ${skills.join('、')}`,
          impactScope: r.impact || '组队推荐与接口人推荐排序',
          merges: [
            { label: '去重仅补新技能', desc: add.length ? `只新增 ${add.join('、')}，已加权技能保持不变` : '全部已加权，本次仅刷新说明', note: `去重加权：${add.join('、') || '（无新增）'}`, patch: { boostedSkills: [...new Set([...cur.boostedSkills, ...add])], notes: [...cur.notes, `去重加权：${add.join('、') || '（无新增）'}`] } },
            { label: '按复盘清单覆盖', desc: `重设 boostedSkills 为 ${skills.join('、')}`, note: `按复盘重设加权：${skills.join('、')}`, patch: { boostedSkills: [...skills], notes: [...cur.notes, `按复盘重设加权：${skills.join('、')}`] }, },
          ],
        });
      }
    }
  }
  return out;
}

// 合并结果：产出新 AIRules + 审计文案（供 UI 写回 settings.aiRules + log）。
export function applyMerge(cur: AIRules, conflict: RuleConflict, optionIndex: 0 | 1): { rules: AIRules; audit: string } {
  const opt = conflict.merges[optionIndex];
  const rules: AIRules = {
    reminderHours: opt.patch.reminderHours ?? cur.reminderHours,
    boostedSkills: opt.patch.boostedSkills ?? cur.boostedSkills,
    backupDepts: opt.patch.backupDepts ?? cur.backupDepts,
    notes: opt.patch.notes ?? cur.notes,
    appliedAt: new Date().toISOString(),
  };
  const audit = `规则冲突合并·${conflict.kind}「${opt.label}」：${conflict.currentValue} → 合并生效（${opt.note}）`;
  return { rules, audit };
}

export const CONFLICT_KIND_LABEL: Record<RuleConflict['kind'], string> = {
  reminder: '预警阈值', backup: '备份接口人', weight: '技能加权',
};
