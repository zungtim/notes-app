import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNotebookFixture } from './fixtures/notebook.mjs';
import { validateImport,mergeNotebooks } from '../src/public/import.js';
import { NotebookStore, validateNotebook } from '../src/lib/store.mjs';
import { renderMarkdown,safeURL } from '../src/public/markdown.js';
import { noteSummary, renderNoteBody, REVIEW_TEMPLATE, findSearchRanges, applyNoteSearchHighlight, clearNoteSearchHighlights } from '../src/public/review.js';
const seed=createNotebookFixture();
let counter=0;const uid=prefix=>`${prefix}_test_${++counter}`;

test('original export merges without duplicating notes or relationships',()=>{
  const result=mergeNotebooks(seed,seed,uid);
  assert.deepEqual(result,seed);validateNotebook(result);
});
test('source-only, tag-only and status-only edits survive backup merging',()=>{
  for(const kind of ['source','tag','status']){
    const old=structuredClone(seed);
    if(kind==='source')old.notes[0].sources[0].excerpt+=' additional source context';
    if(kind==='tag')old.notes[0].tags.push('new-tag');
    if(kind==='status')old.notes[0].status='review';
    const result=mergeNotebooks(seed,old,uid);
    assert.equal(result.notes.length,seed.notes.length+1);
    const added=result.notes.find(n=>!seed.notes.some(s=>s.id===n.id));
    assert.deepEqual(added.sources,old.notes[0].sources);
    assert.deepEqual(added.tags,old.notes[0].tags);
    assert.equal(added.status,old.notes[0].status);
    assert.ok(result.links.some(l=>l.from===added.id||l.to===added.id));
    validateNotebook(result);
  }
});
test('invalid dates, unsafe colors, duplicate identifiers and cross-topic links reject before import',()=>{
  const mutations=[
    d=>{delete d.notes[0].createdAt;},
    d=>{d.topics[0].color='\" onclick=\"alert(1)';},
    d=>{d.notes[1].id=d.notes[0].id;},
    d=>{d.notes[0].position={x:Infinity,y:0};},
    d=>{d.links[0].to=d.notes.find(n=>n.topicId!==d.links[0].topicId).id;},
    d=>{d.notes[0].sources[0].title='';}
  ];
  for(const mutate of mutations){const d=structuredClone(seed);mutate(d);assert.throws(()=>validateImport(d));assert.throws(()=>validateNotebook(d));}
});
test('Markdown displays untrusted content as text and rejects executable links',()=>{
  const html=renderMarkdown('<img src=x onerror=alert(1)>\n\n[bad](javascript:alert)\n\n```html\n<script>alert(1)</script>\n```');
  assert.ok(!html.includes('<img'));assert.ok(!html.includes('<script>'));assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('&lt;img'));assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(safeURL('javascript:alert(1)'),null);assert.equal(safeURL('file:///D:/secret'),null);
  assert.equal(safeURL('https://doi.org/10.1021/cr200349r'),'https://doi.org/10.1021/cr200349r');
  assert.ok(renderMarkdown('| A | B |\n| --- | --- |\n| one | two |').includes('<table>'));
});

test('common derivation notation renders without exposing TeX source or accepting executable markup',()=>{
  for(const formula of [String.raw`N=\lceil q\rceil`,String.raw`-k\cot(ka)=\kappa`,String.raw`\Psi^{*\prime\prime}`,String.raw`e^x-1\simeq x`]){
    const html=renderMarkdown(`$$\n${formula}\n$$`);
    assert(html.includes('<math'));assert(!html.includes('class="math-source"'));
  }
  assert(!renderMarkdown('$$\n\\text{<script>bad</script>}\n$$').includes('<script>'));
});

