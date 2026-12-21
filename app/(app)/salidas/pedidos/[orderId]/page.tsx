import '../../full-orders.css';
import './final-count.css';
import Link from 'next/link';
import InlineQuantity,{AddProduct} from './inline-quantity';
import {sql} from '@/lib/db';
import EditName from './edit-name';
import FinalCount from './final-count';
import RegistrationQueue from '../../../registros/registration-queue';
import {finalCountView} from '@/lib/inventory/full-final-count';
import {registrationPending} from '@/lib/inventory/system-registration';
import {fullReviewData} from '@/lib/inventory/full-review';
import {AdjustTarget,ShippingAction,DeletePendingOrder} from '../workflow-controls';
import { requireUser,getAuthorizedBranchIds,hasModulePermission } from '@/lib/auth/authorization';
import { fullOrderRows,fullOrderProducts,fullOrderStatus } from '@/lib/inventory/full-orders';
export default async function Page({params,searchParams}:{params:Promise<{orderId:string}>;searchParams:Promise<{close?:string}>}){
 const user=await requireUser(),{orderId}=await params,rows=await fullOrderRows(user,orderId);
 if(!rows.length)return <p>Pedido no disponible para tus sucursales.</p>;
 const [products,final,review,allowed,canRegister]=await Promise.all([fullOrderProducts(user,orderId),finalCountView(user,orderId),fullReviewData(user,orderId),getAuthorizedBranchIds(user),hasModulePermission(user,'REGISTRO_SISTEMA')]);
 const editableIds=rows.filter(r=>!r.shipped_at&&!r.waived_at&&!r.pos_registered_at&&['DRAFT','CLOSED','PENDING_POS'].includes(r.status)&&(allowed===null||allowed.includes(r.branch_id))).map(r=>r.movement_id);
 const editableLines=editableIds.length?await sql`SELECT l.id::text,l.movement_id::text,l.product_id::text,p.name product,l.quantity::int FROM exit_lines l JOIN products p ON p.id=l.product_id WHERE l.movement_id=ANY(${editableIds}::uuid[]) AND NOT EXISTS(SELECT 1 FROM full_exit_reviews v WHERE v.movement_id=l.movement_id) ORDER BY p.name,l.id`:[];
 const catalog=await sql`SELECT id::text,name FROM products WHERE status::text='ACTIVE' ORDER BY name`;
 const order=rows[0],total=final?.total??rows.reduce((n,r)=>n+(r.status==='CANCELLED'?0:r.pieces),0);
 const expected=order.expected_pieces,difference=expected===null?null:total-expected;
 const pending=canRegister?(await registrationPending(user)).filter(r=>r.kind==='FULL_ADJUSTMENT'&&r.id===orderId):[];
 const plaza=new Map<string,number>();for(const l of review.lines)if(l.product_id)plaza.set(l.product_id,(plaza.get(l.product_id)??0)+l.quantity);
 const draftIds=rows.filter(r=>review.canClose&&r.branch==='Treviño'&&r.status==='DRAFT'&&!r.waived_at).map(r=>r.movement_id);
 const draftLines=draftIds.length?await sql`SELECT product_id::text,sum(quantity)::int quantity FROM exit_lines WHERE movement_id=ANY(${draftIds}::uuid[]) GROUP BY product_id`:[];
 const draftTotals=new Map<string,number>(draftLines.map(l=>[String(l.product_id),Number(l.quantity)] as const));
 const initial=final?.lines.filter(l=>l.final_quantity>0).map(l=>({productId:l.product_id,quantity:l.final_quantity}))??[...new Set([...draftTotals.keys(),...plaza.keys()])].map(productId=>({productId,quantity:(draftTotals.get(productId)??0)+(plaza.get(productId)??0)}));
 const legacy=rows.some(r=>r.branch==='Treviño'&&(r.pos_registered_at||(!r.waived_at&&r.status!=='DRAFT')));
 const closing=(await searchParams).close==='1'&&!order.shipped_at&&review.canClose;
 const detailHref='/salidas/pedidos/'+orderId;
 const finishBranches=rows.filter(r=>!r.waived_at&&r.status==='DRAFT'&&r.pieces===0&&(allowed===null||allowed.includes(r.branch_id))&&!(final&&r.branch==='Treviño'));
 if(closing)return <div className="fullWorkspace fullOrderDetail">
  <Link href={detailHref}>← Volver al pedido</Link>
  <header className="fullOrderHeading"><small>FULL #{order.reference}</small><h1>Cerrar FULL</h1><p>{order.title}</p></header>
  {!legacy&&<section className="card fullOrderBranch"><FinalCount key={final?.revision??0} orderId={orderId} revision={final?.revision??0} initial={initial} products={review.products}/>{final?.stale&&<p role="alert">Requiere revisión: cambió la aportación de Plaza.</p>}</section>}
  {legacy&&<p>Este pedido conserva una salida anterior de Treviño. No se generará otro ajuste para evitar duplicarlo.</p>}
  {legacy&&<section className="card fullOrderBranch fullFinishPanel">
  {finishBranches.length>0&&<><small>Confirma únicamente las sucursales sin aportación para finalizar.</small>{finishBranches.map(r=><div className="fullFinishBranch" key={r.movement_id}><b>{r.branch}</b><ShippingAction orderId={orderId} movementId={r.movement_id}/></div>)}</>}
  {final&&!final.stale&&pending.length>0&&<RegistrationQueue rows={pending} compact buttonLabel="Registrar en sistema"/>}
  <div className="fullFinishPrimary"><ShippingAction orderId={orderId}/></div>
  </section>}
 </div>;
 return <div className="fullWorkspace fullOrderDetail">
  <Link className="fullQuantityButton" style={{alignSelf:"flex-start",display:"inline-flex",width:"fit-content"}} href="/salidas/pedidos">← Pedidos</Link>
  <header className="fullOrderHeading"><small>FULL #{order.reference}</small><div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}><h1 style={{margin:0}}>{order.title}</h1>{user.role==='MASTER'&&<EditName id={orderId} title={order.title}/>}</div><div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginTop:8}}><span className="fullOrderBadge">{fullOrderStatus(rows)}</span>{user.role==='MASTER'&&!order.shipped_at&&<DeletePendingOrder orderId={orderId}/>}</div></header>
  {user.role==='MASTER'&&<section className="fullOrderTotal" aria-label="Total del pedido"><strong>{total.toLocaleString('es-MX')}{expected!==null?` / ${expected.toLocaleString('es-MX')}`:''} <span>piezas</span></strong>{difference!==null&&<small>{difference===0?'✓ Total completo':difference<0?`Faltan ${(-difference).toLocaleString('es-MX')}`:`${difference.toLocaleString('es-MX')} de más`}</small>}</section>}
  <div className="fullOrderBranches">{rows.filter(r=>!final||r.branch!=='Treviño').map(r=><section className="card fullOrderBranch" key={r.movement_id}>
   {editableIds.includes(r.movement_id)&&r.status==='DRAFT'?<AddProduct branchName={r.branch} movementId={r.movement_id} products={catalog.map(p=>({id:String(p.id),name:String(p.name)}))}/>:<div className="fullOrderBranchTop"><h2>{r.branch}</h2></div>}
   <div className="fullOrderBranchAction"><small>{r.waived_at?'':r.status==='POS_CORRECTION_PENDING'?'Corrección pendiente':r.pos_registered_at?'Registrado':r.status==='DRAFT'?' ':'Pendiente de registro'}</small>{(allowed===null||allowed.includes(r.branch_id))&&(!editableIds.includes(r.movement_id)||r.status!=='DRAFT')&&(!r.waived_at||!order.shipped_at)&&<Link className="fullQuantityButton" href={'/salidas/'+r.movement_id}>{order.shipped_at?'Ver detalle':'Modificar'}</Link>}</div>
   {!editableIds.includes(r.movement_id)&&products.filter(p=>p.branch===r.branch).map(p=><p key={p.product}><b>{p.product}</b> · {p.quantity.toLocaleString('es-MX')} piezas</p>)}
   {!editableIds.includes(r.movement_id)&&!products.some(p=>p.branch===r.branch)&&<small>0 piezas</small>}
   {!final&&!order.shipped_at&&editableIds.includes(r.movement_id)&&r.status==='DRAFT'&&r.pieces===0&&<ShippingAction orderId={orderId} movementId={r.movement_id} zeroLabel="Confirmar 0 piezas"/>}
   {editableLines.filter(l=>String(l.movement_id)===r.movement_id).map(l=><InlineQuantity key={String(l.id)+':'+String(l.quantity)} movementId={r.movement_id} lineId={String(l.id)} productId={String(l.product_id)} product={String(l.product)} quantity={Number(l.quantity)}/>)}
  </section>)}
  {!rows.some(r=>r.branch==='Plaza del Audio')&&<section className="card fullOrderBranch"><div className="fullOrderBranchTop"><h2>Plaza del Audio</h2></div>{review.canClose?<>{review.lines.length?review.lines.map(l=><p key={l.id}><b>{l.product}</b> · {l.quantity.toLocaleString('es-MX')} piezas</p>):<small>0 piezas</small>}</>:<small>Sin captura disponible para tus permisos.</small>}</section>}
  {!final&&!rows.some(r=>r.branch==='Treviño')&&<section className="card fullOrderBranch"><div className="fullOrderBranchTop"><h2>Treviño</h2></div><small>Sin captura disponible.</small></section>}
  {final&&<section className="card fullOrderBranch"><div className="fullOrderBranchTop"><h2>Treviño</h2></div><div className="fullOrderBranchAction"><small>{final.stale?'Revisar cantidades':pending.length?'Pendiente de registro':'Conteo guardado'}</small>{!order.shipped_at&&review.canClose&&!legacy&&<Link className="fullQuantityButton" href={detailHref+'?close=1'}>Modificar</Link>}</div>{final.lines.every(l=>l.final_quantity===l.plaza_quantity)&&<small>0 piezas</small>}{final.lines.filter(l=>l.final_quantity!==l.plaza_quantity).map(l=>{const delta=l.final_quantity-l.plaza_quantity;return <p key={l.product_id}><b>{l.product}</b> · {delta===0?'Sin aportación':delta>0?`Salida de ${delta.toLocaleString('es-MX')} piezas`:`Entrada en Treviño: ${Math.abs(delta).toLocaleString('es-MX')} piezas`}</p>})}{final.stale?<p role="alert">Cantidades recalculadas. Revisa el total FULL antes de registrar.</p>:null}</section>}
  
  </div>
  {!order.shipped_at&&<section className="card fullOrderBranch fullFinishPanel">
  {review.canClose?<Link className="fullQuantityButton" href={detailHref+'?close=1'}>Cerrar FULL →</Link>:finishBranches.map(r=><div className="fullFinishBranch" key={r.movement_id}><div><b>{r.branch}</b><small>Sin piezas capturadas</small></div><ShippingAction orderId={orderId} movementId={r.movement_id}/></div>)}
  </section>}
  {final&&!final.stale&&pending.length>0&&<RegistrationQueue rows={pending} compact buttonLabel="Registrar en sistema"/>}
  {order.shipped_at&&<p>Enviado por {order.shipped_by_name||'Usuario'} · {new Intl.DateTimeFormat('es-MX',{timeZone:'America/Monterrey',dateStyle:'short',timeStyle:'short'}).format(new Date(order.shipped_at))}</p>}
  <details className="fullOrderDetails"><summary>Ver detalles</summary>
   {review.summary.sent>0&&<p>Plaza envió {review.summary.sent} · Correctas {review.summary.accepted} · Separadas para devolver {review.summary.rejected}</p>}
   {user.role==='MASTER'&&<AdjustTarget orderId={orderId} expected={expected}/>}
   {rows.map(r=><div key={r.movement_id}><p><b>{r.branch}</b><br/><small>Folio: {r.folio}</small></p>{r.pos_registered_at&&<small>Registró {r.registered_by||'Usuario'} · {new Intl.DateTimeFormat('es-MX',{timeZone:'America/Monterrey',dateStyle:'short',timeStyle:'short'}).format(new Date(r.pos_registered_at))}</small>}</div>)}
   {products.length>0&&<><h3>Productos por sucursal</h3>{products.map((p,i)=><p key={i}><b>{p.product}</b> · {p.branch}: {p.quantity.toLocaleString('es-MX')} piezas</p>)}</>}
   {user.role==='MASTER'&&<small>Captura manual; no hay sincronización automática con Mercado Libre.</small>}
  </details>
 </div>;
}
