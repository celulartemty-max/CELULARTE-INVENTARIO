import '../full-orders.css';
import './compact-list.css';
import Link from 'next/link';
import {requireUser,hasModulePermission} from '@/lib/auth/authorization';
import {fullOrderRows,fullOrderStatus,type FullExit} from '@/lib/inventory/full-orders';
import FullOrderSearch from './order-search';
import type {OrderCard} from './order-search-model';

export default async function Page({searchParams}:{searchParams:Promise<{page?:string;view?:string;q?:string}>}){
 const query=await searchParams,page=/^\d+$/.test(query.page||'')?Math.min(Number(query.page),100000):0;
 const search=(typeof query.q==='string'?query.q:'').slice(0,160);
 const user=await requireUser(),rows=await fullOrderRows(user,undefined,0,null,'',true);
 const canCreateFull=await hasModulePermission(user,'SALIDAS');
 const groups=new Map<string,FullExit[]>();for(const row of rows)groups.set(row.id,[...(groups.get(row.id)||[]),row]);
 // Send only the compact list fields, scoped by fullOrderRows. Filter before pagination.
 const orders:OrderCard[]=[...groups].map(([id,parts])=>({id,reference:parts[0].reference,title:parts[0].title,history:!!parts[0].shipped_at,status:fullOrderStatus(parts),branches:parts.map(p=>p.branch==='Plaza del Audio'?'Plaza':p.branch).join(' + '),total:parts[0].final_total??parts.reduce((n,p)=>n+(p.status==='CANCELLED'?0:p.pieces),0)}));
 return <div className="fullWorkspace fullOrderList">
  <Link className="fullListBack" href="/salidas">← Salidas</Link>
  <div className="fullListHeading"><h1>Gestión de Pedidos</h1>{canCreateFull&&<Link className="fullListNew" href="/salidas/nueva?tipo=full">Nuevo FULL</Link>}</div>
  <FullOrderSearch orders={orders} initialHistory={query.view==='history'} initialQuery={search} initialPage={page} scoped={user.role!=='MASTER'}/>
 </div>;
}

