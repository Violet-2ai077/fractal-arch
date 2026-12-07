# fractal-arch

**v0.2.0 — Agent-Native 架构编译器、证据验证器与交互式浏览器**

`fractal-arch` 以 **零运行时依赖**（Node.js ≥ 20）将代码仓库中的静态事实、架构边界与业务语义组织为可验证、可交互的分形架构地图（支持默认 3 层 `L0 system → L1 模块 → L2 内部组件` 及大仓可选 4 层 `L1 domain`）。通过 **IOAYN 输入剥洋葱 / 输出逆向溯源** 追踪端口因果链，以 **FACT / INFERENCE / DEBT / CONFLICT** 区分静态实证与语义推导，并提供面向 Coding Agent 的完整闭环工具链与实时排错工作台。

## 核心架构（Schema v2）

所有架构数据统一收敛至 `.arch/` 下的 2 个声明文件（进 Git） + 1 个派生事实文件（可 `.gitignore`）：

- `.arch/arch.config.json`：物理边界契约（`modules` 支持多 `paths` 归并与虚拟 `store` `paths: []`、安全 glob `exclude`、架构红线 `forbidden`、可选 `plugins`）
- `.arch/fractal.json`：统一分形语义树（节点、端口、连线、业务 Flow、概念防线、L2 叶子 `portMappings`）
- `.arch/facts.json`：确定性扫描派生产物（聚合文件图 `fileGraph`、模块图 `graph`、路由/SQL、`diff`、`evidenceStatus`、`unmappedTerritories`）

## CLI 命令全表

除 `skill` 外，所有命令统一支持 `--arch-dir <dir>`（相对项目根目录解析，默认 `.arch`）：

| 命令 | 用途 | 关键参数 |
| :--- | :--- | :--- |
| `fractal-arch census [dir]` | 语言无关目录地形普查（含 `git check-ignore` 与遍历熔断） | `--arch-dir`, `--depth <n>`, `--json` |
| `fractal-arch scan [dir]` | 确定性扫描、L2 聚类脚手架与变更检测 | `--arch-dir`, `--init`, `--allow-plugins`, `--json` |
| `fractal-arch context [dir]` | 输出面向 Coding Agent 的 Token 预算化证据包 | `--arch-dir`, `--focus <nodeId>`, `--budget <n>`, `--json` |
| `fractal-arch patch [dir]` | 原子局部合并 / 替换 / 批量事务修补 `fractal.json` | `--arch-dir`, `--node`, `--replace`, `--remove-node`, `--concept`, `--scaffolded`, `--batch`, `--in` |
| `fractal-arch validate [dir]` | 端口守恒、实证率与反幻觉门禁 | `--arch-dir`, `--json`, `--strict` |
| `fractal-arch serve [dir]` | 启动交互式审阅与实时排错工作台（放行非法模型、SSE `parse-error`） | `--arch-dir`, `--host`, `--port`, `--preview`, `--allowed-hosts`, `--allow-plugins` |
| `fractal-arch export [dir]` | 导出便携只读模型 JSON（剥离 `fileGraph` 与本机路径） | `--arch-dir`, `--out <file>` |
| `fractal-arch skill` | 输出或安装内置 Coding Agent `SKILL.md` | `--print`, `--install <path>` |

## 快速开始

```sh
# 1. 地形普查（Agent 第 0 步）
fractal-arch census . --json

# 2. 扫描并生成 .arch/arch.config.json、.arch/fractal.json、.arch/facts.json
fractal-arch scan . --init

# 3. 导出 Token 预算证据包并原子修补语义
fractal-arch context . --focus mod:core --json
fractal-arch patch . --node mod:core --in patch.json

# 4. 运行反幻觉与端口守恒门禁（CI 推荐 --strict）
fractal-arch validate . --strict --json

# 5. 启动实时交互与排错工作台
fractal-arch serve .
```

### 插件安全边界

`arch.config.json#plugins` 支持异步提取器插件（`mode: 'override' | 'augment'` 及跨文件 `linkProject` 钩子）。为防止第三方仓库 RCE，**所有非内置外部插件默认拒绝加载**，必须显式传入 `--allow-plugins`（编程参数 `allowPlugins: true`），且 `serve --preview` 强制禁用全部外部插件。

## 嵌入宿主应用

Viewer 为零构建原生浏览器 ESM，使用 `data-role` 彻底隔离 DOM（零全局 `id` 冲突），支持同页多实例挂载：

```js
import { mountFractalViewer } from 'fractal-arch/viewer';
// 样式通过 `fractal-arch/viewer/styles.css` 加载

const viewer = mountFractalViewer(document.querySelector('#architecture'), {
  model,
  theme: 'auto',
  overlay: {
    title: '本周变更影响',
    summary: '高亮变更涉及的模块',
    highlightedNodeIds: ['mod:api'],
    nodeBadges: { 'mod:api': '4 commits' },
    dimUnmatched: true
  },
  onSelectNode(node) { /* ... */ },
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

## License

[MIT](LICENSE)
