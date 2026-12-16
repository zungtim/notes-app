import { renderMarkdown, plainText } from './markdown.js';

export const REVIEW_TEMPLATE = '## 问题与思路\n\n本条要解决什么问题？关键思路和结论是什么？\n\n## 理解过程\n\n写清定义、条件、必要推导或证据；把配图、易混点和知识联系放在对应步骤旁。';

// A list card recalls the opening conclusion; full formulas and tables stay in the note.
export function noteSummary(content) {
  const text = String(content || '').replace(/\r\n/g, '\n')
    .replace(/```[^\n]*\n[\s\S]*?```/g, '')
    .replace(/^#{1,6}[ \t]+.*$/gm, '')
    .replace(/!\[[^\]\n]*\]\([^\s)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^\s)]+\)/g, '$1');
  const paragraph = text.split(/\n\s*\n/).find(value => {
    const first = value.trim();
    return first && !first.startsWith('$$') && !first.startsWith('\\[') && !first.startsWith('```') && !first.startsWith('|');
  });
  return plainText(paragraph || '');
}

// Necessary explanations stay in one continuous reading flow, regardless of title.
export function renderNoteBody(content) {
  return renderMarkdown(content);
}

const readingOutlineStyle = `
.note-outline-panel.note-outline { display: block; margin: 20px 0 28px; padding: 12px 16px; background: #f7f8f7; }
.note-outline-panel.note-outline .outline-title { margin: 0 0 6px; color: var(--muted); font-size: .88em; }
.note-outline-panel.note-outline ol, .note-outline-panel.note-outline ul { margin: 0; padding-left: 1.4em; }
.note-outline-panel.note-outline li { margin: 0; line-height: 1.5; }
.note-outline-panel.note-outline button { border: 0; padding: .2em .2em; background: none; color: #334d41; text-align: left; font: inherit; cursor: pointer; overflow-wrap: anywhere; }
.note-outline-panel.note-outline summary { font-size: .88em; color: #465b50; cursor: pointer; padding: .15em 0; }
.note-outline-panel.note-outline details { margin: 0 0 .3em .2em; }
.note-outline-panel.note-outline ul { font-size: .92em; }
@media (max-width: 720px) { .note-outline-panel.note-outline { padding: 10px 12px; } }
`;

function headingButton(heading) {
  const button = document.createElement('button');
  button.type = 'button';
  const label = heading.cloneNode(true);
  label.querySelectorAll('annotation, annotation-xml').forEach(node => node.remove());
  label.querySelectorAll('a, button, [id], [tabindex]').forEach(node => {
    if (node.matches('a, button')) node.replaceWith(...node.childNodes);
    else {
      node.removeAttribute('id');
      node.removeAttribute('tabindex');
    }
  });
  button.append(...label.childNodes);
  button.addEventListener('click', () => {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  });
  return button;
}

function installFlatOutline(article, headings) {
  if (headings.length < 3) return;
  const panel = document.createElement('details'); panel.className = 'note-outline-panel'; panel.open = window.innerWidth > 720;
  const label = document.createElement('summary'); label.textContent = `本页思路 · ${headings.length} 处`;
  const nav = document.createElement('nav'); nav.className = 'note-outline'; nav.setAttribute('aria-label', '本页思路');
  for (const heading of headings) nav.append(headingButton(heading));
  panel.append(label, nav);
  const opening = [...article.children].find(node => node.tagName === 'P');
  if (opening) opening.after(panel); else article.prepend(panel);
}

// Markdown ## and ### render one level below the note title, as H3 and H4.
export function installNoteOutline(article) {
  if (!article) return;
  const headings = [...article.children].filter(node => ['H2', 'H3', 'H4'].includes(node.tagName));
  if (headings.some(node => node.tagName === 'H2')) return installFlatOutline(article, headings);
  const steps = [];
  for (const heading of headings) {
    if (heading.tagName === 'H3') steps.push({ heading, supplements: [] });
    if (heading.tagName === 'H4' && steps.length) steps.at(-1).supplements.push(heading);
  }
  if (!steps.length) return installFlatOutline(article, headings);

  if (!document.getElementById('note-reading-outline-style')) {
    const style = document.createElement('style');
    style.id = 'note-reading-outline-style';
    style.textContent = readingOutlineStyle;
    document.head.append(style);
  }
  const panel = document.createElement('nav');
  panel.className = 'note-outline-panel note-outline';
  panel.setAttribute('aria-label', '本页思路');
  const title = document.createElement('div');
  title.className = 'outline-title';
  title.textContent = `本页思路 · ${steps.length} 步`;
  const list = document.createElement('ol');
  for (const { heading, supplements } of steps) {
    const step = document.createElement('li');
    step.append(headingButton(heading));
    if (supplements.length) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = `补充 · ${supplements.length}`;
      const items = document.createElement('ul');
      for (const supplement of supplements) {
        const item = document.createElement('li');
        item.append(headingButton(supplement));
        items.append(item);
      }
      details.append(summary, items);
      step.append(details);
    }
    list.append(step);
  }
  panel.append(title, list);
  steps[0].heading.before(panel);
}

