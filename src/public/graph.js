import { routeGraphEdges } from './edge-routing.js';
import { cleanGraphPlan, computeGraphLayout, computeIncrementalLayout, placeAdditionalNodes, layoutSignature, studySequenceOrder, relationLabelGeometry } from './graph-layout.js';
import { essentialGraphPlan } from './graph-presentation.js';
import { smoothEdgePath } from './edge-path.js';
import { plainText, safeImageURL } from './markdown.js';

const NS = 'http://www.w3.org/2000/svg';

// Historical directed links keep their own captions, ids and meaning.
const directedStyle = { color: '#506890', dash: '', arrow: true, width: 2 };
const RELATIONS = {
  sequence: { label: '学习顺序', ...directedStyle },
  parallel: { label: '并列', color: '#7046a0', dash: '7 4', arrow: false, width: 2 },
  branch: { label: '归属', ...directedStyle },
  extends: { label: '延伸', ...directedStyle },
  prerequisite: { label: '前置', color: '#92510b', dash: '6 4', arrow: true, width: 2.1 },
  evidence: { label: '依据', ...directedStyle },
  contradicts: { label: '辨析', ...directedStyle },
  applies: { label: '应用', color: '#29644d', dash: '', arrow: true, width: 2 },
};

const NOTE_TYPES = {
  concept: ['概念', '◎'], definition: ['概念', '◎'], paper: ['文献', '▤'],
  literature: ['文献', '▤'], question: ['问题', '?'], insight: ['思考', '✦'],
  thought: ['思考', '✦'], method: ['方法', '⌘'], experiment: ['实验', '⚗'],
  conversation: ['对话', '◌'], dialogue: ['对话', '◌'], calculation: ['推导', '∑'],
  note: ['笔记', '✎'], resource: ['资料', '▤'],
};

const STATUS = {
  understood: ['已理解', '#23766b'], mastered: ['已掌握', '#23766b'], done: ['已理解', '#23766b'],
  learning: ['学习中', '#c87848'], reading: ['学习中', '#c87848'],
  review: ['待复习', '#ad8946'], unclear: ['待理解', '#ad8946'],
  todo: ['待学习', '#87908b'], draft: ['待整理', '#87908b'],
};

const NODE_W = 300;
const NODE_H = 168;
export const GRAPH_CARD_SIZE = Object.freeze({ width: NODE_W, height: NODE_H });
const PORT_BY_SIDE = { top: [0,-1], right: [1,0], bottom: [0,1], left: [-1,0] };
const READABLE_MIN_SCALE = .55;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const normalizeLayout = mode => mode === 'clean' ? 'clean' : mode === 'sequence' ? 'sequence' : ['branches', 'radial'].includes(mode) ? 'branches' : 'columns';

const finitePoint = value => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && Number.isFinite(value.x) && Number.isFinite(value.y));

// Sparse per-view overrides; legacy views do not need a rewrite.
function retainedSizes(sizes, ids) {
  return Object.fromEntries(Object.entries(sizes || {}).filter(([id, size]) => ids.has(id)
    && Number.isFinite(size?.width) && size.width >= 170 && size.width <= 1050
    && Number.isFinite(size?.height) && size.height >= 100 && size.height <= 1800)
    .map(([id, {width, height}]) => [id, {width, height}]));
}

