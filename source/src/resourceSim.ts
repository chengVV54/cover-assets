// 多部门资源分配推演——纯函数引擎，不依赖 React / store。
// 场景：多条在途交接争抢「同一接口人」或「同一接收窗口」。
// 思路：把争抢方按可解释的服务模型排队/分流/错峰，对每条交接构造「反事实交接」
// （改截止或换接口人），复用真实引擎 predictHandoffRisk 计算应用后的等级与等待，
// 汇总出每套方案的：各方延误变化、预计阻塞减少、代价/风险。真正的写回/审计在 UI 层人工确认后完成。
import type { AppState, Handoff, RiskLevel } from './types';
import {
  deptName, fmtDuration, handoffDownstreamDepts, handoffWaitHours, downstreamTasks,
} from './logic';
import { aiLevelToRisk, predictHandoffRisk, recommendContact, rulesOf } from './ai';

export type ContentionKind = 'contact' | 'window';
export type AllocKind = 'focusCritical' | 'redistribute' | 'staggerWindow';

export interface ContentionGroup {
  id: string;
  kind: ContentionKind;
  resourceKey: string;    // 接口人名 或 接收部门id
  resourceLabel: string;  // 人读：谁/哪条窗口被争抢
  handoffIds: string[];   // 参与争抢的交接（active）
  projectIds: string[];
}

export interface PartyRow {
  handoffId: string;
  item: string;
  deliverDept: string;
  receiveDept: string;
  contactFrom: string;
  contactTo: string;      // 应用后的接口人
  beforeWait: number;     // 当前在途/超时小时
  afterWait: number;      // 方案应用后预计等待小时
  delayDelta: number;     // afterWait - beforeWait（<0 改善，>0 变差）
  beforeLevel: RiskLevel;
  afterLevel: RiskLevel;
  role: 'priority' | 'normal' | 'deferred';
  change: string;         // 一句话说明本方变化
  affectedTasks: string[];// 受影响（等待/下游）任务名
}

export interface AllocationAction {
  handoffId: string;
  patch: Partial<Handoff>;
  note: string;
}

export interface AllocationPlan {
  kind: AllocKind;
  title: string;
  summary: string;
  reasons: string[];      // 为什么这么分配（可解释）
  rows: PartyRow[];
  blockedReduction: number; // 预计阻塞减少（小时，下游加权，>=0）
  netDelayDelta: number;    // 净延误变化（小时，<0 更好）
  totalSlip: number;        // 顺延代价合计（小时）
  maxSlip: number;          // 单条最大顺延
  improvedCount: number;
  slippedCount: number;
  riskNote: string;         // 代价 / 风险
  recommended: boolean;
  actions: AllocationAction[];
  draft: { type: string; subject: string; reason: string };
}

const H = 3.6e6;

