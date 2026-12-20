// Facturas en PDF: para compartir por WhatsApp o mail, o imprimir varias juntas.
import { jsPDF } from 'jspdf'
import * as AT from 'jspdf-autotable'
import { sb, fecha, gramos, gramosFino, plata, hechura, METALES } from './lib'

// según cómo se empaquete, la función viene como default o como default.default
const autoTable = typeof AT.default === 'function' ? AT.default : AT.default?.default || AT.autoTable

const TINTA = [21, 33, 31]
const SUAVE = [90, 106, 103]

/** Trae todo lo necesario para armar una factura (de sobres o hecha de cero). */
export async function datosFactura(id) {
  const { data: fac, error } = await sb.from('facturas').select('id,facturado_en,libre,cliente_nombre,moneda,notas,clientes(nombre)').eq('id', id).single()
  if (error) throw error
  if (fac.libre) {
    const { data: arts, error: e2 } = await sb.from('factura_articulos').select('*').eq('factura_id', id).order('orden')
    if (e2) throw e2
    return { fac, cliente: fac.clientes?.nombre || fac.cliente_nombre || '', articulos: arts || [] }
  }
  const { data: lineas, error: e3 } = await sb.from('factura_lineas').select('*, trabajos(nro_sobre, clientes(nombre))').eq('factura_id', id).order('id')
  if (e3) throw e3
  const filas = (lineas || []).map((l) => ({ ...l, nro_sobre: l.trabajos?.nro_sobre, cliente: l.trabajos?.clientes?.nombre }))
    .sort((a, b) => String(a.nro_sobre).localeCompare(String(b.nro_sobre), 'es', { numeric: true }) || a.devolucion - b.devolucion || a.id - b.id)
  return { fac, cliente: filas[0]?.cliente || '', filas }
}

function cabecera(doc, d) {
  const w = doc.internal.pageSize.getWidth()
  doc.setTextColor(...SUAVE); doc.setFontSize(9); doc.text('Cliente', 14, 18)
  doc.setTextColor(...TINTA); doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text(d.cliente || '—', 14, 25)
  doc.setFontSize(12); doc.text('Trabajos · Local 26', w - 14, 16, { align: 'right' })
  doc.setFontSize(11); doc.text('Factura', w - 14, 22, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...SUAVE)
  doc.text(`Factura N.º ${d.fac.id} — ${fecha(d.fac.facturado_en)}`, w - 14, 27, { align: 'right' })
  doc.setDrawColor(...TINTA); doc.setLineWidth(0.6); doc.line(14, 30, w - 14, 30)
}

const estilos = {
  theme: 'plain',
  styles: { fontSize: 9.5, textColor: TINTA, cellPadding: { top: 1.8, bottom: 1.8, left: 2, right: 2 }, lineColor: [213, 222, 219], lineWidth: { bottom: 0.2 } },
  headStyles: { fillColor: [240, 244, 243], textColor: SUAVE, fontStyle: 'bold', fontSize: 8.5 },
  footStyles: { fillColor: [240, 244, 243], textColor: TINTA, fontStyle: 'bold' },
  margin: { left: 14, right: 14 },
}

function cuerpoSobres(doc, d) {
  const cobradas = d.filas.filter((r) => !r.devolucion)
  const sum = (f) => cobradas.reduce((s, r) => s + (Number(f(r)) || 0), 0)
  const body = d.filas.map((r, i) => {
    const mismo = i > 0 && d.filas[i - 1].trabajo_id === r.trabajo_id
    const sobre = mismo ? '' : String(r.nro_sobre ?? '')
    if (r.devolucion) return [sobre, r.descripcion || '—', { content: 'Devolución', colSpan: 4, styles: { halign: 'right', fontStyle: 'italic', textColor: SUAVE } }]
    return [
      sobre, r.descripcion || '—',
      r.metal === 'oro' ? gramos(r.peso) : '—',
      r.metal === 'oro' ? gramosFino(r.peso_fino) : '—',
      r.metal && r.metal !== 'oro' && r.peso_fino != null ? `${gramosFino(r.peso_fino)} ${METALES[r.metal].toLowerCase()}` : '—',
      hechura(r.hechura, r.moneda),
    ]
  })
  const ars = sum((r) => (r.moneda === 'ARS' ? r.hechura : 0)), usd = sum((r) => (r.moneda === 'USD' ? r.hechura : 0))
  const plataF = sum((r) => (r.metal === 'plata' ? r.peso_fino : 0)), platinoF = sum((r) => (r.metal === 'platino' ? r.peso_fino : 0))
  const nSobres = new Set(d.filas.map((r) => r.trabajo_id)).size
  autoTable(doc, {
    ...estilos, startY: 36,
    head: [['N.º sobre', 'Ítem', 'Peso oro 18k', 'Oro fino', 'Granalla / platino', 'Hechura']],
    body,
    foot: [[
      { content: `Totales (${nSobres} sobre${nSobres === 1 ? '' : 's'})`, colSpan: 2 },
      gramos(sum((r) => (r.metal === 'oro' ? r.peso : 0))),
      gramosFino(sum((r) => (r.metal === 'oro' ? r.peso_fino : 0))),
      [plataF > 0 ? `${gramosFino(plataF)} granalla` : '', platinoF > 0 ? `${gramosFino(platinoF)} platino` : ''].filter(Boolean).join('\n') || '—',
      [ars ? `$ ${plata(ars)}` : '', usd ? `US$ ${plata(usd)}` : ''].filter(Boolean).join('\n') || '—',
    ]],
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 20 }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
    didParseCell: (h) => { if (h.section !== 'body' && h.column.index >= 2) h.cell.styles.halign = 'right' },
  })
}

function cuerpoLibre(doc, d) {
  const signo = d.fac.moneda === 'USD' ? 'US$' : '$'
  const total = d.articulos.reduce((s, a) => s + Number(a.subtotal || 0), 0)
  autoTable(doc, {
    ...estilos, startY: 36,
    head: [['Descripción', 'Cantidad', 'Precio unitario', 'Subtotal']],
    body: d.articulos.map((a) => [a.descripcion, String(Number(a.cantidad)).replace('.', ','), `${signo} ${plata(a.precio_unitario)}`, `${signo} ${plata(a.subtotal)}`]),
    foot: [[{ content: 'Total', colSpan: 3 }, `${signo} ${plata(total)}`]],
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    didParseCell: (h) => { if (h.section !== 'body' && h.column.index >= 1) h.cell.styles.halign = 'right' },
  })
  if (d.fac.notas) {
    doc.setFontSize(9); doc.setTextColor(...SUAVE)
    doc.text(doc.splitTextToSize(d.fac.notas, doc.internal.pageSize.getWidth() - 28), 14, doc.lastAutoTable.finalY + 8)
  }
}

/** Un PDF con una o varias facturas (cada una en su hoja). */
export async function pdfFacturas(ids) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  for (const [i, id] of ids.entries()) {
    const d = await datosFactura(id)
    if (i > 0) doc.addPage()
    cabecera(doc, d)
    if (d.fac.libre) cuerpoLibre(doc, d)
    else cuerpoSobres(doc, d)
  }
  return doc.output('blob')
}

export const nombreArchivo = (ids) => (ids.length === 1 ? `Factura ${ids[0]} - Local 26.pdf` : `Facturas ${ids.join('-')} - Local 26.pdf`)

export function descargar(blob, nombre) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = nombre
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
