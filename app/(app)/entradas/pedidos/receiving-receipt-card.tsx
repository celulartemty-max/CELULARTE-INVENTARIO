import Link from 'next/link';
import DeleteEmptyReceipt from './delete-empty-receipt';
import {receiptTitle} from '@/lib/inventory/receipt-title';
import type { ReceiptOverview } from '@/lib/inventory/receiving-overview';

export default function ReceivingReceiptCard({ receipt: r }: { receipt: ReceiptOverview }) {
    const status = r.status === 'ARCHIVED' ? 'Archivada · solo ajenas' : r.status === 'DRAFT' ? 'En captura' : r.status === 'CLOSED' ? 'Pendiente de registrar' : 'Registrada';
    const date = r.arrival_date.slice(0,10).split('-').reverse().join('/');
    const calendarDate=new Date(r.arrival_date.slice(0,10)+'T12:00:00Z');
    const day = Number.isNaN(calendarDate.getTime())?'Recepción':new Intl.DateTimeFormat('es-MX',{weekday:'long',timeZone:'UTC'}).format(calendarDate);
    const title = day.charAt(0).toUpperCase()+day.slice(1)+' · '+r.total_boxes+' '+(r.total_boxes===1?'caja':'cajas');
    const marks=r.marking_summary??[];
    const markingSummary=<span className="receiptMarkList" aria-label="Cajas identificadas por código">{marks.map(m=><span className="receiptMarkItem" key={m.marking}><strong>{m.marking}</strong><span>· {m.boxes} {m.boxes===1?'caja':'cajas'}</span></span>)}</span>;
    const grouped = new Map<string, typeof r.destinations>();
    for (const d of r.destinations) {
        const key = `${d.destination} · ${d.marking}`;
        grouped.set(key, [...(grouped.get(key) ?? []), d]);
    }
    const complete=r.arrived>=r.total_boxes;
    const pending=r.count_pending_boxes??0;
    const countProgress=(r.countable_boxes??0)>0&&status!=='Registrada'?(pending>0?(pending===1?'Falta 1 caja por contar':`Faltan ${pending} cajas por contar`):complete?'Conteo completo':null):null;
    const body=<>
      <div className="receiptPremiumHeading">
        <span className="receiptPremiumIcon" aria-hidden="true"><i/></span>
        <div className="receiptPremiumHeadingText"><h3>{title}</h3><span>{date} · {r.origin}</span></div>
        {r.can_open&&<span className="receiptPremiumArrow" aria-hidden="true">›</span>}
      </div>
      <div className="receiptPremiumStats">
        <div className="receiptPremiumIdentified">
          <div className="receiptPremiumMetric"><span>Identificadas{!r.can_open&&' en origen'}</span><strong data-complete={complete}>{r.arrived}<small>/{r.total_boxes}</small></strong></div>
          <progress aria-label={`Cajas identificadas de ${title}`} max={Math.max(1,r.total_boxes)} value={Math.min(r.arrived,r.total_boxes)} data-complete={complete}/>
        </div>
        {marks.length>0&&<div className="receiptPremiumMarkSummary">{markingSummary}</div>}
      </div>
      {(r.can_open||r.packing_pending)&&<div className="receiptPremiumFooter">
        {r.can_open&&<div className="receiptPremiumStatusLine"><div className="receiptPremiumStatus" data-registered={status==='Registrada'}>{status}</div>{countProgress&&<span className="receiptCountProgress" data-complete={pending===0}>{countProgress}</span>}</div>}
        {r.packing_pending&&<span className="receiptPackingAlert"><span aria-hidden="true">!</span> Packing list pendiente</span>}
      </div>}
    </>;
    return <article className="receivingReceiptCard receiptPremiumCard">
      {r.can_open?<Link className="receiptPremiumMain" href={`/entradas/pedidos/${r.id}`}>{body}</Link>:<div className="receiptPremiumMain">{body}</div>}
        {r.can_delete&&<DeleteEmptyReceipt id={r.id} title={receiptTitle(r.arrival_date,r.total_boxes)}/>}
        {r.destinations.length > 0 && <details className="receivingReceiptDestinations"><summary className="receiptMarkToggle"><span className="receiptDestinationLabel">Ver detalle de otras sucursales</span><span className="receivingReceiptChevron" aria-hidden="true">⌄</span></summary>
            <div className="receivingReceiptDestinationList">{Array.from(grouped, ([name, orders]) => <section key={name} className="receivingReceiptDestination"><div className="receivingReceiptDestinationTitle"><h4>{name}</h4><span>{orders.reduce((n, o) => n + o.boxes, 0)} cajas</span></div>
                {orders.map(o => <div key={o.order_id} className="receivingReceiptDestinationOrder"><div><b>{o.product}</b><small>{o.shipping} · {o.boxes} cajas de esta recepción</small><small>{o.arrived} recibidas en destino · {o.counted} contadas</small></div>{o.can_open ? <Link className="receivingReceiptDestinationOpen" href={`/entradas/pedidos/destino/${o.order_id}`}>Ver cajas →</Link> : <span className="receivingReceiptDestinationWait">Confirma su llegada en {o.destination}</span>}</div>)}
            </section>)}</div>
        </details>}
    </article>;
}
