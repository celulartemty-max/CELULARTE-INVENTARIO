import {registerCustomerSale} from './customer-sale';
import 'server-only';
import { z } from 'zod';
import { withTransaction } from '@/lib/db';
import { assertBranchAccess, getAuthorizedBranchIds } from '@/lib/auth/authorization';
import { requireSystemRegistration } from '@/lib/auth/special-permissions';
import type { SessionUser } from '@/lib/auth/types';
import { receivingAction } from './receiving';
import { registerPos } from './receptions';
import { registerExitPos } from './exits';
import { registerReturnPos } from './returns';
import { registerTransferPos } from './transfers';

export const registrationSchema = z.object({ id: z.string().uuid(), kind: z.enum(['REGISTERED_RECOUNT','FULL_ADJUSTMENT','RECEIVING_ORDER','RECEIVING','DESTINATION','RECEPTION','EXIT','RETURN_ML','RETURN_TIKTOK','RETURN_CUSTOMER','TRANSFER','CLIENT_SALE']), side: z.enum(['origin','destination']).nullable().default(null), revision:z.string().regex(/^[a-f0-9]{64}$/).optional() });
export type RegistrationKey = z.infer<typeof registrationSchema>;
export type RegistrationPending = RegistrationKey & { reference: string; branch_id: string; branch: string; created_at: string; correction: boolean; created_by_name?: string | null; exit_title?:string|null; exit_channel?:string|null; exit_pieces?:number|null };

