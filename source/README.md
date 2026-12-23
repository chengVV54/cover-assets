# 协作与风险治理中心

面向部门交界处的跨部门交接与 AI 主动治理平台。

## 技术栈

- 前端：React 19 + TypeScript + Vite 8
- 后端：Node.js 22（server.js，托管数据库 / 内存 / localStorage 三级兜底）
- 托管数据库：Supabase（QW Pages 注入环境变量）

## 目录结构

```
source/
├── src/
│   ├── workspaces/     # 七个工作区页面
│   │   ├── Overview.tsx    # 全局总览（治理摘要）
│   │   ├── Board.tsx       # 部门看板与交接
│   │   ├── Risks.tsx       # 跨部门风险
│   │   ├── Approvals.tsx   # 跨部门裁决
│   │   ├── Threads.tsx     # 交接通信
│   │   ├── Retro.tsx       # 复盘与时间线
│   │   └── Team.tsx        # 部门接口人画像
│   ├── ai.ts           # AI 主动治理引擎（风险预测/推荐/排程/自愈/复盘规则）
│   ├── logic.ts        # 风险推导/部门对统计/阻塞影响链
│   ├── healthMap.ts    # 瓶颈图谱（单点/高频阻塞/最易超时交接物）
│   ├── resourceSim.ts  # 多部门资源分配推演
│   ├── negotiation.ts  # 协商代理
│   ├── ruleConflict.ts # 规则冲突检测
│   ├── whatif.ts       # 模拟推演引擎
│   ├── permissions.ts  # 权限模型
│   ├── search.ts       # 全站搜索
│   ├── store.tsx       # 全局状态 + 持久化
│   ├── seed.ts         # 演示种子数据
│   └── ...
├── index.html          # Vite 入口
├── package.json
├── server.js           # Node 后端（API + 静态托管）
├── vite.config.ts
├── tsconfig.json
├── tsconfig.app.json
└── tsconfig.node.json
```

## 本地开发

```bash
cd source
npm install
npm run dev        # 前端 Vite 开发服务器
node server.js     # 后端（默认端口 8081）
```

## 构建

```bash
npm run build      # tsc -b && vite build → dist2/
```

## 线上地址

- 动态部署（QW Pages）：https://7sxg57bj.qwenwork.host/
- 静态部署（GitHub Pages）：见仓库 Pages 设置
