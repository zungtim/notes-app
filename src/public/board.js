import { escapeHTML as esc, safeImageURL } from './markdown.js';
import { imagesUploading, uploadBoardImages } from './images.js';
import { isFrameworkModule, frameworkScopeForNote } from './framework.js';

export const GRID_KEY = 'notes-board-grid-v1';
export const parentBoard = scope => scope?.startsWith('board:') ? scope.slice(6) : null;
export const imageAddress = note => safeImageURL(note?.content?.match(/\]\((\/images\/[^)]+)\)/)?.[1]);
export const sameBoard = (a,b) => Boolean(a && b && a.topicId === b.topicId && a.board?.parentId === b.board?.parentId);

// Keep ordinary module ownership separate from the new, explicit board tree.
export function boardTrail(scope, notes, links) {
  const byId = new Map(notes.map(n=>[n.id,n])), trail = [], seen = new Set();
  let id = parentBoard(scope);
  while (id && !seen.has(id)) {
    const node = byId.get(id);
    if (node?.board?.kind !== 'board') break;
    seen.add(id);trail.push({scope:`board:${id}`,title:node.title,id});id=node.board.parentId;
  }
  if (!trail.length) return [];
  const outer = frameworkScopeForNote(trail.at(-1).id,notes,links);
  if (isFrameworkModule(byId.get(outer))) trail.push({scope:outer,title:byId.get(outer).title,id:outer});
  return trail.reverse();
}

export function insertionScope(topicId, scope, notes) {
  const parentId = parentBoard(scope);
  if (parentId) {
    if (!notes.some(n=>n.topicId===topicId && n.id===parentId && n.board?.kind==='board')) throw new Error('所在白板已不存在，请重新打开。');
    return {parentId};
  }
  const module = notes.find(n=>n.topicId===topicId && n.id===scope && isFrameworkModule(n));
  return module ? {moduleId:module.id} : {};
}

