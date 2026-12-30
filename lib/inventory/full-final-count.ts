import 'server-only';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from '@neondatabase/serverless';
import type {SessionUser} from '@/lib/auth/types';
import {assertBranchAccess} from '@/lib/auth/authorization';
import {requireSystemRegistration} from '@/lib/auth/special-permissions';
import {withTransaction} from '@/lib/db';
import {requireFullAccess} from './full-orders';
import {assertFullCloseAccess} from './full-close-access';
import {closePlazaContributionForFull} from './exits';
import {runFullWorkflow} from './full-workflow-request';
import {shipFullInTransaction} from './full-shipping';

const uuid=z.string().uuid();
const closeCountSchema=z.object({orderId:uuid,previousRevision:z.number().int().min(0),closeFromContributions:z.literal(true),lines:z.array(z.object({productId:uuid,quantity:z.number().int().min(0).max(10000000)}).strict()).min(1).max(500).refine(a=>new Set(a.map(l=>l.productId)).size===a.length),reason:z.string().trim().min(1).max(500)}).strict();
export const finalCountSchema=z.object({orderId:uuid,previousRevision:z.number().int().min(0),lines:z.array(z.object({productId:uuid,quantity:z.number().int().min(0).max(10000000),trevinoQuantity:z.number().int().min(0).max(10000000)}).strict().refine(l=>l.trevinoQuantity<=l.quantity,{message:'Treviño no puede superar el total FULL.'})).min(1).max(500).refine(a=>new Set(a.map(l=>l.productId)).size===a.length),reason:z.string().trim().min(1).max(500)}).strict();
export const plazaSnapshotSql=`SELECT x.movement_id::text,m.status::text,x.waived_at::text,m.current_version,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',q.product_id,'quantity',q.quantity) ORDER BY q.product_id) FROM (SELECT product_id,sum(quantity)::int quantity FROM exit_lines WHERE movement_id=m.id GROUP BY product_id) q),'[]'::jsonb) lines
 FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id JOIN branches b ON b.id=x.branch_id WHERE x.order_id=$1 AND b.name='Plaza del Audio' ORDER BY x.movement_id`;
