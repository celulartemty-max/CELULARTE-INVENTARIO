"use client";
import{useRef,useState}from'react';
import{useRouter}from'next/navigation';
export type BranchOption={id:string;name:string};
type ExitMode='FULL'|'INDEPENDENT'|null;
export default function NewExit({branches,canCreateFull=false,initialFull=false}:{branches:BranchOption[];canCreateFull?:boolean;initialFull?:boolean}){
 const[mode,setMode]=useState<ExitMode>(initialFull&&canCreateFull?'FULL':null),[busy,setBusy]=useState(false),[channel,setChannel]=useState<'MERCADO_LIBRE'|'OTHER'>('OTHER'),[error,setError]=useState(''),router=useRouter(),lock=useRef(false);
 const isFull=mode==='FULL';
 const selectMode=(next:ExitMode)=>{if(lock.current)return;setMode(next);setError('');setChannel('OTHER');};
 if(mode===null)return <div className="newExitChoices" aria-label="Tipo de salida">
  <button type="button" className="newExitChoice" onClick={()=>selectMode('FULL')} disabled={!canCreateFull}><span><strong>Pedido FULL</strong><small>{canCreateFull?'Envíos a Mercado Libre':'Requiere permiso de Salidas'}</small></span><span aria-hidden="true">›</span></button>
  <button type="button" className="newExitChoice" onClick={()=>selectMode('INDEPENDENT')}><span><strong>Salida independiente</strong><small>Salida de mercancía por otro motivo</small></span><span aria-hidden="true">›</span></button>
 </div>;
 return <>
  <div className="newExitFormHeading"><h2>{isFull?'Pedido FULL':'Salida independiente'}</h2><button type="button" className="newExitBack" disabled={busy} onClick={()=>selectMode(null)}>Cambiar tipo</button></div>
  <form key={mode} className="card pad formGrid newExitForm" onSubmit={async e=>{
   e.preventDefault();if(lock.current||!mode)return;const f=new FormData(e.currentTarget);const isOther=channel==='OTHER';
   if(isFull&&!canCreateFull){setError('No tienes permiso de Salidas para iniciar pedidos FULL.');return;}
   lock.current=true;setBusy(true);setError('');
   try{
    const body=isFull?{reference:f.get('reference'),title:f.get('title'),expectedPieces:null}:{action:'create',branchId:f.get('branch'),channel,exitType:'INDEPENDENT_SALE',reason:isOther?f.get('reason'):undefined};
    const r=await fetch(isFull?'/api/full-orders':'/api/exits',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const j=await r.json()as{id?:string;error?:string};if(!r.ok||!j.id)throw Error(j.error||'No se pudo crear la salida.');router.push((isFull?'/salidas/pedidos/':'/salidas/')+j.id);router.refresh();
   }catch(e){setError(e instanceof Error?e.message:'No se pudo crear la salida.');}finally{lock.current=false;setBusy(false);}
  }}>
   {isFull?<><label>Número de pedido / envío de Mercado Libre<input name="reference" type="text" inputMode="numeric" pattern="[0-9]+" onChange={e=>{e.currentTarget.value=e.currentTarget.value.replace(/[^0-9]/g,'');}} maxLength={80} required disabled={busy}/></label><label>Título<input name="title" maxLength={160} required disabled={busy}/></label></>:<>
    <label>Sucursal<select name="branch" required disabled={busy}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <label>Canal<select name="channel" required value={channel} disabled={busy} onChange={e=>setChannel(e.target.value==='MERCADO_LIBRE'?'MERCADO_LIBRE':'OTHER')}><option value="OTHER">Otro</option><option value="MERCADO_LIBRE">Mercado Libre</option></select></label>
    {channel==='OTHER'&&<label>Motivo<input name="reason" required disabled={busy} placeholder="Escribe el motivo de la salida" autoComplete="off"/></label>}
   </>}
   {!isFull&&branches.length===0&&<p role="status">No tienes una sucursal disponible para crear la salida.</p>}
   {error&&<p role="alert">{error}</p>}
   <button disabled={busy||(isFull?!canCreateFull:branches.length===0)}>{busy?'Creando…':isFull?'Crear pedido FULL':'Crear salida'}</button>
  </form>
 </>;
}
