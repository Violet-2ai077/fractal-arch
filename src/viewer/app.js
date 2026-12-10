import { mountFractalViewer } from './embed.js';

let rootId, syncingHistory = false, initialized = false;
let overlaySeq = 0;
async function syncOverlay() {
  const seq = ++overlaySeq;
  try {
    const res = await fetch('/api/overlay');
    if (!res.ok) return;
    const overlay = await res.json();
    if (seq === overlaySeq) viewer.setOverlay(overlay);
  } catch {}
}
const fromHash = () => {
  const id = new URLSearchParams(location.hash.slice(1)).get('node') || rootId;
  if (id && viewer) { syncingHistory = true; try { viewer.navigate(id); } finally { syncingHistory = false; } }
};
const viewer = mountFractalViewer(document.getElementById('app'), {
  apiBase: '', enableSse: true,
  onModelChange(model) {
    rootId = model.rootId;
    document.title = model.nodes?.[model.rootId]?.name || model.rootId || 'Fractal Architecture';
    if (!initialized) { initialized = true; queueMicrotask(fromHash); }
    syncOverlay();
  },
  onNavigate(id) {
    if (syncingHistory) return;
    const hash = '#node=' + encodeURIComponent(id);
    if (location.hash !== hash) history.pushState(null, '', hash);
  },
});
window.addEventListener('popstate', fromHash);
