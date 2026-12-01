import { useEffect, useRef, useState } from 'react'
import { sb, errorMsg, plata, ir } from '../lib'
import { SelectorMoneda } from '../components'

// Factura hecha de cero: artículos escritos a mano (descripción, cantidad y precio unitario) y el total al final.
// Comparte la numeración con las demás facturas y después se ve e imprime desde "Facturados".

// Acepta 1500, 1.500, 1500,50 o 1.500,50
const num = (s) => {
  let t = String(s ?? '').trim().replace(/\s/g, '').replace(/^(us\$|u\$s|\$)/i, '')
  if (!t) return null
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '')
  const n = Number(t)
  return Number.isFinite(n) ? n : NaN
}

let clave = 0
const articuloVacio = () => ({ clave: ++clave, descripcion: '', cantidad: '1', precio: '' })
const hoy = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) // fecha de Buenos Aires

export default function FacturaNueva() {
  const [clientes, setClientes] = useState([])
  const [clienteId, setClienteId] = useState('')
  const [otroNombre, setOtroNombre] = useState('')
  const [fecha, setFecha] = useState(hoy())
  const [moneda, setMoneda] = useState('ARS')
  const [articulos, setArticulos] = useState([articuloVacio()])
  const [notas, setNotas] = useState('')
  const [cargarCuenta, setCargarCuenta] = useState(true)
  const [error, setError] = useState('')
  const [guardando, setGuardando] = useState(false)
  const enfocar = useRef(null)

  useEffect(() => {
    sb.from('clientes').select('id,nombre').order('nombre').then(({ data }) => setClientes(data || []))
  }, [])
  // Al agregar un renglón, el cursor va a su descripción
  useEffect(() => {
    if (!enfocar.current) return
    document.querySelector(`[data-art="${enfocar.current}"]`)?.focus()
    enfocar.current = null
  })

  const esOtro = clienteId === 'otro'
  const cliente = clientes.find((c) => String(c.id) === clienteId)
  const cambiar = (k, campos) => setArticulos((xs) => xs.map((a) => (a.clave === k ? { ...a, ...campos } : a)))
  const agregar = () => { const a = articuloVacio(); enfocar.current = a.clave; setArticulos((xs) => [...xs, a]) }
  const quitar = (k) => setArticulos((xs) => (xs.length > 1 ? xs.filter((a) => a.clave !== k) : [articuloVacio()]))

  // Subtotal de cada renglón = cantidad × precio unitario
  const subtotal = (a) => {
    const c = num(a.cantidad), p = num(a.precio)
    return c == null || p == null || Number.isNaN(c) || Number.isNaN(p) ? null : Math.round(c * p * 100) / 100
  }
  const usados = articulos.filter((a) => a.descripcion.trim() || a.precio.trim())
  const total = usados.reduce((s, a) => s + (subtotal(a) || 0), 0)
  const signo = moneda === 'USD' ? 'US$' : '$'

  // Enter en el último casillero del último renglón agrega otro
  const tecla = (e, a, ultimoCampo) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (ultimoCampo && a.clave === articulos[articulos.length - 1].clave) agregar()
    else e.target.closest('td')?.nextElementSibling?.querySelector('input')?.focus()
  }

  async function guardar() {
    setError('')
    if (!clienteId) return setError('Elegí el cliente.')
    if (esOtro && !otroNombre.trim()) return setError('Escribí a nombre de quién va la factura.')
    if (!usados.length) return setError('Agregá al menos un artículo.')
    const lista = []
    for (const [i, a] of usados.entries()) {
      const c = num(a.cantidad), p = num(a.precio)
      if (!a.descripcion.trim()) return setError(`Falta la descripción del renglón ${i + 1}.`)
      if (c == null || Number.isNaN(c) || c <= 0) return setError(`Revisá la cantidad de “${a.descripcion}”.`)
      if (p == null || Number.isNaN(p) || p < 0) return setError(`Revisá el precio unitario de “${a.descripcion}”.`)
      lista.push({ descripcion: a.descripcion.trim(), cantidad: c, precio_unitario: p })
    }
    const nombre = esOtro ? otroNombre.trim() : cliente?.nombre
    if (!window.confirm(`¿Guardar la factura a ${nombre} por ${signo} ${plata(total)}?`)) return
    setGuardando(true)
    const { data, error } = await sb.rpc('crear_factura_libre', {
      p: {
        cliente_id: esOtro ? null : Number(clienteId), cliente_nombre: esOtro ? otroNombre.trim() : null,
        fecha, moneda, notas, articulos: lista, cargar_cuenta: !esOtro && cargarCuenta,
      },
    })
    setGuardando(false)
    if (error) return setError(errorMsg(error))
    ir('facturados', { factura: data })
  }

  return (
    <section className="factura-nueva">
      <h1>Nueva factura</h1>
      <p className="meta">Una factura de cero, con los artículos que quieras. Después la ves e imprimís en Facturados.</p>

      <div className="card fn-datos">
        <label>Cliente
          <select value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
            <option value="">Elegir…</option>
            {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            <option value="otro">Otro (escribir el nombre)</option>
          </select>
        </label>
        {esOtro && (
          <label>A nombre de
            <input value={otroNombre} onChange={(e) => setOtroNombre(e.target.value)} placeholder="Nombre" autoFocus />
          </label>
        )}
        <label>Fecha<input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} /></label>
        <label>Moneda<SelectorMoneda valor={moneda} onChange={setMoneda} /></label>
      </div>

      <div className="tabla-scroll">
        <table className="tabla fn-tabla">
          <thead>
            <tr>
              <th className="fn-desc">Descripción</th>
              <th className="d fn-cant">Cantidad</th>
              <th className="d fn-precio">Precio unitario</th>
              <th className="d fn-sub">Subtotal</th>
              <th className="fn-quitar" />
            </tr>
          </thead>
          <tbody>
            {articulos.map((a) => {
              const st = subtotal(a)
              return (
                <tr key={a.clave}>
                  <td className="fn-desc">
                    <input data-art={a.clave} value={a.descripcion} placeholder="Artículo" onChange={(e) => cambiar(a.clave, { descripcion: e.target.value })} onKeyDown={(e) => tecla(e, a)} />
                  </td>
                  <td className="d fn-cant" data-et="Cantidad">
                    <input className="num" inputMode="decimal" value={a.cantidad} onFocus={(e) => e.target.select()} onChange={(e) => cambiar(a.clave, { cantidad: e.target.value })} onKeyDown={(e) => tecla(e, a)} />
                  </td>
                  <td className="d fn-precio" data-et="Precio unitario">
                    <div className="fn-precio-caja"><span>{signo}</span>
                      <input className="num" inputMode="decimal" value={a.precio} placeholder="0" onFocus={(e) => e.target.select()} onChange={(e) => cambiar(a.clave, { precio: e.target.value })} onKeyDown={(e) => tecla(e, a, true)} />
                    </div>
                  </td>
                  <td className="d fn-sub" data-et="Subtotal">{st == null ? '—' : `${signo} ${plata(st)}`}</td>
                  <td className="fn-quitar">
                    <button type="button" className="btn suave chico" onClick={() => quitar(a.clave)} aria-label="Quitar renglón" title="Quitar">×</button>
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>Total</td>
              <td className="d fn-total">{signo} {plata(total)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <button type="button" className="btn suave" onClick={agregar}>+ Agregar artículo</button>

      <label className="fn-notas">Notas (opcional)
        <textarea rows={2} value={notas} onChange={(e) => setNotas(e.target.value)} />
      </label>

      {cliente && (
        <label className="fn-cuenta">
          <input type="checkbox" checked={cargarCuenta} onChange={(e) => setCargarCuenta(e.target.checked)} />
          Cargar el total en la cuenta corriente de {cliente.nombre} (como {moneda === 'USD' ? 'dólares' : 'hechuras en pesos'})
        </label>
      )}

      {error && <div className="error">{error}</div>}
      <div className="pie-fact">
        <div className="totales-mini"><span><small>Artículos</small><b>{usados.length}</b></span><span><small>Total</small><b>{signo} {plata(total)}</b></span></div>
        <button className="btn primario" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar factura'}</button>
      </div>
    </section>
  )
}
