import {receivingStats} from '@/lib/inventory/receiving-stats';
import RegistrationNotice from './registration-notice';
import TransferReceiptNotice from './transfer-receipt-notice';
import Link from "next/link";
import { requireUser, getAuthorizedBranchIds, hasModulePermission } from "@/lib/auth/authorization";
import { sql } from "@/lib/db";

const badgeDateFmt=new Intl.DateTimeFormat("es-MX",{timeZone:"America/Monterrey",day:"2-digit",month:"short",year:"numeric"});

type IconKind='RECEPTION'|'RETURN'|'EXIT'|'TRANSFER'|'CHECK';
function MovementIcon({kind}:{kind:IconKind}){
  const common={width:26,height:26,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round' as const,strokeLinejoin:'round' as const,'aria-hidden':true};
  if(kind==='RECEPTION')return <svg {...common}><path d="M4.5 8.2 12 4l7.5 4.2v8.4L12 21l-7.5-4.4Z"/><path d="m4.8 8.4 7.2 4.1 7.2-4.1M12 12.5V21"/><path d="M12 2v6m0 0-2.2-2.2M12 8l2.2-2.2"/></svg>;
  if(kind==='RETURN')return <svg {...common}><path d="M8 7H5V4"/><path d="M5.4 7A8 8 0 1 1 4 14"/><path d="M9 10.2 12 8.5l3 1.7v3.6L12 15.5l-3-1.7Z"/><path d="m9.2 10.3 2.8 1.6 2.8-1.6"/></svg>;
  if(kind==='EXIT')return <svg {...common}><path d="M10 5H5v14h5"/><path d="M13 8l4 4-4 4M17 12H9"/></svg>;
  if(kind==='TRANSFER')return <svg {...common}><path d="M4 8h14M15 5l3 3-3 3M20 16H6M9 13l-3 3 3 3"/></svg>;
  return <svg {...common}><path d="M5 12.5 9.2 17 19 7"/></svg>;
}

export default async function Dashboard(){
  const user=await requireUser(),branches=await getAuthorizedBranchIds(user);
  const statsRows=branches===null?await sql`SELECT count(*) FILTER(WHERE m.movement_type='RECEPTION' AND m.status::text='DRAFT')::int reception_in_progress,count(*) FILTER(WHERE m.movement_type='RECEPTION' AND m.status::text<>'DRAFT' AND m.created_at>=now()-interval '30 days')::int receptions_closed_30,count(*) FILTER(WHERE m.movement_type='TRANSFER' AND COALESCE(t.status::text,'') NOT IN ('COMPLETED','CANCELLED'))::int active_transfers FROM inventory_movements m LEFT JOIN transfers t ON t.movement_id=m.id`:branches.length===0?[{reception_in_progress:0,receptions_closed_30:0,active_transfers:0}]:await sql`WITH a AS (SELECT m.*,t.status::text transfer_status FROM inventory_movements m LEFT JOIN transfers t ON t.movement_id=m.id WHERE (m.movement_type<>'TRANSFER' AND m.branch_id=ANY(${branches}::uuid[])) OR (m.movement_type='TRANSFER' AND (t.origin_branch_id=ANY(${branches}::uuid[]) OR t.destination_branch_id=ANY(${branches}::uuid[])))) SELECT count(*) FILTER(WHERE movement_type='RECEPTION' AND status::text='DRAFT')::int reception_in_progress,count(*) FILTER(WHERE movement_type='RECEPTION' AND status::text<>'DRAFT' AND created_at>=now()-interval '30 days')::int receptions_closed_30,count(*) FILTER(WHERE movement_type='TRANSFER' AND COALESCE(transfer_status,'') NOT IN ('COMPLETED','CANCELLED'))::int active_transfers FROM a`;
  const stats=statsRows[0]??{};
  // Count actual orders, never their draft movement placeholders. The FULL
  // final-count adjustment replaces the Treviño movement; shipped orders and
  // fully registered orders do not belong in this operational badge.
  const pendingOrders=await hasModulePermission(user,'SALIDAS')?await sql`SELECT
 (SELECT count(*)::int FROM full_orders o LEFT JOIN full_final_counts f ON f.order_id=o.id
  WHERE o.shipped_at IS NULL
    AND EXISTS(SELECT 1 FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id AND m.branch_id=x.branch_id WHERE x.order_id=o.id AND (${branches}::uuid[] IS NULL OR x.branch_id=ANY(${branches}::uuid[])))
    AND (
      EXISTS(SELECT 1 FROM full_order_exits x JOIN inventory_movements m ON m.id=x.movement_id AND m.branch_id=x.branch_id JOIN branches b ON b.id=x.branch_id
        WHERE x.order_id=o.id AND x.waived_at IS NULL AND m.status::text NOT IN ('POS_REGISTERED','POS_RECONCILED','CANCELLED')
          AND NOT (f.order_id IS NOT NULL AND b.name='Treviño')
          AND (f.order_id IS NULL OR m.status::text<>'DRAFT' OR EXISTS(SELECT 1 FROM exit_lines l WHERE l.movement_id=m.id)))
      OR EXISTS(SELECT 1 FROM full_final_count_lines l WHERE l.order_id=o.id AND l.final_quantity-l.plaza_quantity<>l.registered_delta)
    )) AS ml_pending,
 (SELECT count(*)::int FROM tiktok_label_orders o WHERE NOT EXISTS(SELECT 1 FROM tiktok_order_exits x JOIN inventory_movements m ON m.id=x.movement_id WHERE x.order_id=o.id)) AS tiktok_pending`:[{ml_pending:0,tiktok_pending:0}];
  const pendingOrderCount=Number(pendingOrders[0]?.ml_pending??0)+Number(pendingOrders[0]?.tiktok_pending??0);
  const receipts=await hasModulePermission(user,'ENTRADAS') ? await receivingStats(null) : {open:0,closed:0};
  const branchName=user.primaryBranchId?(await sql`SELECT name FROM branches WHERE id=${user.primaryBranchId}::uuid`)[0]?.name:null;
  const firstName=user.name.split(/\s+/)[0]||user.name;

  return <div className="dashboardV2">
    <TransferReceiptNotice/>
    <section className="dashTop">
      <div className="dashGreeting"><h1>Hola, {firstName}</h1><p>{branchName?`Sucursal ${String(branchName)}`:user.role==='MASTER'?'Acceso global':'Sucursal asignada'}</p></div>
      <div className="dateBadge">{badgeDateFmt.format(new Date())}</div>
    </section>
    <section className="dashStatsV2" aria-label="Resumen operativo">
      <Link href="/entradas/pedidos?status=open" className="statV2"><span className="statV2Icon toneBlue"><MovementIcon kind="RECEPTION"/></span><strong>{Number(receipts.open).toLocaleString('es-MX')}</strong><small>Recepciones<br/>en proceso</small><span className="statV2Arrow">›</span></Link>
      <Link href="/entradas/pedidos?status=closed" className="statV2"><span className="statV2Icon toneGreen"><MovementIcon kind="CHECK"/></span><strong>{Number(receipts.closed).toLocaleString('es-MX')}</strong><small>Recepciones cerradas<br/>(últimos 30 días)</small><span className="statV2Arrow">›</span></Link>
      <Link href="/salidas/pedidos" className="statV2"><span className="statV2Icon toneRed"><MovementIcon kind="EXIT"/></span><strong>{pendingOrderCount.toLocaleString('es-MX')}</strong><small>Gestión de<br/>Pedidos</small><span className="statV2Arrow">›</span></Link>
      <Link href="/movimientos?view=transfers-active" className="statV2"><span className="statV2Icon tonePurple"><MovementIcon kind="TRANSFER"/></span><strong>{Number(stats.active_transfers??0).toLocaleString('es-MX')}</strong><small>Traspasos<br/>activos</small><span className="statV2Arrow">›</span></Link>
    </section>
    <RegistrationNotice/>
    <section className="dashSection">
      <div className="dashSectionHead"><h2>Acciones rápidas</h2></div>
      <div className="quickV2Grid">
        {user.role==='MASTER'&&<Link href="/usuarios" className="quickV2"><span className="quickV2Icon">👤</span><span>Usuarios y permisos</span><span>›</span></Link>}
        <Link href="/entradas/nueva" className="quickV2 quickBlue"><span className="quickV2Icon toneBlue"><MovementIcon kind="RECEPTION"/></span><span>Nueva recepción</span><span>›</span></Link>
        <Link href="/devoluciones/nueva" className="quickV2 quickGreen"><span className="quickV2Icon toneGreen"><MovementIcon kind="RETURN"/></span><span>Nueva devolución</span><span>›</span></Link>
        <Link href="/salidas/nueva" className="quickV2 quickRed"><span className="quickV2Icon toneRed"><MovementIcon kind="EXIT"/></span><span>Nueva salida</span><span>›</span></Link>
        <Link href="/traspasos/nuevo" className="quickV2 quickPurple"><span className="quickV2Icon tonePurple"><MovementIcon kind="TRANSFER"/></span><span>Nuevo traspaso</span><span>›</span></Link>
      </div>
    </section>
  </div>
}
