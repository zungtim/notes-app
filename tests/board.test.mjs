import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotebookFixture } from './fixtures/notebook.mjs';
import { makeBoardItem, boardSubtree, boardTrail, sameBoard, imageAddress } from '../src/public/board.js';
import { frameworkView } from '../src/public/framework.js';
import { validateNotebook } from '../src/lib/store.mjs';
import { renderMarkdown } from '../src/public/markdown.js';

function fixture(){
  const db=createNotebookFixture();let index=0;
  const add=(scope,kind,options={})=>{
    const {note,membership}=makeBoardItem({scope,kind,topicId:'topic_a',notes:db.notes,stamp:new Date().toISOString(),uid:key=>key+(++index),...options});
    db.notes.push(note);if(membership)db.links.push(membership);
    validateNotebook(db);return note;
  };
  return {db,add};
}
test('nested boards and media are isolated from framework ownership and original science links',()=>{
  const {db,add}=fixture();const initial=structuredClone(db.links);
  db.notes[0].tags=['框架模块'];
  const root=add('note_a','board',{title:'子板'});
  const nested=add('board:'+root.id,'board',{title:'内层'});
  const note=add('board:'+nested.id,'note',{text:'第一行\n后一行'});
  assert.equal(note.title,'第一行');
  const picture=add('board:'+nested.id,'image',{title:'截图',url:`/images/${'a'.repeat(64)}.png`});
  assert.match(imageAddress(picture),/^\/images\//);
  assert.ok(sameBoard(note,picture));assert.ok(!sameBoard(nested,picture));
  const notes=db.notes.filter(n=>n.topicId==='topic_a');
  assert.deepEqual(boardTrail('board:'+nested.id,notes,db.links).map(s=>s.id),['note_a',root.id,nested.id]);
  assert.deepEqual(frameworkView(notes,db.links,'board:'+nested.id).notes.map(n=>n.id),[note.id,picture.id]);
  const removed=boardSubtree(root.id,notes);
  assert.deepEqual([...removed],[root.id,nested.id,note.id,picture.id]);
  assert.deepEqual(db.links.filter(l=>!removed.has(l.from)&&!removed.has(l.to)),initial);
  assert.deepEqual([...boardSubtree('note_a',notes)],['note_a']);
});
test('board items refuse invalid URLs, empty notes and stale destinations',()=>{
  const {add}=fixture();
  assert.throws(()=>add('overview','image',{url:'https://invalid.invalid/photo.png'}));
  assert.throws(()=>add('overview','note',{text:'   '}));
  assert.throws(()=>add('board:missing','note',{text:'not silently moved to home'}));
  assert.match(renderMarkdown('[子板](#/topic/a?scope=board%3Ab)'),/href="#\/topic\/a\?scope=board%3Ab"/);
  assert.doesNotMatch(renderMarkdown('[非法](#/topic/a?scope=board%3Ab%2F..)'),/href=/);
});
