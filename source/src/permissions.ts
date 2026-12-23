// 交接线程权限判断（纯函数，不改任何数据结构、不动任何页面 UI）
// 参与人「派生」自：thread.deptIds ∪ 绑定 handoff 的交付/接收部门 ∪ 绑定 approval 的相关方
//（发起人所在部门 + 其关联 handoff 端点 + 管理层作为裁定方）。
//
// 说明：本模块不引入 React、不改 store/logic，仅依赖 types。后续由调用方按 (state, view, person, thread) 传参使用。
import type { AppState, HandoffThread } from './types';

// 全局视角标识（与 store 中 VIEW_GLOBAL 同值；此处内联避免引入 React 依赖）
const GLOBAL_VIEW = 'pmo';

// 线程权限判断所需的「当前身份」结构，与 Profile.currentPerson 返回值同形，可直接传入。
export interface ThreadPerson {
  name: string;
  deptId: string | null; // 管理层全局视角为 null
  deptName: string;
  isContact: boolean; // 是否部门接口人
  isPmo: boolean; // 是否管理层（全局）身份
}

// 是否管理层全局视角（同时尊重 view 与 person 两个信号，二者一般一致）
function isGlobal(view: string, person: ThreadPerson): boolean {
  return person.isPmo || view === GLOBAL_VIEW;
}

// 姓名 → 部门 id：先按部门接口人匹配，再按成员所属部门名匹配
function deptIdByName(state: AppState, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const byContact = state.departments.find((d) => d.contact === name);
  if (byContact) return byContact.id;
  const member = state.members.find((m) => m.name === name);
  if (member) return state.departments.find((d) => d.name === member.dept)?.id;
  return undefined;
}

// 派生线程「参与部门集合」（不含管理层本身，管理层单独由 isManagementParticipant 判断）
export function threadParticipantDeptIds(state: AppState, thread: HandoffThread): Set<string> {
  const ids = new Set<string>();

  // 1) 显式勾选的参与部门接口人
  for (const id of thread.deptIds) ids.add(id);

  // 2) 绑定交接：交付方 + 接收方
  const handoff = thread.handoffId ? state.handoffs.find((h) => h.id === thread.handoffId) : undefined;
  if (handoff) {
    ids.add(handoff.deliverDeptId);
    ids.add(handoff.receiveDeptId);
  }

  // 3) 绑定裁决：发起方所在部门 + 裁决关联交接的两端
  const approval = thread.approvalId ? state.approvals.find((a) => a.id === thread.approvalId) : undefined;
  if (approval) {
    if (approval.handoffId) {
      const ah = state.handoffs.find((h) => h.id === approval.handoffId);
      if (ah) {
        ids.add(ah.deliverDeptId);
        ids.add(ah.receiveDeptId);
      }
    }
    const reqDept = deptIdByName(state, approval.requester);
    if (reqDept) ids.add(reqDept);
  }

  return ids;
}

// 管理层是否算作该线程「参与人」：绑定裁决（管理层为裁定方）即算；或显式把管理层视角加入 deptIds
export function isManagementParticipant(thread: HandoffThread): boolean {
  return !!thread.approvalId || thread.deptIds.includes(GLOBAL_VIEW);
}

// 线程创建者匹配（兼容纯姓名与「部门名·接口人」两种署名格式）
function isCreator(person: ThreadPerson, thread: HandoffThread): boolean {
  if (!person.name) return false;
  return thread.createdBy === person.name || thread.createdBy === `${person.deptName}·${person.name}`;
}

// 绑定交接的交付/接收接口人（按部门 id 判断，管理层全局不在此列）
function isBoundHandoffParty(state: AppState, person: ThreadPerson, thread: HandoffThread): boolean {
  if (!person.deptId) return false;
  const handoff = thread.handoffId ? state.handoffs.find((h) => h.id === thread.handoffId) : undefined;
  return !!handoff && (person.deptId === handoff.deliverDeptId || person.deptId === handoff.receiveDeptId);
}

// ── 查看：以显式参与人列表 thread.deptIds 为唯一门槛（含 'pmo' 表示管理层已加入）；管理层全局视角看全部。
// 说明：绑定 handoff/approval 的相关方在「创建」时被预置进 deptIds，故默认仍可见；一旦从 deptIds 移出即立即不可见。
export function canViewThread(_state: AppState, view: string, person: ThreadPerson, thread: HandoffThread): boolean {
  if (isGlobal(view, person)) return true;
  if (isCreator(person, thread)) return true; // 创建者始终可见自己的线程
  return !!(person.deptId && thread.deptIds.includes(person.deptId));
}

// ── 新建：仅部门接口人、交接相关方（本部门是某在途/已有交接的一端）、管理层 ──
export function canCreateThread(state: AppState, view: string, person: ThreadPerson): boolean {
  if (isGlobal(view, person)) return true;
  if (person.isContact) return true;
  if (person.deptId) {
    const involved = state.handoffs.some(
      (h) => h.deliverDeptId === person.deptId || h.receiveDeptId === person.deptId,
    );
    if (involved) return true;
  }
  return false;
}

// ── 修改（标题 / 绑定对象 / 参与人 / 截止时间）：线程创建者、绑定交接的交付/接收接口人，或「作为参与人的管理层」；非参与人管理层只读 ──
export function canEditThread(state: AppState, view: string, person: ThreadPerson, thread: HandoffThread): boolean {
  if (isCreator(person, thread)) return true; // 创建者（含管理层本人创建）
  if (isBoundHandoffParty(state, person, thread)) return true; // 绑定交接的交付/接收接口人
  if (isGlobal(view, person)) return isManagementParticipant(thread); // 管理层：仅当已加入参与人（裁决线程或 deptIds 含管理层）才可编辑
  return false;
}

// ── 删除（软删/归档由调用方处理，此处仅判定权限）：仅创建者或管理层 ──
export function canDeleteThread(view: string, person: ThreadPerson, thread: HandoffThread): boolean {
  if (isGlobal(view, person)) return true;
  return isCreator(person, thread);
}

// ── 发言 / 标记已读：以显式参与人列表 thread.deptIds 为准（移出即不可发言）；管理层未加入参与人时只读旁观 ──
export function canSpeakThread(_state: AppState, view: string, person: ThreadPerson, thread: HandoffThread): boolean {
  if (thread.status === 'resolved') return false; // 闭环后不再发言
  if (isGlobal(view, person)) return isManagementParticipant(thread);
  return !!(person.deptId && thread.deptIds.includes(person.deptId));
}

// ── 邀请 / 移出参与人：线程创建者、绑定交接的交付/接收接口人，或「作为参与人的管理层」──
export function canManageParticipants(state: AppState, view: string, person: ThreadPerson, thread: HandoffThread): boolean {
  if (isCreator(person, thread)) return true;
  if (isBoundHandoffParty(state, person, thread)) return true;
  if (isGlobal(view, person)) return isManagementParticipant(thread);
  return false;
}
