import { Fragment, useEffect, useRef, useState } from 'react'
import { sb, METALES, errorMsg, gramosFino, hechura as fmtHechura, num, fino, ir, colorCliente } from '../lib'
import { SelectorMoneda } from '../components'

// Facturación de UN cliente por vez, en una planilla compacta: un renglón por ítem, con casilla por sobre.
// Los valores vienen del presupuesto aprobado y se pueden cambiar. Los presupuestos rechazados van como "Devolución".
// También se puede sumar un sobre escribiendo su número (si no existe, se carga como sobre nuevo).

const txt = (v) => (v == null ? '' : String(Math.round(v * 1000) / 1000).replace('.', ','))
const porNumero = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true })
let clave = 0
const lineaVacia = () => ({ clave: ++clave, nombre: '', hechura: '', moneda: 'ARS', metal: '', peso: '' })
const nombreItem = (i) => i.nombre || i.descripcion || `Ítem ${i.numero}`

// Un sobre con sus ítems, listo para la planilla
function armarSobre(t, items, sel = true) {
  return {
    t, sel, completo: false,
    total: { hechura: '', moneda: 'ARS', metal: '', peso: '' },
    items: items.map((i) => {
      const aprobado = i.presupuesto_respuesta === 'aceptado'
      return {
        i,
        devolucion: i.estado === 'rechazado',
        v: aprobado
          ? { hechura: txt(i.presupuesto_hechura), moneda: i.presupuesto_moneda || 'ARS', metal: i.presupuesto_metal || '', peso: txt(i.presupuesto_peso) }
          : { hechura: '', moneda: 'ARS', metal: '', peso: '' },
      }
    }),
  }
}

const COLS_ITEM = 'id,trabajo_id,numero,nombre,descripcion,estado,presupuesto_hechura,presupuesto_moneda,presupuesto_metal,presupuesto_peso,presupuesto_respuesta'

