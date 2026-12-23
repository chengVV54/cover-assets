// AI 主动协商代理——纯函数引擎，不依赖 React / store。
// 对「高风险超时交接」生成双边协商提案（交付方承诺 + 接收方可选：接受顺延 / 提出修改 / 升级裁决），
// 并把三种操作的「状态流转」算成结构化写回描述（新 negotiation + 线程消息 + 交接补丁 / 裁决草稿）。
// 真正的落库、addThreadMessage、审计在 UI 层经人工确认后执行；本模块不改动任何数据。
import type { AppState, Handoff, HandoffThread, Negotiation, NegotiationResponse, ThreadTag } from './types';
import { deptName, fmtDuration, fmtTime, handoffDownstreamDepts, handoffWaitHours } from './logic';
import { predictHandoffRisk, rulesOf } from './ai';

const H = 3.6e6;
function addHours(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * H).toISOString();
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
function nowIso(): string {
  return new Date().toISOString();
}

export interface Proposal {
  message: string;            // 一键发送的提案消息文本
  delivererCommit: string;    // 交付方承诺
  proposedDueDate: string;    // 建议顺延后的新交付时间
  adjustHours: number;        // 顺延小时数
  reasons: string[];          // 可解释理由（来自风险引擎）
  options: { accept: string; modify: string; escalate: string };
}

// 是否「高风险超时」：未完成 + 已超时 + 风险偏高（高等级 / 得分≥3 / 超时超过预警阈值）
export function isHighRiskOverdue(state: AppState, h: Handoff | undefined | null): boolean {
  if (!h || h.status === 'done') return false;
  const wait = handoffWaitHours(h);
  if (wait <= 0) return false;
  const pred = predictHandoffRisk(state, h);
  return pred.level === 'high' || pred.score >= 3 || wait >= rulesOf(state).reminderHours;
}

function sideOf(state: AppState, h: Handoff, actor: string): NegotiationResponse['side'] {
  if (actor === h.contact) return 'deliver';
  const receiveContact = state.departments.find((d) => d.id === h.receiveDeptId)?.contact;
  if (receiveContact && actor === receiveContact) return 'receive';
  return 'pmo';
}

// 生成双边协商提案（交付方视角）
export function buildProposal(state: AppState, h: Handoff): Proposal {
  const pred = predictHandoffRisk(state, h);
  const wait = handoffWaitHours(h);
  const adjust = clamp(Math.max(12, Math.round(wait * 0.75)), 12, 72);
  const proposedDueDate = addHours(h.dueDate, adjust);
  const dd = deptName(h.deliverDeptId, state.departments);
  const rd = deptName(h.receiveDeptId, state.departments);
  const down = handoffDownstreamDepts(state, h);
  const delivererCommit = `${h.contact}（${dd}）承诺 ${fmtTime(proposedDueDate)} 前完成「${h.item}」交付，并向 ${rd} 同步验收标准与首批可用范围`;
  const options = {
    accept: `接受顺延：确认新交付时间 ${fmtTime(proposedDueDate)}（+${adjust}h），交接继续推进`,
    modify: `提出修改：若该时间不可行，给出你方可接受的交付时间/范围，追加一条协商记录`,
    escalate: `不接受：升级管理层裁决（自动生成裁决草稿），由 PMO 裁定排期或接口人`,
  };
  const message = [
    `【AI 主动协商提案】${dd} → ${rd}「${h.item}」`,
    `现状：已超时 ${fmtDuration(wait)}，风险 ${pred.level === 'high' ? '高' : pred.level === 'medium' ? '中' : '低'}（得分 ${pred.score}）${down.length ? `，下游牵制 ${down.join('、')}` : ''}。`,
    `交付方承诺：${delivererCommit}。`,
    `请 ${rd} 选择：① ${options.accept}；② ${options.modify}；③ ${options.escalate}`,
  ].join('\n');
  return { message, delivererCommit, proposedDueDate, adjustHours: adjust, reasons: pred.reasons, options };
}

// UI 执行写回所需的结构化描述
export interface NegotiationWriteback {
  negotiation: Negotiation;   // 覆盖 thread.negotiation
  message: { text: string; tags: ThreadTag[] }; // 追加到线程的消息
  handoffPatch?: Partial<Handoff>; // 接受时回写交接（dueDate/status）
  createApproval?: { type: string; subject: string; reason: string }; // 升级时生成裁决草稿
  audit: string;              // 审计摘要（供 log）
}

function pushResponse(neg: Negotiation, actor: string, side: NegotiationResponse['side'], action: NegotiationResponse['action'], note: string): Negotiation {
  const ts = nowIso();
  return { ...neg, respondBy: actor, respondedAt: ts, responses: [...neg.responses, { by: actor, side, action, note, ts }] };
}

