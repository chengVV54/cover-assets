// AI 交接路径模拟器（What-if）——纯函数引擎，不依赖 React / store。
// 思路：针对当前交接生成 2-3 种可选动作（换接口人 / 提前催办 / 拆分交付 / 顺延下游），
// 对每个动作构造「反事实」交接（把等效交付时间点前移 saved 小时、必要时换接口人），
// 复用真实风险引擎 predictHandoffRisk 计算「应用后的风险等级 / 阻塞时长」，
// 从而给出可解释的并排预测：阻塞时长变化、风险等级变化、受影响部门对/任务/里程碑、预期减少延误小时数。
// 本模块只负责“算”：写出的是写回所需的结构化描述（apply），真正的落库/审计在 UI 层经人工确认后完成。
import type { AppState, Handoff, RiskLevel } from './types';
import { deptName, deptPairStats, downstreamTasks, fmtDuration, handoffWaitHours } from './logic';
import { aiLevelToRisk, predictHandoffRisk, recommendContact, rulesOf } from './ai';

export type SimKind = 'swapContact' | 'advanceReminder' | 'splitDelivery' | 'postponeDownstream';

export interface SimImpact {
  deptPairs: string[];   // 受影响部门对（含下游连锁）
  tasks: string[];       // 受影响任务名
  milestones: string[];  // 受影响里程碑
}

// 直接应用所需的结构化描述（供 UI 层执行 patchHandoff / addHandoff / 顺延任务）
export interface SimApply {
  patchHandoff?: Partial<Handoff>;      // 变更本条交接（接口人 / 状态 / 截止）
  createHandoff?: Omit<Handoff, 'id' | 'updatedAt'>; // 拆分时新增首批交接节点
  extendTaskIds?: string[];             // 顺延下游时受影响任务
  extendHours?: number;                 // 顺延小时数
  sendThread?: boolean;                 // 是否向在途线程发催办消息
  draft?: { type: string; subject: string; reason: string; taskId?: string }; // 转裁决/排程草稿
}

export interface SimPlan {
  kind: SimKind;
  title: string;            // 动作标题，如「换接口人 → 孙强」
  summary: string;          // 一句话方案
  reasons: string[];        // 可解释理由
  before: { level: RiskLevel; waitHours: number };
  after: { level: RiskLevel; waitHours: number };
  levelDelta: 'improve' | 'flat' | 'worse';
  savedHours: number;       // 预期减少延误 / 连锁空等小时数（>=0）
  impact: SimImpact;
  apply: SimApply;
  canDirect: boolean;
  directLabel: string;
  draftLabel: string;
}

const H = 3.6e6;

function addHours(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * H).toISOString();
}

function remainingHours(h: Handoff): number {
  return (new Date(h.dueDate).getTime() - Date.now()) / H;
}

function taskOverdue(t: { dueDate: string }): number {
  return Math.max(0, (Date.now() - new Date(t.dueDate).getTime()) / H);
}

function rank(l: RiskLevel): number {
  return l === 'red' ? 2 : l === 'yellow' ? 1 : 0;
}

