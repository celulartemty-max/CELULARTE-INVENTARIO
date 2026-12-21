'use client';
import {useRef,useState,useTransition} from 'react';
import {useRouter} from 'next/navigation';
type Style={id:string;name:string};
type Line={productId:string;quantity:number};
export default function FinalCount({orderId,revision,initial,products}:{orderId:string;revision:number;initial:Line[];products:Style[]}){
 const router=useRouter(),lock=useRef(false),token=useRef<{key:string,id:string}|null>(null),[busy,setBusy]=useState(false),[refreshing,startRefresh]=useTransition(),[error,setError]=useState('');
 const [lines,setLines]=useState(initial.map(l=>({productId:l.productId,quantity:l.quantity?String(l.quantity):''})));
 const [adding,setAdding]=useState(initial.length===0),disabled=busy||refreshing;
 const total=lines.reduce((n,l)=>n+(Number(l.quantity)||0),0);
 const valid=lines.length>0&&lines.every(l=>l.productId&&l.quantity!==''&&Number.isInteger(Number(l.quantity))&&Number(l.quantity)>=0&&Number(l.quantity)<=10000000)&&total>0&&total<=10000000;
 return <form className="formGrid fullCloseForm" onSubmit={async e=>{e.preventDefault();if(lock.current||disabled||!valid)return;
 if(!confirm('¿Confirmas que el FULL ya salió físicamente hacia Mercado Libre?'))return;
 lock.current=true;setBusy(true);setError('');try{
 const payload={orderId,previousRevision:revision,closeFromContributions:true,lines:lines.map(l=>({productId:l.productId,quantity:Number(l.quantity)})),reason:'Cierre FULL con aportaciones registradas'};
 const key=JSON.stringify(payload);if(token.current?.key!==key)token.current={key,id:crypto.randomUUID()};
 const response=await fetch('/api/full-workflow',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:token.current.id,action:'finalCount',payload})});
 const result=await response.json();if(!response.ok){token.current=null;throw Error(result.error||'No se pudo cerrar el FULL.');}
 if(result.result?.total!==total||!result.result?.shipped)throw Error('No se confirmó el cierre. Actualiza y revisa el pedido.');
 startRefresh(()=>{router.replace('/salidas/pedidos/'+orderId);router.refresh();});
 }catch(e){setError(e instanceof Error?e.message:'No se pudo cerrar el FULL.');}finally{lock.current=false;setBusy(false);}}}>
 <div className="fullCloseHead"><strong>Productos</strong><button type="button" className="fullQuantityButton" disabled={disabled||lines.length>=500||lines.length>=products.length} onClick={()=>setAdding(!adding)}>Agregar Producto</button></div>
 {adding&&<label>Elegir producto<select value="" disabled={disabled} onChange={e=>{if(e.target.value){setLines([...lines,{productId:e.target.value,quantity:''}]);setAdding(false);}}}><option value="">Selecciona un producto…</option>{products.filter(p=>!lines.some(l=>l.productId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
 {lines.map((line,i)=><div key={line.productId} className="fullCloseLine">
 <strong>{products.find(p=>p.id===line.productId)?.name||line.productId}</strong>
 <label>Total de piezas<input aria-label={'Total de piezas de '+(products.find(p=>p.id===line.productId)?.name||line.productId)} type="number" min={0} max={10000000} step={1} required inputMode="numeric" disabled={disabled} value={line.quantity} onChange={e=>setLines(lines.map((l,k)=>k===i?{...l,quantity:e.target.value}:l))}/></label>
 <button type="button" aria-label="Quitar producto" disabled={disabled} onClick={()=>setLines(lines.filter((_,k)=>k!==i))}>×</button>
 </div>)}
 {error&&<p role="alert">{error}</p>}
 <button type="submit" disabled={disabled||!valid}>{disabled?'Cerrando…':'Cerrar FULL'}</button>
 </form>;
}
