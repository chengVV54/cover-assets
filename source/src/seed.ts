import type { AIRules, AppState, Department, Handoff, HandoffThread, Member, Project, Task } from './types';

const H = 3600e3;
const D = 24 * H;
const now = Date.now();
const ago = (ms: number) => new Date(now - ms).toISOString();
const ahead = (ms: number) => new Date(now + ms).toISOString();

export const SKILLS = [
  '项目管理', '需求', '后端', '前端', '测试', '运维',
  '数据分析', '运营', 'UI', '自动化', '数据库', 'Python',
];

// AI 治理规则默认值：提醒阈值 24h，无加权技能、无备份部门、无生效说明。
export const DEFAULT_AI_RULES: AIRules = {
  reminderHours: 24,
  boostedSkills: [],
  backupDepts: [],
  notes: [],
  appliedAt: '',
};

const projects: Project[] = [
  { id: 'p1', name: '智运物流中台', owner: '张三', status: '进行中', period: '2026 Q4', overview: '仓储调度与运单系统重构，本季度交付一阶段。', updatedAt: ago(2 * D) },
  { id: 'p2', name: '会员增长计划', owner: '李四', status: '有风险', period: '2026 Q4', overview: '拉新与留存专项，公众号+小程序联动运营。', updatedAt: ago(1 * D) },
  { id: 'p3', name: '数据看板重构', owner: '孙八', status: '进行中', period: '2026 Q4', overview: '统一指标口径，替换旧版 BI 报表。', updatedAt: ago(3 * H) },
];

const members: Member[] = [
  { id: 'm1', name: '张三', role: '项目负责人', roleKind: 'lead', dept: '平台研发', skills: ['项目管理', '需求', '后端'], load: 72, updatedAt: ago(D) },
  { id: 'm2', name: '李四', role: '产品运营', roleKind: 'hr', dept: '增长运营', skills: ['需求', '运营', '数据分析'], load: 55, updatedAt: ago(D) },
  { id: 'm3', name: '王五', role: '前端工程师', roleKind: 'dev', dept: '平台研发', skills: ['前端', 'UI'], load: 88, updatedAt: ago(D) },
  { id: 'm4', name: '赵六', role: '测试工程师', roleKind: 'qa', dept: '质量保障', skills: ['测试', '自动化'], load: 40, updatedAt: ago(D) },
  { id: 'm5', name: '孙八', role: '运维工程师', roleKind: 'ops', dept: '基础架构', skills: ['运维', '部署', '数据库'], load: 63, updatedAt: ago(D) },
  { id: 'm6', name: '周敏', role: '后端工程师', roleKind: 'dev', dept: '平台研发', skills: ['后端', '数据库', 'Python'], load: 66, updatedAt: ago(D) },
  { id: 'm7', name: '陈磊', role: '数据分析师', roleKind: 'dev', dept: '数据团队', skills: ['数据分析', 'Python', '运营'], load: 30, updatedAt: ago(D) },
  { id: 'm8', name: '刘洋', role: '前端工程师', roleKind: 'dev', dept: '增长运营', skills: ['前端', 'UI'], load: 47, updatedAt: ago(D) },
];

const departments: Department[] = [
  { id: 'd1', name: '产品部', contact: '李四', sort: 1, enabled: true, updatedAt: ago(D) },
  { id: 'd2', name: '研发部', contact: '张三', sort: 2, enabled: true, updatedAt: ago(D) },
  { id: 'd3', name: '测试部', contact: '赵六', sort: 3, enabled: true, updatedAt: ago(D) },
  { id: 'd4', name: '运维部', contact: '孙八', sort: 4, enabled: true, updatedAt: ago(D) },
  { id: 'd5', name: 'HR部', contact: '陈磊', sort: 5, enabled: true, updatedAt: ago(D) },
  { id: 'd6', name: '管理层', contact: '周明', sort: 6, enabled: true, updatedAt: ago(D) },
];

