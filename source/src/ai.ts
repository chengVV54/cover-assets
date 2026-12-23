// AI 主动治理「可解释闭环」引擎（纯函数，不写库、不依赖 React）。
// 一切结论 = 数据派生 + 生效规则（settings.aiRules），每条都带 reasons，供卡片展示「结论 + 理由 + 影响 + 可应用」。
// 写回动作（采纳/应用）一律在 UI 层经人工确认后用 store 既有动作完成，本模块只负责“算”和“给理由”。
import type { AIRules, AppState, Handoff, Member, RiskLevel } from './types';
import { DEFAULT_AI_RULES } from './seed';
import {
  deptContactPool, deptName, deptPairStats, downstreamTasks, fmtDuration, fmtTime,
  handoffDownstreamDepts, handoffWaitHours, hoursSince,
} from './logic';

export type AILevel = 'high' | 'medium' | 'low';

export function rulesOf(state: AppState): AIRules {
  return state.settings.aiRules ?? DEFAULT_AI_RULES;
}

// 合并规则补丁：只覆盖显式传入的字段，其它保留。返回新对象（不原地修改）。
export function mergeRules(cur: AIRules, patch: Partial<AIRules>): AIRules {
  return {
    reminderHours: patch.reminderHours ?? cur.reminderHours,
    boostedSkills: patch.boostedSkills ?? cur.boostedSkills,
    backupDepts: patch.backupDepts ?? cur.backupDepts,
    notes: patch.notes ?? cur.notes,
    appliedAt: new Date().toISOString(),
  };
}

export function aiLevelToRisk(level: AILevel): RiskLevel {
  return level === 'high' ? 'red' : level === 'medium' ? 'yellow' : 'green';
}

export function aiLevelText(level: AILevel): string {
  return level === 'high' ? '高风险' : level === 'medium' ? '中风险' : '低风险';
}

// 交接物 → 期望交付技能，用于接口人技能匹配。
const ITEM_SKILLS: Record<string, string[]> = {
  需求文档: ['需求', '项目管理'],
  提测包: ['后端', '前端', '测试'],
  测试报告: ['测试', '自动化'],
  环境窗口: ['运维', '数据库'],
};
export function itemSkills(item: string): string[] {
  return ITEM_SKILLS[item] ?? [];
}

function remainingHours(h: Handoff): number {
  return (new Date(h.dueDate).getTime() - Date.now()) / 3600e3;
}

// ── 1. 交接风险预测 ──
export interface HandoffPrediction {
  level: AILevel;
  score: number;
  reasons: string[];
}

export function predictHandoffRisk(state: AppState, h: Handoff): HandoffPrediction {
  const r = rulesOf(state);
  if (h.status === 'done') return { level: 'low', score: 0, reasons: ['已交付完成，无在途风险'] };
  let score = 0;
  const reasons: string[] = [];

  const dd = state.departments.find((d) => d.id === h.deliverDeptId);
  const pool = dd ? deptContactPool(state, dd) : new Set<string>();
  const backed = !!dd && r.backupDepts.includes(dd.id);
  if (pool.size <= 1 && !backed) {
    score += 2;
    reasons.push(`交付方「${dd?.name ?? '—'}」可交接接口人仅 ${pool.size} 人，存在单点依赖（无备份）`);
  } else if (pool.size <= 1 && backed) {
    reasons.push(`「${dd?.name}」已按生效规则设备份接口人，单点风险缓解`);
  }

  const overdue = handoffWaitHours(h);
  if (overdue > 0) {
    score += overdue >= r.reminderHours ? 3 : 1.5;
    reasons.push(`已超时 ${fmtDuration(overdue)}（预警阈值 ${r.reminderHours}h）`);
  } else {
    const rem = remainingHours(h);
    if (rem > 0 && rem <= r.reminderHours) {
      score += 1.5;
      reasons.push(`距交付仅 ${fmtDuration(rem)}，已进入 ${r.reminderHours}h 预警窗口`);
    } else {
      reasons.push(`交付尚未超时，剩余约 ${fmtDuration(Math.max(0, rem))}`);
    }
  }

  const pair = deptPairStats(state).find(
    (g) => g.projectId === h.projectId && g.deliverDeptId === h.deliverDeptId && g.receiveDeptId === h.receiveDeptId,
  );
  if (pair) {
    if (pair.overdue >= 2) {
      score += 1;
      reasons.push(`该部门对近期超时 ${pair.overdue} 单、平均等待 ${fmtDuration(pair.avgWaitHours)}（历史响应偏差）`);
    } else if (pair.avgWaitHours > r.reminderHours) {
      score += 0.5;
      reasons.push(`部门对平均等待偏高（${fmtDuration(pair.avgWaitHours)}）`);
    }
  }

  const down = handoffDownstreamDepts(state, h);
  if (down.length) {
    score += 0.5;
    reasons.push(`下游 ${down.join('、')} 受该交接牵制，延迟将放大`);
  }

  const need = itemSkills(h.item);
  const cm = state.members.find((m) => m.name === h.contact);
  if (cm && need.length) {
    const cover = need.filter((s) => cm.skills.includes(s));
    if (cover.length < need.length) {
      score += 0.5;
      reasons.push(`当前接口人 ${cm.name} 仅覆盖 ${cover.length}/${need.length} 项交付技能（${need.join('、')}）`);
    } else {
      reasons.push(`当前接口人 ${cm.name} 技能匹配 ${need.join('、')}`);
    }
  }

  const level: AILevel = score >= 4 ? 'high' : score >= 2 ? 'medium' : 'low';
  return { level, score: Math.round(score * 10) / 10, reasons };
}

