'use client';
import {useRef,useState,useTransition} from 'react';
import {useRouter} from 'next/navigation';
type Style={id:string;name:string};
type Line={productId:string;quantity:number};
export default function FinalCount({orderId,revision,initial,products,plaza}:{orderId:string;revision:number;initial:Line[];products:Style[];plaza:Line[]}){
 const router=useRouter(),lock=useRef(false),[busy,setBusy]=useState(false),[refreshing,startRefresh]=useTransition(),[error,setError]=useState('');
 const [lines,setLines]=useState<{productId:string;quantity:string}[]>(initial.length?initial.map(l=>({...l,quantity:String(l.quantity)})):[]);
 const [adding,setAdding]=useState(false);
 const [reason,setReason]=useState(''),[editing,setEditing]=useState(revision===0),disabled=busy||refreshing;
 const total=lines.reduce((n,l)=>n+(Number(l.quantity)||0),0);
 const plazaTotal=plaza.reduce((n,l)=>n+l.quantity,0);
 const productIds=[...new Set([...plaza.map(l=>l.productId),...lines.map(l=>l.productId).filter(Boolean)])];
 const differences=productIds.map(id=>lines.filter(l=>l.productId===id).reduce((n,l)=>n+(Number(l.quantity)||0),0)-plaza.filter(l=>l.productId===id).reduce((n,l)=>n+l.quantity,0));
 const trevinoTotal=differences.reduce((n,d)=>n+Math.max(0,d),0);
 const surplus=differences.reduce((n,d)=>n+Math.max(0,-d),0);
 const valid=lines.every(l=>l.productId&&l.quantity!==''&&Number.isInteger(Number(l.quantity))&&Number(l.quantity)>=0&&Number(l.quantity)<=10000000)&&total>0&&total<=10000000;
 if(!editing)return <><p>Total FULL guardado: {total.toLocaleString('es-MX')} piezas</p><button className="fullQuantityButton" type="button" onClick={()=>setEditing(true)}>Modificar</button></>;
 return <form className="formGrid" onSubmit={async e=>{e.preventDefault();if(lock.current||disabled)return;lock.current=true;setBusy(true);setError('');try{
 const response=await fetch('/api/full-workflow',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:crypto.randomUUID(),action:'finalCount',payload:{orderId,previousRevision:revision,lines:lines.map(l=>({productId:l.productId,quantity:Number(l.quantity)})),reason:reason.trim()||(revision>0?'Corrección del conteo global del FULL':'Conteo global del FULL')}})});
 const result=await response.json();if(!response.ok)throw Error(result.error||'No se pudo guardar.');if(result.result?.total!==total)throw Error('El servidor no confirmó el total capturado. Actualiza y revisa el pedido.');setEditing(false);startRefresh(()=>router.refresh());
 }catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}finally{lock.current=false;setBusy(false);}}}>
 <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}><h2>Total del FULL</h2><button type="button" disabled={disabled||lines.length>=500||lines.length>=products.length} onClick={()=>setAdding(!adding)} style={{width:'auto',padding:'8px 12px'}}>Agregar Producto</button></div>
 {adding&&<label>Agregar producto<select value="" disabled={disabled} onChange={e=>{if(e.target.value){setLines([...lines,{productId:e.target.value,quantity:''}]);setAdding(false);}}}><option value="">Selecciona…</option>{products.filter(p=>!lines.some(l=>l.productId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
 <div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 80px 32px',gap:8}}><small>Producto</small><small>Cantidad</small><span/></div>
 {lines.map((line,i)=><div key={line.productId} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 80px 32px',alignItems:'center',gap:8,padding:'8px 0',borderBottom:'1px solid #e5e7eb'}}>
 <strong style={{overflowWrap:'anywhere',fontSize:14}}>{products.find(p=>p.id===line.productId)?.name||line.productId}</strong>
 <input aria-label={'Cantidad de '+(products.find(p=>p.id===line.productId)?.name||line.productId)} type="number" min={0} max={10000000} step={1} required inputMode="numeric" disabled={disabled} value={line.quantity} onChange={e=>setLines(lines.map((l,k)=>k===i?{...l,quantity:e.target.value}:l))} style={{width:'100%',minWidth:0}}/>
 <button type="button" aria-label="Quitar producto" disabled={disabled} onClick={()=>setLines(lines.filter((_,k)=>k!==i))} style={{padding:0,width:32,minWidth:0}}>×</button></div>)}
 <div aria-live="polite" style={{display:'grid',gap:12,padding:14,borderRadius:12,background:'#f3f5f8',color:'#172033'}}>
 <small>RESUMEN DE APORTACIONES</small>
 <div style={{display:'flex',justifyContent:'space-between',gap:8}}><span>Plaza del Audio</span><strong>{plazaTotal.toLocaleString('es-MX')} pzas</strong></div>
 <div style={{display:'flex',justifyContent:'space-between',gap:8}}><span>Treviño</span><strong>{valid?trevinoTotal.toLocaleString('es-MX'):'0'} pzas</strong></div>
 {valid&&surplus>0&&<div style={{display:'flex',justifyContent:'space-between',gap:8}}><span>Piezas por devolver a Plaza</span><strong>{surplus.toLocaleString('es-MX')} pzas</strong></div>}
 <div style={{display:'flex',justifyContent:'space-between',gap:8,borderTop:'1px solid #d5dbe5',paddingTop:12}}><strong>Total FULL</strong><strong style={{fontSize:22}}>{total.toLocaleString('es-MX')} pzas</strong></div>
 </div>
 {revision>0&&<label>Motivo del cambio (opcional)<input maxLength={500} value={reason} disabled={disabled} onChange={e=>setReason(e.target.value)}/></label>}
 <button disabled={disabled||!valid}>{disabled?'Guardando…':'Guardar'}</button>
 {revision>0&&<button type="button" disabled={disabled} onClick={()=>{setLines(initial.map(l=>({...l,quantity:String(l.quantity)})));setEditing(false);}}>Cancelar</button>}
 {error&&<p role="alert">{error}</p>}
 </form>;
}
