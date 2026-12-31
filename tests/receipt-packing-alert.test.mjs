import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const overview=readFileSync(new URL('../lib/inventory/receiving-overview.ts',import.meta.url),'utf8');
const card=readFileSync(new URL('../app/(app)/entradas/pedidos/receiving-receipt-card.tsx',import.meta.url),'utf8');
test('receipt packing alert checks each active eligible carton without multiplying counts',()=>{
  assert.ok(overview.includes("count(b.id) FILTER(WHERE o.voided_at IS NULL AND (NOT o.is_foreign OR dest.name IN ('Treviño','Plaza del Audio')) AND NOT EXISTS(SELECT 1 FROM receiving_items content WHERE content.carton_id=b.id))>0 packing_pending"));
});
test('receipt displays one conditional packing warning without exposing expected quantities',()=>{
  assert.ok(card.includes('r.packing_pending&&<span className="receiptPackingAlert">'));
  assert.equal(card.split('Packing list pendiente').length-1,1);
});