// ── 1. 推荐接口人 ──
export interface ContactRec {
  name: string;
  deptName: string;
  load: number;
  openCount: number;
  matched: string[];
  reasons: string[];
  isCurrent: boolean;
}

export function recommendContact(state: AppState, h: Handoff): ContactRec | null {
  if (h.status === 'done') return null;
  const dd = state.departments.find((d) => d.id === h.deliverDeptId);
  if (!dd) return null;
  const need = itemSkills(h.item);
  const openCounts = new Map<string, number>();
  for (const x of state.handoffs) if (x.status !== 'done' && x.contact) openCounts.set(x.contact, (openCounts.get(x.contact) ?? 0) + 1);
  const pool = deptContactPool(state, dd);
  const cand = state.members.filter((m) => m.dept === dd.name || pool.has(m.name));
  let best: { m: Member; s: number } | null = null;
  for (const m of cand) {
    const matched = need.filter((s) => m.skills.includes(s));
    let s = matched.length * 2;
    s += (100 - m.load) / 50;
    s -= (openCounts.get(m.name) ?? 0) * 0.6;
    if (m.name !== h.contact) s += 0.4; // 偏好分散单点
    if (!best || s > best.s) best = { m, s };
  }
  if (!best) return null;
  const matched = need.filter((s) => best!.m.skills.includes(s));
  const reasons: string[] = [];
  if (pool.size <= 1) reasons.push(`本部门可交接仅 ${pool.size} 人（单点）→ 引入备份以分散交接压力`);
  reasons.push(matched.length ? `技能匹配：${matched.join('、')}（命中 ${matched.length}/${need.length}）` : '交付技能未直接命中，需结合培训');
  reasons.push(`历史响应：在途 ${openCounts.get(best.m.name) ?? 0} 单、当前负载 ${best.m.load}%`);
  if (best.m.name !== h.contact) reasons.push(`非当前接口人（${h.contact}），可避免单点阻塞`);
  return {
    name: best.m.name,
    deptName: dd.name,
    load: best.m.load,
    openCount: openCounts.get(best.m.name) ?? 0,
    matched,
    reasons,
    isCurrent: best.m.name === h.contact,
  };
}

// ── 2. 主动排程建议 ──
export type SchedKind = 'remind' | 'extendDownstream' | 'splitHandoff' | 'reorder' | 'tuneReminder';
export interface SchedAction {
  kind: SchedKind;
  title: string;
  detail: string;
  targetTaskIds: string[]; // 可应用时受影响任务
  reminderHours?: number; // 仅 tuneReminder
}

