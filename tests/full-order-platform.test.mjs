import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('the active FULL management has only status tabs, and new exits no longer offer TikTok',()=>{
 const page=read('app/(app)/salidas/pedidos/page.tsx');
 assert.doesNotMatch(page,/Plataforma de pedidos|TikTok|tiktok/);
 assert.match(page,/<FullOrderSearch /);
 const form=read('app/(app)/salidas/nueva/exit-new.tsx');
 assert.doesNotMatch(form,/<option value="TIKTOK">/);
 assert.match(form,/<option value="MERCADO_LIBRE">/);
 assert.match(form,/<option value="OTHER">/);
});

test('new exits require an explicit choice and preserve distinct FULL and independent APIs',()=>{
 const form=read('app/(app)/salidas/nueva/exit-new.tsx');
 assert.match(form,/useState<ExitMode>\(initialFull&&canCreateFull\?'FULL':null\)/);
 assert.match(form,/selectMode\('FULL'\)/);
 assert.match(form,/selectMode\('INDEPENDENT'\)/);
 assert.match(form,/disabled=\{!canCreateFull\}/);
 assert.doesNotMatch(form,/name="exitType"|useState\('FULL'\)/);
 assert.match(form,/isFull\?\{reference:f\.get\('reference'\),title:f\.get\('title'\),expectedPieces:null\}/);
 assert.match(form,/exitType:'INDEPENDENT_SALE'/);
 assert.match(form,/isFull\?'\/api\/full-orders':'\/api\/exits'/);
 assert.match(form,/channel==='OTHER'&&<label>Motivo/);
});

test('management has a permission-scoped shortcut to the existing FULL creation form',()=>{
 const page=read('app/(app)/salidas/pedidos/page.tsx');
 assert.match(page,/hasModulePermission\(user,'SALIDAS'\)/);
 assert.match(page,/canCreateFull&&<Link className="fullListNew" href="\/salidas\/nueva\?tipo=full">Nuevo FULL<\/Link>/);
 const create=read('app/(app)/salidas/nueva/page.tsx');
 assert.match(create,/initialFull=\{query.tipo==='full'\}/);
 const form=read('app/(app)/salidas/nueva/exit-new.tsx');
 assert.match(form,/initialFull&&canCreateFull\?'FULL':null/);
});