// 跨部门交接：驱动「等待某部门交付XX」与超时红黄，未配置不画线。
const handoffs: Handoff[] = [
  { id: 'h1', projectId: 'p1', deliverDeptId: 'd1', receiveDeptId: 'd2', item: '需求文档', contact: '张三', status: 'done', dueDate: ago(1 * D), updatedAt: ago(1 * D) },
  { id: 'h2', projectId: 'p1', deliverDeptId: 'd2', receiveDeptId: 'd3', item: '提测包', contact: '张三', status: 'delivering', dueDate: ago(10 * H), updatedAt: ago(1 * D) },
  { id: 'h3', projectId: 'p1', deliverDeptId: 'd4', receiveDeptId: 'd3', item: '环境窗口', contact: '孙八', status: 'pending', dueDate: ago(28 * H), updatedAt: ago(36 * H) },
  { id: 'h4', projectId: 'p1', deliverDeptId: 'd3', receiveDeptId: 'd4', item: '测试报告', contact: '赵六', status: 'pending', dueDate: ahead(3 * D), updatedAt: ago(4 * H) },
  { id: 'h5', projectId: 'p1', deliverDeptId: 'd2', receiveDeptId: 'd4', item: '提测包', contact: '张三', status: 'pending', dueDate: ago(26 * H), updatedAt: ago(2 * D) },
  { id: 'h6', projectId: 'p3', deliverDeptId: 'd2', receiveDeptId: 'd4', item: '提测包', contact: '张三', status: 'pending', dueDate: ago(26 * H), updatedAt: ago(26 * H) },
  // 演示矩阵补充：非超时低风险交接（预警窗口外），用于展示 AI 预测「低」等级与「按时交付」建议动作。
  { id: 'h7', projectId: 'p1', deliverDeptId: 'd1', receiveDeptId: 'd4', item: '需求文档', contact: '张三', status: 'pending', dueDate: ahead(5 * D), updatedAt: ago(2 * H) },
];

// 交接线程：必须绑定 handoff 或裁决，只讨论对外接口节点，不做部门内部闲聊。
const threads: HandoffThread[] = [
  {
    id: 'th1', projectId: 'p1', title: '环境窗口交接·催办', handoffId: 'h3', deptIds: ['d4', 'd3'],
    status: 'open', createdBy: '赵六', createdAt: ago(20 * H), messages: [
      { id: 'tm1', ts: ago(20 * H), sender: '赵六', senderDeptId: 'd3', text: '环境窗口已逾期，用例编写排不下去。请运维部给出确定时间。', tags: ['blockReason', 'urgent'], reminderReadBy: [], updatedAt: ago(20 * H) },
      { id: 'tm2', ts: ago(16 * H), sender: '孙八', senderDeptId: 'd4', text: '节点扩容在途，需先走追加资源裁决。', tags: ['needDeliver'], needDeliverDeptId: 'd4', updatedAt: ago(16 * H) },
    ], updatedAt: ago(16 * H),
  },
  {
    id: 'th2', projectId: 'p2', title: '需求文档延期对齐', handoffId: 'h5', approvalId: 'a2', deptIds: ['d1', 'd2'],
    status: 'open', createdBy: '张三', createdAt: ago(12 * H), messages: [
      { id: 'tm3', ts: ago(12 * H), sender: '张三', senderDeptId: 'd2', text: '领券页联调吃紧，若本周五前给不到完整文档，建议顺延两天交付。', tags: ['deadline', 'urgent'], deadline: ahead(3 * D), taskId: 't8', reminderReadBy: [], updatedAt: ago(12 * H) },
      { id: 'tm4', ts: ago(9 * H), sender: '李四', senderDeptId: 'd1', text: '可以先给核心章节，剩余部分周六补齐。', tags: ['needSupport'], updatedAt: ago(9 * H) },
    ], updatedAt: ago(9 * H),
  },
  {
    id: 'th3', projectId: 'p1', title: '追加资源裁决·环境扩容', approvalId: 'a1', deptIds: ['d4', 'd3'],
    status: 'open', createdBy: '孙八', createdAt: ago(6 * H), messages: [
      { id: 'tm5', ts: ago(6 * H), sender: '孙八', senderDeptId: 'd4', text: '扩容需走变更裁决流程，运维这边本周五前只能给一个测试窗口的资源位。', tags: ['blockReason', 'needDeliver'], needDeliverDeptId: 'd3', updatedAt: ago(6 * H) },
      { id: 'tm6', ts: ago(4 * H), sender: '赵六', senderDeptId: 'd3', text: '用例窗口就卡在这，请裁决前明确资源位时间点。', tags: ['urgent'], reminderReadBy: [], updatedAt: ago(4 * H) },
    ], updatedAt: ago(4 * H),
  },
];

