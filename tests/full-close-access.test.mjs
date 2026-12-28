import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require=createRequire(import.meta.url),ts=require('typescript');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const trevino=id(1),plaza=id(2),order=id(3);
function load(path,mocks){
 const src=ts.transpileModule(readFileSync(new URL('../'+path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const m={exports:{}};vm.runInNewContext('(function(require,module,exports){'+src+'})')(n=>mocks[n]??require(n),m,m.exports);return m.exports;
}
function fixture({actor=plaza,permitted=true,linked=trevino,shipped=false,split=true,stale=false,quantity=176,final=true}={}){
 const calls=[],u={id:id(8),role:'OPERATIVE'}, parts=[{movement_id:id(4),branch_id:linked,branch:linked===plaza?'Plaza del Audio':'Treviño',status:'CLOSED',waived_at:null,pieces:quantity,reviewed:false}];
 const c={query:async(sql,args)=>{
  calls.push({sql,args});let rows=[];
  if(sql.startsWith('SELECT id::text,name FROM branches'))rows=[{id:trevino,name:'Treviño'},{id:plaza,name:'Plaza del Audio'}];
  else if(sql.startsWith('SELECT 1 FROM full_order_exits')){assert.match(sql,/NOT EXISTS/);if(args[0]===order&&args[1].includes(linked))rows=[{}];}
  else if(sql.startsWith('SELECT shipped_at,expected_pieces'))rows=[{shipped_at:shipped?'now':null,expected_pieces:quantity,final_total:final?quantity:null}];
  else if(sql.startsWith('SELECT m.id::text movement_id'))rows=parts;
  else if(sql==='snapshot')rows=[];
  else if(!/^(UPDATE|INSERT)/.test(sql))throw Error('unexpected query '+sql);
  return {rows,rowCount:rows.length};
 }};
 const auth={hasModulePermission:async()=>permitted,getAuthorizedBranchIds:async()=>actor===null?null:[actor],assertBranchAccess:async(u,b)=>{if(actor!==null&&actor!==b)throw Error('FORBIDDEN_BRANCH');}};
 const access=load('lib/inventory/full-close-access.ts',{'server-only':{},'@/lib/auth/authorization':auth});
 const api=load('lib/inventory/full-shipping.ts',{'server-only':{},'@/lib/auth/authorization':auth,'./full-close-access':access,'./full-orders':{requireFullAccess:async()=>{if(!permitted)throw Error('module');}},'./full-workflow-request':{runFullWorkflow:async(u,r,a,d,fn)=>fn(c)},'./exits':{},'./full-final-count':{readFinalCount:async()=>({stale,split_confirmed:split}),plazaSnapshotSql:'snapshot'}});
 return {u,c,calls,api,access};
}
test('either authorized branch can close a FULL with contribution exclusively from either branch',async()=>{
 for(const actor of [plaza,trevino,null])for(const linked of [plaza,trevino]){
  const f=fixture({actor,linked});await f.api.closeFullShipment(f.u,{orderId:order},id(9));
  assert.ok(f.calls.some(q=>q.sql.startsWith('UPDATE full_orders SET shipped_at')&&q.args[0]===f.u.id));
  assert.ok(f.calls.some(q=>q.sql.includes('FULL_SHIPPED')&&q.args[1]===linked));
  assert.ok(!f.calls.some(q=>q.sql.includes('INSERT INTO pos_registration_events')));
 }
});
test('users outside the two branches, lacking Salidas, or unrelated orders cannot close',async()=>{
 for(const opts of [{actor:id(7)},{permitted:false},{linked:id(7)}]){
  const f=fixture(opts);await assert.rejects(f.api.closeFullShipment(f.u,{orderId:order},id(9)));
  assert.ok(!f.calls.some(q=>/^(UPDATE|INSERT)/.test(q.sql)));
 }
 const f=fixture();await assert.rejects(f.api.closeFullShipment(f.u,{orderId:id(6)},id(9)));assert.ok(!f.calls.some(q=>/^(UPDATE|INSERT)/.test(q.sql)));
});
test('shipment still refuses stale or unconfirmed split, and does not ship twice',async()=>{
 for(const opts of [{split:false},{stale:true}]){
  const f=fixture(opts);await assert.rejects(f.api.closeFullShipment(f.u,{orderId:order},id(9)));assert.ok(!f.calls.some(q=>/^(UPDATE|INSERT)/.test(q.sql)));
 }
 const f=fixture({shipped:true});await f.api.closeFullShipment(f.u,{orderId:order},id(9));assert.ok(!f.calls.some(q=>/^(UPDATE|INSERT)/.test(q.sql)));
});
