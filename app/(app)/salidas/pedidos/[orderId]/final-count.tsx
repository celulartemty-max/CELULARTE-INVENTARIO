'use client';
import {useRef,useState,useTransition} from 'react';
import {useRouter} from 'next/navigation';
type Style={id:string;name:string};
type Line={productId:string;quantity:number};
type SplitLine=Line&{trevinoQuantity:number|null};
const toInput=(l:SplitLine)=>({productId:l.productId,quantity:String(l.quantity),trevinoQuantity:l.trevinoQuantity===null?'':String(l.trevinoQuantity)});
export default function FinalCount({orderId,revision,initial,products,plaza,splitConfirmed}:{orderId:string;revision:number;initial:SplitLine[];products:Style[];plaza:Line[];splitConfirmed:boolean}){
 const router=useRouter(),lock=useRef(false),[busy,setBusy]=useState(false),[refreshing,startRefresh]=useTransition(),[error,setError]=useState('');
 const [lines,setLines]=useState(initial.map(toInput));
 const [adding,setAdding]=useState(false);
 const [reason,setReason]=useState(''),[editing,setEditing]=useState(revision===0||!splitConfirmed),disabled=busy||refreshing;
 const total=lines.reduce((n,l)=>n+(Number(l.quantity)||0),0);
 const valid=lines.length>0&&lines.every(l=>l.productId&&l.quantity!==''&&l.trevinoQuantity!==''&&Number.isInteger(Number(l.quantity))&&Number(l.quantity)>=0&&Number(l.quantity)<=10000000&&Number.isInteger(Number(l.trevinoQuantity))&&Number(l.trevinoQuantity)>=0&&Number(l.trevinoQuantity)<=Number(l.quantity))&&total>0&&total<=10000000;
 const trevinoTotal=lines.reduce((n,l)=>n+(Number(l.trevinoQuantity)||0),0);
 const plazaTotal=total-trevinoTotal;
 const mismatch=valid&&plaza.length>0&&[...new Set([...plaza.map(l=>l.productId),...lines.map(l=>l.productId)])].some(id=>(plaza.find(l=>l.productId===id)?.quantity??0)!==lines.filter(l=>l.productId===id).reduce((n,l)=>n+Number(l.quantity)-Number(l.trevinoQuantity),0));
 if(!editing)return <><p>Total FULL guardado: {total.toLocaleString('es-MX')} piezas</p><button className="fullQuantityButton" type="button" onClick={()=>setEditing(true)}>Modificar</button></>;
 return <form className="formGrid" onSubmit={async e=>{e.preventDefault();if(lock.current||disabled||!valid||mismatch)return;lock.current=true;setBusy(true);setError('');try{
 const response=await fetch('/api/full-workflow',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:crypto.randomUUID(),action:'finalCount',payload:{orderId,previousRevision:revision,lines:lines.map(l=>({productId:l.productId,quantity:Number(l.quantity),trevinoQuantity:Number(l.trevinoQuantity)})),reason:reason.trim()||(revision>0?'Corrección del conteo global del FULL':'Conteo global del FULL')}})});
 const result=await response.json();if(!response.ok)throw Error(result.error||'No se pudo guardar.');if(result.result?.total!==total)throw Error('El servidor no confirmó el total capturado. Actualiza y revisa el pedido.');setEditing(false);startRefresh(()=>router.refresh());
 }catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}finally{lock.current=false;setBusy(false);}}}>
 <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}><h2>Total del FULL</h2><button type="button" disabled={disabled||lines.length>=500||lines.length>=products.length} onClick={()=>setAdding(!adding)} style={{width:'auto',padding:'8px 12px'}}>Agregar Producto</button></div>
 {adding&&<label>Agregar producto<select value="" disabled={disabled} onChange={e=>{if(e.target.value){setLines([...lines,{productId:e.target.value,quantity:'',trevinoQuantity:''}]);setAdding(false);}}}><option value="">Selecciona…</option>{products.filter(p=>!lines.some(l=>l.productId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
 <p>Indica el total enviado y cuántas piezas salieron de Treviño. Si todo salió de Plaza, escribe 0 en Treviño.</p>
 {lines.map((line,i)=><div key={line.productId} className="fullSplitLine">
 <div className="fullSplitHeading"><strong>{products.find(p=>p.id===line.productId)?.name||line.productId}</strong><button type="button" aria-label="Quitar producto" disabled={disabled} onClick={()=>setLines(lines.filter((_,k)=>k!==i))}>×</button></div>
 <div className="fullSplitFields">
 <label>Total FULL<input aria-label={'Total FULL de '+(products.find(p=>p.id===line.productId)?.name||line.productId)} type="number" min={0} max={10000000} step={1} required inputMode="numeric" disabled={disabled} value={line.quantity} onChange={e=>setLines(lines.map((l,k)=>k===i?{...l,quantity:e.target.value}:l))}/></label>
 <label>Treviño<input aria-label={'Piezas de Treviño de '+(products.find(p=>p.id===line.productId)?.name||line.productId)} type="number" min={0} max={line.quantity===''?10000000:Number(line.quantity)} step={1} required inputMode="numeric" placeholder="Escribe 0 o más" disabled={disabled} value={line.trevinoQuantity} onChange={e=>setLines(lines.map((l,k)=>k===i?{...l,trevinoQuantity:e.target.value}:l))}/></label>
 <div className="fullSplitPlaza"><small>Plaza del Audio</small><strong>{line.quantity!==''&&line.trevinoQuantity!==''&&Number(line.trevinoQuantity)<=Number(line.quantity)?(Number(line.quantity)-Number(line.trevinoQuantity)).toLocaleString('es-MX'):'—'}</strong></div>
 </div></div>)}
 {mismatch&&<p role="alert">El reparto no coincide con la captura existente de Plaza. Revisa esa salida antes de guardar.</p>}
 <div aria-live="polite" style={{display:'grid',gap:12,padding:14,borderRadius:12,background:'#f3f5f8',color:'#172033'}}>
 <small>RESUMEN DE APORTACIONES</small>
 <div style={{display:'flex',justifyContent:'space-between',gap:8}}><span>Plaza del Audio</span><strong>{valid?plazaTotal.toLocaleString('es-MX'):'—'} pzas</strong></div>
 <div style={{display:'flex',justifyContent:'space-between',gap:8}}><span>Treviño</span><strong>{valid?trevinoTotal.toLocaleString('es-MX'):'—'} pzas</strong></div>
 <div style={{display:'flex',justifyContent:'space-between',gap:8,borderTop:'1px solid #d5dbe5',paddingTop:12}}><strong>Total FULL</strong><strong style={{fontSize:22}}>{total.toLocaleString('es-MX')} pzas</strong></div>
 </div>
 {revision>0&&<label>Motivo del cambio (opcional)<input maxLength={500} value={reason} disabled={disabled} onChange={e=>setReason(e.target.value)}/></label>}
 <button disabled={disabled||!valid||mismatch}>{disabled?'Guardando…':'Guardar'}</button>
 {revision>0&&splitConfirmed&&<button type="button" disabled={disabled} onClick={()=>{setLines(initial.map(toInput));setEditing(false);}}>Cancelar</button>}
 {error&&<p role="alert">{error}</p>}
 </form>;
}