export function searchTerms(query) {
  return [...new Set(
    String(query || '').normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  )].sort((a, b) => b.length - a.length);
}

export function findSearchRanges(text, query) {
  const raw = String(text || '');
  const terms = searchTerms(query);
  if (!raw || !terms.length) return [];
  let norm = '';
  const map = [];
  for (let i = 0; i < raw.length;) {
    const code = raw.codePointAt(i);
    const step = code > 0xffff ? 2 : 1;
    const piece = raw.slice(i, i + step).normalize('NFKC').toLocaleLowerCase();
    for (let k = 0; k < piece.length; k++) map.push({ start: i, end: i + step });
    norm += piece;
    i += step;
  }
  if (!norm) return [];
  const rawRanges = [];
  for (const term of terms) {
    let from = 0;
    while (from <= norm.length - term.length) {
      const idx = norm.indexOf(term, from);
      if (idx === -1) break;
      const start = map[idx].start;
      const end = map[idx + term.length - 1].end;
      if (end > start) rawRanges.push({ start, end });
      from = idx + term.length;
    }
  }
  if (!rawRanges.length) return [];
  rawRanges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [rawRanges[0]];
  for (let i = 1; i < rawRanges.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = rawRanges[i];
    if (cur.start < prev.end) prev.end = Math.max(prev.end, cur.end);
    else merged.push({ start: cur.start, end: cur.end });
  }
  return merged;
}

const SKIP_SEARCH_TAGS = new Set(['SCRIPT', 'STYLE', 'SVG', 'TEXTAREA', 'INPUT', 'SELECT']);
const SKIP_SEARCH_IDS = new Set(['detail-add-link', 'connect-on-map', 'add-source', 'delete-note']);
const SKIP_SEARCH_CLASSES = ['note-outline-panel', 'note-search-bar', 'note-back-to-top', 'detail-top', 'relation-delete', 'source-remove'];

function shouldSkipSearchElement(el) {
  const tag = String(el.tagName || '').toUpperCase();
  if (SKIP_SEARCH_TAGS.has(tag)) return true;
  if (el.id && SKIP_SEARCH_IDS.has(el.id)) return true;
  if (typeof el.hasAttribute === 'function' && (el.hasAttribute('hidden') || el.hasAttribute('data-copy-path'))) return true;
  if (el.classList && SKIP_SEARCH_CLASSES.some(cls => el.classList.contains(cls))) return true;
  return false;
}

function isMathContainer(el) {
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'MATH') return true;
  return Boolean(el.classList && (el.classList.contains('formula-block') || el.classList.contains('math-inline')));
}

export function clearNoteSearchHighlights(panel) {
  if (!panel) return;
  panel.querySelector?.('.note-search-bar')?.remove?.();
  panel.querySelector?.('.note-meta-row.has-search-hit')?.classList?.remove('has-search-hit');
  for (const el of [...(panel.querySelectorAll?.('.note-search-math') || [])]) {
    el.classList.remove('note-search-hit', 'note-search-math', 'is-current');
  }
  const parents = new Set();
  for (const mark of [...(panel.querySelectorAll?.('mark.note-search-hit') || [])]) {
    const parent = mark.parentNode;
    const doc = panel.ownerDocument || document;
    mark.replaceWith(doc.createTextNode(mark.textContent || ''));
    if (parent) parents.add(parent);
  }
  for (const parent of parents) parent.normalize?.();
}

function scrollHitIntoPanel(panel, target, bar) {
  if (!panel || !target) return;
  if (typeof panel.getBoundingClientRect === 'function' && typeof target.getBoundingClientRect === 'function') {
    const panelRect = panel.getBoundingClientRect();
    const hitRect = target.getBoundingClientRect();
    if (panelRect.height > 0) {
      const barBottom = bar && typeof bar.getBoundingClientRect === 'function'
        ? bar.getBoundingClientRect().bottom : panelRect.top;
      const topSafe = Math.max(20, barBottom - panelRect.top + 16);
      const currentTop = (hitRect.top - panelRect.top) + (panel.scrollTop || 0);
      const clientH = panel.clientHeight || panelRect.height;
      const comfort = Math.min(84, Math.max(16, (clientH - topSafe) * 0.22));
      panel.scrollTop = Math.max(0, Math.round(currentTop - topSafe - comfort));
      if (typeof panel.onscroll === 'function') panel.onscroll();
      return;
    }
  }
  target.scrollIntoView?.({ block: 'center' });
}

