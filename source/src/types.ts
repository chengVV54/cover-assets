// 全局数据模型类型定义

export type Role = 'boss' | 'lead' | 'hr' | 'dev' | 'qa' | 'ops';
export type TaskStatus = 'todo' | 'doing' | 'blocked' | 'done';
export type RiskLevel = 'red' | 'yellow' | 'green';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface Project {
  id: string;
  name: string;
  owner: string; // 负责人姓名
  status: string; // 进行中 / 有风险 / 已交付
  period: string;
  overview: string;
  updatedAt: string;
}

export interface Member {
  id: string;
  name: string;
  role: string; // 展示岗位
  roleKind: Role; // 视角映射：dev/qa/ops/lead/hr
  dept: string;
  skills: string[];
  load: number; // 当前负载 0-100
  updatedAt: string;
}

export interface HistoryEntry {
  ts: string;
  actor: string;
  action: string;
}

export interface Department {
  id: string;
  name: string;
  contact: string; // 接口人姓名
  sort: number; // 排序
  enabled: boolean;
  updatedAt: string;
}

export type HandoffStatus = 'pending' | 'delivering' | 'done';

export interface Handoff {
  id: string;
  projectId: string;
  deliverDeptId: string; // 交付部门
  receiveDeptId: string; // 接收部门
  item: string; // 交接物：提测包 / 需求文档 / 环境窗口 / 测试报告
  contact: string; // 接口人（交付侧）
  status: HandoffStatus;
  dueDate: string;
  updatedAt: string;
}

export interface Task {
  id: string;
  projectId: string;
  name: string;
  owner: string;
  stage: string; // 需求/开发/测试/部署/运营
  status: TaskStatus;
  progress: number; // 实际进度 %
  expectedProgress: number; // 预期进度 %
  dueDate: string;
  departmentId?: string; // 所属部门（看板泳道）
  blockedReason?: string;
  blockedSince?: string; // 阻塞开始时间
  detail?: string;
  history: HistoryEntry[];
  updatedAt: string;
}

export interface Dependency {
  id: string;
  taskId: string; // 后续任务
  depTaskId: string; // 前置任务
  createdAt: string;
}

export interface RiskRecord {
  id: string;
  taskId: string;
  level: RiskLevel;
  reason: string;
  startedAt: string;
  status: 'active' | 'resolved';
  updatedAt: string;
}

export interface Approval {
  id: string;
  projectId: string;
  requester: string;
  taskId?: string;
  riskId?: string;
  handoffId?: string; // 关联交接单（跨部门裁决）
  type: string; // 处理延期 / 换接口人 / 追加资源 / 调整交付顺序
  subject: string;
  reason: string;
  status: ApprovalStatus;
  comment?: string;
  createdAt: string;
  decidedAt?: string;
}

export interface Communication {
  id: string;
  riskId?: string;
  taskId?: string;
  channel: string; // 沟通 / 升级
  text: string;
  createdAt: string;
}

// ── 交接线程（第七工作区，增量新增；线程必须绑定一条 handoff 或裁决，不做普通 IM）──
export type ThreadTag =
  | 'blockReason' // 阻塞原因
  | 'needDeliver' // 需谁交付
  | 'deadline' // 截止时间
  | 'urgent' // 紧急提醒
  | 'needSupport' // 待支援
  | 'freeSupport' // 空闲可支援
  | 'negotiation'; // AI 协商提案/结果（增量）

export type ThreadStatus = 'open' | 'resolved';

// ── AI 主动协商代理（增量：写在绑定线程上的可选字段，不新增业务表）──
export type NegotiationStatus = 'proposed' | 'accepted' | 'modified' | 'escalated';
export interface NegotiationResponse {
  by: string; // 处理人姓名
  side: 'deliver' | 'receive' | 'pmo';
  action: 'accept' | 'modify' | 'escalate';
  note: string; // 修改意见 / 备注
  ts: string;
}
export interface Negotiation {
  status: NegotiationStatus;
  proposalText: string; // 交付方承诺（发送时生成）
  proposedDueDate: string; // 接收方可接受的顺延目标交付时间
  adjustHours: number; // 顺延小时数
  createdAt: string;
  createdBy: string; // 交付方姓名
  respondBy?: string; // 最近一次处理人
  respondedAt?: string;
  responses: NegotiationResponse[]; // 协商记录（追加）
  approvalId?: string; // 升级后生成的裁决草稿 id
}

