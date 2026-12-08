import Link from 'next/link';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/auth/authorization';
import { registrationHistory, registrationPending } from '@/lib/inventory/system-registration';
import RegistrationQueue from './registration-queue';
import './registration.css';
export const dynamic='force-dynamic';

export default async function Page() {
    const user=await requireUser();
    const [pending,history]=await Promise.all([registrationPending(user),registrationHistory(user)]);
    const ids=history.map(r=>String(r.id));
    const snapshots=ids.length?await sql`SELECT id::text,new_value FROM audit_events WHERE id=ANY(${ids}::uuid[])`:[];
    const byId=new Map(snapshots.map(s=>[String(s.id),s.new_value]));
    const fmt=new Intl.DateTimeFormat('es-MX',{timeZone:'America/Monterrey',dateStyle:'medium',timeStyle:'short'});
    return <div className="registrationPage"><Link href="/dashboard">← Inicio</Link><header className="registrationHero"><span>ACCESO ESPECIAL</span><h1>Registro en sistema</h1><p>Confirma aquí lo que ya registraste en tu sistema. No se envía automáticamente al POS.</p></header>
        <RegistrationQueue rows={pending}/>
        <details className="registrationHistory"><summary>Historial de confirmaciones</summary>{history.length ? history.map(r=><article key={String(r.id)}><details><summary style={{cursor:'pointer',padding:'8px 0'}}><b>{String(r.reference).replace('##','#')}</b><span style={{float:'right'}}>Ver detalle ›</span></summary><HistoryDetail value={byId.get(String(r.id))}/></details><span>{String(r.branch)} · {String(r.actor)}</span><small>{fmt.format(new Date(String(r.created_at)))} · {String(r.action).includes('CORRECTION')?'Corrección':String(r.action).includes('DESTINATION')?'Destino':String(r.action).includes('ORIGIN')?'Origen':'Registro'}</small></article>) : <p>Aún no hay confirmaciones para tus sucursales.</p>}</details>
    </div>;
}

function HistoryDetail({value}:{value:unknown}){
    const data=value && typeof value==='object'?value as Record<string,unknown>:{};
    const raw=Array.isArray(data.lines)?data.lines:Array.isArray(data.adjustments)?data.adjustments:[];
    const lines=raw.filter((l):l is Record<string,unknown>=>!!l&&typeof l==='object');
    const quantity=(l:Record<string,unknown>)=>Math.abs(Number(l.quantity??l.delta??0));
    return <div style={{padding:'12px 0',overflowX:'auto'}}>
        <small>Consulta histórica · solo lectura</small>
        {data.side==='origin'||data.side==='destination'?<p>{data.side==='origin'?'Salida / origen':'Entrada / destino'}</p>:null}
        {lines.length?<><p><b>Total: {lines.reduce((sum,l)=>sum+quantity(l),0).toLocaleString('es-MX')} piezas</b></p><table style={{width:'100%',textAlign:'left'}}><thead><tr><th>Producto / modelo / color</th><th>Cantidad</th></tr></thead><tbody>{lines.map((l,i)=><tr key={i}><td>{[l.product??l.product_name??l.product_id,l.model,l.color,l.box?('Caja '+String(l.box)):null].filter(Boolean).map(String).join(' · ')||'Producto sin nombre guardado'}</td><td>{quantity(l)}</td></tr>)}</tbody></table></>:<p>Esta confirmación no conserva un desglose de productos en su registro histórico.</p>}
    </div>;
}
