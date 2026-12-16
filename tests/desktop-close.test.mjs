import test from 'node:test';
import assert from 'node:assert/strict';
import { installDesktopClose } from '../src/public/desktop-close.js';

function fixture(timeout=1000) {
  const messages=[];
  let receive;
  const host={addEventListener(type,callback){assert.equal(type,'message');receive=callback;},postMessage:m=>messages.push(m)};
  const state={db:{},change:1,dirty:false};
  const hooks={state,localState:{pending:0,preferences:{}},imagesUploading:()=>false,hasOpenForm:()=>false,
    paneDragging:()=>false,preferenceFailures:new Set(),persistPreference(){},commitPendingEditFields(){},save(){state.dirty=false;}};
  installDesktopClose(host,hooks,timeout);
  assert.deepEqual(messages,['notes:ready']);
  return {hooks,state,messages,send:(data='notes:close:1')=>receive({data})};
}

test('desktop save guard is optional and only responds to numbered close requests',async()=>{
  installDesktopClose(undefined,{});
  const {messages,send}=fixture();
  await send('notes:close:unexpected');await send({unknown:true});
  await send('notes:close:2');assert.deepEqual(messages,['notes:ready','notes:ok:2']);
});

test('close commits unfinished quick notes, tags, viewport and local writes before acknowledgement',async()=>{
  const {hooks,state,messages,send}=fixture(), steps=[];
  state.boardUI={finish(){steps.push('quick');state.dirty=true;return true;}};
  hooks.commitPendingEditFields=()=>steps.push('tags');
  state.graph={viewTimer:1,emitViewChange(){steps.push('view');this.viewTimer=null;hooks.localState.pending=1;}};
  hooks.save=async()=>{steps.push('save');state.dirty=false;setTimeout(()=>{hooks.localState.pending=0;steps.push('written');},15);};
  await send();assert.deepEqual(steps,['quick','tags','view','save','written']);assert.equal(messages.at(-1),'notes:ok:1');
});

test('pending form, failed save, revision conflict, busy transfers and preferences keep the window open',async()=>{
  for(const patch of [{hasOpenForm:()=>true},{imagesUploading:()=>true},{state:{db:{},conflict:true}},
    {state:{db:{},dirty:true},save(){throw new Error('private text');}}, {state:{db:{},fileExports:1}},
    {state:{db:{},importing:true}},{preferenceFailures:new Set(['grid'])}]){
    const {hooks,messages,send}=fixture();Object.assign(hooks,patch);await send();
    assert.match(messages.at(-1),/^notes:blocked:1:/);assert.ok(!messages.at(-1).includes('private text'));
  }
});

test('slow saves cannot authorize a later close after timeout',async()=>{
  const {state,hooks,messages,send}=fixture(45);state.dirty=true;
  let finish;hooks.save=()=>new Promise(resolve=>{finish=()=>{state.dirty=false;resolve();};});
  const first=send();await send('notes:close:2');await first;finish();
  assert.match(messages[1],/^notes:blocked:2:/);assert.match(messages[2],/^notes:blocked:1:/);
  await send('notes:close:3');assert.equal(messages.at(-1),'notes:ok:3');assert.equal(messages.length,4);
});
