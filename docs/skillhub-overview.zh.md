> **把任意仓库（单仓 / Monorepo / 多仓 Workspace）编译成可验证、可交互的分形架构图** —— 让 AI 写的架构图能被静态扫描证据证实或证伪。

## 它解决什么问题

AI 能画出很漂亮的架构图，但没有一张能证明它还和代码对得上；纯静态分析恰好相反 —— 它看得见每一条 import，却不知道一个模块"到底是什么"。

fractal-arch 把这件事拆开：**引擎只产出客观事实，Agent 只写语义，人类只做审阅**。

## 工作流

```
census（语言无关地形普查）
  → scan（确定性静态事实 → .arch/facts.json）
  → context / patch（Agent 增量合成语义树）
  → validate --strict（端口守恒 + 反幻觉门禁）
  → serve（交互式工作台）
```

## 每条连线都有实证等级

| 等级 | 含义 |
| :--- | :--- |
| **FACT** | 由真实静态边（import / HTTP 路由 / SQL 对象）支撑 |
| **RELAY** | 容器边界端口委派线（`$self` 透传），自顶向下继承父级实证状态 |
| **INFERENCE** | Agent 声明的语义意图，暂无静态实证 |
| **DEBT** | 已知且被显式接受的技术债 |
| **CONFLICT** | 架构红线冲突，或重构后失效的证据 |

## 能做什么

- **分形层级 × L0 透视全景**：L0 系统 → L1 模块 → L2 组件；多域 4 层仓首屏默认展开为水平堆叠域泳道，一键切换 `透视全景 | 域折叠 | 交互矩阵`
- **主干视图与降噪布局**：次要引用与基座依赖自动收纳为卡片依赖芯片，互指边折叠为双向单线（`A ↔ B`），L2 组件按主业务 Flow 从左到右排列
- **内置多语言扫描**：零依赖覆盖 TS/JS/Vue（含原生 `node:http`）、Python、Rust（`Cargo.toml`）、Go（`go.mod`）、SQL/ORM（含组件级精确切片）
- **IOAYN 追踪与概念防线继承**：从输入端口逐跳剥洋葱或从输出端口逆向溯源；横切防线自动向 L2 组件继承
- **工程交付物与爆炸半径**：支持导出 Markdown + Mermaid 架构报告（`report`）、单文件离线交互式 HTML（`export --html`）以及 Git diff 影响面分析（`impact` / `serve --diff`）
- **写坏了也能排错 & 可嵌入**：模型校验不通过时 UI 直接列出错误清单不白屏；零全局 `id` 可同页多实例嵌入
- **零运行时依赖**：只要 Node.js ≥ 20

## 前置条件

- Node.js ≥ 20
- 安装 CLI：`npm install -g fractal-arch`（或 `npx fractal-arch@latest --help`）

## 安装本技能

```bash
# Claude Code
skillhub install fractal-arch --namespace user_5c0b7a03 --dir ~/.claude/skills

# Codex / DSH / 通用 .agents 目录
skillhub install fractal-arch --namespace user_5c0b7a03 --dir ~/.agents/skills
```

## 推荐给 AI 的安装提示词（比页面自动生成的更精确）

```
请安装并验证 SkillHub 技能 @user_5c0b7a03/fractal-arch（fractal-arch 0.3.1）：
1. 安装 CLI：npm install -g fractal-arch（已安装则跳过）
2. 安装技能：skillhub install fractal-arch --namespace user_5c0b7a03 --dir <你的 skills 目录>
   （Claude Code 用 ~/.claude/skills；Codex / DSH 用 ~/.agents/skills）
3. 验证：<skills 目录>/fractal-arch/SKILL.md 存在，且 fractal-arch --help 能正常输出
4. 在目标仓库执行 fractal-arch census . --json 与 fractal-arch scan . --init，
   然后按 SKILL.md 的流程合成 .arch/
```

## 常用命令

```bash
fractal-arch census . --json              # 地形普查
fractal-arch scan . --init                # 扫描 + 生成 L2 骨架
fractal-arch context . --json             # 给 Agent 的证据包
fractal-arch validate . --strict          # 反幻觉门禁
fractal-arch serve . --port auto          # 打开交互式工作台（支持 --diff main）
fractal-arch report . --out .arch/README.md # 生成 Markdown 架构报告
fractal-arch export . --html --out arch.html # 导出离线单文件交互式 HTML
fractal-arch impact . --base main --markdown # Git diff 爆炸半径分析
```

## 什么时候不适合用

- 只想要一张一次性的示意图 —— 直接让 AI 画就行，不需要这套流程
- 仓库没有真实的模块间依赖（纯文档 / 纯脚本仓库）—— 画出来的图没有实证可言
- 想完全自动、不需要人参与 —— 语义合成那一步必须有 Agent 或人来做判断

## 链接

- GitHub：https://github.com/Violet-2ai077/fractal-arch
- npm：https://www.npmjs.com/package/fractal-arch
- 许可证：MIT
