import 'server-only';
const emptyReceiptSql=`s.status='DRAFT'
 AND NOT EXISTS(SELECT 1 FROM receiving_cartons b WHERE b.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_foreign_cartons f WHERE f.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_documents d WHERE d.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_destination_arrivals a WHERE a.origin_session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM audit_events e WHERE e.action IN ('RECEIVING_BATCH_CREATED','RECEIVING_ORDER_REMOVED') AND e.new_value->>'sessionId'=s.id::text)`;
import { requireSystemRegistration } from '@/lib/auth/special-permissions';
import { sql, withTransaction } from '@/lib/db';
import { assertBranchAccess, getAuthorizedBranchIds, hasModulePermission } from '@/lib/auth/authorization';
import type { SessionUser } from '@/lib/auth/types';
import { arrivalSchema, countSchema, isReviewer, packingSchema, foreignCartonSchema, batchSchema, parseCartonNumbers,canCountReceivingMark } from './receiving-validation';
import { z } from 'zod';
import { shippingMarkSchema, destinationName } from './shipping-marks';
import { resetPacking } from './packing-reset';
import { savePackingColorOrder, appendPackingColor } from './packing-column-order';
import { removeReceivingOrder } from './receiving-order-removal';
export async function receivingAccess(u: SessionUser, review = false) {
    if (!await hasModulePermission(u, 'ENTRADAS') || (review && !isReviewer(u.role)))
        throw new Error('Sin permiso para esta acción.');
}
async function audit(c: Parameters<Parameters<typeof withTransaction>[0]>[0], u: SessionUser, branch: string, action: string, value: unknown) {
    await c.query('INSERT INTO audit_events(user_id,branch_id,action,new_value) VALUES($1,$2,$3,$4::jsonb)', [u.id, branch, action, JSON.stringify(value)]);
}
export async function receivingAction(u: SessionUser, b: Record<string, unknown>) {
    if (b.action === 'pos') await requireSystemRegistration(u);
    else await receivingAccess(u);
    const id = z.string().uuid();
    if (b.action === 'create') {
        const x = z.object({ branchId: id, reference: z.string().trim().min(1).max(160), date: z.string().date(), total: z.number().int().min(1).max(1000), cost: z.number().min(0).max(999999999).nullable(), currency: z.enum(['MXN', 'USD', 'CNY']), notes: z.string().max(2000) }).parse(b);
        const carrier = z.string().trim().max(160).parse(b.carrier ?? ''), tracking = z.string().trim().max(160).parse(b.tracking ?? '');
        // ENTRADAS was checked above. Opening a receipt is intake, not approval.
        // Keep the reviewer gate on packing, corrections, cancellation and close.
        await assertBranchAccess(u, x.branchId);
        return withTransaction(async (c) => {
            const branch = await c.query("SELECT 1 FROM branches WHERE id=$1 AND status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')", [x.branchId]);
            if (!branch.rowCount)
                throw new Error('Sucursal no válida.');
            const r = await c.query('INSERT INTO receiving_sessions(branch_id,reference,arrival_date,total_boxes,cost,currency,notes,created_by,carrier,tracking) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id', [x.branchId, x.reference, x.date, x.total, u.role === 'MASTER' ? x.cost : null, x.currency, x.notes, u.id, carrier, tracking]);
            await audit(c, u, x.branchId, 'RECEIVING_CREATED', { id: r.rows[0].id });
            return { id: r.rows[0].id };
        });
    }
    const sessionId = id.parse(b.sessionId);
    return withTransaction(async (c) => {
        const r = await c.query('SELECT * FROM receiving_sessions WHERE id=$1 FOR UPDATE', [sessionId]);
        const s = r.rows[0];
        if (!s)
            throw new Error('Recepción no encontrada.');
        // Counting is shared across receiving teams; approvals and POS retain scope.
        if(!['count','saveCount','addItem','smartCount','saveRegisteredRecount','finishRegisteredRecount'].includes(String(b.action)))await assertBranchAccess(u, s.branch_id);
        if(b.action==='freight'){
            if(u.role!=='MASTER')throw new Error('Solo Máster puede editar el monto del flete.');
            const value=z.object({cost:z.number().finite().min(0).max(999999999).refine(n=>Math.abs(n*100-Math.round(n*100))<0.00001,'Usa máximo dos decimales.'),currency:z.enum(['MXN','USD','CNY'])}).parse(b);
            await c.query('UPDATE receiving_sessions SET cost=$2,currency=$3 WHERE id=$1',[sessionId,value.cost,value.currency]);
            await audit(c,u,s.branch_id,'RECEIVING_FREIGHT_UPDATED',{sessionId,previous:{cost:s.cost,currency:s.currency},...value});
            return {ok:true};
        }
        if(b.action==='deleteEmptyReceipt'){
            if(u.role!=='MASTER')throw new Error('Solo el máster puede borrar recepciones.');
            if(b.confirm!==true)throw new Error('Confirma que deseas borrar esta recepción vacía.');
            const removed=await c.query(`DELETE FROM receiving_sessions s WHERE s.id=$1 AND ${emptyReceiptSql} RETURNING s.id`,[sessionId]);
            if(!removed.rowCount)throw new Error('Solo se puede borrar una recepción vacía, sin pedidos, cajas, documentos ni registros previos.');
            await audit(c,u,s.branch_id,'RECEIVING_EMPTY_RECEIPT_DELETED',{sessionId,previous:s,reason:'Recepción vacía creada por error'});
            return {ok:true};
        }
        if(b.action==='changeBoxProduct'){
            const {changeBoxProduct}=await import('./box-product-change');
            return changeBoxProduct(c,u,s,b);
        }
        if(b.action==='editReceipt'){
            const {editReceipt}=await import('./receipt-edit');
            return editReceipt(c,u,s,b);
        }
        if (b.action === 'pos') {
            await requireSystemRegistration(u);
            if (s.status !== 'CLOSED')
                throw new Error('Primero termina el conteo.');
            const remaining=(await c.query(`SELECT b.id FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.session_id=$1 AND NOT o.is_foreign AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.carton_id=b.id) ORDER BY b.id FOR UPDATE OF b`,[sessionId])).rows;
            await (await import('./receiving-origin-registration')).recordOriginCartons(c,u,remaining.map(b=>b.id));
            await c.query("UPDATE receiving_sessions SET status='POS_REGISTERED' WHERE id=$1", [sessionId]);
            await audit(c, u, s.branch_id, 'RECEIVING_POS_REGISTERED', { sessionId });
            return { ok: true };
        }
        if(['authorizeRegisteredRecount','saveRegisteredRecount','finishRegisteredRecount'].includes(String(b.action))){
            return (await import('./registered-recount')).registeredRecountAction(c,u,s,b);
        }
        if (s.status !== 'DRAFT')
            throw new Error('La recepción ya está cerrada.');
        if(['count','saveCount','addItem','reopenBox','smartCount'].includes(String(b.action))){
            const scope=(await c.query(`SELECT o.marking,o.destination_branch_id::text destination_id,(SELECT name FROM branches WHERE id=$3::uuid AND status='ACTIVE') count_branch,
                EXISTS(SELECT 1 FROM receiving_count_requests r WHERE r.order_id=o.id AND r.user_id=$4::uuid AND r.status='APPROVED') count_granted
                FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id
                WHERE b.id=$1 AND b.session_id=$2 AND o.voided_at IS NULL FOR UPDATE OF o`,[id.parse(b.boxId),sessionId,u.primaryBranchId??null,u.id])).rows[0];
            if(!scope||(u.role!=='MASTER'&&(!scope.destination_id||scope.destination_id!==u.primaryBranchId)))throw new Error('Solo la sucursal destino puede contar esta caja.');
        }
        if(b.action==='setOrderTitle'){
            if(u.role!=='MASTER')throw new Error('Solo el máster puede editar el título.');
            const orderId=id.parse(b.orderId),title=z.string().trim().max(80).parse(b.title??'');
            const order=(await c.query('SELECT o.id,o.display_title FROM receiving_orders o WHERE o.id=$1 AND o.branch_id=$2 AND o.voided_at IS NULL AND EXISTS(SELECT 1 FROM receiving_cartons b WHERE b.order_id=o.id AND b.session_id=$3) FOR UPDATE',[orderId,s.branch_id,sessionId])).rows[0];
            if(!order)throw new Error('Pedido no disponible en esta recepción.');
            await c.query('UPDATE receiving_orders SET display_title=$1 WHERE id=$2',[title,orderId]);
            await audit(c,u,s.branch_id,'RECEIVING_ORDER_TITLE_EDITED',{orderId,previous:order.display_title,title});
            return {ok:true};
        }
        if(b.action==='removeOrderPreview'||b.action==='removeOrder') {
            await receivingAccess(u,true);
            return removeReceivingOrder(c,u,sessionId,s.branch_id,b);
        }
        if (b.action === 'batch') {
            await receivingAccess(u, true);
            const x = batchSchema.parse(b), numbers = parseCartonNumbers(x.numbers,x.total);
            const mark = shippingMarkSchema.parse(x.marking), supplier = z.string().trim().max(160).parse(b.supplier ?? '');
            const destination = destinationName(mark);
            const destinationId = destination ? (await c.query("SELECT id FROM branches WHERE name=$1 AND status='ACTIVE'",[destination])).rows[0]?.id : null;
            if(destination && !destinationId) throw new Error('Sucursal destino no disponible.');
            x.isForeign = !destinationId || destinationId !== s.branch_id;
            if(destinationId && !x.productId&&!x.isMixed) throw new Error('Selecciona el producto del catálogo para PER o JAPS.');
            if(x.isMixed&&destinationId)x.productLabel='Pedido mixto';
            if(!destinationId){x.productId=null;x.productLabel='Cajas ajenas';}
            if (x.productId && !(await c.query("SELECT 1 FROM products WHERE id=$1 AND status='ACTIVE'",[x.productId])).rowCount) throw new Error('Producto no válido.');
            const physical = await c.query('SELECT (SELECT count(*) FROM receiving_cartons WHERE session_id=$1)::int + COALESCE((SELECT sum(carton_count) FROM receiving_foreign_cartons WHERE session_id=$1 AND voided_at IS NULL),0)::int n',[sessionId]);
            if (physical.rows[0].n + x.received > s.total_boxes) throw new Error('Se excede el total físico de esta recepción. Solo se suman las recibidas hoy.');
            const order = await c.query('INSERT INTO receiving_orders(branch_id,reference,product_id,product_label,shipping,marking,is_foreign,created_by,is_mixed) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id',[s.branch_id,x.reference,x.productId,x.productLabel||null,x.shipping,x.marking,x.isForeign,u.id,Boolean(x.isMixed&&destinationId)]);
            if (!order.rowCount) throw new Error('Ese pedido ya existe. Registra sus faltantes sin crear otro pedido.');
            const orderId = order.rows[0].id;
            await c.query('UPDATE receiving_orders SET supplier=$1,destination_branch_id=$2,is_mixed=$4 WHERE id=$3',[supplier,destinationId,orderId,!!x.isMixed&&!!destinationId]);
            await c.query('INSERT INTO receiving_cartons(order_id,carton_number,session_id) SELECT $1,n::text,CASE WHEN n::text=ANY($4::text[]) THEN $3::uuid ELSE NULL END FROM generate_series(1,$2::int) n',[orderId,x.total,sessionId,numbers]);
            await audit(c,u,s.branch_id,'RECEIVING_BATCH_CREATED',{sessionId,orderId,...x});
            return {orderId};
        }
        if (b.action === 'packingResetPreview' || b.action === 'resetPacking') {
            await receivingAccess(u,true);
            const orderId=id.parse(b.orderId);
            const order=(await c.query(`SELECT branch_id,is_foreign,(marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio'))) packing_allowed FROM receiving_orders WHERE id=$1 AND voided_at IS NULL FOR UPDATE`,[orderId])).rows[0];
            if (!order || order.branch_id !== s.branch_id || (order.is_foreign && !order.packing_allowed) || !(await c.query('SELECT 1 FROM receiving_cartons WHERE order_id=$1 AND session_id=$2 LIMIT 1',[orderId,sessionId])).rowCount)
                throw new Error('Selecciona un pedido propio de esta recepción.');
            return resetPacking(c,u,orderId,s.branch_id,{...b,destination:false});
        }
        if (b.action === 'packing') {
            await receivingAccess(u,true);
            const orderId = id.parse(b.orderId), p = packingSchema.parse(b.packing);
            const order = (await c.query(`SELECT branch_id,is_foreign,is_mixed,reference,(marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio'))) packing_allowed FROM receiving_orders WHERE id=$1 AND voided_at IS NULL FOR UPDATE`,[orderId])).rows[0];
            if (!order || order.branch_id !== s.branch_id || (order.is_foreign && !order.packing_allowed)) throw new Error('Selecciona un pedido propio de esta sucursal.');
            if (p.reference !== order.reference) throw new Error('Confirma que el packing list corresponde al pedido seleccionado.');
            if(order.is_mixed&&p.boxes.some(box=>box.items.some(l=>!l.productId)))throw new Error('Asigna el producto del catálogo a todas las líneas del pedido mixto.');
            if(p.boxes.some(box=>box.items.some(l=>l.productLabel||l.productId)))await (await import('./mixed-packing')).validateMixedPacking(c,p,orderId);
            const cartons = await c.query('SELECT id,carton_number,counted_at FROM receiving_cartons WHERE order_id=$1 ORDER BY id FOR UPDATE',[orderId]);
            const used = new Set<string>();
            for (const box of p.boxes) {
                const match = box.number.match(/^(\d+)\s*\/\s*(\d+)$/);
                if (match && Number(match[2]) !== cartons.rows.length) throw new Error('El total marcado en el packing list no coincide con el pedido.');
                const number = match ? String(Number(match[1])) : box.number;
                const carton = cartons.rows.find(r => r.carton_number === box.number) ?? cartons.rows.find(r => r.carton_number === number);
                if (!carton || used.has(carton.id)) throw new Error(`Caja ${box.number} no válida o repetida para este pedido.`);
                used.add(carton.id);
                const lines = await c.query('SELECT 1 FROM receiving_items WHERE carton_id=$1 LIMIT 1',[carton.id]);
                if (carton.counted_at || lines.rowCount) throw new Error(`La caja ${box.number} ya tiene contenido o conteo. No se sobrescribirá ni mezclará.`);
                await c.query("INSERT INTO receiving_items(carton_id,model,color,expected,product_id,product_label) SELECT $1,upper(item->>'model'),upper(item->>'color'),(item->>'expected')::int,(item->>'productId')::uuid,COALESCE(item->>'productLabel','') FROM jsonb_array_elements($2::jsonb) item",[carton.id,JSON.stringify(box.items)]);
            }
            await savePackingColorOrder(c,orderId,p);
            await audit(c,u,s.branch_id,'RECEIVING_BATCH_PACKING_APPROVED',{sessionId,orderId,boxes:p.boxes.map(x=>x.number),documentReference:b.documentReference??null});
            return {orderId};
        }
        if (b.action === 'foreign' || b.action === 'voidForeign') {
            await receivingAccess(u, true);
            const recordId = b.recordId ? id.parse(b.recordId) : null;
            const before = recordId ? (await c.query('SELECT * FROM receiving_foreign_cartons WHERE id=$1 AND session_id=$2 AND voided_at IS NULL FOR UPDATE', [recordId, sessionId])).rows[0] : null;
            if (recordId && !before) throw new Error('Registro ajeno no disponible.');
            if (b.action === 'voidForeign') {
                if (!before) throw new Error('Selecciona el registro a anular.');
                await c.query('UPDATE receiving_foreign_cartons SET voided_at=now() WHERE id=$1', [recordId]);
                await audit(c, u, s.branch_id, 'RECEIVING_FOREIGN_VOIDED', { sessionId, previous: before });
                return { ok: true };
            }
            const x = foreignCartonSchema.parse(b);
            shippingMarkSchema.parse(x.marking);
            const n = await c.query('SELECT (SELECT count(*) FROM receiving_cartons WHERE session_id=$1)::int + COALESCE((SELECT sum(carton_count) FROM receiving_foreign_cartons WHERE session_id=$1 AND voided_at IS NULL),0)::int n', [sessionId]);
            if (n.rows[0].n - (before?.carton_count ?? 0) + x.quantity > s.total_boxes) throw new Error('Se excede el total físico de cajas de esta recepción.');
            if (before) {
                await c.query('UPDATE receiving_foreign_cartons SET product=$1,carton_count=$2,shipping=$3,marking=$4,notes=$5 WHERE id=$6', [x.product,x.quantity,x.shipping,x.marking,x.notes,recordId]);
            } else {
                await c.query('INSERT INTO receiving_foreign_cartons(session_id,product,carton_count,shipping,marking,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)', [sessionId,x.product,x.quantity,x.shipping,x.marking,x.notes,u.id]);
            }
            await audit(c, u, s.branch_id, 'RECEIVING_FOREIGN_SAVED', { sessionId, recordId, previous: before, ...x });
            return { ok: true };
        }
        if(b.action==='resizeOrder'){
            await receivingAccess(u,true);
            const orderId=id.parse(b.orderId),total=z.number().int().min(1).max(1000).parse(b.total);
            const order=(await c.query('SELECT o.id FROM receiving_orders o WHERE o.id=$1 AND o.branch_id=$2 AND o.voided_at IS NULL AND EXISTS(SELECT 1 FROM receiving_cartons b WHERE b.order_id=o.id AND b.session_id=$3) FOR UPDATE',[orderId,s.branch_id,sessionId])).rows[0];
            if(!order)throw new Error('Pedido no disponible en esta recepción.');
            const boxes=(await c.query('SELECT id,carton_number,session_id,counted_at,EXISTS(SELECT 1 FROM receiving_items i WHERE i.carton_id=b.id) has_items FROM receiving_cartons b WHERE order_id=$1 FOR UPDATE OF b',[orderId])).rows;
            if(boxes.some(b=>!/^\d+$/.test(b.carton_number)||String(Number(b.carton_number))!==b.carton_number||Number(b.carton_number)<1))throw new Error('El pedido tiene numeración especial; requiere revisión.');
            const remove=boxes.filter(b=>Number(b.carton_number)>total);
            if(remove.some(b=>b.session_id||b.counted_at||b.has_items))throw new Error('No puedes eliminar cajas recibidas, contadas o con contenido de packing.');
            if(remove.length)await c.query('DELETE FROM receiving_cartons WHERE id=ANY($1::uuid[])',[remove.map(b=>b.id)]);
            await c.query('INSERT INTO receiving_cartons(order_id,carton_number) SELECT $1,n::text FROM generate_series(1,$2::int) n WHERE NOT EXISTS(SELECT 1 FROM receiving_cartons b WHERE b.order_id=$1 AND b.carton_number=n::text)',[orderId,total]);
            await audit(c,u,s.branch_id,'RECEIVING_ORDER_RESIZED',{orderId,previous:boxes.length,total});
            return {ok:true};
        }
        if (b.action === 'editOrder') {
            await receivingAccess(u,true);
            const orderId=id.parse(b.orderId),marking=shippingMarkSchema.parse(b.marking),supplier=z.string().trim().max(160).parse(b.supplier??'');
            const before=(await c.query('SELECT * FROM receiving_orders WHERE id=$1 AND branch_id=$2 FOR UPDATE',[orderId,s.branch_id])).rows[0];
            if(!before || before.voided_at || !(await c.query('SELECT 1 FROM receiving_cartons WHERE order_id=$1 AND session_id=$2 LIMIT 1',[orderId,sessionId])).rowCount) throw new Error('Pedido no disponible en esta recepción.');
            if(before.marking!==marking && (await c.query('SELECT 1 FROM receiving_items l JOIN receiving_cartons b ON b.id=l.carton_id WHERE b.order_id=$1 AND (l.counted IS NOT NULL OR b.counted_at IS NOT NULL) LIMIT 1',[orderId])).rowCount) throw new Error('El pedido ya tiene cantidades contadas. Requiere revisión antes de cambiar su Shipping Mark.');
            const destination=before.marking===marking?null:destinationName(marking),destinationId=before.marking===marking?before.destination_branch_id:destination?(await c.query("SELECT id FROM branches WHERE name=$1 AND status='ACTIVE'",[destination])).rows[0]?.id:null;
            if(destination&&!destinationId)throw new Error('Sucursal destino no disponible.');
            if(destinationId===s.branch_id&&!before.product_id&&!before.is_mixed)throw new Error('Este pedido necesita un producto del catálogo antes de cambiarlo a propio.');
            await c.query('UPDATE receiving_orders SET marking=$1,supplier=$2,destination_branch_id=$3,is_foreign=$4 WHERE id=$5',[marking,supplier,destinationId,!destinationId||destinationId!==s.branch_id,orderId]);
            await c.query('UPDATE receiving_cartons SET marking=NULL WHERE order_id=$1',[orderId]);
            await audit(c,u,s.branch_id,'RECEIVING_ORDER_EDITED',{orderId,previous:{marking:before.marking,supplier:before.supplier},marking,supplier,destinationId});
            return {ok:true};
        }
        if (b.action === 'markBox') throw new Error('La marca se edita para todo el pedido.');
        if (b.action === 'addItem') {
            const boxId = id.parse(b.boxId);
            const model = z.string().trim().max(160).parse(b.model).toUpperCase(), color = z.string().trim().max(160).parse(b.color).toUpperCase();
            if (!model && !color)
                throw new Error('Indica modelo o color del artículo adicional.');
            const order=(await c.query(`SELECT o.id FROM receiving_orders o JOIN receiving_cartons b ON b.order_id=o.id WHERE b.id=$1 AND b.session_id=$2 AND (NOT o.is_foreign OR (o.marking IN ('PER','JAPS') AND o.destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) AND o.voided_at IS NULL FOR UPDATE OF o`, [boxId,sessionId])).rows[0];
            if(!order) throw new Error('Caja no disponible.');
            if((await c.query('SELECT is_mixed FROM receiving_orders WHERE id=$1',[order.id])).rows[0]?.is_mixed)throw new Error('Agrega las líneas del pedido mixto desde la revisión del packing, indicando su producto.');
            const box = await c.query(`SELECT id FROM receiving_cartons WHERE id=$1 AND session_id=$2 AND counted_at IS NULL AND order_id IN (SELECT id FROM receiving_orders WHERE NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) FOR UPDATE`, [boxId, sessionId]);
            if (!box.rowCount)
                throw new Error('Caja no disponible.');
            await appendPackingColor(c,order.id,color);
            await c.query('INSERT INTO receiving_items(carton_id,model,color,expected) VALUES($1,$2,$3,0)', [boxId, model, color]);
            await audit(c, u, s.branch_id, 'RECEIVING_UNLISTED_ITEM', { sessionId, boxId, model, color });
            return { ok: true };
        }
        if (b.action === 'reopenBox') {
            if (u.role !== 'MASTER')
                throw new Error('Solo un administrador puede autorizar un reconteo.');
            const boxId = id.parse(b.boxId);
            const before = await c.query('SELECT l.id,l.counted FROM receiving_items l JOIN receiving_cartons b ON b.id=l.carton_id WHERE b.id=$1 AND b.session_id=$2', [boxId, sessionId]);
            if((await c.query('SELECT 1 FROM receiving_destination_registrations WHERE carton_id=$1 UNION ALL SELECT 1 FROM receiving_origin_registrations WHERE carton_id=$1',[boxId])).rowCount)throw new Error('La caja ya está registrada en sistema. No se puede reabrir.');
            const q = await c.query(`UPDATE receiving_cartons SET counted_at=NULL,counted_by=NULL WHERE id=$1 AND session_id=$2 AND counted_at IS NOT NULL AND order_id IN (SELECT id FROM receiving_orders WHERE NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) RETURNING id`, [boxId, sessionId]);
            if (!q.rowCount)
                throw new Error('Caja no disponible.');
            await audit(c, u, s.branch_id, 'RECEIVING_RECOUNT_AUTHORIZED', { sessionId, boxId, previous: before.rows });
            // Reopen for correction; preserve quantities (including zero and null).
            return { ok: true };
        }
        if (b.action === 'order') {
            await receivingAccess(u, true);
            const p = packingSchema.parse(b.packing);
            if(p.boxes.some(box=>box.items.some(l=>l.productId||l.productLabel)))throw new Error('Crea un pedido mixto y carga su packing desde la revisión.');
            const product = id.parse(b.productId);
            const shipping = z.enum(['AIR', 'SEA']).parse(b.shipping);
            const marking = shippingMarkSchema.parse(b.marking);
            if (!p.reference)
                throw new Error('Indica la referencia del pedido.');
            const valid = await c.query("SELECT 1 FROM products WHERE id=$1 AND status='ACTIVE'", [product]);
            if (!valid.rowCount)
                throw new Error('Producto no válido.');
            const o = await c.query('INSERT INTO receiving_orders(branch_id,reference,product_id,shipping,marking,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [s.branch_id, p.reference, product, shipping, marking, u.id]);
            const orderId = o.rows[0].id;
            await c.query(`WITH boxes AS (INSERT INTO receiving_cartons(order_id,carton_number)
              SELECT $1::uuid,box->>'number' FROM jsonb_array_elements($2::jsonb) box RETURNING id,carton_number)
              INSERT INTO receiving_items(carton_id,model,color,expected)
              SELECT boxes.id,upper(item->>'model'),upper(item->>'color'),(item->>'expected')::int
              FROM jsonb_array_elements($2::jsonb) box JOIN boxes ON boxes.carton_number=box->>'number'
              CROSS JOIN LATERAL jsonb_array_elements(box->'items') item`, [orderId, JSON.stringify(p.boxes)]);
            await savePackingColorOrder(c,orderId,p);
            await audit(c, u, s.branch_id, 'RECEIVING_ORDER_APPROVED', { orderId, sessionId, boxes: p.boxes.length });
            return { orderId };
        }
        if (b.action === 'arrive') {
            await receivingAccess(u, true);
            const ids = arrivalSchema.parse(b.boxIds);
            await c.query('SELECT o.id FROM receiving_orders o WHERE o.id IN (SELECT order_id FROM receiving_cartons WHERE id=ANY($1::uuid[])) ORDER BY o.id FOR UPDATE',[ids]);
            const boxes = await c.query('SELECT b.id,b.session_id,o.branch_id FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.id=ANY($1::uuid[]) AND o.voided_at IS NULL ORDER BY b.id FOR UPDATE OF b', [ids]);
            if (boxes.rowCount !== ids.length || boxes.rows.some(x => x.session_id || x.branch_id !== s.branch_id))
                throw new Error('Caja ya recibida o de otra sucursal.');
            const n = await c.query('SELECT (SELECT count(*) FROM receiving_cartons WHERE session_id=$1)::int + COALESCE((SELECT sum(carton_count) FROM receiving_foreign_cartons WHERE session_id=$1 AND voided_at IS NULL),0)::int n', [sessionId]);
            if (n.rows[0].n + ids.length > s.total_boxes)
                throw new Error('Se excede el total de cajas de esta recepción.');
            await c.query('UPDATE receiving_cartons SET session_id=$1 WHERE id=ANY($2::uuid[])', [sessionId, ids]);
            await audit(c, u, s.branch_id, 'RECEIVING_ARRIVAL', { sessionId, boxIds: ids });
            return { ok: true };
        }
        if (['smartCount','approveSmartCount'].includes(String(b.action))) {
            const boxId=id.parse(b.boxId);
            const box=(await c.query(`SELECT b.id,b.counted_at,o.id order_id,o.marking,o.destination_branch_id::text destination_id FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.id=$1 AND b.session_id=$2 AND o.voided_at IS NULL FOR UPDATE OF b`,[boxId,sessionId])).rows[0];
            if(!box||box.counted_at)throw Error('Caja no disponible para conteo.');
            const allHistory=(await c.query("SELECT action,new_value FROM audit_events WHERE action IN ('RECEIVING_SMART_ATTEMPT','RECEIVING_SMART_BLOCKED','RECEIVING_SMART_APPROVED','RECEIVING_RECOUNT_AUTHORIZED') AND new_value->>'boxId'=$1 ORDER BY created_at,id",[boxId])).rows;
            const history=allHistory.slice(allHistory.findLastIndex(x=>x.action==='RECEIVING_RECOUNT_AUTHORIZED')+1);
            const attempts=history.filter(x=>x.action==='RECEIVING_SMART_ATTEMPT').length;
            const approvals=history.filter(x=>x.action==='RECEIVING_SMART_APPROVED').length;
            const lastBlock=history.findLastIndex(x=>x.action==='RECEIVING_SMART_BLOCKED');
            const lastApproval=history.findLastIndex(x=>x.action==='RECEIVING_SMART_APPROVED');
            if(b.action==='approveSmartCount'){
                if(u.role!=='MASTER')throw Error('Solo Máster puede desbloquear.');
                await assertBranchAccess(u,s.branch_id);
                if(lastBlock<0||lastApproval>lastBlock)throw Error('La caja no está bloqueada.');
                await audit(c,u,s.branch_id,'RECEIVING_SMART_APPROVED',{boxId,sessionId});
                return {ok:true};
            }
            const countBranch=u.primaryBranchId?(await c.query("SELECT name FROM branches WHERE id=$1 AND status='ACTIVE'",[u.primaryBranchId])).rows[0]?.name:null;
            const granted=(await c.query("SELECT 1 FROM receiving_count_requests WHERE order_id=$1 AND user_id=$2 AND status='APPROVED'",[box.order_id,u.id])).rowCount!>0;
            if(u.role!=='MASTER'&&(!box.destination_id||box.destination_id!==u.primaryBranchId))throw Error('Sin permiso para contar esta caja.');
            if(lastBlock>=0&&lastApproval<lastBlock)throw Error('Caja bloqueada. Avisa a tu encargado.');
            const lines=countSchema.parse(b.lines);
            const reference=(await c.query('SELECT id::text,model,color,expected FROM receiving_items WHERE carton_id=$1 ORDER BY id',[boxId])).rows;
            const byId=new Map(lines.map(l=>[l.id,l.quantity]));
            if(!reference.length||reference.length!==lines.length||reference.some(l=>!byId.has(l.id)))throw Error('Cuenta todas las variantes.');
            const differences=reference.filter(l=>typeof l.expected==='number'&&byId.get(l.id)!==l.expected);
            const allZero=lines.every(l=>l.quantity===0);
            // A discrepancy across every variant is not itself evidence of an invalid count.
            // Preserve the assisted third confirmation and the all-zero safeguard.
            const suspicious=allZero;
            const authorizedExtra=approvals>0&&lastApproval>lastBlock;
            if(attempts>=3&&!authorizedExtra)throw Error('El cuarto intento requiere autorización Máster.');
            if(attempts>=4)throw Error('Límite de reconteos alcanzado. Avisa a Máster.');
            if(suspicious){
                await audit(c,u,s.branch_id,'RECEIVING_SMART_BLOCKED',{boxId,sessionId,reason:'ALL_ZERO',attempt:attempts+1});
                return {ok:true,smartStatus:'blocked'};
            }
            const mode=attempts>=2?z.enum(['correct','real']).parse(b.mode):null;
            if(mode==='correct'&&differences.length)throw Error('Todavía hay diferencias. Corrige las cantidades o confirma la diferencia real.');
            await c.query('UPDATE receiving_items l SET counted=x.quantity FROM jsonb_to_recordset($1::jsonb) x(id uuid,quantity integer) WHERE l.id=x.id AND l.carton_id=$2',[JSON.stringify(lines),boxId]);
            await audit(c,u,s.branch_id,'RECEIVING_SMART_ATTEMPT',{boxId,sessionId,attempt:attempts+1,lines,differenceIds:differences.map(l=>l.id),mode});
            if(!differences.length||mode==='real'){
                await c.query('UPDATE receiving_cartons SET counted_at=now(),counted_by=$1,notes=$2 WHERE id=$3',[u.id,z.string().max(2000).parse(b.notes??''),boxId]);
                await audit(c,u,s.branch_id,'RECEIVING_SMART_FINISHED',{boxId,sessionId,mode:mode??'MATCH',differences:differences.map(l=>({id:l.id,expected:l.expected,counted:byId.get(l.id)}))});
                return {ok:true,smartStatus:differences.length?'confirmed':'matched'};
            }
            return {ok:true,smartStatus:attempts===0?'retry':'assisted'};
        }
        if (b.action === 'count' || b.action === 'saveCount') {
            const saving = b.action === 'saveCount';
            if(!saving)throw Error('Utiliza el conteo inteligente para terminar esta caja.');
            const boxId = id.parse(b.boxId), lines = saving ? z.array(z.object({ id, quantity: z.number().int().min(0).max(1000000).nullable() })).min(1).max(500).refine(v => new Set(v.map(l => l.id)).size === v.length).parse(b.lines) : countSchema.parse(b.lines), notes = z.string().max(2000).parse(b.notes ?? '');
            const box = await c.query(`SELECT id,counted_at FROM receiving_cartons WHERE id=$1 AND session_id=$2 AND order_id IN (SELECT id FROM receiving_orders WHERE NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) FOR UPDATE`, [boxId, sessionId]);
            if (!box.rowCount || box.rows[0].counted_at)
                throw new Error('Caja no disponible para conteo.');
            const expected = await c.query('SELECT id FROM receiving_items WHERE carton_id=$1', [boxId]);
            const keys = new Set(expected.rows.map(x => x.id));
            if (!keys.size || lines.length !== keys.size || lines.some(x => !keys.has(x.id)))
                throw new Error('Cuenta todas las líneas. Vacío no es cero.');
        if(!saving&&b.reviewDifferences===true&&b.acceptDifferences!==true){
            const reference=(await c.query('SELECT id,model,color,expected FROM receiving_items WHERE carton_id=$1',[boxId])).rows;
            const quantities=new Map(lines.map(l=>[l.id,l.quantity]));
            const differences=reference.filter(l=>typeof l.expected==='number'&&quantities.get(l.id)!==l.expected).map(l=>({model:String(l.model),color:String(l.color)}));
            if(differences.length)return {ok:false,requiresReview:true,differences};
        }
            await c.query('UPDATE receiving_items l SET counted=x.quantity FROM jsonb_to_recordset($1::jsonb) x(id uuid,quantity integer) WHERE l.id=x.id AND l.carton_id=$2',[JSON.stringify(lines),boxId]);
            if (!saving)
                await c.query('UPDATE receiving_cartons SET counted_at=now(),counted_by=$1,notes=$2 WHERE id=$3', [u.id, notes, boxId]);
            else
                await c.query('UPDATE receiving_cartons SET notes=$1 WHERE id=$2', [notes, boxId]);
            await audit(c, u, s.branch_id, saving ? 'RECEIVING_COUNT_DRAFT_SAVED' : 'RECEIVING_BOX_COUNTED', { sessionId, boxId, lines, notes });
            return { ok: true };
        }
        if (b.action === 'close') {
            await receivingAccess(u, true);
            const n = await c.query('SELECT count(*)::int n,count(*) FILTER(WHERE counted_at IS NULL)::int pending FROM receiving_cartons WHERE session_id=$1 AND order_id IN (SELECT id FROM receiving_orders WHERE NOT is_foreign)', [sessionId]);
            const foreign = await c.query('SELECT (SELECT count(*) FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.session_id=$1 AND o.is_foreign)::int + COALESCE((SELECT sum(carton_count) FROM receiving_foreign_cartons WHERE session_id=$1 AND voided_at IS NULL),0)::int n', [sessionId]);
            if (n.rows[0].n + foreign.rows[0].n !== s.total_boxes || n.rows[0].pending || (await c.query(`SELECT 1 FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.session_id=$1 AND o.marking IN ('PER','JAPS') AND o.destination_branch_id IN (SELECT id FROM branches WHERE name IN ('Treviño','Plaza del Audio')) AND b.counted_at IS NULL LIMIT 1`,[sessionId])).rowCount)
                throw new Error('Completa el total físico entre cajas de la sucursal y ajenas. Cuenta solo las de esta sucursal.');
            const outstanding=await c.query(`SELECT count(*)::int n FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id WHERE b.session_id=$1 AND NOT o.is_foreign AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.carton_id=b.id)`,[sessionId]);
            const status = n.rows[0].n === 0 ? 'ARCHIVED' : outstanding.rows[0].n===0 ? 'POS_REGISTERED' : 'CLOSED';
            await c.query('UPDATE receiving_sessions SET status=$1 WHERE id=$2', [status,sessionId]);
            await audit(c, u, s.branch_id, 'RECEIVING_CLOSED', { sessionId, status, own: n.rows[0].n, foreign: foreign.rows[0].n });
            return { ok: true };
        }
        throw new Error('Acción no válida.');
    });
}
export async function receivingView(u: SessionUser, sessionId: string) {
    await receivingAccess(u);
    const rows = await sql `SELECT id::text,branch_id::text,reference,arrival_date::text,total_boxes,status,carrier,tracking FROM receiving_sessions WHERE id=${sessionId}::uuid`;
    const session = rows[0];
    if (!session)
        throw new Error('No encontrada');
    const countBranch=u.primaryBranchId?(await sql`SELECT name FROM branches WHERE id=${u.primaryBranchId}::uuid AND status='ACTIVE'`)[0]?.name:null;
    const countRequests=await sql`SELECT r.order_id::text,r.status FROM receiving_count_requests r WHERE r.user_id=${u.id}::uuid AND EXISTS(SELECT 1 FROM receiving_cartons b WHERE b.order_id=r.order_id AND b.session_id=${sessionId}::uuid)`;
    // ENTRADAS grants shared receipt visibility; freight remains MASTER-only below.
    const review = isReviewer(u.role);
    const authorizedBranches=await getAuthorizedBranchIds(u);
    const canManageReceipt=authorizedBranches===null||authorizedBranches.includes(String(session.branch_id));
    const boxes = await sql `SELECT b.id::text,b.carton_number,b.order_id::text,o.reference,o.display_title,o.marking count_mark,o.destination_branch_id::text count_destination,o.shipping,o.color_order,COALESCE(b.marking,o.marking) marking,COALESCE(CASE WHEN o.is_mixed THEN 'Pedido mixto' END,p.name,o.product_label) product,b.counted_at::text,b.notes,EXISTS(SELECT 1 FROM receiving_items difference WHERE difference.carton_id=b.id AND b.counted_at IS NOT NULL AND difference.expected IS NOT NULL AND difference.counted IS NOT NULL AND difference.expected<>difference.counted) has_differences,CASE WHEN ${u.id==='6373f0fc-68dc-405c-a26e-00e6594031ca'}::boolean AND b.counted_at IS NOT NULL THEN (SELECT name FROM users WHERE id=b.counted_by) ELSE NULL END counted_by_name FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id LEFT JOIN products p ON p.id=o.product_id WHERE b.session_id=${sessionId}::uuid AND (NOT o.is_foreign OR (o.marking IN ('PER','JAPS') AND o.destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) ORDER BY o.reference,b.carton_number`;
    // All boxes of orders visible in this receipt, including boxes received in other sessions.
    const orderBoxOverview = await sql`SELECT b.id::text,b.order_id::text,b.carton_number,b.session_id::text,b.counted_at::text
      FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id
      WHERE o.voided_at IS NULL AND o.branch_id=${session.branch_id}::uuid
      AND EXISTS(SELECT 1 FROM receiving_cartons local WHERE local.order_id=o.id AND local.session_id=${sessionId}::uuid)
      AND (NOT o.is_foreign OR (o.marking IN ('PER','JAPS') AND o.destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio'))))
      ORDER BY b.order_id,b.carton_number`;
    const foreignBoxes = await sql `SELECT b.id::text,b.carton_number,b.order_id::text,o.reference,o.shipping,o.marking,COALESCE(CASE WHEN o.is_mixed THEN 'Pedido mixto' END,p.name,o.product_label) product FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id LEFT JOIN products p ON p.id=o.product_id WHERE b.session_id=${sessionId}::uuid AND o.is_foreign AND NOT COALESCE((o.marking IN ('PER','JAPS') AND o.destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio'))),false) ORDER BY o.reference,b.carton_number`;
    const foreign = await sql `SELECT id::text,product,carton_count,shipping,marking,notes FROM receiving_foreign_cartons WHERE session_id=${sessionId}::uuid AND voided_at IS NULL ORDER BY created_at,id`;
    // Expected values never enter the operative response, including server component props.
    const items = review ? await sql `SELECT l.id::text,l.carton_id::text,l.product_id::text,l.product_label,l.model,l.color,l.counted,CASE WHEN b.counted_at IS NOT NULL THEN COALESCE(l.expected,CASE WHEN EXISTS(
 SELECT 1 FROM audit_events inserted JOIN audit_events added ON added.created_at=inserted.created_at AND added.user_id=inserted.user_id
 AND added.action IN ('RECEIVING_UNLISTED_ITEM','RECEIVING_DESTINATION_UNLISTED')
 AND added.new_value->>'boxId'=l.carton_id::text AND added.new_value->>'model'=l.model AND added.new_value->>'color'=l.color
 WHERE inserted.entity_type='receiving_items' AND inserted.entity_id=l.id AND inserted.action='ROW_INSERT'
 AND inserted.new_value->>'carton_id'=l.carton_id::text AND inserted.new_value->>'model'=l.model AND inserted.new_value->>'color'=l.color
 AND inserted.new_value->>'expected' IS NULL
 AND NOT EXISTS(SELECT 1 FROM audit_events changed WHERE changed.entity_type='receiving_items' AND changed.entity_id=l.id AND changed.action='ROW_UPDATE' AND changed.previous_value->'expected' IS DISTINCT FROM changed.new_value->'expected')
 ) THEN 0 ELSE NULL END) ELSE NULL END expected FROM receiving_items l JOIN receiving_cartons b ON b.id=l.carton_id WHERE b.session_id=${sessionId}::uuid AND b.order_id IN (SELECT id FROM receiving_orders WHERE NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) ORDER BY l.model,l.color` : await sql `SELECT l.id::text,l.carton_id::text,l.product_id::text,l.product_label,l.model,l.color,l.counted FROM receiving_items l JOIN receiving_cartons b ON b.id=l.carton_id WHERE b.session_id=${sessionId}::uuid AND b.order_id IN (SELECT id FROM receiving_orders WHERE NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) ORDER BY l.model,l.color`;
    const pending = review ? await sql `SELECT b.id::text,b.carton_number,b.order_id::text,o.reference,o.shipping,o.marking,o.is_foreign,COALESCE(CASE WHEN o.is_mixed THEN 'Pedido mixto' END,p.name,o.product_label) product FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id LEFT JOIN products p ON p.id=o.product_id WHERE o.branch_id=${session.branch_id}::uuid AND o.voided_at IS NULL AND b.session_id IS NULL ORDER BY o.reference,b.carton_number` : [];
    const smartEvents=await sql`SELECT action,new_value->>'boxId' box_id,new_value->>'attempt' attempt,created_at::text attempted_at,(SELECT name FROM users WHERE id=audit_events.user_id) attempted_by FROM audit_events WHERE action IN ('RECEIVING_SMART_ATTEMPT','RECEIVING_SMART_BLOCKED','RECEIVING_SMART_APPROVED','RECEIVING_RECOUNT_AUTHORIZED') AND new_value->>'sessionId'=${sessionId}::text ORDER BY created_at,id`;
    const smartState:Record<string,{attempts:number;blocked:boolean}>={};
    for(const event of smartEvents){const key=String(event.box_id||'');if(!key)continue;const state=smartState[key]??{attempts:0,blocked:false};if(event.action==='RECEIVING_RECOUNT_AUTHORIZED'){state.attempts=0;state.blocked=false;}if(event.action==='RECEIVING_SMART_ATTEMPT')state.attempts++;if(event.action==='RECEIVING_SMART_BLOCKED')state.blocked=true;if(event.action==='RECEIVING_SMART_APPROVED')state.blocked=false;smartState[key]=state;}
    for(const box of boxes){const state=smartState[String(box.id)];box.smart_attempts=state?.attempts??0;box.smart_blocked=state?.blocked??false;box.count_history=u.id==='6373f0fc-68dc-405c-a26e-00e6594031ca'?smartEvents.filter(e=>String(e.box_id)===String(box.id)&&e.action==='RECEIVING_SMART_ATTEMPT').map(e=>({attempt:Number(e.attempt),name:e.attempted_by,at:e.attempted_at})):[];}
    // Return only a per-cell match flag after the first attempt; never expose the expected quantity early.
    const checkedIds=boxes.filter(box=>!box.counted_at&&box.smart_attempts>=1).map(box=>String(box.id));
    if(checkedIds.length){
      const checked=await sql`SELECT id::text,carton_id::text,CASE WHEN expected IS NULL THEN NULL ELSE counted IS NOT DISTINCT FROM expected END matched FROM receiving_items WHERE carton_id::text=ANY(${checkedIds})`;
      const matches=new Map(checked.map(line=>[String(line.id),line.matched]));
      for(const item of items){if(checkedIds.includes(String(item.carton_id)))item.smart_match=matches.get(String(item.id))??null;}
    }
    const assistedIds=boxes.filter(box=>!box.counted_at&&box.smart_attempts>=2&&!box.smart_blocked).map(box=>String(box.id));
    if(assistedIds.length){const assisted=await sql`SELECT id::text,carton_id::text,expected FROM receiving_items WHERE carton_id::text=ANY(${assistedIds})`;const byId=new Map(assisted.map(line=>[line.id,line.expected]));for(const item of items){if(assistedIds.includes(String(item.carton_id))&&item.counted!==byId.get(String(item.id)))item.expected=byId.get(String(item.id));}}
    const batches = await sql `SELECT o.id::text,o.reference,o.display_title,o.shipping,o.marking,o.supplier,o.is_foreign,o.is_mixed,o.destination_branch_id::text count_destination,(SELECT name FROM branches WHERE id=o.destination_branch_id) destination_name,COALESCE(CASE WHEN o.is_mixed THEN 'Pedido mixto' END,p.name,o.product_label) product,count(b.id)::int total,count(b.session_id)::int received_total,count(b.id) FILTER(WHERE b.session_id=${sessionId}::uuid)::int received_here,count(b.id) FILTER(WHERE b.session_id IS NULL)::int remaining,
      count(b.id) FILTER(WHERE b.session_id=${sessionId}::uuid AND EXISTS(SELECT 1 FROM receiving_items content WHERE content.carton_id=b.id))::int packing_here,
      count(b.id) FILTER(WHERE b.session_id=${sessionId}::uuid AND b.counted_at IS NOT NULL AND (NOT o.is_foreign OR (o.marking IN ('PER','JAPS') AND o.destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio'))) OR EXISTS(SELECT 1 FROM receiving_destination_arrivals a WHERE a.carton_id=b.id AND a.branch_id=o.destination_branch_id)))::int counted_here,
      count(b.id) FILTER(WHERE b.session_id=${sessionId}::uuid AND CASE WHEN o.is_foreign THEN dr.carton_id IS NOT NULL AND dr.branch_id=o.destination_branch_id AND dr.counted_at=b.counted_at ELSE orig.carton_id IS NOT NULL END)::int registered_here
      FROM receiving_orders o JOIN receiving_cartons b ON b.order_id=o.id LEFT JOIN products p ON p.id=o.product_id
      LEFT JOIN receiving_origin_registrations orig ON orig.carton_id=b.id LEFT JOIN receiving_destination_registrations dr ON dr.carton_id=b.id
      WHERE o.branch_id=${session.branch_id}::uuid AND o.voided_at IS NULL GROUP BY o.id,p.name HAVING count(b.id) FILTER(WHERE b.session_id=${sessionId}::uuid OR b.session_id IS NULL)>0 ORDER BY o.created_at DESC`;
    const cost = u.role === 'MASTER' ? await sql `SELECT cost,currency,notes FROM receiving_sessions WHERE id=${sessionId}::uuid` : [];
    const documents = review ? await sql `SELECT d.id::text,d.filename,d.order_id::text,EXISTS(SELECT 1 FROM audit_events a WHERE a.action='RECEIVING_PACKING_RESET' AND a.new_value->>'orderId'=d.order_id::text AND (a.new_value->'documentIds') ? d.id::text) previous FROM receiving_documents d WHERE (d.session_id=${sessionId}::uuid AND ${u.role === 'MASTER'}) OR d.order_id IN (SELECT id FROM receiving_orders WHERE branch_id=${session.branch_id}::uuid AND (NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))))` : [];
    const orders = review ? await sql `SELECT id::text,reference FROM receiving_orders WHERE branch_id=${session.branch_id}::uuid AND (NOT is_foreign OR (marking IN ('PER','JAPS') AND destination_branch_id IN (SELECT id FROM branches WHERE status='ACTIVE' AND name IN ('Treviño','Plaza del Audio')))) AND voided_at IS NULL ORDER BY created_at DESC` : [];
    const removedOrders=review ? await sql `SELECT a.id::text,a.created_at::text,a.new_value->>'product' product,a.new_value->>'marking' marking,a.new_value->>'shipping' shipping,a.new_value->>'received' received,a.new_value->>'reason' reason,u.name actor FROM audit_events a LEFT JOIN users u ON u.id=a.user_id WHERE a.action='RECEIVING_ORDER_REMOVED' AND a.branch_id=${session.branch_id}::uuid AND a.new_value->>'sessionId'=${sessionId} ORDER BY a.created_at DESC,a.id DESC LIMIT 100` : [];
    const canRegisterSystem=await hasModulePermission(u,'REGISTRO_SISTEMA');
    const registrationRows=canRegisterSystem ? (await (await import('./system-registration')).registrationPending(u)).filter(r=>r.kind==='RECEIVING_ORDER'&&boxes.some(b=>b.order_id===r.id)) : [];
    const registeredBoxes=await sql `SELECT carton_id::text FROM receiving_origin_registrations WHERE session_id=${sessionId}::uuid UNION SELECT r.carton_id::text FROM receiving_destination_registrations r JOIN receiving_cartons b ON b.id=r.carton_id WHERE b.session_id=${sessionId}::uuid`;
    const registeredRecounts=await sql `SELECT carton_id::text,baseline,draft,adjustments,completed_at::text,registered_at::text FROM receiving_registered_recounts WHERE session_id=${sessionId}::uuid AND registered_at IS NULL ORDER BY authorized_at DESC`;
    const countAllowed=(destination:unknown)=>u.role==='MASTER'||(!!destination&&String(destination)===u.primaryBranchId);
    for(const box of boxes){box.can_count=countAllowed(box.count_destination);delete box.count_mark;}
    for(const batch of batches){batch.can_count=countAllowed(batch.count_destination);batch.count_request=countRequests.find(r=>r.order_id===batch.id)?.status??null;}
    return { canChangeDestination:u.id==='6373f0fc-68dc-405c-a26e-00e6594031ca', session, boxes, orderBoxOverview, foreign, foreignBoxes, batches, items, pending, cost: cost[0] ?? null, documents, orders, removedOrders, review, canManageReceipt, canRecount: u.role === 'MASTER', canRegisterSystem, registrationRows, registeredBoxIds:registeredBoxes.map(b=>String(b.carton_id)), registeredRecounts };
}
