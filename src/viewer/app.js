import { layoutLevel, separateLabels, tracePortPath } from '../core/layout.mjs';
import { mountFractalViewer } from './embed.js';

let viewer, rootId, syncingHistory = false, initialized = false;
const fromHash = () => {
  const id = new URLSearchParams(location.hash.slice(1)).get('node') || rootId;
  if (id && viewer) { syncingHistory = true; try { viewer.navigate(id); } finally { syncingHistory = false; } }
};
viewer = mountFractalViewer(document.getElementById('app'), {
  apiBase: '', enableSse: true,
  onModelChange(model) {
    rootId = model.rootId;
    document.title = model.nodes?.[model.rootId]?.name || model.rootId || 'Fractal Architecture';
    if (!initialized) { initialized = true; queueMicrotask(fromHash); }
  },
  onNavigate(id) {
    if (syncingHistory) return;
    const hash = '#node=' + encodeURIComponent(id);
    if (location.hash !== hash) history.pushState(null, '', hash);
  }
});
window.addEventListener('popstate', fromHash);