test('review links open notes in the current app and keep unsafe relative links inert',()=>{
  const internal=renderMarkdown('[Review](#/topic/topic_unit/note/note-unit)');
  assert.ok(internal.includes('<a href="#/topic/topic_unit/note/note-unit">Review</a>'));
  assert.ok(!internal.includes('target="_blank"'));
  assert.ok(renderMarkdown('[Scoped](#/topic/topic_unit/note/note-unit?scope=module-unit)').includes('href="#/topic/topic_unit/note/note-unit?scope=module-unit"'));
  for(const href of ['#/topic/topic_unit/note/note-unit?redirect=evil','//example.org','../secret','#javascript:alert']){
    assert.ok(!renderMarkdown(`[Unsafe](${href})`).includes('<a href='));
  }
  assert.ok(renderMarkdown('[Source](https://example.org)').includes('target="_blank" rel="noopener noreferrer"'));
});

test('list previews recall the conclusion without exposing table links or formula source',()=>{
  const content='## 本节核心\n\n**核心：比较条件后选择模型。**\n\n| 顺序 | 内容 |\n| --- | --- |\n| [下一节](#/topic/topic_unit/note/note-unit) | 详情 |\n\n$$\n\\frac{h}{p}\n$$\n\n## 研究联系\n\n其他内容。';
  assert.equal(noteSummary(content),'核心：比较条件后选择模型。');
  assert.equal(noteSummary('# 标题\n参见 [下一节](#/topic/topic_unit/note/note-unit)。\n\n下一段。'),'参见 下一节。');
  assert.equal(noteSummary('普通正文第一段。\n\n第二段。'),'普通正文第一段。');
});

test('review shows derivations and images in the same continuous flow',()=>{
  const image='/images/'+'a'.repeat(64)+'.png';
  const content='## 本节核心\n\n**先确定所求量。**\n\n## 研究联系\n\n用于比较测量。\n\n## 推导与展开\n\n展开的计算步骤。\n\n$$\n\\frac{1}{2}\n$$\n\n## 附图\n\n![原图]('+image+')';
  const html=renderNoteBody(content);
  assert.equal((html.match(/<details\b/g)||[]).length,0);
  assert(html.indexOf('先确定所求量')<html.indexOf('展开的计算步骤'));
  assert(html.indexOf('展开的计算步骤')<html.indexOf(`src="${image}"`));
  assert(html.includes('<math')&&!html.includes('math-source'));
  assert(html.includes(`src="${image}"`));
  assert.equal(noteSummary(content),'先确定所求量。');
  assert(REVIEW_TEMPLATE.includes('必要推导或证据'));
});

test('support headings in code stay literal and later ordinary sections remain visible',()=>{
  const content='```md\n## 推导与展开\ncode only\n```\n\n## 补充说明\n补充材料。\n\n## 研究联系\n正文中的研究联系。';
  const html=renderNoteBody(content);
  assert.equal((html.match(/<details\b/g)||[]).length,0);
  assert(html.includes('<pre><code>## 推导与展开'));
  assert(html.indexOf('正文中的研究联系')>html.indexOf('补充材料'));
});


test('continuous supplements never label a populated note as empty',()=>{
  const cases=[
    '## 本节核心\n已写好的核心。\n\n## 补充说明\n折叠的说明。\n',
    '## 补充说明\n只有补充的笔记。\n\n',
    '## 推导与展开\n第一份材料。\n\n## 附图\n附图说明。',
    '## 补充说明\n折叠的说明。\n\n## 研究联系\n仍需显示的后续正文。'
  ];
  for(const content of cases){
    const html=renderNoteBody(content);
    assert(!html.includes('这条笔记还没有正文'));
    assert(!html.includes('<details'));
  }
  for(const content of ['', '  \n\n']){
    assert.equal((renderNoteBody(content).match(/这条笔记还没有正文/g)||[]).length,1);
  }
});