// One row per registration responsibility. A transfer can legitimately have two
// pending sides, never two confirmations for the same side.
export const pendingSql = `WITH pending AS (
    SELECT r.id,'REGISTERED_RECOUNT'::text kind,s.side,('Reconteo caja '||b.carton_number||' · '||o.reference) reference,r.branch_id,r.completed_at created_at,true correction
    FROM receiving_registered_recounts r JOIN receiving_cartons b ON b.id=r.carton_id JOIN receiving_orders o ON o.id=b.order_id
    CROSS JOIN (VALUES ('destination'::text),('origin'::text)) s(side)
    WHERE r.completed_at IS NOT NULL AND r.registered_at IS NULL
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.adjustments) x WHERE
        CASE WHEN s.side='destination' THEN (x->>'delta')::int>0 ELSE (x->>'delta')::int<0 END)
      AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.action='RECEIVING_REGISTERED_RECOUNT_ADJUSTMENT_REGISTERED'
        AND a.new_value->>'recountId'=r.id::text AND a.new_value->>'side'=s.side)
    UNION ALL
    SELECT f.order_id id,'FULL_ADJUSTMENT'::text kind,s.side,'FULL #'||o.reference reference,f.branch_id,f.updated_at created_at,
      EXISTS(SELECT 1 FROM audit_events a WHERE a.action='FULL_ADJUSTMENT_REGISTERED' AND a.new_value->>'orderId'=f.order_id::text) correction
    FROM full_final_counts f JOIN full_orders o ON o.id=f.order_id
    CROSS JOIN (VALUES('origin'::text),('destination'::text)) s(side)
    WHERE EXISTS(SELECT 1 FROM full_final_count_lines l WHERE l.order_id=f.order_id AND
      CASE WHEN s.side='origin' THEN l.final_quantity-l.plaza_quantity-l.registered_delta ELSE l.registered_delta-l.final_quantity+l.plaza_quantity END>0)
    UNION ALL
    SELECT s.id,'RECEIVING'::text kind,NULL::text side,s.reference,s.branch_id,s.created_at,false correction
    FROM receiving_sessions s WHERE s.status='CLOSED' AND EXISTS(SELECT 1 FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.session_id=s.id AND NOT o.is_foreign AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.carton_id=b.id))
    UNION ALL
    SELECT o.id,'RECEIVING_ORDER',NULL::text,o.reference,o.branch_id,min(s.created_at),false
    FROM receiving_orders o JOIN receiving_cartons b ON b.order_id=o.id JOIN receiving_sessions s ON s.id=b.session_id
    WHERE NOT o.is_foreign AND o.voided_at IS NULL AND s.status IN ('DRAFT')
    AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.carton_id=b.id)
    GROUP BY o.id HAVING count(*) FILTER(WHERE b.counted_at IS NULL OR NOT EXISTS(SELECT 1 FROM receiving_items l WHERE l.carton_id=b.id) OR EXISTS(SELECT 1 FROM receiving_items l WHERE l.carton_id=b.id AND l.counted IS NULL))=0
    UNION ALL
    SELECT o.id,'DESTINATION',NULL::text,o.reference,o.destination_branch_id,min(a.received_at),bool_or(r.carton_id IS NOT NULL)
    FROM receiving_orders o JOIN receiving_cartons b ON b.order_id=o.id JOIN receiving_destination_arrivals a ON a.carton_id=b.id AND a.branch_id=o.destination_branch_id
    LEFT JOIN receiving_destination_registrations r ON r.carton_id=b.id
    WHERE o.voided_at IS NULL AND (r.carton_id IS NULL OR r.counted_at IS DISTINCT FROM b.counted_at)
    GROUP BY o.id HAVING count(*) FILTER(WHERE b.counted_at IS NULL)=0
    UNION ALL
    SELECT m.id,m.movement_type::text,NULL::text,m.folio,m.branch_id,COALESCE(m.closed_at,m.created_at),m.status::text='POS_CORRECTION_PENDING'
    FROM inventory_movements m WHERE m.movement_type::text IN ('RECEPTION','EXIT','RETURN_ML','RETURN_TIKTOK','RETURN_CUSTOMER')
      AND ((m.status::text IN ('CLOSED','PENDING_POS') AND m.pos_registered_at IS NULL) OR m.status::text='POS_CORRECTION_PENDING')
    UNION ALL
    SELECT m.id,'TRANSFER','origin',m.folio,t.origin_branch_id,COALESCE(t.sent_at,m.created_at),false
    FROM transfers t JOIN inventory_movements m ON m.id=t.movement_id WHERE NOT t.customer_sale AND t.status::text='PENDING_POS' AND t.origin_pos_registered_at IS NULL
    UNION ALL
    SELECT m.id,'TRANSFER','destination',m.folio,t.destination_branch_id,COALESCE(t.received_at,m.created_at),false
    FROM transfers t JOIN inventory_movements m ON m.id=t.movement_id JOIN branches b ON b.id=t.destination_branch_id
    WHERE NOT t.customer_sale AND t.status::text='PENDING_POS' AND t.destination_pos_registered_at IS NULL AND b.name IN ('Treviño','Plaza del Audio')
    UNION ALL
    SELECT m.id,'CLIENT_SALE','origin',m.folio,t.origin_branch_id,t.paid_at,false
    FROM transfers t JOIN inventory_movements m ON m.id=t.movement_id
    WHERE t.customer_sale AND t.paid_at IS NOT NULL AND t.sent_at IS NOT NULL AND t.origin_pos_registered_at IS NULL AND t.status::text IN ('WAITING_RECEIPT','PENDING_POS')
) SELECT p.id::text,p.kind,p.side,p.reference,p.branch_id::text,b.name branch,p.created_at::text,p.correction,creator.name created_by_name, CASE WHEN p.kind='EXIT' THEN COALESCE(fo.title,NULLIF(e.reason,''),el.names) WHEN p.kind='FULL_ADJUSTMENT' THEN fa.title END exit_title, CASE WHEN p.kind='FULL_ADJUSTMENT' THEN 'Mercado Libre FULL' WHEN p.kind='EXIT' THEN CASE e.channel::text WHEN 'TIKTOK' THEN 'TikTok Shop' WHEN 'MERCADO_LIBRE' THEN CASE WHEN e.exit_type::text='FULL' THEN 'Mercado Libre FULL' ELSE 'Mercado Libre' END WHEN 'OTHER' THEN 'Otra salida' END END exit_channel, CASE WHEN p.kind='EXIT' THEN el.pieces WHEN p.kind='FULL_ADJUSTMENT' THEN fl.pieces END exit_pieces
  FROM pending p JOIN branches b ON b.id=p.branch_id
  LEFT JOIN inventory_movements source_m ON source_m.id=p.id AND p.kind NOT IN ('RECEIVING','DESTINATION','RECEIVING_ORDER')
  LEFT JOIN receiving_sessions source_s ON source_s.id=p.id AND p.kind='RECEIVING'
  LEFT JOIN receiving_orders source_o ON source_o.id=p.id AND (p.kind='DESTINATION' OR p.kind='RECEIVING_ORDER')
  LEFT JOIN full_final_counts source_f ON source_f.order_id=p.id AND p.kind='FULL_ADJUSTMENT'
  LEFT JOIN exits e ON e.movement_id=p.id AND p.kind='EXIT'
  LEFT JOIN full_order_exits fx ON fx.movement_id=e.movement_id
  LEFT JOIN full_orders fo ON fo.id=fx.order_id
  LEFT JOIN full_orders fa ON fa.id=p.id AND p.kind='FULL_ADJUSTMENT'
  LEFT JOIN LATERAL (SELECT string_agg(DISTINCT pr.name, ' · ' ORDER BY pr.name) names, sum(l.quantity)::int pieces FROM exit_lines l JOIN products pr ON pr.id=l.product_id WHERE l.movement_id=e.movement_id) el ON true
  LEFT JOIN LATERAL (SELECT sum(abs(l.final_quantity-l.plaza_quantity-l.registered_delta))::int pieces FROM full_final_count_lines l WHERE l.order_id=fa.id AND CASE WHEN p.side='origin' THEN l.final_quantity-l.plaza_quantity-l.registered_delta>0 ELSE l.final_quantity-l.plaza_quantity-l.registered_delta<0 END) fl ON true
  LEFT JOIN users creator ON creator.id=COALESCE(source_f.created_by,COALESCE(source_m.created_by,source_s.created_by,source_o.created_by))
  WHERE ($1::uuid[] IS NULL OR p.branch_id=ANY($1::uuid[])) ORDER BY p.created_at,p.id,p.side LIMIT 500`;

