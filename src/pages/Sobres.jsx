import { createPortal } from 'react-dom'
import { useEffect, useState, useCallback } from 'react'
import { sb, TIPOS, METALES, cargarListas, errorMsg, fecha, fechaCorta, hechura, gramos, num, fotoUrl, ir, estadoTexto, resolverTallerista, colorCliente, colorTallerista, hoyAR } from '../lib'
import { useTiempoReal } from '../tiempoReal'
import { subirFotoItem, agregarFotoItem, subirFoto, agregarFoto } from '../foto'
import { ListaClientes } from './Clientes'
import { CamposPresupuesto, SelectorMoneda } from '../components'

// Pestañas: las de ítems (taller, pendientes) muestran el sobre si alguno de sus ítems está en ese estado
export const PESTANAS = [
  ['todos', 'Sobres'],
  ['taller', 'En taller'],
  ['pendientes', 'Pendientes'],
  ['listos', 'Listos para facturar'],
  ['facturados', 'Facturados'],
  ['talleristas', 'Talleristas'],
  ['clientes', 'Clientes'],
]
const ESTADOS_SOBRE = {
  todos: ['presupuesto', 'esperando_confirmacion', 'taller', 'rechazado'],
  taller: ['taller', 'esperando_confirmacion'],
  pendientes: ['taller', 'esperando_confirmacion'],
  listos: ['listo_para_facturar'],
  facturados: ['facturado', 'entregado'],
}
const ESTADO_ITEM_TAB = { taller: 'taller', pendientes: 'pendiente' }

const rpc = async (fn, args) => {
  const { error } = await sb.rpc(fn, args)
  if (error) throw error
}
// ---------- Alerta: 5 días sin cambios → sobre en rojo para reclamar (salvo prórroga vigente) ----------
const DIAS_ALERTA = 5
const fechaAR = (ts) => (ts ? new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }) : null)
const diasEntre = (desde, hasta) => Math.round((Date.parse(hasta) - Date.parse(desde)) / 864e5)
export function alertaSobre(t, items = t.items || []) {
  const hoy = hoyAR()
  const esperas = []
  items.filter((i) => i.estado === 'taller').forEach((i) => {
    esperas.push({ desde: (i.talleres || []).at(-1)?.fecha || fechaAR(t.ingresado_en), quien: i.tallerista || 'el tallerista', taller: true })
  })
  if (items.some((i) => i.estado === 'pendiente')) esperas.push({ desde: fechaAR(t.estado_desde || t.ingresado_en), quien: 'el cliente', taller: false })
  if (!esperas.length) return null
  const vieja = esperas.sort((a, b) => a.desde.localeCompare(b.desde))[0]
  const dias = diasEntre(vieja.desde, hoy)
  const prorroga = t.prorroga_hasta && hoy <= t.prorroga_hasta
  return { ...vieja, dias, prorroga, roja: dias >= DIAS_ALERTA && !prorroga, talleristas: [...new Set(esperas.filter((e) => e.taller).map((e) => e.quien))] }
}

const dma = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : '')
const dm = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '')
// "$ 15.000,00 + 2,5 g oro 18k"
const textoPago = (x) => [x.pago != null ? hechura(x.pago, x.pago_moneda) : null, x.pago_oro18 != null ? gramos(x.pago_oro18) + ' oro 18k' : null].filter(Boolean).join(' + ')
// "$ 20.000,00 · Oro 1,5 g" (lo que esté cargado)
const textoPresupuesto = (it) => [
  it.presupuesto_hechura != null ? hechura(it.presupuesto_hechura, it.presupuesto_moneda) : null,
  it.presupuesto_metal ? METALES[it.presupuesto_metal] + (it.presupuesto_peso != null ? ' ' + gramos(it.presupuesto_peso) : '') : null,
].filter(Boolean).join(' · ')
const nombreItem = (it, total) => it.nombre || (total > 1 ? `Ítem ${it.numero}` : 'Trabajo')

// Nombre del tallerista con su color
function ChipTall({ id, nombre }) {
  if (!nombre) return <span className="chip est-taller">Sin tallerista</span>
  return <span className="chip chip-tall" style={{ background: colorTallerista(id) }}>{nombre}</span>
}

