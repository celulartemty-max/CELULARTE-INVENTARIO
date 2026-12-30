'use client';
import {useMemo,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import Link from 'next/link';
import type {ReceiptOverview} from '@/lib/inventory/receiving-overview';
import ReceivingSearch from './receiving-search';

type Box={id:string;number:string;counted:boolean;registered:boolean;session_id:string};
export type OrderResult={id:string;session_id:string;product:string;reference:string;marking:string;shipping:string;destination:string;origin:string;arrival_date:string;boxes:Box[];destination_order:boolean;pending_adjustment:boolean;};
type GroupedOrder=Omit<OrderResult,'boxes'> & {boxes:Box[];pending_adjustment:boolean};
const norm=(s:string)=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX').trim();
const PAGE_SIZE=50;
export default function ReceivingViews({rows,orders}:{rows:ReceiptOverview[];orders:OrderResult[]}){
 const params=useSearchParams();
 const [view,setView]=useState<'receipts'|'orders'>(params.get('view')==='orders'?'orders':'receipts');
 const [tab,setTab]=useState<'active'|'counted'|'registered'>(params.get('tab')==='registered'?'registered':params.get('tab')==='counted'?'counted':'active');
 const [query,setQuery]=useState(params.get('q')??'');
 const [page,setPage]=useState(Math.max(1,Number(params.get('page'))||1));
 const grouped=useMemo(()=>{
   const map=new Map<string,GroupedOrder>();
   for(const o of orders){
     let item=map.get(o.id);
     if(!item){item={...o,boxes:[],pending_adjustment:o.pending_adjustment};map.set(o.id,item);}
     const existing=new Set(item.boxes.map(b=>b.id));
     for(const b of o.boxes){if(!existing.has(b.id)){item.boxes.push(b);existing.add(b.id);}}
   }
   return Array.from(map.values());
 },[orders]);
 const filtered=useMemo(()=>{
   const q=norm(query);
   return grouped.filter(o=>{
     const registered=o.boxes.length>0&&o.boxes.every(b=>b.registered)&&!o.pending_adjustment;
     if((tab==='registered')!==registered)return false;
     return !q||[o.product,o.reference,o.marking,o.shipping,o.destination,...o.boxes.map(b=>'caja '+b.number)].some(x=>norm(x).includes(q));
   });
 },[grouped,query,tab]);
 const pages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
 const visible=filtered.slice((Math.min(page,pages)-1)*PAGE_SIZE,Math.min(page,pages)*PAGE_SIZE);
 const syncUrl=(next:{view?:'receipts'|'orders';tab?:'active'|'counted'|'registered';q?:string;page?:number})=>{
  const params=new URLSearchParams(window.location.search);
  const nextView=next.view??view;
  params.set('view',nextView);
  params.set('tab',next.tab??tab);
  const nextQuery=next.q??query;
  if(nextQuery)params.set('q',nextQuery);else params.delete('q');
  params.set('page',String(next.page??page));
  window.history.replaceState(window.history.state,'',window.location.pathname+'?'+params.toString());
 };
 const switchTab=(next:'active'|'counted'|'registered')=>{setTab(next);setPage(1);syncUrl({tab:next,page:1});};
 const switchView=(next:'receipts'|'orders')=>{setView(next);if(next==='orders'&&tab==='counted'){setTab('active');setPage(1);syncUrl({view:next,tab:'active',page:1});}else syncUrl({view:next});};
 const changeQuery=(next:string)=>{setQuery(next);setPage(1);syncUrl({q:next,page:1});};
 const changePage=(next:number)=>{setPage(next);syncUrl({page:next});};
 return <><div className="receivingViewTabs" role="group" aria-label="Vista de entradas"><button type="button" aria-pressed={view==='receipts'} className={view==='receipts'?'active':''} onClick={()=>switchView('receipts')}>Recepciones</button><button type="button" aria-pressed={view==='orders'} className={view==='orders'?'active':''} onClick={()=>switchView('orders')}>Pedidos</button></div>
 {view==='receipts'?<><div className="receivingOrderStatusTabs" role="group" aria-label="Estado de embarques"><button type="button" aria-pressed={tab==='active'} onClick={()=>switchTab('active')}>Pendientes</button><button type="button" aria-pressed={tab==='counted'} onClick={()=>switchTab('counted')}>Contados</button><button type="button" aria-pressed={tab==='registered'} onClick={()=>switchTab('registered')}>Registrados</button></div><ReceivingSearch origins={[...new Set(rows.map(r=>r.origin))].sort((a,b)=>a.localeCompare(b,'es-MX'))} rows={rows.filter(r=>tab==='registered'?!!r.fully_registered:!r.fully_registered&&(tab==='counted'?!r.pending_count&&r.arrived>=r.total_boxes:!!r.pending_count||r.arrived<r.total_boxes))}/></>:<>
 <div className="receivingListHeader"><h2>Pedidos por producto</h2><span className="receivingMuted">{filtered.length} pedidos</span></div>
 <div className="receivingOrderStatusTabs" role="group" aria-label="Estado de registro"><button type="button" aria-pressed={tab==='active'} onClick={()=>switchTab('active')}>Activos</button><button type="button" aria-pressed={tab==='registered'} onClick={()=>switchTab('registered')}>Registrados</button></div>
 <div className="receivingProductSearch"><label htmlFor="receiving-order-search">Buscar producto, pedido o caja</label><input id="receiving-order-search" type="search" value={query} onChange={e=>changeQuery(e.target.value)} placeholder="Ej. Combo Case, JAPS, Caja 6…" autoComplete="off"/></div>
 <section className="receivingOrderCompactList" aria-label="Pedidos encontrados">
 {visible.map(o=>{
   const counted=o.boxes.filter(b=>b.counted).length;
   const total=o.boxes.length;
   const complete=total>0&&counted===total;
   const href=o.destination_order?`/entradas/pedidos/destino/${o.id}`:`/entradas/pedidos/${o.boxes[0]?.session_id??o.session_id}?order=${o.id}`;
   const backParams=new URLSearchParams({view:'orders',tab,q:query,page:String(Math.min(page,pages))});
   const target=href+(href.includes('?')?'&':'?')+'from=orders&back='+encodeURIComponent('/entradas/pedidos?'+backParams.toString());
   return <Link className="receivingOrderCompactRow" key={o.id} href={target}>
     <div className="receivingOrderCompactMain"><strong>{o.product}</strong><span>{o.marking} · {o.shipping}</span>
     <small className={complete?'receivingOrderCountComplete':'receivingOrderCountProgress'}>{complete?'✓ Contada · '+counted+'/'+total+' cajas':counted>0?'✓ '+counted+' de '+total+' cajas contadas':'○ Pendiente de conteo'}</small></div>
     <div className="receivingOrderCompactRight"><span>{total} {total===1?'caja':'cajas'}</span><b aria-hidden="true">›</b></div>
   </Link>;
 })}
 {!visible.length&&<div className="receivingEmpty">{query?'No encontramos pedidos con esa búsqueda.':tab==='registered'?'Todavía no hay pedidos completamente registrados.':'No hay pedidos activos.'}</div>}
 </section>
 {pages>1&&<nav className="receivingOrderPagination" aria-label="Páginas de pedidos"><button type="button" disabled={page<=1} onClick={()=>changePage(Math.max(1,page-1))}>← Anterior</button><span>Página {Math.min(page,pages)} de {pages}</span><button type="button" disabled={page>=pages} onClick={()=>changePage(Math.min(pages,page+1))}>Siguiente →</button></nav>}
 </>}
 </>;
}
