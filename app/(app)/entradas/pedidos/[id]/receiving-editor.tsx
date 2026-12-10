'use client';
import CountBoxTiles from './count-box-tiles';
import {preparePackingUpload} from '@/lib/inventory/packing-upload-file';
import BoxProductChange from './box-product-change';
import PackingColorField from '../packing-color-field';
import Link from 'next/link';
import {receiptTitle} from '@/lib/inventory/receipt-title';
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { z } from 'zod';
import { packingSchema } from '@/lib/inventory/receiving-validation';
import ForeignCartons, { type ForeignCarton } from './foreign-cartons';
import BatchIntake, {type Batch, type PendingCarton} from './batch-intake';
import PackingReview from './packing-review';
import CountGrid from './count-grid';
import RegisteredRecount from './registered-recount';
import {boxDifferences} from '@/lib/inventory/count-comparison';
import CountComparison from './count-comparison';
import FreightAmount from './freight-amount';
import CountAttribution from './count-attribution';
import CountPermissionNotice from './count-permission-notice';
import {SHIPPING_MARKS} from '@/lib/inventory/shipping-marks';
import ReceivingModal from './receiving-modal';
import ReceivingClose from './receiving-close';
import PackingReset from './packing-reset';
import OrderRemoval from './order-removal';
import ReceiptEdit from './receipt-edit';
import RegistrationQueue from '../../../registros/registration-queue';
import type {RegistrationPending} from '@/lib/inventory/system-registration';
type Packing = z.infer<typeof packingSchema>;
type Box = {
    has_differences?:boolean;
    can_count?:boolean;
    display_title?: string;
    id: string;
    order_id: string;
    carton_number: string;
    reference: string;
    shipping: string;
    marking: string;
    product: string;
    counted_at: string | null;
    smart_attempts?:number;
    count_history?:{attempt:number;name:string|null;at:string}[];
    smart_blocked?:boolean;
    counted_by_name?: string | null;
    notes: string;
    color_order?: string[];
};
type Item = {
    product_id?:string|null;product_label?:string;
    id: string;
    carton_id: string;
    model: string;
    color: string;
    counted: number | null;
    expected?: number | null;
};
type Data = {
    canManageReceipt?: boolean;
    canChangeDestination?: boolean;
    removedOrders?: {id:string;created_at:string;product:string;marking:string;shipping:string;received:string;reason:string;actor:string|null}[];
    canRegisterSystem?: boolean;
    registrationRows?:RegistrationPending[];
    registeredBoxIds?:string[];
    registeredRecounts?:{carton_id:string;baseline:{id:string;model:string;color:string;quantity:number}[];draft?:{id:string;quantity:number}[]|null;adjustments?:{model:string;color:string;delta:number}[]|null;completed_at?:string|null}[];
    review: boolean;
    canRecount: boolean;
    orders: {
        id: string;
        reference: string;
    }[];
    session: {
        id: string;
        reference: string;
        arrival_date: string;
        status: string;
        total_boxes: number;
        carrier: string;
        tracking: string;
    };
    boxes: Box[];
    orderBoxOverview: {id:string;order_id:string;carton_number:string;session_id:string|null;counted_at:string|null}[];
    foreign: ForeignCarton[];
    items: Item[];
    pending: PendingCarton[];
    batches: Batch[];
    foreignBoxes: PendingCarton[];
    documents: {
        id: string;
        filename: string;
        order_id: string | null;
        previous?: boolean;
    }[];
    cost: {
        cost: string | null;
        currency: string;
        notes: string;
    } | null;
};
export default function ReceivingEditor({ data, products,initialOrderId,initialBoxId,backHref }: {initialOrderId?:string;initialBoxId?:string;backHref?:string;
    data: Data;
    products: {
        id: string;
        name: string;
    }[];
}) {
    const router = useRouter();
    const [busy, setBusy] = useState(false), [error, setError] = useState(''), [packing, setPacking] = useState<Packing | null>(null), [raw, setRaw] = useState(''), [file, setFile] = useState<File | null>(null), [packingOrder, setPackingOrder] = useState((data.orders.some(o=>o.id===initialOrderId)||data.batches.some(b=>b.id===initialOrderId)||data.boxes.some(b=>b.order_id===initialOrderId)||data.orderBoxOverview?.some(b=>b.order_id===initialOrderId))?initialOrderId! : ''), [active, setActive] = useState<string | null>(data.boxes.some(b=>b.id===initialBoxId&&b.order_id===initialOrderId)?initialBoxId!:null);
    const s = data.session, draft = s.status === 'DRAFT',editable=draft&&(data.canManageReceipt??true);
    const [detailTab, setDetailTab] = useState<'packing'|'count'>(initialOrderId?'count':'packing');
    const [admin,setAdmin]=useState<'title'|'total'|'data'|'product'|null>(null);
    const [reviewVersion, setReviewVersion] = useState(0);
    const [attachmentOptions, setAttachmentOptions] = useState(false);
    const [addingBox, setAddingBox] = useState<string|null>(null);
    const [packingNotice,setPackingNotice] = useState('');
    const [orderNotice,setOrderNotice] = useState('');
    const [countVersion,setCountVersion] = useState(0);
    const [countDirty,setCountDirty] = useState(false);
    const countPanelRef=useRef<HTMLElement|null>(null);
    useEffect(()=>{if(active&&countPanelRef.current){countPanelRef.current.scrollIntoView({behavior:'smooth',block:'start'});}},[active]);
    function selectBox(id:string){if(active===id)return;if(countDirty&&!confirm('Hay cantidades sin guardar. ¿Cambiar de caja y descartarlas?'))return;setCountDirty(false);setActive(id);}

    const [sheetChoice,setSheetChoice]=useState<{file:File|null;names:string[];selected:string}>({file:null,names:[],selected:''});
    const foreignTotal = data.foreignBoxes.length + data.foreign.reduce((n, r) => n + r.carton_count, 0);

    const targetOrder = data.orders.find(o=>o.id===packingOrder);
    const currentBatch=data.batches.find(b=>b.id===packingOrder);
    const currentBoxes=data.boxes.filter(b=>b.order_id===packingOrder).sort((a,b)=>a.carton_number.localeCompare(b.carton_number,'es',{numeric:true})),currentForeign=data.foreignBoxes.filter(b=>b.order_id===packingOrder);
    const allOrderBoxes=(data.orderBoxOverview??[]).filter(b=>b.order_id===packingOrder).sort((a,b)=>a.carton_number.localeCompare(b.carton_number,'es',{numeric:true}));
    const differenceIds=new Set(boxDifferences(currentBoxes,data.items).map(b=>b.id));
    const foreignOrder=currentBoxes.length===0&&(!!currentBatch?.is_foreign||currentForeign.length>0);
    const internalDestination=foreignOrder&&((currentBatch?.marking==='JAPS'&&currentBatch.destination_name==='Plaza del Audio')||(currentBatch?.marking==='PER'&&currentBatch.destination_name==='Treviño'));
    function openOrder(id:string){if(countDirty&&!confirm('Hay cantidades sin guardar. ¿Cambiar de pedido?'))return;setCountDirty(false);setAdmin(null);setPackingOrder(id);setPacking(null);setRaw('');setFile(null);setActive(null);setError('');const ownIds=new Set(data.boxes.filter(b=>b.order_id===id).map(b=>b.id));setDetailTab(data.items.some(i=>ownIds.has(i.carton_id))?'count':'packing');window.scrollTo({top:0,behavior:'smooth'})}
    function back(){if((countDirty||packing)&&!confirm('¿Regresar? Guarda tu avance antes de salir.'))return;setCountDirty(false);setAdmin(null);if(active){setActive(null);setError('');return;}if(backHref){router.push(backHref);return;}setPackingOrder('');setActive(null);setPacking(null);setRaw('');setFile(null);setError('')}
    async function saveBatch(value:Record<string,unknown>) {setBusy(true);setError('');try{await act(value);router.refresh();return true}catch(e){setError(e instanceof Error?e.message:'No se pudo guardar');return false}finally{setBusy(false)}}
    async function act(body: Record<string, unknown>) { const r = await fetch('/api/receiving', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: s.id, ...body }) }); const j = await r.json(); if (!r.ok)
        throw new Error(j.error);
        return j; }
    async function run(work: () => Promise<void>) { setBusy(true); setError(''); try {
        await work();
        setAdmin(null);
        router.refresh();
    }
    catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo guardar');
    }
    finally {
        setBusy(false);
    } }
    async function upload(f: File, owner: {
        orderId?: string;
        sessionId?: string;
    }) { const form = new FormData(); form.set('file', await preparePackingUpload(f)); for (const [k, v] of Object.entries(owner))
        form.set(k, v); const r = await fetch('/api/receiving/documents', { method: 'POST', body: form }); const j = await r.json(); if (!r.ok)
        throw new Error(j.error); }
    function manual() { const p: Packing = { reference: targetOrder?.reference ?? '', warnings: [], boxes: [{ number: '1', items: [{ model: '', color: '', expected: null }] }] }; setReviewVersion(v => v + 1); setPacking(p); setRaw(JSON.stringify(p, null, 2)); setFile(null); }
    function editPacking(p: Packing) { setPacking(p); setRaw(JSON.stringify(p, null, 2)); }
    return <main className="receivingOrders"><header>{packingOrder?<><button className="receivingBackToOrders" disabled={busy} onClick={back}>← {active?"Volver al pedido":backHref?"Volver a pedidos":"Todos los pedidos"}</button><h1>{currentBatch?.product||currentBoxes[0]?.product||currentForeign[0]?.product||'Pedido'}</h1><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(110px,1fr))',gap:8,marginTop:12}}>{[['Sucursal',currentBatch?.destination_name||currentBatch?.marking||currentBoxes[0]?.marking||currentForeign[0]?.marking||'—'],['Recibidas',currentBatch?.received_here??currentBoxes.length+currentForeign.length],['Pendientes',currentBatch?.remaining??allOrderBoxes.filter(b=>!b.session_id).length]].map(([label,value])=><div className="card" key={label} style={{padding:'10px 12px'}}><small className="receivingMuted">{label}</small><div style={{fontWeight:700,fontSize:18}}>{value}</div></div>)}</div><p>{currentBatch?.shipping||currentBoxes[0]?.shipping||currentForeign[0]?.shipping}</p></>:<><Link className="receivingBackToOrders" href={backHref??"/entradas/pedidos"}>← {backHref?"Volver a pedidos":"Recepciones"}</Link><h1>{receiptTitle(s.arrival_date,s.total_boxes)}</h1><p>{s.total_boxes} cajas recibidas · <b>{data.boxes.length+foreignTotal} identificadas</b> · Faltan {Math.max(0,s.total_boxes-data.boxes.length-foreignTotal)}</p><progress aria-label="Cajas identificadas" value={data.boxes.length+foreignTotal} max={s.total_boxes}/><div style={{marginTop:16}}><p><b>Cajas contabilizadas: {data.boxes.filter(b=>!!b.counted_at).length} / {Math.max(0,s.total_boxes-foreignTotal)}</b> · Faltan {Math.max(0,s.total_boxes-foreignTotal-data.boxes.filter(b=>!!b.counted_at).length)} por contar</p><progress aria-label="Cajas contabilizadas" value={data.boxes.filter(b=>!!b.counted_at).length} max={Math.max(1,s.total_boxes-foreignTotal)} style={{accentColor:'#16834b'}}/>{foreignTotal>0&&<small>{foreignTotal} cajas ajenas excluidas del conteo</small>}</div></>}</header>
 {error && <div className="card pad" role="alert" style={{ color: '#b42318' }}>{error}</div>}
 {packingOrder&&<h2 className="receivingOrderTag">{currentBatch?.marking||currentBoxes[0]?.marking||currentForeign[0]?.marking}{(currentBatch?.display_title||currentBoxes[0]?.display_title)&&` · ${currentBatch?.display_title||currentBoxes[0]?.display_title}`}</h2>}
  {packingOrder&&((data.canRecount&&draft)||(data.review&&editable))&&<details className="card" style={{padding:12}}><summary style={{cursor:'pointer',fontWeight:600}}>⚙ Administrar</summary><div className="actions" style={{marginTop:12,flexWrap:'wrap'}}>{data.canRecount&&draft&&<button type="button" disabled={busy} onClick={()=>setAdmin('title')}>Editar título</button>}{data.review&&editable&&allOrderBoxes.length>0&&<button type="button" disabled={busy} onClick={()=>setAdmin('total')}>Modificar total de cajas</button>}{data.review&&editable&&<button type="button" disabled={busy} onClick={()=>setAdmin('data')}>Editar datos del pedido</button>}{data.canRecount&&draft&&!foreignOrder&&!currentBatch?.is_foreign&&!currentBatch?.is_mixed&&<button type="button" disabled={busy} onClick={()=>setAdmin('product')}>Cambiar producto de cajas</button>}{packingOrder&&data.review&&editable&&<div className="actions"><OrderRemoval key={packingOrder} sessionId={s.id} orderId={packingOrder} busy={busy} onDone={received=>{setPackingOrder('');setActive(null);setAddingBox(null);setPacking(null);setRaw('');setFile(null);setPackingNotice('');setError('');setOrderNotice(`Pedido anulado. ${received} cajas quedaron pendientes de identificar de nuevo. El total recibido no cambió.`);router.refresh()}}/></div>}
</div></details>}
{packingOrder&&data.canRecount&&draft&&admin==='title'&&<ReceivingModal title="Editar título" busy={busy} onClose={()=>setAdmin(null)}><form key={packingOrder+':'+currentBatch?.display_title} className="receivingCompactForm" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);run(()=>act({action:'setOrderTitle',orderId:packingOrder,title:f.get('title')}))}}><label className="receivingField">Título<input name="title" maxLength={80} defaultValue={currentBatch?.display_title||''} placeholder="MERCADOLIBRE, TREVIÑO TIENDA…"/></label><button disabled={busy}>Guardar título</button></form></ReceivingModal>}
{packingOrder&&data.review&&editable&&allOrderBoxes.length>0&&admin==='total'&&<ReceivingModal title="Modificar total de cajas" busy={busy} onClose={()=>setAdmin(null)}><form key={packingOrder+':'+allOrderBoxes.length} className="receivingCompactForm" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const total=Number(f.get('total'));if(confirm('¿Modificar el total esperado a '+total+' cajas? Las cajas recibidas se conservan.'))run(async()=>{await act({action:'resizeOrder',orderId:packingOrder,total});setOrderNotice('Total de cajas actualizado.')})}}><label className="receivingField">Total de cajas del pedido<input name="total" type="number" min={Math.max(1,allOrderBoxes.filter(b=>b.session_id).length)} max={1000} required defaultValue={allOrderBoxes.length}/></label><p>{allOrderBoxes.filter(b=>b.session_id).length} recibidas · {allOrderBoxes.filter(b=>!b.session_id).length} pendientes</p><button disabled={busy}>Guardar total</button></form></ReceivingModal>}
{data.review&&editable&&admin==='data'&&<ReceivingModal title="Editar datos del pedido" busy={busy} onClose={()=>setAdmin(null)}><form key={packingOrder+':'+currentBatch?.marking+':'+currentBatch?.supplier} className="receivingCompactForm" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);run(async()=>{await act({action:'editOrder',orderId:packingOrder,marking:f.get('marking'),supplier:f.get('supplier')});setPacking(null);setActive(null)})}}><label className="receivingField">Shipping Mark<select name="marking" required defaultValue={currentBatch?.marking}>{SHIPPING_MARKS.map(mark=><option key={mark}>{mark}</option>)}</select></label><label className="receivingField">Proveedor (opcional)<input name="supplier" maxLength={160} defaultValue={currentBatch?.supplier||''}/></label><p className="receivingMuted">Se aplica a todas las cajas del pedido. No cambia ni borra cantidades contadas.</p><button className="receivingSave" disabled={busy}>Guardar datos del pedido</button></form></ReceivingModal>}{packingOrder&&data.canRecount&&draft&&!foreignOrder&&!currentBatch?.is_foreign&&!currentBatch?.is_mixed&&admin==='product'&&<ReceivingModal title="Cambiar producto de cajas" busy={busy} onClose={()=>setAdmin(null)}><BoxProductChange key={packingOrder} sessionId={s.id} orderId={packingOrder} boxes={currentBoxes} products={products} onDone={()=>{setAdmin(null);setPackingOrder('');setPacking(null);setRaw('');setActive(null);setOrderNotice('Producto corregido. Los números de caja, packing list y conteos se conservaron.')}}/></ReceivingModal>}

 {orderNotice&&<p role="status">{orderNotice}</p>}
  {!packingOrder&&<>
 {data.canRecount&&draft&&<ReceiptEdit sessionId={s.id} total={s.total_boxes} boxes={[...data.boxes,...data.foreignBoxes]} orders={data.batches.filter(b=>b.received_here>0)}/>}
 {data.canRecount && <section className="card pad receivingFreight"><div className="receivingFreightTop"><div><h2>Flete y comprobante</h2><p>{s.arrival_date} · {s.carrier||'Sin transportista'} · Guía: {s.tracking||'—'}</p></div><div className="receivingFreightAmount"><small>Monto del flete</small><strong>{data.cost?.cost != null ? new Intl.NumberFormat('es-MX',{style:'currency',currency:data.cost.currency}).format(Number(data.cost.cost)) : 'Sin monto'}</strong><span>{data.cost?.currency||'MXN'}</span></div></div>
 <FreightAmount sessionId={s.id} cost={data.cost?.cost??null} currency={data.cost?.currency||'MXN'}/>
 {draft&&<div className="receivingFreightUploads"><div className="receivingAttachmentPicker"><button type="button" className="receivingSecondary" aria-expanded={attachmentOptions} aria-controls="freight-attachment-options" disabled={busy} onClick={()=>setAttachmentOptions(v=>!v)}>📎 Adjuntar comprobante</button>{attachmentOptions&&<div id="freight-attachment-options" className="receivingAttachmentOptions" role="group" aria-label="Origen del comprobante">{([{title:'Cámara',icon:'📷',accept:'image/*',camera:true},{title:'Foto',icon:'🖼️',accept:'image/*',camera:false},{title:'Archivo',icon:'📄',accept:'.pdf,.png,.jpg,.jpeg',camera:false}]).map(option=><label className="receivingUploadChoice" key={option.title}><span>{option.icon} {option.title}</span><input aria-label={option.title} type="file" accept={option.accept} capture={option.camera?'environment':undefined} disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(f){setAttachmentOptions(false);run(()=>upload(f,{sessionId:s.id}))}e.target.value=''}}/></label>)}<button type="button" className="receivingSecondary" onClick={()=>setAttachmentOptions(false)}>Cancelar</button></div>}</div><small>{busy?'Subiendo comprobante…':'Foto o PDF · hasta 2 MB'}</small></div>}
 {data.cost?.notes&&<p>{data.cost.notes}</p>}{data.documents.filter(d=>!d.order_id).map(d=>data.canRecount?<a className="receivingFreightFile" key={d.id} href={`/api/receiving/documents?id=${d.id}`}>📄 {d.filename} · Ver comprobante</a>:<span key={d.id}>📄 Comprobante guardado</span>)}</section>}
 <BatchIntake canChangeDestination={data.canChangeDestination===true} comparisonData={data.review?{boxes:data.boxes,items:data.items}:undefined} batches={data.batches} pending={data.pending} products={products} busy={busy} draft={data.review&&editable} save={saveBatch} onOpen={openOrder} error={error}/>
 {data.foreign.length>0&&<details className="card pad"><summary>Registros ajenos anteriores</summary><ForeignCartons rows={data.foreign} editable={data.review&&editable} busy={busy} save={saveBatch} voidRecord={id=>run(async()=>{await act({action:'voidForeign',recordId:id})})}/></details>}
 {data.review&&!!data.removedOrders?.length&&<details className="card pad"><summary>Pedidos anulados · historial ({data.removedOrders.length})</summary>{data.removedOrders.map(order=><article key={order.id}><p><b>{order.product}</b> · {order.marking} · {order.shipping} · {order.received} cajas</p><p>{order.reason}</p><small>{order.actor||'Usuario registrado'} · {new Date(order.created_at).toLocaleDateString('es-MX',{timeZone:'America/Monterrey'})}</small></article>)}</details>}
 </>}
 {packingOrder&&<>{currentBatch&&['PER','JAPS'].includes(currentBatch.marking)&&<CountPermissionNotice key={packingOrder} orderId={packingOrder} mark={currentBatch.marking} destinationName={currentBatch.destination_name} allowed={currentBatch.can_count} state={currentBatch.count_request}/>}{foreignOrder&&!internalDestination?<section className="card pad"><h2>Cajas ajenas · solo registro</h2><p>No requieren packing list ni conteo.</p><p>Números recibidos: {currentForeign.map(b=>b.carton_number).join(', ')||'—'}</p></section>:<>
  {data.review&&<div className="receivingTabs" aria-label="Trabajo del pedido"><button aria-pressed={detailTab==='packing'} onClick={()=>setDetailTab('packing')}>▤ Packing list</button><button disabled={foreignOrder} aria-pressed={detailTab==='count'} onClick={()=>setDetailTab('count')}>▦ Contar piezas</button></div>}
 {data.canRegisterSystem&&<RegistrationQueue compact rows={(data.registrationRows??[]).filter(r=>r.id===packingOrder)} buttonLabel="✓ Registrar entrada"/>}
 {!!currentBoxes.length&&currentBoxes.every(b=>data.registeredBoxIds?.includes(b.id))&&<p className="registrationSuccess" role="status">✓ Registrado en sistema</p>}
 <div hidden={data.review&&detailTab!=='packing'}>
 {internalDestination&&<p className="card pad" role="status">Packing list para {currentBatch?.destination_name}. Aquí solo preparas el documento. El conteo y el registro se harán en destino después de confirmar la llegada física.</p>}
 {data.review && editable && <>
 <section key={`${packingOrder}:${countVersion}`} className="card pad"><h2>Packing list</h2><p>Sube el archivo de este pedido o captura su contenido.</p>
 <PackingReset key={packingOrder} orderId={packingOrder} sessionId={s.id} busy={busy} onDone={()=>{setPacking(null);setRaw('');setFile(null);setActive(null);setAddingBox(null);setCountVersion(v=>v+1);setPackingNotice('Contenido retirado. Ya puedes cargar el packing list correcto en este mismo pedido.');router.refresh()}}/>
 {packingNotice&&<p role="status">{packingNotice}</p>}
 <label>Excel hasta 20 MB · imagen hasta 2 MB<input type="file" accept=".xlsx,.png,.jpg,.jpeg" disabled={busy} onChange={e => { setFile(e.target.files?.[0] ?? null); setPacking(null); }}/></label>
 {file&&file.size>2*1024*1024&&/\.xlsx$/i.test(file.name)&&<small>Se preparará una copia de lectura sin fotos; tu archivo original no cambia.</small>}
 {file&&sheetChoice.file===file&&sheetChoice.names.length>1&&<label className="receivingField">Hoja del pedido<select disabled={busy} value={sheetChoice.selected} onChange={e=>{setSheetChoice({...sheetChoice,selected:e.target.value});setPacking(null)}}><option value="">Selecciona una hoja…</option>{sheetChoice.names.map(name=><option key={name}>{name}</option>)}</select><small>Solo se leerá la hoja elegida.</small></label>}
 <div className="actions"><button disabled={busy || !file || !targetOrder || (sheetChoice.file===file&&sheetChoice.names.length>1&&!sheetChoice.selected)} onClick={() => run(async () => { const f = new FormData(); f.set('file', await preparePackingUpload(file!)); if(sheetChoice.file===file&&sheetChoice.selected)f.set('sheet',sheetChoice.selected); const r = await fetch('/api/receiving/interpret', { method: 'POST', body: f }); const j = await r.json(); if(r.status===409&&Array.isArray(j.sheets)){setSheetChoice({file,names:j.sheets,selected:''});setPacking(null);return} if (!r.ok)
            throw new Error(j.error); setReviewVersion(v => v + 1); setPacking(j); setRaw(JSON.stringify(j, null, 2)); })}>{busy ? 'Procesando…' : file&&/\.xlsx$/i.test(file.name)?'Leer Excel':'Leer packing list con IA'}</button><button disabled={busy || !targetOrder} onClick={manual}>Capturar sin archivo</button></div>
 {error&&<p className="receivingError" role="alert">{error}</p>}
 {packing && <form className="formGrid receivingPackingForm" noValidate onSubmit={e => { e.preventDefault(); const form = new FormData(e.currentTarget); run(async () => { if(form.get('confirmPacking')!=='on')throw new Error('Marca la casilla de confirmación antes de guardar.'); const p = packingSchema.parse(JSON.parse(raw)); if(p.boxes.some(b=>!b.number.trim()))throw new Error('Revisa los números de caja: no pueden estar vacíos.'); if(currentBatch?.is_mixed&&p.boxes.some(b=>b.items.some(l=>!l.productId)))throw new Error('Asigna el producto del catálogo a todas las líneas del pedido mixto antes de confirmar.'); if(!targetOrder)throw new Error('Selecciona el pedido.'); p.reference = targetOrder.reference; const j = await act({ action: 'packing', orderId: targetOrder.id, packing: p, documentReference: String(form.get('reference')||'') }); setPacking(null); setRaw(''); if (file) {
                try {
                    await upload(file, { orderId: j.orderId });
                }
                catch {
                    throw new Error('Contenido guardado en el pedido, pero el archivo no se adjuntó. Puedes volver a adjuntarlo en la sección de documentos del pedido.');
                }
            } setFile(null); setOrderNotice('✓ Packing list guardado correctamente.'); if(!foreignOrder){setDetailTab('count');setActive(null);setCountVersion(v=>v+1);} window.scrollTo({top:0,behavior:'smooth'}); }); }}>
 <h3>Revisar y confirmar</h3>{packing.warnings.length > 0 && <details className="packingWarnings"><summary>{packing.warnings.length} avisos de la lectura · revisar antes de confirmar</summary>{packing.warnings.map((w, i) => <p key={i}>{w.replace(/expected\s*:\s*null/gi, 'cantidad de referencia vacía')}</p>)}</details>}
 <label>Referencia leída en el documento (verifica que sea el pedido correcto)<input name="reference" defaultValue={packing.reference} maxLength={160}/></label>
 <PackingReview key={reviewVersion} packing={packing} busy={busy} onChange={editPacking} products={products} mixed={currentBatch?.is_mixed}/>
 <details><summary>Corregir lectura o captura manual</summary><p>Edita las cajas y líneas. expected puede ser null si no hay cantidad de referencia. Si no se entiende el archivo, no confirmes: revisémoslo juntos.</p><textarea aria-label="Detalle del packing list" rows={14} style={{ fontFamily: 'monospace', width: '100%' }} value={raw} onChange={e => setRaw(e.target.value)}/><button type="button" onClick={() => { try {
                setPacking(packingSchema.parse(JSON.parse(raw)));
                setReviewVersion(v => v + 1);
                setError('');
            }
            catch {
                setError('Revisa la estructura del detalle. No se ha importado nada.');
            } }}>Actualizar vista previa</button></details>
 <label><input type="checkbox" name="confirmPacking" required/> Confirmo que el contenido corresponde al pedido seleccionado y a sus números de caja. Las cantidades contadas seguirán vacías.</label>{error&&<p className="receivingError" role="alert">{error}</p>}<button type="submit" disabled={busy}>{busy?'Guardando contenido…':'Confirmar contenido para este pedido'}</button>
 </form>}
 </section>
 </>}
 {data.review&&<section className="card pad"><h2>Archivos del pedido</h2>{data.documents.filter(d=>d.order_id===packingOrder&&!d.previous).map(d=><p key={d.id}>{data.canRecount?<a href={`/api/receiving/documents?id=${d.id}`}>{d.filename} · Descargar</a>:<span>Archivo guardado · Solo Máster puede descargarlo</span>}</p>)}{data.documents.some(d=>d.order_id===packingOrder&&d.previous)&&<details><summary>Archivos anteriores · no vigentes</summary>{data.documents.filter(d=>d.order_id===packingOrder&&d.previous).map(d=><p key={d.id}>{data.canRecount?<a href={`/api/receiving/documents?id=${d.id}`}>{d.filename}</a>:<span>Archivo anterior · Solo Máster</span>}</p>)}</details>}{draft&&<form className="receivingCompactForm" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget).get('document');if(f instanceof File)run(()=>upload(f,{orderId:packingOrder}))}}><label className="receivingField">Adjuntar original (Excel, PDF o imagen)<input name="document" type="file" required accept=".xlsx,.pdf,.png,.jpg,.jpeg" disabled={busy}/></label><button disabled={busy}>Adjuntar archivo</button></form>}</section>}
 </div>
 <div key={countVersion} hidden={foreignOrder||(data.review&&detailTab!=='count')}>
 {data.review&&<CountComparison boxes={currentBoxes} items={data.items} busy={busy} onOpenBox={selectBox}/>}
 <section className="card pad"><h2>Conteo</h2><p>Cuenta físicamente. Vacío significa sin contar; 0 significa que no llegó ninguna pieza.</p><CountBoxTiles boxes={allOrderBoxes.map(b=>{const here=b.session_id===s.id;return {id:b.id,number:b.carton_number,counted:!!b.counted_at,difference:here&&(differenceIds.has(b.id)||currentBoxes.some(x=>x.id===b.id&&x.has_differences)),missing:!b.session_id,current:here,href:!here&&b.session_id?`/entradas/pedidos/${b.session_id}?order=${encodeURIComponent(packingOrder)}&box=${encodeURIComponent(b.id)}${backHref?'&back='+encodeURIComponent(backHref):''}`:undefined}})} active={active} disabled={busy} onSelect={selectBox}/><p className="receivingMuted">Selecciona una caja recibida para contarla. Las de otra recepción abren su conteo allí; las faltantes están bloqueadas.</p>{currentBoxes.map(b => <article key={`${b.id}:${b.counted_at||'draft'}`} hidden={active!==b.id} ref={node=>{if(active===b.id)countPanelRef.current=node;}} className="card pad" style={{scrollMarginTop:24,borderColor:active===b.id?'#b8cbea':undefined,boxShadow:active===b.id?'0 8px 28px rgba(22,75,145,.08)':undefined}}><h3>Caja {b.carton_number}</h3><p>{b.product} · {b.shipping} · {b.marking} · {b.counted_at?'Contada':'Pendiente de conteo'}</p><CountAttribution name={b.counted_by_name} at={b.counted_at}/>{!!b.count_history?.length&&<div className="receivingMuted" style={{marginBottom:16}}>{b.count_history.map((h,i)=><div key={i}><strong>{h.attempt===1?'Conteo inicial':h.attempt===2?'Reconteo':`Intento ${h.attempt}`}:</strong> {h.name||'Usuario no disponible'} · {new Date(h.at).toLocaleString('es-MX',{timeZone:'America/Monterrey'})}</div>)}</div>}{!(data.registeredBoxIds?.includes(b.id) && data.registeredRecounts?.some(r=>r.carton_id===b.id)) && <form className="formGrid" onChange={()=>setCountDirty(true)} onSubmit={e => { e.preventDefault(); if(b.can_count===false)return; const f = new FormData(e.currentTarget); const items = data.items.filter(l => l.carton_id === b.id); const saving = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'draft'; if (!saving && items.some(l => f.get(l.id) === '')) {
                setError('Captura todas las cantidades; usa 0 donde no haya piezas.');
                return;
            } if (!saving && b.smart_blocked){setError('Caja bloqueada. Avisa a tu encargado.');return;} if (!saving && b.smart_attempts===2){setError('Selecciona Confirmar conteo.');return;} if (!saving && !confirm((b.smart_attempts??0)===0?'¿Terminar conteo?':'¿Terminar reconteo?'))
                return; run(async () => { await act({ action: saving ? 'saveCount' : 'smartCount', boxId: b.id, lines: items.map(l => ({ id: l.id, quantity: f.get(l.id) === '' ? null : Number(f.get(l.id)) })), notes: f.get('notes') }); if (!saving)
                setActive(null); }); }}>
 {b.smart_blocked&&<p role="alert">🔒 Conteo bloqueado por patrón inusual. Avisa a tu encargado.</p>}
 {b.smart_attempts===1&&!b.smart_blocked&&!b.counted_at&&<p role="status">Segundo intento: vuelve a contar físicamente. Las cantidades del packing siguen ocultas.</p>}
 {(b.smart_attempts??0)>=2&&!b.smart_blocked&&!b.counted_at&&<p role="status">Tercer intento asistido: revisa las cantidades esperadas que aparecen en las variantes con diferencias. Puedes modificar todas las cantidades antes de confirmar.</p>}
 {b.smart_blocked&&data.canRecount&&<button type="button" disabled={busy} onClick={()=>run(async()=>{await act({action:'approveSmartCount',boxId:b.id})})}>Máster: autorizar revisión</button>}
 {!data.items.some(l=>l.carton_id===b.id)&&<p>Esta caja aún no tiene contenido registrado. Agrega el packing list arriba o captura sus modelos/colores abajo; las cantidades empiezan vacías.</p>}
 {b.can_count===false&&<p role="status" className="receivingMuted">Solo {b.marking==='JAPS'?'Audio (JAPS)':'Treviño (PER)'} puede contar esta caja. Vista de consulta.</p>}
 <CountGrid items={data.items.filter(l=>l.carton_id===b.id)} colorOrder={b.color_order} disabled={b.can_count===false||!!b.counted_at||!!b.smart_blocked||busy||!draft} showReference={(data.review&&!!b.counted_at)||(!b.counted_at&&(b.smart_attempts??0)>=2&&!b.smart_blocked)} onAdd={()=>setAddingBox(b.id)} onAddCombination={(model,color)=>run(async()=>{await act({action:'addItem',boxId:b.id,model,color})})}/>
 <label>Observaciones<textarea name="notes" maxLength={2000} defaultValue={b.notes} disabled={b.can_count===false||!!b.counted_at || !draft || busy}/></label>{b.can_count!==false&&!b.counted_at && draft && <div className="actions"><button disabled={busy || !data.items.some(l=>l.carton_id===b.id)} value="draft" formNoValidate>Guardar avance</button>{(b.smart_attempts??0)<2?<button disabled={busy || !!b.smart_blocked || !data.items.some(l=>l.carton_id===b.id)}>{(b.smart_attempts??0)===0?'Terminar conteo':'Terminar reconteo'}</button>:<button type="button" disabled={busy||!!b.smart_blocked} onClick={e=>{const form=e.currentTarget.form;if(!form||!form.reportValidity()||!confirm('¿Confirmas que estas son las cantidades físicas reales? Se guardarán las diferencias si las hay.'))return;const f=new FormData(form);const items=data.items.filter(l=>l.carton_id===b.id);run(async()=>{await act({action:'smartCount',boxId:b.id,mode:'real',lines:items.map(l=>({id:l.id,quantity:Number(f.get(l.id))})),notes:f.get('notes')})})}}>Confirmar conteo</button>}</div>}
 </form>}
 {active===b.id && !!b.counted_at && data.registeredBoxIds?.includes(b.id) && <RegisteredRecount boxId={b.id} recount={data.registeredRecounts?.find(r=>r.carton_id===b.id)} master={data.canRecount} canCount={b.can_count!==false} busy={busy} onAction={(action,lines)=>run(async()=>{await act({action,boxId:b.id,lines})})}/>}
 {active === b.id && b.counted_at && draft && data.canRecount && b.can_count!==false && !data.registeredBoxIds?.includes(b.id) && <button disabled={busy} onClick={() => { if (confirm('¿Autorizar reconteo? Se conservarán las cantidades para corregir solo lo necesario y el conteo anterior quedará en auditoría. Vuelve a terminar el conteo para confirmar los cambios.'))
            run(async () => { await act({ action: 'reopenBox', boxId: b.id }); }); }}>Autorizar reconteo</button>}
 </article>)}</section>
 </div>
 </>}
 </>}
 {!packingOrder&&data.review&&(data.canManageReceipt??true) && <ReceivingClose canRegisterSystem={data.canRegisterSystem} sessionId={s.id} status={s.status} total={s.total_boxes} boxes={data.boxes} foreignTotal={foreignTotal} busy={busy} onReview={openOrder} onClose={() => { if (confirm('¿Finalizar esta recepción? El conteo quedará cerrado. Las cajas de otras sucursales seguirán su proceso por separado.')) run(async () => { await act({ action: 'close' }); }); }} onPos={() => { if (confirm('¿Confirmas que registraste esta recepción en el sistema?')) run(async () => { await act({ action: 'pos' }); }); }}/>}
 {addingBox&&<ReceivingModal title={`Añadir modelo · Caja ${currentBoxes.find(b=>b.id===addingBox)?.carton_number||''}`} busy={busy} onClose={()=>setAddingBox(null)}><form className="receivingCompactForm" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);run(async()=>{await act({action:'addItem',boxId:addingBox,model:f.get('model'),color:f.get('color')});setAddingBox(null)})}}><label className="receivingField">Modelo<input name="model" required maxLength={160} placeholder="Ej. SAM A36"/></label><PackingColorField disabled={busy} colors={data.items.filter(item=>currentBoxes.some(box=>box.id===item.carton_id)).map(item=>item.color)}/><p className="receivingMuted">Se añadirá solo a esta caja, con la cantidad vacía.</p><button className="receivingSave" disabled={busy}>{busy?'Añadiendo…':'Añadir modelo'}</button><button type="button" className="receivingSecondary" disabled={busy} onClick={()=>setAddingBox(null)}>Cancelar</button></form></ReceivingModal>}
 </main>;
}
