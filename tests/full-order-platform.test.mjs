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
