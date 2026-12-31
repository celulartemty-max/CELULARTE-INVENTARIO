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
    const boxesForDestination = r.destinations.reduce((n, d) => n + d.boxes, 0);
    const destinationCounted = r.destinations.reduce((n, d) => n + (d.can_open ? d.counted : 0), 0);
    const grouped = new Map<string, typeof r.destinations>();
    for (const d of r.destinations) {
        const key = `${d.destination} · ${d.marking}`;
        grouped.set(key, [...(grouped.get(key) ?? []), d]);
    }
    const complete=r.arrived>=r.total_boxes;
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
        <div className="receiptPremiumCount"><span>{r.can_open?'Cajas propias contadas':'Contadas en tu sucursal'}</span><strong>{r.can_open?r.counted??0:destinationCounted}</strong></div>
      </div>
      {(r.can_open||r.packing_pending)&&<div className="receiptPremiumFooter">
        {r.can_open&&<div className="receiptPremiumStatus" data-registered={status==='Registrada'}>{status}</div>}
        {r.packing_pending&&<span className="receiptPackingAlert"><span aria-hidden="true">!</span> Packing list pendiente</span>}
      </div>}
    </>;
    return <article className="receivingReceiptCard receiptPremiumCard">
      {r.can_open?<Link className="receiptPremiumMain" href={`/entradas/pedidos/${r.id}`}>{body}</Link>:<div className="receiptPremiumMain">{body}</div>}
        {r.can_delete&&<DeleteEmptyReceipt id={r.id} title={receiptTitle(r.arrival_date,r.total_boxes)}/>}
        {r.destinations.length > 0 && <details className="receivingReceiptDestinations"><summary><span><b>Cajas por sucursal</b><small>{boxesForDestination} de estas {r.total_boxes} cajas {r.can_open ? 'son para otra sucursal' : 'son para tu sucursal'}</small></span><span className="receivingReceiptChevron" aria-hidden="true">⌄</span></summary>
            <div className="receivingReceiptDestinationList">{Array.from(grouped, ([name, orders]) => <section key={name} className="receivingReceiptDestination"><div className="receivingReceiptDestinationTitle"><h4>{name}</h4><span>{orders.reduce((n, o) => n + o.boxes, 0)} cajas</span></div>
                {orders.map(o => <div key={o.order_id} className="receivingReceiptDestinationOrder"><div><b>{o.product}</b><small>{o.shipping} · {o.boxes} cajas de esta recepción</small><small>{o.arrived} recibidas en destino · {o.counted} contadas</small></div>{o.can_open ? <Link className="receivingReceiptDestinationOpen" href={`/entradas/pedidos/destino/${o.order_id}`}>Ver cajas →</Link> : <span className="receivingReceiptDestinationWait">Confirma su llegada en {o.destination}</span>}</div>)}
            </section>)}</div>
        </details>}
    </article>;
}
