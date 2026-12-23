import { useMemo } from 'react';
import type { RiskLevel } from '../types';
import { useStore } from '../store';
import { deptPairStats, deriveAllRisks, skillGaps, summarizeProject, projectRiskLevel, fmtDuration, handoffWaitHours } from '../logic';
import { Empty, Highlight, LevelBadge } from '../ui';
import { ResourceAllocPanel } from '../ResourceAllocPanel';
import { HealthMapPanel } from '../HealthMapPanel';
import type { Role } from '../types';

interface Props {
  search: string;
  onOpenBoard: (projectId: string) => void;
  onOpenRisks: (level: RiskLevel) => void;
  onOpenRetro: () => void;
  onOpenApprovals: () => void;
  onOpenHandoffs: (deliverId: string, receiveId: string, projectId: string) => void;
  notify: (m: string) => void;
}

export default function Overview({ search, onOpenBoard, onOpenRisks, onOpenRetro, onOpenApprovals, onOpenHandoffs, notify }: Props) {
  const { state } = useStore();
  const risks = useMemo(() => deriveAllRisks(state), [state]);
  const role = state.settings.role as Role;
  const pairStats = useMemo(() => deptPairStats(state), [state]);
  const projectName = (pid: string) => state.projects.find((p) => p.id === pid)?.name ?? pid;

  const searching = search.trim().length > 0;
  const scopes = searching
    ? state.projects
    : (state.settings.activeProjectId === 'all'
      ? state.projects
      : state.projects.filter((p) => p.id === state.settings.activeProjectId));
  const summaries = scopes
    .filter((p) => matchesAny(search, p.name, p.owner, p.period, p.status, p.overview))
    .map((p) => summarizeProject(p, state, risks));

  const red = risks.filter((r) => r.level === 'red').length;
  const yellow = risks.filter((r) => r.level === 'yellow').length;
  const pending = state.approvals.filter((a) => a.status === 'pending').length;
  // 平均等待时长：以「未完成交接」的实际超时时长（未超时计 0）为口径，反映跨部门交接的真实等待压力。
  const openHandoffs = state.handoffs.filter((h) => h.status !== 'done');
  const avgWait = openHandoffs.length
    ? openHandoffs.reduce((s, h) => s + handoffWaitHours(h), 0) / openHandoffs.length
    : 0;
  // 部门对阻塞分布 Top3（按超时条数、红级、平均等待排序，与 deptPairStats 一致）
  const topPairs = pairStats
    .filter((g) => g.open > 0 && (g.overdue > 0 || g.red > 0 || g.yellow > 0))
    .slice(0, 3);
  const currentProjectLabel = state.settings.activeProjectId === 'all' ? '全部项目' : projectName(state.settings.activeProjectId);

  const gaps = skillGaps(state);
  const affected = new Set(risks.flatMap((r) => r.downstream.map((d) => d.id)));

  return (
    <div className="stack">
      {/* ── 治理工作台摘要（首屏顶部，一眼看清红黄/等待/裁决/瓶颈）── */}
      <div className="panel gov-summary">
        <div className="gov-head">
          <div className="row">
            <b>治理摘要</b>
            <span className="grow" />
            <span className="muted small">当前项目：<b style={{ color: 'var(--text)' }}>{currentProjectLabel}</b> · 在途交接 {openHandoffs.length} 条 · 部门 {state.departments.filter((d) => d.enabled).length} 个</span>
          </div>
          <p className="hint">点击红/黄数字跳到风险区并筛选；点击「待裁决」跳到跨部门裁决；点击部门对卡片跳到看板并聚焦该交接。</p>
        </div>
        <div className="gov-metrics">
          <button className="gov-cell clickable tone-red" onClick={() => onOpenRisks('red')} title="跳到跨部门风险 · 红">
            <div className="k">{red}</div>
            <div className="l">红级阻塞（超时/严重）</div>
          </button>
          <button className="gov-cell clickable tone-yellow" onClick={() => onOpenRisks('yellow')} title="跳到跨部门风险 · 黄">
            <div className="k">{yellow}</div>
            <div className="l">黄级阻塞（等待/滞后）</div>
          </button>
          <button className="gov-cell tone-neutral" onClick={() => onOpenHandoffs(topPairs[0]?.deliverDeptId ?? '', topPairs[0]?.receiveDeptId ?? '', topPairs[0]?.projectId ?? '')} disabled={!topPairs.length} title="跳到看板并聚焦最紧急部门对">
            <div className="k">{fmtDuration(avgWait)}</div>
            <div className="l">平均等待时长（在途交接）</div>
          </button>
          <button className="gov-cell clickable tone-accent" onClick={onOpenApprovals} title="跳到跨部门裁决">
            <div className="k">{pending}</div>
            <div className="l">待裁决</div>
          </button>
          <button className="gov-cell clickable tone-neutral" onClick={onOpenRetro} title="跳到复盘与时间线">
            <div className="k">{state.auditLogs.length}</div>
            <div className="l">审计日志条数</div>
          </button>
        </div>
        <div className="gov-top">
          <div className="row">
            <b className="grow" style={{ fontSize: 13 }}>部门对阻塞分布 Top3</b>
            <span className="muted small">按超时/红级排序 · 点击查看交接</span>
          </div>
          {topPairs.length === 0 ? (
            <Empty text="暂无部门对阻塞分布，跨部门交接整体在正常窗口内" />
          ) : (
            <div className="gov-top-list">
              {topPairs.map((g, i) => (
                <button
                  key={`${g.projectId}|${g.deliverDeptId}|${g.receiveDeptId}`}
                  className="gov-top-row clickable"
                  onClick={() => onOpenHandoffs(g.deliverDeptId, g.receiveDeptId, g.projectId)}
                >
                  <span className="rank">{i + 1}</span>
                  <span className="pair">{g.deliverDept} <span className="arrow">→</span> {g.receiveDept}</span>
                  <span className="proj-tag">{projectName(g.projectId)}</span>
                  <span className="grow" />
                  {g.red > 0 && <span className="badge red">红 {g.red}</span>}
                  {g.yellow > 0 && <span className="badge yellow">黄 {g.yellow}</span>}
                  {g.overdue > 0 && <span className="muted small">超时 {g.overdue} · 均等待 {fmtDuration(g.avgWaitHours)}</span>}
                  {g.red === 0 && g.yellow === 0 && g.overdue === 0 && <span className="badge green">正常</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <h2 className="section-title">项目概览 <span className="hint">点卡片进入看板 · 点红/黄数字跳到风险区并筛选</span></h2>
      <div className="grid cards">
        {summaries.map((s) => {
          const lvl = projectRiskLevel(s);
          return (
            <div key={s.project.id} id={`hit-overview-${s.project.id}`} className="card clickable proj-card" onClick={() => onOpenBoard(s.project.id)}>
              <div className="row">
                <b><Highlight text={s.project.name} query={search} /></b>
                <span className="grow" />
                <LevelBadge level={lvl} />
              </div>
              <div className="small dim mt"><Highlight text={s.project.overview} query={search} /></div>
              <div className={`bar ${lvl} mt`}><i style={{ width: `${s.progress}%` }} /></div>
              <div className="proj-meta">
                <span className="pm"><i>进度</i><b>{s.progress}%</b></span>
                <span className="pm"><i>负责人</i><Highlight text={s.owner} query={search} /></span>
                <span className="pm"><i>周期</i>{s.project.period}</span>
                <span className="pm"><i>状态</i>{s.project.status}</span>
              </div>
              <div className="btnrow mt">
                <button className="btn sm" style={{ color: 'var(--red)' }} onClick={(e) => { e.stopPropagation(); onOpenRisks('red'); }}>红 {s.red}</button>
                <button className="btn sm" style={{ color: 'var(--yellow)' }} onClick={(e) => { e.stopPropagation(); onOpenRisks('yellow'); }}>黄 {s.yellow}</button>
                <span className="badge">{s.pendingApprovals} 待裁决</span>
                <span className="grow" />
                <button className="btn sm ghost" onClick={(e) => { e.stopPropagation(); onOpenBoard(s.project.id); }}>进入看板 →</button>
              </div>
              <div className="proj-blocker"><span className="pb-k">当前阻塞</span>{s.blocker}</div>
            </div>
          );
        })}
        {summaries.length === 0 && <Empty text="没有匹配的项目" />}
      </div>

      <h2 className="section-title">组织交接健康度与瓶颈图谱 <span className="hint">自动识别高频阻塞部门对 / 单点瓶颈接口人 / 最易超时交接物 · 评分与 Top3 建议 · 一键生成治理规则或补招卡草稿（管理层）</span></h2>
      <HealthMapPanel notify={notify} />

      <h2 className="section-title">多部门资源分配推演 <span className="hint">多条交接争抢同一接口人 / 同一接收窗口时，AI 生成 2-3 套分配方案供管理层对比 · 选择后回写排期/接口人并记审计</span></h2>
      <ResourceAllocPanel />

      <h2 className="section-title">部门对阻塞分布 <span className="hint">按配置部门动态统计跨部门交接积压 · 点卡片跳到看板查看该部门对交接</span></h2>
      <div className="grid cards">
        {pairStats.length === 0 && <Empty text="暂无跨部门交接，部门对阻塞分布为空" />}
        {pairStats.map((g) => (
          <div
            key={`${g.projectId}|${g.deliverDeptId}|${g.receiveDeptId}`}
            className="card clickable pair-card"
            onClick={() => onOpenHandoffs(g.deliverDeptId, g.receiveDeptId, g.projectId)}
          >
            <div className="row">
              <b className="grow">{g.deliverDept} <span className="arrow">→</span> {g.receiveDept}</b>
              {g.red > 0 ? <span className="badge red">红 {g.red}</span> : g.yellow > 0 ? <span className="badge yellow">黄 {g.yellow}</span> : <span className="badge green">正常</span>}
            </div>
            <div className="t-meta">
              <span>项目 {projectName(g.projectId)}</span>
              <span>未交付 {g.open}/{g.total}</span>
              <span>超时 {g.overdue}</span>
              {g.avgWaitHours > 0 && <span>平均等待 {fmtDuration(g.avgWaitHours)}</span>}
            </div>
            <div className="chips mt">{g.items.map((it) => <span key={it} className="tag">{it}</span>)}</div>
          </div>
        ))}
      </div>

      {role === 'hr' && (
        <>
          <h2 className="section-title">HR 视角 · 成员负载与技能缺口</h2>
          <div className="grid cards">
            <div className="panel">
              <h3>成员负载</h3>
              <div className="stack mt">
                {state.members.map((m) => (
                  <div key={m.id}>
                    <div className="row small"><span className="grow"><Highlight text={`${m.name} · ${m.role}`} query={search} /></span><span className="dim">{m.load}%</span></div>
                    <div className="bar"><i style={{ width: `${m.load}%`, background: m.load > 80 ? 'var(--red)' : m.load > 60 ? 'var(--yellow)' : 'var(--accent)' }} /></div>
                  </div>
                ))}
              </div>
            </div>
            <div className="panel">
              <h3>技能缺口</h3>
              <div className="mt">
                {gaps.length ? gaps.map((g) => <span key={g.skill} className="badge yellow" style={{ margin: '0 6px 6px 0' }}>{g.skill} · 权重 {g.weight.toFixed(2)}</span>) : <Empty text="无明显高权重缺口" />}
              </div>
              <h3 className="mt">阻塞影响</h3>
              <div className="small dim mt">受阻塞/等待前置影响的任务：<b style={{ color: 'var(--yellow)' }}>{affected.size}</b> 个</div>
              <button className="btn sm mt" onClick={onOpenRetro}>去复盘反哺权重 →</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function matchesAny(q: string, ...f: (string | undefined)[]) {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return f.some((x) => x && x.toLowerCase().includes(s));
}
