import { isInternalNode, isModuleContainer } from './schema.mjs';

function mermaidId(id) {
  return 'n_' + String(id).replace(/[^A-Za-z0-9_]/g, '_');
}

function escapeMermaidLabel(text) {
  return String(text ?? '')
    .replace(/"/g, '&quot;')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function roleLabel(role, lang) {
  const zh = {
    system: '系统',
    domain: '业务域',
    process: '进程/适配',
    store: '数据仓',
    foundation: '契约底座',
    station: '工站',
    component: '组件',
  };
  return lang === 'zh' ? (zh[role] ?? role) : role;
}

/**
 * Render a deterministic, schema-accurate Markdown architecture report from a compiled FractalModel.
 */
export function renderMarkdownReport(model, { lang = 'zh' } = {}) {
  const zh = lang !== 'en';
  const root = model.nodes[model.rootId];
  const allNodes = Object.values(model.nodes);
  const domains = allNodes.filter(n => n.role === 'domain' && !isModuleContainer(n));
  const modules = allNodes.filter(isModuleContainer);
  const components = allNodes.filter(isInternalNode);
  const ep = model.validation?.epistemicSummary ?? {};
  const lines = [];

  lines.push(`# ${root?.name || model.rootId}${zh ? ' 架构报告（fractal-arch）' : ' Architecture Report (fractal-arch)'}`);
  lines.push('');
  if (root?.summary) {
    lines.push(`> ${root.summary}`);
    lines.push('');
  }

  // Quality & Epistemic Scorecard
  lines.push(zh ? '## 质量门禁与认知指标' : '## Quality Gate & Epistemic Summary');
  lines.push('');
  lines.push(zh ? '| 指标 | 值 |' : '| Metric | Value |');
  lines.push('| :--- | :--- |');
  lines.push(`| ${zh ? '模型校验 (ok)' : 'Validation ok'} | ${model.validation?.ok ? '✓ pass' : '✕ fail'} (${model.validation?.errors?.length ?? 0} errors / ${model.validation?.warnings?.length ?? 0} warnings) |`);
  lines.push(`| ${zh ? '结构规模' : 'Structure'} | ${allNodes.length} ${zh ? '节点' : 'nodes'} · ${domains.length} ${zh ? '域' : 'domains'} · ${modules.length} ${zh ? '模块' : 'modules'} · ${components.length} ${zh ? '组件' : 'components'} |`);
  lines.push(`| FACT / INFERENCE | ${ep.FACT ?? 0} / ${ep.INFERENCE ?? 0} (${zh ? '实证率' : 'factRatio'} ${((ep.factRatio ?? 0) * 100).toFixed(1)}%) |`);
  lines.push(`| RELAY (${zh ? '边界委派' : 'port delegation'}) | ${ep.RELAY ?? 0} (${zh ? '已承接实证' : 'grounded'} ${ep.groundedRelay ?? 0}) |`);
  lines.push(`| DEBT / CONFLICT | ${ep.DEBT ?? 0} / ${ep.CONFLICT ?? 0} |`);
  lines.push('');

  // Mermaid Overview Diagram (solid = FACT, dashed = INFERENCE, amber = DEBT)
  lines.push(zh ? '## 全景拓扑' : '## Architecture Overview');
  lines.push('');
  lines.push('```mermaid');
  lines.push('flowchart TB');
  if (domains.length) {
    for (const dom of domains) {
      lines.push(`  subgraph ${mermaidId(dom.id)}["${escapeMermaidLabel(dom.name)}"]`);
      for (const childId of dom.children) {
        const mod = model.nodes[childId];
        if (!mod) continue;
        const meta = `${mod.metrics?.fileCount ?? 0} ${zh ? '文件' : 'files'} · ${mod.children.length} ${zh ? '组件' : 'components'}`;
        lines.push(`    ${mermaidId(mod.id)}["${escapeMermaidLabel(mod.name)}<br/>${meta}"]`);
      }
      lines.push('  end');
    }
  } else {
    for (const mod of modules) {
      const meta = `${mod.metrics?.fileCount ?? 0} ${zh ? '文件' : 'files'} · ${mod.children.length} ${zh ? '组件' : 'components'}`;
      lines.push(`  ${mermaidId(mod.id)}["${escapeMermaidLabel(mod.name)}<br/>${meta}"]`);
    }
  }

  // Collect peer links at root & domain level for overview diagram
  const renderedEdges = new Set();
  for (const container of [root, ...domains].filter(Boolean)) {
    for (const link of container.links ?? []) {
      if (link.from.node === '$self' || link.to.node === '$self') continue;
      const fromNode = model.nodes[link.from.node];
      const toNode = model.nodes[link.to.node];
      if (!fromNode || !toNode) continue;
      const key = `${fromNode.id}->${toNode.id}:${link.epistemic?.kind || 'INFERENCE'}`;
      if (renderedEdges.has(key)) continue;
      renderedEdges.add(key);
      const isFact = link.epistemic?.kind === 'FACT';
      const arrow = isFact ? '-->' : '-.->';
      const lbl = escapeMermaidLabel(link.label || link.medium);
      lines.push(`  ${mermaidId(fromNode.id)} ${arrow}|"${lbl}"| ${mermaidId(toNode.id)}`);
    }
  }
  lines.push('```');
  lines.push('');
  lines.push(zh
    ? '- 实线 (`-->`) = 静态扫描实证 (`FACT`)；虚线 (`-.->`) = 跨边界语义推导 (`INFERENCE`) 或治理债。'
    : '- Solid (`-->`) = statically verified (`FACT`); dashed (`-.->`) = semantic `INFERENCE` or `DEBT`.');
  lines.push('');

  // Domains & Modules Inventory
  if (domains.length) {
    lines.push(zh ? '## 架构域与模块清单' : '## Domains & Modules');
    lines.push('');
    for (const dom of domains) {
      lines.push(`### ${dom.name} (\`${dom.id}\`)`);
      lines.push('');
      if (dom.summary) {
        lines.push(`> ${dom.summary}`);
        lines.push('');
      }
      lines.push(zh ? '| 模块 | 角色 | 文件 | 路由 | 组件 | 说明 |' : '| Module | Role | Files | Routes | Components | Summary |');
      lines.push('| :--- | :--- | ---: | ---: | ---: | :--- |');
      for (const childId of dom.children) {
        const mod = model.nodes[childId];
        if (!mod) continue;
        lines.push(`| **${mod.name}** (\`${mod.id}\`) | ${roleLabel(mod.role, lang)} | ${mod.metrics?.fileCount ?? 0} | ${mod.metrics?.routeCount ?? 0} | ${mod.children.length} | ${(mod.summary || '').replace(/\|/g, '\\|').slice(0, 120)} |`);
      }
      lines.push('');
    }
  } else if (modules.length) {
    lines.push(zh ? '## 模块清单' : '## Modules');
    lines.push('');
    lines.push(zh ? '| 模块 | 角色 | 文件 | 路由 | 组件 | 说明 |' : '| Module | Role | Files | Routes | Components | Summary |');
    lines.push('| :--- | :--- | ---: | ---: | ---: | :--- |');
    for (const mod of modules) {
      lines.push(`| **${mod.name}** (\`${mod.id}\`) | ${roleLabel(mod.role, lang)} | ${mod.metrics?.fileCount ?? 0} | ${mod.metrics?.routeCount ?? 0} | ${mod.children.length} | ${(mod.summary || '').replace(/\|/g, '\\|').slice(0, 120)} |`);
    }
    lines.push('');
  }

  // Components Inventory
  if (components.length) {
    lines.push(zh ? '## 内部组件清单' : '## Internal Components');
    lines.push('');
    for (const mod of modules) {
      const comps = mod.children.map(id => model.nodes[id]).filter(Boolean);
      if (!comps.length) continue;
      lines.push(`**${mod.name}** (\`${mod.moduleId || mod.id}\`)`);
      lines.push('');
      for (const comp of comps) {
        const evCount = comp.evidenceFiles?.length ?? 0;
        lines.push(`- **${comp.name}**${comp.summary ? ` — ${comp.summary}` : ''} (${evCount} ${zh ? '个证据文件' : 'evidence files'})`);
      }
      lines.push('');
    }
  }

  // Flows
  const allFlows = allNodes.flatMap(n => (n.flows ?? []).map(flow => ({ owner: n, flow })));
  if (allFlows.length) {
    lines.push(zh ? '## 业务流程（Flows）' : '## Business Flows');
    lines.push('');
    for (const { owner, flow } of allFlows) {
      lines.push(`- **${flow.name}** (${zh ? '挂在' : 'on'} \`${owner.id}\`)`);
      for (const step of flow.steps ?? []) {
        const stepNode = model.nodes[step.nodeId];
        lines.push(`  ${step.order}. \`${step.nodeId}\`${stepNode ? ` (${stepNode.name})` : ''} — ${step.action || step.packet || ''}`);
      }
    }
    lines.push('');
  }

  // Concepts (guaranteed zero `undefined` via model.nodes resolution)
  if (model.concepts?.length) {
    lines.push(zh ? '## 跨切面概念（Concepts）' : '## Cross-Cutting Concepts');
    lines.push('');
    for (const c of model.concepts) {
      lines.push(`- **${c.name}**${c.summary ? ` — ${c.summary}` : ''}`);
      const involved = [...new Set([...(c.enforcedNodeIds ?? []), ...(c.mentionedNodeIds ?? []), ...(c.nodeIds ?? [])])]
        .map(id => model.nodes[id]?.name ? `${model.nodes[id].name} (\`${id}\`)` : `\`${id}\``);
      if (involved.length) {
        lines.push(`  - ${zh ? '涉及节点' : 'Nodes'}：${involved.join('、')}`);
      }
      for (const inv of c.invariants ?? []) {
        const invNodeName = inv.nodeName || model.nodes[inv.nodeId]?.name || inv.nodeId || root?.name || 'system';
        lines.push(`  - ${zh ? '强制不变量' : 'Invariant'}（${invNodeName}）：${inv.text}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}
