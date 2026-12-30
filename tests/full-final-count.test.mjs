import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require=createRequire(import.meta.url),ts=require('typescript'),read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture({permitted=true,registration=true,allowed=true,actorBranch=id(2),shipped=false,legacy=false,reviewed=false,previous=null,status='POS_REGISTERED',empty=false,waived=false,unsafe=false,trevino=[],trevinoWaived=false,plazaQty=534}={}){
 const queries=[],plaza=[{movement_id:id(6),status,waived_at:waived?'before':null,current_version:1,lines:empty?[]:[{product_id:id(3),quantity:plazaQty}]}];
 let final=previous?{...previous,split_confirmed:previous.split_confirmed??true}:null;
 let lines=previous?.lines??[];
 const c={query:async(sql,args)=>{queries.push({sql,args});let rows=[];
 if(sql.startsWith('SELECT id::text,name FROM branches'))rows=[{id:id(2),name:'Treviño'},{id:id(5),name:'Plaza del Audio'}];
 else if(sql.includes('NOT EXISTS(SELECT 1 FROM full_order_exits other'))rows=[{}];
 else if(sql.startsWith('SELECT id::text FROM branches'))rows=[{id:sql.includes('Plaza del Audio')?id(5):id(2)}];
 else if(sql.startsWith('SELECT shipped_at'))rows=[{shipped_at:shipped?'now':null}];
 else if(sql.startsWith('SELECT f.order_id::text'))rows=final?[final]:[];
 else if(sql.startsWith('SELECT l.product_id::text'))rows=lines;
 else if(sql.startsWith('SELECT x.movement_id'))rows=plaza;
 else if(sql.startsWith('SELECT x.waived_at::text'))rows=[{waived_at:trevinoWaived?'before':null,lines:trevino}];
 else if(sql.startsWith('SELECT 1 FROM full_order_exits'))rows=legacy?[{}]:[];
 else if(sql.startsWith('SELECT 1 FROM full_exit_reviews'))rows=reviewed?[{}]:[];
 else if(sql.startsWith('SELECT id FROM products'))rows=args[0].map(id=>({id}));
 else if(sql.startsWith('SELECT id FROM full_orders'))rows=[{id:id(1)}];
 else if(sql.startsWith('SELECT m.id FROM full_order_exits'))rows=unsafe?[]:[{id:id(6)}];
 else if(sql.startsWith('SELECT m.id::text FROM full_order_exits'))rows=[];
 else if(sql.startsWith('UPDATE full_order_exits'))plaza[0].waived_at=null;
 else if(sql.startsWith("UPDATE inventory_movements SET status='DRAFT'"))plaza[0].status='DRAFT';
 else if(sql.startsWith('INSERT INTO exit_lines'))plaza[0].lines.push({product_id:args[1],quantity:args[2]});
 else if(sql.startsWith('INSERT INTO full_final_counts'))final={order_id:args[0],branch_id:args[1],revision:args[2],total:args[3],plaza_snapshot:JSON.parse(args[4]),split_confirmed:false};
 else if(sql.startsWith('INSERT INTO full_final_count_lines'))lines=[...lines.filter(l=>l.product_id!==args[1]),{product_id:args[1],product:'Silicon',final_quantity:args[2],plaza_quantity:args[3],registered_delta:lines.find(l=>l.product_id===args[1])?.registered_delta??0}];
 else if(sql.includes("'FULL_FINAL_COUNT_SAVED'"))final.split_confirmed=true;
 else if(!/^(INSERT|UPDATE)/.test(sql))throw Error('Unexpected SQL '+sql);
 return {rows,rowCount:rows.length};}};
 const mocks={'server-only':{},'@/lib/db':{withTransaction:fn=>fn(c)},'@/lib/auth/authorization':{assertBranchAccess:async()=>{if(!allowed)throw Error('BRANCH');},getAuthorizedBranchIds:async()=>allowed?[actorBranch]:[],hasModulePermission:async()=>permitted},'@/lib/auth/special-permissions':{requireSystemRegistration:async()=>{if(!registration)throw Error('REGISTER');}},'./full-orders':{requireFullAccess:async()=>{if(!permitted)throw Error('MODULE');}},'./exits':{closePlazaContributionForFull:async(c,u,o,m)=>{assert.equal(o,id(1));assert.equal(m,id(6));plaza[0].status='CLOSED';}},'./full-shipping':{shipFullInTransaction:async(client,u,d)=>{assert.equal(client,c);assert.equal(d.orderId,id(1));queries.push({sql:'SHIP_SAME_TRANSACTION'});}},'./full-workflow-request':{runFullWorkflow:async(u,r,a,d,fn)=>fn(c)}};
 const load=(path)=>{const m={exports:{}};vm.runInNewContext('(function(require,module,exports){'+ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText+'})',{Map,Set,JSON,Error})(n=>mocks[n]??require(n),m,m.exports);return m.exports;};
 mocks['./full-close-access']=load('lib/inventory/full-close-access.ts');const m={exports:load('lib/inventory/full-final-count.ts')};
 return {...m.exports,queries,plaza,user:{id:id(9),role:'OPERATIVE'}};
}
const payload={orderId:id(1),previousRevision:0,lines:[{productId:id(3),quantity:628,trevinoQuantity:94}],reason:'Conteo físico'};
const line=(final=628,registered=0)=>({product_id:id(3),product:'Silicon',final_quantity:final,plaza_quantity:534,registered_delta:registered});
test('628 final minus 534 Plaza produces pending exit 94, not 628',async()=>{const f=fixture();await f.saveFinalCount(f.user,payload,id(8));const q=f.queries.find(q=>q.sql.startsWith('INSERT INTO full_final_count_lines'));assert.deepEqual(Array.from(q.args),[id(1),id(3),628,534]);assert.equal(f.finalAdjustment([line()],'origin')[0].quantity,94);assert.equal(f.finalAdjustment([line()],'destination').length,0);assert.ok(!f.queries.some(q=>/^(UPDATE|INSERT INTO|DELETE FROM) (inventory_movements|exit_lines|pos_registration_events)/.test(q.sql)));assert.ok(f.queries.some(q=>q.sql.includes('FULL_FINAL_COUNT_SAVED')));});
test('negative, zero and subsequent corrections use only the remaining signed delta by style',()=>{const f=fixture();assert.equal(f.finalAdjustment([line(500)],'destination')[0].quantity,34);assert.equal(f.finalAdjustment([line(534)],'origin').length,0);assert.equal(f.finalAdjustment([line(534)],'destination').length,0);assert.equal(f.finalAdjustment([line(640,94)],'origin')[0].quantity,12);assert.equal(f.finalAdjustment([line(620,94)],'destination')[0].quantity,8);assert.equal(f.finalAdjustment([line(500,94)],'destination')[0].quantity,128);assert.equal(f.finalAdjustment([line(628,94)],'origin').length,0);const mixed=[line(),{...line(500),product_id:id(4)}];assert.equal(f.finalAdjustment(mixed,'origin')[0].quantity,94);assert.equal(f.finalAdjustment(mixed,'destination')[0].quantity,34);});
test('saving rejects stale revision, legacy Treviño exit, old reviews, unfinished Plaza, closed FULL and missing permissions',async()=>{for(const opts of [{allowed:false},{permitted:false},{shipped:true},{legacy:true},{reviewed:true},{status:'CANCELLED'},{previous:{revision:2,plaza_snapshot:[],lines:[]}}]){const f=fixture(opts);await assert.rejects(f.saveFinalCount(f.user,payload,id(8)));assert.ok(!f.queries.some(q=>/^(INSERT|UPDATE)/.test(q.sql)));}});
test('rejects duplicate styles, negatives, decimals, zero total and missing reason',async()=>{const f=fixture();for(const p of [{...payload,lines:[...payload.lines,...payload.lines]},{...payload,lines:[{productId:id(3),quantity:-1}]},{...payload,lines:[{productId:id(3),quantity:0.5}]},{...payload,lines:[{productId:id(3),quantity:0}]},{...payload,reason:''}])await assert.rejects(f.saveFinalCount(f.user,p,id(8)));});
test('registration snapshot guards stale confirmations and preserves signed prior registration',async()=>{const state={order_id:id(1),branch_id:id(2),revision:1,total:628,plaza_snapshot:[{movement_id:id(6),status:'POS_REGISTERED',waived_at:null,current_version:1,lines:[{product_id:id(3),quantity:534}]}],lines:[line()]};const f=fixture({previous:state});const d=await f.finalRegistrationDetail(f.user,id(1),'origin');assert.equal(d.lines[0].quantity,94);await assert.rejects(f.confirmFinalRegistration(f.user,id(1),'origin','0'.repeat(64)),/cambió/);assert.ok(!f.queries.some(q=>q.sql.startsWith('UPDATE')));await f.confirmFinalRegistration(f.user,id(1),'origin',d.revision);assert.ok(f.queries.some(q=>q.sql.startsWith('UPDATE full_final_count_lines')));assert.ok(f.queries.some(q=>q.sql.includes('FULL_ADJUSTMENT_REGISTERED')));const stale=fixture({previous:{...state,plaza_snapshot:[]}});await assert.rejects(stale.finalRegistrationDetail(stale.user,id(1),'origin'));const denied=fixture({previous:state,registration:false});await assert.rejects(denied.confirmFinalRegistration(denied.user,id(1),'origin',d.revision));assert.equal(denied.queries.length,0);});
test('new page exposes calculated adjustment and registration, not a second Treviño capture',()=>{const p=read('app/(app)/salidas/pedidos/[orderId]/page.tsx');assert.match(p,/0 piezas/);assert.match(p,/Registrar en sistema/);assert.doesNotMatch(p,/Abrir salida/);assert.match(read('lib/inventory/full-shipping-lock.ts'),/final_managed/);assert.match(read('lib/inventory/system-registration.ts'),/FULL_ADJUSTMENT/);});

