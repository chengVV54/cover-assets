import type { ReactNode } from 'react';
import type { RiskLevel } from './types';
import { ROLE_LABEL } from './store';
import type { Role } from './types';

export const LEVEL_TEXT: Record<RiskLevel, string> = { red: '红', yellow: '黄', green: '绿' };

export function LevelBadge({ level, children }: { level: RiskLevel; children?: ReactNode }) {
  return (
    <span className={`badge ${level}`}>
      <span className={`dot ${level}`} />
      {children ?? LEVEL_TEXT[level]}
    </span>
  );
}

export function RoleBadge({ role }: { role: Role }) {
  return <span className="badge blue">{ROLE_LABEL[role]}</span>;
}

export function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const parts: ReactNode[] = [];
  const low = text.toLowerCase();
  const ql = q.toLowerCase();
  let i = 0;
  let key = 0;
  while (i < text.length) {
    const at = low.indexOf(ql, i);
    if (at === -1) {
      parts.push(text.slice(i));
      break;
    }
    if (at > i) parts.push(text.slice(i, at));
    parts.push(<mark key={key++}>{text.slice(at, at + q.length)}</mark>);
    i = at + q.length;
  }
  return <>{parts}</>;
}

export function matches(query: string, ...fields: (string | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => f && f.toLowerCase().includes(q));
}

export function Stat({ value, label, tone }: { value: ReactNode; label: string; tone?: RiskLevel }) {
  return (
    <div className="stat">
      <div className={`k${tone ? ` ${tone}` : ''}`} style={tone ? { color: `var(--${tone})` } : undefined}>{value}</div>
      <div className="l">{label}</div>
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="muted small" style={{ padding: '14px 4px' }}>{text}</div>;
}
