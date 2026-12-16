import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { followDesktop } from '../src/lib/desktop-lifetime.mjs';

function server(){
  const s=new EventEmitter();s.closed=false;
  s.close=()=>{s.closed=true;s.emit('close');};
  s.open=(userAgent,url='/')=>{
    const response=Object.assign(new EventEmitter(),{statusCode:200});
    s.emit('request',{method:'GET',url,headers:{'user-agent':userAgent}},response);
    response.emit('finish');
  };
  return s;
}

test('desktop alone stops its server after the owner exits, not on health checks',async()=>{
  const s=server();let running=true;
  followDesktop(s,'1234',{alive:pid=>pid===1234&&running,interval:5});
  s.open('Health','/api/health');s.open('Edge LocalNotesDesktop/1');
  await wait(15);assert.equal(s.closed,false);
  running=false;await Promise.race([once(s,'close'),wait(100)]);
  assert.equal(s.closed,true);assert.equal(s.listenerCount('request'),0);
});

test('browser and command line sessions outlive a desktop window',async()=>{
  const s=server();for(const v of [undefined,'0','-1','123x'])assert.equal(followDesktop(s,v),undefined);
  followDesktop(s,'123',{alive:()=>false,interval:5});s.open('Browser','/index.html');
  await wait(20);assert.equal(s.closed,false);assert.equal(s.listenerCount('request'),0);
});
