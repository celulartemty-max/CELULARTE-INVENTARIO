import type {ReceiptOverview} from '@/lib/inventory/receiving-overview';
const normalize=(value:string)=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX').trim();
export function filterReceipts(rows:ReceiptOverview[],query:string,origin:string){
 const terms=normalize(query).split(/\s+/).filter(Boolean);
 return rows.filter(r=>{
  if(origin&&r.origin!==origin)return false;
  if(!terms.length)return true;
  const iso=r.arrival_date.slice(0,10);
  const day=new Date(iso+'T12:00:00Z');
  const formatted=Number.isNaN(day.getTime())?'':new Intl.DateTimeFormat('es-MX',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(day);
  const text=normalize([r.reference,r.origin,iso,iso.split('-').reverse().join('/'),formatted,r.total_boxes+' cajas',...(r.search_products??[])].join(' '));
  return terms.every(term=>text.includes(term));
 });
}
