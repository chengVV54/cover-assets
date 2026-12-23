// AI 主动协商代理 UI：在绑定线程内呈现可解释协商卡片 + 一键发送提案 + 对方接受/修改/升级，
// 状态回写线程与交接，全部写回需人工确认（二次点击）并追加审计；未确认不改动任何业务数据。
import { useState } from 'react';
import type { Handoff, HandoffThread } from './types';
import { addApproval, useStore } from './store';
import { fmtDuration, fmtTime, handoffWaitHours } from './logic';
import { aiLevelToRisk, predictHandoffRisk } from './ai';
import { LevelBadge } from './ui';
import {
  NEGOTIATION_LABEL, acceptNegotiation, buildProposal, escalateNegotiation, isHighRiskOverdue,
  modifyNegotiation, sendProposal,
} from './negotiation';
import type { NegotiationWriteback } from './negotiation';

type Pending = null | 'send' | 'accept' | 'modify' | 'escalate';

export function NegotiationAgent({ h, thread, canEdit, canSpeak, sender, senderDeptId, notify }: {
  h: Handoff;
  thread: HandoffThread;
  canEdit: boolean;
  canSpeak: boolean;
  sender: string;
  senderDeptId?: string;
  notify: (m: string) => void;
}) {
  const { state, patchThread, addThreadMessage, patchHandoff, update, log } = useStore();
  const [pending, setPending] = useState<Pending>(null);
  const [modNote, setModNote] = useState('');

  if (!isHighRiskOverdue(state, h)) return null;

  const neg = thread.negotiation;
  const pred = predictHandoffRisk(state, h);
  const wait = handoffWaitHours(h);
  const proposal = buildProposal(state, h);

  function commit(wb: NegotiationWriteback) {
    patchThread(thread.id, { negotiation: wb.negotiation });
    addThreadMessage(thread.id, { sender, senderDeptId, text: wb.message.text, tags: wb.message.tags, deadline: wb.handoffPatch ? wb.negotiation.proposedDueDate : undefined });
    if (wb.handoffPatch) patchHandoff(h.id, wb.handoffPatch);
    if (wb.createApproval) {
      update((s) => addApproval(s, {
        projectId: h.projectId, requester: sender, handoffId: h.id,
        type: wb.createApproval!.type, subject: `【AI协商升级】${wb.createApproval!.subject}`, reason: wb.createApproval!.reason,
      }));
    }
    log('线程', h.item, wb.audit, h.projectId);
  }

  function run(kind: Exclude<Pending, null>) {
    if (kind === 'send') {
      const wb = sendProposal(state, h, sender);
      commit(wb);
      notify('已在线程发出「协商提案」消息并记录审计，等待对方接受/修改/升级');
    } else if (kind === 'accept') {
      const wb = acceptNegotiation(state, h, thread, sender);
      commit(wb);
      notify(`已接受顺延：交接「${h.item}」新交付时间回写为 ${fmtTime(wb.negotiation.proposedDueDate)}，并记录审计`);
    } else if (kind === 'modify') {
      if (!modNote.trim()) { notify('请填写修改意见'); return; }
      const wb = modifyNegotiation(state, h, thread, sender, modNote.trim());
      commit(wb);
      setModNote('');
      notify('已追加协商记录（未改动交接），可继续协商或升级裁决');
    } else if (kind === 'escalate') {
      const wb = escalateNegotiation(state, h, thread, sender, modNote.trim() || undefined);
      commit(wb);
      setModNote('');
      notify('已升级：生成跨部门裁决草稿并写入审计，可在「跨部门裁决」确认');
    }
    setPending(null);
  }

  const showActions = !neg || neg.status === 'proposed' || neg.status === 'modified';

  return (
    <div className={`neg-card ${neg ? neg.status : 'idle'}`}>
      <div className="neg-h">
        <span className="ai-chip">AI 主动协商代理</span>
        <b>高风险超时交接</b>
        <LevelBadge level={aiLevelToRisk(pred.level)}>{pred.level === 'high' ? '高风险' : pred.level === 'medium' ? '中风险' : '低风险'}</LevelBadge>
        <span className="neg-base">已超时 {fmtDuration(wait)} · 建议顺延 {proposal.adjustHours}h</span>
        {neg && <span className={`neg-badge ${neg.status}`}>{NEGOTIATION_LABEL[neg.status]}</span>}
      </div>

      {!neg && (
        <div className="neg-preview">
          <div className="neg-line"><em>交付方承诺</em>{proposal.delivererCommit}</div>
          <div className="neg-line"><em>接收方选项</em>① {proposal.options.accept} ② {proposal.options.modify} ③ {proposal.options.escalate}</div>
          <div className="neg-line"><em>依据</em>{proposal.reasons.slice(0, 3).join('；')}</div>
        </div>
      )}

      {neg && (
        <div className="neg-body">
          <div className="neg-line"><em>交付方承诺</em>{neg.proposalText}</div>
          <div className="neg-line"><em>建议交付</em>{fmtTime(neg.proposedDueDate)}（+{neg.adjustHours}h）</div>
          {neg.responses.length > 0 && (
            <div className="neg-resp">
              <em>协商记录</em>
              <ul>
                {neg.responses.map((r, i) => (
                  <li key={i} className={`neg-rrole-${r.action}`}>
                    <b>{r.by}</b>·{r.action === 'accept' ? '接受' : r.action === 'modify' ? '提出修改' : '升级'}：{r.note}
                    <span className="muted small"> {fmtTime(r.ts)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {neg.status === 'accepted' && <div className="neg-ok">✓ 接收方已接受顺延，交接排期已回写（可在看板查看），审计已记录。</div>}
          {neg.status === 'escalated' && <div className="neg-warn">⚠ 已升级管理层裁决，已生成裁决草稿，等待 PMO 在「跨部门裁决」裁定。</div>}
        </div>
      )}

      {/* 操作区 */}
      {!neg && (
        !canSpeak ? <div className="neg-lock">当前身份仅可查看，无法发起协商</div>
          : pending === 'send'
            ? <div className="neg-confirm"><span>确认发送协商提案？将以消息写入线程并记录审计（不改动交接）。</span>
              <div className="btnrow"><button className="btn sm primary" onClick={() => run('send')}>确认发送</button><button className="btn sm ghost" onClick={() => setPending(null)}>取消</button></div></div>
            : <div className="neg-actions"><button className="btn sm primary" onClick={() => setPending('send')}>一键发送协商提案</button></div>
      )}

      {showActions && neg && (neg.status === 'proposed' || neg.status === 'modified') && (
        <>
          {pending === 'modify' && (
            <textarea className="neg-note" rows={2} placeholder="填写你方可接受的交付时间 / 范围（修改意见）…" value={modNote} onChange={(e) => setModNote(e.target.value)} />
          )}
          {pending ? (
            <div className="neg-confirm">
              <span>
                {pending === 'accept' && '确认接受顺延？将回写交接交付时间/状态并记录审计。'}
                {pending === 'modify' && '确认提交修改意见？仅追加协商记录，不改动交接。'}
                {pending === 'escalate' && '确认升级？将生成跨部门裁决草稿并记录审计（不改交接）。'}
              </span>
              <div className="btnrow">
                <button className="btn sm primary" onClick={() => run(pending)}>确认</button>
                <button className="btn sm ghost" onClick={() => { setPending(null); setModNote(''); }}>取消</button>
              </div>
            </div>
          ) : (
            <div className="neg-actions">
              {canEdit && <button className="btn sm primary" onClick={() => setPending('accept')}>接受顺延</button>}
              {canSpeak && <button className="btn sm" onClick={() => setPending('modify')}>提出修改</button>}
              {canEdit && <button className="btn sm ghost" onClick={() => setPending('escalate')}>升级裁决</button>}
            </div>
          )}
        </>
      )}

      {showActions === false && neg && (neg.status === 'accepted' || neg.status === 'escalated') && (
        <div className="neg-foot muted small">本轮协商已闭环：{NEGOTIATION_LABEL[neg.status]}。如需再次协商，可在新消息中继续。</div>
      )}

      <div className="neg-tip">提案与状态均以可解释卡片 / 线程消息标签展示；写回需人工确认，未参与部门不可发言或回写。</div>
    </div>
  );
}