test('176 FULL, Treviño explicit zero: revive empty waived Plaza and leave all 176 pending there',async()=>{
 const f=fixture({empty:true,waived:true,status:'CANCELLED'});
 await f.saveFinalCount(f.user,{...payload,lines:[{productId:id(3),quantity:176,trevinoQuantity:0}]},id(8));
 assert.equal(f.plaza[0].status,'CLOSED');assert.equal(f.plaza[0].waived_at,null);
 assert.equal(f.plaza[0].lines[0].quantity,176);
 const q=f.queries.find(q=>q.sql.startsWith('INSERT INTO full_final_count_lines'));
 assert.deepEqual(Array.from(q.args),[id(1),id(3),176,176]);
 assert.equal(f.finalAdjustment([{...line(176),plaza_quantity:176}],'origin').length,0);
 assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO pos_registration_events')));
});
test('176 FULL, Treviño 0 with empty draft opens a Plaza pending exit; split mismatch never overwrites existing capture',async()=>{
 const f=fixture({empty:true,status:'DRAFT'});await f.saveFinalCount(f.user,{...payload,lines:[{productId:id(3),quantity:176,trevinoQuantity:0}]},id(8));assert.equal(f.plaza[0].lines[0].quantity,176);
 const g=fixture();await assert.rejects(g.saveFinalCount(g.user,{...payload,lines:[{productId:id(3),quantity:176,trevinoQuantity:0}]},id(8)),/no coincide/);assert.ok(!g.queries.some(q=>/^(INSERT|UPDATE|DELETE)/.test(q.sql)));
});
test('missing explicit Treviño, greater than FULL, and registered/unsafe empty Plaza are refused',async()=>{
 const f=fixture({empty:true,status:'DRAFT'});for(const lines of [[{productId:id(3),quantity:176}],[{productId:id(3),quantity:176,trevinoQuantity:177}]])await assert.rejects(f.saveFinalCount(f.user,{...payload,lines},id(8)));
 const g=fixture({empty:true,status:'DRAFT',unsafe:true});await assert.rejects(g.saveFinalCount(g.user,{...payload,lines:[{productId:id(3),quantity:176,trevinoQuantity:0}]},id(8)),/registro/);
 assert.ok(!g.queries.some(q=>/^(INSERT|UPDATE|DELETE)/.test(q.sql)));
});

