// 组织级交接健康度与瓶颈图谱——纯函数引擎，不依赖 React / store。
// 目标：自动识别高频阻塞部门对 / 单点瓶颈接口人 / 最易超时交接物；给出健康度评分 + Top3 改善建议，
// 并把「一键生成下一周期治理规则草稿 / 补招卡草稿」算成结构化描述（供 UI 人工确认后写回 + 审计）。
import type { AppState, Handoff } from './types';
import {
  deptContactPool, deptPairStats, fmtDuration, handoffLevel, handoffWaitHours,
} from './logic';
import { findBackupForDept, itemSkills, rulesOf } from './ai';

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface PairBottleneck {
  projectId: string;
  deliverDeptId: string; receiveDeptId: string;
  deliverDept: string; receiveDept: string;
  total: number; open: number; overdue: number; red: number; avgWaitHours: number;
}
export interface SinglePoint {
  deptId: string; deptName: string; contact: string;
  poolSize: number; activeCount: number; load: number; backupCandidate: string | null;
}
export interface TimeoutItem {
  item: string; total: number; overdue: number; overdueRate: number; avgWait: number;
}
export interface HealthFactor {
  label: string; penalty: number; detail: string;
}
export interface HealthRecommendation {
  id: string;
  kind: 'rule' | 'recruit';
  title: string;
  why: string;
  target: string;
  // 草稿内容（不落库，UI 确认后写入 aiRules.notes 或生成裁决草稿）
  ruleNote?: string;
  ruleReminderHours?: number;
  recruit?: { deptId: string; deptName: string; skills: string[]; forItem: string; suggestedBackup: string | null };
}
export interface HealthReport {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  summary: string;
  factors: HealthFactor[];
  activeCount: number;
  overdueCount: number;
  overdueRate: number;
  pairs: PairBottleneck[];
  singlePoints: SinglePoint[];
  timeoutItems: TimeoutItem[];
  top3: HealthRecommendation[];
}

function activeOf(state: AppState): Handoff[] {
  return state.handoffs.filter((h) => h.status !== 'done');
}