export async function registrationPending(user: SessionUser): Promise<RegistrationPending[]> {
    await requireSystemRegistration(user);
    const branches = await getAuthorizedBranchIds(user);
    return withTransaction(async c => (await c.query(pendingSql, [branches])).rows);
}
export async function registrationHistory(user: SessionUser) {
    await requireSystemRegistration(user);
    const branches = await getAuthorizedBranchIds(user);
    return withTransaction(async c => (await c.query(`SELECT a.id::text,a.action,a.created_at::text,u.name actor,b.name branch,
        COALESCE(m.folio,s.reference,o.reference,'FULL #'||f.reference,'Registro') reference
        FROM audit_events a JOIN users u ON u.id=a.user_id LEFT JOIN branches b ON b.id=a.branch_id
        LEFT JOIN inventory_movements m ON m.id=a.movement_id
        LEFT JOIN receiving_sessions s ON s.id=CASE WHEN a.action='RECEIVING_POS_REGISTERED' THEN (a.new_value->>'sessionId')::uuid END
        LEFT JOIN receiving_orders o ON o.id=CASE WHEN a.action IN ('RECEIVING_DESTINATION_POS_REGISTERED','RECEIVING_ORDER_POS_REGISTERED') THEN (a.new_value->>'orderId')::uuid END
        LEFT JOIN full_orders f ON f.id=CASE WHEN a.action='FULL_ADJUSTMENT_REGISTERED' THEN (a.new_value->>'orderId')::uuid END
        WHERE a.action=ANY($2::text[]) AND ($1::uuid[] IS NULL OR a.branch_id=ANY($1::uuid[]))
        ORDER BY a.created_at DESC,a.id DESC LIMIT 100`, [branches, ['RECEIVING_REGISTERED_RECOUNT_ADJUSTMENT_REGISTERED','FULL_ADJUSTMENT_REGISTERED','RECEIVING_ORDER_POS_REGISTERED','RECEIVING_POS_REGISTERED','RECEIVING_DESTINATION_POS_REGISTERED','POS_REGISTERED','POS_CORRECTION_REGISTERED','EXIT_POS_REGISTERED','EXIT_POS_CORRECTION_REGISTERED','RETURN_POS_REGISTERED','RETURN_POS_CORRECTION_REGISTERED','TRANSFER_ORIGIN_POS','TRANSFER_DESTINATION_POS','CUSTOMER_SALE_REGISTERED']])).rows);
}
export async function registrationDetail(user: SessionUser, raw: unknown) {
    await requireSystemRegistration(user);
    const key = registrationSchema.parse(raw);
    // Reuse the scoped queue: only finished, unregistered responsibilities are
    // accessible. A receipt may stay open while an individual order is ready.
    const row = (await registrationPending(user)).find(p => p.id === key.id && p.kind === key.kind && p.side === key.side);
    if (!row) throw new Error('El registro ya no está pendiente o no tienes acceso a esa sucursal.');
    await assertBranchAccess(user, row.branch_id);
    if(key.kind==='REGISTERED_RECOUNT'){
        const lines=await withTransaction(async c=>(await c.query(`SELECT COALESCE(p.name,o.product_label) product,b.carton_number box,x.model,x.color,x."previousQuantity" previous_quantity,abs(x.delta) quantity,x.delta FROM receiving_registered_recounts r JOIN receiving_cartons b ON b.id=r.carton_id JOIN receiving_orders o ON o.id=b.order_id LEFT JOIN products p ON p.id=o.product_id CROSS JOIN LATERAL jsonb_to_recordset(r.adjustments) AS x(id text,model text,color text,"previousQuantity" integer,"newQuantity" integer,delta integer) WHERE r.id=$1 AND r.completed_at IS NOT NULL AND r.registered_at IS NULL`,[key.id])).rows);
        if(!key.side)throw Error('Selecciona entrada o salida.');
        return {row,lines:lines.filter(line=>key.side==='destination'?Number(line.delta)>0:Number(line.delta)<0)};
    }
    if(key.kind==='FULL_ADJUSTMENT'){
        if(!key.side)throw Error('Selecciona entrada o salida.');
        return {row,...await (await import('./full-final-count')).finalRegistrationDetail(user,key.id,key.side)};
    }
    const lines = await withTransaction(async c => {
        if(key.kind==='RECEIVING_ORDER')return (await c.query((await import('./receiving-origin-registration')).originOrderLinesSql,[key.id])).rows;
        if (key.kind === 'DESTINATION') return (await c.query(`SELECT COALESCE(l.product_id,o.product_id) product_id,b.id carton_id,COALESCE(p.name,NULLIF(l.product_label,''),o.product_label) product,b.carton_number box,l.model,l.color,l.counted quantity FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id JOIN receiving_destination_arrivals a ON a.carton_id=b.id AND a.branch_id=o.destination_branch_id LEFT JOIN receiving_destination_registrations r ON r.carton_id=b.id JOIN receiving_items l ON l.carton_id=b.id LEFT JOIN products p ON p.id=COALESCE(l.product_id,o.product_id) WHERE o.id=$1 AND (r.carton_id IS NULL OR r.counted_at IS DISTINCT FROM b.counted_at) ORDER BY b.carton_number,l.model,l.color`,[key.id])).rows;
        if (key.kind === 'RECEIVING') return (await c.query(`SELECT COALESCE(l.product_id,o.product_id) product_id,b.id carton_id,COALESCE(p.name,NULLIF(l.product_label,''),o.product_label) product,b.carton_number box,l.model,l.color,l.counted quantity FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id JOIN receiving_items l ON l.carton_id=b.id LEFT JOIN products p ON p.id=COALESCE(l.product_id,o.product_id) WHERE b.session_id=$1 AND NOT o.is_foreign AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.carton_id=b.id) ORDER BY p.name,b.carton_number,l.model,l.color`, [key.id])).rows;
        if (key.kind === 'RECEPTION') return (await c.query(`SELECT l.product_id,b.id carton_id,p.name product,b.box_number::text box,l.model_reference model,c.name color,l.quantity FROM reception_box_lines l JOIN reception_boxes b ON b.id=l.box_id JOIN receptions r ON r.id=b.reception_id JOIN products p ON p.id=l.product_id LEFT JOIN product_colors c ON c.id=l.color_id WHERE r.movement_id=$1 ORDER BY b.box_number,l.model_reference,c.name`, [key.id])).rows;
        if (key.kind === 'EXIT') return (await c.query('SELECT p.name product,l.quantity FROM exit_lines l JOIN products p ON p.id=l.product_id WHERE l.movement_id=$1 ORDER BY p.name,l.id', [key.id])).rows;
        if (key.kind === 'TRANSFER'||key.kind==='CLIENT_SALE') return (await c.query(`SELECT p.name product,CASE WHEN $2='destination' THEN l.received_quantity ELSE l.sent_quantity END quantity FROM transfer_lines l JOIN transfers t ON t.id=l.transfer_id JOIN products p ON p.id=l.product_id WHERE t.movement_id=$1 ORDER BY p.name,l.id`, [key.id,key.side])).rows;
        return (await c.query('SELECT p.name product,l.model_reference model,c.name color,l.quantity,l.condition::text condition FROM return_lines l JOIN products p ON p.id=l.product_id LEFT JOIN product_colors c ON c.id=l.color_id WHERE l.movement_id=$1 ORDER BY p.name,l.model_reference,c.name', [key.id])).rows;
    });
    return { row, lines, ...(key.kind==='RECEIVING_ORDER'?{revision:(await import('./receiving-origin-registration')).originRevision(lines)}:{}) };
}
export async function confirmRegistration(user: SessionUser, raw: unknown) {
    await requireSystemRegistration(user);
    const key = registrationSchema.parse(raw);
    const { row } = await registrationDetail(user, key);
    await assertBranchAccess(user, row.branch_id);
    if(key.kind==='REGISTERED_RECOUNT')return withTransaction(async c=>{
        if(!key.side)throw Error('Selecciona entrada o salida.');
        const r=(await c.query('SELECT id,branch_id,carton_id,adjustments FROM receiving_registered_recounts WHERE id=$1 AND completed_at IS NOT NULL AND registered_at IS NULL FOR UPDATE',[key.id])).rows[0];
        if(!r)throw Error('Este ajuste ya fue registrado.');
        await assertBranchAccess(user,r.branch_id);
        const sign=key.side==='destination'?1:-1;
        const lines=(r.adjustments as Array<{delta:number}>).filter(x=>Number(x.delta)*sign>0);
        if(!lines.length)throw Error('No hay diferencias de este tipo para registrar.');
        const already=(await c.query("SELECT 1 FROM audit_events WHERE action='RECEIVING_REGISTERED_RECOUNT_ADJUSTMENT_REGISTERED' AND new_value->>'recountId'=$1 AND new_value->>'side'=$2 LIMIT 1",[key.id,key.side])).rowCount;
        if(already)throw Error('Esta entrada o salida ya fue confirmada.');
        await c.query('INSERT INTO audit_events(user_id,branch_id,action,new_value) VALUES($1,$2,$3,$4::jsonb)',[user.id,r.branch_id,'RECEIVING_REGISTERED_RECOUNT_ADJUSTMENT_REGISTERED',JSON.stringify({recountId:r.id,cartonId:r.carton_id,side:key.side,adjustments:lines})]);
        const opposite=key.side==='destination'?'origin':'destination';
        const otherLines=(r.adjustments as Array<{delta:number}>).some(x=>Number(x.delta)*(opposite==='destination'?1:-1)>0);
        const otherDone=!otherLines||(await c.query("SELECT 1 FROM audit_events WHERE action='RECEIVING_REGISTERED_RECOUNT_ADJUSTMENT_REGISTERED' AND new_value->>'recountId'=$1 AND new_value->>'side'=$2 LIMIT 1",[key.id,opposite])).rowCount!>0;
        if(otherDone)await c.query('UPDATE receiving_registered_recounts SET registered_by=$2,registered_at=now() WHERE id=$1 AND registered_at IS NULL',[key.id,user.id]);
        return {ok:true};
    });
    if(key.kind==='FULL_ADJUSTMENT'){
        if(!key.side)throw Error('Selecciona entrada o salida.');
        return (await import('./full-final-count')).confirmFinalRegistration(user,key.id,key.side,key.revision);
    }
    if(key.kind==='RECEIVING_ORDER')return (await import('./receiving-origin-registration')).confirmOriginOrder(user,key.id,key.revision);
    if(key.kind==='CLIENT_SALE'){await registerCustomerSale(user,key.id);return;}
    // Existing methods perform their own locked status, version and branch checks.
    if (key.kind === 'RECEIVING') return receivingAction(user, { action:'pos',sessionId:key.id });
    if (key.kind === 'DESTINATION') return withTransaction(async c => {
        const order=(await c.query('SELECT id,destination_branch_id FROM receiving_orders WHERE id=$1 AND voided_at IS NULL FOR UPDATE',[key.id])).rows[0];
        if(!order?.destination_branch_id)throw new Error('Pedido no disponible.');
        await requireSystemRegistration(user);
        await assertBranchAccess(user,order.destination_branch_id);
        const boxes=(await c.query(`SELECT b.id,b.counted_at,r.counted_at registered_counted_at FROM receiving_cartons b JOIN receiving_destination_arrivals a ON a.carton_id=b.id AND a.branch_id=$2 LEFT JOIN receiving_destination_registrations r ON r.carton_id=b.id WHERE b.order_id=$1 AND (r.carton_id IS NULL OR r.counted_at IS DISTINCT FROM b.counted_at) ORDER BY b.id FOR UPDATE OF b`,[key.id,order.destination_branch_id])).rows;
        if(!boxes.length||boxes.some(b=>!b.counted_at))throw new Error('El pedido cambió o tiene conteos pendientes. Actualiza antes de confirmar.');
        await c.query(`INSERT INTO receiving_destination_registrations(carton_id,order_id,branch_id,counted_at,registered_by) SELECT b.id,b.order_id,$3,b.counted_at,$4 FROM receiving_cartons b WHERE b.order_id=$1 AND b.id=ANY($2::uuid[]) ON CONFLICT(carton_id) DO UPDATE SET counted_at=excluded.counted_at,registered_by=excluded.registered_by,registered_at=now()`,[key.id,boxes.map(b=>b.id),order.destination_branch_id,user.id]);
        await c.query(`INSERT INTO audit_events(user_id,branch_id,action,previous_value,new_value) VALUES($1,$2,'RECEIVING_DESTINATION_POS_REGISTERED',$3::jsonb,$4::jsonb)`,[user.id,order.destination_branch_id,JSON.stringify(boxes),JSON.stringify({orderId:key.id,cartonIds:boxes.map(b=>b.id)})]);
        return {ok:true};
    });
    if (key.kind === 'RECEPTION') return registerPos(user,key.id);
    if (key.kind === 'EXIT') return registerExitPos(user,key.id);
    if (key.kind === 'TRANSFER') {
        if (!key.side) throw new Error('Selecciona origen o destino.');
        return registerTransferPos(user,key.id,key.side);
    }
    return registerReturnPos(user,key.id);
}