test('Plaza-only operator saves FULL with Treviño contribution, without general Treviño access',async()=>{const f=fixture({actorBranch:id(5)});await f.saveFinalCount(f.user,payload,id(8));const q=f.queries.find(q=>q.sql.startsWith('INSERT INTO full_final_count_lines'));assert.deepEqual(Array.from(q.args),[id(1),id(3),628,534]);});

const closePayload=(quantity=563)=>({orderId:id(1),previousRevision:0,closeFromContributions:true,lines:[{productId:id(3),quantity}],reason:'Cierre FULL'});
test('300 Plaza + 263 Treviño: total-only closure derives difference and ships in same transaction',async()=>{
 const f=fixture({plazaQty:300});const result=await f.saveFinalCount(f.user,closePayload(),id(8));
 assert.equal(result.shipped,true);assert.equal(result.total,563);
 const q=f.queries.find(q=>q.sql.startsWith('INSERT INTO full_final_count_lines'));assert.deepEqual(Array.from(q.args),[id(1),id(3),563,300]);assert.equal(f.queries.at(-1).sql,'SHIP_SAME_TRANSACTION');
});
test('missing Plaza uses previously captured Treviño quantity; zero confirmed Treviño assigns entire FULL to Plaza',async()=>{
 for(const [opts,expected] of [[{empty:true,status:'DRAFT',trevino:[{product_id:id(3),quantity:263}]},300],[{empty:true,status:'DRAFT',trevinoWaived:true},563]]){
 const f=fixture(opts);await f.saveFinalCount(f.user,closePayload(),id(8));assert.equal(f.plaza[0].lines[0].quantity,expected);assert.equal(f.queries.at(-1).sql,'SHIP_SAME_TRANSACTION');
 }
});
test('ambiguous source or conflicting positive contribution with confirmed zero fail before any writes',async()=>{
 for(const [opts,qty] of [[{empty:true,status:'DRAFT'},563],[{plazaQty:300,trevinoWaived:true},563],[{empty:true,waived:true,status:'CANCELLED',trevinoWaived:true},563]]){
 const f=fixture(opts);await assert.rejects(f.saveFinalCount(f.user,closePayload(qty),id(8)));assert.ok(!f.queries.some(q=>/^(INSERT|UPDATE|DELETE|SHIP)/.test(q.sql)));
 }
});