function addHours(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * H).toISOString();
}
function rank(l: RiskLevel): number {
  return l === 'red' ? 2 : l === 'yellow' ? 1 : 0;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// 反事实交接：改截止(shift 小时)/换接口人，用真实引擎重算等级与等待。
function counterfactual(state: AppState, h: Handoff, shift: number, newContact?: string) {
  const ch: Handoff = { ...h, dueDate: addHours(h.dueDate, shift) };
  if (newContact) ch.contact = newContact;
  const cs: AppState = newContact
    ? { ...state, handoffs: state.handoffs.map((x) => (x.id === h.id ? ch : x)) }
    : state;
  const p = predictHandoffRisk(cs, ch);
  return { level: aiLevelToRisk(p.level), wait: handoffWaitHours(ch) };
}

// 每条交接「等待/下游」度量
interface Base {
  h: Handoff;
  ow: number;             // 当前在途/超时
  dw: number;             // 下游部门数
  baseLevel: RiskLevel;
  affected: string[];     // 受影响任务名
}
function buildBase(state: AppState, h: Handoff): Base {
  const ow = handoffWaitHours(h);
  const dw = handoffDownstreamDepts(state, h).length;
  const baseLevel = aiLevelToRisk(predictHandoffRisk(state, h).level);
  const recvOpen = state.tasks.filter(
    (t) => t.projectId === h.projectId && t.departmentId === h.receiveDeptId && t.status !== 'done',
  );
  const downIds = [...new Set(recvOpen.flatMap((t) => downstreamTasks(t.id, state.tasks, state.dependencies).map((d) => d.id)))];
  const affected = [...new Set([...recvOpen.map((t) => t.name), ...downIds.map((id) => state.tasks.find((t) => t.id === id)?.name).filter((x): x is string => !!x)])];
  return { h, ow, dw, baseLevel, affected };
}

function priorityOf(b: Base): number {
  return b.ow * 1.0 + b.dw * 24 + rank(b.baseLevel) * 6;
}

// 由一个「每条交接的 (shift, contact) 决策」生成方案（含 rows/totals/actions）。
function makePlan(
  state: AppState,
  group: ContentionGroup,
  kind: AllocKind,
  bases: Base[],
  decisions: Map<string, { shift: number; contact?: string; role: PartyRow['role']; change: string }>,
  meta: { title: string; summary: string; reasons: string[]; riskNote: string },
): AllocationPlan {
  const rows: PartyRow[] = [];
  const actions: AllocationAction[] = [];
  let blockedReduction = 0;
  let netDelayDelta = 0;
  let totalSlip = 0;
  let maxSlip = 0;
  let improvedCount = 0;
  let slippedCount = 0;

  for (const b of bases) {
    const d = decisions.get(b.h.id)!;
    const cf = counterfactual(state, b.h, d.shift, d.contact);
    const delayDelta = Math.round((cf.wait - b.ow) * 10) / 10;
    if (delayDelta < -0.05) improvedCount++;
    else if (delayDelta > 0.05) slippedCount++;
    if (delayDelta > 0) totalSlip += delayDelta;
    maxSlip = Math.max(maxSlip, delayDelta);
    netDelayDelta += delayDelta;
    // 预计阻塞减少：仅统计「改善」部分，按下游部门加权（无下游按 1 计），不含顺延代价
    if (delayDelta < 0) blockedReduction += Math.round(-delayDelta * Math.max(1, b.dw) * 10) / 10;

    rows.push({
      handoffId: b.h.id,
      item: b.h.item,
      deliverDept: deptName(b.h.deliverDeptId, state.departments),
      receiveDept: deptName(b.h.receiveDeptId, state.departments),
      contactFrom: b.h.contact,
      contactTo: d.contact ?? b.h.contact,
      beforeWait: Math.round(b.ow),
      afterWait: Math.round(cf.wait),
      delayDelta: Math.round(delayDelta),
      beforeLevel: b.baseLevel,
      afterLevel: cf.level,
      role: d.role,
      change: d.change,
      affectedTasks: b.affected,
    });

    if (d.contact && d.contact !== b.h.contact) {
      actions.push({ handoffId: b.h.id, patch: { contact: d.contact }, note: `换接口人 ${b.h.contact} → ${d.contact}` });
    } else if (d.shift > 0) {
      actions.push({ handoffId: b.h.id, patch: { dueDate: addHours(b.h.dueDate, d.shift), status: b.h.status === 'pending' ? 'delivering' : b.h.status }, note: `交付提前约 ${fmtDuration(d.shift)}` });
    } else if (d.shift < 0) {
      actions.push({ handoffId: b.h.id, patch: { dueDate: addHours(b.h.dueDate, d.shift) }, note: `顺延约 ${fmtDuration(-d.shift)} 至下一窗口` });
    }
  }

  blockedReduction = Math.round(blockedReduction);
  totalSlip = Math.round(totalSlip);
  maxSlip = Math.round(maxSlip);

  const subject = `资源分配·${meta.title}：${group.resourceLabel}`;
  const reason =
    `${group.resourceLabel}，涉及 ${bases.length} 条交接（${[...new Set(bases.map((b) => b.h.item))].join('、')}）。` +
    `预测预计阻塞减少 ${blockedReduction}h、净延误 ${netDelayDelta >= 0 ? '+' : ''}${Math.round(netDelayDelta)}h、` +
    `改善 ${improvedCount} 条 / 顺延 ${slippedCount} 条（最大顺延 ${maxSlip}h）。` +
    `AI 分配理由：${meta.reasons.join('；')}。风险：${meta.riskNote}`;

  return {
    kind,
    title: meta.title,
    summary: meta.summary,
    reasons: meta.reasons,
    rows,
    blockedReduction,
    netDelayDelta: Math.round(netDelayDelta),
    totalSlip,
    maxSlip,
    improvedCount,
    slippedCount,
    riskNote: meta.riskNote,
    recommended: false,
    actions,
    draft: { type: kind === 'redistribute' ? '追加资源' : kind === 'focusCritical' ? '调整交付顺序' : '处理延期', subject, reason },
  };
}

// ── 争抢检测 ──
export function detectContentions(state: AppState): ContentionGroup[] {
  const active = state.handoffs.filter((h) => h.status !== 'done' && h.contact);
  const groups: ContentionGroup[] = [];

  // A) 同一接口人承担多条在途交接
  const byContact = new Map<string, Handoff[]>();
  for (const h of active) {
    const arr = byContact.get(h.contact);
    if (arr) arr.push(h); else byContact.set(h.contact, [h]);
  }
  for (const [contact, hs] of byContact) {
    if (hs.length < 2) continue;
    groups.push({
      id: `person:${contact}`,
      kind: 'contact',
      resourceKey: contact,
      resourceLabel: `接口人「${contact}」同时承担 ${hs.length} 条在途交接`,
      handoffIds: hs.map((h) => h.id),
      projectIds: [...new Set(hs.map((h) => h.projectId))],
    });
  }

  // B) 同一接收部门在同一 24h 截止窗口堆积多条交接
  const WINDOW = 24 * H;
  const byWin = new Map<string, Handoff[]>();
  for (const h of active) {
    const bucket = Math.floor(new Date(h.dueDate).getTime() / WINDOW);
    const key = `${h.receiveDeptId}:${bucket}`;
    const arr = byWin.get(key);
    if (arr) arr.push(h); else byWin.set(key, [h]);
  }
  for (const [key, hs] of byWin) {
    if (hs.length < 2) continue;
    const receiveDeptId = key.split(':')[0];
    groups.push({
      id: `window:${key}`,
      kind: 'window',
      resourceKey: receiveDeptId,
      resourceLabel: `${deptName(receiveDeptId, state.departments)} 同一 24h 窗口堆积 ${hs.length} 条交接`,
      handoffIds: hs.map((h) => h.id),
      projectIds: [...new Set(hs.map((h) => h.projectId))],
    });
  }

  groups.sort((a, b) => b.handoffIds.length - a.handoffIds.length || a.id.localeCompare(b.id));
  return groups;
}

// ── 为一个争抢组生成 2-3 套分配方案 ──
export function simulateAllocation(state: AppState, group: ContentionGroup): AllocationPlan[] {
  const rules = rulesOf(state);
  const hs = group.handoffIds
    .map((id) => state.handoffs.find((h) => h.id === id))
    .filter((h): h is Handoff => !!h && h.status !== 'done');
  if (hs.length < 2) return [];
  const bases = hs.map((h) => buildBase(state, h));
  const STEP = clamp(Math.round(rules.reminderHours / 3), 6, 12); // 每级顺延台阶
  const plans: AllocationPlan[] = [];

  // 方案 1：保主链优先（换入更优接口人集中攻主链，其余顺延让路）
  {
    const order = [...bases].sort((a, b) => priorityOf(b) - priorityOf(a));
    const head = order[0];
    const headRec = recommendContact(state, head.h);
    const headBetter = headRec && !headRec.isCurrent && headRec.name !== head.h.contact;
    const decisions = new Map<string, { shift: number; contact?: string; role: PartyRow['role']; change: string }>();
    // 主链：提前清障（消除其超时）；必要时换入更优接口人加速
    decisions.set(head.h.id, {
      shift: head.ow,
      contact: headBetter ? headRec!.name : undefined,
      role: 'priority',
      change: headBetter
        ? `集中 ${headRec!.name} 优先攻主链，交付提前约 ${fmtDuration(head.ow)} 清零阻塞`
        : `优先保障主链，交付提前约 ${fmtDuration(head.ow)} 清零阻塞`,
    });
    order.slice(1).forEach((b, i) => {
      const slip = (i + 1) * STEP;
      decisions.set(b.h.id, { shift: -slip, role: 'deferred', change: `让路主链，顺延约 ${fmtDuration(slip)} 至下一窗口` });
    });
    const reasons = [
      `资源有限时优先保障牵制面最大的一环：${head.h.item}（下游 ${head.dw} 个部门等待）`,
      headBetter ? `将主链接口人 ${head.h.contact} → ${headRec!.name}（负载 ${state.members.find((m) => m.name === head.h.contact)?.load ?? '—'}% → ${headRec!.load}%）` : `${head.h.contact} 技能已匹配主链，集中投入即可`,
      `其余 ${order.length - 1} 条按顺序顺延 ${STEP}-${(order.length - 1) * STEP}h，避免全部卡在瓶颈上`,
    ];
    plans.push(makePlan(state, group, 'focusCritical', bases, decisions, {
      title: '保主链优先',
      summary: `优先攻 ${head.h.item} 主链（${deptName(head.h.deliverDeptId, state.departments)}→${deptName(head.h.receiveDeptId, state.departments)}），其余按序顺延让路`,
      reasons,
      riskNote: '低优先级方顺延，接收方需接受更晚到货；对「截止即交付」刚性场景不适用。',
    }));
  }

  // 方案 2：分流并行（尽量为每条匹配不同低负载接口人，扩大并行产能）
  {
    const used = new Set<string>();
    const decisions = new Map<string, { shift: number; contact?: string; role: PartyRow['role']; change: string }>();
    const reasons: string[] = [];
    let swapped = 0;
    // 高优先的先用原接口人（避免无谓 churn），其余换入更优/不同接口人
    const order = [...bases].sort((a, b) => priorityOf(b) - priorityOf(a));
    for (let idx = 0; idx < order.length; idx++) {
      const b = order[idx];
      const rec = recommendContact(state, b.h);
      const cand = rec && !rec.isCurrent && rec.name !== b.h.contact && !used.has(rec.name) ? rec : null;
      if (idx === 0) {
        // 主链保持原接口人，小幅提前
        decisions.set(b.h.id, { shift: Math.round(b.ow * 0.5), role: 'priority', change: `由 ${b.h.contact} 主责，交付提前约 ${fmtDuration(Math.round(b.ow * 0.5))}` });
        if (b.h.contact) used.add(b.h.contact);
      } else if (cand) {
        used.add(cand.name);
        swapped++;
        const relief = Math.round(b.ow * 0.6);
        decisions.set(b.h.id, { shift: relief, contact: cand.name, role: 'normal', change: `换入 ${cand.name}（负载 ${cand.load}%）并行交付，提前约 ${fmtDuration(relief)}` });
        reasons.push(`${b.h.item}：${b.h.contact} → ${cand.name}，释放 ${group.kind === 'contact' ? group.resourceKey : deptName(b.h.receiveDeptId, state.departments)} 产能`);
      } else {
        decisions.set(b.h.id, { shift: Math.round(b.ow * 0.3), role: 'normal', change: `${b.h.contact} 继续主责，小幅提前约 ${fmtDuration(Math.round(b.ow * 0.3))}` });
      }
    }
    if (!reasons.length) reasons.push(`暂无足够可分流的备选接口人，仅按小幅提前排布`);
    plans.push(makePlan(state, group, 'redistribute', bases, decisions, {
      title: '分流并行',
      summary: swapped > 0 ? `为 ${swapped} 条改派不同接口人、并行交付，减少排队` : `尽量分散接口人负载、并行推进`,
      reasons: [...reasons, '并行可显著降低下游连锁空等'],
      riskNote: '新接口人存在技能匹配/上手成本，需交付方主管确认人力可协调；换人过多会稀释交接质量。',
    }));
  }

  // 方案 3：错峰顺延（不改接口人，重排接收窗口避免堆积/误报红）
  {
    const order = [...bases].sort((a, b) => new Date(a.h.dueDate).getTime() - new Date(b.h.dueDate).getTime());
    const STAGGER = clamp(Math.round((72 / order.length)), 8, 24);
    const decisions = new Map<string, { shift: number; contact?: string; role: PartyRow['role']; change: string }>();
    order.forEach((b, i) => {
      if (i === 0) decisions.set(b.h.id, { shift: Math.round(b.ow * 0.4), role: 'priority', change: `首个窗口集中交付，提前约 ${fmtDuration(Math.round(b.ow * 0.4))}` });
      else decisions.set(b.h.id, { shift: -(i * STAGGER), role: 'deferred', change: `错峰至第 ${i + 1} 个窗口，顺延约 ${fmtDuration(i * STAGGER)}` });
    });
    plans.push(makePlan(state, group, 'staggerWindow', bases, decisions, {
      title: '错峰顺延',
      summary: `不改接口人，按 ${STAGGER}h 台阶把 ${order.length} 条交接错开排布，避免同窗口堆积`,
      reasons: [
        `接收方 ${[...new Set(order.map((b) => deptName(b.h.receiveDeptId, state.departments)))].join('、')} 同窗口压力过大，错峰降低瞬时阻塞`,
        '不引入换人风险，纯排期手段',
      ],
      riskNote: '仅重排承诺时间、未真正增加产能；靠后窗口顺延较多，需确认接收方可接受更晚到货。',
    }));
  }

  // 推荐最优：净延误升序，其次预计阻塞减少降序（确定性）
  plans.sort((a, b) => a.netDelayDelta - b.netDelayDelta || b.blockedReduction - a.blockedReduction);
  if (plans.length) plans[0].recommended = true;
  // 稳定展示顺序
  plans.sort((a, b) => Number(b.recommended) - Number(a.recommended) || a.kind.localeCompare(b.kind));
  return plans.slice(0, 3);
}

// 便捷：检测 + 逐组生成方案（供面板与自检）
export function allocationReport(state: AppState): { group: ContentionGroup; plans: AllocationPlan[] }[] {
  return detectContentions(state)
    .map((group) => ({ group, plans: simulateAllocation(state, group) }))
    .filter((x) => x.plans.length > 0);
}
