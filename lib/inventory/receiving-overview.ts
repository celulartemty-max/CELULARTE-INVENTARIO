const emptyReceiptSql=`s.status='DRAFT'
 AND NOT EXISTS(SELECT 1 FROM receiving_cartons b WHERE b.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_foreign_cartons f WHERE f.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_documents d WHERE d.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_origin_registrations r WHERE r.session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM receiving_destination_arrivals a WHERE a.origin_session_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM audit_events e WHERE e.action IN ('RECEIVING_BATCH_CREATED','RECEIVING_ORDER_REMOVED') AND e.new_value->>'sessionId'=s.id::text)`;
import 'server-only';
import { withTransaction } from '@/lib/db';
import type { SessionUser } from '@/lib/auth/types';
import { receivingAccess } from './receiving';

export type ReceiptDestination = {
    session_id: string; order_id: string; product: string; marking: string; shipping: string;
    destination: string; boxes: number; arrived: number; counted: number; can_open: boolean;
};
export type ReceiptMarkSummary = { marking: string; boxes: number };
export type ReceiptOverview = {
    id: string; reference: string; arrival_date: string; created_at?: string; pending_count?:boolean; packing_pending?:boolean; fully_registered?:boolean; total_boxes: number; status: string;
    origin: string; arrived: number; counted: number | null; can_open: boolean;
    countable_boxes?:number; count_pending_boxes?:number;
    destinations: ReceiptDestination[]; marking_summary?:ReceiptMarkSummary[]; can_delete?:boolean; search_products?:string[];
};

