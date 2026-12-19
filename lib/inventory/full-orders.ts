import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withTransaction } from '@/lib/db';
import {fullCloseAccess} from './full-close-access';
import { getAuthorizedBranchIds, hasModulePermission } from '@/lib/auth/authorization';
import type { SessionUser } from '@/lib/auth/types';

export const fullOrderSchema = z.object({
 reference:z.string().min(1).max(80).regex(/^[0-9]+$/, 'El número de pedido debe contener únicamente números.'), title:z.string().trim().min(1).max(160),
 expectedPieces:z.number().int().min(1).max(10000000).nullable(),
 branchIds:z.array(z.string().uuid()).min(1).max(2).refine(ids=>new Set(ids).size===ids.length).optional(),
}).strict();
export type FullExit = { id:string; order_id:string; reference:string; title:string; expected_pieces:number|null; final_total?:number|null; final_pending?:boolean; created_at:string; branch_id:string; branch:string; movement_id:string; folio:string; status:string; pieces:number; pos_registered_at:string|null; registered_by:string|null; shipped_at:string|null; shipped_by_name:string|null; waived_at:string|null };
export async function requireFullAccess(user:SessionUser) {
 if(!await hasModulePermission(user,'SALIDAS'))throw Error('Sin permiso de Salidas.');
}
export async function createFullOrder(user:SessionUser,raw:unknown) {
 await requireFullAccess(user);
 const body=fullOrderSchema.parse(raw);
 return withTransaction(async c=>{
  const branches=body.branchIds?await c.query(`SELECT id::text FROM branches WHERE id=ANY($1::uuid[]) AND status::text='ACTIVE' AND name IN ('Treviño','Plaza del Audio') ORDER BY id FOR SHARE`,[body.branchIds]):await c.query(`SELECT id::text FROM branches WHERE status::text='ACTIVE' AND name IN ('Treviño','Plaza del Audio') ORDER BY id FOR SHARE`);
  if(branches.rows.length!==(body.branchIds?.length??2))throw Error('Selecciona únicamente Plaza del Audio o Treviño activas.');
  const existing=await c.query(`SELECT id FROM full_orders WHERE ltrim(btrim(reference), '#')=$1`,[body.reference]);
  if(existing.rows.length)throw Error('Ya existe un pedido con ese número de Mercado Libre.');
  const order=await c.query<{id:string}>(`INSERT INTO full_orders(reference,title,expected_pieces,created_by) VALUES($1,$2,$3,$4) RETURNING id::text`,[body.reference,body.title,body.expectedPieces,user.id]);
  const id=order.rows[0].id;
  for(const branch of branches.rows){
   const folio=`SAL-${Date.now()}-${randomUUID().slice(0,8).toUpperCase()}`;
   const movement=await c.query<{id:string}>(`INSERT INTO inventory_movements(folio,movement_type,branch_id,created_by) VALUES($1,'EXIT',$2,$3) RETURNING id::text`,[folio,branch.id,user.id]);
   await c.query(`INSERT INTO exits(movement_id,channel,exit_type) VALUES($1,'MERCADO_LIBRE','FULL')`,[movement.rows[0].id]);
   await c.query('INSERT INTO full_order_exits(order_id,branch_id,movement_id) VALUES($1,$2,$3)',[id,branch.id,movement.rows[0].id]);
   await c.query(`INSERT INTO audit_events(user_id,branch_id,movement_id,action,new_value) VALUES($1,$2,$3,'FULL_ORDER_EXIT_CREATED',$4::jsonb)`,[user.id,branch.id,movement.rows[0].id,JSON.stringify({orderId:id,reference:body.reference,title:body.title,expectedPieces:body.expectedPieces})]);
  }
  return id;
 });
}
export async function fullOrderRows(user:SessionUser,id?:string,page=0,history:boolean|null=false,search='',all=false):Promise<FullExit[]> {
 await requireFullAccess(user);
 if(id)z.string().uuid().parse(id);
 z.number().int().min(0).max(100000).parse(page);
 const query=z.string().trim().max(160).parse(search).replace(/^FULL\s*#?\s*/i,'').replace(/^#/,'');
 const ownIds=await getAuthorizedBranchIds(user);
 if(ownIds?.length===0)return [];
 return withTransaction(async c=>{const access=await fullCloseAccess(c,user);const ids=ownIds===null?null:access?.branchIds??ownIds;return (await c.query<FullExit>(`SELECT o.id::text,o.id::text order_id,o.reference,o.title,o.expected_pieces,o.created_at::text,
 (SELECT total FROM full_final_counts WHERE order_id=o.id) final_total,EXISTS(SELECT 1 FROM full_final_count_lines WHERE order_id=o.id AND final_quantity-plaza_quantity<>registered_delta) final_pending,
 x.branch_id::text,b.name branch,m.id::text movement_id,m.folio,m.status::text,m.pos_registered_at::text,u.name registered_by,o.shipped_at::text,sender.name shipped_by_name,x.waived_at::text,
 COALESCE((SELECT sum(l.quantity) FROM exit_lines l WHERE l.movement_id=m.id),0)::int pieces
 FROM full_orders o JOIN full_order_exits x ON x.order_id=o.id JOIN inventory_movements m ON m.id=x.movement_id AND m.branch_id=x.branch_id
 JOIN branches b ON b.id=x.branch_id LEFT JOIN users u ON u.id=m.pos_registered_by LEFT JOIN users sender ON sender.id=o.shipped_by
 WHERE ($1::uuid[] IS NULL OR x.branch_id=ANY($1::uuid[])) AND ($2::uuid IS NULL OR o.id=$2)
 AND o.id IN (SELECT f.id FROM full_orders f WHERE ($2::uuid IS NULL OR f.id=$2) AND ($2::uuid IS NOT NULL OR $4::boolean IS NULL OR (f.shipped_at IS NOT NULL)=$4) AND ($5::text='' OR strpos(lower(f.reference),lower($5))>0 OR strpos(lower(f.title),lower($5))>0) AND EXISTS(SELECT 1 FROM full_order_exits e JOIN inventory_movements pending ON pending.id=e.movement_id AND pending.branch_id=e.branch_id WHERE e.order_id=f.id AND ($1::uuid[] IS NULL OR e.branch_id=ANY($1::uuid[]))) ORDER BY f.created_at DESC,f.id DESC LIMIT CASE WHEN $6::boolean THEN NULL ELSE 50 END OFFSET $3)
 ORDER BY o.created_at DESC,o.id,b.name`,[ids,id??null,id||all?0:page*50,history,query,all])).rows;});
}
export async function fullOrderProducts(user:SessionUser,id:string) {
 const rows=await fullOrderRows(user,id);
 if(!rows.length)return [];
 return withTransaction(async c=>(await c.query<{product:string;branch:string;quantity:number}>(`SELECT p.name product,b.name branch,sum(l.quantity)::int quantity FROM exit_lines l JOIN products p ON p.id=l.product_id JOIN inventory_movements m ON m.id=l.movement_id JOIN branches b ON b.id=m.branch_id WHERE m.id=ANY($1::uuid[]) AND m.status::text<>'CANCELLED' GROUP BY p.id,p.name,b.id,b.name ORDER BY p.name,b.name`,[rows.map(r=>r.movement_id)])).rows);
}
export function fullOrderStatus(rows:FullExit[]) {
 if(!rows.length)return 'Pendiente';
 if(rows[0].shipped_at)return 'Enviado';
 if(rows[0].final_total!=null)return rows[0].final_pending?'Pendiente de registro':'Conteo final guardado';
 if(rows.every(r=>r.waived_at))return 'Sin aportación';
 rows=rows.filter(r=>!r.waived_at);
 if(rows.some(r=>r.status==='CANCELLED'))return 'Revisar salida cancelada';
 if(rows.every(r=>['POS_REGISTERED','POS_RECONCILED'].includes(r.status)))return 'Registrado';
 if(rows.some(r=>['CLOSED','PENDING_POS','POS_CORRECTION_PENDING'].includes(r.status)))return 'Pendiente de registro';
 return rows.some(r=>r.pieces>0)?'En preparación':'Pendiente';
}

export async function deletePendingFull(user:SessionUser,raw:unknown){
 await requireFullAccess(user);if(user.role!=='MASTER')throw Error('Solo Máster puede eliminar pedidos.');
 const {orderId}=z.object({orderId:z.string().uuid()}).strict().parse(raw);
 return withTransaction(async c=>{
  const o=(await c.query('SELECT * FROM full_orders WHERE id=$1 FOR UPDATE',[orderId])).rows[0];
  if(!o||o.shipped_at)throw Error('Pedido no disponible o ya enviado.');
  const parts=(await c.query('SELECT m.* FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id WHERE x.order_id=$1 ORDER BY m.id FOR UPDATE OF m,x',[orderId])).rows;
  if(!parts.length)throw Error('Pedido sin salidas.');
  const ids=parts.map(p=>p.id);
  if(parts.some(p=>p.pos_registered_at||!['DRAFT','CLOSED','PENDING_POS','CANCELLED'].includes(p.status)))throw Error('Hay movimientos registrados o en corrección.');
  const blocked=(await c.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM pos_registration_events WHERE movement_id=ANY($2::uuid[])) OR EXISTS(SELECT 1 FROM full_exit_reviews WHERE order_id=$1) OR EXISTS(SELECT 1 FROM full_final_count_lines WHERE order_id=$1 AND registered_delta<>0) OR EXISTS(SELECT 1 FROM audit_events WHERE action='FULL_ADJUSTMENT_REGISTERED' AND new_value->>'orderId'=$1::text)`,[orderId,ids])).rows;
  if(blocked.length)throw Error('Hay registros o revisiones de inventario asociados. No se puede eliminar.');
  const final=(await c.query('SELECT * FROM full_final_counts WHERE order_id=$1',[orderId])).rows;
  const lines=(await c.query('SELECT * FROM full_final_count_lines WHERE order_id=$1',[orderId])).rows;
  await c.query("INSERT INTO audit_events(user_id,action,previous_value,new_value) VALUES($1,'FULL_ORDER_DELETED',$2::jsonb,$3::jsonb)",[user.id,JSON.stringify({order:o,parts,final,lines}),JSON.stringify({orderId})]);
  await c.query("UPDATE inventory_movements SET status='CANCELLED',updated_at=now() WHERE id=ANY($1::uuid[])",[ids]);
  await c.query('DELETE FROM full_final_count_lines WHERE order_id=$1',[orderId]);
  await c.query('DELETE FROM full_final_counts WHERE order_id=$1',[orderId]);
  await c.query('DELETE FROM full_order_exits WHERE order_id=$1',[orderId]);
  await c.query('DELETE FROM full_orders WHERE id=$1',[orderId]);
  return {ok:true};
 });
}