// Preserve the production geometry identity while allowing structural edits to
// retain surviving cards. A changed key updates metadata, never semantic edges.
function structureKey(signature) {
  let first = 2166136261, second = 3339675911;
  for (let i = 0; i < signature.length; i++) {
    const code = signature.charCodeAt(i);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second ^ code, 2246822519);
  }
  return `clean-logic-v1-${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
}

function savedGraphView(value, layout, viewKey, signature, ids) {
  if (!value || typeof value !== 'object' || value.layout !== layout
    || (value.viewKey != null && value.viewKey !== viewKey)
    || !value.positions || typeof value.positions !== 'object' || Array.isArray(value.positions)) return null;
  if (layout === 'clean' && (typeof value.structureKey !== 'string'
    || !/^clean-logic-v1-[a-z0-9]+-[a-z0-9]+$/.test(value.structureKey)
    || Object.values(value.positions).some(point => !finitePoint(point))
    || ids.size > 0 && ![...ids].some(id => finitePoint(value.positions[id])))) return null;
  const transform = finitePoint(value.transform) && Number.isFinite(value.transform.scale) && value.transform.scale > 0
    ? { x: value.transform.x, y: value.transform.y, scale: Math.min(value.transform.scale, 2.8) } : null;
  const lockedIds = Array.isArray(value.lockedIds) ? value.lockedIds.filter(id => typeof id === 'string' && finitePoint(value.positions[id])) : [];
  return { layout, positions: value.positions, sizes: value.sizes, transform, lockedIds,
    structureChanged: layout === 'clean' && value.structureKey !== structureKey(signature) };
}

// A cycle in a single semantic relation needs review. A mixed feedback path
// (e.g. a principle applied to an example) is not automatically a contradiction.
export function relationDiagnostics(notes, links) {
  const known = new Set(notes.map(note => String(note.id))), issues = [];
  for (const type of ['branch', 'prerequisite', 'sequence']) {
    const pending = new Set(known), children = new Map([...known].map(id => [id, []]));
    const incoming = new Map([...known].map(id => [id, 0]));
    for (const link of links) if (link.type === type && known.has(String(link.from)) && known.has(String(link.to))) {
      children.get(String(link.from)).push(String(link.to));
      incoming.set(String(link.to), incoming.get(String(link.to)) + 1);
    }
    const queue = [...known].filter(id => !incoming.get(id));
    for (let i = 0; i < queue.length; i++) {
      pending.delete(queue[i]);
      for (const child of children.get(queue[i])) {
        incoming.set(child, incoming.get(child) - 1);
        if (!incoming.get(child)) queue.push(child);
      }
    }
    // Kahn's remainder includes downstream nodes; report an affected region,
    // never claim that all remaining nodes themselves form the cycle.
    if (pending.size) issues.push({ type: 'relation-cycle', relation: type, nodeIds: [...pending].sort(), message: `${RELATIONS[type].label}关系含回路，相关顺序需核对；原关系已保留` });
  }
  return issues;
}

function element(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function splitTitle(value, maxWidth = NODE_W - 30) {
  const chars = Array.from(String(value || '未命名笔记'));
  const lines = [];
  let current = '';
  let width = 0;
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index];
    const charWidth = /[\u0000-\u00ff]/.test(char) ? 8.3 : 16;
    if (width + charWidth > maxWidth && current) {
      lines.push(current);
      current = '';
      width = 0;
      if (lines.length === 2) {
        lines[1] = lines[1].slice(0, -1) + '…';
        return lines;
      }
    }
    current += char;
    width += charWidth;
  }
  if (current) lines.push(current);
  return lines.length ? lines : ['未命名笔记'];
}

function labelContent(link) {
  const type = RELATIONS[link.type]?.label || '联系';
  const detail = String(link.label || '').trim();
  const short = Array.from(detail).slice(0, 18).join('') + (Array.from(detail).length > 18 ? '…' : '');
  const width = Math.max(44, Math.min(190, Array.from(short || type).reduce((sum, char) => sum + (/[\u0000-\u00ff]/.test(char) ? 6.2 : 12), 16)));
  return { type, short, width, height: short ? 40 : 24 };
}

function clippedText(value, maxWidth, size = 12) {
  let text = '', width = 0;
  for (const char of Array.from(String(value || ''))) {
    width += /[\u0000-\u00ff]/.test(char) ? size * .56 : size;
    if (width > maxWidth) return text + '…';
    text += char;
  }
  return text;
}

function renderCardBody(group, note, {width, height}, highlights) {
  const kind = note.board?.kind;
  if (kind === 'image') {
    const src = safeImageURL(note.boardImageUrl);
    if (src) group.append(element('image', { class:'kg-board-image', x:9, y:40, width:width-18,
      height:height-51, href:src, preserveAspectRatio:'xMidYMid meet' }));
    else group.append(element('text', { class:'kg-node-summary', x:15, y:height/2+15 }, '图片暂不可用'));
    return;
  }

  // Reflow only the visible excerpt. Never inject stored Markdown as markup.
  const expanded = kind === 'note' || height > NODE_H;
  const body = expanded ? plainText(String(note.content || '').slice(0, 20000)
    .replace(/!?\[([^\]\n]*)\]\([^\s)]+\)/g, '$1')) : '';
  const prefix = String(note.title || '').replace(/(?:…|\.\.\.)$/, '').trim();
  const autoTitle = kind === 'note' && body && (note.boardAutoTitle || (prefix && body.startsWith(plainText(prefix))));
  const lines = autoTitle ? [] : splitTitle(note.title, width-34);
  if (height < 123 && lines.length > 1) lines.splice(0, 2, clippedText(note.title, width-46, 16));
  if (lines.length) {
    const title = element('text', { class:'kg-node-title', x:15, y:54 });
    lines.forEach((line,i) => title.append(element('tspan',{x:15,y:lines.length===1 ? 60 : 53+i*21},line)));
    group.append(title);
  }
  if (kind === 'board') {
    if (height >= 141) group.append(element('text',{class:'kg-node-summary',x:15,y:101},`${note.boardCount ?? 0} 张卡片`));
    group.append(element('text',{class:'kg-board-enter',x:15,y:height-18},'进入白板'));
    group.append(element('path',{class:'kg-board-arrow',d:`M${width-48} ${height-22}h20m-6 -6l6 6-6 6` }));
    return;
  }
  const caption = kind !== 'note' && note.caption && height >= 128;
  const end = height - (caption ? 40 : 13);
  if (body) {
    const top = !lines.length ? 43 : lines.length === 1 ? 68 : 83;
    const lineCount = Math.max(1, Math.floor((end-top)/20));
    const excerpt = element('foreignObject',{class:'kg-excerpt',x:15,y:top,width:width-33,height:lineCount*20});
    const text = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
    text.setAttribute('style',`-webkit-line-clamp:${lineCount}`);
    text.textContent = body;
    excerpt.append(text);
    group.append(excerpt);
  } else {
    highlights.forEach((text,i)=>{
      const y=103+i*18;
      if (y<=end) group.append(element('text',{class:'kg-node-summary',x:15,y},clippedText(text,width-40)));
    });
  }
  if (caption) {
    const value = !note.frameworkModule ? note.caption.split(' · ')[0] : note.caption;
    group.append(element('text',{class:'kg-node-caption',x:15,y:height-17},clippedText(value,width-42,11)));
  }
}

function resizeHandles(group, { width:w, height:h }) {
  const handles = [
    ['x','调整宽度',w-13,39,16,h-61,`M${w-5} ${h/2-9}v23`],
    ['y','调整高度',16,h-12,w-38,16,`M${w/2-14} ${h-5}h28`],
    ['xy','调整宽度和高度',w-21,h-21,22,22,`M${w-16} ${h-5}l11 -11M${w-10} ${h-5}l5 -5`],
  ];
  for (const [axis, title, x, y, width, height, d] of handles) {
    const handle = element('g',{class:`kg-resize kg-resize-${axis}`, 'data-resize':axis});
    handle.append(element('title',{},title), element('rect',{x,y,width,height,fill:'transparent'}),
      element('path',{d,'pointer-events':'none'}));
    group.append(handle);
  }
}

function relationCaption(link,full=true) {
  const type=RELATIONS[link.type]?.label||'关联';
  const detail=String(link.label||'').replace(/\s+/g,' ').trim();
  const chars=Array.from(detail),short=chars.length>28?chars.slice(0,28).join('')+'…':detail;
  if(!full && ['sequence','branch','evidence','contradicts'].includes(link.type))return short;
  return short?`${type}：${short}`:type;
}

/**
 * Local SVG graph. Positions are the top-left corners of cards in world coordinates.
 * onPositionChange(id, {x, y}) fires once after dragging a card.
 * onConnect({from, to, type}) fires when a connection target is selected.
 * Coordinates and viewport are private view state. Existing cards retain their
 * placement during content edits and connection organization.
 * onViewChange(view, viewKey) never changes notebook positions.
 */
export class KnowledgeGraph {
  constructor(container, { onSelect, onPositionChange, onConnect, onConnectionChange, onEdgeSelect, onNodeMenu, onInteractionStart, onViewChange, onPresentationChange, layout = 'clean', readOnly = false } = {}) {
    this.container = container;
    this.callbacks = { onSelect, onPositionChange, onConnect, onConnectionChange, onEdgeSelect, onNodeMenu, onInteractionStart, onViewChange, onPresentationChange };
    this.notes = [];
    this.links = [];
    this.positions = new Map();
    this.sizes = {};
    this.lockedIds = new Set();
    this.undoStack = [];
    this.preview = null;
    this.layoutIssues = [];
    this.structureSignature = null;
    this.viewKey = '';
    this.viewStates = new Map();
    this.viewTimer = null;
    this.selectedId = null;
    this.activeEdgeId = null;
    this.activeMenuNodeId = null;
    this.readOnly = Boolean(readOnly);
    this.query = '';
    this.layout = normalizeLayout(layout);
    this.cleanPlan = null;
    this.auxiliaryLinkIds = new Set();
    this.showAuxiliary = false;
    this.showMembershipLines = false;
    this.sequenceSteps = new Map();
    this.transform = { x: 0, y: 0, scale: 1 };
    this.width = 800;
    this.height = 500;
    this.hasFitted = false;
    this.viewMode = 'initial';
    this.fitPadding = {};
    this.connecting = null;
    this.dragConnect = null;
    this.pointer = null;
    this.gridVisible = true;
    this.uid = `kg-${Math.random().toString(36).slice(2, 10)}`;

    this.root = document.createElement('div');
    this.root.className = 'kg';
    this.root.classList.toggle('is-read-only', this.readOnly);
    this.svg = element('svg', { class: 'kg-canvas', width: '100%', height: '100%', tabindex: '0', role: 'application', 'aria-label': '知识关系图，拖动节点或空白区域，滚轮缩放' });
    this.defs = element('defs');
    for (const [type, config] of Object.entries(RELATIONS)) {
      const marker = element('marker', { id: `${this.uid}-${type}`, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7.5', markerHeight: '7.5', markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' });
      marker.append(element('path', { d: 'M 0 1 L 9 5 L 0 9 z', fill: config.color }));
      this.defs.append(marker);
    }
    const draftMarker = element('marker', { id: `${this.uid}-draft`, viewBox: '0 0 10 10', refX: '8.5', refY: '5', markerWidth: '8', markerHeight: '8', markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' });
    draftMarker.append(element('path', { d: 'M 0 1 L 9 5 L 0 9 z', class: 'kg-draft-arrow' }));
    this.defs.append(draftMarker);
    this.world = element('g', { class: 'kg-world' });
    this.groupLayer = element('g', { class: 'kg-groups' });
    this.edgeLayer = element('g', { class: 'kg-edges' });
    this.nodeLayer = element('g', { class: 'kg-nodes' });
    this.edgeLabelLayer = element('g', { class: 'kg-edge-labels' });
    this.draftEdgeLayer = element('g', { class: 'kg-draft-edges', 'pointer-events': 'none' });
    this.world.append(this.groupLayer, this.edgeLayer, this.edgeLabelLayer, this.nodeLayer, this.draftEdgeLayer);
    this.svg.append(this.defs, this.world);

    this.hint = document.createElement('div');
    this.hint.className = 'kg-hint';
    this.hintText = '自动整理 · 主线优先 · 滚轮缩放';
    this.hint.textContent = this.hintText;
    this.scaleLabel = document.createElement('div');
    this.scaleLabel.className = 'kg-scale';
    this.scaleLabel.setAttribute('aria-hidden', 'true');
    this.empty = document.createElement('div');
    this.empty.className = 'kg-empty';
    const emptyIcon = document.createElement('div');
    emptyIcon.className = 'kg-empty-icon';
    emptyIcon.textContent = '◎';
    const emptyTitle = document.createElement('strong');
    emptyTitle.textContent = '在这里开始记录';
    const emptyText = document.createElement('span');
    emptyText.textContent = this.readOnly ? '当前白板还没有内容。' : '双击空白处写笔记，或把图片拖进来、粘贴到白板。';
    this.empty.append(emptyIcon, emptyTitle, emptyText);

    this.banner = document.createElement('div');
    this.banner.className = 'kg-connect-banner';
    this.banner.hidden = true;
    this.bannerText = document.createElement('span');
    this.cancelButton = document.createElement('button');
    this.cancelButton.type = 'button';
    this.cancelButton.textContent = '取消';
    this.cancelButton.addEventListener('click', () => this.cancelConnect());
    this.banner.append(this.bannerText, this.cancelButton);
    this.edgeTooltip = document.createElement('div');
    this.edgeTooltip.className = 'kg-edge-tooltip';
    this.edgeTooltip.setAttribute('role', 'tooltip');
    this.edgeTooltip.hidden = true;
    this.qualityPanel = document.createElement('details');
    this.qualityPanel.className = 'kg-quality';
    this.previewBar = document.createElement('div');
    this.previewBar.className = 'kg-preview-bar';
    this.previewBar.hidden = true;
    const previewText = document.createElement('span');
    previewText.textContent = '排版预览 · 尚未保存';
    const apply = document.createElement('button');
    apply.textContent = '应用排版'; apply.onclick = () => this.applyPreview();
    const cancel = document.createElement('button');
    cancel.textContent = '取消预览'; cancel.onclick = () => this.cancelPreview();
    this.previewBar.append(previewText, apply, cancel);
    this.root.append(this.svg, this.hint, this.scaleLabel, this.empty, this.banner, this.edgeTooltip, this.qualityPanel, this.previewBar);
    this.container.append(this.root);

    this.handlers = {
      pointerover: event => this.onEdgeEnter(event),
      pointerout: event => this.onEdgeLeave(event),
      focusin: event => this.onEdgeEnter(event),
      focusout: event => this.onEdgeLeave(event),
      pointerdown: event => this.onPointerDown(event),
      pointermove: event => this.onPointerMove(event),
      pointerup: event => this.onPointerUp(event),
      pointercancel: event => this.onPointerUp(event, true),
      lostpointercapture: event => this.onPointerUp(event, true),
      wheel: event => this.onWheel(event),
      dblclick: event => {
        if (event.target.closest?.('[data-resize]')) return;
        const id = event.target.closest?.('[data-node-id]')?.dataset.nodeId;
        if (id && !this.connecting) this.focus(id);
      },
      keydown: event => this.onKeyDown(event),
    };
    for (const [name, handler] of Object.entries(this.handlers)) this.svg.addEventListener(name, handler, name === 'wheel' ? { passive: false } : undefined);
    this.resizeObserver = new ResizeObserver(entries => {
      const bounds = entries[0]?.contentRect;
      if (bounds) this.handleResize(bounds);
    });
    this.resizeObserver.observe(this.container);
    this.applyTransform();
  }

  handleResize(bounds) {
    // Hidden reading panes provide zero dimensions. Ordinary pane settling
    // preserves a manual camera; a clean map adapts when its screen size changes
    // substantially so a desktop camera cannot strand every card off mobile.
    if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)
      || bounds.width < 1 || bounds.height < 1) return;
    const previous = { ...this.transform };
    const previousWidth = this.width;
    const widthChange = Math.abs(bounds.width - previousWidth);
    const crossesCompactWidth = (bounds.width < 600) !== (previousWidth < 600);
    const majorWidthChange = bounds.width < previousWidth * .65 || bounds.width > previousWidth * 1.55;
    const adaptManualClean = this.layout === 'clean' && this.hasFitted && this.notes.length
      && this.viewMode === 'manual' && widthChange >= 96 && (crossesCompactWidth || majorWidthChange);
    this.width = bounds.width;
    this.height = bounds.height;
    let automatic = false;
    if (adaptManualClean) {
      this.readableView();
      this.viewMode = 'manual';
      automatic = true;
    } else if (!this.hasFitted && this.notes.length) {
      this.readableView();
      automatic = true;
    } else if (this.hasFitted && this.viewMode === 'fit') {
      this.fit(this.fitPadding, false);
      automatic = true;
    } else if (this.hasFitted && this.viewMode === 'readable') {
      this.readableView();
      automatic = true;
    } else if (this.hasFitted) {
      this.applyTransform();
    }
    // Initial pane sizes can settle after setData. Persist that final automatic
    // camera as well, so a no-interaction reopening restores what was visible.
    if (automatic && (previous.x !== this.transform.x || previous.y !== this.transform.y
      || previous.scale !== this.transform.scale)) this.emitViewChange();
  }

  setData({ notes = [], links = [], selectedId = null, query = '', viewKey = '', savedView = null, preserveCamera = false } = {}) {
    this.cancelPointer();
    const nextViewKey = String(viewKey);
    let nextSignature = layoutSignature(notes, links, this.layout);
    if (this.preview && (nextViewKey !== this.viewKey || nextSignature !== this.structureSignature)) this.cancelPreview();
    nextSignature = layoutSignature(notes, links, this.layout);
    const entering = this.structureSignature === null || nextViewKey !== this.viewKey;
    const placingFirstCard = preserveCamera && !entering && !this.notes.length && notes.length > 0;
    if (entering || nextSignature !== this.structureSignature) { this.undoStack = []; this.layoutIssues = []; }
    this.viewStates ||= new Map();
    if (entering && this.structureSignature !== null) {
      // Finish an in-flight wheel gesture under its original scope key.
      if (this.viewTimer) this.emitViewChange();
      if (this.viewKey) this.viewStates.set(this.viewKey, this.getViewState());
    }
    this.notes = notes.filter(note => note && note.id != null).map(note => ({ ...note, id: String(note.id) }));
    const ids = new Set(this.notes.map(note => note.id));
    this.links = links.filter(link => link && ids.has(String(link.from)) && ids.has(String(link.to))).map((link, index) => ({ ...link, id: String(link.id ?? 'edge-' + index), from: String(link.from), to: String(link.to) }));
    this.cleanPlan = this.layout === 'clean' ? cleanGraphPlan(this.notes, this.links) : null;
    this.selectedId = selectedId != null ? String(selectedId) : null;
    this.query = String(query || '').trim().toLocaleLowerCase();
    let shouldSave = false;
    if (entering) {
      const restored = savedGraphView(savedView, this.layout, nextViewKey, nextSignature, ids)
        || savedGraphView(this.viewStates.get(nextViewKey), this.layout, nextViewKey, nextSignature, ids);
      this.sizes = retainedSizes(restored?.sizes, ids);
      this.positions = restored ? new Map(Object.entries(restored.positions))
        : new Map(Object.entries(this.notes.length ? this.computeLayout(this.layout) : {}));
      this.lockedIds = new Set();
      this.transform = restored?.transform ? { ...restored.transform } : { x: 0, y: 0, scale: 1 };
      this.hasFitted = Boolean(restored?.transform && this.notes.length);
      this.viewMode = this.hasFitted ? 'manual' : 'initial';
      this.readableOverflow = false;
      const bounds = this.container?.getBoundingClientRect?.();
      if (bounds?.width > 0) this.width = bounds.width;
      if (bounds?.height > 0) this.height = bounds.height;
      shouldSave = !restored || !restored.transform || restored.structureChanged;
    } else if (nextSignature !== this.structureSignature) {
      this.sizes = retainedSizes(this.sizes, ids);
      if (this.layout === 'clean') shouldSave = true;
    }
    this.lockedIds = new Set([...(this.lockedIds || [])].filter(id => ids.has(id)));
    // Structural changes retain surviving positions. New cards seek free space
    // near their actual relationships; opening a view never reflows old cards.
    shouldSave = this.ensureCardPositions() || shouldSave;
    this.structureSignature = layoutSignature(this.notes, this.links, this.layout);
    this.viewKey = nextViewKey;
    if (this.connecting && !ids.has(this.connecting.from)) this.cancelConnect();
    if (this.dragConnect && !ids.has(this.dragConnect.from)) this.cancelDragConnect();
    // A drop on a blank board is expressed in the current camera's coordinates.
    // Fitting before setCardPosition would move the card away from the pointer.
    if (placingFirstCard) { this.hasFitted = true; this.viewMode = 'manual'; }
    this.render();
    if (this.notes.length && !this.hasFitted) this.readableView();
    else if (!this.notes.length) this.hasFitted = false;
    if (shouldSave && (this.notes.length || !entering)) this.emitViewChange();
    return this;
  }

  ensureCardPositions() {
    const ids = new Set(this.notes.map(note => note.id));
    const retained = new Map([...this.positions].filter(([id, point]) => ids.has(id) && finitePoint(point))
      .map(([id, point]) => [id, { x: point.x, y: point.y }]));
    let changed = retained.size !== this.positions.size;
    this.positions = retained;
    const missing = [...ids].filter(id => !retained.has(id)).sort();
    if (!missing.length) return changed;
    changed = true;
    if (!retained.size) {
      this.positions = new Map(Object.entries(this.computeLayout(this.layout)));
      return changed;
    }
    const result = placeAdditionalNodes(this.notes, this.links, { positions: this.getPositions(), ...this.layoutDimensions(), mode: this.layout });
    this.positions = new Map(Object.entries(result.positions));
    this.layoutIssues = result.issues;
    return changed;
  }

  getPositions() {
    return Object.fromEntries(Array.from(this.positions, ([id, position]) => [id, { ...position }]));
  }

  layoutDimensions() {
    return { nodeWidth: NODE_W, nodeHeight: NODE_H, sizes: this.sizes || {} };
  }

  getCardSize(id) {
    return Object.hasOwn(this.sizes || {}, id) ? this.sizes[id] : GRAPH_CARD_SIZE;
  }

  cardBounds(id) {
    const { x, y } = this.positions.get(id);
    const { width, height } = this.getCardSize(id);
    return { left:x, top:y, right:x+width, bottom:y+height };
  }

  setCardPosition(id, point) {
    id = String(id);
    if (this.preview || this.pointer || !this.positions.has(id) || !finitePoint(point)
      || Math.abs(point.x) > 1000000 || Math.abs(point.y) > 1000000) return false;
    this.positions.set(id, { x:point.x, y:point.y });
    this.viewMode = 'manual';
    this.hasFitted = true;
    this.render();
    this.emitViewChange();
    return true;
  }

  resetCardSize(id) {
    if (this.preview || this.pointer || this.readOnly || !Object.hasOwn(this.sizes || {}, id)) return false;
    this.rememberView();
    delete this.sizes[id];
    this.viewMode = 'manual';
    this.render();
    this.emitViewChange();
    return true;
  }

  getViewState() {
    const view = { layout: this.layout, positions: this.getPositions(), transform: { ...this.transform } };
    if (this.layout === 'clean') view.structureKey = structureKey(this.structureSignature || layoutSignature(this.notes, this.links, this.layout));
    if (this.sizes && Object.keys(this.sizes).length) view.sizes = structuredClone(this.sizes);
    if (this.lockedIds?.size) view.lockedIds = [...this.lockedIds].sort();
    return view;
  }

  emitViewChange() {
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.viewTimer = null;
    if (this.preview) return;
    if (!this.viewKey) return;
    this.viewStates ||= new Map();
    this.viewStates.set(this.viewKey, this.getViewState());
    this.callbacks.onViewChange?.(this.getViewState(), this.viewKey);
  }

  scheduleViewChange() {
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.viewTimer = setTimeout(() => {
      this.viewTimer = null;
      this.emitViewChange();
    }, 180);
  }

  setLayout(mode = 'clean') {
    return this.autoLayout(mode);
  }

  autoLayout(mode = this.layout) {
    this.rememberView();
    this.layout = normalizeLayout(mode);
    this.cleanPlan = this.layout === 'clean' ? cleanGraphPlan(this.notes, this.links) : null;
    this.positions = new Map(Object.entries(this.fullLayout(this.layout)));
    this.structureSignature = layoutSignature(this.notes, this.links, this.layout);
    if (this.undoStack?.length) this.undoStack.at(-1).signature = this.structureSignature;
    this.render();
    this.readableView();
    this.emitViewChange();
    return this.getPositions();
  }

  fullLayout(mode) {
    const positions = this.computeLayout(mode);
    if (!this.lockedIds?.size) { this.layoutIssues = []; return positions; }
    for (const id of this.lockedIds) if (this.positions.has(id)) positions[id] = { ...this.positions.get(id) };
    const result = computeIncrementalLayout(this.notes, this.links, { positions, lockedIds: [...this.lockedIds], movableIds: this.notes.map(note => note.id), ...this.layoutDimensions(), mode });
    this.layoutIssues = result.issues;
    return result.positions;
  }

  rememberView(view = this.getViewState()) {
    this.undoStack ||= [];
    this.undoStack.push({ view: structuredClone(view), viewKey: this.viewKey, signature: this.structureSignature });
    if (this.undoStack.length > 20) this.undoStack.shift();
  }

  restoreView(view) {
    this.layout = normalizeLayout(view.layout);
    this.cleanPlan = this.layout === 'clean' ? cleanGraphPlan(this.notes, this.links) : null;
    const ids = new Set(this.notes.map(note => note.id));
    this.positions = new Map(Object.entries(view.positions).filter(([id]) => ids.has(id)));
    this.sizes = retainedSizes(view.sizes, ids);
    this.lockedIds = new Set((view.lockedIds || []).filter(id => ids.has(id)));
    this.transform = { ...view.transform };
    this.viewMode = 'manual'; this.hasFitted = Boolean(this.notes.length);
    this.structureSignature = layoutSignature(this.notes, this.links, this.layout);
    this.layoutIssues = [];
    this.render();
    this.callbacks.onPresentationChange?.();
  }

  undoLayout() {
    if (this.pointer) return this.cancelPointer();
    if (this.preview) return this.cancelPreview();
    const entry = this.undoStack?.pop();
    if (!entry || entry.viewKey !== this.viewKey || entry.signature !== this.structureSignature) return false;
    this.restoreView(entry.view);
    this.emitViewChange();
    return true;
  }

  organize(mode = 'local') {
    if (this.preview) this.cancelPreview();
    const before = this.getViewState();
    if (mode === 'routes') {
      this.cleanPlan = this.layout === 'clean' ? cleanGraphPlan(this.notes, this.links) : null;
      this.render();
      return { movedIds: [], issues: this.layoutIssues || [] };
    }
    const troubled = new Set();
    if(this.layout==='columns')for(const link of this.links){
      const from=this.positions.get(link.from),to=this.positions.get(link.to);
      if(['prerequisite','sequence'].includes(link.type)&&from&&to&&from.x>=to.x&&!this.lockedIds?.has(link.to))troubled.add(link.to);
    }
    for (const link of this.displayLinks()) {
      const route = this.routes?.get(link.id);
      if (route?.obstructed || route?.quality?.overlaps || route?.labelDiagnostic === 'no-clear-space') {
        const id = !this.lockedIds?.has(link.to) ? link.to : link.from;
        troubled.add(id);
      }
    }
    const result = computeIncrementalLayout(this.notes, this.links, { positions: before.positions, lockedIds: [...(this.lockedIds || [])], ...(troubled.size ? { movableIds: [...troubled] } : {}), ...this.layoutDimensions(), mode: this.layout });
    this.layoutIssues = result.issues;
    if (Object.keys(result.positions).some(id => !before.positions[id] || before.positions[id].x !== result.positions[id].x || before.positions[id].y !== result.positions[id].y)) {
      this.rememberView(before);
      this.positions = new Map(Object.entries(result.positions));
      this.viewMode = 'manual';
      this.render(); this.emitViewChange();
    } else this.render();
    return result;
  }

  // Compatibility with the production entry point. This action deliberately
  // leaves coordinates, camera and selection unchanged.
  organizeConnections() {
    this.organize('routes');
    this.viewMode = 'manual';
    this.hasFitted = this.positions.size > 0;
    this.emitViewChange();
    return this.getPositions();
  }

  previewLayout(mode = this.layout) {
    if (this.preview) this.cancelPreview();
    if (this.viewTimer) this.emitViewChange();
    const before = this.getViewState();
    this.preview = { before, signature: this.structureSignature, viewKey: this.viewKey };
    this.layout = normalizeLayout(mode);
    this.cleanPlan = this.layout === 'clean' ? cleanGraphPlan(this.notes, this.links) : null;
    this.positions = new Map(Object.entries(this.fullLayout(this.layout)));
    this.structureSignature = layoutSignature(this.notes, this.links, this.layout);
    this.render(); this.readableView();
    if (this.previewBar) this.previewBar.hidden = false;
    this.callbacks.onPresentationChange?.();
    return this.getPositions();
  }

  applyPreview() {
    if (!this.preview) return false;
    const { before, signature } = this.preview;
    this.preview = null;
    this.rememberView(before);
    // History validity is tied to the current rendered structure/mode.
    this.undoStack.at(-1).signature = this.structureSignature;
    if (this.previewBar) this.previewBar.hidden = true;
    this.emitViewChange(); this.callbacks.onPresentationChange?.();
    return Boolean(signature);
  }

  cancelPreview() {
    if (!this.preview) return false;
    const { before } = this.preview;
    this.preview = null;
    if (this.previewBar) this.previewBar.hidden = true;
    this.restoreView(before);
    return true;
  }

  toggleLock(id) {
    if (this.preview || !this.positions.has(String(id))) return false;
    this.lockedIds ||= new Set();
    this.rememberView();
    if (this.lockedIds.has(String(id))) this.lockedIds.delete(String(id));
    else this.lockedIds.add(String(id));
    this.render(); this.emitViewChange();
    return this.lockedIds.has(String(id));
  }

  computeLayout(mode) {
    return computeGraphLayout(this.notes, this.links, { mode, ...this.layoutDimensions() });
  }

  computeColumnLayout() {
    return this.computeLayout('columns');
  }

  computeRadialLayout() {
    return this.computeLayout('branches');
  }

  matches(note) {
    if (!this.query) return true;
    return [note.title, note.content, note.summary, ...(Array.isArray(note.tags) ? note.tags : [])].filter(Boolean).join(' ').toLocaleLowerCase().includes(this.query);
  }

  displayLinks() {
    let links = this.links;
    if(this.layout==='clean'){
      const plan=essentialGraphPlan(this.notes,this.links);
      this.auxiliaryLinkIds=new Set();
      this.representedByLinkId=this.showAuxiliary?new Map():plan.representedByLinkId;
      links=this.showAuxiliary?this.links:plan.visibleLinks;
    }else { this.auxiliaryLinkIds=new Set();this.representedByLinkId=new Map(); }
    if (this.layout === 'sequence' && studySequenceOrder(this.notes, this.links).length) links = links.filter(link => link.type === 'sequence' || this.showAuxiliary);
    const represented = new Set(this.membershipGroups().flatMap(group => group.linkIds));
    return links.filter(link => !represented.has(link.id));
  }

  membershipGroups({force=false}={}) {
    if(!['clean','columns'].includes(this.layout)||(!force&&this.showMembershipLines!==false)||this.showAuxiliary)return [];
    const groups=[];
    for(const module of this.notes.filter(note=>note.frameworkModule)){
      const edges=this.links.filter(link=>link.type==='branch'&&link.from===module.id&&link.to!==module.id);
      const ids=new Set(edges.map(link=>link.to));
      if(ids.size<2)continue;
      // Pure catalog stars keep their arrows unless the user explicitly asks
      // for a box. Automatic grouping requires an inner content/reading map.
      if(!force&&!this.forceMembershipGroups&&!this.links.some(link=>link.type!=='branch'&&ids.has(link.from)&&ids.has(link.to)))continue;
      const members=[module.id,...ids];
      if(members.some(id=>!finitePoint(this.positions.get(id))))continue;
      const boxes=members.map(id=>this.cardBounds(id));
      const bounds={left:Math.min(...boxes.map(p=>p.left))-18,right:Math.max(...boxes.map(p=>p.right))+18,top:Math.min(...boxes.map(p=>p.top))-34,bottom:Math.max(...boxes.map(p=>p.bottom))+18};
      // A group must never imply containment of an unrelated card. Ambiguous
      // multi-membership or overlapping containers fall back to explicit edges.
      if(this.notes.some(({id})=>{
        if(id===module.id||ids.has(id)||!this.positions.has(id))return false;
        const box=this.cardBounds(id);
        return box.left<bounds.right&&box.right>bounds.left&&box.top<bounds.bottom&&box.bottom>bounds.top;
      }))continue;
      groups.push({id:module.id,title:module.title,bounds,linkIds:edges.map(edge=>edge.id),memberIds:[...ids]});
    }
    return groups.filter((group,index)=>!groups.some((other,j)=>index!==j&&group.bounds.left<other.bounds.right&&group.bounds.right>other.bounds.left&&group.bounds.top<other.bounds.bottom&&group.bounds.bottom>other.bounds.top));
  }

  setShowMembership(value) { this.showMembershipLines=Boolean(value);this.forceMembershipGroups=!value; this.render(); }

  setShowAuxiliary(value) {
    this.showAuxiliary = Boolean(value);
    this.render();
    return this;
  }

  render() {
    this.empty.hidden = this.notes.length > 0;
    this.hint.hidden = this.notes.length === 0;
    this.root.classList.toggle('is-connecting', Boolean(this.connecting));
    this.root.classList.toggle('is-port-dragging', Boolean(this.dragConnect?.moved));
    this.root.classList.toggle('is-read-only', Boolean(this.readOnly));
    this.root.classList.toggle('is-clean',this.layout==='clean');
    this.hideEdgeTooltip();
    this.root.classList.toggle('has-selection', Boolean(this.selectedId));
    this.edgeLayer.replaceChildren();
    this.edgeLabelLayer.replaceChildren();
    this.nodeLayer.replaceChildren();
    this.groupLayer?.replaceChildren();
    this.draftEdgeLayer?.replaceChildren();
    for(const group of this.membershipGroups()){
      if(!this.groupLayer)break;
      const b=group.bounds;
      const box=element('g',{'class':`kg-membership-group${group.id===this.selectedId||group.memberIds.includes(this.selectedId)?' is-related':''}`,'data-module-id':group.id,'data-represented-link-ids':JSON.stringify(group.linkIds),'role':'group','aria-label':`${group.title}：模块卡片及 ${group.memberIds.length} 张成员卡片，归属由分组框表示`});
      box.append(element('rect',{x:b.left,y:b.top,width:b.right-b.left,height:b.bottom-b.top,rx:15}));
      box.append(element('text',{x:b.left+14,y:b.top+20},`模块：${group.title} · ${group.memberIds.length} 个成员`));
      this.groupLayer.append(box);
    }
    const matches = new Set(this.notes.filter(note => this.matches(note)).map(note => note.id));
    this.sequenceSteps = new Map((this.layout==='sequence'?studySequenceOrder(this.notes,this.links):[]).map((id,index)=>[id,index+1]));
    const displayLinks = this.displayLinks();
    const related = new Set();
    for (const link of this.links) {
      if (link.from === this.selectedId) related.add(link.to);
      if (link.to === this.selectedId) related.add(link.from);
    }
    this.routes = routeGraphEdges({
      nodes: this.notes.map(({id}) => ({ id, ...this.positions.get(id), ...this.getCardSize(id) })),
      links: displayLinks.map(link => {
        const caption=relationCaption(link,this.showAuxiliary);
        const label=this.layout==='clean'?relationLabelGeometry(caption):labelContent(link);
        return {...link,hideLabel:link.hideLabel||!caption,labelWidth:label.width,labelHeight:label.height};
      }),
      nodeWidth: NODE_W, nodeHeight: NODE_H,
      spreadConnections:this.layout==='clean',preferStraightSequence:this.layout==='sequence',
    });
    this.edgeCurves = [];
    this.edgeCurveCards = this.notes.map(({id})=>this.cardBounds(id));
    for (const link of displayLinks) this.renderEdge(link, this.routes.get(link.id), matches);
    for (const note of this.notes) this.renderNode(note, matches.has(note.id), related.has(note.id));
    this.renderDraftConnection();
    this.applyTransform();
    this.updateDiagnostics();
    this.callbacks.onPresentationChange?.();
  }

  updateDiagnostics() {
    if (!this.qualityPanel) return;
    const items = [...(this.layoutIssues || []), ...relationDiagnostics(this.notes, this.links)].map(issue => ({ message: issue.message, id: issue.nodeIds?.[0] }));
    for (const link of this.displayLinks()) {
      const route = this.routes?.get(link.id);
      const from = this.notes.find(note => note.id === link.from)?.title || link.from;
      const to = this.notes.find(note => note.id === link.to)?.title || link.to;
      if (route?.obstructed) items.push({ message: `连线受阻：${from} → ${to}；可重新整理附近卡片`, id: link.from });
      if (route?.labelDiagnostic === 'no-clear-space') items.push({ message: `${from} → ${to}：${RELATIONS[link.type]?.label || link.type}${link.label ? ' · ' + link.label : ''}（图上说明暂收起，可悬停连线）`, id: link.from });
    }
    this.qualityPanel.replaceChildren();
    const summary = document.createElement('summary');
    summary.textContent = items.length ? `排版提示 ${items.length}` : '关系说明';
    this.qualityPanel.append(summary);
    const tip = document.createElement('p');
    tip.textContent = '新建关系有前置、并列、延伸和应用。其他原有关系沿用蓝色实线，分组框表示归属。悬停可读原意，点「自动整理」旁的菜单可查看全部关系。';
    this.qualityPanel.append(tip);
    for (const item of items) {
      const button = document.createElement('button');
      button.textContent = item.message;
      button.onclick = () => this.focus(item.id);
      this.qualityPanel.append(button);
    }
  }

  renderEdge(link, route, matches) {
    if (!route) return;
    const type = Object.hasOwn(RELATIONS, link.type) ? link.type : 'extends';
    const config = RELATIONS[type];
    const selected = link.from === this.selectedId || link.to === this.selectedId;
    const dim = Boolean(this.query && (!matches.has(link.from) || !matches.has(link.to)));
    const from = this.notes.find(note => note.id === link.from)?.title || '笔记';
    const to = this.notes.find(note => note.id === link.to)?.title || '笔记';
    const represented=this.representedByLinkId?.get(String(link.id))||[];
    const extra=represented.map(edge=>`同时表示${RELATIONS[edge.type]?.label||edge.type}：${edge.label||'按已有安排接着学习'}`).join('\n');
    const detail = from + (config.arrow ? ' → ' : ' ↔ ') + to + '\n' + config.label + (link.label ? ' · ' + link.label : '') + (extra?'\n'+extra:'') + (route.obstructed ? '\n连线受阻，可重新整理附近卡片' : '');
    const editing = String(link.id ?? '') === this.activeEdgeId;
    const classes = ['kg-edge', selected ? 'is-related' : '', editing ? 'is-editing' : '', dim ? 'is-dim' : '',this.auxiliaryLinkIds?.has(String(link.id))?'is-auxiliary':'', route.obstructed ? 'is-obstructed' : ''].filter(Boolean).join(' ');
    const representedIds = JSON.stringify(represented.map(edge=>edge.id));
    const group = element('g', { class: classes, style:`--kg-edge-color:${config.color};--kg-edge-width:${config.width||2.3}px`, 'data-link-id': String(link.id ?? ''),'data-represented-link-ids':representedIds, 'data-relation': type, tabindex: '0', role: 'button', 'aria-label': `${detail}${this.readOnly ? '' : '\n点击编辑或删除关系'}` });
    group.dataset.detail = detail;
    const common = { d: route.path, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    const casing = element('path', { ...common, class: 'kg-edge-casing', 'stroke-width': String((config.width||2)+3), 'vector-effect': 'non-scaling-stroke' });
    const visible = element('path', { ...common, class: 'kg-edge-line', stroke: config.color, 'stroke-width': String(config.width || 1.45), 'stroke-dasharray': config.dash || undefined, 'vector-effect': 'non-scaling-stroke', 'marker-end': config.arrow ? `url(#${this.uid}-${type})` : undefined });
    const hitArea = element('path', { ...common, class: 'kg-edge-hit', stroke: 'transparent', 'stroke-width': '14', 'vector-effect': 'non-scaling-stroke' });
    group.append(casing, visible, hitArea);
    const labelObstacles = [...this.routes].filter(([id,other])=>id!==link.id&&other.labelVisible).map(([,other])=>({left:other.label.x-other.labelWidth/2,right:other.label.x+other.labelWidth/2,top:other.label.y-other.labelHeight/2,bottom:other.label.y+other.labelHeight/2}));
    this.edgeCurves.push({points:route.points,paths:[casing,visible,hitArea],obstacles:[...this.edgeCurveCards,...labelObstacles]});
    if(route.labelVisible&&route.labelLeaderPath)group.append(element('path',{d:route.labelLeaderPath,class:'kg-label-leader',fill:'none','vector-effect':'non-scaling-stroke','pointer-events':'none'}));
    this.edgeLayer.append(group);
    if (link.hideLabel || !route.labelVisible) return;
    const labelGroup = element('g', { class: ['kg-edge-label', selected ? 'is-related' : '', editing ? 'is-editing' : '', dim ? 'is-dim' : ''].filter(Boolean).join(' '), style:`--kg-edge-color:${config.color}`, 'data-link-id': String(link.id ?? ''), 'data-represented-link-ids': representedIds, 'data-x': route.label.x, 'data-y': route.label.y });
    labelGroup.dataset.detail = detail;
    const label = this.layout==='clean'?relationLabelGeometry(relationCaption(link,this.showAuxiliary)):labelContent(link);
    labelGroup.append(element('rect', { x: -label.width / 2, y: -label.height / 2, width: label.width, height: label.height, rx: 5 }));
    if(this.layout==='clean'){
      label.lines.forEach((line,index)=>labelGroup.append(element('text',{x:0,y:(index-(label.lines.length-1)/2)*16+4,'text-anchor':'middle'},line)));
    }else{
      labelGroup.append(element('text', { x: 0, y: label.short ? -4 : 4, 'text-anchor': 'middle' }, label.type));
      if(label.short)labelGroup.append(element('text', { class: 'kg-edge-caption', x: 0, y: 12, 'text-anchor': 'middle' }, label.short));
    }
    this.edgeLabelLayer.append(labelGroup);
  }

  hideEdgeTooltip() {
    if (!this.edgeTooltip) return;
    this.edgeTooltip.hidden = true;
    for (const layer of [this.edgeLayer, this.edgeLabelLayer]) {
      layer?.querySelectorAll('.is-active').forEach(node => node.classList.remove('is-active'));
    }
  }

  onEdgeEnter(event) {
    const edgeTarget = event.target.closest?.('.kg-edge, .kg-edge-label');
    if (!edgeTarget || this.pointer || this.connecting || this.dragConnect) return;
    const linkId = edgeTarget.dataset.linkId;
    const edge = edgeTarget.classList?.contains('kg-edge') ? edgeTarget
      : [...(this.edgeLayer?.children || [])].find(node => node.dataset.linkId === linkId);
    if (!edge) return;
    this.hideEdgeTooltip();
    edge.classList.add('is-active');
    for (const label of this.edgeLabelLayer.children) {
      if (label.dataset.linkId === linkId) label.classList.add('is-active');
    }
    this.edgeTooltip.textContent = edge.dataset.detail;
    this.edgeTooltip.hidden = false;
    const root = this.root.getBoundingClientRect();
    const edgeBox = edgeTarget.getBoundingClientRect();
    const x = event.type === 'focusin' ? edgeBox.x + edgeBox.width / 2 : event.clientX;
    const y = event.type === 'focusin' ? edgeBox.y + edgeBox.height / 2 : event.clientY;
    const width = this.edgeTooltip.offsetWidth, height = this.edgeTooltip.offsetHeight;
    this.edgeTooltip.style.left = clamp(x - root.x + 14, 8, Math.max(8, root.width - width - 8)) + 'px';
    this.edgeTooltip.style.top = clamp(y - root.y + 14, 8, Math.max(8, root.height - height - 8)) + 'px';
  }

  onEdgeLeave(event) {
    const edgeTarget = event.target.closest?.('.kg-edge, .kg-edge-label');
    if (!edgeTarget) return;
    const next = event.relatedTarget?.closest?.('.kg-edge, .kg-edge-label');
    if (next && next.dataset.linkId === edgeTarget.dataset.linkId) return;
    if (event.type === 'pointerout' && document.activeElement?.dataset?.linkId === edgeTarget.dataset.linkId) return;
    this.hideEdgeTooltip();
  }

  renderNode(note, matched, related) {
    const position = this.positions.get(note.id);
    if (!position) return;
    const size = this.getCardSize(note.id), { width, height } = size;
    const kind = note.board?.kind;
    const selected = note.id === this.selectedId;
    const source = note.id === this.connecting?.from;
    const studyStep = this.sequenceSteps?.get(note.id);
    const locked = this.lockedIds?.has(note.id);
    const classes = ['kg-node',studyStep?'is-study-step':'', note.frameworkModule ? 'is-framework-module' : '', note.contextNode||note.graphContext ? 'is-context' : '', locked ? 'is-locked' : '', selected ? 'is-selected' : '', related ? 'is-related' : '', source ? 'is-source' : '', this.query && !matched && !selected ? 'is-dim' : '', this.query && matched ? 'is-match' : ''].filter(Boolean).join(' ');
    const type = kind==='image' ? ['图片','▧'] : kind==='board' ? ['子白板','▥'] : kind==='note' ? NOTE_TYPES.note
      : note.frameworkModule ? ['模块','▤'] : (NOTE_TYPES[note.type] || NOTE_TYPES.note);
    const group = element('g', { class: classes, transform: `translate(${position.x} ${position.y})`, 'data-node-id': note.id, 'data-board-kind':kind, 'data-study-step': studyStep, tabindex: '0', role: 'button', 'aria-label': `${note.title || '未命名笔记'}，${type[0]}`, 'aria-pressed': String(selected) });
    const status = STATUS[note.status] || ['待整理', '#87908b'];
    const highlights=Array.isArray(note.displayHighlights)?note.displayHighlights.slice(0,2):[];
    group.append(element('title', {}, kind ? `${type[0]} · ${note.title}` : `${note.title || '未命名笔记'}\n${highlights.join('\n')}\n${note.caption || `${type[0]} · ${status[0]}`}`));
    group.append(element('rect', { class: 'kg-node-focus', x: -4, y: -4, width: width + 8, height: height + 8, rx: 17 }));
    group.append(element('rect', { class: 'kg-node-card', x: 0, y: 0, width, height, rx: 13 }));
    group.append(element('rect', { class: 'kg-node-icon-bg', x: 14, y: 12, width: 22, height: 22, rx: 7 }));
    group.append(element('text', { class: 'kg-node-icon', x: 25, y: 28, 'text-anchor': 'middle' }, studyStep ? String(studyStep).padStart(2, '0') : type[1]));
    const membership=this.links.find(edge=>edge.type==='branch'&&edge.to===note.id);
    const memberLabel=String(membership?.label||'').trim();
    const role=/^(?:基础|先备|前置)/.test(memberLabel)?'基础补充':/^(?:后续|拓展|延伸)/.test(memberLabel)?'后续补充':null;
    const label = kind==='image' ? `图片 · ${note.title}` : kind ? type[0] : studyStep?'学习顺序':role||`${type[0]}${note.displayHighlightSource?' · '+note.displayHighlightSource:''}`;
    group.append(element('text',{class:'kg-node-type',x:43,y:27},clippedText(label,width-92,10.5)));
    renderCardBody(group,note,size,highlights);
    if (source) group.append(element('circle', { class: 'kg-source-halo', cx: width - 17, cy: height - 15, r: 4 }));
    if (!this.readOnly && !this.preview) {
      const menuOpen = this.activeMenuNodeId === note.id;
      const trigger = element('g', {
        class: `kg-node-menu-btn${menuOpen ? ' is-open' : ''}`,
        transform: `translate(${width - 34} 10)`,
        'data-node-menu': note.id,
        role: 'button',
        tabindex: '0',
        'aria-label': `打开「${note.title || '未命名笔记'}」卡片操作菜单`,
        'aria-haspopup': 'menu',
        'aria-expanded': String(menuOpen),
      });
      trigger.append(element('title', {}, '卡片操作'));
      trigger.append(element('rect', { class: 'kg-node-menu-bg', x: 0, y: 0, width: 24, height: 24, rx: 6 }));
      trigger.append(element('circle', { class: 'kg-node-menu-dot', cx: 6.5, cy: 12, r: 1.5 }));
      trigger.append(element('circle', { class: 'kg-node-menu-dot', cx: 12, cy: 12, r: 1.5 }));
      trigger.append(element('circle', { class: 'kg-node-menu-dot', cx: 17.5, cy: 12, r: 1.5 }));
      group.append(trigger);
      if (!this.connecting && !locked && this.layout === 'clean') resizeHandles(group, size);
    }
    this.nodeLayer.append(group);
  }

  clientToWorld(point) {
    const scale = this.transform?.scale || 1;
    return { x: (point.x - this.transform.x) / scale, y: (point.y - this.transform.y) / scale };
  }

  screenToWorld(clientX, clientY) {
    return this.clientToWorld(this.eventPoint({clientX, clientY}));
  }

  worldToLocal(point) {
    const scale = this.transform?.scale || 1;
    return { x: point.x * scale + this.transform.x, y: point.y * scale + this.transform.y };
  }

  portWorldPoint(nodeId, side = 'right') {
    const position = this.positions.get(String(nodeId));
    if (!position) return null;
    if (!Object.hasOwn(PORT_BY_SIDE, side)) side = 'right';
    const [dx, dy] = PORT_BY_SIDE[side];
    const {width, height} = this.getCardSize(nodeId);
    return { x: position.x + width*(1+dx)/2, y: position.y + height*(1+dy)/2, dx, dy, side };
  }

  nearestPortSide(nodeId, worldPoint) {
    const position = this.positions.get(String(nodeId));
    if (!position || !worldPoint) return 'left';
    let best = 'left', bestDist = Infinity;
    for (const side of Object.keys(PORT_BY_SIDE)) {
      const port = this.portWorldPoint(nodeId, side);
      const dist = Math.hypot(port.x - worldPoint.x, port.y - worldPoint.y);
      if (dist < bestDist) { bestDist = dist; best = port.side; }
    }
    return best;
  }

  bestPairAnchor(fromId, toId) {
    const a = this.positions.get(String(fromId)), b = this.positions.get(String(toId));
    if (!a || !b) return { x: this.width / 2, y: this.height / 2 };
    const aCenter = { x: a.x + this.getCardSize(fromId).width / 2, y: a.y + this.getCardSize(fromId).height / 2 };
    const bCenter = { x: b.x + this.getCardSize(toId).width / 2, y: b.y + this.getCardSize(toId).height / 2 };
    const fromPort = this.portWorldPoint(fromId, this.nearestPortSide(fromId, bCenter));
    const toPort = this.portWorldPoint(toId, this.nearestPortSide(toId, aCenter));
    return this.worldToLocal({ x: (fromPort.x + toPort.x) / 2, y: (fromPort.y + toPort.y) / 2 });
  }

  hitTestNodeWorld(worldPoint, excludeId = null, margin = 12) {
    if (!worldPoint || !Number.isFinite(worldPoint.x) || !Number.isFinite(worldPoint.y)) return null;
    const skip = excludeId != null ? String(excludeId) : null;
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const id = this.notes[i].id;
      if (id === skip) continue;
      const pos = this.positions.get(id);
      if (!pos) continue;
      const {width,height} = this.getCardSize(id);
      if (worldPoint.x >= pos.x - margin && worldPoint.x <= pos.x + width + margin
        && worldPoint.y >= pos.y - margin && worldPoint.y <= pos.y + height + margin) {
        return id;
      }
    }
    return null;
  }

  renderDraftConnection() {
    this.draftEdgeLayer?.replaceChildren();
    const session = this.dragConnect?.moved ? this.dragConnect : this.connecting?.currentWorld ? this.connecting : null;
    const targetId = session?.targetId || null;
    for (const node of this.nodeLayer?.children || []) {
      node.classList?.toggle('is-connect-target', Boolean(targetId && node.dataset?.nodeId === targetId));
    }
    if (!this.draftEdgeLayer || !session) return;
    const sourceSide = session.side || this.nearestPortSide(session.from, session.currentWorld);
    const start = this.portWorldPoint(session.from, sourceSide);
    if (!start) return;
    const targetSide = targetId ? (session.targetSide || this.nearestPortSide(targetId, start)) : null;
    const end = targetId ? this.portWorldPoint(targetId, targetSide) : { x: session.currentWorld.x, y: session.currentWorld.y, dx: 0, dy: 0 };
    if (!end) return;
    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    const offset = clamp(dist * .35, 34, 150);
    const c1x = start.x + start.dx * offset, c1y = start.y + start.dy * offset;
    const c2x = targetId ? end.x + end.dx * offset : end.x;
    const c2y = targetId ? end.y + end.dy * offset : end.y;
    const d = `M ${start.x} ${start.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${end.x} ${end.y}`;
    const snapped = Boolean(targetId);
    const portScale = clamp(1 / (this.transform?.scale || 1), .85, 2.4);
    this.draftEdgeLayer.append(element('path', { d, class: 'kg-draft-casing', fill: 'none', 'vector-effect': 'non-scaling-stroke' }));
    this.draftEdgeLayer.append(element('path', { d, class: `kg-draft-line${snapped ? ' is-snapped' : ''}`, fill: 'none', 'vector-effect': 'non-scaling-stroke', 'marker-end': `url(#${this.uid}-draft)` }));
    this.draftEdgeLayer.append(element('circle', { class: 'kg-draft-origin', cx: start.x, cy: start.y, r: (4.5 * portScale).toFixed(2) }));
    if (snapped) {
      const targetPos = this.positions.get(targetId);
      const {width,height} = this.getCardSize(targetId);
      if (targetPos) this.draftEdgeLayer.append(element('rect', { class: 'kg-draft-target-ring', x: targetPos.x - 4, y: targetPos.y - 4, width: width + 8, height: height + 8, rx: 17, 'vector-effect': 'non-scaling-stroke' }));
      this.draftEdgeLayer.append(element('circle', { class: 'kg-draft-snap', cx: end.x, cy: end.y, r: (6.5 * portScale).toFixed(2) }));
    }
  }

  setReadOnly(value) {
    const next = Boolean(value);
    if (this.readOnly === next) return;
    this.readOnly = next;
    if (this.readOnly) {
      this.cancelPointer();
      this.cancelDragConnect();
      this.cancelConnect();
    }
    this.root?.classList?.toggle('is-read-only', this.readOnly);
    this.render();
  }

  setActiveEdge(linkId) {
    this.activeEdgeId = linkId != null ? String(linkId) : null;
    for (const layer of [this.edgeLayer, this.edgeLabelLayer]) {
      for (const child of layer?.children || []) {
        child.classList?.toggle('is-editing', Boolean(this.activeEdgeId && child.dataset?.linkId === this.activeEdgeId));
      }
    }
  }

  setActiveMenuNode(nodeId) {
    this.activeMenuNodeId = nodeId != null ? String(nodeId) : null;
    if (!this.nodeLayer?.querySelectorAll) return;
    for (const btn of this.nodeLayer.querySelectorAll('[data-node-menu]')) {
      const open = Boolean(this.activeMenuNodeId && btn.dataset?.nodeMenu === this.activeMenuNodeId);
      btn.classList?.toggle('is-open', open);
      btn.setAttribute?.('aria-expanded', String(open));
    }
  }

  nodeMenuAnchor(nodeId) {
    const pos = this.positions.get(String(nodeId));
    if (!pos) return { x: this.width / 2, y: this.height / 2 };
    return this.worldToLocal({ x: pos.x + this.getCardSize(nodeId).width - 10, y: pos.y + 36 });
  }

  emitEdgeSelect(edgeEl, anchor = null) {
    const linkId = edgeEl?.dataset?.linkId;
    if (!linkId) return;
    let representedIds = [];
    try { representedIds = JSON.parse(edgeEl.dataset.representedLinkIds || '[]'); } catch {}
    let point = anchor;
    if (!point && edgeEl.getBoundingClientRect && this.svg?.getBoundingClientRect) {
      const svgBox = this.svg.getBoundingClientRect();
      const box = edgeEl.getBoundingClientRect();
      point = { x: box.left + box.width / 2 - svgBox.left, y: box.top + box.height / 2 - svgBox.top };
    }
    this.callbacks.onEdgeSelect?.({ linkId, representedIds, anchor: point || { x: this.width / 2, y: this.height / 2 } });
  }

  cancelDragConnect() {
    if (!this.dragConnect) return false;
    const pointerId = this.dragConnect.pointerId;
    this.dragConnect = null;
    this.root?.classList?.remove('is-port-dragging');
    this.svg?.classList?.remove('is-port-dragging');
    if (pointerId != null && this.svg?.hasPointerCapture?.(pointerId)) this.svg.releasePointerCapture(pointerId);
    this.renderDraftConnection();
    return true;
  }

  setGridVisible(value) {
    this.gridVisible = Boolean(value);
    this.root.classList.toggle('grid-hidden', !this.gridVisible);
    return this.gridVisible;
  }

  applyTransform() {
    const { x, y, scale } = this.transform;
    this.world.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
    this.defs?.querySelectorAll('marker').forEach(marker=>{
      marker.setAttribute('markerWidth',String(7.5/scale));
      marker.setAttribute('markerHeight',String(7.5/scale));
    });
    // Curve size follows the viewport; zooming only repaints the same routes.
    for (const curve of this.edgeCurves || []) {
      if (curve.scale === scale) continue;
      const path = smoothEdgePath(curve.points,{scale,obstacles:curve.obstacles});
      for (const layer of curve.paths) layer.setAttribute('d',path);
      curve.scale = scale;
    }
    for (const label of this.edgeLabelLayer.children) {
      label.setAttribute('transform', `translate(${label.dataset.x} ${label.dataset.y})`);
    }
    if (this.dragConnect?.moved || this.connecting?.currentWorld) this.renderDraftConnection();
    this.scaleLabel.textContent = `${Math.round(scale * 100)}%`;
    // Decimate very dense grids at extreme zoom-out while preserving the world origin.
    const gridSize = 24 * scale * 5 ** Math.max(0, Math.ceil(Math.log(8 / (24 * scale)) / Math.log(5)));
    this.root.style.setProperty('--kg-grid-size', `${gridSize}px`);
    this.root.style.setProperty('--kg-grid-major', `${5 * gridSize}px`);
    this.root.style.setProperty('--kg-grid-x', `${x}px`);
    this.root.style.setProperty('--kg-grid-y', `${y}px`);
  }

  eventPoint(event) {
    const bounds = this.svg.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  cancelPointer() {
    if (!this.pointer) return false;
    this.onPointerUp({ pointerId:this.pointer.pointerId }, true);
    return true;
  }

  dragCard(pointer, dx, dy) {
    const {id, original, resize, size} = pointer;
    const scale = this.transform.scale;
    this.viewMode = 'manual';
    if (!resize) {
      this.positions.set(id, { x:original.x + dx / scale, y:original.y + dy / scale });
      return;
    }
    const width = resize.includes('x') ? clamp(Math.round(size.width + dx / scale), 170, 1050) : size.width;
    const height = resize.includes('y') ? clamp(Math.round(size.height + dy / scale), 100, 1800) : size.height;
    this.sizes ||= {};
    if (width === NODE_W && height === NODE_H) delete this.sizes[id];
    else this.sizes[id] = {width, height};
  }

  onPointerDown(event) {
    if (event.button !== 0 || this.pointer || this.dragConnect) return;
    const lockId = event.target.closest?.('[data-lock-id]')?.dataset.lockId;
    if (lockId) { event.preventDefault(); this.toggleLock(lockId); return; }
    const menuEl = event.target.closest?.('[data-node-menu]');
    if (menuEl) {
      const nodeId = menuEl.dataset.nodeMenu;
      event.preventDefault();
      this.hideEdgeTooltip();
      if (this.connecting) { this.selectNode(nodeId); return; }
      if (this.readOnly || this.preview || !this.positions.has(nodeId)) return;
      this.callbacks.onNodeMenu?.({ nodeId, anchor: this.nodeMenuAnchor(nodeId) });
      return;
    }
    const edgeEl = event.target.closest?.('.kg-edge, .kg-edge-label');
    if (edgeEl && !this.connecting) {
      if (edgeEl.classList?.contains('kg-edge')) edgeEl.focus?.({ preventScroll: true });
      event.preventDefault();
      this.hideEdgeTooltip();
      if (!this.preview) this.emitEdgeSelect(edgeEl, this.eventPoint(event));
      return;
    }
    this.callbacks.onInteractionStart?.();
    this.hideEdgeTooltip();
    const id = event.target.closest?.('[data-node-id]')?.dataset.nodeId;
    const resize = event.target.closest?.('[data-resize]')?.dataset.resize;
    if (resize && (!id || this.readOnly || this.preview || this.connecting || this.lockedIds?.has(id))) return;
    // Flush the last wheel gesture before moving anything; snapshots must never include intermediate sizes.
    if (this.viewTimer) this.emitViewChange();
    const point = this.eventPoint(event);
    this.pointer = { pointerId: event.pointerId, id: id || null, start: point, last: point, moved: false,
      original: id ? { ...this.positions.get(id) } : { x: this.transform.x, y: this.transform.y },
      resize, viewMode:this.viewMode, size:resize ? this.getCardSize(id) : null,
      before:id && !this.preview && !this.connecting ? this.getViewState() : null };
    this.svg.setPointerCapture(event.pointerId);
    this.svg.classList.add(resize ? `kg-sizing-${resize}` : id ? 'is-node-dragging' : 'is-panning');
    if (id) this.svg.focus({ preventScroll: true });
    event.preventDefault();
  }

  onPointerMove(event) {
    if (this.dragConnect && event.pointerId === this.dragConnect.pointerId) {
      const point = this.eventPoint(event);
      const dx = point.x - this.dragConnect.start.x;
      const dy = point.y - this.dragConnect.start.y;
      if (Math.hypot(dx, dy) > 4) {
        this.dragConnect.moved = true;
        this.root?.classList?.add('is-port-dragging');
        this.svg?.classList?.add('is-port-dragging');
      }
      if (!this.dragConnect.moved) return;
      this.dragConnect.currentWorld = this.clientToWorld(point);
      const targetId = this.hitTestNodeWorld(this.dragConnect.currentWorld, this.dragConnect.from);
      this.dragConnect.targetId = targetId;
      const start = this.portWorldPoint(this.dragConnect.from, this.dragConnect.side);
      this.dragConnect.targetSide = targetId ? this.nearestPortSide(targetId, start) : null;
      this.renderDraftConnection();
      return;
    }
    const pointer = this.pointer;
    if (!pointer) {
      if (this.connecting && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        const point = this.eventPoint(event);
        this.connecting.currentWorld = this.clientToWorld(point);
        const targetId = this.hitTestNodeWorld(this.connecting.currentWorld, this.connecting.from);
        this.connecting.targetId = targetId;
        const sourceSide = this.connecting.side || this.nearestPortSide(this.connecting.from, this.connecting.currentWorld);
        const start = this.portWorldPoint(this.connecting.from, sourceSide);
        this.connecting.targetSide = targetId ? this.nearestPortSide(targetId, start) : null;
        this.renderDraftConnection();
      }
      return;
    }
    if (event.pointerId !== pointer.pointerId) return;
    const point = this.eventPoint(event);
    const dx = point.x - pointer.start.x;
    const dy = point.y - pointer.start.y;
    if (Math.hypot(dx, dy) > 4) pointer.moved = true;
    if (!pointer.moved) return;
    if (pointer.id && !this.connecting && !this.preview && !this.lockedIds?.has(pointer.id)) {
      this.dragCard(pointer, dx, dy);
      this.render();
    } else if (!pointer.id) {
      this.viewMode = 'manual';
      this.transform.x = pointer.original.x + dx;
      this.transform.y = pointer.original.y + dy;
      this.applyTransform();
    }
    pointer.last = point;
  }

  onPointerUp(event, cancelled = false) {
    if (this.dragConnect && event.pointerId === this.dragConnect.pointerId) {
      const drag = this.dragConnect;
      let currentWorld = drag.currentWorld;
      if (!cancelled && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        const point = this.eventPoint(event);
        const dx = point.x - drag.start.x, dy = point.y - drag.start.y;
        if (drag.moved || Math.hypot(dx, dy) > 4) {
          drag.moved = true;
          currentWorld = this.clientToWorld(point);
        }
      }
      this.cancelDragConnect();
      if (cancelled) return;
      if (!drag.moved) {
        this.startConnect(drag.from, null, { side: drag.side, deferType: true });
        return;
      }
      const targetId = this.hitTestNodeWorld(currentWorld, drag.from);
      if (targetId) {
        this.callbacks.onConnect?.({
          from: drag.from, to: targetId, type: null, deferred: true,
          anchor: this.bestPairAnchor(drag.from, targetId),
        });
      }
      return;
    }
    const pointer = this.pointer;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    // A release can arrive beyond the final pointermove. Keep the exact drop
    // position, then finish routing there without invoking any card layout.
    if (!cancelled && pointer.id && !this.connecting && !this.preview && !this.lockedIds?.has(pointer.id)
      && pointer.start && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      const point = this.eventPoint(event), dx = point.x - pointer.start.x, dy = point.y - pointer.start.y;
      if (pointer.moved || Math.hypot(dx, dy) > 4) {
        pointer.moved = true;
        this.dragCard(pointer, dx, dy);
      }
    }
    this.pointer = null;
    this.svg.classList.remove('is-node-dragging', 'is-panning', 'kg-sizing-x', 'kg-sizing-y', 'kg-sizing-xy');
    if (this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
    if (cancelled) {
      if (pointer.viewMode) this.viewMode = pointer.viewMode;
      if (pointer.id && pointer.moved && !this.connecting) {
        if (pointer.resize) this.sizes = pointer.before.sizes || {};
        this.positions.set(pointer.id, pointer.original);
        this.render();
      } else if (!pointer.id && pointer.moved) {
        this.transform.x = pointer.original.x;
        this.transform.y = pointer.original.y;
        this.applyTransform();
      }
      return;
    }
    if (pointer.id && pointer.moved && !this.connecting && !this.lockedIds?.has(pointer.id) && !this.preview) {
      if (pointer.before) this.rememberView(pointer.before);
      this.render();
      if (!pointer.resize) this.callbacks.onPositionChange?.(pointer.id, { ...this.positions.get(pointer.id) });
    }
    if (pointer.moved && (!pointer.id || (!this.connecting && !this.lockedIds?.has(pointer.id)))) this.emitViewChange();
    if (pointer.id && !pointer.moved && !pointer.resize) this.selectNode(pointer.id);
    else if (!pointer.id && !pointer.moved && this.connecting) this.cancelConnect();
  }

  selectNode(id) {
    if (this.connecting) {
      if (id === this.connecting.from) return;
      const anchor = this.bestPairAnchor(this.connecting.from, id);
      const connection = { from: this.connecting.from, to: id, type: this.connecting.type, deferred: Boolean(this.connecting.deferred), anchor };
      this.cancelConnect();
      this.callbacks.onConnect?.(connection);
      return;
    }
    this.selectedId = id;
    this.render();
    this.callbacks.onSelect?.(id);
  }

  onWheel(event) {
    event.preventDefault();
    if (this.pointer) return;
    this.callbacks.onInteractionStart?.();
    const point = this.eventPoint(event);
    const multiplier = Math.exp(-clamp(event.deltaY, -150, 150) * .0015);
    this.zoomAt(this.transform.scale * multiplier, point, { notify: false });
    this.scheduleViewChange();
  }

  onKeyDown(event) {
    const lockId = event.target.closest?.('[data-lock-id]')?.dataset.lockId;
    if (lockId && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); this.toggleLock(lockId); return; }
    const menuId = event.target.closest?.('[data-node-menu]')?.dataset.nodeMenu;
    if (menuId && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (!this.readOnly && !this.preview && !this.connecting && this.positions.has(menuId)) {
        this.callbacks.onNodeMenu?.({ nodeId: menuId, anchor: this.nodeMenuAnchor(menuId) });
      }
      return;
    }
    if (event.key === 'Escape') {
      if (this.pointer) this.cancelPointer();
      else if (this.dragConnect) this.cancelDragConnect();
      else if (this.preview) this.cancelPreview();
      else this.cancelConnect();
    }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); this.undoLayout(); }
    else if (event.key === '+' || event.key === '=') { event.preventDefault(); this.zoomIn(); }
    else if (event.key === '-') { event.preventDefault(); this.zoomOut(); }
    else if (event.key === '0') { event.preventDefault(); this.fit(); }
    else if (event.key === 'Enter' || event.key === ' ') {
      const edgeEl = event.target.closest?.('.kg-edge');
      if (edgeEl && !this.connecting && !this.preview) { event.preventDefault(); this.hideEdgeTooltip(); this.emitEdgeSelect(edgeEl); return; }
      const id = event.target.closest?.('[data-node-id]')?.dataset.nodeId;
      if (id) { event.preventDefault(); this.selectNode(id); }
    }
  }

  zoomAt(scale, point = { x: this.width / 2, y: this.height / 2 }, { notify = true } = {}) {
    this.viewMode = 'manual';
    const oldScale = this.transform.scale;
    this.hideEdgeTooltip();
    const newScale = clamp(scale, .12, 2.8);
    this.transform.x = point.x - (point.x - this.transform.x) * newScale / oldScale;
    this.transform.y = point.y - (point.y - this.transform.y) * newScale / oldScale;
    this.transform.scale = newScale;
    this.applyTransform();
    if (notify) this.emitViewChange();
    return this.transform.scale;
  }

  zoomIn() { return this.zoomAt(this.transform.scale * 1.2); }
  zoomOut() { return this.zoomAt(this.transform.scale / 1.2); }

  graphBounds() {
    const values = Array.from(this.positions.keys(), id=>this.cardBounds(id));
    const routes = Array.from(this.routes?.values() || []);
    const groups=this.membershipGroups();
    return {
      minX: Math.min(...values.map(box => box.left), ...routes.map(route => route.bounds.minX),...groups.map(group=>group.bounds.left)),
      minY: Math.min(...values.map(box => box.top), ...routes.map(route => route.bounds.minY),...groups.map(group=>group.bounds.top)),
      maxX: Math.max(...values.map(box => box.right), ...routes.map(route => route.bounds.maxX),...groups.map(group=>group.bounds.right)),
      maxY: Math.max(...values.map(box => box.bottom), ...routes.map(route => route.bounds.maxY),...groups.map(group=>group.bounds.bottom)),
    };
  }

  setHint(text) {
    this.hintText = text;
    this.updateHint();
  }

  updateHint() {
    this.hint.textContent = this.readableOverflow
      ? `${this.hintText} · 拖动画布查看其余内容`
      : this.hintText;
  }

  fit({ paddingX, paddingY } = {}, notify = true) {
    if (!this.positions.size) return;
    const { minX, minY, maxX, maxY } = this.graphBounds();
    const bounds = this.container.getBoundingClientRect();
    this.width = bounds.width || this.width;
    this.height = bounds.height || this.height;
    const marginX = paddingX ?? (this.width < 500 ? 26 : 72);
    const marginY = paddingY ?? 70;
    const scale = Math.max(Number.EPSILON, Math.min((this.width - marginX * 2) / (maxX - minX), (this.height - marginY * 2) / (maxY - minY), 1.12));
    this.transform = { x: this.width / 2 - (minX + maxX) * scale / 2, y: this.height / 2 - (minY + maxY) * scale / 2, scale };
    this.hasFitted = true;
    this.viewMode = 'fit';
    this.fitPadding = { paddingX, paddingY };
    this.readableOverflow = false;
    this.updateHint();
    this.applyTransform();
    if (notify) this.emitViewChange();
  }

  /** Show the complete graph when labels remain legible. Large graphs start
   * at a readable scale near a stable structural root; fit() is the explicit
   * overview. Selecting or editing a note never chooses a different viewport.
   */
  readableView(id = null) {
    if (!this.positions.size) return;
    const bounds = this.container.getBoundingClientRect();
    this.width = bounds.width || this.width;
    this.height = bounds.height || this.height;
    const { minX, minY, maxX, maxY } = this.graphBounds();
    const overviewScale = Math.min((this.width - 64) / (maxX - minX), (this.height - 116) / (maxY - minY));
    const marginX=this.layout==='clean'&&this.width<600?24:32;
    const candidates=this.notes.filter(note=>!note.graphContext&&!note.contextNode);
    const first=(candidates.length?candidates:this.notes).filter(note=>this.positions.has(note.id)).sort((a,b)=>this.positions.get(a.id).x-this.positions.get(b.id).x||this.positions.get(a.id).y-this.positions.get(b.id).y)[0];
    const size=this.getCardSize(first?.id);
    const maximumScale=this.layout==='clean'?Math.min(1.12,Math.max(.12,(this.width-marginX*2)/size.width),Math.max(.12,(this.height-96)/size.height)):1.12;
    const minimumScale=this.layout==='clean'?Math.min(.78,maximumScale):READABLE_MIN_SCALE;
    const scale = clamp(overviewScale, minimumScale, maximumScale);
    this.readableOverflow = overviewScale < minimumScale;
    if (!this.readableOverflow) {
      this.transform = { x: this.width / 2 - (minX + maxX) * scale / 2, y: this.height / 2 - (minY + maxY) * scale / 2, scale };
    } else if(this.layout==='clean'){
      const start=this.positions.get(first?.id)||{x:minX,y:minY};
      this.transform={x:marginX-start.x*scale,y:72-start.y*scale,scale};
    } else {
      const structural = this.displayLinks().filter(link => link.from !== link.to && ['sequence', 'branch', 'prerequisite', 'extends'].includes(link.type));
      const incoming = new Set(structural.map(link => link.to));
      const outgoing = new Map(), branches = new Map();
      for (const link of structural) {
        outgoing.set(link.from, (outgoing.get(link.from) || 0) + 1);
        if (link.type === 'branch') branches.set(link.from, (branches.get(link.from) || 0) + 1);
      }
      const roots = [...this.notes].sort((a, b) => Number(incoming.has(a.id)) - Number(incoming.has(b.id))
        || (branches.get(b.id) || 0) - (branches.get(a.id) || 0) || (outgoing.get(b.id) || 0) - (outgoing.get(a.id) || 0)
        || this.positions.get(a.id).x - this.positions.get(b.id).x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const firstStep = this.layout === 'sequence' ? studySequenceOrder(this.notes, this.links)[0] : null;
      const preferredId = id != null && this.positions.has(String(id)) ? String(id) : firstStep || roots[0]?.id;
      const position = this.positions.get(preferredId);
      if (!position) return;
      const {width,height} = this.getCardSize(preferredId);
      const anchorX = this.layout === 'branches' ? this.width / 2 : Math.max(width * scale / 2 + 24, this.width / 4);
      this.transform = { x: anchorX - (position.x + width / 2) * scale, y: this.height / 2 - (position.y + height / 2) * scale, scale };
    }
    this.hasFitted = true;
    this.viewMode = 'readable';
    this.updateHint();
    this.applyTransform();
  }

  focus(id) {
    const position = this.positions.get(String(id));
    if (!position) return;
    const scale = clamp(Math.max(.85, this.transform.scale), .85, 1.4);
    const {width,height}=this.getCardSize(id);
    this.transform = { x: this.width / 2 - (position.x + width / 2) * scale, y: this.height / 2 - (position.y + height / 2) * scale, scale };
    this.viewMode = 'manual';
    this.applyTransform();
    this.emitViewChange();
  }

  startConnect(sourceId, type = 'extends', { side = null, deferType = false } = {}) {
    if (this.readOnly || this.preview) return false;
    const id = String(sourceId);
    if (!this.positions.has(id)) return false;
    const deferred = Boolean(deferType || !type);
    const resolvedType = deferred ? null : (Object.hasOwn(RELATIONS, type) ? type : 'extends');
    this.connecting = { from: id, type: resolvedType, side: side && Object.hasOwn(PORT_BY_SIDE, side) ? side : null, deferred, currentWorld: null, targetId: null, targetSide: null };
    const title = this.notes.find(note => note.id === id)?.title || '当前笔记';
    this.bannerText.textContent = deferred
      ? `从「${title}」建立关系：点击另一张卡片（可缩放拖动画布）`
      : `从「${title}」建立${RELATIONS[resolvedType].label}关系：点击另一个节点`;
    this.banner.hidden = false;
    this.callbacks.onConnectionChange?.({ ...this.connecting });
    this.render();
    this.svg.focus({ preventScroll: true });
    return true;
  }

  cancelConnect() {
    const wasConnecting = Boolean(this.connecting);
    this.connecting = null;
    this.banner.hidden = true;
    this.renderDraftConnection();
    if (wasConnecting) {
      this.callbacks.onConnectionChange?.(null);
      this.render();
    }
  }

  isConnecting() { return Boolean(this.connecting); }

  destroy() {
    this.cancelPointer();
    this.cancelDragConnect();
    if (this.preview) this.cancelPreview();
    if (this.viewTimer) this.emitViewChange();
    this.resizeObserver.disconnect();
    for (const [name, handler] of Object.entries(this.handlers)) this.svg.removeEventListener(name, handler);
    this.root.remove();
  }
}

export { RELATIONS as GRAPH_RELATIONS };
