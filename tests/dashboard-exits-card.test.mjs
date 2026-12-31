import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('dashboard replaces closed receptions with scoped independent draft exits, not FULL or TikTok',()=>{
 const src=read('app/(app)/dashboard/page.tsx');
 assert.doesNotMatch(src,/Recepciones cerradas|tiktok_pending|receptions_closed_30/);
 assert.match(src,/<Link href="\/salidas" className="statV2">/);
 assert.doesNotMatch(src,/view=exits-open&amp;scope=independent/);
 assert.match(src,/Salidas<br\/>en proceso/);
 assert.match(src,/m\.status::text='DRAFT' AND e\.channel::text<>'TIKTOK' AND NOT EXISTS\(SELECT 1 FROM full_order_exits/);
 assert.match(src,/NOT EXISTS\(SELECT 1 FROM tiktok_order_exits/);
 const list=read('app/(app)/movimientos/page.tsx');
 assert.match(list,/independent=view==='exits-open'&&sp\.scope==='independent'/);
 assert.match(list,/!independent\|\|independentIds\.has/);
 assert.match(list,/scope:'independent'/);
});
