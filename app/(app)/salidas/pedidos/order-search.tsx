'use client';
import {useMemo,useState} from 'react';
import Link from 'next/link';
import {filterOrderCards,getOrderPage,type OrderCard} from './order-search-model';

export default function FullOrderSearch({orders,initialHistory,initialQuery,initialPage,scoped}:{orders:OrderCard[];initialHistory:boolean;initialQuery:string;initialPage:number;scoped:boolean}){
 const [history,setHistory]=useState(initialHistory),[query,setQuery]=useState(initialQuery),[page,setPage]=useState(initialPage);
 const filtered=useMemo(()=>filterOrderCards(orders,history,query),[orders,history,query]);
 const {pages,current,visible}=getOrderPage(filtered,page);
 const syncUrl=(nextHistory:boolean,nextQuery:string,nextPage:number)=>{
  const params=new URLSearchParams(window.location.search);
  params.set('view',nextHistory?'history':'open');
  if(nextQuery)params.set('q',nextQuery);else params.delete('q');
  if(nextPage>0)params.set('page',String(nextPage));else params.delete('page');
  window.history.replaceState(window.history.state,'',window.location.pathname+'?'+params.toString());
 };
 const changeQuery=(next:string)=>{setQuery(next);setPage(0);syncUrl(history,next,0);};
 const changeTab=(next:boolean)=>{setHistory(next);setPage(0);syncUrl(next,query,0);};
 const changePage=(next:number)=>{setPage(next);syncUrl(history,query,next);};
 return <>
  <nav className="fullListTabs fullOrderStatusTabs" aria-label="Estado de los pedidos">
   <button type="button" aria-pressed={!history} onClick={()=>changeTab(false)}>Pendientes</button>
   <button type="button" aria-pressed={history} onClick={()=>changeTab(true)}>Enviados</button>
  </nav>
  <div className="fullOrderSearch"><label htmlFor="full-order-search">Buscar producto o pedido FULL</label><input id="full-order-search" type="search" value={query} onChange={e=>changeQuery(e.target.value)} placeholder="Ej. Silicon iPhone, 83021586…" autoComplete="off" maxLength={160}/></div>
  {!visible.length&&<p role="status">{query?'No encontramos pedidos con esa búsqueda.':'No hay pedidos en esta vista.'}</p>}
  <div className="fullListRows" aria-label="Pedidos encontrados">{visible.map(o=><Link className="fullListRow" href={'/salidas/pedidos/'+o.id} key={o.id}>
    <div className="fullListInfo"><small>FULL #{o.reference}</small><h2>{o.title}</h2><div className="fullListMeta"><span>{o.status}</span><small>{o.branches}</small></div></div>
    <strong className="fullListCount">{o.total.toLocaleString('es-MX')} <small>pzas</small></strong><span className="fullListArrow" aria-hidden="true">›</span>
   </Link>)}</div>
  {scoped&&visible.length>0&&<p className="fullListScope">Cantidades de tus sucursales.</p>}
  {pages>1&&<nav className="fullListPagination" aria-label="Páginas de pedidos"><button type="button" disabled={current===0} onClick={()=>changePage(current-1)}>← Anteriores</button><small>Página {current+1} de {pages}</small><button type="button" disabled={current>=pages-1} onClick={()=>changePage(current+1)}>Siguientes →</button></nav>}
 </>;
}