// 注意时间分布以产生 红/黄/绿 混合：阻塞>24h→红；进行中低于预期→黄；等待前置按时长计黄/红。
const tasks: Task[] = [
  // p1 智运物流中台
  { id: 't1', projectId: 'p1', name: '运单中心接口重构', owner: '周敏', departmentId: 'd2', stage: '开发', status: 'doing', progress: 45, expectedProgress: 80, dueDate: ahead(2 * D), detail: '重构进度落后排期，需补测联调。', history: [], updatedAt: ago(6 * H) },
  { id: 't2', projectId: 'p1', name: '调度算法联调', owner: '张三', departmentId: 'd2', stage: '开发', status: 'blocked', progress: 60, expectedProgress: 60, dueDate: ahead(1 * D), blockedReason: '等待算法服务返回字段确认，接口方无人响应。', blockedSince: ago(30 * H), detail: '上游算法接口字段未定，阻塞超 24 小时。', history: [], updatedAt: ago(30 * H) },
  { id: 't3', projectId: 'p1', name: '测试环境部署', owner: '孙八', departmentId: 'd4', stage: '部署', status: 'blocked', progress: 50, expectedProgress: 50, dueDate: ahead(4 * H), blockedReason: 'K8s 节点资源不足，等待扩容裁决。', blockedSince: ago(10 * H), detail: '阻塞未超 24h，属短期阻塞。', history: [], updatedAt: ago(10 * H) },
  { id: 't4', projectId: 'p1', name: '测试用例编写', owner: '赵六', departmentId: 'd3', stage: '测试', status: 'todo', progress: 0, expectedProgress: 0, dueDate: ahead(5 * D), detail: '依赖「测试环境部署」，前置未完成。', history: [], updatedAt: ago(26 * H) },
  { id: 't5', projectId: 'p1', name: '运单查询页改版', owner: '王五', departmentId: 'd2', stage: '开发', status: 'doing', progress: 70, expectedProgress: 72, dueDate: ahead(3 * D), detail: '进度基本符合预期。', history: [], updatedAt: ago(3 * H) },
  { id: 't6', projectId: 'p1', name: '上线演练', owner: '孙八', departmentId: 'd4', stage: '部署', status: 'todo', progress: 0, expectedProgress: 0, dueDate: ahead(7 * D), detail: '等待联调与测试完成。', history: [], updatedAt: ago(2 * H) },

  // p2 会员增长计划
  { id: 't7', projectId: 'p2', name: '公众号裂变活动文案', owner: '李四', departmentId: 'd1', stage: '运营', status: 'doing', progress: 35, expectedProgress: 65, dueDate: ahead(1 * D), detail: '文案产出滞后于排期。', history: [], updatedAt: ago(8 * H) },
  { id: 't8', projectId: 'p2', name: '小程序领券页开发', owner: '刘洋', departmentId: 'd2', stage: '开发', status: 'blocked', progress: 55, expectedProgress: 55, dueDate: ago(1 * H), blockedReason: '支付回调联调依赖外部渠道，已阻塞 2 天。', blockedSince: ago(48 * H), detail: '外部渠道回调未开通，阻塞超 24h。', history: [], updatedAt: ago(48 * H) },
  { id: 't9', projectId: 'p2', name: '活动埋点数据校验', owner: '陈磊', departmentId: 'd3', stage: '测试', status: 'todo', progress: 0, expectedProgress: 0, dueDate: ahead(4 * D), detail: '依赖「小程序领券页开发」，前置未完成。', history: [], updatedAt: ago(20 * H) },
  { id: 't10', projectId: 'p2', name: '留存漏斗分析', owner: '陈磊', departmentId: 'd1', stage: '运营', status: 'done', progress: 100, expectedProgress: 100, dueDate: ago(2 * D), detail: '已交付并归档。', history: [], updatedAt: ago(2 * D) },

  // p3 数据看板重构
  { id: 't11', projectId: 'p3', name: '指标口径梳理', owner: '李四', departmentId: 'd1', stage: '需求', status: 'done', progress: 100, expectedProgress: 100, dueDate: ago(5 * D), detail: '口径文档已确认。', history: [], updatedAt: ago(5 * D) },
  { id: 't12', projectId: 'p3', name: 'ETL 任务迁移', owner: '周敏', departmentId: 'd2', stage: '开发', status: 'doing', progress: 55, expectedProgress: 55, dueDate: ahead(3 * D), detail: '按计划推进。', history: [], updatedAt: ago(5 * H) },
  { id: 't13', projectId: 'p3', name: '看板前端搭建', owner: '王五', departmentId: 'd2', stage: '开发', status: 'todo', progress: 0, expectedProgress: 0, dueDate: ahead(6 * D), detail: '依赖「ETL 任务迁移」输出，前置进行中。', history: [], updatedAt: ago(4 * H) },
  { id: 't14', projectId: 'p3', name: '权限模型设计', owner: '孙八', departmentId: 'd4', stage: '需求', status: 'blocked', progress: 40, expectedProgress: 40, dueDate: ahead(2 * D), blockedReason: '安全合规评审排期未定，等待法务反馈。', blockedSince: ago(27 * H), detail: '合规评审阻塞超 24h。', history: [], updatedAt: ago(27 * H) },
];

