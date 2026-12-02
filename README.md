# fractal-arch

将代码中的依赖、边界和证据组织为可交互的架构地图。`fractal-arch` 以 Fractal 结构逐层浏览系统（L0）→ 模块（L1）→ 内部站点（L2），用 IOAYN 输入剥洋葱与输出逆向溯源追踪端口之间的因果链。模型区分 **FACT / INFERENCE / DEBT / CONFLICT**，让扫描证据、语义推断和待解决问题各有位置。

画布采用 Calm Layered Bus：默认降低密集连线的视觉强度，聚焦后点亮相关路径；DSM Interaction Matrix 则以矩阵检查模块间的输入输出契约。支持业务 Flow、概念防线、证据检视和搜索。Node.js ≥ 20，零运行时依赖。

## 快速开始

在项目目录中，或从其他目录传入项目路径：

```sh
npm install -g fractal-arch
fractal-arch scan /path/to/repo --init
fractal-arch validate /path/to/repo
fractal-arch serve /path/to/repo
fractal-arch export /path/to/repo --out ./fractal-model.json
```

打开 `serve` 输出的本地地址。`scan --init` 发现模块并在 `.arch/` 中生成初始配置与模型；后续 `scan` 更新扫描事实。`validate --json` 适合 CI，`serve --preview` 提供只读浏览。使用 `--arch-dir <dir>` 可指定架构数据目录。

相同命令适用于单仓库、包含 `apps/`、`packages/` 或 `services/` 的 monorepo，以及包含多个独立 Git 仓库的 workspace：

```sh
fractal-arch scan /path/to/monorepo --init
fractal-arch serve /path/to/monorepo

fractal-arch scan /path/to/workspace --init
fractal-arch validate /path/to/workspace
fractal-arch serve /path/to/workspace
fractal-arch export /path/to/workspace --out ./workspace-model.json
```

Workspace 可通过 `systemsmith.yaml` 的 `spec.projects` 声明项目；已有 `.arch/arch.config.json` 时使用其模块配置。自动发现提供起点，模块边界和业务语义仍可由团队维护。

## 工作流

1. **Deterministic Scan**：发现项目、静态依赖、路由、数据库对象与工作区变更，生成可追溯的扫描事实。
2. **AI Semantic Synthesis**：由团队或 AI 基于事实补充职责、业务链路、端口和不变量；初始 scaffold 本身即可浏览。
3. **Port Conservation Gate**：运行 `validate`，检查层级边界的端口与连线守恒，并审视事实、推断、治理债和冲突。扫描事实不自动等同于业务语义。

## 嵌入宿主应用

导入浏览器 ESM 与样式，给容器设置明确高度。`model` 是内存中的 `FractalModel`（例如 CLI export 的 JSON），嵌入模式无需 HTTP 或 SSE：

```js
import { mountFractalViewer } from 'fractal-arch/viewer';
// 在宿主 HTML 中加载 viewer/styles.css，并为容器设置高度。

const viewer = mountFractalViewer(document.querySelector('#architecture'), {
  model,
  theme: 'auto',
  overlay: {
    title: '本周 Workline 影响',
    summary: '展示本周变更涉及的模块',
    highlightedNodeIds: ['module:api'],
    nodeBadges: { 'module:api': '本周 4 提交' },
    dimUnmatched: true
  },
  onSelectNode(node) { updateWorklineFilter(node.id); },
  async onReadEvidence(request) {
    // 由宿主执行权限检查并返回 snippet，或抛出错误。
    return await readAllowedEvidence(request);
  }
});

viewer.setOverlay(null);          // 清除影响投影
viewer.setModel(nextModel);       // 更新模型
viewer.navigate('module:api');   // 进入某一层级
viewer.selectNode('module:api'); // 选中节点并通知宿主
viewer.fit();
viewer.destroy();                // 卸载实例及监听器
```

将项目的 `src/viewer/styles.css` 作为静态资源部署后使用 `<link rel="stylesheet" href=".../styles.css">`。`onReadEvidence` 接收 `{ kind: 'file', file, line }` 或 `{ kind: 'sql', target }`；返回服务端相同格式的 snippet（或 SQL snippet 数组）。未提供回调的内存模式不会请求原始证据，点击时显示不可预览提示。

也可省略 `model`，用 `apiBase` 指向提供 `/api/fractal`、`/api/evidence`、`/api/sql-evidence`、`/api/scan` 和 `/events` 的服务。此时 SSE 默认开启；通过 `enableSse: false` 关闭。传入 `model` 时 SSE 默认关闭。`theme` 可选 `light`、`dark` 或 `auto`。每次挂载创建独立实例，覆盖层可随时更新或在视图中关闭。

## 操作

| 操作 | 效果 |
| --- | --- |
| 右键拖动或中键拖动画布 | 平移 |
| 短按右键、单击空白或 `Esc` | 清除选中与投影，返回当前层级全景 |
| 双击空白 / 双击容器 | 适应视图 / 进入内部 |
| 左键拖动卡片、端口、连线、标签或 `×N` | 调整布局；使用「↺ 重置布局」还原 |
| 滚轮 / `+`、`−` 按钮 | 缩放 |
| `/` 或 `Ctrl/Cmd+K` | 搜索 |
| `R` | 适应视图 |
| `←` / `→` | 切换 Flow 步骤或 Peel 层数 |
| `Backspace` | 清除当前焦点或返回上一级 |

## License

[MIT](LICENSE)