export function schedulingSuggestions(state: AppState, h: Handoff): SchedAction[] {
  if (h.status === 'done') return [];
  const r = rulesOf(state);
  const out: SchedAction[] = [];
  const overdue = handoffWaitHours(h);
  const rem = remainingHours(h);
  const recvTasks = state.tasks.filter((t) => t.projectId === h.projectId && t.departmentId === h.receiveDeptId && t.status !== 'done');
  const downstreamTasksArr = [...new Set(recvTasks.flatMap((t) => downstreamTasks(t.id, state.tasks, state.dependencies)))];

  if (overdue <= 0 && rem > 0 && rem <= r.reminderHours) {
    out.push({ kind: 'remind', title: `提前催办（剩余 ${fmtDuration(rem)}）`, detail: `「${h.item}」将在 ${fmtTime(h.dueDate)} 到期，进入 ${r.reminderHours}h 预警窗口，建议立即 @${h.contact} 约定交付点。`, targetTaskIds: recvTasks.map((t) => t.id) });
  }
  if (overdue > 0 && downstreamTasksArr.length) {
    out.push({ kind: 'extendDownstream', title: '顺延下游排期', detail: `「${h.item}」已超时 ${fmtDuration(overdue)}，下游 ${downstreamTasksArr.map((t) => `「${t.name}」`).join('、')} 建议整体顺延，避免空等与误报红。`, targetTaskIds: downstreamTasksArr.map((t) => t.id) });
  }
  if (recvTasks.length >= 2) {
    out.push({ kind: 'splitHandoff', title: '拆分交接节点', detail: `接收方有 ${recvTasks.length} 个任务等待同一交接「${h.item}」，建议拆为多批交付，先解阻塞主链。`, targetTaskIds: recvTasks.map((t) => t.id) });
  }
  if (overdue >= r.reminderHours && h.status === 'pending') {
    out.push({ kind: 'reorder', title: '调整交付顺序', detail: `「${h.item}」长时间待交付，建议优先排入 ${deptName(h.deliverDeptId, state.departments)} 交付队列首位（转为交付中并收紧交付点，更新交接 dueDate）。`, targetTaskIds: recvTasks.map((t) => t.id) });
  }
  if (overdue >= r.reminderHours && r.reminderHours < 72) {
    const nr = Math.min(72, Math.max(12, Math.round(overdue + 12)));
    if (nr !== r.reminderHours) {
      out.push({ kind: 'tuneReminder', title: `将预警提前量调整为 ${nr}h`, detail: `「${h.item}」已超时 ${fmtDuration(overdue)}，当前预警 ${r.reminderHours}h 触发偏晚；提升预警阈值，使同类交接更早在风险预测中反映（写入 settings.aiRules）。`, targetTaskIds: [], reminderHours: nr });
    }
  }
  return out;
}

// ── 3. 自愈建议 ──
export type HealType = 'recruitContact' | 'escalateRuling' | 'reorderHandoff';
export interface SelfHeal {
  id: string;
  type: HealType;
  title: string;
  trigger: string;
  impact: string;
  expectedReduceHours: number;
  handoffId?: string;
  taskId?: string;
  deptId?: string;
  contact?: string;
  draft?: string;
}

