# fractal-arch v2 治本重构技术方案（v2.2 定稿版）

> [!IMPORTANT]
> 本方案针对当前版本存在的**目录误判为架构节点、L2 空壳导致 IOAYN 失效、AI 语义合成缺契约与工具、历史多格式耦合、Server 封杀校验排错 UI、前端巨石文件与宿主隔离缺陷**等问题，提供一次性治本重构设计。本版本已完整吸纳深度代码评审意见，消除所有隐蔽阻断性冲突。

---

## 1. 第一性原理与产品定位

### 1.1 根因复盘

当前版本几乎所有痛点（包括“大仓多子项目中夹杂 Python 包目录被画成独立节点”），根源都在于两个边界混淆：

1. **物理目录 ≠ 逻辑架构边界**：用固定目录黑名单猜测模块，在多语言、多子项目、混杂私有包/第三方包的真实仓库中注定陷入“漏过滤污染架构图 / 误过滤丢失核心服务”的死循环。
2. **扫描事实 ≠ 语义架构意图**：纯静态规则无法理解业务职责、链路和排除理由；纯 AI 手写架构图又容易产生幻觉、漏掉真实耦合、随代码演进迅速腐化。

### 1.2 新定位：Agent-Native 架构编译器、证据验证器与交互式浏览器

将系统明确拆分为**三方协作闭环**，各自只做自己最擅长的事：

```mermaid
flowchart LR
  subgraph Engine["确定性引擎 (fractal-arch CLI + Core)"]
    C["Census 地形普查<br/>语言无关客观信号"]
    S["Pluggable Scan<br/>文件级事实图"]
    G["Conservation Gate<br/>端口守恒 + FACT 实证"]
  end

  subgraph Agent["Coding Agent (通过 SKILL.md)"]
    R["粗略探查与边界裁决<br/>纳管 / 归并 / 显式排除"]
    Y["语义架构合成<br/>L0-L3 / Flow / 防线"]
    M["增量漂移维护<br/>局部修复 stale/unmapped"]
  end

  subgraph Human["人类工程师 (Viewer)"]
    V["交互式架构浏览器<br/>分形下钻 / IOAYN / DSM / 源码证据"]
  end

  C --> R
  R -->|".arch/arch.config.json"| S
  S -->|"facts.json + context"| Y
  Y -->|".arch/fractal.json (via patch)"| G
  G -->|"validation --json 纠偏"| Y
  G --> V
  G -->|"drift / unmapped"| M
  M --> G
```

---

## 2. 统一数据模型与层级语义（`.arch/` Schema v2）

彻底移除原宿主遗留格式（删除 `blueprints/*.json`、`moduleSupplements`、`arch.catalog.json`、`subgraphs.json`、`interiors/*.json`、`arch.delta.json`、`systemsmith.yaml`、`pg:` 前缀），收敛为 **2 个声明文件（进 Git） + 1 个派生事实文件（可 `.gitignore`）**。

正式 JSON Schema 随仓库发布在 `schemas/arch.config.schema.json` 与 `schemas/fractal.schema.json`（不往生成的 JSON 中硬塞无法解析的裸 `$schema` 路径，仅在文档与可选显式配置中提供）。

### 2.1 层级语义解耦（彻底根治 `node.level` 硬编码冲突）