export function healthReport(state: AppState): HealthReport {
  const active = activeOf(state);
  const overdueList = active.filter((h) => handoffWaitHours(h) > 0);
  const overdueRate = active.length ? overdueList.length / active.length : 0;
  const redCount = active.filter((h) => handoffLevel(h) === 'red').length;

  const pairs: PairBottleneck[] = deptPairStats(state)
    .filter((g) => g.open > 0)
    .map((g) => ({
      projectId: g.projectId,
      deliverDeptId: g.deliverDeptId, receiveDeptId: g.receiveDeptId,
      deliverDept: g.deliverDept, receiveDept: g.receiveDept,
      total: g.total, open: g.open, overdue: g.overdue, red: g.red, avgWaitHours: g.avgWaitHours,
    }))
    .sort((a, b) => b.overdue - a.overdue || b.red - a.red || b.avgWaitHours - a.avgWaitHours);
  const bottleneckPairs = pairs.filter((p) => p.overdue > 0 || p.red > 0);

  const rules = rulesOf(state);
  const singlePoints: SinglePoint[] = state.departments
    .filter((d) => d.enabled && !rules.backupDepts.includes(d.id))
    .map((d) => {
      const pool = deptContactPool(state, d);
      const involved = active.filter((h) => h.deliverDeptId === d.id || h.receiveDeptId === d.id);
      return {
        deptId: d.id, deptName: d.name, contact: d.contact,
        poolSize: pool.size, activeCount: involved.length,
        load: state.members.find((m) => m.name === d.contact)?.load ?? 0,
        backupCandidate: pool.size <= 1 ? findBackupForDept(state, d.id) : null,
      };
    })
    .filter((x) => x.poolSize <= 1 && x.activeCount > 0)
    .sort((a, b) => b.activeCount - a.activeCount || b.load - a.load);

  const byItem = new Map<string, { total: number; overdue: number; wait: number }>();
  for (const h of active) {
    const e = byItem.get(h.item) ?? { total: 0, overdue: 0, wait: 0 };
    e.total++;
    const oh = handoffWaitHours(h);
    if (oh > 0) e.overdue++;
    e.wait += oh;
    byItem.set(h.item, e);
  }
  const timeoutItems: TimeoutItem[] = [...byItem.entries()]
    .map(([item, e]) => ({
      item, total: e.total, overdue: e.overdue,
      overdueRate: e.total ? e.overdue / e.total : 0,
      avgWait: e.total ? e.wait / e.total : 0,
    }))
    .sort((a, b) => b.overdue - a.overdue || b.overdueRate - a.overdueRate);
  const timeoutKinds = timeoutItems.filter((t) => t.overdue > 0);

  // 评分：100 起，按结构性风险扣分（确定性）。
  const pOverdue = Math.round(overdueRate * 40);
  const pPair = Math.round(Math.min(18, bottleneckPairs.length * 3));
  const pSingle = Math.round(Math.min(18, singlePoints.length * 5));
  const pItem = Math.round(Math.min(12, timeoutKinds.length * 3));
  const pRed = Math.round(Math.min(12, redCount * 4));
  const score = Math.round(clamp(100 - (pOverdue + pPair + pSingle + pItem + pRed), 0, 100));
  const grade: HealthReport['grade'] = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D';

  const factors: HealthFactor[] = [
    { label: '超时率', penalty: pOverdue, detail: `在途 ${active.length} 条中 ${overdueList.length} 条超时（${Math.round(overdueRate * 100)}%）` },
    { label: '阻塞部门对', penalty: pPair, detail: `${bottleneckPairs.length} 个部门对存在超时/红级积压` },
    { label: '单点瓶颈接口人', penalty: pSingle, detail: `${singlePoints.length} 个参与部门仅单人可交接（无备份）` },
    { label: '易超时交接物', penalty: pItem, detail: `${timeoutKinds.length} 类交接物出现超时` },
    { label: '红级交接', penalty: pRed, detail: `${redCount} 条在途交接为高风险（红）` },
  ];
  const summary =
    `组织交接健康度 ${score}/100（${grade}）。主要拖累：` +
    (bottleneckPairs.length ? `高频阻塞「${bottleneckPairs[0].deliverDept}→${bottleneckPairs[0].receiveDept}」超时 ${bottleneckPairs[0].overdue} 单；` : '') +
    (singlePoints.length ? `${singlePoints.length} 个单点接口人部门；` : '') +
    (timeoutKinds.length ? `「${timeoutKinds[0]?.item}」最易超时；` : '') +
    `建议见下方 Top3。`;

  // Top3 建议：最差部门对→治理规则草稿；最多单点部门→补招卡草稿；最易超时物→补招/顺序治理草稿。
  const top3: HealthRecommendation[] = [];
  if (bottleneckPairs.length) {
    const p = bottleneckPairs[0];
    const hr = Math.min(72, Math.max(12, Math.round(p.avgWaitHours + 12)));
    top3.push({
      id: 'rec-pair', kind: 'rule',
      title: `治理高频阻塞：${p.deliverDept} → ${p.receiveDept}`,
      why: `该部门对在途 ${p.open} 单、超时 ${p.overdue} 单、红级 ${p.red}，平均等待 ${fmtDuration(p.avgWaitHours)}，是当前最大组织阻塞点。`,
      target: `${p.deliverDept} → ${p.receiveDept}`,
      ruleNote: `[下一周期草案] 预警提前量 ${rules.reminderHours}h → ${hr}h，聚焦 ${p.deliverDept}→${p.receiveDept} 阻塞`,
      ruleReminderHours: hr,
    });
  }
  if (singlePoints.length) {
    const s0 = singlePoints[0];
    const skills = [...new Set(active.filter((h) => h.deliverDeptId === s0.deptId).flatMap((h) => itemSkills(h.item)))];
    top3.push({
      id: 'rec-single', kind: 'recruit',
      title: `为单点部门补招/登记备份接口人：${s0.deptName}`,
      why: `${s0.deptName}（${s0.contact}，负载 ${s0.load}%）仅 ${s0.poolSize} 人可交接，涉及 ${s0.activeCount} 条在途交接，存在断点风险。`,
      target: s0.deptName,
      recruit: { deptId: s0.deptId, deptName: s0.deptName, skills, forItem: '备份接口人（消除单点）', suggestedBackup: s0.backupCandidate },
    });
  }
  if (timeoutKinds.length) {
    const t = timeoutKinds[0];
    const depOfItem = active.filter((h) => h.item === t.item && handoffWaitHours(h) > 0);
    const ddId = depOfItem[0]?.deliverDeptId;
    const dd = ddId ? state.departments.find((x) => x.id === ddId) : undefined;
    const skills = [...new Set(depOfItem.flatMap((h) => itemSkills(h.item)))];
    top3.push({
      id: 'rec-item', kind: dd ? 'recruit' : 'rule',
      title: `降低「${t.item}」超时率：补强交付侧能力`,
      why: `「${t.item}」在途 ${t.total} 单超时 ${t.overdue}（${Math.round(t.overdueRate * 100)}%），${dd ? `${dd.name} 交付压力集中` : '跨部门普遍偏慢'}。`,
      target: dd ? `${dd.name} · ${t.item}` : t.item,
      ruleNote: dd ? undefined : `[下一周期草案] 「${t.item}」建议拆分交付/错峰，降低集中超时`,
      recruit: dd ? { deptId: dd.id, deptName: dd.name, skills, forItem: t.item, suggestedBackup: findBackupForDept(state, dd.id) } : undefined,
    });
  }

  return {
    score, grade, summary, factors,
    activeCount: active.length, overdueCount: overdueList.length, overdueRate,
    pairs, singlePoints, timeoutItems, top3: top3.slice(0, 3),
  };
}