test('study sequence links survive saving, JSON import and repeated backup merging', async () => {
  const notebook = createNotebookFixture();
  notebook.links.push({
    id: 'study_step_ab', topicId: 'topic_a', from: 'note_a', to: 'note_b',
    type: 'sequence', label: 'Read this next; no prerequisite claim',
  });
  const original = structuredClone(notebook);
  assert.equal(validateNotebook(notebook), notebook);
  assert.equal(validateImport(notebook), notebook);

  const root = process.env.NOTES_TEST_ARTIFACTS
    || fileURLToPath(new URL('../_workspace/test-artifacts/', import.meta.url));
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'study-sequence-import-'));
  const saved = await new NotebookStore(dataDir).save(notebook, notebook.revision);
  assert.equal(saved.revision, 1);
  const restored = await new NotebookStore(dataDir).read();
  assert.deepEqual(restored, saved, 'A fresh store keeps the sequence relation intact');
  assert.deepEqual(notebook, original, 'Saving cannot rewrite input note state or positions');

  const imported = validateImport(JSON.parse(JSON.stringify(restored)));
  const empty = { version: 1, revision: 0, topics: [], notes: [], links: [] };
  const merged = mergeNotebooks(empty, imported, uid);
  validateNotebook(merged);
  assert.deepEqual(merged.notes, imported.notes);
  assert.deepEqual(merged.links, imported.links);
  assert.deepEqual(merged.links.map(link => link.type), ['extends', 'sequence'],
    'Reading order and a conceptual relation can coexist between the same two notes');
  assert.deepEqual(mergeNotebooks(merged, imported, uid), merged,
    'Importing the same study route again cannot duplicate its links');

  const crossTopic = structuredClone(imported);
  crossTopic.links.find(link => link.type === 'sequence').to = 'note_c';
  assert.throws(() => validateImport(crossTopic));
  assert.throws(() => validateNotebook(crossTopic));
});

test('mergeNotebooks remaps internal Markdown links when conflicting topic or note IDs are reassigned', () => {
  const current = createNotebookFixture();
  current.notes[0].content = 'Current A links to [B](#/topic/topic_a/note/note_b).';
  const imported = createNotebookFixture();
  imported.topics[0].title = 'Imported Topic Variant';
  imported.notes[0].content = [
    'See [B](#/topic/topic_a/note/note_b) and [Scoped](#/topic/topic_a/note/note_b?scope=note_a).',
    'Overview [Topic](#/topic/topic_a?scope=overview).',
    '```md',
    '[Literal](#/topic/topic_a/note/note_b)',
    '```',
  ].join('\n');
  imported.notes[1].content = 'Imported B updated content.';

  const merged = mergeNotebooks(current, imported, uid);
  validateNotebook(merged);
  const newTopic = merged.topics.find(t => t.title === 'Imported Topic Variant');
  const newA = merged.notes.find(n => n.topicId === newTopic.id && n.title === imported.notes[0].title);
  const newB = merged.notes.find(n => n.topicId === newTopic.id && n.title === imported.notes[1].title);
  assert.ok(newTopic && newTopic.id !== 'topic_a');
  assert.ok(newA && newA.id !== 'note_a');
  assert.ok(newB && newB.id !== 'note_b');
  assert.ok(newA.content.includes(`[B](#/topic/${newTopic.id}/note/${newB.id})`));
  assert.ok(newA.content.includes(`[Scoped](#/topic/${newTopic.id}/note/${newB.id}?scope=${newA.id})`));
  assert.ok(newA.content.includes(`[Topic](#/topic/${newTopic.id}?scope=overview)`));
  assert.ok(newA.content.includes('[Literal](#/topic/topic_a/note/note_b)'), 'Code block examples stay untouched');
  assert.equal(merged.notes.find(n => n.id === 'note_a').content, 'Current A links to [B](#/topic/topic_a/note/note_b).');
});

