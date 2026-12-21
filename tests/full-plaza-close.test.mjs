import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
function load(p,bindings,names){
 const src=stripTypeScriptTypes(read(p)).replace(/^import[^\n]*\n/gm,'').replace(/\bexport\s+(?=(async |function |const ))/g,'');
 return vm.runInNewContext(src+'\n;({'+names.join(',')+'})',bindings);
}
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const user={id:id(9),role:'OPERATIVE'}, order=id(1), trevino=id(2), plaza=id(3), movement=id(4);
function fixture(opts={}){
 const calls=[], state={status:'DRAFT',count:1,...opts}, m={id:movement,branch_id:plaza,status:'DRAFT',pos_registered_at:null,current_version:1};
 const c={query:async(sql,args)=>{
  calls.push({sql,args});let rows=[];
  if(sql.startsWith('SELECT id::text,name FROM branches'))rows=[{id:trevino,name:'Treviño'},{id:plaza,name:'Plaza del Audio'}];
  else if(sql.includes('NOT EXISTS(SELECT 1 FROM full_order_exits other'))rows=args[0]===order?[{}]:[];
  else if(sql.startsWith('SELECT shipped_at FROM full_orders'))rows=[{shipped_at:state.shipped?'now':null}];
  else if(sql.includes('FROM full_orders o JOIN full_order_exits'))rows=[{shipped_at:null,final_managed:false}];
  else if(sql.startsWith('SELECT m.id::text')) {
   assert.match(sql,/x\.order_id=\$1::uuid AND m\.id=\$2::uuid/);
   assert.match(sql,/m\.branch_id=x\.branch_id/);
   assert.match(sql,/b\.name='Plaza del Audio'/);
   assert.match(sql,/e\.channel='MERCADO_LIBRE' AND e\.exit_type='FULL'/);
   assert.match(sql,/x\.waived_at IS NULL AND m\.status='DRAFT' AND m\.pos_registered_at IS NULL/);
   assert.match(sql,/NOT EXISTS\(SELECT 1 FROM pos_registration_events/);
   assert.match(sql,/NOT EXISTS\(SELECT 1 FROM full_exit_reviews/);
   assert.match(sql,/FOR UPDATE OF m,x/);
   if(args[0]===order&&args[1]===movement&&!state.waived&&!state.reviewed&&!state.registered&&!state.notFull&&!state.otherBranch&&state.status==='DRAFT')rows=[m];
  }else if(sql.startsWith('SELECT id::text,branch_id::text'))rows=[m];
  else if(sql.startsWith('SELECT count(*)'))rows=[{n:state.count}];
  else if(sql.startsWith('UPDATE inventory_movements'))state.status='CLOSED';
  else if(sql.startsWith('SELECT jsonb_build_object'))rows=[{snapshot:{movement:m},total:534}];
  else if(sql.startsWith('INSERT INTO')){}
  else throw Error('Unexpected SQL: '+sql);
  return {rows,rowCount:rows.length};
 }};
 const locks=load('lib/inventory/full-shipping-lock.ts',{Error},['lockFullForMovement','assertFullOpen']);
 const auth={hasModulePermission:async()=>!state.noModule,getAuthorizedBranchIds:async()=>state.noTrevino?[]:[state.actorBranch??trevino],assertBranchAccess:async(u,b)=>{if(b!==(state.actorBranch??trevino)||state.noTrevino)throw Error('FORBIDDEN_BRANCH');}};
 const access=load('lib/inventory/full-close-access.ts',{...auth,Error},['fullCloseAccess','assertFullCloseAccess']);
 const api=load('lib/inventory/exits.ts',{...locks,...access,...auth,Error,JSON},['closeExitInTransaction','closePlazaContributionForFull']);
 return {c,calls,state,...api};
}
test('Treviño may close captured Plaza FULL without Plaza access, preserving actor and quantities',async()=>{
 const f=fixture();await f.closePlazaContributionForFull(f.c,user,order,movement);
 assert.equal(f.state.status,'CLOSED');
 assert.ok(f.calls.some(q=>q.sql.includes('EXIT_CLOSED')&&q.args[0]===user.id&&q.args[1]===plaza));
 assert.ok(f.calls.some(q=>q.sql.includes('FULL_PLAZA_CONTRIBUTION_CLOSED')));
 assert.ok(f.calls.some(q=>q.sql.includes('INSERT INTO movement_versions')));
 assert.ok(!f.calls.some(q=>/^(INSERT INTO|UPDATE|DELETE FROM) (exit_lines|pos_registration_events)/.test(q.sql)));
 assert.ok(f.calls.findIndex(q=>q.sql.startsWith('SELECT shipped_at'))<f.calls.findIndex(q=>q.sql.includes('FOR UPDATE OF m,x')));
});
test('normal close still denies access to Plaza',async()=>{
 const f=fixture();await assert.rejects(f.closeExitInTransaction(f.c,user,movement),/FORBIDDEN_BRANCH/);
 assert.equal(f.state.status,'DRAFT');
});
test('scoped close fails without module or Treviño, in other orders, non-FULL or other branch, shipped, waived, reviewed, registered, closed or empty exits',async()=>{
 for(const opts of [{noModule:true},{noTrevino:true},{shipped:true},{waived:true},{reviewed:true},{registered:true},{notFull:true},{otherBranch:true},{status:'CLOSED'},{count:0}]){
  const f=fixture(opts);await assert.rejects(f.closePlazaContributionForFull(f.c,user,order,movement));
  assert.ok(!f.calls.some(q=>/^(UPDATE|INSERT INTO|DELETE FROM)/.test(q.sql)));
 }
 for(const [o,m] of [[id(7),movement],[order,id(8)]]){
  const f=fixture();await assert.rejects(f.closePlazaContributionForFull(f.c,user,o,m));
  assert.ok(!f.calls.some(q=>/^(UPDATE|INSERT INTO|DELETE FROM)/.test(q.sql)));
 }
});
test('final-count path passes the same order and transaction; normal close retains generic access check',()=>{
 const f=read('lib/inventory/full-final-count.ts'),w=read('lib/inventory/full-workflow-request.ts'),db=read('lib/db.ts');
 assert.match(f,/runFullWorkflow\(u,requestId,'finalCount',input,async c=>/);
 assert.match(f,/closePlazaContributionForFull\(c,u,d\.orderId,p\.movement_id\)/);
 assert.match(w,/return withTransaction\(async c=>/);
 assert.match(db,/await client\.query\("BEGIN"\)/);
 assert.match(db,/catch\(error\)\{await client\.query\("ROLLBACK"\);throw error\}/);
});

test('a later save failure rolls the Plaza close back using the transaction wrapper',async()=>{
 const f=fixture(), events=[];
 const client={query:async(sql,...args)=>{
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'){
   events.push(sql);if(sql==='ROLLBACK')f.state.status='DRAFT';return {rows:[]};
  }return f.c.query(sql,...args);
 },release:()=>events.push('release')};
 class Pool {async connect(){return client;} async end(){}}
 const db=load('lib/db.ts',{process:{env:{DATABASE_URL:'mock'}},neon:()=>()=>{},Proxy,Reflect,Pool,auditActor:()=>null},['withTransaction']);
 await assert.rejects(db.withTransaction(async c=>{
  await f.closePlazaContributionForFull(c,user,order,movement);
  assert.equal(f.state.status,'CLOSED');throw Error('simulated failure after close');
 }),/simulated failure/);
 assert.deepEqual(events,['BEGIN','ROLLBACK','release']);
 assert.equal(f.state.status,'DRAFT');
});

test('Plaza-only operator may also close its contribution inside FULL',async()=>{const f=fixture({actorBranch:plaza});await f.closePlazaContributionForFull(f.c,user,order,movement);assert.equal(f.state.status,'CLOSED');});
