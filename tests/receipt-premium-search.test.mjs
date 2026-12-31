import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require=createRequire(import.meta.url),ts=require('typescript');
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const dir='app/(app)/entradas/pedidos/';
const m={exports:{}};
vm.runInNewContext(ts.transpileModule(read(dir+'receipt-search-model.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:m.exports,Intl,Date,Number});
const {filterReceipts}=m.exports;
const rows=[{id:'1',reference:'Entrada 1',arrival_date:'2026-12-29',origin:'Treviño',total_boxes:2,arrived:2,counted:0,search_products:['Combo Case']},{id:'2',reference:'Entrada 2',arrival_date:'2026-12-22',origin:'Plaza del Audio',total_boxes:23,arrived:23,counted:12,search_products:['Glitter']},{id:'3',reference:'Entrada 3',arrival_date:'2026-12-28',origin:'Treviño',total_boxes:14,arrived:3,counted:0}];
test('live receipt filtering accepts date, accent-insensitive branch, product and multiple terms',()=>{
 assert.equal(filterReceipts(rows,'trevino 29/12/2026','')[0].id,'1');
 assert.equal(filterReceipts(rows,'29 diciembre combo','')[0].id,'1');
 assert.equal(filterReceipts(rows,'glitt','')[0].id,'2');
 assert.equal(filterReceipts(rows,'2026-12-28','')[0].id,'3');
 assert.equal(filterReceipts(rows,'','Treviño').length,2);
 assert.equal(filterReceipts(rows,'glitter','Treviño').length,0);
 assert.equal(filterReceipts(rows,'','').length,3);
 assert.equal(rows[1].counted,12);
});
test('compact receipt card preserves permission gates and destination navigation remains in orders',()=>{
 const src=read(dir+'receiving-receipt-card.tsx');
 assert.match(src,/r.can_open\?<Link/);assert.match(src,/r.can_delete&&<DeleteEmptyReceipt/);
 assert.doesNotMatch(src,/receivingReceiptDestinations|receiptMarkToggle|Ver detalle de otras sucursales/);
 assert.match(src,/r\.count_pending_boxes\?\?0/);assert.match(src,/r\.arrived/);
 const v=read(dir+'receiving-views.tsx');assert.match(v,/tab==='registered'\?!!r\.fully_registered:!r\.fully_registered/);
 assert.match(v,/o\.destination_order\?`\/entradas\/pedidos\/destino\/\$\{o\.id\}`/);
});

test('receipt marking summary includes own and foreign cartons, honours per-carton marking and excludes voided rows',()=>{
 const overview=read('lib/inventory/receiving-overview.ts');
 assert.match(overview,/COALESCE\(NULLIF\(upper\(btrim\(b\.marking\)\),''\),NULLIF\(upper\(btrim\(o\.marking\)\),''\),'SIN MARCA'\)/);
 assert.match(overview,/o\.voided_at IS NULL GROUP BY 1,2\s+UNION ALL/);
 assert.match(overview,/FROM receiving_foreign_cartons f WHERE f\.voided_at IS NULL GROUP BY 1,2/);
 assert.match(overview,/sum\(n\)::int boxes FROM marks GROUP BY 1,2/);
 const card=read(dir+'receiving-receipt-card.tsx');
 assert.match(card,/r\.marking_summary\?\?\[\]/);
 assert.match(card,/m\.boxes===1\?'caja':'cajas'/);
 assert.doesNotMatch(card,/Cajas por sucursal/);
});

test('marking summary and count progress remain visible without redundant details',()=>{
 const card=read(dir+'receiving-receipt-card.tsx');
 const metric=card.slice(card.indexOf('<div className="receiptPremiumStats">'),card.indexOf('{(r.can_open||r.packing_pending)'));
 assert.match(metric,/receiptPremiumMarkSummary">\{markingSummary\}/);
 assert.doesNotMatch(metric,/countedSummary|receiptPremiumCount/);
 assert.doesNotMatch(card,/<details|receivingReceiptDestination|Ver detalle de otras sucursales/);
 assert.match(card,/r\.packing_pending&&<span className="receiptPackingAlert"/);
 assert.match(card,/Falta 1 caja por contar/);
 assert.match(card,/Faltan \$\{pending\} cajas por contar/);
 assert.match(card,/complete\?'Conteo completo':null/);
 assert.doesNotMatch(card,/Cajas propias contadas|countedSummary/);
 const overview=read('lib/inventory/receiving-overview.ts');
 assert.match(overview,/o\.voided_at IS NULL AND dest\.name IN \('Treviño','Plaza del Audio'\)\)::int countable_boxes/);
 assert.match(overview,/o\.voided_at IS NULL AND dest\.name IN \('Treviño','Plaza del Audio'\) AND b\.counted_at IS NULL\)::int count_pending_boxes/);
});
