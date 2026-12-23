import { useMemo } from 'react';
import { useStore, VIEW_GLOBAL } from './store';
import { deptName, handoffLevel, handoffWaitHours, fmtDuration } from './logic';
import { LevelBadge, Empty } from './ui';
import { canViewThread } from './permissions';
import type { Handoff, HandoffThread, RiskLevel, ThreadMessage } from './types';

// 个人页：围绕「当前身份」聚合与本部门/本人相关的对外接口节点。
// 系统边界：只统计跨部门交接、阻塞、裁决与线程提醒，不做部门内部任务与通讯录。

interface Person {
  name: string;
  deptId: string | null; // pmo 视角为 null
  deptName: string;
  isContact: boolean; // 是否部门接口人
  isPmo: boolean;
}

export function currentPerson(state: ReturnType<typeof useStore>['state']): Person {
  const view = state.settings.view;
  if (view === VIEW_GLOBAL) {
    return { name: '管理层/PMO', deptId: null, deptName: '管理层（全局）', isContact: false, isPmo: true };
  }
  const d = state.departments.find((x) => x.id === view);
  return {
    name: d?.contact ?? '未配置接口人',
    deptId: d?.id ?? null,
    deptName: d?.name ?? '未知部门',
    isContact: !!d?.contact,
    isPmo: false,
  };
}

function handoffStateText(h: Handoff): string {
  return h.status === 'done' ? '已交付' : h.status === 'delivering' ? '交付中' : '待交付';
}

interface Props {
  onLocate: (tab: 'board' | 'approvals' | 'threads' | 'risks', id: string) => void;
  onClose: () => void;
}