export function applyNoteSearchHighlight(panel, query, { onClear } = {}) {
  clearNoteSearchHighlights(panel);
  const trimmed = String(query || '').trim();
  if (!panel || !searchTerms(trimmed).length) return { count: 0, activeIndex: -1, hits: [] };
  const doc = panel.ownerDocument || document;
  const hits = [];

  const collect = (node, inBody, inMeta) => {
    if (!node) return;
    if (node.nodeType === 3) {
      const raw = node.nodeValue || '';
      const ranges = findSearchRanges(raw, trimmed);
      if (!ranges.length) return;
      const parts = [];
      let cursor = 0;
      for (const range of ranges) {
        if (range.start > cursor) parts.push(doc.createTextNode(raw.slice(cursor, range.start)));
        const mark = doc.createElement('mark');
        mark.className = 'note-search-hit';
        mark.textContent = raw.slice(range.start, range.end);
        parts.push(mark);
        hits.push({ element: mark, inBody, inMeta });
        cursor = range.end;
      }
      if (cursor < raw.length) parts.push(doc.createTextNode(raw.slice(cursor)));
      node.replaceWith(...parts);
      return;
    }
    if (node.nodeType !== 1 || shouldSkipSearchElement(node)) return;
    if (isMathContainer(node)) {
      if (findSearchRanges(node.textContent || '', trimmed).length) {
        node.classList.add('note-search-hit', 'note-search-math');
        hits.push({ element: node, inBody, inMeta });
      }
      return;
    }
    for (const child of [...(node.childNodes || [])]) collect(child, inBody, inMeta);
  };

  const titleEl = panel.querySelector?.('.note-title');
  const metaRow = panel.querySelector?.('.note-meta-row');
  const articleEl = panel.querySelector?.('article.markdown-body');
  const supportEl = panel.querySelector?.('.note-support');
  if (titleEl) collect(titleEl, false, false);
  if (metaRow) {
    for (const tagEl of [...(metaRow.querySelectorAll?.('.tag') || [])]) collect(tagEl, false, true);
  }
  if (articleEl) collect(articleEl, true, false);
  if (supportEl) collect(supportEl, false, false);

  if (hits.some(hit => hit.inMeta) && metaRow?.classList) metaRow.classList.add('has-search-hit');
  for (const hit of hits) {
    let cur = hit.element.parentElement || hit.element.parentNode;
    while (cur && cur !== panel) {
      if (String(cur.tagName || '').toUpperCase() === 'DETAILS') cur.open = true;
      cur = cur.parentElement || cur.parentNode;
    }
  }

  const bar = doc.createElement('div');
  bar.className = 'note-search-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', '笔记内搜索定位');
  const label = doc.createElement('span');
  label.className = 'note-search-query';
  const displayQuery = Array.from(trimmed).length > 26 ? Array.from(trimmed).slice(0, 25).join('') + '…' : trimmed;
  label.textContent = `搜索 “${displayQuery}”`;
  const countEl = doc.createElement('span');
  countEl.className = 'note-search-count';
  const actions = doc.createElement('div');
  actions.className = 'note-search-actions';
  let prevBtn = null, nextBtn = null;
  if (hits.length > 1) {
    prevBtn = doc.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'note-search-nav';
    prevBtn.setAttribute('data-search-prev', '1');
    prevBtn.setAttribute('aria-label', '上一处匹配');
    prevBtn.title = '上一处匹配 (Shift+Enter)';
    prevBtn.textContent = '↑';
    nextBtn = doc.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'note-search-nav';
    nextBtn.setAttribute('data-search-next', '1');
    nextBtn.setAttribute('aria-label', '下一处匹配');
    nextBtn.title = '下一处匹配 (Enter)';
    nextBtn.textContent = '↓';
    actions.append(prevBtn, nextBtn);
  }
  const clearBtn = doc.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'note-search-clear';
  clearBtn.setAttribute('data-search-clear', '1');
  clearBtn.setAttribute('aria-label', '清除搜索高亮');
  clearBtn.title = '清除搜索高亮 (Esc)';
  clearBtn.textContent = '×';
  actions.append(clearBtn);
  bar.append(label, countEl, actions);

  const detailTop = panel.querySelector?.('.detail-top');
  if (detailTop?.after) detailTop.after(bar);
  else panel.prepend?.(bar);

  const firstBodyIdx = hits.findIndex(hit => hit.inBody);
  let activeIndex = hits.length ? (firstBodyIdx >= 0 ? firstBodyIdx : 0) : -1;

  const activate = nextIdx => {
    if (!hits.length) {
      countEl.textContent = '匹配于主题或分类';
      return;
    }
    for (const hit of hits) hit.element.classList.remove('is-current');
    activeIndex = ((nextIdx % hits.length) + hits.length) % hits.length;
    const current = hits[activeIndex].element;
    current.classList.add('is-current');
    countEl.textContent = `第 ${activeIndex + 1} / ${hits.length} 处`;
    scrollHitIntoPanel(panel, current, bar);
  };

  const dismiss = () => {
    clearNoteSearchHighlights(panel);
    onClear?.();
  };

  if (prevBtn) prevBtn.onclick = () => activate(activeIndex - 1);
  if (nextBtn) nextBtn.onclick = () => activate(activeIndex + 1);
  clearBtn.onclick = dismiss;
  bar.addEventListener?.('keydown', event => {
    if (event.key === 'Enter' && hits.length > 1) {
      event.preventDefault();
      activate(event.shiftKey ? activeIndex - 1 : activeIndex + 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  });

  activate(activeIndex);
  return {
    count: hits.length,
    get activeIndex() { return activeIndex; },
    hits: hits.map(hit => hit.element),
    next: () => activate(activeIndex + 1),
    prev: () => activate(activeIndex - 1),
    clear: dismiss,
  };
}
