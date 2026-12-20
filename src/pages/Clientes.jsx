import { useEffect, useState, useCallback, useRef } from 'react'
import { pdfFacturas, nombreArchivo, descargar } from '../facturaPdf'
import { sb, errorMsg, fecha, fechaCorta, gramos, gramosFino, plata, num, ir } from '../lib'

const COLS = [
  ['hechuras', 'Hechuras ($)', 'p'],
  ['dolares', 'Dólares', 'p'],
  ['oro_fino', 'Oro fino', 'g'],
  ['granalla', 'Granalla', 'g'],
  ['platino', 'Platino', 'g'],
  ['plata_fina', 'Plata fina', 'g'],
]
const FINOS = ['oro_fino', 'plata_fina', 'platino']
const fmt = (tipo, v, k) => (tipo === 'g' ? (FINOS.includes(k) ? gramosFino(v) : gramos(v)) : (k === 'dolares' ? 'U$s ' : '$ ') + plata(v))
const TIPOS_MOV = {
  apertura: 'Saldo inicial',
  facturacion: 'Facturación',
  pago: 'Pago',
  entrega_metal: 'Entrega de metal',
  ajuste: 'Ajuste',
}

export default function Clientes({ params }) {
  const id = params.get('id')
  return id ? <Cuenta id={Number(id)} /> : <ListaClientes />
}

