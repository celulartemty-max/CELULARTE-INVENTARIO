import test from 'node:test';
import assert from 'node:assert/strict';
import {filterOrderCards,getOrderPage} from '../app/(app)/salidas/pedidos/order-search-model.ts';
const order=(i,overrides={})=>({id:String(i),reference:String(83000000+i),title:'ACRIGEL '+i,history:true,status:'Enviado',branches:'Plaza + Treviño',total:10,...overrides});
const rows=[...Array.from({length:80},(_,i)=>order(i)),order(100,{history:false,title:'Silicón iPhone'}),order(101,{reference:'83021586',title:'SILICON IPHONE 1030'})];
test('live search filters the entire history before slicing, including items beyond the first 50',()=>{
 assert.equal(getOrderPage(filterOrderCards(rows,true,''),0).visible.length,50);
 const matches=filterOrderCards(rows,true,'83021586');
 assert.equal(matches.length,1);assert.equal(getOrderPage(matches,0).visible[0].id,'101');
});
test('case, accents, FULL prefix, multiple words and status tabs',()=>{
 assert.equal(filterOrderCards(rows,true,'FULL #83021586').length,1);
 assert.equal(filterOrderCards(rows,true,'silicon iphone').length,1);
 assert.equal(filterOrderCards(rows,false,'SILICON IPHONE').length,1);
 assert.equal(filterOrderCards(rows,true,'trevino').length,81);
 assert.equal(filterOrderCards(rows,true,'no existe').length,0);
});
test('page clamping and clearing the query',()=>{
 assert.equal(getOrderPage(filterOrderCards(rows,true,'83021586'),9).current,0);
 assert.equal(getOrderPage(filterOrderCards(rows,true,''),1).visible.length,31);
 assert.equal(getOrderPage([],0).pages,1);
});

import {readFileSync} from 'node:fs';
test('search field stays live and separated from order cards',()=>{
 const path=new URL('../app/(app)/salidas/pedidos/',import.meta.url);
 const page=readFileSync(new URL('page.tsx',path),'utf8');
 const component=readFileSync(new URL('order-search.tsx',path),'utf8');
 const css=readFileSync(new URL('compact-list.css',path),'utf8');
 assert.match(page,/<FullOrderSearch /);
 assert.match(component,/onChange=\{e=>changeQuery\(e.target.value\)\}/);
 assert.doesNotMatch(page+component,/<button[^>]*>Buscar<\/button>/);
 assert.match(css,/\.fullOrderSearch\{[^}]*margin:0 0 24px/);
});
