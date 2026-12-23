// AI 主动治理统一卡片：确保看板交接行 / 线程头部 / 风险卡抽屉 / 复盘规则四处风格与字段一致。
// 每条卡片固定呈现：结论（等级+得分）、理由、影响范围、建议动作、可应用/采纳按钮（人工确认）、写回审计说明。
import type { MouseEvent, ReactNode } from 'react';
import type { AILevel } from './ai';
import { aiLevelText, aiLevelToRisk } from './ai';
import { LevelBadge } from './ui';

export interface AIAction {
  label: string;
  onClick: (e?: MouseEvent) => void;
  disabled?: boolean;
  variant?: 'primary' | 'ghost' | 'default';
}

export interface AICardProps {
  title: string;
  subtitle?: string;      // 例如「交接风险预测」
  level?: AILevel;
  score?: number;
  reasons?: string[];
  impact?: string;
  action?: string;
  actions?: AIAction[];
  extras?: ReactNode;
  auditNote?: string;
}

export function AICard(p: AICardProps) {
  const riskCls = p.level ? aiLevelToRisk(p.level) : '';
  const btnCls = (v?: AIAction['variant']) => v === 'primary' ? 'btn sm primary' : v === 'ghost' ? 'btn sm ghost' : 'btn sm';
  return (
    <div className={`ai-card ${riskCls}`}>
      <div className="ai-head">
        {p.level && <LevelBadge level={aiLevelToRisk(p.level)}>{aiLevelText(p.level)}</LevelBadge>}
        <b className="ai-title">{p.title}</b>
        {p.subtitle && <span className="ai-sub">{p.subtitle}</span>}
        {typeof p.score === 'number' && <span className="ai-score">得分 {p.score}</span>}
      </div>
      {p.reasons && p.reasons.length > 0 && (
        <div className="ai-row"><span className="ai-k">理由</span><ul className="ai-list">{p.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
      )}
      {p.impact && (
        <div className="ai-row"><span className="ai-k">影响范围</span><span className="ai-v">{p.impact}</span></div>
      )}
      {p.action && (
        <div className="ai-row"><span className="ai-k">建议动作</span><span className="ai-v">{p.action}</span></div>
      )}
      {p.extras}
      {p.actions && p.actions.length > 0 && (
        <div className="ai-actions">{p.actions.map((a, i) => <button key={i} className={btnCls(a.variant)} onClick={a.onClick} disabled={a.disabled}>{a.label}</button>)}</div>
      )}
      <div className="ai-audit">{p.auditNote ?? '写回需人工点击确认，提交后自动追加审计记录，不静默改数据'}</div>
    </div>
  );
}