export interface ThreadMessage {
  id: string;
  ts: string;
  sender: string; // 发言人姓名
  senderDeptId?: string;
  text: string;
  tags: ThreadTag[];
  needDeliverDeptId?: string; // 标签「需谁交付」指向的部门
  deadline?: string; // 标签「截止时间」
  taskId?: string; // 关联任务（可空）
  reminderReadBy?: string[]; // 含 urgent 时视为提醒，记录已读人
  updatedAt: string;
}

export interface HandoffThread {
  id: string;
  projectId: string;
  title: string;
  handoffId?: string; // 绑定的交接（与 approvalId 至少其一）
  approvalId?: string; // 绑定的裁决
  deptIds: string[]; // 参与部门接口人所在部门（勾选创建；'pmo' 表示管理层已加入参与人）
  deadline?: string; // 线程截止时间（可编辑）
  status: ThreadStatus;
  archived?: boolean; // 软删/归档标记：true 时移出常规列表，仅保留历史与审计（不物理删）
  archivedAt?: string;
  archivedBy?: string;
  createdBy: string;
  createdAt: string;
  resolvedAt?: string;
  messages: ThreadMessage[];
  negotiation?: Negotiation; // AI 主动协商代理状态（增量，可选，旧快照兜底不受影响）
  updatedAt: string;
}

export interface Weight {
  id: string;
  skill: string;
  weight: number;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  ts: string;
  actor: string;
  type: string; // 任务 / 风险 / 沟通 / 升级 / 裁决 / 权重 / 系统
  entity: string;
  summary: string;
  projectId?: string;
}

// AI 主动治理「已生效规则」：写在 settings（配置对象）而非任何业务表，旧快照缺省时回退默认值。
// 这些规则会即时回流到风险预测（提醒阈值/备份部门）与推荐（加权技能），实现可解释闭环。
export interface AIRules {
  reminderHours: number; // 催办/预警提前阈值（默认 24h）
  boostedSkills: string[]; // 复盘建议加权的技能，进入推荐排序与理由
  backupDepts: string[]; // 已落实备份接口人的部门 id：缓解其单点判定
  notes: string[]; // 生效说明（页面展示「规则已生效」）
  appliedAt: string;
}

export interface Settings {
  activeProjectId: string; // 'all' 或某 project id
  role: Role; // 兼容旧字段
  view: string; // 部门视角：'pmo'（管理层/PMO 全局）或某 department id
  aiRules?: AIRules; // 增量：AI 治理规则（可选，不影响既有结构）
}

export interface AppState {
  projects: Project[];
  members: Member[];
  tasks: Task[];
  dependencies: Dependency[];
  risks: RiskRecord[];
  approvals: Approval[];
  communications: Communication[];
  weights: Weight[];
  auditLogs: AuditLog[];
  departments: Department[];
  handoffs: Handoff[];
  threads: HandoffThread[]; // 交接线程（增量新增，旧快照缺省时兜底为空）
  settings: Settings;
}

// 角色能力画像中的候选人（自由文本解析结果，仅存 localStorage，非托管表）
export interface Candidate {
  name: string;
  raw: string;
  skills: string[];
  locked: boolean;
  // 解析增强（仅存 localStorage 的画像派生字段，非托管表；旧快照缺省兼容）
  matchedKeywords?: string[]; // 命中的同义/岗位关键词
  roleTendency?: string;      // 角色倾向
  confidence?: number;        // 解析置信度 0–1
  unknownTags?: string[];     // 未识别经历，保留不丢弃
}

export interface DerivedRisk {
  task: Task;
  level: RiskLevel;
  kind: 'blocked' | 'behind' | 'waiting' | 'ok';
  reason: string;
  startedAt: string;
  durationHours: number;
  downstream: Task[]; // 受影响任务
  // 跨部门交接驱动信息
  stuckDept?: string; // 卡在哪个部门
  waitDeliverDept?: string; // 等哪个部门交付
  waitItem?: string; // 交付什么
  waitContact?: string; // 对接人
  downstreamDepts?: string[]; // 下游受影响部门
}
