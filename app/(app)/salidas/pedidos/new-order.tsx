'use client';
import { useRef,useState } from 'react';
import { useRouter } from 'next/navigation';
export default function NewOrder(){
 const router=useRouter(),lock=useRef(false);const[busy,setBusy]=useState(false),[error,setError]=useState('');
 return <form className="card pad formGrid" onSubmit={async e=>{
  e.preventDefault();if(lock.current)return;const form=new FormData(e.currentTarget);
  lock.current=true;setBusy(true);setError('');
  try{const r=await fetch('/api/full-orders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reference:form.get('reference'),title:form.get('title'),expectedPieces:form.get('expected')?Number(form.get('expected')):null})});const j=await r.json();if(!r.ok)throw Error(j.error);router.push('/salidas/pedidos/'+j.id);router.refresh();}
  catch(e){setError(e instanceof Error?e.message:'No se pudo crear.');}finally{lock.current=false;setBusy(false);}
 }}><h2>Nuevo pedido FULL</h2><label>Número de pedido / envío de Mercado Libre<input name="reference" type="text" inputMode="numeric" pattern="[0-9]+" onChange={e=>{e.currentTarget.value=e.currentTarget.value.replace(/[^0-9]/g,'');}} maxLength={80} required disabled={busy} placeholder="Ej. 81544435"/></label><label>Título<input name="title" maxLength={160} required disabled={busy} placeholder="Ej. FULL · Fundas y micas"/></label><label>Total de piezas en Mercado Libre (opcional)<input name="expected" type="number" min={1} max={10000000} step={1} inputMode="numeric" disabled={busy}/></label>{error&&<p role="alert">{error}</p>}<button disabled={busy}>{busy?'Creando…':'Crear pedido'}</button></form>;
}