export async function receivingOverview(u: SessionUser): Promise<ReceiptOverview[]> {
    await receivingAccess(u);
    const ids = null; // Shared visibility for every user authorized for ENTRADAS.
    return withTransaction(async c => {
        // Shared reception visibility does not include freight or grant POS actions.
        // EXISTS cannot multiply physical cartons.
        const receipts = (await c.query(`SELECT s.id::text,s.reference,s.arrival_date::text,s.created_at::text,s.total_boxes,s.status,(s.total_boxes > count(b.id) FILTER(WHERE o.voided_at IS NULL)+COALESCE((SELECT sum(f.carton_count) FROM receiving_foreign_cartons f WHERE f.session_id=s.id AND f.voided_at IS NULL),0) OR count(b.id) FILTER(WHERE o.voided_at IS NULL AND dest.name IN ('Treviño','Plaza del Audio') AND b.counted_at IS NULL)>0) pending_count,origin.name origin,
            (count(b.id) FILTER(WHERE o.voided_at IS NULL)+COALESCE((SELECT sum(f.carton_count) FROM receiving_foreign_cartons f WHERE f.session_id=s.id AND f.voided_at IS NULL),0)>=s.total_boxes
             AND count(b.id) FILTER(WHERE o.voided_at IS NULL AND dest.name IN ('Treviño','Plaza del Audio') AND (b.counted_at IS NULL OR NOT EXISTS(SELECT 1 FROM receiving_origin_registrations rr WHERE rr.carton_id=b.id) AND NOT EXISTS(SELECT 1 FROM receiving_destination_registrations dr WHERE dr.carton_id=b.id) OR EXISTS(SELECT 1 FROM receiving_registered_recounts rc WHERE rc.carton_id=b.id AND rc.registered_at IS NULL)))=0) fully_registered,
            ($1::uuid[] IS NULL OR s.branch_id=ANY($1::uuid[])) can_open,(${emptyReceiptSql}) can_delete,
            count(b.id) FILTER(WHERE o.voided_at IS NULL)::int + COALESCE((SELECT sum(f.carton_count) FROM receiving_foreign_cartons f WHERE f.session_id=s.id AND f.voided_at IS NULL),0)::int arrived,
            CASE WHEN $1::uuid[] IS NULL OR s.branch_id=ANY($1::uuid[]) THEN count(b.counted_at)::int ELSE NULL END counted,
            count(b.id) FILTER(WHERE o.voided_at IS NULL AND dest.name IN ('Treviño','Plaza del Audio'))::int countable_boxes,
            count(b.id) FILTER(WHERE o.voided_at IS NULL AND dest.name IN ('Treviño','Plaza del Audio') AND b.counted_at IS NULL)::int count_pending_boxes,
            count(b.id) FILTER(WHERE o.voided_at IS NULL AND (NOT o.is_foreign OR (o.marking IN ('PER','JAPS') AND dest.status='ACTIVE' AND dest.name IN ('Treviño','Plaza del Audio'))) AND NOT EXISTS(SELECT 1 FROM receiving_cartons packing_box JOIN receiving_items content ON content.carton_id=packing_box.id WHERE packing_box.order_id=o.id))>0 packing_pending
            FROM receiving_sessions s JOIN branches origin ON origin.id=s.branch_id
            LEFT JOIN receiving_cartons b ON b.session_id=s.id LEFT JOIN receiving_orders o ON o.id=b.order_id LEFT JOIN branches dest ON dest.id=o.destination_branch_id
            WHERE $1::uuid[] IS NULL OR s.branch_id=ANY($1::uuid[]) OR EXISTS(
                SELECT 1 FROM receiving_cartons own_box JOIN receiving_orders own_order ON own_order.id=own_box.order_id
                WHERE own_box.session_id=s.id AND own_order.destination_branch_id<>s.branch_id AND own_order.destination_branch_id=ANY($1::uuid[]))
            GROUP BY s.id,origin.name ORDER BY s.created_at DESC,s.id`, [ids])).rows as Omit<ReceiptOverview, 'destinations'>[];
        const destinations = (await c.query(`SELECT b.session_id::text,o.id::text order_id,COALESCE(CASE WHEN o.is_mixed THEN 'Pedido mixto' END,p.name,o.product_label,'Sin producto') product,
            o.marking,o.shipping,dest.name destination,count(b.id)::int boxes,count(a.carton_id)::int arrived,
            count(b.counted_at) FILTER(WHERE a.carton_id IS NOT NULL)::int counted,
            ($1::uuid[] IS NULL OR o.destination_branch_id=ANY($1::uuid[])) can_open
            FROM receiving_cartons b JOIN receiving_sessions s ON s.id=b.session_id JOIN receiving_orders o ON o.id=b.order_id
            JOIN branches dest ON dest.id=o.destination_branch_id LEFT JOIN products p ON p.id=o.product_id
            LEFT JOIN receiving_destination_arrivals a ON a.carton_id=b.id AND a.branch_id=o.destination_branch_id
            WHERE o.destination_branch_id<>s.branch_id AND ($1::uuid[] IS NULL OR s.branch_id=ANY($1::uuid[]) OR o.destination_branch_id=ANY($1::uuid[]))
            GROUP BY b.session_id,o.id,p.name,dest.name ORDER BY dest.name,o.created_at,o.id`, [ids])).rows as ReceiptDestination[];
        const productRows=(await c.query(`SELECT b.session_id::text, array_agg(DISTINCT COALESCE(p.name,o.product_label,'Sin producto')) AS products FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id LEFT JOIN products p ON p.id=o.product_id WHERE o.voided_at IS NULL GROUP BY b.session_id`)).rows as {session_id:string;products:string[]}[];
        const productByReceipt=new Map(productRows.map(r=>[r.session_id,r.products]));
        // Include physical cartons from both capture workflows; never infer a marking from the receiving branch.
        const markRows=(await c.query(`WITH marks AS (
            SELECT b.session_id,COALESCE(NULLIF(upper(btrim(b.marking)),''),NULLIF(upper(btrim(o.marking)),''),'SIN MARCA') marking,count(*) n
            FROM receiving_cartons b JOIN receiving_orders o ON o.id=b.order_id
            WHERE b.session_id IS NOT NULL AND o.voided_at IS NULL GROUP BY 1,2
            UNION ALL
            SELECT f.session_id,COALESCE(NULLIF(upper(btrim(f.marking)),''),'SIN MARCA') marking,sum(f.carton_count) n
            FROM receiving_foreign_cartons f WHERE f.voided_at IS NULL GROUP BY 1,2
        )
        SELECT session_id::text,marking,sum(n)::int boxes FROM marks GROUP BY 1,2
        ORDER BY session_id::text,CASE marking WHEN 'PER' THEN 0 WHEN 'JAPS' THEN 1 ELSE 2 END,marking`)).rows as (ReceiptMarkSummary & {session_id:string})[];
        const marksByReceipt=new Map<string,ReceiptMarkSummary[]>();
        for(const {session_id,marking,boxes} of markRows){
            const group=marksByReceipt.get(session_id)??[];
            group.push({marking,boxes});marksByReceipt.set(session_id,group);
        }
        const byReceipt = new Map<string, ReceiptDestination[]>();
        for (const destination of destinations) {
            const group = byReceipt.get(destination.session_id) ?? [];
            group.push(destination); byReceipt.set(destination.session_id, group);
        }
        return receipts.map(receipt => ({ ...receipt,can_delete:u.role==='MASTER'&&receipt.can_delete===true, destinations: byReceipt.get(receipt.id) ?? [],search_products:productByReceipt.get(receipt.id)??[],marking_summary:marksByReceipt.get(receipt.id)??[] }));
    });
}