export default function Sobres({ params }) {
  const tab = PESTANAS.find((p) => p[0] === params.get('tab')) || PESTANAS[0]
  const [trabajos, setTrabajos] = useState([])
  const [conteo, setConteo] = useState({})
  const [listas, setListas] = useState({ clientes: [], talleristas: [] })
  const [buscar, setBuscar] = useState('')
  const [filtroTall, setFiltroTall] = useState('')
  const [detalleId, setDetalleId] = useState(null)
  const [error, setError] = useState('')
  const [cargando, setCargando] = useState(true)
  const [marcados, setMarcados] = useState([])

  const cargar = useCallback(async (silencioso) => {
    if (!silencioso) setCargando(true)
    let q = sb.from('vista_trabajos').select('*').order(tab[0] === 'facturados' ? 'facturado_en' : 'ingresado_en', { ascending: false })
    if (ESTADOS_SOBRE[tab[0]]) q = q.in('estado', ESTADOS_SOBRE[tab[0]])
    if (tab[0] === 'todos' || tab[0] === 'facturados') q = q.limit(300)
    const [{ data, error }, { data: itemsActivos }, { data: listos }] = await Promise.all([
      tab[0] === 'talleristas' || tab[0] === 'clientes' ? Promise.resolve({ data: [] }) : q,
      sb.from('items').select('trabajo_id,estado').in('estado', ['taller', 'pendiente']),
      sb.from('trabajos').select('id').eq('estado', 'listo_para_facturar'),
    ])
    if (error) setError(errorMsg(error))
    const ids = (data || []).map((t) => t.id)
    const porTrabajo = {}
    if (ids.length) {
      const [{ data: its }, { data: tr }] = await Promise.all([
        sb.from('items').select('*, talleristas(nombre)').in('trabajo_id', ids).order('numero'),
        sb.from('traspasos_taller').select('id,item_id,tallerista_id,fecha,hasta,pago,pago_moneda,pago_oro18,talleristas(nombre)').in('trabajo_id', ids).order('fecha').order('id'),
      ])
      const rec = {}
      ;(tr || []).forEach((x) => { (rec[x.item_id] ||= []).push(x) })
      ;(its || []).forEach((it) => { (porTrabajo[it.trabajo_id] ||= []).push({ ...it, tallerista: it.talleristas?.nombre, talleres: rec[it.id] || [] }) })
    }
    setTrabajos((data || []).map((t) => ({ ...t, items: porTrabajo[t.id] || [] })))
    // Contadores de las pestañas
    const enTaller = new Set(), pend = new Set()
    ;(itemsActivos || []).forEach((i) => (i.estado === 'taller' ? enTaller : pend).add(i.trabajo_id))
    setConteo({ taller: enTaller.size, pendientes: pend.size, listos: (listos || []).length })
    setCargando(false)
  }, [tab[0]]) // eslint-disable-line react-hooks/exhaustive-deps

  const recargarListas = () => cargarListas().then(setListas)
  useEffect(() => { cargar(); setMarcados([]); setDetalleId(null) }, [cargar])
  // Enlace directo a un sobre (lo usa el bot de Telegram): #/sobres?tab=todos&sobre=<id>
  const sobreParam = Number(params.get('sobre')) || null
  useEffect(() => { if (sobreParam) setDetalleId(sobreParam) }, [sobreParam, cargar])
  // Se actualiza solo cuando cambia algo (sin recargar la página)
  const [version, setVersion] = useState(0)
  useTiempoReal(() => { cargar(true); setVersion((v) => v + 1) }, ['trabajos', 'items', 'traspasos_taller', 'talleristas'])
  useEffect(() => { recargarListas() }, [])

  async function accion(fn) {
    setError('')
    try { await fn(); await cargar(); recargarListas(); return true } catch (e) { setError(errorMsg(e)); return false }
  }

  // Ventana de confirmación "Sí" / "No"
  const [confirmacion, setConfirmacion] = useState(null)
  const preguntar = (texto) => new Promise((resolve) => setConfirmacion({ texto, resolve }))
  const responderConf = (si) => { confirmacion.resolve(si); setConfirmacion(null) }

  // Cuánto se le pagó al tallerista (solo registro)
  const [pago, setPago] = useState(null)
  const preguntarPago = (texto) => new Promise((resolve) => setPago({ texto, resolve, monto: '', moneda: 'ARS', oro: '', error: '' }))
  function responderPago(ok) {
    if (!ok) { pago.resolve(null); setPago(null); return }
    const m = num(pago.monto), o = num(pago.oro)
    if (Number.isNaN(m) || Number.isNaN(o) || m < 0 || o < 0) return setPago({ ...pago, error: 'Revisá los números.' })
    if (m === null && o === null) return setPago({ ...pago, error: 'Cargá el monto, el oro 18k o los dos (pueden ser 0).' })
    pago.resolve({ monto: m, moneda: pago.moneda, oro: o }); setPago(null)
  }

  // Elegir tallerista de una lista
  const [eleccion, setEleccion] = useState(null)
  const elegirTallerista = (texto) => new Promise((resolve) => setEleccion({ texto, resolve }))
  const responderElec = (t) => { eleccion.resolve(t); setEleccion(null) }

  const estadoItemTab = ESTADO_ITEM_TAB[tab[0]]
  const b = tab[0] === 'todos' ? buscar.trim().toLowerCase() : ''
  const visibles = trabajos.filter((t) =>
    (!estadoItemTab || t.items.some((i) => i.estado === estadoItemTab)) &&
    (!b || t.nro_sobre.toLowerCase().includes(b) || t.cliente.toLowerCase().includes(b) || t.items.some((i) => (i.descripcion || '').toLowerCase().includes(b))) &&
    (!filtroTall || t.items.some((i) => String(i.tallerista_id) === filtroTall && (tab[0] !== 'taller' || i.estado === 'taller'))))
  // Ordenados por número de sobre, de menor a mayor (Facturados: por fecha de factura)
  if (tab[0] !== 'facturados') visibles.sort(porNumero)

  const activos = listas.talleristas.filter((x) => x.activo)
  const marcar = (id, si) => setMarcados((m) => (si ? [...m, id] : m.filter((x) => x !== id)))
  const textoElegidos = (n) => (n === 1 ? 'el sobre elegido' : `los ${n} sobres elegidos`)

  async function facturarMarcados() {
    if (!(await preguntar(`¿Estás seguro de facturar ${textoElegidos(marcados.length)}?`))) return
    ir('facturacion', { sobres: marcados.join(',') })
  }

  async function eliminarMarcados() {
    const elegidos = trabajos.filter((x) => marcados.includes(x.id))
    const nros = elegidos.map((x) => x.nro_sobre).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }))
    if (!(await preguntar(`¿Estás seguro de eliminar ${nros.length === 1 ? 'el sobre ' + nros[0] : 'los sobres ' + nros.join(', ')} con todos sus ítems y fotos? No se puede deshacer.`))) return
    const ok = await accion(async () => {
      for (const t of elegidos) {
        await rpc('eliminar_sobre', { p_trabajo: t.id })
        const { data: archivos } = await sb.storage.from('fotos').list(String(t.id), { limit: 1000 })
        if (archivos?.length) await sb.storage.from('fotos').remove(archivos.map((a) => `${t.id}/${a.name}`))
      }
    })
    if (ok !== false) setMarcados([])
  }

  async function devolverMarcados() {
    const tall = await elegirTallerista(`¿A qué tallerista ${marcados.length === 1 ? 'vuelve el sobre elegido' : `vuelven los ${marcados.length} sobres elegidos`}?`)
    if (!tall) return
    if (!(await preguntar(`¿Estás seguro de devolver ${textoElegidos(marcados.length)} al taller de ${tall.nombre}?`))) return
    accion(async () => {
      for (const t of trabajos.filter((x) => marcados.includes(x.id))) {
        for (const it of t.items.filter((i) => i.estado === 'listo')) await rpc('devolver_item', { p_item: it.id, p_tallerista: tall.id })
      }
    })
  }

  const ctx = { talleristas: listas.talleristas, clientes: listas.clientes, accion, preguntar, preguntarPago, elegirTallerista, cerrarDetalle: () => setDetalleId(null) }
  const detalle = trabajos.find((t) => t.id === detalleId)

  return (
    <section>
      <BarraVistas activo={tab[0]} conteo={conteo} />
      {tab[0] !== 'talleristas' && tab[0] !== 'clientes' && (
        <div className="filtros">
          {tab[0] === 'todos' && <input placeholder="Buscar por sobre, cliente o descripción" value={buscar} onChange={(e) => setBuscar(e.target.value)} />}
          {(tab[0] === 'taller' || tab[0] === 'todos') && (
            <select value={filtroTall} onChange={(e) => setFiltroTall(e.target.value)}>
              <option value="">Todos los talleristas</option>
              {listas.talleristas.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
            </select>
          )}
        </div>
      )}
      {tab[0] === 'listos' && visibles.length > 0 && (
        <div className="barra-lote card">
          <label className="todos-check">
            <input type="checkbox" checked={marcados.length === visibles.length} onChange={(e) => setMarcados(e.target.checked ? visibles.map((t) => t.id) : [])} />
            {marcados.length ? `${marcados.length} elegido${marcados.length > 1 ? 's' : ''}` : 'Elegir todos'}
          </label>
          <button className="btn ok" disabled={!marcados.length} onClick={facturarMarcados}>Facturar</button>
          <button className="btn" disabled={!marcados.length} onClick={devolverMarcados}>Devolver a taller</button>
          <button className="btn eliminar-rojo" disabled={!marcados.length} onClick={eliminarMarcados}>Eliminar</button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {tab[0] === 'talleristas' ? (
        <ResumenTalleristas abrir={(id) => setDetalleId(id)} talleristas={listas.talleristas} version={version} />
      ) : tab[0] === 'clientes' ? (
        <ListaClientes sinTitulo />
      ) : cargando ? <div className="vacio">Cargando…</div> : visibles.length === 0 ? <div className="vacio">No hay sobres acá.</div> : tab[0] === 'todos' ? (
        <div className="grupos-cliente">
          {porCliente(visibles).map((g) => (
            <div key={g.id} className="grupo-cliente">
              <div className="grupo-cliente-cab"><span className="punto-cliente" style={{ background: colorCliente(g.id) }} />{g.nombre}<span className="meta">{g.sobres.length} {g.sobres.length === 1 ? 'sobre' : 'sobres'}</span></div>
              <div className="lista">
                {g.sobres.map((t) => <Tarjeta key={t.id} t={t} abrir={() => setDetalleId(t.id)} recargar={() => cargar(true)} />)}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="lista">
          {visibles.map((t) => (
            <Tarjeta key={t.id} t={t} abrir={() => setDetalleId(t.id)} recargar={() => cargar(true)}
              marcado={tab[0] === 'listos' ? marcados.includes(t.id) : null} marcar={(si) => marcar(t.id, si)} />
          ))}
        </div>
      )}
      {detalleId && <DetalleCargado id={detalleId} t={detalle} ctx={ctx} recargar={cargar} version={version} cerrar={() => setDetalleId(null)} />}

      {pago && (
        <div className="modal-fondo centrado" onClick={() => responderPago(false)}>
          <form className="modal card confirmar" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); responderPago(true) }}>
            <p>{pago.texto}</p>
            <div className="campos-pago">
              <label>Monto
                <div className="con-moneda">
                  <SelectorMoneda valor={pago.moneda} onChange={(m) => setPago({ ...pago, moneda: m })} />
                  <input inputMode="decimal" value={pago.monto} onChange={(e) => setPago({ ...pago, monto: e.target.value, error: '' })} autoFocus />
                </div>
              </label>
              <label>Oro 18k (g)
                <input inputMode="decimal" value={pago.oro} onChange={(e) => setPago({ ...pago, oro: e.target.value, error: '' })} />
              </label>
            </div>
            <p className="ayuda">Es solo un registro: no se usa para facturar.</p>
            {pago.error && <div className="error">{pago.error}</div>}
            <div className="botones">
              <button className="btn ok">Aceptar</button>
              <button type="button" className="btn suave" onClick={() => responderPago(false)}>Cancelar</button>
            </div>
          </form>
        </div>
      )}
      {eleccion && (
        <div className="modal-fondo centrado" onClick={() => responderElec(null)}>
          <div className="modal card confirmar" onClick={(e) => e.stopPropagation()}>
            <p>{eleccion.texto}</p>
            <div className="lista-talleristas">
              {activos.map((x) => <button key={x.id} className="btn" onClick={() => responderElec(x)}>{x.nombre}</button>)}
              {activos.length === 0 && <div className="meta">No hay talleristas cargados.</div>}
            </div>
            <button className="btn suave" onClick={() => responderElec(null)}>Cancelar</button>
          </div>
        </div>
      )}
      {confirmacion && (
        <div className="modal-fondo centrado" onClick={() => responderConf(false)}>
          <div className="modal card confirmar" onClick={(e) => e.stopPropagation()}>
            <p>{confirmacion.texto}</p>
            <div className="botones">
              <button className="btn primario" onClick={() => responderConf(true)} autoFocus>Sí</button>
              <button className="btn suave" onClick={() => responderConf(false)}>No</button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

const porNumero = (a, b) => String(a.nro_sobre).localeCompare(String(b.nro_sobre), 'es', { numeric: true })

// Agrupa los sobres por cliente: cada grupo ordenado por número de sobre
function porCliente(sobres) {
  const g = {}
  sobres.forEach((t) => { (g[t.cliente_id] ||= { id: t.cliente_id, nombre: t.cliente, sobres: [] }).sobres.push(t) })
  const grupos = Object.values(g)
  grupos.forEach((x) => x.sobres.sort(porNumero))
  return grupos.sort((a, b) => a.nombre.localeCompare(b.nombre))
}

// ---------- Fotos (del sobre o de un ítem): ver grande, agregar, cambiar y borrar con ✕ ----------
function Galeria({ cargarFotos, subir, agregar, borrar, ctx, vacia, sinCambiar }) {
  const [fotos, setFotos] = useState(null) // [{ path, url, principal, id }]
  const [ver, setVer] = useState(0)
  const [ampliada, setAmpliada] = useState(false)
  const [subiendo, setSubiendo] = useState(false)
  const recargar = useCallback(async () => setFotos(await cargarFotos()), [cargarFotos])
  useEffect(() => { recargar() }, [recargar])

  async function nueva(e, modo) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setSubiendo(true)
    try {
      if (modo === 'cambiar' || !fotos?.length) { await subir(f); await recargar(); setVer(0) }
      else { await agregar(f); const n = fotos.length; await recargar(); setVer(n) }
    } catch (er) { window.alert(errorMsg(er)) }
    setSubiendo(false)
  }
  async function quitar(foto) {
    if (!(await ctx.preguntar('¿Borrar esta foto?'))) return
    try { await borrar(foto); setVer(0); await recargar() } catch (er) { window.alert(errorMsg(er)) }
  }

  if (!fotos) return null
  const actual = fotos[ver] || fotos[0]
  return (
    <div className="galeria">
      {actual ? (
        <div className="foto-con-x">
          <img src={actual.url} className="foto-grande clic" alt="Foto" onClick={() => setAmpliada(true)} title="Tocá para agrandar" />
          <button className="quitar-foto" onClick={() => quitar(actual)} aria-label="Borrar foto">×</button>
        </div>
      ) : vacia}
      {ampliada && actual && (
        <div className="foto-ampliada" onClick={() => setAmpliada(false)}>
          <img src={actual.url} alt="Foto" />
          <button className="cerrar-foto" aria-label="Cerrar">×</button>
        </div>
      )}
      {fotos.length > 1 && (
        <div className="miniaturas">
          {fotos.map((f, i) => (
            <button key={f.path} className={'miniatura' + (i === ver ? ' sel' : '')} onClick={() => setVer(i)}><img src={f.url} alt={'Foto ' + (i + 1)} /></button>
          ))}
        </div>
      )}
      <div className="botones-foto">
        {fotos.length > 0 && !sinCambiar && (
          <label className="btn suave archivo">{subiendo ? 'Subiendo…' : 'Cambiar foto'}
            <input type="file" accept="image/*" capture="environment" onChange={(e) => nueva(e, 'cambiar')} hidden />
          </label>
        )}
        <label className="btn suave archivo">{subiendo ? 'Subiendo…' : 'Agregar foto'}
          <input type="file" accept="image/*" capture="environment" onChange={(e) => nueva(e, 'agregar')} hidden />
        </label>
      </div>
    </div>
  )
}

// Fotos guardadas: principal (en la tabla) + adicionales (trabajo_fotos)
async function leerFotos(principal, filtroExtras) {
  const { data } = await filtroExtras(sb.from('trabajo_fotos').select('id,path')).order('id')
  const lista = [...(principal ? [{ path: principal, principal: true }] : []), ...(data || []).map((x) => ({ path: x.path, id: x.id }))]
  return Promise.all(lista.map(async (f) => ({ ...f, url: await fotoUrl(f.path) })))
}
// Borra una foto; si era la principal, la siguiente pasa a ser la principal
async function borrarFoto(foto, tabla, id, extras) {
  if (foto.principal) {
    const sig = extras.find((x) => !x.principal)
    const { error } = await sb.from(tabla).update({ foto_path: sig ? sig.path : null }).eq('id', id)
    if (error) throw error
    if (sig) await sb.from('trabajo_fotos').delete().eq('id', sig.id)
  } else {
    const { error } = await sb.from('trabajo_fotos').delete().eq('id', foto.id)
    if (error) throw error
  }
  await sb.storage.from('fotos').remove([foto.path])
}

// ---------- Recorrido de talleres de un ítem: verde = está ahí ahora, gris = ya salió ----------
function Recorrido({ it, siempre }) {
  const lista = it.talleres || []
  const enTaller = it.estado === 'taller'
  if (!lista.length || (!siempre && enTaller && lista.length === 1)) return null
  return (
    <div className="recorrido">
      {lista.map((x, i) => {
        const actual = enTaller && i === lista.length - 1
        return (
          <span key={x.id} className="paso-envoltura">
            {i > 0 && <span className="flecha">→</span>}
            <span className={'paso ' + (actual ? 'actual' : 'pasado')} style={actual ? { background: colorTallerista(x.tallerista_id) } : undefined}>{x.talleristas?.nombre} <small>{dm(x.fecha)}</small></span>
          </span>
        )
      })}
    </div>
  )
}

// ---------- Chip de estado del sobre ----------
function ChipSobre({ t }) {
  const its = t.items || []
  if (t.estado === 'taller' || t.estado === 'esperando_confirmacion') {
    const nT = its.filter((i) => i.estado === 'taller').length
    const nP = its.filter((i) => i.estado === 'pendiente').length
    if (its.length === 1 && nT === 1) return <ChipTall id={its[0].tallerista_id} nombre={its[0].tallerista} />
    if (its.length > 1) {
      return (
        <span className="chips">
          {nT > 0 && <span className="chip est-taller">{nT} en taller</span>}
          {nP > 0 && <span className="chip est-esperando_confirmacion">{nP} pendiente{nP > 1 ? 's' : ''}</span>}
        </span>
      )
    }
  }
  return <span className={'chip est-' + t.estado}>{estadoTexto(t)}</span>
}

// ---------- Tarjeta de un sobre: solo número, quién lo tiene y desde cuándo (color del cliente) ----------
function Tarjeta({ t, abrir, marcado, marcar, recargar }) {
  // Un renglón por tallerista que tiene ítems del sobre ahora
  const enTaller = {}
  t.items.filter((i) => i.estado === 'taller').forEach((i) => {
    const k = i.tallerista_id || 0
    const desde = (i.talleres || []).at(-1)?.fecha || t.ingresado_en.slice(0, 10)
    if (!enTaller[k] || desde < enTaller[k].desde) enTaller[k] = { id: i.tallerista_id, nombre: i.tallerista || 'Sin tallerista', desde }
  })
  const lineas = Object.values(enTaller).sort((a, b) => a.desde.localeCompare(b.desde))
  const pendientes = t.items.filter((i) => i.estado === 'pendiente').length
  const otro = { listo_para_facturar: 'Listo para facturar', facturado: 'Facturado', entregado: 'Entregado', rechazado: 'Rechazado – para devolver' }[t.estado]
  const alerta = alertaSobre(t)
  const roja = alerta?.roja

  const nombres = t.items.map((i) => i.nombre || i.descripcion).filter(Boolean)
  const [foto, setFoto] = useState(null)
  // Prórroga directo desde la miniatura, sin abrir el sobre
  const [prorroga, setProrroga] = useState(null) // null = cerrado; texto = días que se están escribiendo
  const [guardandoP, setGuardandoP] = useState(false)
  const parar = (e) => e.stopPropagation()
  async function darProrroga(e) {
    e.preventDefault(); e.stopPropagation()
    const n = parseInt(prorroga, 10)
    if (!n || n < 1 || n > 365) return
    const d = new Date(hoyAR() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n)
    setGuardandoP(true)
    const { error } = await sb.from('trabajos').update({ prorroga_hasta: d.toISOString().slice(0, 10) }).eq('id', t.id)
    setGuardandoP(false)
    if (error) return alert(errorMsg(error))
    setProrroga(null)
    recargar?.()
  }
  useEffect(() => {
    if (!foto) return
    const tecla = (e) => { if (e.key === 'Escape') setFoto(null) }
    document.addEventListener('keydown', tecla)
    return () => document.removeEventListener('keydown', tecla)
  }, [foto])
  async function verFoto(e) {
    e.stopPropagation(); e.preventDefault()
    const url = await fotoUrl(t.foto_path)
    if (url) setFoto(url)
  }

  return (
    <div className={'card sobre tile compacta' + (marcado ? ' marcado' : '') + (roja ? ' alerta' : '')} style={{ '--cliente': roja ? 'var(--alerta)' : colorCliente(t.cliente_id) }} onClick={abrir} role="button" title={t.cliente}>
      <div className="tile-cab">
        {marcado !== null && marcado !== undefined && (
          <input type="checkbox" className="check-sobre" checked={marcado} onClick={(e) => e.stopPropagation()} onChange={(e) => marcar(e.target.checked)} aria-label={'Elegir sobre ' + t.nro_sobre} />
        )}
        <span className="nro">{t.nro_sobre}</span>
        <span className="tile-cliente">{t.cliente}</span>
      </div>
      {nombres.length > 0 && <div className="tile-items">{nombres.join(' · ')}</div>}
      {roja && <div className="tile-alerta" title={alerta.taller ? 'Reclamar al tallerista' : 'Reclamar respuesta al cliente'}>⚠ Reclamar · {alerta.dias} días</div>}
      {roja && !['facturado', 'entregado'].includes(t.estado) && (prorroga === null ? (
        <button type="button" className="tile-btn-prorroga" onClick={(e) => { parar(e); setProrroga('') }}>Dar prórroga</button>
      ) : (
        <form className="tile-form-prorroga" onClick={parar} onSubmit={darProrroga}>
          <input inputMode="numeric" value={prorroga} onChange={(e) => setProrroga(e.target.value.replace(/\D/g, ''))} placeholder="Días" autoFocus aria-label="Días de prórroga" />
          <button className="btn ok chico" disabled={!parseInt(prorroga, 10) || guardandoP}>{guardandoP ? '…' : 'OK'}</button>
          <button type="button" className="btn suave chico" onClick={(e) => { parar(e); setProrroga(null) }} aria-label="Cancelar">×</button>
        </form>
      ))}
      {!roja && alerta?.prorroga && <div className="tile-prorroga">Prórroga hasta {dma(t.prorroga_hasta)}</div>}
      <div className="tile-pie">
        <div className="tile-estados">
          {pendientes > 0 && <span className="estado-tile est-pend">Pendiente{pendientes > 1 ? ` (${pendientes})` : ''}</span>}
          {lineas.map((l) => <span key={l.id || 0} className="estado-tile est-tall" title={'En taller desde ' + dma(l.desde)}>{l.nombre} · {dma(l.desde).slice(0, 5)}</span>)}
          {t.estado === 'listo_para_facturar' && <span className="estado-tile est-listo">Listo</span>}
          {(t.estado === 'facturado' || t.estado === 'entregado') && <span className="estado-tile est-fact">{t.estado === 'entregado' ? 'Entregado' : 'Fact. ' + t.factura_id}</span>}
          {t.estado === 'rechazado' && <span className="estado-tile est-fact">{otro}</span>}
        </div>
        {t.foto_path && (
          <button type="button" className="ver-foto" onClick={verFoto} aria-label="Ver foto" title="Ver foto">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-8.5 8.5" />
            </svg>
          </button>
        )}
      </div>
      {/* Ventana emergente a pantalla completa (fuera del recuadro, para que no quede chica adentro) */}
      {foto && createPortal(
        <div className="foto-ampliada foto-emergente" onClick={(e) => { e.stopPropagation(); setFoto(null) }} role="dialog" aria-label={'Foto del sobre ' + t.nro_sobre}>
          <div className="foto-emergente-cab">
            <b>Sobre {t.nro_sobre}</b><span>{t.cliente}</span>
          </div>
          <img src={foto} alt={'Foto del sobre ' + t.nro_sobre} onClick={(e) => e.stopPropagation()} />
          <button className="cerrar-foto" aria-label="Cerrar" onClick={(e) => { e.stopPropagation(); setFoto(null) }}>×</button>
        </div>,
        document.body,
      )}
    </div>
  )
}

// ---------- Botones de cada ítem (dentro del sobre abierto) ----------
function AccionesItem({ it, total, t, ctx }) {
  const opciones = ctx.talleristas.filter((x) => x.activo && x.id !== it.tallerista_id)
  const [cambiando, setCambiando] = useState(false)
  const [destino, setDestino] = useState('')
  const [otro, setOtro] = useState('')
  const elegido = destino || (opciones[0] ? String(opciones[0].id) : 'otro')
  const quien = total > 1 ? `el ítem ${it.numero} del sobre ${t.nro_sobre}` : `el sobre ${t.nro_sobre}`
  async function cambiarTaller() {
    const nombre = elegido === 'otro' ? otro.trim() : opciones.find((x) => String(x.id) === elegido)?.nombre
    if (!nombre) return ctx.accion(async () => { throw new Error('Escribí el nombre del tallerista.') })
    const texto = it.tallerista ? `¿Estás seguro de pasar ${quien} de ${it.tallerista} a ${nombre}?` : `¿Estás seguro de pasar ${quien} a ${nombre}?`
    if (!(await ctx.preguntar(texto))) return
    ctx.accion(async () => {
      const id = elegido === 'otro' ? await resolverTallerista(nombre, ctx.talleristas) : Number(elegido)
      await rpc('asignar_tallerista_item', { p_item: it.id, p_tallerista: id })
      setDestino(''); setOtro(''); setCambiando(false)
    })
  }

  async function listo() {
    const p = await ctx.preguntarPago(`${total > 1 ? `Ítem ${it.numero} del sobre ${t.nro_sobre}` : `Sobre ${t.nro_sobre}`} listo. ¿Cuánto le pagaste${it.tallerista ? ' a ' + it.tallerista : ''} por este trabajo?`)
    if (!p) return
    ctx.accion(() => rpc('marcar_item_listo', { p_item: it.id, p_pago: p.monto, p_moneda: p.moneda, p_oro18: p.oro }), { quedarSi: (l) => l.some((i) => i.estado === 'taller') })
  }

  const responder = async (aceptado) => {
    const pres = textoPresupuesto(it)
    const texto = aceptado
      ? `¿El cliente aceptó el presupuesto de ${quien}${pres ? ` (${pres})` : ''}? Pasa al taller${it.tallerista ? ' de ' + it.tallerista : ''}.`
      : `¿El cliente rechazó el presupuesto de ${quien}?`
    if (!(await ctx.preguntar(texto))) return
    ctx.accion(() => rpc('responder_item', { p_item: it.id, p_aceptado: aceptado }), { quedarSi: (l) => l.some((i) => i.estado === 'pendiente') })
  }

  return (
    <>
      {it.estado === 'pendiente' && (
        <div className="acciones">
          <button className="btn ok" onClick={() => responder(true)}>Aceptado</button>
          <button className="btn peligro" onClick={() => responder(false)}>Rechazado</button>
        </div>
      )}
      {it.estado === 'taller' && (
        <div className="acciones-taller">
          {!cambiando ? (
            <button className="btn" onClick={() => setCambiando(true)}>{it.tallerista ? 'Cambiar de taller' : 'Asignar tallerista'}</button>
          ) : (
            <div className="cambio-taller">
              <select value={elegido} onChange={(e) => setDestino(e.target.value)} aria-label="Tallerista" autoFocus>
                {opciones.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
                <option value="otro">Otro…</option>
              </select>
              {elegido === 'otro' && <input value={otro} onChange={(e) => setOtro(e.target.value)} placeholder="Nombre" autoFocus />}
              <button className="btn primario" onClick={cambiarTaller}>Aceptar</button>
              <button className="btn suave" onClick={() => { setCambiando(false); setDestino(''); setOtro('') }}>Cancelar</button>
            </div>
          )}
          <button className="btn ok" onClick={listo}>{total > 1 ? `Listo para facturar: ${nombreItem(it, total)}` : 'Listo para facturar'}</button>
        </div>
      )}
    </>
  )
}

// ---------- Pestaña Talleristas: paneles con cuántos sobres tiene cada uno; al tocar uno, su detalle ----------
function ResumenTalleristas({ abrir, talleristas, version }) {
  const [filas, setFilas] = useState(null)
  const [elegido, setElegido] = useState(null)

  useEffect(() => {
    sb.from('traspasos_taller')
      .select('id,fecha,hasta,pago,pago_moneda,pago_oro18,tallerista_id,talleristas(nombre),items(numero,nombre,descripcion,estado),trabajos(id,nro_sobre,cliente_id,clientes(nombre))')
      .order('fecha', { ascending: false }).order('id', { ascending: false }).limit(2000)
      .then(({ data }) => setFilas(data || []))
  }, [version])

  if (!filas) return <div className="vacio">Cargando…</div>

  const porTall = {}
  filas.forEach((x) => { (porTall[x.tallerista_id] ||= []).push(x) })
  const actualesDe = (id) => (porTall[id] || []).filter((x) => !x.hasta && x.items?.estado === 'taller')
  const sobresDe = (id) => new Set(actualesDe(id).map((x) => x.trabajos?.id)).size
  const lista = talleristas.filter((t) => t.activo || porTall[t.id]).sort((a, b) => sobresDe(b.id) - sobresDe(a.id) || a.nombre.localeCompare(b.nombre))

  if (elegido) {
    const t = talleristas.find((x) => x.id === elegido)
    return <DetalleTallerista t={t} filas={porTall[elegido] || []} abrir={abrir} volver={() => setElegido(null)} />
  }
  if (!lista.length) return <div className="vacio">Todavía no hay talleristas cargados.</div>
  return (
    <div className="paneles-tall">
      {lista.map((t) => {
        const n = sobresDe(t.id)
        return (
          <button key={t.id} className="panel-tall" style={{ '--tall': colorTallerista(t.id) }} onClick={() => setElegido(t.id)}>
            <span className="panel-nombre">{t.nombre}</span>
            <span className="panel-num">{n}</span>
            <span className="panel-txt">{n === 1 ? 'sobre en su taller' : 'sobres en su taller'}</span>
          </button>
        )
      })}
    </div>
  )
}

function DetalleTallerista({ t, filas, abrir, volver }) {
  const [verTodos, setVerTodos] = useState(false)
  const actuales = filas.filter((x) => !x.hasta && x.items?.estado === 'taller')
  const terminados = filas.filter((x) => x.hasta)
  const total = (m) => terminados.filter((x) => x.pago != null && x.pago_moneda === m).reduce((s, x) => s + Number(x.pago), 0)
  const totalOro = terminados.reduce((s, x) => s + Number(x.pago_oro18 || 0), 0)
  const trabajo = (x) => x.items?.nombre || x.items?.descripcion || ''
  const sobre = (x) => x.trabajos?.nro_sobre

  return (
    <div className="detalle-tall">
      <button className="btn suave volver-tall" onClick={volver}>← Todos los talleristas</button>
      <div className="card grupo-tallerista" style={{ borderTop: `5px solid ${colorTallerista(t?.id)}` }}>
        <div className="grupo-cab"><b style={{ color: colorTallerista(t?.id) }}>{t?.nombre}</b><span className="meta">{actuales.length} {actuales.length === 1 ? 'trabajo' : 'trabajos'} en su taller</span></div>

        <h4 className="sub">Tiene ahora</h4>
        {actuales.length ? (
          <table className="tabla compacta">
            <thead><tr><th>Sobre</th><th>Cliente</th><th>Trabajo</th><th className="d">Entregado</th></tr></thead>
            <tbody>
              {actuales.map((x) => (
                <tr key={x.id} className="clic" onClick={() => abrir(x.trabajos.id)}>
                  <td><b>{sobre(x)}</b></td>
                  <td><span className="punto-cliente" style={{ background: colorCliente(x.trabajos?.cliente_id) }} />{x.trabajos?.clientes?.nombre}</td>
                  <td className="meta">{trabajo(x)}</td><td className="d">{dma(x.fecha)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div className="meta">No tiene trabajos en este momento.</div>}

        <h4 className="sub">Tuvo</h4>
        {terminados.length ? (
          <>
            <table className="tabla compacta">
              <thead><tr><th>Sobre</th><th>Trabajo</th><th className="d">Entregado</th><th className="d">Salió</th><th className="d">Pagado</th></tr></thead>
              <tbody>
                {(verTodos ? terminados : terminados.slice(0, 15)).map((x) => (
                  <tr key={x.id} className="clic" onClick={() => abrir(x.trabajos.id)}>
                    <td><b>{sobre(x)}</b> <span className="meta">{x.trabajos?.clientes?.nombre}</span></td>
                    <td className="meta">{trabajo(x)}</td>
                    <td className="d">{dma(x.fecha)}</td><td className="d">{dma(x.hasta)}</td>
                    <td className="d">{x.pago == null && x.pago_oro18 == null ? <span className="meta">Pasó a otro taller</span> : textoPago(x)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><td colSpan={4}>Total pagado</td><td className="d">
                  {total('ARS') > 0 && <div>{hechura(total('ARS'), 'ARS')}</div>}
                  {total('USD') > 0 && <div>{hechura(total('USD'), 'USD')}</div>}
                  {totalOro > 0 && <div>{gramos(totalOro)} oro 18k</div>}
                  {!total('ARS') && !total('USD') && !totalOro && '—'}
                </td></tr>
              </tfoot>
            </table>
            {terminados.length > 15 && <button className="btn suave" onClick={() => setVerTodos(!verTodos)}>{verTodos ? 'Ver menos' : `Ver los ${terminados.length}`}</button>}
          </>
        ) : <div className="meta">Todavía no terminó ningún trabajo.</div>}
      </div>
    </div>
  )
}

// ---------- Detalle de un sobre (con sus ítems) ----------
// Si el sobre no está en la lista cargada (p. ej. desde Talleristas), lo trae.
function DetalleCargado({ id, t, ctx, recargar, version, cerrar }) {
  const [sobre, setSobre] = useState(t || null)
  const [items, setItems] = useState(t?.items || null)
  const cargar = useCallback(async () => {
    const [{ data: s }, { data: its }, { data: tr }] = await Promise.all([
      sb.from('vista_trabajos').select('*').eq('id', id).single(),
      sb.from('items').select('*, talleristas(nombre)').eq('trabajo_id', id).order('numero'),
      sb.from('traspasos_taller').select('id,item_id,tallerista_id,fecha,hasta,pago,pago_moneda,pago_oro18,talleristas(nombre)').eq('trabajo_id', id).order('fecha').order('id'),
    ])
    const rec = {}
    ;(tr || []).forEach((x) => { (rec[x.item_id] ||= []).push(x) })
    setSobre(s)
    const lista = (its || []).map((it) => ({ ...it, tallerista: it.talleristas?.nombre, talleres: rec[it.id] || [] }))
    setItems(lista)
    return lista
  }, [id])
  useEffect(() => { cargar() }, [cargar, version])
  if (!sobre || !items) return null
  const refrescar = async () => { await cargar(); recargar() }
  // Después de cada cambio (aceptar, pasar de taller, listo, etc.) se cierra el sobre y se vuelve al panel
  return <Detalle t={sobre} items={items} ctx={{ ...ctx, accion: async (fn, { quedarSi } = {}) => {
    const ok = await ctx.accion(fn)
    const lista = await cargar()
    // Si al sobre le quedan ítems por terminar (en taller o pendientes), queda abierto para seguir con los otros
    if (ok && !(quedarSi && quedarSi(lista))) cerrar()
    return ok
  } }} recargar={refrescar} cerrar={cerrar} />
}

// Dentro del sobre: aviso de reclamo y prórroga en días
function AlertaDetalle({ t, items, ctx }) {
  const [dias, setDias] = useState('')
  const [abierto, setAbierto] = useState(false)
  const alerta = alertaSobre(t, items)
  if (!alerta) return null
  const editable = !['facturado', 'entregado'].includes(t.estado)
  async function guardar(hasta) {
    const { error } = await sb.from('trabajos').update({ prorroga_hasta: hasta }).eq('id', t.id)
    if (error) throw error
  }
  async function darProrroga() {
    const n = parseInt(dias, 10)
    if (!n || n < 1 || n > 365) return
    const d = new Date(hoyAR() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n)
    const hasta = d.toISOString().slice(0, 10)
    if (!(await ctx.preguntar(`¿Dar ${n} día${n > 1 ? 's' : ''} más de prórroga al sobre ${t.nro_sobre}? Se vuelve a marcar en rojo el ${dma(new Date(Date.parse(hasta) + 864e5).toISOString().slice(0, 10))} si sigue igual.`))) return
    if (await ctx.accion(() => guardar(hasta))) { setDias(''); setAbierto(false); ctx.cerrarDetalle() }
  }
  const quien = alerta.taller ? (alerta.talleristas.join(', ') || 'el tallerista') : 'el cliente'
  return (
    <div className={'alerta-detalle' + (alerta.roja ? ' roja' : '')}>
      <div>
        {alerta.roja
          ? <b>⚠ Lleva {alerta.dias} días sin cambios: reclamale a {quien}.</b>
          : <b>Lleva {alerta.dias} día{alerta.dias === 1 ? '' : 's'} en este estado{alerta.dias < DIAS_ALERTA ? ` (se marca en rojo a los ${DIAS_ALERTA})` : ''}.</b>}
        {alerta.prorroga && <div className="meta">Prórroga hasta el {dma(t.prorroga_hasta)}. Al día siguiente se vuelve a marcar en rojo.</div>}
      </div>
      {editable && (abierto ? (
        <div className="prorroga-form">
          <label>Días más
            <input inputMode="numeric" value={dias} onChange={(e) => setDias(e.target.value.replace(/\D/g, ''))} autoFocus placeholder="Ej.: 3" />
          </label>
          <div className="botones-par">
            <button className="btn ok" onClick={darProrroga} disabled={!parseInt(dias, 10)}>Aceptar</button>
            <button className="btn suave" onClick={() => setAbierto(false)}>Cancelar</button>
          </div>
        </div>
      ) : (
        <div className="botones-par">
          <button className="btn" onClick={() => setAbierto(true)}>{alerta.prorroga ? 'Cambiar prórroga' : 'Dar prórroga'}</button>
          {alerta.prorroga && <button className="btn suave" onClick={async () => { if (await ctx.preguntar('¿Quitar la prórroga?')) { if (await ctx.accion(() => guardar(null))) ctx.cerrarDetalle() } }}>Quitar prórroga</button>}
        </div>
      ))}
    </div>
  )
}

function Detalle({ t, items, ctx, recargar, cerrar }) {
  const cargarFotosSobre = useCallback(async () => {
    const { data } = await sb.from('trabajos').select('foto_path').eq('id', t.id).single()
    return leerFotos(data?.foto_path, (q) => q.eq('trabajo_id', t.id).is('item_id', null))
  }, [t.id])
  const [hist, setHist] = useState([])
  const [nuevo, setNuevo] = useState(null)
  const editable = !['facturado', 'entregado'].includes(t.estado)

  useEffect(() => {
    sb.from('historial_estados').select('*').eq('trabajo_id', t.id).order('cambiado_en').then(({ data }) => setHist(data || []))
  }, [t.id, t.estado])

  // Cambiar el cliente del sobre
  const [cliente, setCliente] = useState(null) // { sel: id del cliente o 'nuevo', nuevo: nombre }
  async function guardarCliente() {
    let c = cliente.sel === 'nuevo' ? null : ctx.clientes.find((x) => String(x.id) === String(cliente.sel))
    const nombre = c ? c.nombre : cliente.nuevo.trim()
    if (!nombre) return
    if (!c) c = ctx.clientes.find((x) => x.nombre.toLowerCase() === nombre.toLowerCase()) || null
    if (c?.id === t.cliente_id) return setCliente(null)
    if (!(await ctx.preguntar(`¿Estás seguro de pasar el sobre ${t.nro_sobre} de ${t.cliente} a ${nombre}?`))) return
    await ctx.accion(async () => {
      if (!c) {
        const { data, error } = await sb.from('clientes').insert({ nombre }).select('id,nombre').single()
        if (error) throw error
        c = data
      }
      await rpc('cambiar_cliente_sobre', { p_trabajo: t.id, p_cliente: c.id })
    })
    setCliente(null)
    ctx.cerrarDetalle()
  }

  // Eliminar el sobre
  async function eliminar() {
    const extra = ['facturado', 'entregado'].includes(t.estado) ? ' Ya está facturado: también se quita de la cuenta del cliente.' : ''
    if (!(await ctx.preguntar(`¿Estás seguro de eliminar el sobre ${t.nro_sobre} con todos sus ítems y fotos? No se puede deshacer.${extra}`))) return
    await ctx.accion(async () => {
      await rpc('eliminar_sobre', { p_trabajo: t.id })
      // Borrar las fotos guardadas del sobre
      const { data: archivos } = await sb.storage.from('fotos').list(String(t.id), { limit: 1000 })
      if (archivos?.length) await sb.storage.from('fotos').remove(archivos.map((a) => `${t.id}/${a.name}`))
    })
    ctx.cerrarDetalle()
  }

  const [faltan, setFaltan] = useState(false)
  async function agregarItem() {
    if (!nuevo.nombre.trim() || !nuevo.descripcion.trim() || !nuevo.tallerista.trim()) return setFaltan('Completá el nombre, la descripción y el tallerista.')
    const h = num(nuevo.pres.hechura), p = nuevo.pres.metal ? num(nuevo.pres.peso) : null
    if (Number.isNaN(h) || Number.isNaN(p)) return setFaltan('Revisá la hechura y el peso.')
    setFaltan(false)
    const tallId = await resolverTallerista(nuevo.tallerista, ctx.talleristas)
    const esPres = t.tipo === 'presupuesto'
    await ctx.accion(() => rpc('agregar_item_sobre', { p: {
      trabajo_id: t.id, nombre: nuevo.nombre, descripcion: nuevo.descripcion, tallerista_id: tallId,
      presupuesto_hechura: esPres ? h : null, presupuesto_moneda: esPres && h !== null ? nuevo.pres.moneda : null,
      presupuesto_metal: esPres ? nuevo.pres.metal || null : null, presupuesto_peso: esPres ? p : null,
    } }))
    setNuevo(null)
  }

  const ESTADO_H = { presupuesto: 'Presupuesto', esperando_confirmacion: 'Pendiente', rechazado: 'Rechazado', taller: 'En taller', listo_para_facturar: 'Listo para facturar', facturado: 'Facturado', entregado: 'Entregado' }

  return (
    <div className="modal-fondo" onClick={cerrar}>
      <div className="modal card detalle" onClick={(e) => e.stopPropagation()}>
        <button className="cerrar" onClick={cerrar} aria-label="Cerrar">×</button>
        <h2>Sobre {t.nro_sobre}</h2>
        <div className="meta"><span className="punto-cliente" style={{ background: colorCliente(t.cliente_id) }} /><a href={'#/clientes?id=' + t.cliente_id}>{t.cliente}</a> · {TIPOS[t.tipo]} · <ChipSobre t={{ ...t, items }} /></div>
        {cliente === null ? (
          <button className="btn suave cambiar-cliente" onClick={() => setCliente({ sel: String(t.cliente_id), nuevo: '' })}>Cambiar cliente</button>
        ) : (
          <div className="cambio-cliente">
            <select value={cliente.sel} onChange={(e) => setCliente({ ...cliente, sel: e.target.value })} aria-label="Cliente" autoFocus>
              {ctx.clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              <option value="nuevo">+ Cliente nuevo…</option>
            </select>
            {cliente.sel === 'nuevo' && <input value={cliente.nuevo} onChange={(e) => setCliente({ ...cliente, nuevo: e.target.value })} placeholder="Nombre del cliente nuevo" autoFocus />}
            <div className="botones-par">
              <button className="btn ok" onClick={guardarCliente}>Aceptar</button>
              <button className="btn suave" onClick={() => setCliente(null)}>Cancelar</button>
            </div>
          </div>
        )}

        <AlertaDetalle t={t} items={items} ctx={ctx} />

        {items.filter((i) => i.estado === 'pendiente').length > 1 && (
          <div className="acciones-detalle aceptar-todos">
            <div><b>{items.filter((i) => i.estado === 'pendiente').length} presupuestos pendientes</b><div className="meta">Podés aceptarlos todos juntos o uno por uno abajo.</div></div>
            <button className="btn ok" onClick={async () => {
              const pend = items.filter((i) => i.estado === 'pendiente')
              if (!(await ctx.preguntar(`¿El cliente aceptó los presupuestos de los ${pend.length} ítems del sobre ${t.nro_sobre}? Pasan todos al taller.`))) return
              ctx.accion(async () => { for (const i of pend) await rpc('responder_item', { p_item: i.id, p_aceptado: true }) })
            }}>Aceptar todos</button>
          </div>
        )}
        <div className="fotos-sobre-detalle">
          <h4 className="sub">Fotos del sobre</h4>
          <Galeria ctx={ctx} sinCambiar
            cargarFotos={cargarFotosSobre}
            subir={(f) => subirFoto(t.id, f)} agregar={(f) => agregarFoto(t.id, f)}
            borrar={async (foto) => {
              const extras = await leerFotos(null, (q) => q.eq('trabajo_id', t.id).is('item_id', null))
              await borrarFoto(foto, 'trabajos', t.id, extras)
            }}
            vacia={<div className="meta">Sin fotos del sobre.</div>} />
        </div>

        {items.map((it) => (
          <ItemDetalle key={it.id} it={it} t={t} total={items.length} ctx={ctx} recargar={recargar} />
        ))}

        {editable && (nuevo ? (
          <div className="item-detalle nuevo">
            <b>Nuevo ítem</b>
            <label>Nombre<input value={nuevo.nombre} onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} placeholder="Ej.: Anillo con piedra" /></label>
            <label>Descripción<textarea rows={2} value={nuevo.descripcion} onChange={(e) => setNuevo({ ...nuevo, descripcion: e.target.value })} /></label>
            <label>Tallerista
              <input list="tall-nuevo-item" value={nuevo.tallerista} onChange={(e) => setNuevo({ ...nuevo, tallerista: e.target.value })} placeholder="Quién va a hacer el trabajo" />
              <datalist id="tall-nuevo-item">{ctx.talleristas.filter((x) => x.activo).map((x) => <option key={x.id} value={x.nombre} />)}</datalist>
            </label>
            {t.tipo === 'presupuesto' && (
              <>
                <h4 className="sub">Presupuesto (queda pendiente hasta que el cliente lo acepte)</h4>
                <CamposPresupuesto v={nuevo.pres} set={(pres) => setNuevo({ ...nuevo, pres })} />
              </>
            )}
            {faltan && <div className="error">{faltan}</div>}
            <div className="botones-par">
              <button className="btn ok" onClick={agregarItem}>Agregar</button>
              <button className="btn suave" onClick={() => setNuevo(null)}>Cancelar</button>
            </div>
          </div>
        ) : (
          <button className="btn suave" onClick={() => setNuevo({ nombre: '', descripcion: '', tallerista: '', pres: { hechura: '', moneda: 'ARS', metal: '', peso: '' } })}>+ Agregar ítem a este sobre</button>
        ))}

        {t.factura_id && (
          <div className="acciones-detalle">
            <div><b>Factura N.º {t.factura_id}</b><div className="meta">Facturado {fecha(t.facturado_en)}</div></div>
            <button className="btn primario" onClick={() => ir('facturados', { factura: t.factura_id })}>Ver factura</button>
          </div>
        )}
        {(t.estado === 'facturado' || t.estado === 'rechazado') && (
          <div className="acciones-detalle">
            <button className="btn primario" onClick={async () => (await ctx.preguntar(`¿Confirmás que entregaste el sobre ${t.nro_sobre}?`)) && ctx.accion(async () => {
              const { error } = await sb.from('trabajos').update({ estado: 'entregado' }).eq('id', t.id)
              if (error) throw error
            })}>Entregado</button>
          </div>
        )}
        {t.estado === 'listo_para_facturar' && (
          <div className="acciones-detalle">
            <button className="btn ok" onClick={() => ir('facturacion', { sobres: t.id })}>Enviar a facturación</button>
          </div>
        )}

        <h3>Historial del sobre</h3>
        <table className="tabla compacta">
          <tbody>
            {hist.map((h) => (
              <tr key={h.id}><td>{fecha(h.cambiado_en)}</td><td>{ESTADO_H[h.estado_nuevo]}</td></tr>
            ))}
          </tbody>
        </table>
        <button className="btn peligro eliminar-sobre" onClick={eliminar}>Eliminar sobre</button>
      </div>
    </div>
  )
}

const aTexto = (v) => (v == null ? '' : String(v).replace('.', ','))

function ItemDetalle({ it, t, total, ctx, recargar }) {
  const [tallPend, setTallPend] = useState(it.tallerista_id ? String(it.tallerista_id) : '')
  const [desc, setDesc] = useState(it.descripcion || '')
  const [nombre, setNombre] = useState(it.nombre || '')
  const [pres, setPres] = useState({ hechura: aTexto(it.presupuesto_hechura), moneda: it.presupuesto_moneda || 'ARS', metal: it.presupuesto_metal || '', peso: aTexto(it.presupuesto_peso) })
  const [msg, setMsg] = useState('')
  const cargarFotosItem = useCallback(async () => {
    const { data } = await sb.from('items').select('foto_path').eq('id', it.id).single()
    return leerFotos(data?.foto_path, (q) => q.eq('item_id', it.id))
  }, [it.id])

  async function guardarDesc() {
    const { error } = await sb.from('items').update({ nombre: nombre.trim() || null, descripcion: desc.trim() || null }).eq('id', it.id)
    if (error) return setMsg(errorMsg(error))
    recargar(); ctx.cerrarDetalle()
  }

  async function guardarPres() {
    const h = num(pres.hechura), p = pres.metal ? num(pres.peso) : null
    if (Number.isNaN(h) || Number.isNaN(p)) return setMsg('Revisá la hechura y el peso.')
    const { error } = await sb.from('items').update({ presupuesto_hechura: h, presupuesto_moneda: h === null ? null : pres.moneda, presupuesto_metal: pres.metal || null, presupuesto_peso: p, ...(it.estado === 'pendiente' ? { tallerista_id: tallPend ? Number(tallPend) : null } : {}) }).eq('id', it.id)
    if (error) return setMsg(errorMsg(error))
    recargar(); ctx.cerrarDetalle()
  }

  async function devolver() {
    const quien = total > 1 ? `el ítem ${it.numero} del sobre ${t.nro_sobre}` : `el sobre ${t.nro_sobre}`
    const tall = await ctx.elegirTallerista(`¿A qué tallerista vuelve ${quien}?`)
    if (!tall) return
    if (!(await ctx.preguntar(`¿Estás seguro de devolver ${quien} al taller de ${tall.nombre}?`))) return
    ctx.accion(() => rpc('devolver_item', { p_item: it.id, p_tallerista: tall.id }))
  }

  const ESTADO_I = { pendiente: 'Pendiente', taller: it.tallerista ? it.tallerista : 'En taller', listo: 'Listo', rechazado: t.tipo === 'devolucion' ? 'Para devolver' : 'Presupuesto rechazado' }

  return (
    <div className="item-detalle">
      <div className="item-cab">
        <b>{nombreItem(it, total)}</b>
        {it.estado === 'taller' && it.tallerista
          ? <ChipTall id={it.tallerista_id} nombre={it.tallerista} />
          : <span className={'chip est-' + { pendiente: 'esperando_confirmacion', taller: 'taller', listo: 'listo_para_facturar', rechazado: 'rechazado' }[it.estado]}>{ESTADO_I[it.estado]}</span>}
      </div>
      {['pendiente', 'taller'].includes(it.estado) && !['facturado', 'entregado'].includes(t.estado) && (
        <div className="acciones-item-detalle"><AccionesItem it={it} total={total} t={t} ctx={ctx} /></div>
      )}
      {it.presupuesto_hechura != null || it.presupuesto_metal ? <div className="meta">Presupuesto: {textoPresupuesto(it)}{it.presupuesto_respuesta ? ` · ${it.presupuesto_respuesta === 'aceptado' ? 'aceptado' : 'rechazado'}` : ''}</div> : null}
      <Galeria ctx={ctx} cargarFotos={cargarFotosItem}
        subir={(f) => subirFotoItem(it, f)} agregar={(f) => agregarFotoItem(it, f)}
        borrar={async (foto) => { const extras = await leerFotos(null, (q) => q.eq('item_id', it.id)); await borrarFoto(foto, 'items', it.id, extras) }}
        vacia={null} />
      <label>Nombre
        <input value={nombre} onChange={(e) => setNombre(e.target.value)} />
      </label>
      <label>Descripción
        <textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </label>
      <button className="btn" onClick={guardarDesc}>Guardar nombre y descripción</button>

      {(it.estado === 'pendiente' || (it.presupuesto_respuesta === 'aceptado' && !['facturado', 'entregado'].includes(t.estado))) && (
        <>
          <h4 className="sub">{it.estado === 'pendiente' ? 'Presupuesto' : 'Editar presupuesto aceptado'}</h4>
          <CamposPresupuesto v={pres} set={setPres} />
          {it.estado === 'pendiente' && (
            <label>Tallerista (cuando el cliente lo acepte)
              <select value={tallPend} onChange={(e) => setTallPend(e.target.value)}>
                <option value="">Sin elegir</option>
                {ctx.talleristas.filter((x) => x.activo || x.id === it.tallerista_id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
              </select>
            </label>
          )}
          <button className="btn" onClick={guardarPres}>{it.estado === 'pendiente' ? 'Guardar presupuesto y tallerista' : 'Guardar presupuesto'}</button>
        </>
      )}
      {msg && <div className="ok">{msg}</div>}

      {it.talleres.length > 0 && (
        <>
          <h4 className="sub">Talleres</h4>
          <Recorrido it={it} siempre />
          <table className="tabla compacta">
            <tbody>
              {it.talleres.map((x, i) => (
                <tr key={x.id}>
                  <td>{fechaCorta(x.fecha + 'T12:00')}</td>
                  <td>{i === 0 ? 'Entró a ' : 'Pasó a '}<b style={{ color: it.estado === 'taller' && i === it.talleres.length - 1 ? colorTallerista(x.tallerista_id) : '#8a8379' }}>{x.talleristas?.nombre}</b></td>
                  <td className="d meta">{(x.pago != null || x.pago_oro18 != null) ? 'Pagado: ' + textoPago(x) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {it.estado === 'listo' && !['facturado', 'entregado'].includes(t.estado) && (
        <button className="btn" onClick={devolver}>Devolver a taller</button>
      )}
    </div>
  )
}

// Vistas que van en la barra (las demás siguen en el menú)
const EN_BARRA = ['todos', 'listos', 'clientes']

// Barra de vistas, siempre a la vista (también en Nuevo ingreso, Facturación, etc.)
export function BarraVistas({ activo, conteo = {} }) {
  return (
    <div className="pestanas no-print">
      {PESTANAS.filter(([k]) => EN_BARRA.includes(k)).map(([k, t]) => (
        <a key={k} href={'#/sobres?tab=' + k} className={activo === k ? 'activo' : ''}>
          {t}{conteo[k] ? <span className="contador">{conteo[k]}</span> : null}
        </a>
      ))}
      <span className="pestanas-sep" />
      <a href="#/ingreso" className="btn primario chico btn-ingreso">+ Nuevo ingreso</a>
    </div>
  )
}