test('findSearchRanges maps NFKC, case-insensitive, multi-word and overlapping terms back to exact source offsets', () => {
  const sample = '碰撞与Ａｔｋｉｎｓ碰撞截面（efﬁcient & amp）';
  const ranges = findSearchRanges(sample, 'atkins 碰撞 碰撞截面 ffi');
  const slices = ranges.map(r => sample.slice(r.start, r.end));
  assert.deepEqual(slices, ['碰撞', 'Ａｔｋｉｎｓ', '碰撞截面', 'fﬁ']);
  assert.deepEqual(findSearchRanges(sample, '   '), []);
});

function createMiniDom() {
  class MiniNode {
    constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    replaceWith(...nodes) {
      if (!this.parentNode) return;
      const siblings = this.parentNode.childNodes;
      const idx = siblings.indexOf(this);
      if (idx === -1) return;
      for (const n of nodes) { if (n.parentNode) n.remove(); n.parentNode = this.parentNode; }
      siblings.splice(idx, 1, ...nodes);
      this.parentNode = null;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
  }
  class MiniText extends MiniNode {
    constructor(text) { super(3); this.nodeValue = String(text); }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v); }
  }
  class MiniElement extends MiniNode {
    constructor(tagName, ownerDocument) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.childNodes = [];
      this.attributes = new Map();
      this.id = '';
      this.open = false;
      this._top = 0;
      this._height = 24;
      const classes = new Set();
      this.classList = {
        add: (...names) => names.forEach(n => n && classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: name => classes.has(name),
        get values() { return [...classes]; },
      };
      Object.defineProperty(this, 'className', {
        get: () => [...classes].join(' '),
        set: v => { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(n => classes.add(n)); },
      });
    }
    setAttribute(k, v) { if (k === 'id') this.id = String(v); else if (k === 'class') this.className = v; else this.attributes.set(k, String(v)); }
    hasAttribute(k) { return k === 'id' ? Boolean(this.id) : this.attributes.has(k); }
    append(...nodes) {
      for (const node of nodes) {
        const child = typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node;
        if (child.parentNode) child.remove();
        child.parentNode = this;
        this.childNodes.push(child);
      }
    }
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const child = typeof nodes[i] === 'string' ? this.ownerDocument.createTextNode(nodes[i]) : nodes[i];
        if (child.parentNode) child.remove();
        child.parentNode = this;
        this.childNodes.unshift(child);
      }
    }
    after(...nodes) {
      if (!this.parentNode) return;
      const siblings = this.parentNode.childNodes;
      const idx = siblings.indexOf(this);
      if (idx === -1) return;
      for (const n of nodes) { if (n.parentNode) n.remove(); n.parentNode = this.parentNode; }
      siblings.splice(idx + 1, 0, ...nodes);
    }
    get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
    set textContent(v) { this.childNodes = []; if (v !== '') this.append(this.ownerDocument.createTextNode(String(v))); }
    normalize() {
      const merged = [];
      for (const child of this.childNodes) {
        if (child.nodeType === 3 && merged.at(-1)?.nodeType === 3) merged.at(-1).nodeValue += child.nodeValue;
        else merged.push(child);
      }
      this.childNodes = merged;
    }
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(sel => {
        const parts = sel.match(/^[a-z0-9-]+|\.[a-z0-9_-]+|#[a-z0-9_-]+|\[[a-z0-9_-]+\]/gi) || [];
        return parts.length > 0 && parts.every(part => {
          if (part.startsWith('.')) return this.classList.contains(part.slice(1));
          if (part.startsWith('#')) return this.id === part.slice(1);
          if (part.startsWith('[')) return this.hasAttribute(part.slice(1, -1));
          return this.tagName === part.toUpperCase();
        });
      });
    }
    querySelectorAll(selector) {
      const out = [];
      const visit = node => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() {
      const top = this._top || this.parentElement?.getBoundingClientRect().top || 0;
      return { top, bottom: top + this._height, height: this._height };
    }
  }
  const doc = {
    createElement: tag => new MiniElement(tag, doc),
    createTextNode: text => new MiniText(text),
  };
  return doc;
}