function seed(): AppState {
  const weights = SKILLS.map((s, i) => ({ id: `w${i + 1}`, skill: s, weight: 1.0, updatedAt: ago(D) }));
  return {
    projects,
    members,
    tasks,
    departments,
    handoffs,
    threads,
    dependencies: [
      { id: 'd1', taskId: 't4', depTaskId: 't3', createdAt: ago(2 * D) },
      { id: 'd2', taskId: 't9', depTaskId: 't8', createdAt: ago(2 * D) },
      { id: 'd3', taskId: 't6', depTaskId: 't2', createdAt: ago(2 * D) },
      { id: 'd4', taskId: 't13', depTaskId: 't12', createdAt: ago(2 * D) },
      { id: 'd5', taskId: 't6', depTaskId: 't4', createdAt: ago(2 * D) },
    ],
    risks: [],
    approvals: [
      { id: 'a1', projectId: 'p1', requester: '赵六', taskId: 't4', handoffId: 'h3', type: '追加资源', subject: '请运维部加急开放测试环境窗口', reason: '环境窗口交接（运维部→测试部）逾期，测试用例编写被卡，申请追加扩容。', status: 'pending', createdAt: ago(9 * H) },
      { id: 'a2', projectId: 'p2', requester: '张三', taskId: 't8', handoffId: 'h5', type: '处理延期', subject: '研发部申请延期接收需求文档', reason: '产品部→研发部需求文档交接交付中，研发等待导致领券页阻塞，申请顺延交付 2 天。', status: 'pending', createdAt: ago(20 * H) },
      { id: 'a3', projectId: 'p1', requester: '张三', taskId: 't2', handoffId: 'h2', type: '调整交付顺序', subject: '提测包交付顺序前置', reason: '研发部→测试部提测包在途，调整交付顺序让联调阻塞先解除。', status: 'approved', comment: '同意，优先保障测试部接包。', createdAt: ago(3 * D), decidedAt: ago(2 * D) },
      { id: 'a4', projectId: 'p3', requester: '李四', handoffId: 'h6', type: '换接口人', subject: '环境窗口交接接口人由张三改为周敏', reason: '研发部→运维部环境窗口交接，张三负荷过高，申请更换对接人。', status: 'rejected', comment: '本季度编制冻结，暂缓换人。', createdAt: ago(4 * D), decidedAt: ago(3 * D) },
    ],
    communications: [
      { id: 'c1', taskId: 't2', channel: '沟通', text: '已私信算法负责人确认返回字段，等待明日答复。', createdAt: ago(5 * H) },
      { id: 'c2', taskId: 't8', channel: '升级', text: '外部渠道进度不可控，已升级至项目负责人跟进。', createdAt: ago(12 * H) },
    ],
    weights,
    auditLogs: [
      { id: 'l0', ts: ago(3 * D), actor: '系统', type: '系统', entity: '演示数据', summary: '初始化协作与风险治理演示数据', projectId: 'p1' },
    ],
    settings: { activeProjectId: 'all', role: 'boss', view: 'pmo' },
  };
}

export function createSeedState(): AppState {
  return seed();
}

let cachedBase: AppState | null = null;
function base(): AppState {
  if (!cachedBase) cachedBase = seed();
  return cachedBase;
}

// 兼容旧的 localStorage/远端结构：补齐 departments / handoffs / settings.view / task.departmentId。
export function normalizeState(input: AppState | null | undefined): AppState {
  const b = base();
  const s = (input ?? b) as Partial<AppState>;
  const tasks: Task[] = (s.tasks ?? b.tasks).map((t) =>
    t.departmentId ? t : { ...t, departmentId: 'd2' },
  );
  return {
    projects: s.projects ?? b.projects,
    members: s.members ?? b.members,
    tasks,
    dependencies: s.dependencies ?? b.dependencies,
    risks: s.risks ?? b.risks,
    approvals: s.approvals ?? b.approvals,
    communications: s.communications ?? b.communications,
    weights: s.weights ?? b.weights,
    auditLogs: s.auditLogs ?? b.auditLogs,
    departments: s.departments && s.departments.length ? s.departments : b.departments,
    handoffs: s.handoffs ?? b.handoffs,
    threads: s.threads ?? b.threads, // 旧快照无此表时兜底，不影响既有 10 张表
    settings: {
      activeProjectId: s.settings?.activeProjectId ?? 'all',
      role: s.settings?.role ?? 'boss',
      view: s.settings?.view ?? 'pmo',
      aiRules: s.settings?.aiRules ?? DEFAULT_AI_RULES, // 旧快照缺省回退，不破坏既有持久化
    },
  };
}
