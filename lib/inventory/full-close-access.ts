import 'server-only';
import type {PoolClient} from '@neondatabase/serverless';
import type {SessionUser} from '@/lib/auth/types';
import {getAuthorizedBranchIds,hasModulePermission} from '@/lib/auth/authorization';

// Shared access only to Mercado Libre FULL orders, never to general branch movements.
export async function fullCloseAccess(c:PoolClient,u:SessionUser){
 if(!await hasModulePermission(u,'SALIDAS'))return null;
 const ids=await getAuthorizedBranchIds(u);
 const branches=(await c.query<{id:string;name:string}>("SELECT id::text,name FROM branches WHERE status::text='ACTIVE' AND name IN ('Treviño','Plaza del Audio') ORDER BY id")).rows;
 const actor=branches.find(b=>ids===null||ids.includes(b.id));
 return actor?{authorizedBranchId:actor.id,branchIds:branches.map(b=>b.id),trevinoId:branches.find(b=>b.name==='Treviño')?.id}:null;
}
export async function assertFullCloseAccess(c:PoolClient,u:SessionUser,orderId:string){
 const access=await fullCloseAccess(c,u);
 if(!access)throw Error('Sin permiso para cerrar FULL.');
 const scope=await c.query(`SELECT 1 FROM full_order_exits WHERE order_id=$1 AND branch_id=ANY($2::uuid[]) AND NOT EXISTS(SELECT 1 FROM full_order_exits other WHERE other.order_id=$1 AND NOT(other.branch_id=ANY($2::uuid[]))) LIMIT 1`,[orderId,access.branchIds]);
 if(!scope.rows.length)throw Error('Pedido FULL no disponible.');
 return access;
}