type Plaza={movement_id:string;status:string;waived_at:string|null;current_version:number;lines:{product_id:string;quantity:number}[]};
export type FinalLine={product_id:string;product:string;final_quantity:number;plaza_quantity:number;registered_delta:number};
export type FinalCount={order_id:string;branch_id:string;revision:number;total:number;plaza_snapshot:Plaza[];lines:FinalLine[];stale:boolean;split_confirmed:boolean};
export function finalAdjustment(lines:FinalLine[],side:'origin'|'destination'){
 return lines.map(l=>({...l,quantity:side==='origin'?l.final_quantity-l.plaza_quantity-l.registered_delta:l.registered_delta-(l.final_quantity-l.plaza_quantity)})).filter(l=>l.quantity>0);
}
function fingerprint(revision:number,lines:FinalLine[]){return createHash('sha256').update(JSON.stringify({revision,lines})).digest('hex');}
export async function readFinalCount(c:PoolClient,id:string):Promise<FinalCount|null>{
 const row=(await c.query<Omit<FinalCount,'lines'|'stale'>>(`SELECT f.order_id::text,f.branch_id::text,f.revision,f.total,f.plaza_snapshot,EXISTS(SELECT 1 FROM audit_events a WHERE a.action='FULL_FINAL_COUNT_SAVED' AND a.new_value->>'orderId'=f.order_id::text AND a.new_value->>'revision'=f.revision::text AND a.new_value->>'explicitBranchSplit'='true') split_confirmed FROM full_final_counts f WHERE f.order_id=$1`,[id])).rows[0];
 if(!row)return null;
 const lines=(await c.query<FinalLine>('SELECT l.product_id::text,p.name product,l.final_quantity,l.plaza_quantity,l.registered_delta FROM full_final_count_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=$1 ORDER BY l.product_id',[id])).rows;
 const plaza=(await c.query<Plaza>(plazaSnapshotSql,[id])).rows;
 const stable=(a:Plaza[])=>a.map(({movement_id,current_version,waived_at,lines,status})=>({movement_id,current_version,waived_at,lines,ready:waived_at?status==='CANCELLED':['CLOSED','PENDING_POS','POS_REGISTERED','POS_RECONCILED','POS_CORRECTION_PENDING'].includes(status)}));
 return {...row,lines,stale:JSON.stringify(stable(plaza))!==JSON.stringify(stable(row.plaza_snapshot))};
}
export async function finalCountView(u:SessionUser,id:string){
 await requireFullAccess(u);uuid.parse(id);
 return withTransaction(async c=>{await assertFullCloseAccess(c,u,id);return readFinalCount(c,id);});
}
function plazaTotals(plaza:Plaza[]){
 const totals=new Map<string,number>();for(const p of plaza)for(const l of p.lines)totals.set(l.product_id,(totals.get(l.product_id)??0)+l.quantity);return totals;
}
function samePlazaTotals(a:Map<string,number>,b:Map<string,number>){
 return [...new Set([...a.keys(),...b.keys()])].every(id=>(a.get(id)??0)===(b.get(id)??0));
}
// Called only after FULL-close authorization and the order lock.
// Existing nonempty/registered Plaza captures are never replaced here.
async function captureMissingPlaza(c:PoolClient,u:SessionUser,orderId:string,desired:Map<string,number>,previous:Plaza[]){
 const lines=[...desired].filter(([,quantity])=>quantity>0);
 if(!lines.length||previous.length>1||previous.some(p=>p.lines.length))throw Error('Aportación de Plaza no disponible.');
 const branches=(await c.query<{id:string}>("SELECT id::text FROM branches WHERE name='Plaza del Audio' AND status::text='ACTIVE'")).rows;
 if(branches.length!==1)throw Error('Plaza del Audio no disponible.');
 const branch=branches[0].id;
 let id:string;
 if(previous.length){
  id=previous[0].movement_id;
  const q=await c.query(`SELECT m.id FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id AND m.branch_id=x.branch_id JOIN exits e ON e.movement_id=m.id WHERE x.order_id=$1 AND x.branch_id=$2 AND m.id=$3 AND m.movement_type='EXIT' AND e.channel='MERCADO_LIBRE' AND e.exit_type='FULL' AND ((m.status='DRAFT' AND x.waived_at IS NULL) OR (m.status='CANCELLED' AND x.waived_at IS NOT NULL)) AND m.pos_registered_at IS NULL AND NOT EXISTS(SELECT 1 FROM exit_lines l WHERE l.movement_id=m.id) AND NOT EXISTS(SELECT 1 FROM movement_versions v WHERE v.movement_id=m.id) AND NOT EXISTS(SELECT 1 FROM pos_registration_events r WHERE r.movement_id=m.id) FOR UPDATE OF m,x`,[orderId,branch,id]);
  if(q.rows.length!==1)throw Error('Plaza ya tiene un registro o una captura que debe revisarse.');
  await c.query("UPDATE full_order_exits SET waived_at=NULL,waived_by=NULL WHERE order_id=$1 AND movement_id=$2",[orderId,id]);
  await c.query("UPDATE inventory_movements SET status='DRAFT',updated_at=now() WHERE id=$1",[id]);
 }else{
  const movement=await c.query<{id:string}>("INSERT INTO inventory_movements(folio,movement_type,branch_id,created_by) VALUES($1,'EXIT',$2,$3) RETURNING id::text",['SAL-'+Date.now()+'-'+randomUUID().slice(0,8).toUpperCase(),branch,u.id]);
  id=movement.rows[0].id;
  await c.query("INSERT INTO exits(movement_id,channel,exit_type) VALUES($1,'MERCADO_LIBRE','FULL')",[id]);
  await c.query("INSERT INTO full_order_exits(order_id,branch_id,movement_id) VALUES($1,$2,$3)",[orderId,branch,id]);
 }
 for(const [product,quantity] of lines)await c.query('INSERT INTO exit_lines(movement_id,product_id,quantity) VALUES($1,$2,$3)',[id,product,quantity]);
 await c.query("INSERT INTO audit_events(user_id,branch_id,movement_id,action,previous_value,new_value) VALUES($1,$2,$3,'FULL_PLAZA_CAPTURED_FROM_SPLIT',$4::jsonb,$5::jsonb)",[u.id,branch,id,JSON.stringify(previous),JSON.stringify({orderId,lines:lines.map(([productId,quantity])=>({productId,quantity}))})]);
}
export async function saveFinalCount(u:SessionUser,raw:unknown,requestId:string){
 await requireFullAccess(u);const input=z.union([finalCountSchema,closeCountSchema]).parse(raw);
 return runFullWorkflow(u,requestId,'finalCount',input,async c=>{
  const d=input;
  const access=await assertFullCloseAccess(c,u,d.orderId);
  const branch=access.trevinoId;if(!branch)throw Error('Treviño no disponible.');
  const o=(await c.query<{shipped_at:string|null}>('SELECT shipped_at FROM full_orders WHERE id=$1 FOR UPDATE',[d.orderId])).rows[0];if(!o||o.shipped_at)throw Error('El FULL ya se envió o no está disponible.');
  const before=await readFinalCount(c,d.orderId);if((before?.revision??0)!==d.previousRevision)throw Error('El conteo cambió. Actualiza antes de guardar.');
  // Never silently replace legacy Treviño captures, especially registered exits.
  const legacy=(await c.query(`SELECT 1 FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id WHERE x.order_id=$1 AND x.branch_id=$2 AND (m.pos_registered_at IS NOT NULL OR (x.waived_at IS NULL AND m.status::text<>'DRAFT')) LIMIT 1`,[d.orderId,branch])).rows;
  if(legacy.length)throw Error('Treviño ya tiene una salida capturada con el flujo anterior. Se requiere revisar esa salida antes de generar otro ajuste.');
  if((await c.query('SELECT 1 FROM full_exit_reviews WHERE order_id=$1 LIMIT 1',[d.orderId])).rows.length)throw Error('Este FULL tiene una revisión anterior. Requiere revisar su historial antes de usar el ajuste global.');
  const total=d.lines.reduce((n,l)=>n+l.quantity,0);if(total<1||total>10000000)throw Error('Captura un total final entre 1 y 10,000,000.');
  const finals=new Map(d.lines.map(l=>[l.productId,l.quantity]));
  let plaza=(await c.query<Plaza>(plazaSnapshotSql,[d.orderId])).rows;
  const existing=plazaTotals(plaza);
  let splitLines:z.infer<typeof finalCountSchema>['lines'];
  if('closeFromContributions' in d){
   const captured=(await c.query<{waived_at:string|null;lines:{product_id:string;quantity:number}[]}>(`SELECT x.waived_at::text,COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',q.product_id,'quantity',q.quantity)) FROM (SELECT product_id,sum(quantity)::int quantity FROM exit_lines WHERE movement_id=m.id GROUP BY product_id) q),'[]'::jsonb) lines FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id WHERE x.order_id=$1 AND x.branch_id=$2 ORDER BY x.movement_id FOR UPDATE OF m,x`,[d.orderId,branch])).rows;
   const trevino=new Map<string,number>();for(const p of captured)for(const l of p.lines)trevino.set(l.product_id,(trevino.get(l.product_id)??0)+l.quantity);
   const trevinoZero=captured.length>0&&captured.every(p=>p.waived_at&&p.lines.length===0);
   const plazaZero=plaza.length>0&&plaza.every(p=>p.waived_at&&p.lines.length===0);
   // A negative derived Treviño delta is a pending entry for surplus from Plaza, not a negative FULL quantity.
   splitLines=d.lines.map(l=>{
    const p=existing.get(l.productId)??0;
    let t:number;
    if(trevinoZero){if(plazaZero&&l.quantity>0)throw Error('Ambas sucursales confirmaron 0 piezas. Revisa el pedido.');if(existing.size&&p<l.quantity)throw Error('Treviño confirmó 0 piezas. Revisa la aportación de Plaza en el pedido.');t=existing.size?l.quantity-p:0;}
    else if(existing.size||plazaZero){t=l.quantity-p;}
    else if(trevino.has(l.productId)){t=trevino.get(l.productId)!;}
    else if(before?.split_confirmed&&!before.stale&&before.lines.some(b=>b.product_id===l.productId&&b.plaza_quantity===0)){t=l.quantity;}
    else if(l.quantity===0){t=0;}
    else throw Error('Registra la aportación de una sucursal o confirma 0 piezas en el pedido antes de cerrar.');
    if(t>l.quantity)throw Error('El total FULL es menor que la aportación registrada de Treviño. Revisa el pedido.');
    return {...l,trevinoQuantity:t};
   });
   if([...trevino].some(([id,q])=>q>0&&!finals.has(id)))throw Error('Falta un producto capturado en Treviño. Revisa el total FULL.');
  }else{splitLines=d.lines;}
  const desiredPlaza=new Map(splitLines.map(l=>[l.productId,l.quantity-l.trevinoQuantity]));
  const products=[...new Set([...existing.keys(),...finals.keys(),...(before?.lines.map(l=>l.product_id)??[])])].sort();
  const valid=(await c.query('SELECT id FROM products WHERE id=ANY($1::uuid[])',[products])).rows;if(valid.length!==products.length)throw Error('Hay un estilo no disponible.');
  // Never infer Treviño from an absent Plaza capture. The explicit split can
  // create only a missing, unregistered Plaza contribution inside this order.
  if(!samePlazaTotals(existing,desiredPlaza)){
   if(existing.size)throw Error('La cantidad de Plaza ya capturada no coincide con el reparto. Revisa su salida antes de guardar.');
   await captureMissingPlaza(c,u,d.orderId,desiredPlaza,plaza);
  }
  plaza=(await c.query<Plaza>(plazaSnapshotSql,[d.orderId])).rows;
  for(const p of plaza){if(!p.waived_at&&p.status==='DRAFT'&&p.lines.length){await closePlazaContributionForFull(c,u,d.orderId,p.movement_id);}}
  plaza=(await c.query<Plaza>(plazaSnapshotSql,[d.orderId])).rows;
  if(plaza.some(p=>p.waived_at?p.lines.length>0||p.status!=='CANCELLED':p.status==='DRAFT'&&p.lines.length===0?false:!['CLOSED','PENDING_POS','POS_REGISTERED','POS_RECONCILED','POS_CORRECTION_PENDING'].includes(p.status)))throw Error('Plaza tiene una aportación pendiente de terminar. Revísala antes de guardar el total.');
  const base=plazaTotals(plaza);
  if(!samePlazaTotals(base,desiredPlaza))throw Error('No se pudo confirmar la aportación de Plaza. No se aplicaron cambios.');
  const revision=d.previousRevision+1;
  await c.query(`INSERT INTO full_final_counts(order_id,branch_id,revision,total,plaza_snapshot,created_by) VALUES($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT(order_id) DO UPDATE SET revision=excluded.revision,total=excluded.total,plaza_snapshot=excluded.plaza_snapshot,updated_at=now()`,[d.orderId,branch,revision,total,JSON.stringify(plaza),u.id]);
  for(const product of products)await c.query(`INSERT INTO full_final_count_lines(order_id,product_id,final_quantity,plaza_quantity) VALUES($1,$2,$3,$4) ON CONFLICT(order_id,product_id) DO UPDATE SET final_quantity=excluded.final_quantity,plaza_quantity=excluded.plaza_quantity`,[d.orderId,product,finals.get(product)??0,base.get(product)??0]);
  const drafts=(await c.query<{id:string}>("SELECT m.id::text FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id WHERE x.order_id=$1 AND x.branch_id=$2 AND m.status='DRAFT' AND m.pos_registered_at IS NULL FOR UPDATE OF m",[d.orderId,branch])).rows;
  for(const draft of drafts){
   const old=(await c.query('SELECT * FROM exit_lines WHERE movement_id=$1',[draft.id])).rows;
   if(old.length){await c.query("INSERT INTO audit_events(user_id,branch_id,movement_id,action,previous_value,new_value) VALUES($1,$2,$3,'FULL_DRAFT_SUPERSEDED',$4::jsonb,$5::jsonb)",[u.id,branch,draft.id,JSON.stringify(old),JSON.stringify({orderId:d.orderId,revision})]);await c.query('DELETE FROM exit_lines WHERE movement_id=$1',[draft.id]);}
  }
  await c.query(`INSERT INTO audit_events(user_id,branch_id,action,previous_value,new_value) VALUES($1,$2,'FULL_FINAL_COUNT_SAVED',$3::jsonb,$4::jsonb)`,[u.id,branch,JSON.stringify(before),JSON.stringify({...d,lines:splitLines,revision,total,plaza,explicitBranchSplit:true})]);
  const saved=await readFinalCount(c,d.orderId);
  if(!saved||!saved.split_confirmed||saved.revision!==revision||saved.total!==total||saved.lines.reduce((n,l)=>n+l.final_quantity,0)!==total||saved.lines.some(l=>l.final_quantity!==(finals.get(l.product_id)??0)||l.plaza_quantity!==(desiredPlaza.get(l.product_id)??0)))throw Error('El conteo guardado no coincide con el capturado. No se aplicaron cambios.');
  if('closeFromContributions' in d){await shipFullInTransaction(c,u,{orderId:d.orderId});}
  return {revision,total:saved.total, ...('closeFromContributions' in d?{shipped:true}:{})};
 });
}
async function requireConfirmedSplitForRegistration(c:PoolClient,f:FinalCount){
 if(f.split_confirmed)return;
 const o=(await c.query<{shipped_at:string|null}>('SELECT shipped_at FROM full_orders WHERE id=$1',[f.order_id])).rows[0];
 if(!o?.shipped_at)throw Error('Confirma el reparto por sucursal antes de registrar el FULL.');
}
export async function finalRegistrationDetail(u:SessionUser,id:string,side:'origin'|'destination'){
 await requireSystemRegistration(u);return withTransaction(async c=>{const f=await readFinalCount(c,id);if(!f||f.stale)throw Error('Actualiza el conteo final: cambió la cantidad de Plaza.');await assertBranchAccess(u,f.branch_id);await requireConfirmedSplitForRegistration(c,f);const lines=finalAdjustment(f.lines,side);if(!lines.length)throw Error('No hay ajuste pendiente.');return {lines:lines.map(l=>({product_id:l.product_id,product:l.product,quantity:l.quantity})),revision:fingerprint(f.revision,f.lines)};});
}
export async function confirmFinalRegistration(u:SessionUser,id:string,side:'origin'|'destination',revision?:string){
 await requireSystemRegistration(u);return withTransaction(async c=>{
  await c.query('SELECT id FROM full_orders WHERE id=$1 FOR UPDATE',[id]);
  const f=await readFinalCount(c,id);if(!f||f.stale)throw Error('Actualiza el conteo final: cambió Plaza.');await assertBranchAccess(u,f.branch_id);await requireConfirmedSplitForRegistration(c,f);
  if(!revision||revision!==fingerprint(f.revision,f.lines))throw Error('El ajuste cambió. Vuelve a abrir el detalle.');
  const lines=finalAdjustment(f.lines,side);if(!lines.length)throw Error('Este ajuste ya no está pendiente.');
  for(const l of lines)await c.query('UPDATE full_final_count_lines SET registered_delta=final_quantity-plaza_quantity WHERE order_id=$1 AND product_id=$2',[id,l.product_id]);
  await c.query(`INSERT INTO audit_events(user_id,branch_id,action,previous_value,new_value) VALUES($1,$2,'FULL_ADJUSTMENT_REGISTERED',$3::jsonb,$4::jsonb)`,[u.id,f.branch_id,JSON.stringify(f),JSON.stringify({orderId:id,revision:f.revision,side,lines})]);
 });
}