export function selfHealSuggestions(state: AppState): SelfHeal[] {
  const r = rulesOf(state);
  const out: SelfHeal[] = [];
  let n = 0;

  for (const d of state.departments) {
    if (!d.enabled || r.backupDepts.includes(d.id)) continue;
    const pool = deptContactPool(state, d);
    if (pool.size > 1) continue;
    const active = state.handoffs.find((h) => (h.deliverDeptId === d.id || h.receiveDeptId === d.id) && h.status !== 'done');
    if (!active) continue;
    const overdue = handoffWaitHours(active);
    const draft = [
      '【补招/备份接口人需求卡】',
      `部门：${d.name}（当前接口人 ${d.contact}）`,
      `触发：可交接仅 ${pool.size} 人，在途交接「${active.item}」${overdue > 0 ? `已超时 ${fmtDuration(overdue)}` : '待交付'}`,
      `影响：${deptName(active.receiveDeptId, state.departments)} 及其下游`,
      '要求：熟悉本部门交付物，具备跨部门沟通与排期能力，作为备份分担单点。',
    ].join('\n');
    out.push({ id: `sh${n++}`, type: 'recruitContact', title: `为「${d.name}」补招/备份接口人`, trigger: `可交接仅 ${pool.size} 人，「${active.item}」${overdue > 0 ? `超时 ${fmtDuration(overdue)}` : '待交付'}`, impact: `${deptName(active.receiveDeptId, state.departments)} 及下游`, expectedReduceHours: Math.max(12, Math.round(overdue)), deptId: d.id, handoffId: active.id, draft });
  }

  for (const t of state.tasks) {
    if (t.status === 'blocked' && t.blockedSince && hoursSince(t.blockedSince) >= r.reminderHours) {
      out.push({ id: `sh${n++}`, type: 'escalateRuling', title: `升级裁决：${t.name}`, trigger: `阻塞已 ${fmtDuration(hoursSince(t.blockedSince))}，超 ${r.reminderHours}h 阈值`, impact: `下游 ${downstreamTasks(t.id, state.tasks, state.dependencies).length} 个任务`, expectedReduceHours: 24, taskId: t.id });
    }
  }

  for (const h of state.handoffs) {
    if (h.status !== 'done' && handoffWaitHours(h) >= 48) {
      out.push({ id: `sh${n++}`, type: 'reorderHandoff', title: `调整交付顺序：${h.item}`, trigger: `「${h.item}」已超时 ${fmtDuration(handoffWaitHours(h))}`, impact: `${deptName(h.receiveDeptId, state.departments)} 及下游`, expectedReduceHours: Math.round(handoffWaitHours(h) / 2), handoffId: h.id, contact: h.contact });
    }
  }

  for (const w of state.weights) {
    if (w.weight >= 1.2 && !state.members.some((m) => m.skills.includes(w.skill))) {
      out.push({ id: `sh${n++}`, type: 'recruitContact', title: `补齐高权重技能缺口：${w.skill}`, trigger: `复盘加权 ${w.skill}=w${w.weight.toFixed(2)}，但无人覆盖`, impact: '组队推荐与交付能力', expectedReduceHours: 6 });
    }
  }

  return out.sort((a, b) => b.expectedReduceHours - a.expectedReduceHours).slice(0, 12);
}

// ── 4. 催办 / 进展摘要 ──
export interface FollowupDigest {
  summary: string;
  todos: string[];
  statement: string;
}

export function followupDigest(state: AppState, opts: { handoffId?: string; threadId?: string }): FollowupDigest | null {
  let h: Handoff | undefined;
  if (opts.handoffId) h = state.handoffs.find((x) => x.id === opts.handoffId);
  else if (opts.threadId) {
    const t = state.threads.find((x) => x.id === opts.threadId);
    if (t?.handoffId) h = state.handoffs.find((x) => x.id === t.handoffId);
  }
  if (!h) return null;
  const r = rulesOf(state);
  const deliver = deptName(h.deliverDeptId, state.departments);
  const receive = deptName(h.receiveDeptId, state.departments);
  const overdue = handoffWaitHours(h);
  const pred = predictHandoffRisk(state, h);
  const down = handoffDownstreamDepts(state, h);
  const rec = recommendContact(state, h);
  const summary = `「${h.item}」${deliver} → ${receive}（接口人 ${h.contact}）：${overdue > 0 ? `已超时 ${fmtDuration(overdue)}` : `未超时，截止 ${fmtTime(h.dueDate)}`}；AI 预测 ${aiLevelText(pred.level)}（得分 ${pred.score}）。`;
  const todos = [
    overdue > 0 ? `催办 ${deliver}·${h.contact} 给出「${h.item}」确定交付时间` : `确认 ${deliver} 在 ${fmtTime(h.dueDate)} 前交付「${h.item}」`,
    down.length ? `同步下游 ${down.join('、')} 调整排期，避免空等` : '当前无下游部门受此牵制',
    rec && !rec.isCurrent ? `评估采纳推荐接口人「${rec.name}」分散单点` : '接口人稳定，暂无需更换',
    pred.level !== 'low' ? `按预警阈值 ${r.reminderHours}h 设置跟进提醒` : '常规监控即可',
  ];
  const action = pred.level === 'high' ? '追加资源 / 调整交付顺序' : pred.level === 'medium' ? '处理延期并约定新交付点' : '保持节奏按时交付';
  const statement = `【催办】@${h.contact} 「${h.item}」${overdue > 0 ? `已超时 ${fmtDuration(overdue)}` : `临近交付（${fmtTime(h.dueDate)}）`}，${receive} 正在等待${down.length ? `，下游 ${down.join('、')} 受影响` : ''}。请给出明确交付时间点；若无法按时，建议动作：${action}，必要时提交跨部门裁决。`;
  return { summary, todos, statement };
}

