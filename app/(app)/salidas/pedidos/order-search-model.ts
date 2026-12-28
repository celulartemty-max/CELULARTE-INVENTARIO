export type OrderCard={id:string;reference:string;title:string;history:boolean;status:string;branches:string;total:number};
const norm=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX').replace(/#/g,' ').replace(/\s+/g,' ').trim();
export const FULL_ORDER_PAGE_SIZE=50;
export function filterOrderCards(orders:OrderCard[],history:boolean,query:string){
 const words=norm(query).split(' ').filter(Boolean);
 return orders.filter(o=>o.history===history&&words.every(word=>norm('FULL '+o.reference+' '+o.title+' '+o.branches).includes(word)));
}
export function getOrderPage(orders:OrderCard[],page:number){
 const pages=Math.max(1,Math.ceil(orders.length/FULL_ORDER_PAGE_SIZE));
 const current=Math.min(Math.max(0,page),pages-1);
 return {pages,current,visible:orders.slice(current*FULL_ORDER_PAGE_SIZE,(current+1)*FULL_ORDER_PAGE_SIZE)};
}