> [!CAUTION]
> 现有代码（[model.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/core/model.mjs#L651-L738)、[embed.js](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/viewer/embed.js#L842)）残留了旧 4 层模型（L0 系统 → L1 域 → L2 模块 → L3 工站）的 `node.level === 2` 硬编码判断。

**v2 统一层级与角色语义规则：**
- **允许最大 4 层（`0 <= level <= 3`）**：默认脚手架产出干净的 **3 层**（L0 `system` → L1 模块容器 → L2 内部 `component/station`）；超大仓允许人工或 Agent 引入可选的 **中间域分组层**（`role: 'domain'`，L0 `system` → L1 `domain` → L2 模块容器 → L3 `station/component`）。
- **彻底废除所有按数字 `level` 推断语义的分支**，`compile / validate / epistemic / cognition / viewer` 全部改为**基于结构与角色谓词判断**：
  - `isInternalRole(role)`：`role === 'station' || role === 'component'`
  - `isModuleContainer(node)`：`Boolean(node.moduleId && !isInternalRole(node.role))`
  - `isInternalNode(node)`：`isInternalRole(node.role)`
  - `unconnected_child_port` 判定谓词统一为 `!isInternalNode(node) && node.parentId != null`（即 `domain` 与模块容器的端口都必须在父级连上，内部 `station`/`component` 可保留本地接口），不再写死 `level === 1` 或 `level === 2`；`fractal.schema.json` 与 `styles.css` 同步纳入 `domain` 角色。

### 2.2 `.arch/arch.config.json`（物理边界与治理契约）

```json
{
  "schemaVersion": 2,
  "projectName": "my-workspace",
  "rootId": "system",
  "modules": [
    {
      "id": "api",
      "label": "API 网关",
      "role": "process",
      "tier": 0,
      "paths": ["services/api", "services/api-py-helper"]
    },
    {
      "id": "shared-sdk",
      "label": "共享契约与底座",
      "role": "foundation",
      "paths": ["packages/sdk"]
    },
    {
      "id": "postgres",
      "label": "核心关系库",
      "role": "store",
      "paths": []
    }
  ],
  "exclude": [
    { "path": "services/py-vendor-pkg", "reason": "第三方 vendored Python 包，非业务模块" },
    { "path": "**/__tests__/**", "reason": "单元测试目录" }
  ],
  "forbidden": [
    { "from": "shared-sdk", "to": "api", "reason": "底层底座禁止反向依赖上层服务" }
  ],
  "plugins": [],
  "truth": {
    "ignoreRuntimeFrom": []
  }
}
```

**关键规范：**
- **显式归并**：某个子项目私有的辅助包（如 `services/api-py-helper`）可直接并入对应模块的 `paths`，不再被迫升格为独立节点。
- **虚拟存储模块支持**：允许 `role: 'store'` 的 `paths: []`（真实项目中数据库/消息队列往往没有独立源码目录，仅通过 SQL/ORM/队列交互挂载到 `dbBay`）。
- **安全的 `exclude` 匹配语义**：支持字符串或 `{ path, reason }`，仅支持确定性的路径前缀与安全 glob（`*`、`**`），**不接受未校验的原生正则表达式（防 ReDoS）**。

### 2.3 `.arch/fractal.json`（统一分形语义树）

所有层级的节点统一使用同一套结构；**移除不该进 Git 的临时态 `delta` 字段**（工作区未提交变更完全由 `facts.json` 承载，避免污染提交与合并冲突）：

```json
{
  "schemaVersion": 2,
  "rootId": "system",
  "scaffolded": false,
  "nodes": {
    "system": {
      "name": "my-workspace",
      "role": "system",
      "summary": "...",
      "why": "...",
      "owns": [],
      "invariants": [],
      "inputs": [{ "id": "in:http", "label": "外部 HTTP 请求", "medium": "http" }],
      "outputs": [{ "id": "out:http", "label": "HTTP 响应", "medium": "http" }],
      "children": ["mod:api", "mod:postgres"],
      "links": [
        {
          "id": "l:in-api",
          "from": { "node": "$self", "port": "in:http" },
          "to": { "node": "mod:api", "port": "in:req" },
          "label": "业务请求接入",
          "medium": "http",
          "kind": "primary",
          "coveredEdges": []
        }
      ],
      "flows": []
    },
    "mod:api": {
      "name": "API 网关",
      "role": "process",
      "moduleId": "api",
      "inputs": [{ "id": "in:req", "label": "HTTP 请求", "medium": "http" }],
      "outputs": [{ "id": "out:sql", "label": "订单落库", "medium": "write" }],
      "children": ["st:api:router", "st:api:repo"],
      "links": [],
      "flows": [],
      "evidenceFiles": ["services/api/src/index.ts"]
    },
    "mod:postgres": {
      "name": "核心关系库",
      "role": "store",
      "moduleId": "postgres",
      "dbBay": "postgres",
      "inputs": [{ "id": "in:write", "label": "订单写入", "medium": "write" }],
      "outputs": [],
      "children": [],
      "links": []
    }
  },
  "concepts": [
    {
      "id": "auth-boundary",
      "name": "鉴权防线",
      "summary": "...",
      "pattern": "鉴权|token|JWT"
    }
  ]
}
```

- **`dbBay` 约定**：Schema v2 正式支持 `dbBay`；当节点 `role === 'store'` 且未显式指定 `dbBay` 时，默认回退为 `node.moduleId`。

### 2.4 `.arch/facts.json`（确定性派生事实文件）

由 `scan` 一次性原子写入，取代旧的 `graph.raw.json` + `diff.summary.json` + `blueprint.status.json`：

- **体积与解析性能优化**：
  - `fileGraph.edges` 按 `(from, to, kind, typeOnly)` 去重聚合，记录 `count` 与首个 `line`，避免大仓膨胀至数十 MB；
  - `facts.json` 采用紧凑 JSON 写入（单行或仅顶层缩进）；
  - `publicFractalModel` **严禁将 `fileGraph` 透传给 `/api/fractal` 响应**，前端只接收编译后的精简架构模型。
- **Diff 基线策略**：保留可选的 `.arch/baseline.json`（供团队/CI 显式锁定长期基线）；若不存在则自动与上一次 `.arch/facts.json` 比对。

---

## 3. 核心工作流：先探查定界，再精准扫描

```mermaid
sequenceDiagram
  participant U as 人类用户
  participant A as Coding Agent (SKILL.md)
  participant CLI as fractal-arch CLI
  participant UI as Viewer (serve)

  U->>A: 为该仓库建立/更新分形架构图
  A->>CLI: fractal-arch census --json
  CLI-->>A: 语言无关目录地形图（Git状态/忽略标记/后缀分布/特征文件名）
  A->>A: 粗略探查（按需读 README/manifest），决定纳管/归并/排除
  A->>U: （仅对歧义目录）简短确认边界
  A->>CLI: 写入 .arch/arch.config.json，运行 fractal-arch scan --init
  CLI-->>A: 生成 .arch/facts.json + 真实 L2 骨架 .arch/fractal.json
  loop 按层语义合成与纠偏
    A->>CLI: fractal-arch context --focus <nodeId> --json
    CLI-->>A: Token 预算化证据包（路由/SQL/边/缺口/Schema）
    A->>CLI: fractal-arch patch --node <nodeId> （原子更新单节点）
    A->>CLI: fractal-arch validate --json
    CLI-->>A: 守恒错误 / 未声明耦合 / 失效证据 / 未纳管目录 / FACT 覆盖率
  end
  A->>U: 启动 fractal-arch serve 供交互审阅
  U->>UI: 分形下钻 / IOAYN 剥洋葱 / 查验源码证据
```

### 3.1 Step 0：`fractal-arch census --json`（语言无关地形 X 光）

- **复用沙盒安全的 `runGit` 封装**：抽出公共 `runGit(dir, args)`（保留现有 [git-status.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/scanner/git-status.mjs#L6-L22) 的 `EPERM` 临时文件回退逻辑），供 `census` 与 `git-status` 共用。
- **准确的 `gitIgnored` 信号获取**：
  - 在 Git 仓库（含嵌套子仓）中，先浅层枚举目录条目，通过 `git check-ignore --stdin -z` 标记被 `.gitignore` 忽略的目录（输出 `gitIgnored: true` 且**不再深入遍历其内部**）；
  - 对未被忽略的目录使用 `git ls-files --cached --others --exclude-standard -z` 精确区分受追踪文件数与未追踪文件数。
- **非 Git 仓与未忽略大目录的性能护栏**：
  - 非 Git 目录明确标出 `hasGit: false`，仅跳过极简通用集（`.git`、`node_modules`、`__pycache__`），不手写易出 Bug 的 `.gitignore` 解析器；
  - 磁盘回退遍历内置硬上限（单目录上限 `maxEntriesPerDir = 2000`、总上限 `maxTotalWalk = 20000`），触顶立即停止深挖并标记 `truncated: true`，确保任何畸形大仓（如未 ignore 的 `.venv`/`site-packages`）都能在百毫秒级返回。
- **客观输出字段**：`path`、`depth`、`hasGit`、`gitIgnored`、`truncated`、`trackedFiles`、`untrackedFiles`、`binaryFiles`、`extHistogram`（Top 8）、`markers`（命中特征文件名）、`sampleFiles`（前 6 个）、`hint`（仅供参考，不替代 Agent 裁决）。

### 3.2 真实 L2 脚手架与 IOAYN `portMappings` 正确设计

> [!IMPORTANT]
> [layout.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/core/layout.mjs#L455-L471) 中 `tracePortPath` 的行为是：**若节点声明了 `portMappings`，直接短路不再遍历其内部 `links`；若叶子节点没有 `links` 且多于 1 进 1 出、又缺 `portMappings`，则会止步。**

因此 [scaffold.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/core/scaffold.mjs) 重构必须严格遵守以下规则：

1. **L1 模块容器严禁写入静态 `portMappings`**：模块容器拥有真实的 L2 `children` 与内部 `links`，`tracePortPath` 会动态递归遍历其内部连线，绝不会在 Agent 修改 L2 连线后产生静默脏路由。
2. **仅为 L2 叶子聚类节点生成推导 `portMappings`**：
   - 基于该 L2 聚类内部文件组成的子图（`fileEdges` 有向可达性 BFS + 同文件共现），若某输入端口归属的文件能到达某输出端口归属的文件，则写入 `{ input, output }` 映射；
   - 无法证明内部可达时不强行连线（保持认知诚实性）。
3. **确定的 L2 聚类与端口收敛规则（防止端口爆炸与循环死锁）**：
   - **聚类分组**：对单 `paths` 模块按其下一级子目录分组（根目录散落文件归入 `root` 组）；对多 `paths` 模块先按 `path` 根名分组（单 path 过大时再下钻一级）。按文件数降序保留最多 6 个主聚类，其余合并入 `other` 聚类，确保子节点总数 ≤ 7（避免触发 `cognitive_overload`）。
   - **端口收敛**：L2 聚类间的连线按 `(fromCluster, toCluster, medium)` 聚合为单通道单对端口，而不是每条 `fileEdge` 建一个端口；双向依赖/循环导入拆分为各自方向的独立 `in:`/`out:` 端口（`tracePortPath` 已有 `seenArrivals`/`seenLinks` 环保护）。
4. **无 Agent 时的保守兜底**：当没有 `.arch/arch.config.json` 时，`scan --init` 基于 `census` 自动排除 `gitIgnored` 与明显环境目录，将 `test/` 等测试目录自动记入 `exclude`；若仓库存在 `src/` 且其下包含 ≥2 个源码子目录，即将其子目录展开为独立 L1 模块，同时保留并列入口目录（如 `bin/`）为独立模块，并在终端提示复核边界或使用 Agent Skill。

### 3.3 `context` + `patch` + `validate` 闭环工具

1. **`fractal-arch context [dir] [--focus <nodeId>] [--budget <tokens>] [--json]`**：
   - 按 Token 预算输出当前层级的结构化证据包（目录普查、模块表面路由/SQL/导出、内部聚类与边、缺失语义项、验证缺口），超出预算确定性截断并回报 `truncatedCount`。
2. **`fractal-arch patch [dir]`（大仓防破坏写入助手）**：
   - 解决 15+ 模块大仓下 `fractal.json` 达数千行导致 Agent 整文件改写耗时易出错的痛点；
   - 支持原子局部操作与批处理契约：
     - `--node <nodeId> --in <json|stdin>`：**默认按顶层字段浅合并（merge）**，传入 `--replace` 时整节点替换；
     - `--remove-node <nodeId>`、`--concept <id> --in <json|stdin>`；
     - `--scaffolded <true|false>`：显式更新根级 `scaffolded` 标志（也可在 patch 节点语义字段时显式关闭）；
     - `--batch <file|stdin>`：单次原子执行多条节点/概念变更（例如同时更新父节点 `links` 与子节点 `inputs/outputs`），避免经过中间破坏态；
     - 写入前自动校验 JSON 结构并原子替换 `.arch/fractal.json`，既保留单文件进 Git 的简洁，又极大提高 Agent 写入可靠性。
3. **`unmappedTerritories` 精准判定**：
   - 仅针对**包含受追踪源码文件**且既不在任何 `modules[].paths` 下、也不命中 `exclude` 的目录触发告警，避免把 `docs/`、`schemas/`、`skills/`、`.github/` 误报为未纳管架构目录；
   - 若配置中存在兜底模块 `paths: ["."]`，在其掩盖顶层独立源码子目录时产出提示信息。

---

## 4. 可插拔 Extractor 架构（异步化、安全边界、跨文件钩子）

### 4.1 统一插件契约与异步 API

> [!WARNING]
> **API 破坏性变更说明（v0.2.0）**：引入 ESM 动态插件加载与 `Promise<FileFacts>` 后，`scanProject()` 将从同步改为 **`async function scanProject(...)`**。同步更新所有调用方：[bin/fractal-arch.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/bin/fractal-arch.mjs)、[src/server/index.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/server/index.mjs)（Worker 线程）及全部测试文件。

```ts
export interface ExtractorPlugin {
  name: string;
  extensions: string[];                        // e.g. ['.go', '.ts', '.py']
  mode?: 'override' | 'augment';               // 默认 'augment'；完整 AST 替换器（如 Tree-sitter）声明 'override'
  detectManifests?(ctx: ManifestContext): Promise<ManifestInfo[]> | ManifestInfo[];
  extractFile(file: string, source: string, ctx: ExtractContext): Promise<FileFacts> | FileFacts;
  resolveImport?(fromFile: string, imp: ImportFact, ctx: ResolveContext): ResolvedTarget | null;
  linkProject?(files: Map<string, FileFacts>, ctx: ProjectLinkContext): Promise<ProjectLinkDelta> | ProjectLinkDelta;
}
```

- **`override` vs `augment` 双模式**：AST 语言解析插件（如 Tree-sitter）可用 `override` 接管特定后缀的内置提取器；业务框架/内部 RPC 插件可用 `augment` 叠加产出额外的 `routes`/`calls`/`queues`，与基础语言提取器和平共存。
- **跨文件后处理阶段（`linkProject`）**：标准化 `routerMounts`、`models`、`orm` 等中间事实，在全部单文件提取完毕后执行跨文件关联（如 Express `app.use('/api', router)`、FastAPI `app.include_router(router, prefix='/v1')`、Python ORM 跨文件模型绑定）。

### 4.2 插件加载安全边界（防第三方仓库 RCE）

- **默认禁止加载所有非内置外部插件**：`arch.config.json` 随仓库提交，无论是相对/绝对路径插件（如 `./.arch/plugins/custom.mjs`）还是目标仓库 `node_modules` 中的 npm 包插件，都可能在扫描时执行任意 JS 代码。因此统一规定：**所有非内置外部插件默认拒绝加载并提示告警，仅当用户显式传入 CLI 标志 `--allow-plugins`（或编程参数 `allowPlugins: true`）时放行**。
- **`serve --preview` 强制禁用全部外部插件**，确保只读预览绝对安全且无绕过口子。
- **包名解析起点**：在显式开启 `--allow-plugins` 后，对 npm 包形式的插件使用 `createRequire(path.join(projectRoot, 'package.json'))` 从目标项目 `node_modules` 解析（回退到 `fractal-arch` 自身安装目录），确保全局安装的 CLI 也能正确加载目标项目安装的插件。

### 4.3 内置 Tier 0 提取器精确修复

1. **HTTP 路由模板匹配与 URL 编码顺序修复**：
   - 在调用 `new URL()` **之前**，先把模板字符串 `${...}`、Express `:id`、FastAPI `{id}`、Django `<int:id>` 归一化为统一占位符段（如 `__param__`），防止 `/users/${id}` 被编码成 `/users/$%7Bid%7D` 导致匹配失效；
   - 匹配优先级：**精确路径匹配 > 模板段匹配**，且结合 `linkProject` 合并路由挂载前缀。
2. **Python 同名包“同模块优先”解析**：
   - 移除 `pyIgnoreTop` 对 `common`/`utils`/`models`/`middleware`/`scripts` 的写死忽略；
   - 解析 `from models import X` 时，**优先在当前文件所属模块的根路径下查找**，命中直接连上模块内 `fileEdges`，未命中再走跨模块 `uniqueOwner` 解析，解决多模块同名子包互相遮蔽的问题。

---

## 5. 内置 Agent Skill、CLI 与反幻觉门禁

### 5.1 CLI 命令全表

| 命令 | 用途 | 关键参数（除 `skill` 外均统一支持 `--arch-dir <dir>`） |
| :--- | :--- | :--- |
| `fractal-arch census [dir]` | 语言无关目录地形普查（Agent 第 0 步） | `--arch-dir <dir>`, `--depth <n>`, `--json` |
| `fractal-arch scan [dir]` | 按配置运行扫描、文件图投影与变更检测 | `--arch-dir <dir>`, `--init`, `--allow-plugins`, `--json` |
| `fractal-arch context [dir]` | 输出面向 Agent 的 Token 预算化证据包 | `--arch-dir <dir>`, `--focus <nodeId>`, `--budget <n>`, `--json` |
| `fractal-arch patch [dir]` | 原子局部/批量修改 `.arch/fractal.json` | `--arch-dir <dir>`, `--node <id>`, `--replace`, `--remove-node <id>`, `--concept <id>`, `--scaffolded <bool>`, `--batch <file>`, `--in <file>` |
| `fractal-arch validate [dir]` | 端口守恒、实证率与反幻觉门禁 | `--arch-dir <dir>`, `--json`, `--strict` |
| `fractal-arch serve [dir]` | 启动交互式审阅与实时排错工作台 | `--arch-dir <dir>`, `--host`, `--port`, `--preview`, `--allowed-hosts`, `--allow-plugins` |
| `fractal-arch export [dir]` | 导出便携只读模型 JSON | `--arch-dir <dir>`, `--out <file>` |
| `fractal-arch skill` | 输出或安装内置 `SKILL.md` 到 Agent 目录 | `--print`, `--install <path>` |

### 5.2 反幻觉门禁增强（`validate`）

- 新增与规范化诊断检查项：
  - `stale_evidence`：替代历史 `stale_blueprint`，统一标识节点/模块证据陈旧；
  - `overbroad_covered_edge`：禁止/告警滥用全通配符（如 `coveredEdges: ["*->*"]`）掩盖 `undeclared_coupling`；
  - `cross_module_evidence`：校验 L1/L2 节点的 `evidenceFiles` 是否越界指向其他模块的文件；
  - `unmapped_territory`：报告含受追踪源码但未纳管也未显式排除的目录。
- `validate --json` 输出补充 `epistemicSummary: { FACT, INFERENCE, DEBT, CONFLICT, factRatio }`。
- **明确 `--strict` 语义**：普通模式仅 `errors.length > 0` 返回退出码 1；`--strict` 模式下存在任意以下高危告警也返回退出码 1：`architecture_violation`、`broken_evidence`、`stale_evidence`、`undeclared_coupling`、`unmapped_territory`、`overbroad_covered_edge`。

### 5.3 `skills/fractal-arch/SKILL.md` 标准作业流程

随包发布，固化：
1. **探查定界**：必先跑 `census --json`，遇到可疑目录读其 README/manifest，用 4 种处置落盘 `arch.config.json`；
2. **精准扫描**：执行 `scan --init`；
3. **分片合成**：先 `context --json` 合成 L0，再按需 `context --focus <nodeId>` 并用 `patch`（单节点或 `--batch`）原子写入 L1/L2 语义、Flow 与 Concept，并置 `scaffolded: false`；
4. **门禁自愈**：循环 `validate --json` 消除守恒错误、未声明耦合、越界证据与宽泛通配符；
5. **增量维护**：已有架构时仅针对 `stale_evidence`/`broken_evidence`/`unmapped_territory`/`undeclared_coupling` 局部修补。

---

## 6. 核心、Server 与 Viewer 重构及容错规范

### 6.1 目标代码目录结构

```text
fractal-arch/
├── bin/fractal-arch.mjs
├── schemas/
│   ├── arch.config.schema.json
│   └── fractal.schema.json
├── skills/
│   └── fractal-arch/SKILL.md
├── types/
│   └── index.d.ts
├── src/
│   ├── core/
│   │   ├── schema.mjs          # Schema v2 常量、角色谓词与基础校验
│   │   ├── compile.mjs         # 节点树编译与事实挂载
│   │   ├── validate.mjs        # 端口守恒、反幻觉与漂移校验
│   │   ├── epistemic.mjs       # FACT / INFERENCE / DEBT / CONFLICT 实证分类
│   │   ├── cognition.mjs       # 认知缺口汇总
│   │   ├── concepts.mjs        # 概念防线索引
│   │   ├── evidence.mjs        # 证据白名单与安全片段读取
│   │   ├── scaffold.mjs        # 基于 fileGraph 的真实 L2 聚类与叶子 portMappings
│   │   ├── layout.mjs          # 布局引擎（容错降级 + 二叉堆 + 空间分桶 A* + 自动折行）
│   │   └── model.mjs           # 统一公开入口
│   ├── scanner/
│   │   ├── census.mjs          # 语言无关仓库地形普查（含性能护栏）
│   │   ├── git-status.mjs      # 共享 runGit 封装与 Git 变更状态
│   │   ├── plugin-loader.mjs   # 安全异步 Extractor 插件加载器
│   │   ├── project.mjs         # 文件图 -> 模块图投影、HTTP 模板匹配与证据新鲜度
│   │   ├── index.mjs           # async scanProject 编排入口
│   │   └── extractors/
│   │       ├── ts-js.mjs
│   │       ├── python.mjs
│   │       └── sql.mjs
│   ├── agent/
│   │   ├── context.mjs         # Token 预算化合成上下文包生成器
│   │   ├── patch.mjs           # fractal.json 原子单节点修补器
│   │   └── skill.mjs           # 内置 Skill 读取与安装助手
│   ├── server/
│   │   └── index.mjs           # 排错工作台 HTTP/SSE Server
│   └── viewer/                 # 零构建原生浏览器 ESM
│       ├── index.html
│       ├── app.js
│       ├── embed.js            # 公共入口（100% 保持宿主嵌入 API 向后兼容）
│       ├── state.js            # 实例独立状态与投影计算
│       ├── canvas.js           # SVG 渲染（全量 CSS 变量主题）
│       ├── interactions.js     # 缩放/拖拽/快捷键/搜索
│       ├── inspector.js        # 检视面板/证据面板/校验排错面板
│       ├── matrix.js           # DSM 交互矩阵
│       └── styles.css
└── test/
    ├── census.test.mjs
    ├── scanner.test.mjs
    ├── scaffold.test.mjs
    ├── model.test.mjs
    ├── context-patch.test.mjs
    ├── layout.test.mjs
    ├── server.test.mjs
    └── viewer.test.mjs         # 使用 devDependency (happy-dom) 做真实 DOM 隔离测试
```

### 6.2 宿主嵌入 API 兼容性承诺

- **数据层为 v0.2.0 破坏性升级**（统一至 Schema v2 与 `async scanProject`）；
- **Viewer 宿主嵌入接口保持 100% 向后兼容**：`mountFractalViewer(container, options)`（含 `model`、`apiBase`、`enableSse`、`theme`、`compact`、`defaultDrawerOpen`、`overlay`、`onSelectNode`、`onNavigate`、`onModelChange`、`onReadEvidence`、`onFullscreenChange`）及返回的 Controller API（`setModel`、`setOverlay`、`navigate`、`selectNode`、`fit`、`toggleFullscreen`、`setFullscreen`、`isFullscreen`、`destroy`）签名与行为全部保持不变。

### 6.3 关键工程修复与容错清单

| 模块 | 问题 | 治本方案 |
| :--- | :--- | :--- |
| [server/index.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/server/index.mjs) | `!model.validation.ok` 抛 503；热更新静默吞错；反代 HTTPS 误杀 403；静态白名单漏新 ESM 文件 | 允许返回校验失败模型并透传错误；JSON 损坏时保留旧缓存并通过默认 SSE `data` 通道发送 `{ type: 'parse-error', message }`（**绝不使用浏览器保留的 `event: error`**）；Origin 校验兼容 `https://` 与 `X-Forwarded-Proto`；同步放行 `/viewer/*.js` 拆出的全部原生 ESM 模块 |
| [layout.mjs](file:///home/scc/Systemsmith/self-authored/fractal-arch/src/core/layout.mjs) | 遇到 `dangling_child` / `dangling_link` 白屏崩溃；A\* `open.sort()` + `O(\|used\|)` 线性扫描卡顿；非 layered 永不换行 | 容错过滤缺失的 `child`/端点；A\* 采用**二叉最小堆 + `used` 横纵坐标空间分桶 + 最大扩展步数熔断兜底**；拖拽期轻量连线预览，松手后精算；非 layered 按 3–4 列自动折行；删除硬编码中文段落切分词 |
| `src/viewer/*` | 遇到 `invalid_root` 抛异常白屏；Truth 面板残留旧 `delta` 区块；全局 DOM `id` 与宿主冲突；连线媒介缺色与暗色不同步；`overlay.nodeBadges` 与 `进入内部` 重叠；外部 SQL 搜索点击无效；初始焦点快捷键失效 | `invalid_root` 降级仅渲染头部与 Truth 排错抽屉（M2 先行落地，M3 迁出）；Truth 面板移除旧 `delta` 区块，改为展示 `facts.diff` 与 `unmappedTerritories`；全部全局 `id` 改为 `data-role`；补全 `import/queue/database/shared-db` 配色并全部改用 CSS 变量；`styles.css` 纳入 `domain` 角色；`overlay-badge` 独立槽位防重叠；`nodeId: null` 的 DB 搜索项直开 SQL 证据；独立模式快捷键挂 `window`（嵌入模式限 `root`） |
| [package.json](file:///home/scc/Systemsmith/self-authored/fractal-arch/package.json) | 缺少 `./viewer/styles.css` 导出、`"files"` 与 `.d.ts`；前端零测试 | 补齐 exports（含 `./viewer/styles.css`、`./schemas/*`、`./types`）、`"files"` 字段与 `types/index.d.ts`；仅在 `devDependencies` 引入 `happy-dom` 运行 `test/viewer.test.mjs`（核心零运行时依赖不变） |

---

## 7. 分阶段实施路线与验收标准（M1a → M4）

### M1a：Schema v2、核心模块化拆分与语义解耦
- **交付物**：
  - `schemas/arch.config.schema.json`、`schemas/fractal.schema.json`
  - 拆分 `src/core/`（`schema` / `compile` / `validate` / `epistemic` / `cognition` / `concepts` / `evidence` / `model`），彻底清除旧宿主残留格式与 `node.level` 硬编码
  - 升级 `validate`（支持 `overbroad_covered_edge`、`cross_module_evidence`、`unmapped_territory`、`epistemicSummary`、`--strict`）
  - 加固 `layoutLevel` 对失效模型的容错降级渲染
- **验收标准**：
  - 支持 3 层与 4 层（含 `domain`）两种模型树，L2/L3 内部连线均能正确匹配 `fileEdges` 获得 `FACT` 实证；
  - 传入含悬空 child/link 的非法模型时 `layoutLevel` 不抛异常；核心单测全过。

### M1b：语言无关 Census、异步可插拔扫描器与真实 L2 脚手架
- **交付物**：
  - 共享 `runGit` 封装 + `src/scanner/census.mjs`（含 `git check-ignore` 与大目录条数熔断）+ `fractal-arch census --json`
  - `src/scanner/plugin-loader.mjs`（防 RCE 默认拦截全部非内置外部插件、`--allow-plugins`、`projectRoot` 包解析、`override`/`augment` 模式、`linkProject` 跨文件钩子）
  - `async scanProject` + 升级版 `ts-js` / `python`（同模块优先）/ `sql` + HTTP 模板匹配（先归一化再 `new URL()`）+ 聚合版 `facts.json`
  - 重构 `src/core/scaffold.mjs`（多 path 聚类规则、端口收敛、仅对 L2 叶子推导 `portMappings`）
- **验收标准**：
  - 模拟“大仓多子项目 + 中间夹杂 Python 包目录”集成测试：`census --json` 暴露完整信号，`arch.config.json` 支持排除与归并，扫描零污染；
  - 在测试中编写一个极简第三方 Go 提取器插件（`augment` / `override`），验证插件契约与防 RCE 安全拦截真实生效；
  - 对 `fractal-arch` 自身无 AI 运行 `scan --init`：自动分出 `bin / core / scanner / server / viewer`（不含 `test`），L2 非空，IOAYN 剥洋葱跑通多跳真实 `FACT` 链路。

### M2：Agent Skill 闭环、`context` / `patch` 工具、排错工作台与本仓 Dogfooding
- **交付物**：
  - `src/agent/context.mjs` + `src/agent/patch.mjs`（含默认 merge / `--replace` / `--scaffolded` / `--batch`）+ `src/agent/skill.mjs`
  - `skills/fractal-arch/SKILL.md` + `fractal-arch skill [--print | --install]`
  - 重构 `src/server/index.mjs`（放行非法模型、统一 SSE `data` payload、反代 HTTPS Origin 修复、支持 async Worker）
  - 在现有 `src/viewer/embed.js` 中先行补齐最小化 `invalid_root` 降级、SSE `parse-error` 提示条，并将 Truth 面板旧 `delta` 区块替换为 `facts.diff` 与 `unmappedTerritories`（M3 拆分模块时原样迁出）
  - 使用本仓库自己的 `SKILL.md` 为 `fractal-arch` 生成高质量 `.arch/` 完成端到端 Dogfooding
- **验收标准**：
  - 故意破坏 `.arch/fractal.json` 端口守恒或 `rootId` 后，`serve` 正常打开且 UI 清晰展示错误清单，修复后 SSE 自动恢复；
  - `fractal-arch validate . --strict --json` 返回 `ok: true`、0 错误、0 高危告警。

### M3：Viewer 模块化重构、A\* 性能优化、打包规范与前端测试
- **交付物**：
  - 拆分 `src/viewer/embed.js` 为原生浏览器 ESM 模块，清除全部全局 DOM `id`，同步扩展 Server 静态文件白名单
  - 升级 `src/core/layout.mjs`（最小堆 + `used` 空间分桶 + 步数熔断 + 拖拽预览 + 非 layered 自动折行）
  - 修复全部前端配色、暗色切换、`overlay-badge` 重叠、快捷键、外部 SQL 搜索 Bug；清理死代码与重复 CSS
  - 完善 `package.json`（exports + `files`）、`types/index.d.ts`、`README.md` 与 `test/viewer.test.mjs`（`happy-dom`）
- **验收标准**：
  - 宿主嵌入 API 100% 向后兼容；同页双实例挂载无任何 DOM ID 冲突与状态串扰；
  - 20+ 节点 / 40+ 边大图布局与拖拽响应流畅；全量测试（含 Viewer 测试）全部通过。

### M4：首个高精度语言插件示范（可选 Tree-sitter 插件）
- **交付物**：
  - 提供独立可选插件示范（基于 `web-tree-sitter`，通过 `arch.config.json#plugins` 挂载），实测覆盖 Go / Rust / Python / TS AST 提取
- **验收标准**：
  - 核心包依然保持零运行时依赖；挂载插件后对 Go / Rust 测试仓库能准确提取跨模块依赖并产出真实 `FACT` 边。