// 生成草稿描述符（UI 人工确认后写回 + 审计）
export interface HealthDraft {
  kind: 'rule' | 'recruit';
  // 治理规则草稿：写入 aiRules.notes（下一周期草案，不直接改活动阈值）
  ruleDraft?: { note: string };
  // 补招卡草稿：生成一条待裁决（追加资源），进入跨部门裁决中心复核
  recruitDraft?: { projectId: string; type: string; subject: string; reason: string };
  audit: string;
}
export function buildHealthDraft(state: AppState, rec: HealthRecommendation): HealthDraft | null {
  if (rec.kind === 'rule') {
    if (!rec.ruleNote) return null;
    return { kind: 'rule', ruleDraft: { note: rec.ruleNote }, audit: `健康度治理·生成下一周期规则草稿：${rec.target}（${rec.title}）` };
  }
  if (rec.kind === 'recruit' && rec.recruit) {
    const r = rec.recruit;
    const projectId = activeOf(state).find((h) => h.deliverDeptId === r.deptId || h.receiveDeptId === r.deptId)?.projectId ?? state.settings.activeProjectId;
    const subject = `补招/备份卡：${r.deptName} 增设备份接口人（${r.forItem}）`;
    const reason =
      `组织交接瓶颈图谱识别：${r.deptName} 存在单点交付风险，涉及技能 ${r.skills.length ? r.skills.join('、') : '（通用交付）'}，` +
      `建议补招或登记备份接口人${r.suggestedBackup ? `（可优先内部调配：${r.suggestedBackup}）` : '（需招聘）'}。此为草稿，待管理层核准排期。`;
    return { kind: 'recruit', recruitDraft: { projectId, type: '追加资源', subject, reason }, audit: `健康度治理·生成补招卡草稿：${r.deptName}（${r.forItem}）` };
  }
  return null;
}

export function gradeText(g: HealthReport['grade']): string {
  return g === 'A' ? '优秀' : g === 'B' ? '良好' : g === 'C' ? '需关注' : '高风险';
}
export function gradeTone(g: HealthReport['grade']): 'green' | 'yellow' | 'red' {
  return g === 'A' || g === 'B' ? 'green' : g === 'C' ? 'yellow' : 'red';
}
