import { useMemo, useState } from 'react';
import type { Candidate, Department } from '../types';
import { useStore } from '../store';
import {
  boostedSkills, coverageMatrix, parseCandidateLine, recommendTeam, skillGaps,
} from '../logic';
import { Empty, Highlight } from '../ui';

function copy(text: string, okMsg: string, notify: (m: string) => void) {
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => notify(okMsg), () => notify(text));
  else notify(text);
}

export default function Team({ search, notify }: { search: string; notify: (m: string) => void }) {
  const { state, log, addDepartment, patchDepartment, removeDepartment, moveDepartment } = useStore();
  const depts = useMemo(() => [...state.departments].sort((a, b) => a.sort - b.sort), [state.departments]);

  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; contact: string } | null>(null);
  const [text, setText] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);

  // 接口人可交接人数（单点依赖判定）
  const deptAnalysis = useMemo(() => {
    return depts.map((d) => {
      const contactMember = state.members.find((m) => m.name === d.contact);
      const peers = contactMember
        ? state.members.filter((m) => m.id !== contactMember.id && m.skills.some((s) => contactMember.skills.includes(s)))
        : [];
      const names = new Set<string>([contactMember?.name ?? d.contact, ...peers.map((p) => p.name)].filter(Boolean));
      const skills = contactMember?.skills ?? [];
      const count = names.size;
      const level = count <= 1 ? 'red' : count === 2 ? 'yellow' : 'green';
      const handoffsIn = state.handoffs.filter((h) => h.receiveDeptId === d.id && h.status !== 'done').length;
      const handoffsOut = state.handoffs.filter((h) => h.deliverDeptId === d.id && h.status !== 'done').length;
      return { dept: d, contactMember, skills, backup: [...names].filter((n) => n !== d.contact), count, level, handoffsIn, handoffsOut };
    });
  }, [depts, state.members, state.handoffs]);

  const singlePoint = deptAnalysis.filter((a) => a.level !== 'green' && a.dept.enabled);
  const verdict = useMemo(() => recommendTeam(candidates, state.weights, state.members), [candidates, state.weights, state.members]);
  const matrix = useMemo(() => coverageMatrix(state.members, candidates, state.weights), [state.members, candidates, state.weights]);
  const gaps = useMemo(() => skillGaps(state), [state]);
  // 复盘反哺显性化：本轮按复盘权重优先的技能（weight≥1.2），用于画像高亮与推荐排序说明。
  const boosted = useMemo(() => new Set(boostedSkills(state.weights)), [state.weights]);
  const weightOf = (s: string) => state.weights.find((w) => w.skill === s)?.weight ?? 1;

  function addDept() {
    if (!name.trim()) { notify('请填写部门名称'); return; }
    addDepartment(name.trim(), contact.trim() || '待定');
    log('部门', name.trim(), `新增部门「${name.trim()}」`);
    notify(`已新增部门「${name.trim()}」，已出现在看板泳道与视角选项`);
    setName(''); setContact('');
  }
  function saveEdit() {
    if (!editing) return;
    patchDepartment(editing.id, { name: editing.name.trim(), contact: editing.contact.trim() });
    notify(`部门「${editing.name}」已更新`);
    setEditing(null);
  }
  function recruitContact(d: Department, reason: string) {
    const card = [
      '【补招接口人需求卡】',
      `部门：${d.name}`,
      `现状：可交接接口人仅 ${reason}，${d.contact ? `当前接口人 ${d.contact}` : '暂无固定接口人'}，存在单点交接风险。`,
      '职责：作为本部门对外交接接口人，负责需求文档 / 提测包 / 环境窗口 / 测试报告的跨部门流转。',
      '要求：熟悉本部门交付物，具备跨部门沟通与排期能力。',
    ].join('\n');
    copy(card, `「${d.name}」补招接口人需求卡已复制`, notify);
  }
  // 解析后按候选人技能生成可复制补招 JD（结构化技能标签 + 复盘优先技能 + 命中关键词）。
  function recruitCandidate(c: Candidate) {
    const boost = c.skills.filter((s) => boosted.has(s));
    const card = [
      '【补招接口人需求卡（解析生成）】',
      `候选人：${c.name}`,
      `原始经历：${c.raw}`,
      `解析技能标签：${c.skills.length ? c.skills.join('、') : '未解析到技能，需人工确认'}`,
      c.matchedKeywords?.length ? `命中关键词：${c.matchedKeywords.join('、')}` : '',
      c.roleTendency && c.roleTendency !== '未定' ? `角色倾向：${c.roleTendency}` : '',
      typeof c.confidence === 'number' ? `解析置信度：${Math.round(c.confidence * 100)}%` : '',
      c.unknownTags?.length ? `未识别经历（保留待确认）：${c.unknownTags.join('、')}` : '',
      boost.length ? `复盘优先技能：${boost.join('、')}（本轮权重已上调，优先匹配）` : '',
      '职责：承接本部门对外交接（需求文档 / 提测包 / 环境窗口 / 测试报告）的跨部门流转与阻塞跟进。',
    ].filter(Boolean).join('\n');
    copy(card, `「${c.name}」补招需求卡已复制`, notify);
  }

  return (
    <div className="stack">
      <div className="panel">
        <h3>部门配置（可增删改序 / 启停）</h3>
        <p className="hint">看板泳道、部门视角、交接与画像均按此处配置的启用部门动态生成。HR 仅为示例部门，可删除。</p>
        <div className="ho-form mb">
          <input type="text" placeholder="部门名称" value={name} onChange={(e) => setName(e.target.value)} />
          <input type="text" placeholder="接口人（姓名）" value={contact} onChange={(e) => setContact(e.target.value)} />
          <button className="btn sm primary" onClick={addDept}>新增部门</button>
        </div>
        <div className="dept-list">
          {depts.map((d, i) => (
            <div key={d.id} id={`hit-team-${d.id}`} className={`dept-row ${d.enabled ? '' : 'off'}`}>
              <span className="dept-ord">{i + 1}</span>
              {editing?.id === d.id ? (
                <>
                  <input type="text" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} style={{ width: 120 }} />
                  <input type="text" value={editing.contact} onChange={(e) => setEditing({ ...editing, contact: e.target.value })} style={{ width: 100 }} />
                  <button className="btn sm" onClick={saveEdit}>保存</button>
                  <button className="btn sm ghost" onClick={() => setEditing(null)}>取消</button>
                </>
              ) : (
                <>
                  <b className="grow"><Highlight text={d.name} query={search} /></b>
                  <span className="dim small">接口人 <Highlight text={d.contact} query={search} /></span>
                  <button className="btn sm ghost" onClick={() => setEditing({ id: d.id, name: d.name, contact: d.contact })}>改名/接口人</button>
                  <button className="btn sm ghost" onClick={() => patchDepartment(d.id, { enabled: !d.enabled })}>{d.enabled ? '停用' : '启用'}</button>
                  <button className="btn sm ghost" disabled={i === 0} onClick={() => moveDepartment(d.id, -1)}>↑</button>
                  <button className="btn sm ghost" disabled={i === depts.length - 1} onClick={() => moveDepartment(d.id, 1)}>↓</button>
                  <button className="btn sm danger" onClick={() => { removeDepartment(d.id); notify(`已删除部门「${d.name}」及其相关交接`); }}>删除</button>
                </>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="panel">
        <h3>部门接口人能力画像 · 单点依赖</h3>
        <p className="hint">接口人可交接人数（本人 + 同技能备份）≤1 标红，=2 标黄；点击查看其覆盖技能与在/ outgoing 交接。</p>
        {boosted.size > 0 && (
          <div className="boost-callout">
            本轮按复盘权重优先：<b>{[...boosted].join('、')}</b>（权重 ≥ 1.2，已反哺推荐排序与缺口判定；下次生成推荐理由同步体现）
          </div>
        )}
        <div className="grid cards">
          {deptAnalysis.map((a) => (
            <div key={a.dept.id} className={`card ${a.dept.enabled ? '' : 'off'}`} style={{ opacity: a.dept.enabled ? 1 : 0.55 }}>
              <div className="row">
                <b>{a.dept.name}</b>
                {a.dept.enabled ? <span className={`badge ${a.level}`}>{a.level === 'red' ? '单点·红' : a.level === 'yellow' ? '备份薄·黄' : '备份足'}</span> : <span className="badge">已停用</span>}
                <span className="grow" />
                <span className="dim small">可交接 {a.count} 人</span>
              </div>
              <div className="t-meta">
                <span>接口人 {a.contactMember ? a.contactMember.name : `${a.dept.name}（未在册）`}</span>
                <span>入库 {a.handoffsIn} · 出库 {a.handoffsOut}</span>
              </div>
              <div className="chips mt">
                {a.skills.length ? a.skills.map((s) => (
                  <span key={s} className={`chip ${boosted.has(s) ? 'boost' : gaps.find((g) => g.skill === s) ? '' : 'green'}`}>
                    {s}{boosted.has(s) && <em className="w">w{weightOf(s).toFixed(2)}</em>}
                  </span>
                )) : <span className="muted small">无在册接口人技能</span>}
              </div>
              <div className="small dim mt">备份：{a.backup.length ? a.backup.join('、') : '（无备份，单点风险）'}</div>
              {a.dept.enabled && a.level !== 'green' && (
                <button className="btn sm mt" onClick={() => recruitContact(a.dept, a.count <= 1 ? '仅 1 人' : '仅 2 人')}>一键补招接口人</button>
              )}
            </div>
          ))}
        </div>
        {singlePoint.length > 0 && (
          <div className="btnrow mt">
            <span className="badge yellow">单点依赖部门 {singlePoint.length} 个</span>
            <button className="btn sm" onClick={() => copy(singlePoint.map((a) => `${a.dept.name}（接口人 ${a.dept.contact}，可交接 ${a.count} 人）`).join('\n'), '单点依赖部门清单已复制', notify)}>复制清单</button>
          </div>
        )}
      </div>

      <div className="panel">
        <h3>候选接口人解析与评估</h3>
        <p className="hint">每行一人：「姓名：经历」。宽容解析同义/岗位词（如 带项目/写接口/K8s/公众号 → 规范技能，并保留 Python/Java/Go 等语言标签）；未识别词保留为「未识别经历」不丢弃。再结合权重给出推荐 / 警告 / 否决。</p>
        <textarea placeholder={'张三：做过需求与项目管理，会排期\n李雷：写过后端和数据库\n王芳：测试自动化 + 运维部署'} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="btnrow mt">
          <button className="btn primary" onClick={() => {
            const list = text.split('\n').map((l) => l.trim()).filter(Boolean).map(parseCandidateLine).filter((c): c is Candidate => !!c);
            if (!list.length) { notify('未解析到有效候选人'); return; }
            setCandidates(list); notify(`AI 解析完成：${list.length} 位候选人，进入能力评估`);
          }}>千问解析并评估</button>
          {candidates.length > 0 && <button className="btn ghost" onClick={() => { setCandidates([]); setText(''); }}>清空</button>}
        </div>
      </div>

      {candidates.length > 0 && (
        <div className="panel">
          <h3>解析结果 · 结构化技能标签</h3>
          <p className="hint">每位候选人展示：原始经历、解析技能标签、命中关键词、角色倾向、权重/置信度、未识别经历；权重 ≥ 1.2 标注「复盘优先」并参与推荐排序。可一键复制补招需求卡。</p>
          <div className="parse-list">
            {candidates.map((c) => {
              const boost = c.skills.filter((s) => boosted.has(s));
              return (
                <div key={c.name} id={`hit-team-${c.name}`} className="parse-row">
                  <div className="parse-head">
                    <b className="parse-name">{c.name}</b>
                    {c.roleTendency && c.roleTendency !== '未定' && <span className="badge blue">角色倾向 · {c.roleTendency}</span>}
                    {typeof c.confidence === 'number' && (
                      <span className={`badge ${c.confidence >= 0.6 ? 'green' : c.confidence >= 0.4 ? 'yellow' : 'red'}`}>置信度 {Math.round(c.confidence * 100)}%</span>
                    )}
                  </div>
                  <div className="parse-raw muted small">原始经历：{c.raw}</div>
                  <div className="parse-fields">
                    <span className="parse-k">解析技能</span>
                    <span className="chips parse-chips">
                      {c.skills.length
                        ? c.skills.map((s) => <span key={s} className={`chip ${boosted.has(s) ? 'boost' : ''}`}>{s}{boosted.has(s) && <em className="w">复盘优先</em>}<em className="w">w{weightOf(s).toFixed(2)}</em></span>)
                        : <span className="muted small">未解析到技能标签</span>}
                    </span>
                  </div>
                  {!!c.matchedKeywords?.length && (
                    <div className="parse-fields">
                      <span className="parse-k">命中关键词</span>
                      <span className="chips">{c.matchedKeywords.map((k) => <span key={k} className="chip">{k}</span>)}</span>
                    </div>
                  )}
                  {!!c.unknownTags?.length && (
                    <div className="parse-fields">
                      <span className="parse-k">未识别经历</span>
                      <span className="chips">{c.unknownTags.map((k) => <span key={k} className="chip unknown">{k}</span>)}</span>
                      <span className="muted small">已保留不丢弃，可人工补充</span>
                    </div>
                  )}
                  {boost.length > 0 && <span className="badge yellow">本轮复盘优先：{boost.join('、')}</span>}
                  <span className="grow" />
                  <button className="btn sm ghost" onClick={() => recruitCandidate(c)}>复制补招卡</button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {candidates.length > 0 && (
        <>
          <div className="verdict">
            <div className="col green"><div className="col-title" style={{ color: 'var(--green)' }}>推荐（绿）</div>
              {verdict.green.map((ev) => <div key={ev.candidate.name} className="item">
                <b>{ev.candidate.name}</b>
                {ev.roleTendency && ev.roleTendency !== '未定' && <span className="dim small"> · {ev.roleTendency}</span>}
                {typeof ev.confidence === 'number' && <span className="dim small"> · 置信度 {Math.round(ev.confidence * 100)}%</span>}
                {!!ev.complement?.length && <div className="chips mt"><span className="dim small">补充团队：</span>{ev.complement.map((s) => <span key={s} className="chip boost">{s}</span>)}</div>}
                <div className="chips mt">{ev.coveredSkills.map((s) => <span key={s} className={`chip green${boosted.has(s) ? ' boost' : ''}`}>{s}</span>)}</div>
                <p className="small dim mt">{ev.reasons.join('；')}</p>
              </div>)}
              {verdict.green.length === 0 && <Empty text="暂无匹配到补充技能的推荐对象" />}
            </div>
            <div className="col"><div className="col-title" style={{ color: 'var(--yellow)' }}>黄色警告</div>
              {verdict.yellow.map((ev, i) => <div key={i} className="item"><b>{ev.candidate.name}</b><p className="small dim mt">{ev.reasons.join('；')}</p>
                {ev.candidate.skills.length > 0 && ev.candidate.name !== '缺口提示' && <div className="chips mt">{ev.candidate.skills.map((s) => <span key={s} className="chip yellow">{s}</span>)}</div>}
                {ev.candidate.skills.length > 0 && ev.candidate.name !== '缺口提示' && <div className="btnrow mt">{ev.candidate.skills.map((s) => <button key={s} className="btn sm ghost" onClick={() => copy(`【补招接口人】方向：${s}；需求：补齐本部门接口人技能覆盖。`, '补招需求卡已复制', notify)}>补招{s}</button>)}</div>}
              </div>)}
              {verdict.yellow.length === 0 && <Empty text="暂无警告" />}
            </div>
            <div className="col red"><div className="col-title" style={{ color: 'var(--red)' }}>否决（红虚线）</div>
              {verdict.red.map((ev) => <div key={ev.candidate.name} className="item"><b>{ev.candidate.name}</b><div className="chips mt">{ev.coveredSkills.map((s) => <span key={s} className="chip">{s}</span>)}</div><p className="small dim mt">{ev.reasons.join('；')}</p></div>)}
              {verdict.red.length === 0 && <div className="small dim">当前无重复技能，暂不否决</div>}
            </div>
          </div>

          <div className="panel">
            <h3>接口人技能覆盖矩阵</h3>
            <div className="scroll-x">
              <table className="matrix2">
                <thead><tr><th className="sticky">成员 / 候选人</th>{matrix.skills.map((s) => { const w = state.weights.find((x) => x.skill === s)?.weight ?? 1; return <th key={s} className={w >= 1.2 ? 'wkey' : ''}>{s}<span className="w">{w.toFixed(2)}</span></th>; })}</tr></thead>
                <tbody>
                  {matrix.rows.map((r) => (
                    <tr key={r.name} id={`hit-team-${r.name}`}>
                      <th className="sticky"><Highlight text={r.name} query={search} /></th>
                      {matrix.skills.map((s) => { const w = state.weights.find((x) => x.skill === s)?.weight ?? 1; return <td key={s} className={r.cells[s] ? 'hit' : w >= 1.2 ? 'gap' : 'na'}>{r.cells[s] ? '✓' : ''}</td>; })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
