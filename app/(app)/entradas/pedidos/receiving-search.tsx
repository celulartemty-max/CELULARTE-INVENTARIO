'use client';
import {useMemo,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import type {ReceiptOverview} from '@/lib/inventory/receiving-overview';
import ReceivingReceiptCard from './receiving-receipt-card';
import {filterReceipts} from './receipt-search-model';

export default function ReceivingSearch({rows,origins=[...new Set(rows.map(r=>r.origin))].sort()}:{rows:ReceiptOverview[];origins?:string[]}){
 const params=useSearchParams();
 const [query,setQuery]=useState(params.get('rq')??'');
 const [origin,setOrigin]=useState(()=>{const value=params.get('receiptBranch')??'';return origins.includes(value)?value:'';});
 const visible=useMemo(()=>filterReceipts(rows,query,origin),[rows,query,origin]);
 function update(q:string,b:string){
   setQuery(q);setOrigin(b);
   const next=new URLSearchParams(window.location.search);
   if(q)next.set('rq',q);else next.delete('rq');
   if(b)next.set('receiptBranch',b);else next.delete('receiptBranch');
   window.history.replaceState(window.history.state,'',window.location.pathname+(next.size?'?'+next.toString():''));
 }
 return <section className="receiptPremiumDirectory" aria-label="Recepciones">
  <div className="receiptPremiumToolbar">
   <div className="receiptPremiumSearch"><span aria-hidden="true" className="receiptSearchIcon"/><input type="search" aria-label="Buscar recepción, fecha o producto" placeholder="Buscar recepción, fecha o producto" value={query} onChange={e=>update(e.target.value,origin)} autoComplete="off"/></div>
   <select aria-label="Filtrar por sucursal" value={origin} onChange={e=>update(query,e.target.value)}><option value="">Todas las sucursales</option>{origins.map(b=><option key={b} value={b}>{b}</option>)}</select>
  </div>
  <div className="receiptPremiumListHeader" role="status" aria-live="polite">{visible.length} {visible.length===1?'recepción':'recepciones'}{visible.length!==rows.length?' de '+rows.length:''}</div>
  <section className="receiptPremiumGrid" aria-label="Recepciones encontradas">{visible.map(r=><ReceivingReceiptCard key={r.id} receipt={r}/>)}{!visible.length&&<div className="receivingEmpty">{query||origin?'No encontramos recepciones con esos filtros.':'No hay recepciones en este estado.'}{(query||origin)&&<button type="button" className="receiptPremiumReset" onClick={()=>update('','')}>Limpiar filtros</button>}</div>}</section>
 </section>;
}
