# fractal-arch

[English (README.md)](https://github.com/Violet-2ai077/fractal-arch/blob/main/README.md) | **中文文档**

[![npm](https://img.shields.io/npm/v/fractal-arch?logo=npm&color=cb3837)](https://www.npmjs.com/package/fractal-arch)
[![CI](https://github.com/Violet-2ai077/fractal-arch/actions/workflows/ci.yml/badge.svg)](https://github.com/Violet-2ai077/fractal-arch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/Violet-2ai077/fractal-arch/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-brightgreen)](package.json)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-success)](package.json)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)](./.github/workflows/ci.yml)

**v0.3.0 — 零运行时依赖的 Agent-Native 架构编译器、证据验证器与交互式浏览器**

`fractal-arch` 是一款专为 **Coding Agent 与人类工程师协同** 设计的分形架构工具，基于 Node.js ≥ 20 与零构建原生浏览器 ESM，**核心包零运行时依赖**，适用于单仓库、Monorepo 以及多子仓 Workspace。

![fractal-arch 工作台 — L0 全景](https://raw.githubusercontent.com/Violet-2ai077/fractal-arch/main/docs/assets/workbench-overview.png)

### 为什么需要它

AI 能画出很漂亮的架构图，但没有一张能证明它还和代码对得上；纯静态分析恰好相反 —— 它看得见每一条 import，却不知道一个模块到底是什么。`fractal-arch` 把这两件事拆开，让双方都无法说谎，并用同一把尺子给每条连线定级：

| 分级 | 含义 |
| :--- | :--- |
| **FACT** | 由 `scan` 真实扫出的静态边（import、HTTP 路由、SQL 对象）支撑 |
| **RELAY** | 结构边界委派线（`$self` 端口透传），自顶向下继承父层跨模块实证状态 |
| **INFERENCE** | 人工/Agent 声明的语义意图，暂无静态实证 |
| **DEBT** | 已知且被显式接受的技术债 |
| **CONFLICT** | 架构红线冲突，或重构后失效的证据 |

```mermaid
flowchart LR
  C["census<br/>语言无关地形普查"] --> S["scan<br/>确定性文件事实"]
  S --> A["agent<br/>context + patch"]
  A --> G["validate --strict<br/>端口守恒 + 证据门禁"]
  G -->|漂移、失效证据| A
  G --> V["serve<br/>交互式工作台"]
```

### 它给你什么

- **确定性事实 × Agent 语义合成**：将语言无关的目录地形普查（`census`）、确定性静态扫描（`scan` → `.arch/facts.json`）与语义架构意图（`.arch/fractal.json`）彻底解耦，既杜绝纯 AI 手写架构图的幻觉，又告别固定目录黑名单误判。
- **内置多语言 Tier 0 扫描器**：零运行时依赖开箱支持 **TypeScript / JavaScript / Vue**（含原生 `node:http` 路由与 `scan.httpPrefixes`）、**Python**（同模块优先解析）、**Rust**（`Cargo.toml` crate 解析）、**Go**（`go.mod` 模块解析）以及 **SQL / Python ORM**（支持 L3 组件级精确文件切片）。
- **分形层级（3 层 / 4 层）× L0 透视全景**：默认生成 3 层结构（`L0 system → L1 模块 → L2 内部组件`），超大仓可引入 `L1 domain` 形成 4 层；多域 4 层架构首屏默认以 **L0 透视全景**（水平堆叠域泳道直接展示全部真实模块）呈现，支持 `透视全景 | 域折叠 | 交互矩阵` 三态切换。
- **主干视图、流程拓扑排序与 `RELAY` 实证分级**：将结构边界 `$self` 委派线独立归类为 `RELAY`（不稀释 `factRatio`）；主干视图默认收纳次要引用与基座依赖为卡片依赖芯片、将双向依赖折叠为单线（`A ↔ B`）、按主业务 Flow 从左到右排列组件，点击节点或端口瞬间展开全量连线。
- **IOAYN 因果追踪与概念防线继承**：支持从输入端口逐跳剥洋葱或从输出端口逆向溯源（`tracePortPath`）；横切概念防线自动向 L2 组件继承（`继承防线` 徽章），下钻不再全暗。
- **零依赖工程交付物与 Git 爆炸半径**：一键输出 Markdown + Mermaid 架构手册（`report`）、零依赖单文件离线交互式 HTML（`export --html`）以及 Git diff 影响面分析（`impact --base <ref>` / `serve --diff <base>`）。
- **实时排错工作台与可嵌入浏览器**：可拖拽右侧检视抽屉与源码证据直达、DSM 交互矩阵、业务 Flow、即使模型校验失败也能正常打开排错，支持零全局 `id` 的同页多实例宿主嵌入。

从 L0 下钻到任意模块，再切到 DSM 矩阵 —— 每个格子都是可计数、有实证的边：

![DSM 交互矩阵](https://raw.githubusercontent.com/Violet-2ai077/fractal-arch/main/docs/assets/matrix-view.png)

---

## 🤖 给 Coding Agent 的零人工安装与执行指南

> **给人类用户：** 你完全不需要自己执行任何命令。直接把本仓库链接丢给你的 Coding Agent（Antigravity、Claude Code、Codex、Cursor 等），发送下面这句话即可：
>
> **“请阅读这个 `fractal-arch` 仓库，自行安装 CLI 和内置 Skill，然后为我当前工作区生成并通过严格校验的 `.arch/` 分形架构图。”**

### 第 A 步：安装 `fractal-arch`（任选一种，零运行时依赖）

由于核心包**没有任何运行时 `dependencies`**，只要环境有 Node.js ≥ 20 即可直接运行：

```sh
# 方式 1（推荐）：从 npm 全局安装
npm install -g fractal-arch

# 方式 2：零安装，永远跑已发布的最新版
npx fractal-arch@latest --help

# 方式 3：直接从 Git 仓库安装
npm install -g git+https://github.com/Violet-2ai077/fractal-arch.git

# 方式 4：克隆到本地并 link（无需执行 npm install）
git clone https://github.com/Violet-2ai077/fractal-arch.git ~/.local/share/fractal-arch
cd ~/.local/share/fractal-arch && npm link
```

### 第 B 步：安装或读取内置 Agent Skill

本仓库随包内置标准化的 [skills/fractal-arch/SKILL.md](./skills/fractal-arch/SKILL.md)，完整定义了防幻觉作业流与校验闭环；同时本仓库本身就是一个 Claude Code 插件市场（marketplace）。

**Claude Code —— 一条命令安装：**

```sh
/plugin install fractal-arch --marketplace Violet-2ai077/fractal-arch
```

**任何会扫描 skills 目录的 Agent**（DeepSeek Harness 的 `~/.agents/skills`、Codex、Cursor、Antigravity 等）：

```sh
# 安装到对应 Agent 的 skills 目录（自动生成 <目录>/fractal-arch/SKILL.md）
fractal-arch skill --install ~/.agents/skills             # 通用 Agent skills 目录
fractal-arch skill --install ~/.claude/skills             # Claude Code skills 目录
fractal-arch skill --install ~/.gemini/config/skills      # Antigravity / Gemini
fractal-arch skill --install .agents/skills               # 当前项目级

# 或直接打印到终端立即按流程执行
fractal-arch skill --print
```

### 第 C 步：Agent 自主执行闭环

在目标项目根目录依次执行（如需自定义数据目录，除 `skill` 外均支持 `--arch-dir <dir>`）：

```sh
# 0. 地形普查（语言无关 X 光：Git 忽略、tracked/untracked 文件数、后缀分布、manifest 特征）
fractal-arch census . --json

#    -> 裁决边界：独立纳管模块 / 私有辅助目录归并进 modules[].paths / 虚拟 store(paths:[]) /
#       显式 exclude({ path, reason })，写入 .arch/arch.config.json (schemaVersion: 2)。

# 1. 确定性扫描 + 真实 L2 聚类脚手架
fractal-arch scan . --init --json

# 2. 分层语义合成（按 Token 预算取证 -> 原子局部/批量修补，避免整文件改写损坏）
fractal-arch context . --json --budget 6000
fractal-arch context . --focus mod:<模块ID> --json --budget 6000
fractal-arch patch . --node mod:<模块ID> --in patch.json
fractal-arch patch . --batch batch.json         # 单次事务修改多节点/概念，并置 scaffolded: false

# 3. 反幻觉与端口守恒严格门禁（循环修复直到 ok: true 且 0 错误、0 高危告警）
fractal-arch validate . --strict --json

# 4. 启动实时交互工作台供人类审阅（支持自动端口与 Git diff 叠加层）
fractal-arch serve . --port auto
fractal-arch serve . --diff main --port auto

# 5. 输出工程交付物（Markdown 报告、离线单文件 HTML、PR 爆炸半径分析）
fractal-arch report . --out .arch/README.md
fractal-arch export . --html --out architecture.html
fractal-arch impact . --base main --markdown
```

> **中英文兼容说明**：Agent 合成的节点名称、摘要（`summary`）、设计动机（`why`）、职责（`owns`）、不变量（`invariants`）、Flow 与概念防线均兼容**中文或英文**——请根据用户提问或目标仓库的主要语言自然输出。

---

## 统一数据模型（Schema v2）

所有架构数据收敛为 **2 个声明文件（提交进 Git）** + **1 个派生事实文件（建议加入 `.gitignore`）**：

- `.arch/arch.config.json`（[JSON Schema](https://github.com/Violet-2ai077/fractal-arch/blob/main/schemas/arch.config.schema.json)）：物理边界与治理契约（`modules` 支持多 `paths` 归并与虚拟 `store` 的 `paths: []`、安全前缀/glob `exclude`、架构红线 `forbidden`、可选 `plugins`、`truth.ignoreRuntimeFrom`）。
- `.arch/fractal.json`（[JSON Schema](https://github.com/Violet-2ai077/fractal-arch/blob/main/schemas/fractal.schema.json)）：统一分形语义树（L0–L3 节点、端口、连线、业务 `flows`、横切 `concepts`、`evidenceFiles`、仅位于 L2/L3 叶子的 `portMappings`）。
- `.arch/facts.json`：确定性扫描生成的紧凑事实文件（聚合 `fileGraph.edges`、模块 `graph`、路由/SQL、`diff`、`evidenceStatus`、`unmappedTerritories`）；`publicFractalModel` 与 `export` 会严格剥离 `fileGraph` 和本机绝对路径，绝不泄露给前端。

> **编辑器自动补全与校验（可选）。** 两份 schema 都发布在稳定地址上，编辑器可以直接校验和补全这两个进 Git 的文件。在 `.arch/arch.config.json`（或 `.arch/fractal.json`）顶部加一行，VS Code / JetBrains 立即生效：
>
> ```json
> "$schema": "https://raw.githubusercontent.com/Violet-2ai077/fractal-arch/main/schemas/arch.config.schema.json"
> ```
>
> 注意：schema 是文档与工具产物，真正的门禁由 `validate --strict` 执行，本项目不使用 JSON Schema 引擎做运行时校验。

---

## CLI 命令全表

除 `skill` 外，所有命令统一支持 `--arch-dir <dir>`（相对 `projectDir` 解析，默认 `.arch`）：

| 命令 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `fractal-arch census [dir]` | 语言无关目录地形普查（含 `git check-ignore` 与遍历条数熔断） | `--arch-dir`, `--depth <n>`, `--json` |
| `fractal-arch scan [dir]` | 确定性扫描、真实 L2 聚类脚手架与变更检测 | `--arch-dir`, `--init`, `--allow-plugins`, `--json` |
| `fractal-arch context [dir]` | 输出面向 Agent 的 Token 预算化证据包（缺少 `facts.json` 时自动只读扫描） | `--arch-dir`, `--focus <nodeId>`, `--budget <n>`, `--json` |
| `fractal-arch patch [dir]` | 原子单节点浅合并 / 整替换 / 事务性 `--batch` 修补 `fractal.json` | `--arch-dir`, `--node`, `--replace`, `--remove-node`, `--concept`, `--scaffolded`, `--batch`, `--in`, `--json` |
| `fractal-arch validate [dir]` | 端口守恒、实证率统计与反幻觉门禁 | `--arch-dir`, `--json`, `--strict` |
| `fractal-arch report [dir]` | 生成 Markdown 架构报告（Mermaid 分层图、健康评分卡、业务流、概念防线） | `--arch-dir`, `--lang zh\|en`, `--out <file>` |
| `fractal-arch impact [dir]` | Git diff 架构爆炸半径分析（节点级双向 BFS） | `--arch-dir`, `--base <ref>`, `--head <ref>`, `--committed-only`, `--hops <n>`, `--json`, `--markdown` |
| `fractal-arch serve [dir]` | 启动交互审阅工作台（L0 透视全景、主干视图、Git diff 叠加层、实时排错） | `--arch-dir`, `--host`, `--port <n\|auto>`, `--diff <base>`, `--preview`, `--allowed-hosts`, `--allow-plugins` |
| `fractal-arch export [dir]` | 导出便携只读 JSON 或零依赖单文件离线交互式 HTML | `--arch-dir`, `--html`, `--out <file>` |
| `fractal-arch skill` | 输出或安装内置 Coding Agent `SKILL.md` | `--print`, `--install <path>` |

### 严格门禁语义（`validate --strict`）

普通模式仅存在结构 `errors` 时返回退出码 `1`；`--strict` 模式下命中以下任一高危告警也会返回退出码 `1`：`architecture_violation`、`broken_evidence`、`stale_evidence`、`cross_module_evidence`、`undeclared_coupling`、`unmapped_territory`、`overbroad_covered_edge`（如 `"*->*"`）。当非叶子容器单侧端口数超过 10 且存在重复接线板模式时，还会输出建议性告警 `port_fan_in_bloat`。

---

## 可插拔提取器与防 RCE 安全边界

内置 Tier 0 提取器开箱覆盖 **TypeScript / JavaScript / Vue**（含原生 `node:http` 与 `scan.httpPrefixes`）、**Python**（支持同模块优先解析）、**Rust**（`Cargo.toml` 解析）、**Go**（`go.mod` 解析）以及 **SQL / Python ORM**（支持组件级文件切片）。

如需接入更高精度 AST 解析或扩展其他语言（如 Tree-sitter，见独立隔离示例 [examples/tree-sitter-plugin/](./examples/tree-sitter-plugin/README.md)），可在 `arch.config.json#plugins` 中挂载外部插件（支持 `mode: 'override' | 'augment'` 与跨文件 `linkProject` 钩子；外部 `mode: 'override'` 插件在提取与导入解析阶段均优先于内置提取器）。

> **安全边界（防第三方仓库 RCE）**：由于 `arch.config.json` 随仓库提交，**所有非内置外部插件（本地路径与 npm 包）默认拒绝加载**，必须显式传入 `--allow-plugins`（编程参数 `allowPlugins: true`）才放行；且 `serve --preview` 强制禁用全部外部插件。

---

## 嵌入宿主 Web 应用

Viewer 为零构建原生浏览器 ESM，全部采用 `data-role` 隔离（**零全局 HTML `id` 冲突**），支持同页多实例挂载且 100% 保持宿主嵌入 API 向后兼容：

```js
import { mountFractalViewer } from 'fractal-arch/viewer';
// 样式通过 `fractal-arch/viewer/styles.css` 加载

const viewer = mountFractalViewer(document.querySelector('#architecture'), {
  model, // CLI export 导出的 FractalModel JSON（嵌入模式无需 HTTP/SSE）
  theme: 'auto', // 'light' | 'dark' | 'auto'
  overlay: {
    title: '本周变更影响',
    summary: '高亮当前分支涉及的模块',
    highlightedNodeIds: ['mod:api'],
    nodeBadges: { 'mod:api': '4 commits' },
    dimUnmatched: true
  },
  onSelectNode(node) { /* ... */ },
  onNavigate(nodeId) { /* ... */ },
  async onReadEvidence(request) {
    // request: { kind: 'file', file, line } | { kind: 'sql', target }
    return await readAllowedEvidence(request);
  }
});

viewer.setOverlay(null);
viewer.setModel(nextModel);
viewer.navigate('mod:api');
viewer.selectNode('mod:api');
viewer.fit();
viewer.toggleFullscreen();
viewer.destroy();
```

---

## 画布与快捷键操作

| 操作 | 效果 |
| :--- | :--- |
| 右键拖动 / 中键拖动 | 平移画布 |
| 短按右键 / 单击空白 / `Esc` | 清除选中与投影，返回当前层级全景 |
| 双击容器 / 双击空白 | 下钻进入内部 / 适应视图 |
| 左键拖动卡片、端口、连线或标签 | 调整布局（点击 `↺ 重置布局` 还原） |
| 滚轮 / `+` / `−` | 缩放画布 |
| `/` 或 `Ctrl/Cmd+K` | 搜索节点、HTTP 路由与数据库对象 |
| `R` / `F` | 适应视图 / 切换全屏 |
| `←` / `→` | 切换 Flow 步骤或 IOAYN 剥洋葱层数 |
| `Backspace` | 清除焦点或返回上一级 |

## 开发与 CI

运行时保持**零依赖**（Node.js ≥ 20），以下全部仅用于开发：

```sh
npm install        # 仅安装 devDependencies：eslint、@eslint/js、globals、happy-dom
npm run lint       # 用 ESLint flat config 检查 CLI、core、scanner、agent、server、viewer 与测试
npm test           # node:test 测试套件（test/helpers/* 是夹具，不是测试文件）
npm run dogfood    # 重新扫描本仓库并执行严格架构门禁
```

`.github/workflows/ci.yml` 会在每次 push / PR 上执行 lint、**Ubuntu + Windows × Node 20/22/24** 全量测试，以及本仓自举模型的架构门禁。

### 跨平台保证

- 所有人工编写的路径（`arch.config.json#modules[].paths`、`#exclude`、`fractal.json#evidenceFiles`）统一为 POSIX 相对路径；Windows 风格的反斜杠路径会被自动归一化，同一份配置在 Windows 与 Linux 上扫描结果一致。
- `.gitattributes` 固定 LF 行尾，保证两个平台的检出、扫描与 diff 完全一致。
- 符号链接安全测试只跳过操作系统无法提供的能力（Windows 符号链接权限）；NTFS 目录联接（junction）与其他全部越权检查照常执行。

## License

[MIT](LICENSE)
