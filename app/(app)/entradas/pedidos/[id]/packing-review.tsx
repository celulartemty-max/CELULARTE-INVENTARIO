'use client';

import { useState } from 'react';
import type { z } from 'zod';
import type { packingSchema } from '@/lib/inventory/receiving-validation';
import { orderedPackingColors } from '@/lib/inventory/packing-column-order';

type Packing = z.infer<typeof packingSchema>;
type PackingBox = Packing['boxes'][number];

// Keep original line indexes: a grid must never sum or merge duplicate readings.
export function boxGrid(box: PackingBox, colorOrder: string[] = []) {
    const models = Array.from(new Set(box.items.map(item => item.model)));
    const colors = orderedPackingColors(box.items.map(item => item.color), colorOrder);
    const cells = new Map<string, number[]>();
    box.items.forEach((item, index) => {
        const key = JSON.stringify([item.model, item.color]);
        cells.set(key, [...(cells.get(key) ?? []), index]);
    });
    return { models, colors, cells };
}

export default function PackingReview({ packing, busy, onChange,products=[],mixed=false }: {
    packing: Packing; busy: boolean; onChange: (packing: Packing) => void;products?:{id:string;name:string}[];mixed?:boolean;
}) {
    const [picked, setPicked] = useState<number[]>([]);
    const [pickedBox, setPickedBox] = useState(-1);
    const [bulkProduct, setBulkProduct] = useState('');
    const [selected, setSelected] = useState(0);
    const [reviewed, setReviewed] = useState<number[]>([]);
    const [pendingOnly, setPendingOnly] = useState(false);
    const [newModel, setNewModel] = useState('');
    const [newColor, setNewColor] = useState('');
    const visible = packing.boxes.map((_, index) => index).filter(index => !pendingOnly || !reviewed.includes(index));
    const index = visible.includes(selected) ? selected : (visible[0] ?? -1);
    const box = packing.boxes[index];
    const position = visible.indexOf(index);
    const selection = pickedBox === index ? picked : [];
    function toggleLine(i:number) {
        setPickedBox(index);
        setPicked(selection.includes(i)?selection.filter(n=>n!==i):[...selection,i]);
    }
    function assignLines() {
        if(!box||!bulkProduct||!selection.length)return;
        changeBox({...box,items:box.items.map((l,i)=>selection.includes(i)?{...l,productId:bulkProduct}:l)});
        setPicked([]);
    }
    const grid = box ? boxGrid(box, packing.colors) : null;
    const availableColors = orderedPackingColors(packing.boxes.flatMap(value => value.items.map(item => item.color)).filter(Boolean), packing.colors);
    const missing = box?.items.filter(item => item.expected === null).length ?? 0;
    const total = box?.items.reduce((sum, item) => sum + (item.expected ?? 0), 0) ?? 0;

    function changeBox(next: PackingBox) {
        setPicked([]);
        setReviewed(previous => previous.filter(value => value !== index));
        onChange({ ...packing, boxes: packing.boxes.map((value, i) => i === index ? next : value) });
    }
    function removeLine(lineIndex: number) {
        if (!box || box.items.length === 1 || !confirm('¿Quitar esta combinación de modelo y color de la lectura?')) return;
        changeBox({ ...box, items: box.items.filter((_, i) => i !== lineIndex) });
    }
    function addLine(model: string, color: string) {
        if (!box || box.items.length >= 500) return;
        changeBox({ ...box, items: [...box.items, { model, color, expected: null }] });
    }
    function removeRow(model: string) {
        if (!box || !confirm(`¿Quitar la fila ${model || 'sin modelo'} y todas sus cantidades de esta caja? No se modificarán otras cajas.`)) return;
        const items = box.items.filter(item => item.model !== model);
        changeBox({ ...box, items: items.length ? items : [{ model: '', color: '', expected: null }] });
    }
    function addRow() {
        if (!box || !newModel.trim() || box.items.some(item => item.model === newModel.trim())) return;
        const colors = grid?.colors.length ? grid.colors : [''];
        if (box.items.length + colors.length > 500) return;
        const items = box.items.filter(item => item.model !== '' || item.color !== '' || item.expected !== null);
        changeBox({ ...box, items: [...items, ...colors.map(color => ({ model: newModel.trim(), color, expected: null }))] });
        setNewModel('');
    }
    function addBox() {
        const used = new Set(packing.boxes.map(value => value.number));
        let number = 1;
        while (used.has(String(number))) number++;
        onChange({ ...packing, boxes: [...packing.boxes, { number: String(number), items: [{ model: '', color: '', expected: null }] }] });
        setPendingOnly(false);
        setSelected(packing.boxes.length);
    }

    return <fieldset className="packingReview" disabled={busy}>
        {mixed&&<label className="receivingField">Asignar un mismo producto a todas las cajas
            <select aria-label="Producto para todas las cajas" value={(()=>{const ids=new Set(packing.boxes.flatMap(b=>b.items.map(l=>l.productId||'')));return ids.size===1?Array.from(ids)[0]:''})()} onChange={e=>{const id=e.target.value;if(!id)return;if(packing.boxes.some(b=>b.items.some(l=>l.productId&&l.productId!==id))&&!confirm('¿Reemplazar las asignaciones existentes de todas las cajas?'))return;onChange({...packing,boxes:packing.boxes.map(b=>({...b,items:b.items.map(l=>({...l,productId:id}))}))});}}>
                <option value="">Selecciona un producto del catálogo…</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <small>Usa esta opción si todas las cajas contienen el mismo producto. Para pedidos con distintos productos, asigna por grupo o línea.</small>
        </label>}

        {[...new Set(packing.boxes.flatMap(b=>b.items.map(l=>l.productLabel||'')).filter(Boolean))].map(label=>{
            const lines=packing.boxes.flatMap(b=>b.items).filter(l=>l.productLabel===label);
            return <label key={label} className="receivingField">{label} · {lines.reduce((s,l)=>s+(l.expected??0),0)} piezas
            <select aria-label={`Producto para ${label}`} value={lines.every(l=>l.productId===lines[0]?.productId)?lines[0]?.productId||'':''} onChange={e=>onChange({...packing,boxes:packing.boxes.map(b=>({...b,items:b.items.map(l=>l.productLabel===label?{...l,productId:e.target.value||undefined}:l)}))})}><option value="">Selecciona el producto del catálogo…</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>;
        })}
        <div className="packingReviewTop">
            <div><h3>Revisión por caja</h3><p>{packing.boxes.length} cajas · {reviewed.length} revisadas · {packing.boxes.length - reviewed.length} pendientes</p></div>
            <label className="packingPendingFilter"><input type="checkbox" checked={pendingOnly} onChange={event => setPendingOnly(event.target.checked)} />Solo pendientes de revisar</label>
        </div>
        <div className="packingNavigation">
            <button type="button" className="receivingSecondary" disabled={position <= 0} onClick={() => setSelected(visible[position - 1])}>← Anterior</button>
            <label>Caja<select aria-label="Seleccionar caja para revisar" value={index} onChange={event => setSelected(Number(event.target.value))}>
                {!visible.length && <option value={-1}>Todas revisadas</option>}
                {visible.map(i => <option key={i} value={i}>Caja {packing.boxes[i].number} · {reviewed.includes(i) ? 'Revisada' : 'Pendiente'}</option>)}
            </select></label>
            <button type="button" className="receivingSecondary" disabled={position < 0 || position >= visible.length - 1} onClick={() => setSelected(visible[position + 1])}>Siguiente →</button>
        </div>
        {box && grid ? <>
            <div className="packingSheetTitle"><b>Caja {box.number}</b><span>{grid.models.length} modelos · {grid.colors.length} colores</span><span>{total.toLocaleString('es-MX')} piezas de referencia{missing > 0 ? ' conocidas' : ''}</span></div>
            {mixed&&<div style={{border:'1px solid #cbd5e1',borderRadius:12,padding:12,marginBlock:12}}>
                <b>Asignar productos en caja {box.number}</b>
                <p>{box.items.filter(l=>!l.productId).length} líneas sin asignar · {selection.length} seleccionadas · {selection.reduce((sum,i)=>sum+(box.items[i]?.expected??0),0)} piezas</p>
                <div className="actions">
                    <button type="button" className="receivingSecondary" onClick={()=>{setPickedBox(index);setPicked(box.items.map((_,i)=>i));}}>Seleccionar toda la caja</button>
                    <button type="button" className="receivingSecondary" onClick={()=>{setPickedBox(index);setPicked(box.items.flatMap((l,i)=>l.productId?[]:[i]));}}>Seleccionar sin asignar</button>
                    <button type="button" className="receivingSecondary" onClick={()=>setPicked([])}>Limpiar selección</button>
                </div>
                <label className="receivingField">Producto del catálogo<select value={bulkProduct} onChange={e=>setBulkProduct(e.target.value)}><option value="">Selecciona producto…</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <button type="button" className="receivingPrimary" disabled={!selection.length||!bulkProduct} onClick={assignLines}>Asignar producto a seleccionados</button>
            </div>}
            <p className="packingSheetHelp">Cantidades del packing list, no del conteo real. Edita una celda para corregirla. Amarillo = cantidad sin identificar; — = combinación no incluida.</p>
            <div className="packingSheetScroll" role="region" aria-label={`Hoja de la caja ${box.number}`} tabIndex={0}>
                <table className="packingSheet">
                    <caption>Caja {box.number}: modelos en filas y colores en columnas</caption>
                    <thead><tr><th scope="col">Modelo / Color</th>{grid.colors.map(color => <th scope="col" key={color}>{color || 'Sin color'}</th>)}</tr></thead>
                    <tbody>{grid.models.map(model => <tr key={model}><th scope="row"><span>{model || 'Sin modelo'}</span><br/><button type="button" className="packingDanger" style={{padding:'8px 10px',marginTop:8,fontSize:14}} aria-label={`Quitar fila ${model || 'sin modelo'} de caja ${box.number}`} onClick={() => removeRow(model)}>Quitar fila</button></th>{grid.colors.map(color => {
                        const lines = grid.cells.get(JSON.stringify([model, color])) ?? [];
                        return <td key={color} className={lines.some(i => box.items[i].expected === null) ? 'packingUnclear' : ''}>
                            {lines.length ? lines.map((lineIndex, duplicate) => <div className="packingCell" key={lineIndex}>
                                {mixed&&<label style={{display:'flex',alignItems:'center',gap:6,color:box.items[lineIndex].productId?'#166534':'#b91c1c',fontSize:12}}><input type="checkbox" style={{width:18,height:18}} checked={selection.includes(lineIndex)} onChange={()=>toggleLine(lineIndex)} />{products.find(p=>p.id===box.items[lineIndex].productId)?.name||'Sin asignar'}</label>}
                                {box.items[lineIndex].productLabel?<small><b>{box.items[lineIndex].productLabel}</b></small>:lines.length > 1 && <small>Duplicado {duplicate + 1}: corrige en “Ajustar”</small>}
                                <input type="number" inputMode="numeric" min={0} max={1000000} step={1} placeholder="Revisar" aria-label={`Caja ${box.number}, ${model || 'sin modelo'}, ${color || 'sin color'}${lines.length > 1 ? `, línea ${duplicate + 1}` : ''}`} value={box.items[lineIndex].expected ?? ''}
                                    onChange={event => changeBox({ ...box, items: box.items.map((item, i) => i === lineIndex ? { ...item, expected: event.target.value === '' ? null : Number(event.target.value) } : item) })} />
                            </div>) : <button type="button" className="packingAbsent" aria-label={`Agregar ${model || 'sin modelo'}, ${color || 'sin color'} a caja ${box.number}`} title="Agregar esta combinación" disabled={box.items.length >= 500} onClick={() => addLine(model, color)}>—</button>}
                        </td>;
                    })}</tr>)}</tbody>
                </table>
            </div>
            <div className="actions" style={{display:'flex',flexWrap:'wrap',gap:8,marginBlock:12}}>
                <input aria-label="Modelo de nueva fila" placeholder="Nuevo modelo" maxLength={160} value={newModel} onChange={event => setNewModel(event.target.value)} style={{minWidth:0,flex:'1 1 180px'}} />
                <button type="button" className="receivingSecondary" disabled={!newModel.trim() || box.items.some(item => item.model === newModel.trim()) || box.items.length + (grid.colors.length || 1) > 500} onClick={addRow}>+ Agregar fila</button>
            </div>
            <div className="packingReviewBottom"><span>{missing > 0 ? `${missing} cantidades sin identificar. Puedes conservarlas vacías.` : 'Todas las cantidades de referencia tienen un valor.'}</span>
                <button type="button" className="receivingPrimary" disabled={reviewed.includes(index)} onClick={() => { setReviewed(previous => [...previous, index]); if (position < visible.length - 1) setSelected(visible[position + 1]); }}>{reviewed.includes(index) ? '✓ Caja revisada' : '✓ Marcar caja revisada'}</button>
            </div>
            <details className="packingAdjust"><summary>Ajustar modelos, colores o número de caja</summary>
                <label className="receivingField">Número de caja<input required maxLength={160} value={box.number} onChange={event => changeBox({ ...box, number: event.target.value })} /></label>
                <div className="packingLineAdjustments">{box.items.map((item, lineIndex) => <div className="packingAdjustLine" key={lineIndex}>
                    {(mixed||packing.boxes.some(b=>b.items.some(l=>l.productLabel||l.productId)))&&<select aria-label={`Producto de línea ${lineIndex+1}`} required value={item.productId||''} onChange={event=>changeBox({...box,items:box.items.map((value,i)=>i===lineIndex?{...value,productId:event.target.value||undefined,productLabel:products.find(p=>p.id===event.target.value)?.name||value.productLabel}:value)})}><option value="">Selecciona producto…</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
                    <input aria-label={`Modelo de línea ${lineIndex + 1}`} placeholder="Modelo" maxLength={160} value={item.model} onChange={event => changeBox({ ...box, items: box.items.map((value, i) => i === lineIndex ? { ...value, model: event.target.value } : value) })} />
                    <input aria-label={`Color de línea ${lineIndex + 1}`} placeholder="Color (opcional)" maxLength={160} value={item.color} onChange={event => changeBox({ ...box, items: box.items.map((value, i) => i === lineIndex ? { ...value, color: event.target.value } : value) })} />
                    <button type="button" className="receivingSecondary" disabled={box.items.length === 1} onClick={() => removeLine(lineIndex)}>Quitar línea {lineIndex + 1}</button>
                </div>)}</div>
                <div className="packingAdjustLine">
                    <input aria-label="Nuevo modelo" placeholder="Nuevo modelo" maxLength={160} value={newModel} onChange={event => setNewModel(event.target.value)} />
                    <select aria-label="Nuevo color" value={newColor} onChange={event => setNewColor(event.target.value)}><option value="">Sin color</option>{availableColors.map(color=><option key={color} value={color}>{color}</option>)}</select>
                    <button type="button" className="receivingSecondary" disabled={!newModel.trim() || box.items.length >= 500} onClick={() => { addLine(newModel.trim(), newColor.trim()); setNewModel(''); setNewColor(''); }}>+ Modelo / color</button>
                </div>
                <button type="button" className="packingDanger" disabled={packing.boxes.length === 1} onClick={() => { if (!confirm(`¿Quitar la caja ${box.number} de la lectura?`)) return; onChange({ ...packing, boxes: packing.boxes.filter((_, i) => i !== index) }); setReviewed([]); setSelected(0); }}>Quitar esta caja de la lectura</button>
            </details>
        </> : <div className="receivingEmpty">Todas las cajas están marcadas como revisadas. Desactiva el filtro para volver a verlas.</div>}
        <div className="actions"><button type="button" className="receivingSecondary" disabled={packing.boxes.length >= 1000} onClick={addBox}>+ Otra caja independiente</button></div>
        <small className="receivingMuted">Las marcas de revisión son de esta vista previa; el contenido se guarda al confirmar el pedido.</small>
    </fieldset>;
}