test('applyNoteSearchHighlight jumps to body match first, skips outline, opens matched sources, and restores clean text on clear', () => {
  const doc = createMiniDom();
  const el = (tag, cls = '', text = '', top = 0) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    node._top = top;
    return node;
  };
  const panel = el('aside', 'detail-panel', '', 0);
  panel._height = 400; panel.clientHeight = 400; panel.scrollTop = 0;
  let scrollCalls = 0; panel.onscroll = () => { scrollCalls++; };

  const detailTop = el('div', 'detail-top', '笔记详情', 0);
  const title = el('h2', 'note-title', '分子束碰撞截面导论', 30);
  const meta = el('div', 'note-meta-row', '', 60);
  const tag = el('span', 'tag', '碰撞截面', 60);
  meta.append(tag);

  const article = el('article', 'markdown-body', '', 100);
  const outline = el('nav', 'note-outline-panel note-outline', '本页思路：碰撞截面推导', 110);
  const intro = el('p', '', '前面先铺垫实验背景。', 200);
  const targetPara = el('p', '', '核心结论：低温下碰撞截面显著增大。', 920);
  const formula = el('div', 'formula-block rendered-math', 'σ(E) \\sigma_{capture}', 1180);
  article.append(outline, intro, targetPara, formula);

  const support = el('section', 'note-support', '', 1400);
  const addBtn = el('button', 'text-button', '碰撞截面按钮不应高亮', 1410); addBtn.id = 'detail-add-link';
  const sourcesDetails = el('details', 'note-sources', '', 1460); sourcesDetails.open = false;
  const sourceCard = el('div', 'source-card', 'Langevin 碰撞截面原始文献', 1500);
  sourcesDetails.append(sourceCard);
  support.append(addBtn, sourcesDetails);

  panel.append(detailTop, title, meta, article, support);

  let cleared = 0;
  const controller = applyNoteSearchHighlight(panel, '碰撞截面 sigma', { onClear: () => { cleared++; } });
  // Matches: 1 in title, 1 in tag, 0 in outline (skipped!), 1 in targetPara, 1 in formula, 0 in addBtn (skipped!), 1 in sourceCard = 5 total
  assert.equal(controller.count, 5);
  assert.equal(outline.querySelectorAll('mark').length, 0, 'Outline duplicate headings are never highlighted');
  assert.equal(addBtn.querySelectorAll('mark').length, 0, 'Action buttons are never highlighted');
  assert.equal(meta.classList.contains('has-search-hit'), true, 'Matched tag un-hides meta row');
  assert.equal(sourcesDetails.open, true, 'Collapsed source details auto-open when containing a match');
  assert.equal(formula.classList.contains('note-search-math'), true, 'Formula container is highlighted intact');

  // Initial active hit prioritizes the first body match (index 2: targetPara at top=920) over title/tag!
  assert.equal(controller.activeIndex, 2);
  assert.ok(targetPara.querySelector('mark.is-current'));
  assert.ok(panel.scrollTop > 600, 'Panel scrolled directly to the body match');
  assert.ok(scrollCalls >= 1);

  // Step through matches and wrap around
  controller.next();
  assert.equal(controller.activeIndex, 3);
  assert.equal(formula.classList.contains('is-current'), true);
  controller.prev();
  assert.equal(controller.activeIndex, 2);

  // Clear in-place preserves scroll position and restores clean text nodes
  const preservedScroll = panel.scrollTop;
  panel.querySelector('[data-search-clear]').onclick();
  assert.equal(cleared, 1);
  assert.equal(panel.scrollTop, preservedScroll);
  assert.equal(panel.querySelector('.note-search-bar'), null);
  assert.equal(panel.querySelectorAll('mark.note-search-hit').length, 0);
  assert.equal(formula.classList.contains('note-search-math'), false);
  assert.equal(targetPara.textContent, '核心结论：低温下碰撞截面显著增大。');
});