// ── 5. 复盘生成规则 ──
export type RuleKind = 'reminder' | 'backup' | 'weight';
export interface RuleSuggestion {
  id: string;
  kind: RuleKind;
  title: string;
  detail: string;
  impact: string;
  reminderHours?: number;
  deptIds?: string[];
  skills?: string[];
}

export function retroRuleSuggestions(state: AppState): RuleSuggestion[] {
  const out: RuleSuggestion[] = [];
  const r = rulesOf(state);

  const pairs = deptPairStats(state).filter((g) => g.overdue > 0);
  const worst = [...pairs].sort((a, b) => b.avgWaitHours - a.avgWaitHours)[0];
  if (worst) {
    // 存在持续滑期的部门对 → 把预警提前量调大（更早催办），不超过 72h、不低于 12h。
    const hr = Math.min(72, Math.max(12, Math.round(worst.avgWaitHours + 12)));
    if (hr !== r.reminderHours) {
      out.push({ id: 'rule-reminder', kind: 'reminder', title: `预警提前量调整为 ${hr} 小时`, detail: `高频阻塞部门对 ${worst.deliverDept} → ${worst.receiveDept} 平均等待 ${fmtDuration(worst.avgWaitHours)}，建议把催办预警提前到 ${hr}h，更早触发风险预测与提醒。`, impact: '后续所有交接风险预测的预警时机与等级', reminderHours: hr });
    }
  }

  const single = state.departments.filter(
    (d) => d.enabled && !r.backupDepts.includes(d.id) && deptContactPool(state, d).size <= 1 && state.handoffs.some((h) => (h.deliverDeptId === d.id || h.receiveDeptId === d.id) && h.status !== 'done'),
  );
  if (single.length) {
    out.push({ id: 'rule-backup', kind: 'backup', title: `为 ${single.length} 个单点部门落实备份接口人`, detail: `${single.map((d) => `${d.name}(${d.contact})`).join('、')} 仅单人可交接，登记为备份部门后，其单点风险加权下调。`, impact: '降低对应部门在途交接的风险等级', deptIds: single.map((d) => d.id) });
  }

  const gapSkills = state.weights
    .filter((w) => w.weight < 1.5 && state.members.filter((m) => m.skills.includes(w.skill)).length <= 1)
    .map((w) => w.skill);
  if (gapSkills.length) {
    out.push({ id: 'rule-weight', kind: 'weight', title: `上调稀缺技能推荐权重：${gapSkills.join('、')}`, detail: `${gapSkills.join('、')} 在团队近乎独苗，上调权重以在组队与接口人推荐中优先保留并补齐。`, impact: '组队推荐与接口人推荐排序、缺口判定', skills: gapSkills });
  }

  return out;
}

// 应用「备份接口人」规则时，为某单点部门找一个可用备份（技能有交集，排除现接口人）。
export function findBackupForDept(state: AppState, deptId: string): string | null {
  const d = state.departments.find((x) => x.id === deptId);
  if (!d) return null;
  const lead = state.members.find((m) => m.name === d.contact);
  const backup = state.members
    .filter((m) => m.id !== lead?.id && (!lead || m.skills.some((s) => lead.skills.includes(s))))
    .sort((a, b) => a.load - b.load)[0];
  return backup?.name ?? null;
}

// 统一「复制催办文本」——四处入口共用同一措辞，保证演示体验一致。
export function followupDigestText(d: FollowupDigest): string {
  return `${d.summary}\n待办：\n${d.todos.map((t) => `- ${t}`).join('\n')}\n建议发言：\n${d.statement}`;
}

// 统一「影响范围」措辞：部门→部门 · 交接物。
export function handoffImpact(state: AppState, h: Handoff): string {
  return `${deptName(h.deliverDeptId, state.departments)} → ${deptName(h.receiveDeptId, state.departments)} · ${h.item}`;
}

// 统一「建议动作」摘要：按预测等级给出下一步倾向，供卡片与摘要共用。
export function predictionSuggestedAction(level: AILevel, contactName?: string): string {
  if (level === 'high') return `追加资源 / 调整交付顺序${contactName ? `，采纳推荐接口人「${contactName}」` : ''}`;
  if (level === 'medium') return `提前催办并约定交付点${contactName ? `；建议采纳「${contactName}」分散单点` : ''}`;
  return '按时交付、常规监控，无需干预';
}