export function ListaClientes({ sinTitulo }) {
  const [filas, setFilas] = useState([])
  const [buscar, setBuscar] = useState('')
  const [nuevo, setNuevo] = useState({ nombre: '', telefono: '' })
  const [error, setError] = useState('')

  const cargar = () => sb.from('saldos_clientes').select('*').order('nombre').then(({ data, error }) => {
    if (error) setError(errorMsg(error))
    setFilas(data || [])
  })
  useEffect(() => { cargar() }, [])

  async function agregar(e) {
    e.preventDefault()
    setError('')
    const { error } = await sb.from('clientes').insert({ nombre: nuevo.nombre.trim(), telefono: nuevo.telefono.trim() || null })
    if (error) return setError(errorMsg(error))
    setNuevo({ nombre: '', telefono: '' })
    cargar()
  }

  const b = buscar.trim().toLowerCase()
  const visibles = filas.filter((f) => !b || f.nombre.toLowerCase().includes(b))

  return (
    <section>
      {!sinTitulo && <h1>Clientes</h1>}
      <form className="card mini-form" onSubmit={agregar}>
        <input placeholder="Nombre del cliente nuevo" value={nuevo.nombre} onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} required />
        <input placeholder="Teléfono (opcional)" value={nuevo.telefono} onChange={(e) => setNuevo({ ...nuevo, telefono: e.target.value })} />
        <button className="btn primario">Agregar cliente</button>
      </form>
      {error && <div className="error">{error}</div>}
      <div className="filtros no-print">
        <input placeholder="Buscar cliente" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
        <button className="btn" onClick={() => window.print()}>Imprimir saldos</button>
      </div>
      <p className="ayuda">Saldos: positivo = el cliente debe · negativo = a favor del cliente.</p>
      <div className="tabla-scroll">
        <table className="tabla impresion">
          <thead><tr><th>Cliente</th>{COLS.map(([k, t]) => <th key={k} className="d">{t}</th>)}</tr></thead>
          <tbody>
            {visibles.map((f) => (
              <tr key={f.cliente_id} className="clic" onClick={() => ir('clientes', { id: f.cliente_id })}>
                <td><b>{f.nombre}</b></td>
                {COLS.map(([k, , t]) => <td key={k} className={'d' + (Number(f[k]) < 0 ? ' negativo' : '')}>{Number(f[k]) ? fmt(t, f[k], k) : '—'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visibles.length === 0 && <div className="vacio">Todavía no hay clientes.</div>}
    </section>
  )
}

const vacio = { tipo: 'pago', hechuras: '', dolares: '', oro_fino: '', granalla: '', platino: '', plata_fina: '', nota: '', fecha: '' }

function Cuenta({ id }) {
  const [cli, setCli] = useState(null)
  const [saldo, setSaldo] = useState(null)
  const [movs, setMovs] = useState([])
  const [facturas, setFacturas] = useState([])
  const [elegidas, setElegidas] = useState([])
  const [verMovs, setVerMovs] = useState(false)
  const [form, setForm] = useState(vacio)
  const [edit, setEdit] = useState(null)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')
  const [formMov, setFormMov] = useState(false)

  const cargar = useCallback(async () => {
    const [c, s, m, t, l] = await Promise.all([
      sb.from('clientes').select('*').eq('id', id).single(),
      sb.from('saldos_clientes').select('*').eq('cliente_id', id).single(),
      sb.from('movimientos_cuenta').select('*').eq('cliente_id', id).order('fecha').order('id'),
      sb.from('trabajos').select('factura_id').eq('cliente_id', id).not('factura_id', 'is', null),
      sb.from('facturas').select('id').eq('cliente_id', id).eq('libre', true),
    ])
    if (c.error) setError(errorMsg(c.error))
    setCli(c.data); setSaldo(s.data); setMovs(m.data || [])
    // Facturas emitidas a este cliente (de sobres y hechas de cero), con sus totales
    const ids = [...new Set([...(t.data || []).map((x) => x.factura_id), ...(l.data || []).map((x) => x.id)])]
    if (!ids.length) return setFacturas([])
    const [f, fl, fa] = await Promise.all([
      sb.from('facturas').select('id,facturado_en,libre,moneda,notas').in('id', ids).order('id', { ascending: false }),
      sb.from('factura_lineas').select('factura_id,devolucion,hechura,moneda,metal,peso_fino,trabajos(nro_sobre)').in('factura_id', ids),
      sb.from('factura_articulos').select('factura_id,descripcion,subtotal').in('factura_id', ids).order('orden'),
    ])
    setFacturas((f.data || []).map((x) => {
      const ls = (fl.data || []).filter((r) => r.factura_id === x.id)
      const as = (fa.data || []).filter((r) => r.factura_id === x.id)
      const cob = ls.filter((r) => !r.devolucion)
      const suma = (cond, campo) => cob.filter(cond).reduce((acc, r) => acc + Number(r[campo] || 0), 0)
      return {
        ...x,
        detalle: x.libre ? as.map((a) => a.descripcion).join(' · ') : 'Sobres ' + [...new Set(ls.map((r) => r.trabajos?.nro_sobre))].sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true })).join(', '),
        ars: x.libre ? (x.moneda !== 'USD' ? as.reduce((acc, a) => acc + Number(a.subtotal), 0) : 0) : suma((r) => r.moneda === 'ARS', 'hechura'),
        usd: x.libre ? (x.moneda === 'USD' ? as.reduce((acc, a) => acc + Number(a.subtotal), 0) : 0) : suma((r) => r.moneda === 'USD', 'hechura'),
        oro: suma((r) => r.metal === 'oro', 'peso_fino'),
      }
    }))
  }, [id])
  useEffect(() => { cargar() }, [cargar])

  const resta = form.tipo === 'pago' || form.tipo === 'entrega_metal'

  async function registrar(e) {
    e.preventDefault()
    setError(''); setOk('')
    const fila = { cliente_id: id, tipo: form.tipo, nota: form.nota.trim() || null }
    if (form.fecha) fila.fecha = form.fecha + 'T12:00:00-03:00'
    let alguno = false
    for (const [k] of COLS) {
      const v = num(form[k])
      if (Number.isNaN(v)) return setError('Hay un valor que no es un número.')
      const n = v === null ? 0 : (resta ? -Math.abs(v) : v)
      if (n) alguno = true
      fila[k] = n
    }
    if (!alguno) return setError('Cargá al menos un importe.')
    const { error } = await sb.from('movimientos_cuenta').insert(fila)
    if (error) return setError(errorMsg(error))
    setForm({ ...vacio, tipo: form.tipo })
    setOk('Movimiento registrado.')
    setFormMov(false)
    cargar()
  }

  async function borrarMov(m) {
    if (!window.confirm('¿Borrar este movimiento de la cuenta?')) return
    const { error } = await sb.from('movimientos_cuenta').delete().eq('id', m.id)
    if (error) return setError(errorMsg(error))
    cargar()
  }

  async function guardarCliente(e) {
    e.preventDefault()
    const { error } = await sb.from('clientes').update({ nombre: edit.nombre.trim(), telefono: edit.telefono?.trim() || null, notas: edit.notas?.trim() || null }).eq('id', id)
    if (error) return setError(errorMsg(error))
    setEdit(null); cargar()
  }

  if (!cli) return <section><a href="#/clientes" className="volver no-print">← Clientes</a>{error ? <div className="error">{error}</div> : <div className="vacio">Cargando…</div>}</section>

  let acum = Object.fromEntries(COLS.map(([k]) => [k, 0]))

  return (
    <section>
      <a href="#/clientes" className="volver no-print">← Clientes</a>
      <div className="hoja">
        <div className="hoja-cab">
          <div className="marca">Trabajos <span>Local 26</span></div>
          <div><b>Estado de cuenta</b><div className="meta">Emitido {fecha(new Date())}</div></div>
        </div>
        <div className="titulo-cliente">
          <h1>{cli.nombre}</h1>
          <div className="no-print">
            <button className="btn suave" onClick={() => setEdit({ ...cli })}>Editar datos</button>
            <button className="btn primario" onClick={() => window.print()}>Imprimir</button>
          </div>
        </div>
        {(cli.telefono || cli.notas) && <div className="meta">{cli.telefono}{cli.telefono && cli.notas ? ' · ' : ''}{cli.notas}</div>}

        {edit && (
          <form className="card mini-form no-print" onSubmit={guardarCliente}>
            <input value={edit.nombre} onChange={(e) => setEdit({ ...edit, nombre: e.target.value })} required />
            <input placeholder="Teléfono" value={edit.telefono || ''} onChange={(e) => setEdit({ ...edit, telefono: e.target.value })} />
            <input placeholder="Notas" value={edit.notas || ''} onChange={(e) => setEdit({ ...edit, notas: e.target.value })} />
            <button className="btn primario">Guardar</button>
            <button type="button" className="btn suave" onClick={() => setEdit(null)}>Cancelar</button>
          </form>
        )}

        <div className="saldos">
          {COLS.map(([k, t, tipo]) => (
            <div key={k} className={'saldo' + (Number(saldo?.[k]) < 0 ? ' negativo' : '')}>
              <span>{t}</span><b>{fmt(tipo, saldo?.[k] || 0, k)}</b>
            </div>
          ))}
        </div>
        <p className="ayuda">Positivo = el cliente debe · negativo = a favor del cliente.</p>

        <FacturasCliente facturas={facturas} elegidas={elegidas} setElegidas={setElegidas} cliente={cli} />
      </div>

      <div className="no-print acciones-cuenta">
        <button className="btn suave" onClick={() => setVerMovs((v) => !v)}>{verMovs ? 'Ocultar movimientos' : 'Ver movimientos de la cuenta'}</button>
      </div>
      {verMovs && <div className="hoja no-print">
        <h2>Movimientos</h2>
        <div className="tabla-scroll">
          <table className="tabla impresion movs">
            <thead><tr><th>Fecha</th><th>Concepto</th>{COLS.map(([k, t]) => <th key={k} className="d">{t}</th>)}<th className="no-print"></th></tr></thead>
            <tbody>
              {movs.map((m) => {
                COLS.forEach(([k]) => { acum[k] += Number(m[k]) })
                return (
                  <tr key={m.id}>
                    <td>{fechaCorta(m.fecha)}</td>
                    <td>{TIPOS_MOV[m.tipo]}{m.nota ? <div className="meta">{m.nota}</div> : null}</td>
                    {COLS.map(([k, , t]) => <td key={k} className={'d' + (Number(m[k]) < 0 ? ' negativo' : '')}>{Number(m[k]) ? fmt(t, m[k], k) : ''}</td>)}
                    <td className="no-print">{m.tipo !== 'facturacion' && <button className="btn-link" onClick={() => borrarMov(m)} title="Borrar">×</button>}</td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr><td colSpan={2}>Saldo</td>{COLS.map(([k, , t]) => <td key={k} className="d">{fmt(t, acum[k], k)}</td>)}<td className="no-print"></td></tr>
            </tfoot>
          </table>
        </div>
        {movs.length === 0 && <div className="vacio">Sin movimientos. Si este cliente ya tenía saldo, cargalo abajo como “Saldo inicial”.</div>}
      </div>}

      {ok && !formMov && <div className="ok no-print">{ok}</div>}
      {!formMov && <button className="btn primario no-print abrir-mov" onClick={() => { setFormMov(true); setOk('') }}>Registrar movimiento</button>}
      {formMov && <form className="card form no-print" onSubmit={registrar}>
        <h2>Registrar movimiento</h2>
        <div className="opciones">
          {[['pago', 'Pago'], ['apertura', 'Saldo inicial'], ['ajuste', 'Ajuste']].map(([k, t]) => (
            <label key={k} className={'opcion' + (form.tipo === k ? ' sel' : '')}>
              <input type="radio" checked={form.tipo === k} onChange={() => setForm({ ...form, tipo: k })} />{t}
            </label>
          ))}
        </div>
        <p className="ayuda">
          {resta ? 'Cargá los importes en positivo: se descuentan del saldo del cliente.' : 'Cargá en positivo lo que el cliente debe, y en negativo (con “-”) lo que tiene a favor.'}
        </p>
        <div className="grilla6">
          {COLS.map(([k, t, tipo]) => (
            <label key={k}>{t}{tipo === 'g' ? ' (g)' : ''}
              <input inputMode="decimal" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="fila2">
          <label>Fecha (si no es hoy)<input type="date" value={form.fecha} onChange={(e) => setForm({ ...form, fecha: e.target.value })} /></label>
          <label>Nota<input value={form.nota} onChange={(e) => setForm({ ...form, nota: e.target.value })} /></label>
        </div>
        {error && <div className="error">{error}</div>}
        {ok && <div className="ok">{ok}</div>}
        <button className="btn primario">Registrar</button>
        <button type="button" className="btn suave" onClick={() => setFormMov(false)}>Cancelar</button>
      </form>}

    </section>
  )
}

// ---------- Facturas emitidas al cliente: elegir, compartir (WhatsApp, mail…) o imprimir ----------
const IconoCompartir = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v12" /><path d="M7.5 7.5 12 3l4.5 4.5" /><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8" />
  </svg>
)
const IconoImprimir = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 9V3h10v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M7 14h10v7H7z" />
  </svg>
)

function FacturasCliente({ facturas, elegidas, setElegidas, cliente }) {
  const [trabajando, setTrabajando] = useState(null)
  const [aviso, setAviso] = useState(null) // { archivo, ids } cuando el celular/compu no deja compartir directo
  const listo = useRef({}) // PDFs ya armados, para compartir al instante
  const todas = facturas.length > 0 && elegidas.length === facturas.length
  const marcar = (id, si) => setElegidas((xs) => (si ? [...new Set([...xs, id])] : xs.filter((x) => x !== id)))

  async function armar(ids) {
    const clave = ids.join(',')
    if (!listo.current[clave]) {
      const blob = await pdfFacturas(ids)
      listo.current[clave] = new File([blob], nombreArchivo(ids), { type: 'application/pdf' })
    }
    return listo.current[clave]
  }

  async function compartir(ids) {
    setTrabajando('compartir')
    try {
      const archivo = await armar(ids)
      const titulo = ids.length === 1 ? `Factura N.º ${ids[0]}` : `Facturas N.º ${ids.join(', ')}`
      if (navigator.canShare?.({ files: [archivo] })) {
        try {
          await navigator.share({ files: [archivo], title: titulo, text: `${titulo} — Local 26` })
          return
        } catch (e) {
          if (e.name === 'AbortError') return
          // Algunos navegadores piden tocar de nuevo (el PDF ya quedó armado)
          return setAviso({ archivo, ids, titulo, reintentar: true })
        }
      }
      setAviso({ archivo, ids, titulo, reintentar: false })
    } catch (e) {
      alert('No se pudo armar el PDF: ' + errorMsg(e))
    } finally {
      setTrabajando(null)
    }
  }

  async function imprimirVarias(ids) {
    if (ids.length === 1) return ir('facturados', { factura: ids[0], imprimir: 'factura' })
    const ventana = window.open('', '_blank')
    setTrabajando('imprimir')
    try {
      const archivo = await armar(ids)
      const url = URL.createObjectURL(archivo)
      if (ventana) ventana.location.href = url
      else descargar(archivo, archivo.name)
    } catch (e) {
      ventana?.close()
      alert('No se pudo armar el PDF: ' + errorMsg(e))
    } finally {
      setTrabajando(null)
    }
  }

  const texto = (a) => encodeURIComponent(`Hola${cliente?.nombre ? ' ' + cliente.nombre : ''}, te envío la ${a.titulo.toLowerCase()} de Local 26.`)

  return (
    <div className="facturas-cliente">
      <div className="facturas-cab">
        <h2>Facturas emitidas</h2>
        {elegidas.length > 0 && (
          <div className="no-print botones-par">
            <span className="meta">{elegidas.length} elegida{elegidas.length > 1 ? 's' : ''}</span>
            <button className="btn primario chico" onClick={() => compartir(elegidas)} disabled={!!trabajando}><IconoCompartir /> {trabajando === 'compartir' ? 'Armando…' : 'Compartir'}</button>
            <button className="btn primario chico" onClick={() => imprimirVarias(elegidas)} disabled={!!trabajando}><IconoImprimir /> {trabajando === 'imprimir' ? 'Armando…' : 'Imprimir'}</button>
          </div>
        )}
      </div>
      {facturas.length === 0 ? <div className="vacio">Todavía no hay facturas emitidas a este cliente.</div> : (
        <div className="tabla-scroll">
          <table className="tabla impresion facturas-lista">
            <thead>
              <tr>
                <th className="no-print c-check"><input type="checkbox" checked={todas} onChange={(e) => setElegidas(e.target.checked ? facturas.map((f) => f.id) : [])} aria-label="Elegir todas" /></th>
                <th>N.º</th><th>Fecha</th><th>Detalle</th><th className="d">Hechura</th><th className="d">Oro fino</th><th className="no-print" />
              </tr>
            </thead>
            <tbody>
              {facturas.map((f) => (
                <tr key={f.id} className={elegidas.includes(f.id) ? 'elegida' : ''}>
                  <td className="no-print c-check"><input type="checkbox" checked={elegidas.includes(f.id)} onChange={(e) => marcar(f.id, e.target.checked)} aria-label={'Elegir factura ' + f.id} /></td>
                  <td><a href={'#/facturados?factura=' + f.id}><b>{f.id}</b></a></td>
                  <td>{fechaCorta(f.facturado_en)}</td>
                  <td className="meta">{f.detalle || '—'}</td>
                  <td className="d">{[f.ars ? `$ ${plata(f.ars)}` : '', f.usd ? `U$s ${plata(f.usd)}` : ''].filter(Boolean).map((x) => <div key={x}>{x}</div>)}{!f.ars && !f.usd && '—'}</td>
                  <td className="d">{f.oro ? gramosFino(f.oro) : '—'}</td>
                  <td className="no-print acciones-factura">
                    <button className="icono-btn" title="Compartir (WhatsApp, mail…)" aria-label={'Compartir factura ' + f.id} onClick={() => compartir([f.id])} disabled={!!trabajando}><IconoCompartir /></button>
                    <button className="icono-btn" title="Imprimir" aria-label={'Imprimir factura ' + f.id} onClick={() => ir('facturados', { factura: f.id, imprimir: 'factura' })}><IconoImprimir /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {aviso && (
        <div className="modal-fondo centrado no-print" onClick={(e) => e.target === e.currentTarget && setAviso(null)}>
          <div className="modal card">
            <h2>{aviso.titulo}</h2>
            {aviso.reintentar ? (
              <>
                <p>El PDF está listo. Tocá “Compartir” para elegir WhatsApp, mail u otra app.</p>
                <div className="botones-fila">
                  <button className="btn suave" onClick={() => setAviso(null)}>Cerrar</button>
                  <button className="btn primario" onClick={async () => { try { await navigator.share({ files: [aviso.archivo], title: aviso.titulo }); setAviso(null) } catch (e) { if (e.name !== 'AbortError') setAviso({ ...aviso, reintentar: false }) } }}>Compartir</button>
                </div>
              </>
            ) : (
              <>
                <p>Este navegador no deja adjuntar archivos al compartir. Descargá el PDF y adjuntalo en el mensaje:</p>
                <div className="botones-fila">
                  <button className="btn" onClick={() => descargar(aviso.archivo, aviso.archivo.name)}>Descargar PDF</button>
                  <a className="btn" href={'https://wa.me/?text=' + texto(aviso)} target="_blank" rel="noreferrer">Abrir WhatsApp</a>
                  <a className="btn" href={`mailto:?subject=${encodeURIComponent(aviso.titulo + ' — Local 26')}&body=${texto(aviso)}`}>Abrir mail</a>
                  <button className="btn suave" onClick={() => setAviso(null)}>Cerrar</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