export function makeBoardItem({topicId,scope,notes,kind,title='',text='',url,uid,stamp}) {
  const {parentId,moduleId} = insertionScope(topicId,scope,notes);
  if (!['board','image','note'].includes(kind)) throw new Error('不支持这种卡片。');
  if (kind==='image' && !safeImageURL(url)) throw new Error('本地图片路径无效。');
  if (kind==='note' && !text.trim()) throw new Error('请先填写笔记内容。');
  if (text.length>120000) throw new Error('内容超过 12 万字符，请分段记录。');
  const content = kind==='image' ? `![图片](${url})` : text;
  const label = title.trim() || content.trim().split(/\r?\n/)[0].replace(/^#+\s*/,'').slice(0,48) || '新笔记';
  const note={id:uid('note'),topicId,title:label.slice(0,300),content,type:'concept',status:'inbox',
    tags:[],sources:[],createdAt:stamp,updatedAt:stamp,board:{kind,...(parentId?{parentId}:{})}};
  const membership = moduleId ? {id:uid('link'),topicId,from:moduleId,to:note.id,type:'branch',label:''} : null;
  return {note,membership};
}

// Deleting an entrance must not strand children. Only explicit children count;
// a scientific link or a framework branch never implies deletion ownership.
export function boardSubtree(id, notes) {
  const children = new Map();
  for (const n of notes) if (n.board?.parentId) {
    if (!children.has(n.board.parentId)) children.set(n.board.parentId,[]);
    children.get(n.board.parentId).push(n.id);
  }
  const ids = new Set([id]);
  for (const key of ids) for (const child of children.get(key)||[]) ids.add(child);
  return ids;
}

export function boardToolbar(icon) {
  return `<button class="button subtle" id="board-image">${icon('picture')}添加图片</button>
    <button class="button subtle" id="board-child">${icon('board')}添加子白板</button>
    <button class="button subtle" id="board-paste" title="粘贴剪贴板中的文字或图片">${icon('paste')}粘贴</button>
    <button class="button subtle" id="board-link" aria-pressed="false">${icon('link')}连接</button>
    <input type="file" id="board-chooser" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>`;
}

export function boardBreadcrumbs(trail,topic) {
  return `<button type="button" data-board-scope="overview">${esc(topic.title)}</button>` + trail.map((item,i)=>
    ` <span>/</span> ` + (i===trail.length-1 ? `<strong>${esc(item.title)}</strong>` : `<button type="button" data-board-scope="${esc(item.scope)}">${esc(item.title)}</button>`)).join('');
}

// One controller per mounted graph. No document listeners survive the graph.
export function bindBoard({graph, gridVisible, setGrid, writable, isCurrent, insert, requestName, onMenu, toast, icon}) {
  const {root,svg}=graph;
  const $=id=>document.getElementById(id);
  let point=null, pickerPoint=null, quick=null, pendingSource=false, menu=null;
  const lifetime=new AbortController();
  const listen=(target,name,handler,capture=false)=>target.addEventListener(name,handler,{capture,signal:lifetime.signal});
  const ready=()=>isCurrent() && !graph.preview && !imagesUploading() && writable();
  const at=e=>graph.screenToWorld(e.clientX,e.clientY);
  const grid=visible=>{
    graph.setGridVisible(visible);$('board-grid').setAttribute('aria-pressed',String(visible));
    $('board-grid').title=visible?'隐藏网格':'显示网格';
  };
  grid(gridVisible);
  $('board-grid').onclick=()=>{gridVisible=!gridVisible;grid(gridVisible);setGrid(gridVisible)};
  function endSource() {
    pendingSource=false;root.classList.remove('board-link-source');
    const button=$('board-link');if(button)button.setAttribute('aria-pressed','false');
  }
  function stop(){endSource();if(graph.connecting)graph.cancelConnect()}
  function hideMenu(){menu?.remove();menu=null}
  function finish(cancel=false){
    if(!quick)return true;
    const {element,where}=quick, text=element.querySelector('textarea').value.trim();
    if(!cancel && text && !insert({kind:'note',text},where))return false;
    element.remove();quick=null;point=null;return true;
  }
  function write(where){
    if(!ready() || !finish())return;
    stop();hideMenu();point=null;
    const element=document.createElement('section');element.className='board-quick';
    element.innerHTML='<textarea maxlength="120000" placeholder="写下想法，无需标题…" aria-label="白板笔记正文"></textarea><div><button class="button subtle" type="button">取消</button><button class="button primary" type="button">完成</button></div>';
    root.append(element);quick={element,where};
    const {x,y,scale}=graph.transform;
    const left=where?where.x*scale+x:(root.clientWidth-element.offsetWidth)/2;
    const top=where?where.y*scale+y:(root.clientHeight-element.offsetHeight)/2;
    element.style.left=Math.max(4,Math.min(left,root.clientWidth-element.offsetWidth-4))+'px';
    element.style.top=Math.max(4,Math.min(top,root.clientHeight-element.offsetHeight-4))+'px';
    const textarea=element.querySelector('textarea');textarea.focus({preventScroll:true});
    element.querySelector('.subtle').onclick=()=>finish(true);
    element.querySelector('.primary').onclick=()=>finish();
    textarea.onkeydown=e=>{
      if(e.isComposing)return;
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(true)}
      if((e.metaKey||e.ctrlKey)&&['Enter','s'].includes(e.key)){e.preventDefault();finish()}
    };
  }
  async function addFiles(files,where){
    if(!files.length||!ready()||!finish())return;
    stop();hideMenu();point=null;let count=0;
    try {
      toast('正在保存白板图片…');
      await uploadBoardImages(files,(url,file,index)=>{
        if(!isCurrent())throw new Error('所在白板已变化，请重新添加图片。');
        const title=(!file.name||file.name==='image.png')?'截图':file.name.replace(/\.[^.]+$/,'')||'图片';
        const pos=where?{x:where.x+index*42,y:where.y+index*42}:null;
        if(!insert({kind:'image',title,url},pos))throw new Error('图片未添加到白板。');
        count++;
      });
      toast(`已添加 ${count} 张图片`);
    }catch(error){toast((count?`已添加前 ${count} 张。`:'')+error.message,true)}
  }
  function choose(where){if(!ready())return;stop();pickerPoint=where;$('board-chooser').click()}
  function child(where){if(!ready())return;stop();requestName(title=>insert({kind:'board',title},where))}
  function pasteText(text,where){if(ready()&&text.trim()){stop();insert({kind:'note',text},where);point=null}}
  async function paste(where){
    if(!ready())return;
    try{
      const items=await navigator.clipboard.read(),files=[];let text='';
      for(const item of items){
        const mime=item.types.find(type=>type.startsWith('image/'));
        if(mime)files.push(await item.getType(mime));
        else if(item.types.includes('text/plain'))text+=await (await item.getType('text/plain')).text();
      }
      if(!isCurrent())return;
      if(files.length)await addFiles(files,where);
      else if(text.trim())pasteText(text,where);
      else toast('剪贴板里没有图片或文字。');
    }catch{toast('未能读取剪贴板，请在白板上按 Ctrl + V，或点击「添加图片」。',true)}
  }
  function ignore(){return !isCurrent()||document.querySelector('.image-preview-overlay,.modal,.topic-workspace.is-focused')}
  if(!graph.readOnly){
    $('board-image').onclick=()=>choose(null);
    $('board-child').onclick=()=>child(null);
    $('board-paste').onclick=()=>paste(point);
    $('board-link').onclick=()=>{
      if(pendingSource||graph.connecting){stop();return}
      if(!ready())return;
      if(graph.notes.length<2){toast('至少要有两张卡片才能建立连接。');return}
      pendingSource=true;root.classList.add('board-link-source');$('board-link').setAttribute('aria-pressed','true');
      toast('点起点卡片，再点终点卡片。');
    };
    $('board-chooser').onchange=e=>{const files=[...e.target.files];e.target.value='';addFiles(files,pickerPoint)};
    listen(document,'pointerdown',e=>{
      if(menu&&!menu.contains(e.target))hideMenu();
      if(quick&&!quick.element.contains(e.target))finish();
    },true);
    listen(document,'keydown',e=>{if(e.key==='Escape'&&!e.isComposing){hideMenu();stop()}});
    listen(document,'paste',e=>{
      if(ignore()||e.defaultPrevented)return;
      const files=[...(e.clipboardData?.files||[])],text=e.clipboardData?.getData('text/plain')||'';
      if(e.target.closest?.('input,textarea,select,[contenteditable]')&&!(files.length&&quick?.element.contains(e.target)))return;
      if(!files.length&&!text.trim())return;
      e.preventDefault();hideMenu();if(files.length)addFiles(files,point);else pasteText(text,point);
    });
    listen(root,'dragover',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();root.classList.add('board-over')}});
    listen(root,'dragleave',e=>{if(!root.contains(e.relatedTarget))root.classList.remove('board-over')});
    listen(root,'drop',e=>{root.classList.remove('board-over');if(!e.dataTransfer.files.length)return;e.preventDefault();if(!ignore())addFiles([...e.dataTransfer.files],at(e))});
    listen(svg,'pointerdown',e=>{
      if(e.button!==0)return;
      point=null;
      if(!e.target.closest('[data-node-id],.kg-edge,.kg-edge-label')){point=at(e);endSource()}
    },true);
    listen(svg,'pointermove',()=>{if(graph.pointer?.moved)point=null});
    listen(svg,'wheel',()=>{point=null;hideMenu()});
    listen(svg,'dblclick',e=>{if(!e.target.closest('[data-node-id],.kg-edge,.kg-edge-label'))write(at(e))});
    listen(svg,'contextmenu',e=>{
      e.preventDefault();if(!ready())return;hideMenu();stop();
      const id=e.target.closest('[data-node-id]')?.dataset.nodeId,where=at(e);
      const rect=root.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
      if(id){onMenu({nodeId:id,anchor:{x,y}});return}
      menu=document.createElement('div');menu.className='kg-card-menu board-context';
      for(const [key,label,act] of [['notes','添加笔记',write],['picture','添加图片',choose],['board','添加子白板',child],['paste','粘贴到这里',paste]]){
        const btn=document.createElement('button');btn.className='kg-card-menu-item';btn.innerHTML=icon(key)+label;
        btn.onclick=()=>{hideMenu();act(where)};menu.append(btn);
      }
      root.append(menu);menu.style.left=Math.max(4,Math.min(x,root.clientWidth-menu.offsetWidth-6))+'px';
      menu.style.top=Math.max(4,Math.min(y,root.clientHeight-menu.offsetHeight-6))+'px';
    });
  }
  return {write,finish, get dirty(){return Boolean(quick?.element.querySelector('textarea').value.trim())},
    consumeSource(id){if(!pendingSource)return false;endSource();graph.startConnect(id,null,{deferType:true});return true},
    destroy(){lifetime.abort();hideMenu();finish(true);endSource()}};
}