function deltaOf(before: RiskLevel, after: RiskLevel): SimPlan['levelDelta'] {
  if (rank(after) < rank(before)) return 'improve';
  if (rank(after) > rank(before)) return 'worse';
  return 'flat';
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// 反事实预测：把交接的等效交付时间点前移 `saved` 小时（可选换接口人），用真实引擎重算等级。
function predictAfter(state: AppState, h: Handoff, saved: number, newContact?: string) {
  const ch: Handoff = { ...h, dueDate: addHours(h.dueDate, saved) };
  if (newContact) ch.contact = newContact;
  const cs: AppState = newContact
    ? { ...state, handoffs: state.handoffs.map((x) => (x.id === h.id ? ch : x)) }
    : state;
  const p = predictHandoffRisk(cs, ch);
  return { level: aiLevelToRisk(p.level), score: p.score, reasons: p.reasons };
}

// 主入口：为一条交接生成 2-3 个并排可选动作。
export function simulateHandoff(state: AppState, h: Handoff): SimPlan[] {
  if (h.status === 'done') return [];

  const rules = rulesOf(state);
  const base = predictHandoffRisk(state, h);
  const beforeLevel = aiLevelToRisk(base.level);
  const wait = handoffWaitHours(h);

  const dd = deptName(h.deliverDeptId, state.departments);
  const rd = deptName(h.receiveDeptId, state.departments);

  const recvOpen = state.tasks.filter(
    (t) => t.projectId === h.projectId && t.departmentId === h.receiveDeptId && t.status !== 'done',
  );
  const downstreamIds = [...new Set(recvOpen.flatMap((t) => downstreamTasks(t.id, state.tasks, state.dependencies).map((d) => d.id)))];
  const downstream = downstreamIds
    .map((id) => state.tasks.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => !!t && t.status !== 'done' && t.departmentId !== h.receiveDeptId);
  const proj = state.projects.find((p) => p.id === h.projectId);

  const pair = deptPairStats(state).find(
    (g) => g.projectId === h.projectId && g.deliverDeptId === h.deliverDeptId && g.receiveDeptId === h.receiveDeptId,
  );
  const deptPairs: string[] = [
    `${dd} → ${rd}${pair && pair.overdue > 0 ? `（历史在途 ${pair.total} 单 / 超时 ${pair.overdue}）` : ''}`,
  ];
  const downDeptNames = [...new Set(downstream.map((t) => t.departmentId).filter((x): x is string => !!x))];
  for (const id of downDeptNames) deptPairs.push(`${rd} → ${deptName(id, state.departments)}（下游连锁）`);

  function milestonesFor(tasks: { name: string; stage: string }[]): string[] {
    const late = [...new Set(tasks.filter((t) => t.stage === '测试' || t.stage === '部署').map((t) => t.name))];
    if (late.length) return late;
    if (proj) return [`${proj.name} · 里程碑（${proj.period}，负责人 ${proj.owner}）`];
    return [];
  }

  const plans: SimPlan[] = [];

  // ── 动作 1：换接口人 ──
  const rec = recommendContact(state, h);
  if (rec && !rec.isCurrent && rec.name !== h.contact) {
    const cur = state.members.find((m) => m.name === h.contact);
    const curLoad = cur?.load ?? 45;
    const relief = clamp((curLoad - rec.load) / Math.max(curLoad, 1), 0.12, 0.42);
    const saved = Math.round(wait * relief);
    const a = predictAfter(state, h, saved, rec.name);
    plans.push({
      kind: 'swapContact',
      title: `换接口人 → ${rec.name}`,
      summary: `交付方接口人 ${h.contact} → ${rec.name}（负载 ${curLoad}% → ${rec.load}%）`,
      reasons: [
        ...rec.reasons,
        saved > 0
          ? `换人后响应/交付预计提前约 ${fmtDuration(saved)}（较当前在途 ${fmtDuration(wait)}）`
          : '当前未超时，换人主要用于分散单点依赖、补齐交付技能匹配',
      ],
      before: { level: beforeLevel, waitHours: wait },
      after: { level: a.level, waitHours: Math.max(0, wait - saved) },
      levelDelta: deltaOf(beforeLevel, a.level),
      savedHours: saved,
      impact: { deptPairs, tasks: recvOpen.map((t) => t.name), milestones: milestonesFor(recvOpen) },
      apply: {
        patchHandoff: { contact: rec.name },
        draft: {
          type: '换接口人',
          subject: `换接口人：${dd}「${h.item}」${h.contact} → ${rec.name}`,
          reason: `AI 模拟推演建议换接口人。${rec.reasons.join('；')}。当前风险：${base.reasons[0] ?? '待交付'}`,
        },
      },
      canDirect: true,
      directLabel: '直接应用换人',
      draftLabel: '转为换人裁决草稿',
    });
  }

  // ── 动作 2：提前催办 ──
  {
    const rem = remainingHours(h);
    const inWindow = wait > 0 || (rem > 0 && rem <= rules.reminderHours);
    const saved = wait > 0 ? Math.min(wait, Math.round(rules.reminderHours * 0.6)) : 0;
    const a = predictAfter(state, h, saved);
    plans.push({
      kind: 'advanceReminder',
      title: '提前催办',
      summary: inWindow
        ? saved > 0
          ? `立即 @${h.contact} 催办并约定首批交付点，压缩等待 ${fmtDuration(saved)}`
          : `进入 ${rules.reminderHours}h 预警窗口，提前 @${h.contact} 约定交付点（预防性，不改既有承诺）`
        : `提前锁定交付承诺，避免临近 ${fmtDuration(Math.max(0, rem))} 才触发风险`,
      reasons: [
        ...base.reasons.slice(0, 2),
        saved > 0
          ? `催办使等效延误缩短 ${fmtDuration(saved)}（预警阈值 ${rules.reminderHours}h，可先解锁 ${rd}）`
          : `距交付还有约 ${fmtDuration(Math.max(0, rem))}，此时催办成本最低、最能防止转红`,
      ],
      before: { level: beforeLevel, waitHours: wait },
      after: { level: a.level, waitHours: Math.max(0, wait - saved) },
      levelDelta: deltaOf(beforeLevel, a.level),
      savedHours: saved,
      impact: { deptPairs, tasks: recvOpen.map((t) => t.name), milestones: milestonesFor(recvOpen) },
      apply: {
        patchHandoff: { status: h.status === 'pending' ? 'delivering' : h.status },
        sendThread: true,
        draft: {
          type: '追加资源',
          subject: `提前催办并加急：${dd} → ${rd}「${h.item}」`,
          reason: `AI 模拟推演建议催办加急。${base.reasons.join('；')}。建议为交付方协调加急窗口。`,
        },
      },
      canDirect: true,
      directLabel: '直接催办',
      draftLabel: '转为加急裁决草稿',
    });
  }

  // ── 动作 3：拆分交付 ──
  if (recvOpen.length >= 2) {
    const saved = Math.round(wait * 0.5);
    const a = predictAfter(state, h, saved);
    const firstDue = addHours(new Date().toISOString(), Math.max(4, saved > 0 ? wait - saved + 2 : 4));
    plans.push({
      kind: 'splitDelivery',
      title: '拆分交付',
      summary: `接收方 ${rd} 有 ${recvOpen.length} 个任务等待同一交接，拆为多批、先交付可解锁主链的首批（首批预计提前 ${fmtDuration(saved)}）`,
      reasons: [
        `${rd} 有 ${recvOpen.length} 个在途任务同时依赖「${h.item}」`,
        '拆分首批即可解除阻塞主链，剩余分批跟进，降低连锁空等与误报红',
      ],
      before: { level: beforeLevel, waitHours: wait },
      after: { level: a.level, waitHours: Math.max(0, wait - saved) },
      levelDelta: deltaOf(beforeLevel, a.level),
      savedHours: saved,
      impact: { deptPairs, tasks: recvOpen.map((t) => t.name), milestones: milestonesFor(recvOpen) },
      apply: {
        patchHandoff: { status: 'delivering' },
        createHandoff: {
          projectId: h.projectId,
          deliverDeptId: h.deliverDeptId,
          receiveDeptId: h.receiveDeptId,
          item: `${h.item}·首批`,
          contact: h.contact,
          status: 'delivering',
          dueDate: firstDue,
        },
        draft: {
          type: '调整交付顺序',
          subject: `拆分交付：${dd} → ${rd}「${h.item}」分 ${Math.min(recvOpen.length, 3)} 批`,
          reason: `AI 模拟推演建议拆分交付。${rd} 有 ${recvOpen.length} 个任务等待同一交接，先交付首批解锁阻塞主链。`,
          taskId: recvOpen[0]?.id,
        },
      },
      canDirect: true,
      directLabel: '直接拆分首批',
      draftLabel: '转为拆分排程草稿',
    });
  }

  // ── 动作 4：顺延下游 ──
  if (downstream.length) {
    const ext = 48; // 顺延下游 2 天
    const cascade = Math.round(downstream.reduce((mx, t) => Math.max(mx, taskOverdue(t)), 0));
    const saved = Math.max(cascade, 12);
    const a = predictAfter(state, h, saved);
    plans.push({
      kind: 'postponeDownstream',
      title: '顺延下游',
      summary: `整体顺延下游 ${downstream.length} 个任务 2 天并明确新交付点，避免下游空等 / 误报红（避免连锁空等约 ${fmtDuration(saved)}）`,
      reasons: [
        `「${h.item}」牵制下游 ${downstream.map((t) => `「${t.name}」`).join('、')}`,
        `顺延后按真实交付点重排，避免下游持续空等（约 ${fmtDuration(saved)}）`,
      ],
      before: { level: beforeLevel, waitHours: wait },
      after: { level: a.level, waitHours: Math.max(0, wait - saved) },
      levelDelta: deltaOf(beforeLevel, a.level),
      savedHours: saved,
      impact: { deptPairs, tasks: downstream.map((t) => t.name), milestones: milestonesFor(downstream) },
      apply: {
        extendTaskIds: downstream.map((t) => t.id),
        extendHours: ext,
        draft: {
          type: '处理延期',
          subject: `顺延下游：${dd} → ${rd}「${h.item}」整体顺延 2 天`,
          reason: `AI 模拟推演建议顺延下游排期。${downstream.map((t) => t.name).join('、')} 受「${h.item}」牵制，整体顺延 2 天并明确新交付点，避免误报红。`,
          taskId: downstream[0]?.id,
        },
      },
      canDirect: true,
      directLabel: '直接顺延下游',
      draftLabel: '转为顺延裁决草稿',
    });
  }

  // 稳定排序：等级改善优先，其次减少延误小时数，保证确定性输出。
  plans.sort((x, y) => {
    const w = (p: SimPlan) => (p.levelDelta === 'improve' ? 0 : p.levelDelta === 'flat' ? 1 : 2);
    return w(x) - w(y) || y.savedHours - x.savedHours;
  });
  return plans.slice(0, 3);
}