export default function ProfilePage({ onLocate, onClose }: Props) {
  const { state } = useStore();
  const person = useMemo(() => currentPerson(state), [state]);
  const view = state.settings.view;

  const openHandoffs = state.handoffs.filter((h) => h.status !== 'done');

  // 我负责的对外交接：我是交付侧接口人；全局视角则为全部未交付交接。
  const mine = person.isPmo
    ? openHandoffs
    : openHandoffs.filter((h) => h.contact === person.name || h.deliverDeptId === person.deptId || h.receiveDeptId === person.deptId);

  // 我卡了谁 / 谁卡了我：仅对部门视角有意义；全局视角按交接双方展示等待关系。
  const iBlock = person.isPmo
    ? openHandoffs
    : openHandoffs.filter((h) => h.deliverDeptId === person.deptId);
  const blockedMe = person.isPmo ? [] : openHandoffs.filter((h) => h.receiveDeptId === person.deptId);

  const myTasks = state.tasks.filter((t) => t.owner === person.name && t.status !== 'done');
  const pendingApprovals = person.isPmo
    ? state.approvals.filter((a) => a.status === 'pending')
    : state.approvals.filter((a) => a.status === 'pending' && (a.requester === person.name || a.handoffId && openHandoffs.some((h) => h.id === a.handoffId && (h.deliverDeptId === person.deptId || h.receiveDeptId === person.deptId))));

  // 未读提醒：仅统计当前身份「可见」线程里的紧急提醒；未参与部门（如未拉入的 HR）不计入、也不命中。
  const unread: { threadId: string; threadTitle: string; msg: ThreadMessage }[] = [];
  for (const th of state.threads as HandoffThread[]) {
    if (th.status === 'resolved') continue;
    if (!canViewThread(state, view, person, th)) continue;
    for (const m of th.messages) {
      if (!m.tags.includes('urgent')) continue;
      if (m.sender === person.name) continue;
      if (m.reminderReadBy?.includes(person.name)) continue;
      unread.push({ threadId: th.id, threadTitle: th.title, msg: m });
    }
  }

  const rows = (
    title: string,
    count: number,
    items: { key: string; main: string; sub: string; level?: RiskLevel; onOpen?: () => void }[],
    emptyText: string,
  ) => (
    <section className="pf-sec">
      <div className="pf-sec-h">{title}<span className="pf-count">{count}</span></div>
      {items.length === 0 ? (
        <Empty text={emptyText} />
      ) : (
        <div className="pf-list">
          {items.map((it) => (
            <button key={it.key} className="pf-item" onClick={it.onOpen} disabled={!it.onOpen}>
              {it.level && <LevelBadge level={it.level} />}
              <span className="pf-item-main">
                <span className="pf-item-t">{it.main}</span>
                <span className="pf-item-s">{it.sub}</span>
              </span>
              {it.onOpen && <span className="pf-go">定位 ›</span>}
            </button>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="pf-mask" onClick={onClose}>
      <div className="pf-card" onClick={(e) => e.stopPropagation()}>
        <div className="pf-head">
          <div>
            <div className="pf-name">{person.name}</div>
            <div className="pf-meta">
              {person.deptName}
              {person.isContact && <span className="badge blue">部门接口人</span>}
              {person.isPmo && <span className="badge">全局视角</span>}
            </div>
          </div>
          <button className="btn sm ghost" onClick={onClose}>关闭</button>
        </div>
        <div className="pf-note">
          演示模式可切换视角；正式使用时普通成员锁定本部门视角，管理层保留全局视角。本页只统计对外接口节点（跨部门交接/阻塞/裁决/线程），部门内部事务请用原有工具。
        </div>
        <div className="pf-grid">
          {rows(
            '我负责的对外交接',
            mine.length,
            mine.map((h) => ({
              key: h.id,
              level: handoffLevel(h),
              main: `「${h.item}」 ${deptName(h.deliverDeptId, state.departments)} → ${deptName(h.receiveDeptId, state.departments)}`,
              sub: handoffWaitHours(h) > 0
                ? `${handoffStateText(h)} · 已超时 ${fmtDuration(handoffWaitHours(h))} · 接口人 ${h.contact}`
                : `${handoffStateText(h)} · 接口人 ${h.contact}`,
              onOpen: () => onLocate('board', h.id),
            })),
            '暂无未交付的对外交接',
          )}
          {rows(
            '我卡了谁（我在交付侧，对方等待）',
            iBlock.length,
            iBlock.map((h) => ({
              key: h.id,
              level: handoffLevel(h),
              main: `对方等待「${h.item}」`,
              sub: `接收方 ${deptName(h.receiveDeptId, state.departments)} · ${handoffWaitHours(h) > 0 ? `超时 ${fmtDuration(handoffWaitHours(h))}` : '未超时'}`,
              onOpen: () => onLocate('board', h.id),
            })),
            person.isPmo ? '全局视角：以下为所有在途交付，点击定位' : '本部门没有卡住其他部门的交接',
          )}
          {rows(
            '谁卡了我（我在接收侧，等待交付）',
            blockedMe.length,
            blockedMe.map((h) => ({
              key: h.id,
              level: handoffLevel(h),
              main: `等待「${h.item}」`,
              sub: `交付方 ${deptName(h.deliverDeptId, state.departments)} · 接口人 ${h.contact} · ${handoffWaitHours(h) > 0 ? `超时 ${fmtDuration(handoffWaitHours(h))}` : '未超时'}`,
              onOpen: () => onLocate('board', h.id),
            })),
            '没有部门卡住本部门的交接',
          )}
          {rows(
            '我的待办任务',
            myTasks.length,
            myTasks.map((t) => ({
              key: t.id,
              level: t.status === 'blocked' ? 'red' : t.progress < t.expectedProgress ? 'yellow' : undefined,
              main: t.name,
              sub: `${t.stage} · ${t.status === 'blocked' ? '阻塞中' : t.status === 'doing' ? '进行中' : '待开始'} · 进度 ${t.progress}%`,
              onOpen: () => onLocate('board', t.id),
            })),
            person.isPmo ? '管理层为虚拟视角，不挂个人任务' : '没有进行中的个人任务',
          )}
          {rows(
            '待处理裁决',
            pendingApprovals.length,
            pendingApprovals.map((a) => ({
              key: a.id,
              main: a.subject,
              sub: `${a.type} · 发起人 ${a.requester}`,
              onOpen: () => onLocate('approvals', a.id),
            })),
            '没有待处理裁决',
          )}
          {rows(
            '未读提醒',
            unread.length,
            unread.map((u) => ({
              key: u.msg.id,
              main: u.msg.text.length > 40 ? `${u.msg.text.slice(0, 40)}…` : u.msg.text,
              sub: `来自 ${u.msg.sender} · 线程「${u.threadTitle}」`,
              onOpen: () => onLocate('threads', u.threadId),
            })),
            '没有未读的紧急提醒',
          )}
        </div>
      </div>
    </div>
  );
}