// 动作 A：发送提案（交付方）
export function sendProposal(state: AppState, h: Handoff, actor: string): NegotiationWriteback {
  const p = buildProposal(state, h);
  const ts = nowIso();
  const negotiation: Negotiation = {
    status: 'proposed',
    proposalText: p.delivererCommit,
    proposedDueDate: p.proposedDueDate,
    adjustHours: p.adjustHours,
    createdAt: ts,
    createdBy: actor,
    responses: [],
  };
  return {
    negotiation,
    message: { text: p.message, tags: ['negotiation', 'deadline'] },
    audit: `AI 主动协商·发出提案：${h.contact} 承诺 ${fmtTime(p.proposedDueDate)} 前交付「${h.item}」（顺延 ${p.adjustHours}h），等待 ${deptName(h.receiveDeptId, state.departments)} 接受/修改/升级`,
  };
}

// 动作 B：接收方接受顺延 → 回写交接排期 + 状态
export function acceptNegotiation(state: AppState, h: Handoff, thread: HandoffThread, actor: string, note?: string): NegotiationWriteback {
  const neg = thread.negotiation;
  const base = neg ?? {
    status: 'proposed' as const,
    proposalText: buildProposal(state, h).delivererCommit,
    proposedDueDate: buildProposal(state, h).proposedDueDate,
    adjustHours: buildProposal(state, h).adjustHours,
    createdAt: nowIso(),
    createdBy: h.contact,
    responses: [] as NegotiationResponse[],
  };
  const dueDate = neg ? neg.proposedDueDate : base.proposedDueDate;
  const adjust = neg ? neg.adjustHours : base.adjustHours;
  const accepted: Negotiation = {
    ...base,
    status: 'accepted',
    responses: pushResponse(base, actor, sideOf(state, h, actor), 'accept', note ?? `接受顺延至 ${fmtTime(dueDate)}`).responses,
  };
  const handoffPatch: Partial<Handoff> = { dueDate, status: h.status === 'pending' ? 'delivering' : h.status };
  return {
    negotiation: accepted,
    message: { text: `【协商·已接受】${actor} 接受顺延：「${h.item}」新交付时间 ${fmtTime(dueDate)}（+${adjust}h）。${note ?? '交接排期已回写并继续推进'}`, tags: ['negotiation', 'deadline'] },
    handoffPatch,
    audit: `AI 主动协商·接受顺延：${actor} 确认「${h.item}」交付顺延至 ${fmtTime(dueDate)}（+${adjust}h），回写交接排期`,
  };
}

// 动作 C：接收方提出修改 → 追加协商记录（不改交接）
export function modifyNegotiation(state: AppState, h: Handoff, thread: HandoffThread, actor: string, note: string): NegotiationWriteback {
  const neg = thread.negotiation!;
  const modified: Negotiation = {
    ...pushResponse(neg, actor, sideOf(state, h, actor), 'modify', note),
    status: 'modified',
  };
  return {
    negotiation: modified,
    message: { text: `【协商·提出修改】${actor}：${note}（等待交付方回应，或升级管理层裁决）`, tags: ['negotiation'] },
    audit: `AI 主动协商·提出修改：${actor} 就「${h.item}」顺延提案提出修改意见并追加协商记录`,
  };
}

// 动作 D：升级裁决 → 生成裁决草稿 + 标记升级
export function escalateNegotiation(state: AppState, h: Handoff, thread: HandoffThread, actor: string, note?: string): NegotiationWriteback {
  const neg = thread.negotiation!;
  const pred = predictHandoffRisk(state, h);
  const down = handoffDownstreamDepts(state, h);
  const dd = deptName(h.deliverDeptId, state.departments);
  const rd = deptName(h.receiveDeptId, state.departments);
  const subject = `协商升级：${dd}→${rd}「${h.item}」交付分歧需裁决`;
  const reason =
    `AI 主动协商未达成一致：交付方 ${h.contact} 承诺 ${fmtTime(neg.proposedDueDate)} 交付（顺延 ${neg.adjustHours}h），` +
    `接收方${note ? ` 提出：${note}` : ' 未接受'}。现升级管理层裁定排期/接口人。` +
    `当前风险：${pred.reasons.slice(0, 3).join('；')}${down.length ? `；下游牵制 ${down.join('、')}` : ''}。`;
  const escalated: Negotiation = {
    ...pushResponse(neg, actor, sideOf(state, h, actor), 'escalate', note ?? '升级管理层裁决'),
    status: 'escalated',
  };
  return {
    negotiation: escalated,
    message: { text: `【协商·已升级裁决】${actor} 选择升级，已生成裁决草稿：${subject}`, tags: ['negotiation', 'urgent'] },
    createApproval: { type: '处理延期', subject, reason },
    audit: `AI 主动协商·升级裁决：${actor} 将「${h.item}」交付分歧升级为跨部门裁决草稿`,
  };
}

export const NEGOTIATION_LABEL: Record<Negotiation['status'], string> = {
  proposed: '协商中·待回应',
  accepted: '已接受顺延',
  modified: '接收方提出修改',
  escalated: '已升级裁决',
};