// Celdas editables de un renglón: hechura + moneda, metal, peso y fino
function Celdas({ v, set, apagado }) {
  const f = fino(v.metal, v.peso)
  return (
    <>
      <td className="c-hech">
        <div className="hech">
          <SelectorMoneda valor={v.moneda} onChange={(m) => set({ ...v, moneda: m })} />
          <input className="num" inputMode="decimal" value={v.hechura} disabled={apagado} onChange={(e) => set({ ...v, hechura: e.target.value })} placeholder="—" />
        </div>
      </td>
      <td className="c-metal">
        <select value={v.metal} disabled={apagado} onChange={(e) => set({ ...v, metal: e.target.value, peso: e.target.value ? v.peso : '' })}>
          <option value="">—</option>
          {Object.entries(METALES).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select>
      </td>
      <td className="c-peso">
        <input className="num" inputMode="decimal" value={v.peso} disabled={apagado || !v.metal} onChange={(e) => set({ ...v, peso: e.target.value })} placeholder={v.metal === 'oro' ? 'g 18k' : v.metal ? 'g fino' : ''} />
      </td>
      <td className="c-fino">{v.metal && f != null && !Number.isNaN(f) ? gramosFino(f) : ''}</td>
    </>
  )
}

export default function Facturacion({ params }) {
  const elegidosInicio = (params?.get('sobres') || '').split(',').filter(Boolean)
  const [sobres, setSobres] = useState([])
  const [nuevos, setNuevos] = useState([])
  const [clienteId, setClienteId] = useState(null)
  const [clientesTodos, setClientesTodos] = useState([])
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [aviso, setAviso] = useState('')
  const [facturando, setFacturando] = useState(false)
  const [nroManual, setNroManual] = useState('')
  const [buscando, setBuscando] = useState(false)
  const campoNro = useRef(null)

  async function itemsDe(ids) {
    if (!ids.length) return {}
    const { data } = await sb.from('items').select(COLS_ITEM).in('trabajo_id', ids).order('numero')
    const porSobre = {}
    ;(data || []).forEach((i) => { (porSobre[i.trabajo_id] ||= []).push(i) })
    return porSobre
  }

  async function cargar() {
    setCargando(true)
    const [{ data, error }, { data: clis }] = await Promise.all([
      sb.from('vista_trabajos').select('*').eq('estado', 'listo_para_facturar'),
      sb.from('clientes').select('id,nombre').order('nombre'),
    ])
    if (error) setError(errorMsg(error))
    setClientesTodos(clis || [])
    const porSobre = await itemsDe((data || []).map((t) => t.id))
    const lista = (data || []).sort((a, b) => porNumero(a.nro_sobre, b.nro_sobre))
      .map((t) => armarSobre(t, porSobre[t.id] || [], elegidosInicio.length ? elegidosInicio.includes(String(t.id)) : true))
    setSobres(lista)
    const deElegidos = lista.find((s) => elegidosInicio.includes(String(s.t.id)))
    const ids = [...new Set(lista.map((s) => s.t.cliente_id))]
    setClienteId((c) => c ?? deElegidos?.t.cliente_id ?? (ids.length === 1 ? ids[0] : null))
    setCargando(false)
  }
  useEffect(() => { cargar() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Clientes con sobres listos
  const clientes = []
  sobres.filter((s) => !s.manual).forEach((s) => {
    const c = clientes.find((x) => x.id === s.t.cliente_id)
    if (c) c.n++
    else clientes.push({ id: s.t.cliente_id, nombre: s.t.cliente, n: 1 })
  })
  clientes.sort((a, b) => a.nombre.localeCompare(b.nombre))
  const cliente = clientes.find((c) => c.id === clienteId) || clientesTodos.find((c) => c.id === clienteId)

  const delCliente = sobres.filter((s) => s.t.cliente_id === clienteId).sort((a, b) => porNumero(a.t.nro_sobre, b.t.nro_sobre))
  const cambiarSobre = (id, campos) => setSobres((xs) => xs.map((s) => (s.t.id === id ? { ...s, ...campos } : s)))
  const cambiarItem = (id, itemId, v) => setSobres((xs) => xs.map((s) => (s.t.id === id ? { ...s, items: s.items.map((x) => (x.i.id === itemId ? { ...x, v } : x)) } : s)))
  const cambiarNuevo = (k, campos) => setNuevos((xs) => xs.map((n) => (n.clave === k ? { ...n, ...campos } : n)))

  function elegirCliente(id) { setClienteId(id); setNuevos([]); setError(''); setAviso('') }

  // Sumar un sobre escribiendo su número
  async function agregarPorNumero(e) {
    e?.preventDefault()
    const nro = nroManual.trim()
    setError(''); setAviso('')
    if (!nro) return
    if (delCliente.some((s) => String(s.t.nro_sobre) === nro)) {
      const s = delCliente.find((x) => String(x.t.nro_sobre) === nro)
      cambiarSobre(s.t.id, { sel: true }); setAviso(`El sobre ${nro} ya está en la planilla.`); setNroManual(''); return
    }
    if (nuevos.some((n) => n.nro.trim() === nro)) { setAviso(`El sobre ${nro} ya está en la planilla.`); setNroManual(''); return }
    setBuscando(true)
    const { data, error } = await sb.from('vista_trabajos').select('*').eq('nro_sobre', nro)
    setBuscando(false)
    if (error) return setError(errorMsg(error))
    const t = (data || [])[0]
    if (!t) {
      if (!clienteId) return setError(`No existe el sobre ${nro}. Elegí primero el cliente para cargarlo como sobre nuevo.`)
      setNuevos((xs) => [...xs, { clave: ++clave, nro, sel: true, lineas: [lineaVacia()] }])
      setAviso(`El sobre ${nro} no existe: se agregó como sobre nuevo. Completá la pieza y los valores.`)
      setNroManual(''); return
    }
    if (['facturado', 'entregado'].includes(t.estado)) return setError(`El sobre ${nro} ya está facturado.`)
    if (clienteId && t.cliente_id !== clienteId) return setError(`El sobre ${nro} es de ${t.cliente}. Esta factura es de ${cliente?.nombre}.`)
    const porSobre = await itemsDe([t.id])
    setSobres((xs) => (xs.some((s) => s.t.id === t.id) ? xs.map((s) => (s.t.id === t.id ? { ...s, sel: true } : s)) : [...xs, { ...armarSobre(t, porSobre[t.id] || []), manual: true }]))
    if (!clienteId) setClienteId(t.cliente_id)
    if (t.estado !== 'listo_para_facturar') setAviso(`El sobre ${nro} figura como "${t.estado === 'taller' ? 'En taller' : t.estado === 'esperando_confirmacion' ? 'Pendiente' : t.estado}". Al facturarlo queda terminado.`)
    setNroManual('')
    campoNro.current?.focus()
  }

  // Renglones a facturar (para totales y envío)
  const elegidos = delCliente.filter((s) => s.sel)
  const nuevosElegidos = nuevos.filter((n) => n.sel)
  const renglones = []
  elegidos.forEach((s) => {
    if (s.completo) renglones.push(s.total)
    else s.items.filter((x) => !x.devolucion).forEach((x) => renglones.push(x.v))
  })
  nuevosElegidos.forEach((n) => n.lineas.forEach((l) => renglones.push(l)))
  const totalH = (m) => renglones.filter((v) => v.moneda === m).reduce((a, v) => a + (num(v.hechura) || 0), 0)
  const totalFino = (m) => renglones.filter((v) => v.metal === m).reduce((a, v) => a + (fino(v.metal, v.peso) || 0), 0)

  const aEnviar = (v) => {
    const h = num(v.hechura), p = v.metal ? num(v.peso) : null
    if (Number.isNaN(h) || Number.isNaN(p)) return null
    return { hechura: h, moneda: h === null ? null : v.moneda, metal: v.metal || null, peso: p }
  }

  async function facturar() {
    setError(''); setAviso('')
    if (!clienteId) return setError('Elegí el cliente.')
    const sobresEnv = []
    for (const s of elegidos) {
      const ls = []
      if (s.completo) {
        const d = aEnviar(s.total)
        if (!d) return setError(`Revisá los números del sobre ${s.t.nro_sobre}.`)
        ls.push({ item_id: null, descripcion: 'Sobre completo', ...d })
      } else {
        for (const x of s.items.filter((y) => !y.devolucion)) {
          const d = aEnviar(x.v)
          if (!d) return setError(`Revisá los números del sobre ${s.t.nro_sobre} (${nombreItem(x.i)}).`)
          ls.push({ item_id: x.i.id, descripcion: nombreItem(x.i), ...d })
        }
        if (!ls.length && !s.items.length) ls.push({ item_id: null, descripcion: 'Sobre completo', hechura: null, moneda: null, metal: null, peso: null })
      }
      sobresEnv.push({ trabajo_id: s.t.id, lineas: ls })
    }
    const nuevosEnv = []
    for (const n of nuevosElegidos) {
      if (!n.nro.trim()) return setError('Falta el número de un sobre nuevo.')
      const ls = []
      for (const l of n.lineas) {
        const d = aEnviar(l)
        if (!d) return setError(`Revisá los números del sobre nuevo ${n.nro}.`)
        if (!l.nombre.trim()) return setError(`Falta el nombre de una pieza del sobre nuevo ${n.nro}.`)
        ls.push({ nombre: l.nombre, ...d })
      }
      nuevosEnv.push({ nro_sobre: n.nro.trim(), lineas: ls })
    }
    const cant = sobresEnv.length + nuevosEnv.length
    if (!cant) return setError('No tildaste ningún sobre.')
    if (!window.confirm(`¿Facturar ${cant} sobre${cant > 1 ? 's' : ''} de ${cliente?.nombre}? Se cargarán en su cuenta.`)) return
    setFacturando(true)
    const { data, error } = await sb.rpc('facturar_cliente', { p: { cliente_id: clienteId, sobres: sobresEnv, nuevos: nuevosEnv } })
    setFacturando(false)
    if (error) return setError(errorMsg(error))
    ir('facturados', { factura: data })
  }

  if (cargando) return <section><div className="titulo-con-boton"><h1>Facturación</h1><a className="btn primario" href="#/factura-nueva">+ Nueva factura</a></div><div className="vacio">Cargando…</div></section>

  const todos = delCliente.length + nuevos.length > 0 && delCliente.every((s) => s.sel) && nuevos.every((n) => n.sel)
  const tildarTodos = (v) => { setSobres((xs) => xs.map((s) => (s.t.cliente_id === clienteId ? { ...s, sel: v } : s))); setNuevos((xs) => xs.map((n) => ({ ...n, sel: v }))) }

  return (
    <section className="facturacion">
      <div className="titulo-con-boton">
        <h1>Facturación</h1>
        <a className="btn primario" href="#/factura-nueva">+ Nueva factura</a>
      </div>

      <div className="fact-arriba">
        {cliente ? (
          <div className="cliente-facturando" style={{ '--cliente': colorCliente(cliente.id) }}>
            <span className="punto-cliente" />
            <div><span className="meta">Facturando a</span><b>{cliente.nombre}</b></div>
            <button className="btn suave chico" onClick={() => elegirCliente(null)}>Cambiar cliente</button>
          </div>
        ) : (
          <div className="elegir-cliente card">
            <b>¿A qué cliente le facturás?</b>
            <div className="lista-clientes-fact">
              {clientes.map((c) => (
                <button key={c.id} className="btn chip-cliente" style={{ '--cliente': colorCliente(c.id) }} onClick={() => elegirCliente(c.id)}>
                  <span className="punto-cliente" />{c.nombre} <span className="contador">{c.n}</span>
                </button>
              ))}
            </div>
            <label className="otro-cliente">Otro cliente
              <select value="" onChange={(e) => e.target.value && elegirCliente(Number(e.target.value))}>
                <option value="">Elegir…</option>
                {clientesTodos.filter((c) => !clientes.some((x) => x.id === c.id)).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
            </label>
          </div>
        )}

        <form className="nro-manual" onSubmit={agregarPorNumero}>
          <label>Agregar sobre por número
            <div className="nro-manual-fila">
              <input ref={campoNro} inputMode="numeric" placeholder="N° de sobre" value={nroManual} onChange={(e) => setNroManual(e.target.value)} />
              <button className="btn primario" disabled={!nroManual.trim() || buscando}>{buscando ? 'Buscando…' : 'Agregar'}</button>
            </div>
          </label>
        </form>
      </div>

      {error && <div className="error">{error}</div>}
      {aviso && <div className="aviso">{aviso}</div>}

      {cliente && (
        <>
          {delCliente.length + nuevos.length === 0 ? (
            <div className="vacio">Este cliente no tiene sobres listos para facturar. Agregá uno por número arriba.</div>
          ) : (
            <div className="tabla-scroll">
              <table className="planilla-fact">
                <thead>
                  <tr>
                    <th className="c-check"><input type="checkbox" checked={todos} onChange={(e) => tildarTodos(e.target.checked)} aria-label="Tildar todos" /></th>
                    <th className="c-sobre">Sobre</th>
                    <th>Ítem</th>
                    <th>Hechura</th>
                    <th>Metal</th>
                    <th>Peso</th>
                    <th>Fino</th>
                  </tr>
                </thead>
                <tbody>
                  {delCliente.map((s) => {
                    const cobrables = s.items.filter((x) => !x.devolucion)
                    const devol = s.items.filter((x) => x.devolucion)
                    const filas = (s.completo || !cobrables.length ? 1 : cobrables.length) + devol.length
                    const celdaSobre = (
                      <>
                        <td className="c-check" rowSpan={filas}>
                          <input type="checkbox" checked={s.sel} onChange={(e) => cambiarSobre(s.t.id, { sel: e.target.checked })} aria-label={`Facturar sobre ${s.t.nro_sobre}`} />
                        </td>
                        <td className="c-sobre" rowSpan={filas}>
                          <b>{s.t.nro_sobre}</b>
                          {s.items.length > 1 && (
                            <button type="button" className="modo-mini" onClick={() => cambiarSobre(s.t.id, { completo: !s.completo })}>
                              {s.completo ? 'por ítem' : 'completo'}
                            </button>
                          )}
                        </td>
                      </>
                    )
                    const cls = 'sobre-ini' + (s.sel ? '' : ' apagada')
                    return (
                      <Fragment key={s.t.id}>
                        {s.completo || !cobrables.length ? (
                          <tr className={cls}>
                            {celdaSobre}
                            <td className="c-item" title={cobrables.map((x) => nombreItem(x.i)).join(' · ')}>{s.completo ? <><b>Sobre completo</b> <span className="meta">{cobrables.map((x) => nombreItem(x.i)).join(' · ')}</span></> : <span className="meta">Sin ítems</span>}</td>
                            <Celdas v={s.total} set={(v) => cambiarSobre(s.t.id, { total: v })} apagado={!s.sel} />
                          </tr>
                        ) : cobrables.map((x, n) => (
                          <tr key={x.i.id} className={n === 0 ? cls : (s.sel ? '' : 'apagada')}>
                            {n === 0 && celdaSobre}
                            <td className="c-item" title={x.i.descripcion || ''}>{nombreItem(x.i)}</td>
                            <Celdas v={x.v} set={(v) => cambiarItem(s.t.id, x.i.id, v)} apagado={!s.sel} />
                          </tr>
                        ))}
                        {devol.map((x) => (
                          <tr key={x.i.id} className={'fila-devolucion' + (s.sel ? '' : ' apagada')}>
                            <td className="c-item">{nombreItem(x.i)}</td>
                            <td colSpan={4} className="devolucion">Devolución</td>
                          </tr>
                        ))}
                      </Fragment>
                    )
                  })}
                  {nuevos.map((n) => n.lineas.map((l, k) => (
                    <tr key={l.clave} className={(k === 0 ? 'sobre-ini ' : '') + 'nuevo' + (n.sel ? '' : ' apagada')}>
                      {k === 0 && (
                        <>
                          <td className="c-check" rowSpan={n.lineas.length}>
                            <input type="checkbox" checked={n.sel} onChange={(e) => cambiarNuevo(n.clave, { sel: e.target.checked })} />
                          </td>
                          <td className="c-sobre" rowSpan={n.lineas.length}>
                            <b>{n.nro}</b><span className="nuevo-tag">nuevo</span>
                            <button type="button" className="modo-mini" onClick={() => cambiarNuevo(n.clave, { lineas: [...n.lineas, lineaVacia()] })}>+ pieza</button>
                            <button type="button" className="modo-mini quitar" onClick={() => setNuevos((xs) => xs.filter((y) => y.clave !== n.clave))}>quitar</button>
                          </td>
                        </>
                      )}
                      <td className="c-item"><input value={l.nombre} placeholder="Pieza" onChange={(e) => cambiarNuevo(n.clave, { lineas: n.lineas.map((z) => (z.clave === l.clave ? { ...z, nombre: e.target.value } : z)) })} /></td>
                      <Celdas v={l} set={(v) => cambiarNuevo(n.clave, { lineas: n.lineas.map((z) => (z.clave === l.clave ? { ...z, ...v } : z)) })} apagado={!n.sel} />
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          )}

          <div className="pie-fact">
            <div className="totales-mini">
              <span><small>Sobres</small><b>{elegidos.length + nuevosElegidos.length}</b></span>
              <span><small>Hechura $</small><b>{fmtHechura(totalH('ARS'), 'ARS')}</b></span>
              <span><small>Hechura US$</small><b>{fmtHechura(totalH('USD'), 'USD')}</b></span>
              <span><small>Oro fino</small><b>{gramosFino(totalFino('oro'))}</b></span>
              <span><small>Plata fina</small><b>{gramosFino(totalFino('plata'))}</b></span>
              <span><small>Platino</small><b>{gramosFino(totalFino('platino'))}</b></span>
            </div>
            <button className="btn primario" onClick={facturar} disabled={facturando || !(elegidos.length + nuevosElegidos.length)}>
              {facturando ? 'Facturando…' : `Facturar a ${cliente.nombre}`}
            </button>
          </div>
        </>
      )}
      {!cliente && clientes.length === 0 && <div className="vacio">No hay sobres listos para facturar. Podés agregar uno por número.</div>}
    </section>
  )
}
