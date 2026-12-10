'use client';
import {useRef,useState} from 'react';
import {useRouter} from 'next/navigation';
export default function EditName({id,title}:{id:string;title:string}){
 const router=useRouter(),lock=useRef(false),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 if(!editing)return <button type="button" className="fullQuantityButton" aria-label="Editar nombre" title="Editar nombre" style={{width:36,minWidth:36,padding:6,display:"inline-flex",alignItems:"center",justifyContent:"center"}} onClick={()=>{setError('');setEditing(true);}}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m16 3 5 5-13 13H3v-5L16 3Z"/><path d="m13 6 5 5"/></svg></button>;
 return <form className="fullEditNameForm" onSubmit={async e=>{
  e.preventDefault();if(lock.current)return;const value=String(new FormData(e.currentTarget).get('title')||'').trim();if(!value){setError('Escribe un nombre.');return;}
  lock.current=true;setBusy(true);setError('');
  try{const r=await fetch('/api/full-orders',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({id,title:value,previousTitle:title})});const data=await r.json();if(!r.ok)throw Error(data.error||'No se pudo guardar.');setEditing(false);router.refresh();}
  catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}finally{lock.current=false;setBusy(false);}
 }}><label>Nombre del pedido<input name="title" defaultValue={title} maxLength={160} required disabled={busy} autoFocus/></label><div><button type="submit" disabled={busy}>{busy?'Guardando…':'Guardar'}</button><button type="button" disabled={busy} onClick={()=>setEditing(false)}>Cancelar</button></div>{error&&<p role="alert">{error}</p>}</form>;
}
