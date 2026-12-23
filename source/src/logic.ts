import type {
  AppState, Candidate, Dependency, Department, DerivedRisk, Handoff, HandoffThread, Member, Project,
  RiskLevel, Task, ThreadMessage, Weight,
} from './types';

const H = 3600e3;

export function hoursSince(iso?: string): number {
  if (!iso) return 0;
  return (Date.now() - new Date(iso).getTime()) / H;
}

export function fmtDuration(hours: number): string {
  if (hours < 1) return '不足 1 小时';
  if (hours < 24) return `${Math.round(hours)} 小时`;
  const d = Math.floor(hours / 24);
  const h = Math.round(hours % 24);
  return h ? `${d} 天 ${h} 小时` : `${d} 天`;
}

const levelRank: Record<RiskLevel, number> = { green: 0, yellow: 1, red: 2 };
export function worse(a: RiskLevel, b: RiskLevel): RiskLevel {
  return levelRank[a] >= levelRank[b] ? a : b;
}

export function fmtTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 下游受影响任务：哪些任务（直接或间接）依赖该任务
export function downstreamTasks(taskId: string, tasks: Task[], deps: Dependency[]): Task[] {
  const byDep = new Map<string, string[]>();
  for (const d of deps) {
    const arr = byDep.get(d.depTaskId) ?? [];
    arr.push(d.taskId);
    byDep.set(d.depTaskId, arr);
  }
  const seen = new Set<string>();
  const queue = [taskId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const next of byDep.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return tasks.filter((t) => seen.has(t.id));
}

export function deptName(id: string | undefined, departments: Department[]): string {
  if (!id) return '—';
  return departments.find((d) => d.id === id)?.name ?? '—';
}

export function handoffWaitHours(h: Handoff): number {
  return Math.max(0, hoursSince(h.dueDate));
}
export function handoffLevel(h: Handoff): RiskLevel {
  if (h.status === 'done') return 'green';
  const o = handoffWaitHours(h);
  return o >= 24 ? 'red' : o > 0 ? 'yellow' : 'green';
}

// 单任务风险推导（含跨部门交接等待）
export function deriveTaskRisk(task: Task, state: AppState): DerivedRisk {
  const deps = state.dependencies.filter((d) => d.taskId === task.id);
  const unfinished = deps
    .map((d) => state.tasks.find((t) => t.id === d.depTaskId))
    .filter((t): t is Task => !!t && t.status !== 'done');
  const downstream = downstreamTasks(task.id, state.tasks, state.dependencies);
  const downstreamDepts = [...new Set(
    downstream.map((t) => deptName(t.departmentId, state.departments)).filter((x) => x !== '—'),
  )];

  const base: DerivedRisk = { task, level: 'green', kind: 'ok', reason: '正常推进', startedAt: task.updatedAt, durationHours: 0, downstream, downstreamDepts };
  if (task.status === 'done') return { ...base, reason: '已完成' };

  let level: RiskLevel = 'green';
  let kind: DerivedRisk['kind'] = 'ok';
  let reason = '进度符合预期';
  let startedAt = task.updatedAt;
  let durationHours = 0;
  let waitDeliverDept: string | undefined;
  let waitItem: string | undefined;
  let waitContact: string | undefined;

  if (task.status === 'blocked') {
    const hrs = hoursSince(task.blockedSince ?? task.updatedAt);
    level = hrs >= 24 ? 'red' : 'yellow';
    kind = 'blocked';
    startedAt = task.blockedSince ?? task.updatedAt;
    durationHours = hrs;
    reason = `阻塞：${task.blockedReason ?? '未填写原因'}`;
  } else if (task.status === 'doing' && task.progress < task.expectedProgress) {
    level = 'yellow';
    kind = 'behind';
    durationHours = hoursSince(task.updatedAt);
    startedAt = task.updatedAt;
    reason = `进行中进度 ${task.progress}% 低于预期 ${task.expectedProgress}%`;
  }

  // 依赖链（前置任务未完成）
  if (task.status !== 'blocked' && unfinished.length > 0) {
    const hrs = hoursSince(task.updatedAt);
    const waitLevel: RiskLevel = hrs >= 24 ? 'red' : 'yellow';
    if (levelRank[waitLevel] > levelRank[level]) {
      level = waitLevel;
      kind = 'waiting';
      durationHours = hrs;
      startedAt = task.updatedAt;
      const names = unfinished.map((t) => `「${t.name}」`).join('、');
      reason = `等待前置：${names} 未完成，已等待 ${fmtDuration(hrs)}`;
    }
  }

  // 跨部门交接等待（handoff 驱动，未配置不触发）
  const incoming = state.handoffs.find(
    (h) => h.projectId === task.projectId && h.receiveDeptId === task.departmentId && h.status !== 'done',
  );
  if (incoming) {
    const deliver = deptName(incoming.deliverDeptId, state.departments);
    const overdueH = handoffWaitHours(incoming);
    const hl = handoffLevel(incoming);
    waitDeliverDept = deliver;
    waitItem = incoming.item;
    waitContact = incoming.contact;
    const waitReason = overdueH > 0
      ? `等待${deliver}交付${incoming.item}（接口人 ${incoming.contact}），已超时 ${fmtDuration(overdueH)}`
      : `等待${deliver}交付${incoming.item}（接口人 ${incoming.contact}）`;
    if (levelRank[hl] > levelRank[level]) {
      level = hl; kind = 'waiting'; startedAt = incoming.updatedAt;
      durationHours = Math.max(durationHours, overdueH); reason = waitReason;
    } else if (kind === 'ok') {
      kind = 'waiting'; startedAt = incoming.updatedAt; durationHours = overdueH; reason = waitReason;
    }
  }

  const stuckDept = deptName(task.departmentId, state.departments);
  return { ...base, level, kind, reason, startedAt, durationHours, waitDeliverDept, waitItem, waitContact, stuckDept, downstreamDepts };
}

export function deriveAllRisks(state: AppState): DerivedRisk[] {
  return state.tasks
    .map((t) => deriveTaskRisk(t, state))
    .filter((r) => r.level !== 'green');
}

// 项目级汇总
export interface ProjectSummary {
  project: Project;
  taskCount: number;
  progress: number;
  red: number;
  yellow: number;
  pendingApprovals: number;
  blocker: string;
  owner: string;
}

export function summarizeProject(project: Project, state: AppState, risks: DerivedRisk[]): ProjectSummary {
  const tasks = state.tasks.filter((t) => t.projectId === project.id);
  const done = tasks.filter((t) => t.status === 'done').length;
  const progress = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  const ids = new Set(tasks.map((t) => t.id));
  const pr = risks.filter((r) => ids.has(r.task.id));
  const red = pr.filter((r) => r.level === 'red').length;
  const yellow = pr.filter((r) => r.level === 'yellow').length;
  const pendingApprovals = state.approvals.filter((a) => a.projectId === project.id && a.status === 'pending').length;
  const blocker = pr.sort((a, b) => levelRank[b.level] - levelRank[a.level])[0]?.reason ?? '无阻塞';
  return { project, taskCount: tasks.length, progress, red, yellow, pendingApprovals, blocker, owner: project.owner };
}

export function projectRiskLevel(s: ProjectSummary): RiskLevel {
  if (s.red > 0) return 'red';
  if (s.yellow > 0) return 'yellow';
  return 'green';
}

// ---------- 部门视角可见性过滤 ----------
export function isGlobalView(view: string): boolean {
  return view === 'pmo';
}

// 任务是否与某部门视角相关（属于该部门，或本项目存在涉及该部门的交接）
export function taskRelevant(t: Task, view: string, state: AppState): boolean {
  if (isGlobalView(view)) return true;
  if (t.departmentId === view) return true;
  return state.handoffs.some(
    (h) => h.projectId === t.projectId && (h.deliverDeptId === view || h.receiveDeptId === view),
  );
}

export function handoffRelevant(h: Handoff, view: string): boolean {
  return isGlobalView(view) || h.deliverDeptId === view || h.receiveDeptId === view;
}

export function openHandoffs(state: AppState): Handoff[] {
  return state.handoffs.filter((h) => h.status !== 'done');
}

export interface DeptPairStat {
  projectId: string;
  deliverDeptId: string;
  deliverDept: string;
  receiveDeptId: string;
  receiveDept: string;
  total: number;
  open: number;
  overdue: number;
  red: number;
  yellow: number;
  avgWaitHours: number;
  items: string[];
}

// 部门对阻塞分布（按当前配置部门动态统计）
export function deptPairStats(state: AppState): DeptPairStat[] {
  const map = new Map<string, DeptPairStat>();
  for (const h of state.handoffs) {
    const key = `${h.projectId}|${h.deliverDeptId}|${h.receiveDeptId}`;
    let g = map.get(key);
    if (!g) {
      g = {
        projectId: h.projectId,
        deliverDeptId: h.deliverDeptId,
        deliverDept: deptName(h.deliverDeptId, state.departments),
        receiveDeptId: h.receiveDeptId,
        receiveDept: deptName(h.receiveDeptId, state.departments),
        total: 0, open: 0, overdue: 0, red: 0, yellow: 0, avgWaitHours: 0, items: [],
      };
      map.set(key, g);
    }
    g.total++;
    if (h.status !== 'done') {
      g.open++;
      const oh = handoffWaitHours(h);
      if (oh > 0) g.overdue++;
      const lv = handoffLevel(h);
      if (lv === 'red') g.red++;
      else if (lv === 'yellow') g.yellow++;
    }
    if (!g.items.includes(h.item)) g.items.push(h.item);
  }
  const arr = [...map.values()];
  for (const g of arr) {
    const overdueHours = state.handoffs
      .filter((h) => h.projectId === g.projectId && h.deliverDeptId === g.deliverDeptId && h.receiveDeptId === g.receiveDeptId && h.status !== 'done' && handoffWaitHours(h) > 0)
      .map(handoffWaitHours);
    g.avgWaitHours = overdueHours.length ? overdueHours.reduce((a, b) => a + b, 0) / overdueHours.length : 0;
  }
  return arr.sort((a, b) => b.overdue - a.overdue || b.red - a.red);
}

// ---------- 组队推荐引擎 ----------
export interface CandidateEval {
  candidate: Candidate;
  score: number; // 加权技能覆盖得分
  coveredSkills: string[];
  reasons: string[];
  matchedKeywords?: string[];
  roleTendency?: string;
  confidence?: number;
  unknownTags?: string[];
  complement?: string[]; // 相对在册成员的补充技能
  overlapsMembers?: string[]; // 与在册成员重叠的技能
  missingHigh?: string[]; // 未覆盖的复盘优先(≥1.2)技能
}
export interface Verdict {
  green: CandidateEval[]; // 推荐
  red: CandidateEval[]; // 否决：技能重复/冗余
  yellow: CandidateEval[]; // 警告：缺口/低权重
}

export function parseCandidateLine(line: string): Candidate | null {
  const s = line.trim();
  if (!s) return null;
  const idx = s.search(/[：:]/);
  const name = (idx >= 0 ? s.slice(0, idx) : s).trim();
  const rest = idx >= 0 ? s.slice(idx + 1) : '';
  const a = analyzeCandidate(rest || s);
  return { name, raw: s, skills: a.skills, locked: false, matchedKeywords: a.matchedKeywords, roleTendency: a.roleTendency, confidence: a.confidence, unknownTags: a.unknownTags };
}

// 同义词 / 岗位词 → 规范技能桶（宽容匹配）。
// tags：命中任一关键词就产出的主标签；extra：仅当明确提到对应语言/技术词时才追加的标签。
interface ExtraTag { tag: string; keys: string[] }
interface Bucket { keys: string[]; tags: string[]; role: string; extra?: ExtraTag[] }
const SKILL_BUCKETS: Bucket[] = [
  { keys: ['项目经理', '项目管理', '带项目', '管进度', '排期', '统筹', '计划', 'pm', '进度管理'], tags: ['项目管理'], role: '项目管理' },
  { keys: ['后端', '服务端', '写接口', '接口开发', '后台', 'java', 'spring', 'go语言', 'golang', 'go'], tags: ['后端'], role: '研发', extra: [{ tag: 'Java', keys: ['java', 'spring'] }, { tag: 'Go', keys: ['go语言', 'golang', 'go'] }] },
  { keys: ['python', 'django', 'flask', '爬虫'], tags: ['Python'], role: '研发' },
  { keys: ['前端', '页面', 'react', 'vue', '小程序'], tags: ['前端'], role: '研发', extra: [{ tag: 'React', keys: ['react'] }, { tag: 'Vue', keys: ['vue'] }] },
  { keys: ['ui', '设计', '原型', '海报', '交互', '视觉', '切图'], tags: ['UI'], role: '设计' },
  { keys: ['测试', '测过', '用例', 'qa', '质保', '功能测试', '回归'], tags: ['测试'], role: '测试' },
  { keys: ['自动化', '脚本测试', '自动化测试'], tags: ['自动化'], role: '测试' },
  { keys: ['运维', '部署', '服务器', '环境', 'k8s', '容器', '上线', 'sre', 'linux'], tags: ['运维', '部署'], role: '运维', extra: [{ tag: 'K8s', keys: ['k8s'] }] },
  { keys: ['数据库', 'mysql', 'sql', 'oracle', 'redis', 'pg'], tags: ['数据库'], role: '数据' },
  { keys: ['数据', '报表', 'excel', '数据看板', '指标', '埋点', '数据校验'], tags: ['数据分析'], role: '数据' },
  { keys: ['运营', '增长', '拉新', '留存', '裂变', '公众号', '文案', '推文'], tags: ['运营', '文案'], role: '运营' },
  { keys: ['需求', '需求文档', '文档', '产品', 'prd', '评审'], tags: ['需求'], role: '产品' },
];
// 短英文标签需整词匹配，避免 'go' 命中 'logo'、'ui' 命中 'build'
const WORDY = new Set(['go', 'ui', 'sql', 'pg', 'pm', 'qa']);
function textHit(text: string, low: string, key: string): boolean {
  if (/^[a-z0-9]+$/.test(key)) {
    if (WORDY.has(key)) return new RegExp(`(?:^|[^a-z0-9])${key}(?:[^a-z0-9]|$)`, 'i').test(text);
    return low.includes(key);
  }
  return text.includes(key);
}
// 从经历串里剥离噪声词，得到「未识别经历」候选片段
function leftoverTokens(text: string, matched: string[]): string[] {
  let t = text;
  for (const m of matched) t = t.split(m).join(' ');
  return t.split(/[\s,，、;；/.()（）【】]+/)
    .map((x) => x.trim().replace(/^[的了和与之及在有做过参与负责会熟悉擅长]+|^[的了和与之及在有做过参与负责会熟悉擅长]+$/g, ''))
    .filter((x) => x.length >= 2 && !/^\d+$/.test(x))
    .slice(0, 6);
}

export interface CandidateAnalysis {
  skills: string[];
  matchedKeywords: string[];
  roleTendency: string;
  confidence: number;
  unknownTags: string[];
}
export function analyzeCandidate(text: string): CandidateAnalysis {
  const low = text.toLowerCase();
  const skills: string[] = [];
  const matchedKeywords: string[] = [];
  const roleCount = new Map<string, number>();
  let hitBuckets = 0;
  for (const b of SKILL_BUCKETS) {
    const hitKeys = b.keys.filter((k) => textHit(text, low, k));
    if (hitKeys.length) {
      hitBuckets++;
      for (const tg of b.tags) if (!skills.includes(tg)) skills.push(tg);
      // 语言/技术标签：仅当文本明确提到对应词才追加（写“后端”不带 Java/Go、写“前端”不带 React/Vue、写“运维”不带 K8s）
      for (const ex of b.extra ?? []) {
        const exHit = ex.keys.filter((k) => textHit(text, low, k));
        if (exHit.length && !skills.includes(ex.tag)) {
          skills.push(ex.tag);
          for (const k of exHit) if (!matchedKeywords.includes(k)) matchedKeywords.push(k);
        }
      }
      for (const k of hitKeys) if (!matchedKeywords.includes(k)) matchedKeywords.push(k);
      roleCount.set(b.role, (roleCount.get(b.role) ?? 0) + hitKeys.length);
    }
  }
  let roleTendency = '';
  let maxN = 0;
  for (const [r, n] of roleCount) if (n > maxN) { maxN = n; roleTendency = r; }
  if (!roleTendency) roleTendency = skills.length ? '综合' : '未定';
  const rawUnknown = leftoverTokens(text, matchedKeywords);
  const unknownTags = rawUnknown.filter((x) => !x.includes('：') && !x.includes(':'));
  const confidence = skills.length === 0 ? 0.2 : Math.min(0.95, 0.4 + hitBuckets * 0.12 + matchedKeywords.length * 0.03 + Math.max(0, 4 - unknownTags.length) * 0.03);
  return { skills, matchedKeywords, roleTendency, confidence: Math.round(confidence * 100) / 100, unknownTags };
}

export function extractSkills(text: string): string[] {
  return analyzeCandidate(text).skills;
}

export function recommendTeam(
  candidates: Candidate[],
  weights: Weight[],
  members: Member[],
): Verdict {
  const wmap = new Map(weights.map((w) => [w.skill, w.weight]));
  const teamSkills = new Set(candidates.flatMap((c) => c.skills));
  const memberSkillCount = new Map<string, number>();
  for (const m of members) for (const s of m.skills) memberSkillCount.set(s, (memberSkillCount.get(s) ?? 0) + 1);

  const memberSkills = new Set(memberSkillCount.keys());
  const highWeights = weights.filter((w) => w.weight >= 1.2).map((w) => w.skill);

  const evals: CandidateEval[] = candidates.map((c) => {
    const covered = c.skills;
    let score = 0;
    for (const s of covered) score += wmap.get(s) ?? 1;
    const complement = covered.filter((s) => !memberSkills.has(s));
    const overlapsMembers = covered.filter((s) => memberSkills.has(s));
    const missingHigh = highWeights.filter((s) => !covered.includes(s));
    return {
      candidate: c, score, coveredSkills: covered, reasons: [] as string[],
      matchedKeywords: c.matchedKeywords, roleTendency: c.roleTendency, confidence: c.confidence, unknownTags: c.unknownTags,
      complement, overlapsMembers, missingHigh,
    };
  });

  const green: CandidateEval[] = [];
  const red: CandidateEval[] = [];
  const yellow: CandidateEval[] = [];
  for (const ev of evals) {
    const covered = ev.coveredSkills;
    if (covered.length === 0) {
      yellow.push({ ...ev, reasons: [`未解析到有效技能标签，需人工确认（原始：${ev.candidate.raw || '—'}）`] });
      continue;
    }
    // 否决：与「现有某接口人」或「另一位候选」技能完全重复，且无任何补充
    const dupMember = members.find((m) => covered.every((s) => m.skills.includes(s)));
    const dupCand = candidates.find((o) => o !== ev.candidate && covered.every((s) => o.skills.includes(s)));
    if ((ev.complement?.length ?? 0) === 0 && (dupMember || dupCand)) {
      const who = dupCand ? `候选「${dupCand.name}」` : `现有接口人「${dupMember!.name}」`;
      const extra = dupCand && dupMember ? `；亦与现有接口人「${dupMember.name}」重叠` : '';
      red.push({ ...ev, reasons: [`与${who}技能重复（重复标签：${covered.join('、')}）${extra}，无补充能力，暂不推荐`] });
      continue;
    }
    // 同名分支：候选与现有接口人同名且技能有重叠 → 视为重复登记（不削弱“全部被覆盖才否决”核心规则）
    const sameName = members.find((m) => m.name === ev.candidate.name);
    const nameOverlap = sameName ? covered.filter((s) => sameName.skills.includes(s)) : [];
    if (sameName && nameOverlap.length) {
      red.push({ ...ev, reasons: [`与现有接口人「${sameName.name}」同名且技能重复（重复标签：${nameOverlap.join('、')}），视为重复登记，暂不推荐`] });
      continue;
    }
    const boost = covered.filter((s) => (wmap.get(s) ?? 1) >= 1.2);
    const reasons: string[] = [`覆盖所需技能：${covered.join('、')}`];
    if (ev.complement && ev.complement.length) reasons.push(`与现有接口人互补：${ev.complement.join('、')}（在册成员暂缺）`);
    else reasons.push(`与现有成员重叠：${(ev.overlapsMembers ?? []).join('、') || '无'}`);
    if (boost.length) reasons.push(`命中复盘优先技能：${boost.join('、')}（权重 ≥ 1.2，优先采纳）`);
    if (ev.missingHigh && ev.missingHigh.length) reasons.push(`尚可补强：缺 ${ev.missingHigh.join('、')}`);
    green.push({ ...ev, reasons });
  }

  // 警告 / 缺口区：候选池未覆盖的高权重技能 + 单点提示（单人输入也不留空）
  const missingPool = weights.filter((w) => !teamSkills.has(w.skill) && w.weight >= 1.05).map((w) => w.skill);
  const gapReasons: string[] = [];
  if (missingPool.length) gapReasons.push(`候选池仍缺高权重技能：${missingPool.map((s) => `「${s}」`).join('、')}（可再补招或内部调配）`);
  else gapReasons.push('候选池已覆盖全部高权重技能，暂无技能缺口');
  if (candidates.length === 1) gapReasons.push('仅 1 位候选人，样本单一：建议多录入几位，以降低单点依赖并让冗余判定更可靠');
  yellow.push({
    candidate: { name: '缺口提示', raw: '', skills: missingPool, locked: false },
    score: 0, coveredSkills: missingPool, reasons: gapReasons,
  });

  const byScore = (a: CandidateEval, b: CandidateEval) => b.score - a.score;
  return { green: green.sort(byScore), red, yellow };
}

export function coverageMatrix(
  members: Member[],
  candidates: Candidate[],
  weights: Weight[],
): { skills: string[]; rows: { name: string; cells: Record<string, number> }[] } {
  const wmap = new Map(weights.map((w) => [w.skill, w.weight]));
  const skills = [...new Set([...members.flatMap((m) => m.skills), ...candidates.flatMap((c) => c.skills)])].sort(
    (a, b) => (wmap.get(b) ?? 1) - (wmap.get(a) ?? 1),
  );
  const rows = [...members.map((m) => ({ kind: 'member', obj: m }) as const),
    ...candidates.map((c) => ({ kind: 'candidate', obj: c }) as const)].map(({ obj }) => {
    const own = new Set(obj.skills);
    const cells: Record<string, number> = {};
    for (const s of skills) cells[s] = own.has(s) ? 1 : 0;
    return { name: obj.name, cells };
  });
  return { skills, rows };
}

// 技能缺口：团队/成员未覆盖的高权重技能
export function skillGaps(state: AppState): { skill: string; weight: number }[] {
  const wmap = new Map(state.weights.map((w) => [w.skill, w.weight]));
  const covered = new Set(state.members.flatMap((m) => m.skills));
  return state.weights
    .filter((w) => !covered.has(w.skill))
    .map((w) => ({ skill: w.skill, weight: wmap.get(w.skill) ?? 1 }))
    .sort((a, b) => b.weight - a.weight);
}

export function idPrefix(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}

// ── 复盘反哺显性化：权重「优先」判定（派生自 weight 值，不改表结构）──
// 阈值 1.2：复盘应用后目标技能升到 1.5，据此在画像/组队中标注「本轮按复盘权重优先」。
export const BOOST_THRESHOLD = 1.2;
export function isBoostedWeight(w: number): boolean {
  return w >= BOOST_THRESHOLD;
}
export function boostedSkills(weights: Weight[]): string[] {
  return weights.filter((w) => isBoostedWeight(w.weight)).map((w) => w.skill);
}

// ── 线程 → 交接「阻塞摘要」派生（不落冗余字段，避免双写不一致；实时由消息计算）──
export interface ThreadBlockingSummary {
  text: string; // 最新阻塞摘要（含 阻塞原因/需谁交付/截止时间/紧急提醒）
  level: RiskLevel; // urgent 或交接超时即红，否则黄
  time: string; // 摘要来源消息时间
  signals: string[]; // 结构化标签命中项，便于 UI 标注
  taskId?: string; // 摘要关联到的任务（如有）
}

// 找到绑定某交接的「进行中」线程，按结构化标签聚合出最新阻塞摘要。
export function threadBlockingSummary(state: AppState, handoffId: string): ThreadBlockingSummary | null {
  const ths = state.threads.filter((t) => t.handoffId === handoffId && t.status === 'open' && !t.archived);
  if (!ths.length) return null;
  // 取各线程内最后一条带阻塞类标签的消息（blockReason/needDeliver/deadline/urgent）
  let picked: { msg: ThreadMessage; thread: HandoffThread } | null = null;
  const tagSet = new Set(['blockReason', 'needDeliver', 'deadline', 'urgent']);
  for (const th of ths) {
    for (const m of th.messages) {
      if (!m.tags.some((t) => tagSet.has(t))) continue;
      if (!picked || new Date(m.ts) > new Date(picked.msg.ts)) picked = { msg: m, thread: th };
    }
  }
  if (!picked) return null;
  const { msg } = picked;
  const signals: string[] = [];
  const parts: string[] = [];
  if (msg.tags.includes('blockReason')) { signals.push('阻塞原因'); parts.push(`阻塞：${msg.text}`); }
  if (msg.tags.includes('needDeliver') && msg.needDeliverDeptId) {
    signals.push('需谁交付');
    parts.push(`需 ${deptName(msg.needDeliverDeptId, state.departments)} 交付`);
  }
  if (msg.tags.includes('deadline') && msg.deadline) { signals.push('截止时间'); parts.push(`截止 ${fmtTime(msg.deadline)}`); }
  if (msg.tags.includes('urgent')) { signals.push('紧急提醒'); parts.push('⚠ 紧急'); }
  if (!parts.length) parts.push(msg.text);
  const h = state.handoffs.find((x) => x.id === handoffId);
  const overdue = h ? handoffWaitHours(h) > 0 : false;
  const level: RiskLevel = msg.tags.includes('urgent') || overdue ? 'red' : 'yellow';
  return { text: parts.join('；'), level, time: msg.ts, signals, taskId: msg.taskId };
}

// 绑定交接线程中被结构化消息关联到的任务（用于线程头「关联任务」与摘要落点）。
export function threadLinkedTasks(state: AppState, thread: HandoffThread): Task[] {
  const ids = new Set<string>();
  for (const m of thread.messages) if (m.taskId) ids.add(m.taskId);
  if (thread.handoffId) {
    const h = state.handoffs.find((x) => x.id === thread.handoffId);
    if (h) {
      for (const t of state.tasks) {
        if (t.projectId === h.projectId && t.departmentId === h.receiveDeptId && t.status !== 'done') ids.add(t.id);
      }
    }
  }
  return state.tasks.filter((t) => ids.has(t.id));
}

// 交接接收方 → 下游受影响部门（接收方任务链的后续部门，跨部门视角）。
export function handoffDownstreamDepts(state: AppState, handoff: Handoff): string[] {
  const recvTasks = state.tasks.filter((t) => t.projectId === handoff.projectId && t.departmentId === handoff.receiveDeptId);
  const set = new Set<string>();
  for (const t of recvTasks) {
    for (const d of downstreamTasks(t.id, state.tasks, state.dependencies)) {
      const name = deptName(d.departmentId, state.departments);
      if (name !== '—' && name !== deptName(handoff.receiveDeptId, state.departments)) set.add(name);
    }
  }
  return [...set];
}

// ── 裁决材料自动生成：由交接/线程/风险上下文派生可编辑草稿（默认带入，提交后进跨部门裁决）──
export const RULING_TYPES = ['处理延期', '换接口人', '追加资源', '调整交付顺序'] as const;

export interface RulingDraft {
  handoffId?: string;
  taskId?: string;
  type: string; // 建议裁决动作
  subject: string;
  reason: string;
  stuckDept: string; // 卡在哪个部门（交付方=卡住下游的一方）
  waitingDept: string; // 谁在等待
  waitItem: string; // 等待交接物
  durationText: string; // 持续时长
  downstream: string[]; // 下游受影响部门
  suggestedActions: string[]; // 建议动作清单
  ruler: string; // 默认裁定方
}

// 依据交接（及可选任务）推导建议裁决动作：单点交付方→换接口人；超时红→追加资源；进行中滞后→调整顺序；否则延期。
export function suggestRulingType(state: AppState, handoff: Handoff, derived?: DerivedRisk): string {
  const deliverDept = state.departments.find((d) => d.id === handoff.deliverDeptId);
  const backupCount = deliverDept
    ? deptContactPool(state, deliverDept).size
    : 0;
  const overdue = handoffWaitHours(handoff) > 0;
  if (overdue && backupCount <= 1) return '换接口人';
  if (overdue && handoffLevel(handoff) === 'red') return '追加资源';
  if (derived && derived.kind === 'behind') return '调整交付顺序';
  if (overdue) return '处理延期';
  return '处理延期';
}

// 部门「可交接接口人池」（本人 + 同技能备份），供单点依赖与裁决建议共用。
export function deptContactPool(state: AppState, dept: Department): Set<string> {
  const lead = state.members.find((m) => m.name === dept.contact);
  const names = new Set<string>([dept.contact].filter(Boolean));
  if (lead) {
    for (const m of state.members) {
      if (m.id !== lead.id && m.skills.some((s) => lead.skills.includes(s))) names.add(m.name);
    }
  }
  return names;
}

export function buildRulingDraft(state: AppState, handoffId: string, opts?: { taskId?: string; extraReason?: string }): RulingDraft | null {
  const h = state.handoffs.find((x) => x.id === handoffId);
  if (!h) return null;
  const derived = opts?.taskId ? state.tasks.find((t) => t.id === opts.taskId) : undefined;
  const dRisk = derived ? deriveTaskRisk(derived, state) : undefined;
  const deliver = deptName(h.deliverDeptId, state.departments);
  const waiting = deptName(h.receiveDeptId, state.departments);
  const overdue = handoffWaitHours(h);
  const durationText = overdue > 0 ? `已超时 ${fmtDuration(overdue)}` : `在途 ${fmtDuration(hoursSince(h.updatedAt))}`;
  const downstream = handoffDownstreamDepts(state, h);
  const type = suggestRulingType(state, h, dRisk);
  const summary = threadBlockingSummary(state, h.id);
  const suggestedActions: string[] = [];
  if (type === '换接口人') suggestedActions.push(`为「${deliver}」补招/更换交接接口人`);
  if (type === '追加资源') suggestedActions.push('追加交付资源或加急窗口');
  if (type === '处理延期') suggestedActions.push('顺延接收方排期 2 天并明确新交付点');
  if (type === '调整交付顺序') suggestedActions.push('调整交付顺序，优先解除下游阻塞');
  suggestedActions.push('明确接口人与时间承诺，超时自动升级管理层');
  const reason = [
    `卡在部门：${deliver}（接口人 ${h.contact}）；等待方：${waiting}。`,
    `等待交接物：「${h.item}」；${durationText}。`,
    downstream.length ? `下游受影响部门：${downstream.join('、')}。` : '暂无下游部门受此交接阻塞。',
    summary ? `线程最新摘要：${summary.text}` : '',
    `建议动作：${suggestedActions[0]}。`,
    opts?.extraReason ? opts.extraReason : '',
  ].filter(Boolean).join(' ');
  return {
    handoffId: h.id,
    taskId: opts?.taskId,
    type,
    subject: `${type}：${deliver}→${waiting}「${h.item}」`,
    reason,
    stuckDept: deliver,
    waitingDept: waiting,
    waitItem: h.item,
    durationText,
    downstream,
    suggestedActions,
    ruler: '管理层/PMO',
  };
}