test('closing screen suggests products only and never prefills an accumulated branch quantity',()=>{
 const page=read('app/(app)/salidas/pedidos/[orderId]/page.tsx'),form=read('app/(app)/salidas/pedidos/[orderId]/final-count.tsx');
 assert.match(page,/initialProductIds=\[\.\.\.new Set/);
 assert.match(page,/initialProductIds=\{initialProductIds\}/);
 assert.doesNotMatch(page,/draftTotals/);
 assert.match(form,/initialProductIds\.map\(productId=>\(\{productId,quantity:''\}\)\)/);
 assert.match(form,/l\.quantity!==''/);
});
test('145 Plaza and draft 194 Treviño: entered physical total 194 stays 194, only 49 attributed to Treviño',async()=>{
 const f=fixture({plazaQty:145,trevino:[{product_id:id(3),quantity:194}]});
 const result=await f.saveFinalCount(f.user,closePayload(194),id(8));assert.equal(result.total,194);
 const q=f.queries.find(q=>q.sql.startsWith('INSERT INTO full_final_count_lines'));assert.deepEqual(Array.from(q.args),[id(1),id(3),194,145]);
 assert.equal(f.finalAdjustment([{...line(194),plaza_quantity:145}],'origin')[0].quantity,49);
});

test('275 Plaza, FULL 266 or 226: close with pending entry 9 or 49, even with confirmed zero Treviño',async()=>{
 for(const status of ['CLOSED','DRAFT','POS_REGISTERED'])for(const trevinoWaived of [true,false])for(const quantity of [266,226,275]){
  const f=fixture({plazaQty:275,status,trevinoWaived});
  const result=await f.saveFinalCount(f.user,closePayload(quantity),id(8));
  assert.equal(result.total,quantity);assert.equal(result.shipped,true);
  const q=f.queries.find(q=>q.sql.startsWith('INSERT INTO full_final_count_lines'));
  assert.deepEqual(Array.from(q.args),[id(1),id(3),quantity,275]);
  const actual={...line(quantity),plaza_quantity:275};
  assert.equal(f.finalAdjustment([actual],'origin').length,0);
  assert.equal(f.finalAdjustment([actual],'destination')[0]?.quantity??0,275-quantity);
  assert.equal(f.plaza[0].lines[0].quantity,275);
  assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO pos_registration_events')));
  assert.equal(f.queries.at(-1).sql,'SHIP_SAME_TRANSACTION');
 }
});
