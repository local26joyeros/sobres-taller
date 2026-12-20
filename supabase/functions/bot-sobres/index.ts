// Bot de Telegram para ingresar sobres desde el celular.
// Se le manda la foto del sobre y el bot va preguntando lo mismo que la pantalla "Nuevo ingreso" del sitio:
// número de sobre, cliente, tipo (presupuesto / taller / trabajo nuevo / devolución) y, por cada ítem, nombre, descripción,
// presupuesto (hechura, moneda, metal y peso) si corresponde, tallerista y foto opcional del ítem.
// Al confirmar crea el sobre con crear_sobre() y sube las fotos al mismo lugar que el sitio.
//
// Configuración (una vez): GET ?configurar=<bot_config.secreto> → registra el webhook en Telegram.
// Token del bot: secreto de la Edge Function TELEGRAM_SOBRES_TOKEN, o la columna bot_config.token.
import postgres from "npm:postgres@3.4.5";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
// Token del bot: secreto TELEGRAM_SOBRES_TOKEN o, si no está, bot_config.token (tabla sin acceso desde la app)
let TOKEN = Deno.env.get("TELEGRAM_SOBRES_TOKEN") ?? "";
const SITIO = "https://local26.vercel.app/sobres/";
const URL_FUNCION = `${Deno.env.get("SUPABASE_URL")}/functions/v1/bot-sobres`;
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// ---------- Tipos ----------
type Foto = { id: string; mime?: string };
type Item = {
  nombre?: string; descripcion?: string;
  hechura?: number | null; moneda?: "ARS" | "USD"; metal?: "" | "oro" | "plata" | "platino"; peso?: number | null;
  tallerista_id?: number | null; tallerista_nombre?: string; foto?: Foto;
};
type Datos = {
  fotos: Foto[]; items: Item[]; nro?: string; tipo?: "presupuesto" | "taller" | "trabajo_nuevo" | "devolucion";
  cliente_id?: number | null; cliente_nombre?: string; cliente_tmp?: string; volver?: string; grupo?: string;
};
type Borrador = { chat_id: number; paso: string; datos: Datos };
type Boton = { text: string; callback_data?: string; url?: string };

const TIPOS = { presupuesto: "Presupuesto", taller: "Taller", trabajo_nuevo: "Trabajo nuevo", devolucion: "Devolución" } as const;
const METALES = { oro: "Oro", plata: "Granalla", platino: "Platino" } as const;

// ---------- Utilidades ----------
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const nf2 = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf3 = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 });
const nf1 = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const hechuraTxt = (v?: number | null, m?: string) => (v == null ? "sin hechura" : (m === "USD" ? "US$ " : "$ ") + nf2.format(v));
const fino = (metal?: string, peso?: number | null) => (peso == null ? null : Math.round((metal === "oro" ? peso * 0.825 : peso) * 10) / 10);
const etiquetaPeso = (m?: string) => (m === "oro" ? "Peso oro 18k (g)" : m === "plata" ? "Peso granalla (g)" : "Peso platino fino (g)");

/** Acepta "3,25", "3.25", "12.500" o "12.500,50" (igual que el sitio). NaN si no es un número. */
function num(s: string): number {
  let t = s.trim().replace(/\s/g, "").replace(/^(u\$s|us\$|usd|\$)/i, "").replace(/(u\$s|us\$|usd|\$|g|gr|grs)$/i, "");
  if (!t) return NaN;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

async function tg(metodo: string, params: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${metodo}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.error(metodo, JSON.stringify(j).slice(0, 300));
  return j;
}
const teclado = (filas?: Boton[][]) => (filas ? { inline_keyboard: filas } : undefined);
const enviar = (chat: number, texto: string, filas?: Boton[][]) =>
  tg("sendMessage", { chat_id: chat, text: texto, parse_mode: "HTML", reply_markup: teclado(filas), link_preview_options: { is_disabled: true } });
const enFilas = (bs: Boton[], porFila = 2) => bs.reduce<Boton[][]>((f, b, i) => (i % porFila ? f[f.length - 1].push(b) : f.push([b]), f), []);

async function leer(chat: number): Promise<Borrador | null> {
  const [b] = await sql<Borrador[]>`select chat_id, paso, datos from bot_borradores where chat_id = ${chat}`;
  return b ?? null;
}
async function guardar(b: Borrador) {
  await sql`update bot_borradores set paso = ${b.paso}, datos = ${sql.json(b.datos)}, actualizado = now() where chat_id = ${b.chat_id}`;
}
const itemActual = (b: Borrador) => b.datos.items[b.datos.items.length - 1];
const nroItem = (b: Borrador) => b.datos.items.length;

// ---------- Preguntas (una por paso) ----------
async function preguntar(b: Borrador) {
  const chat = b.chat_id, d = b.datos, it = itemActual(b), i = nroItem(b);
  switch (b.paso) {
    case "nro":
      return enviar(chat, `📩 <b>Nuevo sobre</b> · ${d.fotos.length} foto${d.fotos.length === 1 ? "" : "s"}\n\n¿<b>Número de sobre</b>?`,
        [[{ text: "❌ Cancelar", callback_data: "cancelar" }]]);
    case "cliente": {
      const clientes = await sql<{ id: number; nombre: string }[]>`select id, nombre from clientes order by nombre limit 40`;
      return enviar(chat, "¿<b>Cliente</b>? Tocá uno o escribí el nombre (si no existe, te ofrezco agregarlo).",
        enFilas(clientes.map((c) => ({ text: c.nombre, callback_data: `cli:${c.id}` }))));
    }
    case "tipo":
      return enviar(chat, "¿<b>Tipo de ingreso</b>?", enFilas(Object.entries(TIPOS).map(([k, t]) => ({ text: t, callback_data: `tipo:${k}` }))));
    case "item_nombre":
      return enviar(chat, `<b>Ítem ${i}</b> · ¿Nombre del ítem? (ej.: Anillo con piedra)`);
    case "item_desc":
      return enviar(chat, `<b>Ítem ${i}</b> · ¿Descripción del trabajo? (ej.: soldar el aro)`);
    case "item_hechura":
      return enviar(chat, `<b>Ítem ${i}</b> · ¿<b>Hechura</b>? Escribí el monto (para dólares podés poner “US$ 50”).`,
        [[{ text: "Sin hechura", callback_data: "hsin" }]]);
    case "item_moneda":
      return enviar(chat, `Hechura ${nf2.format(it.hechura ?? 0)} · ¿en qué moneda?`,
        [[{ text: "$ Pesos", callback_data: "mon:ARS" }, { text: "US$ Dólares", callback_data: "mon:USD" }]]);
    case "item_metal":
      return enviar(chat, `<b>Ítem ${i}</b> · ¿<b>Metal</b>?`,
        [[...Object.entries(METALES).map(([k, t]) => ({ text: t, callback_data: `met:${k}` })), { text: "Sin metal", callback_data: "met:no" }]]);
    case "item_peso":
      return enviar(chat, `<b>Ítem ${i}</b> · ¿${etiquetaPeso(it.metal)}?`);
    case "item_tallerista": {
      const ts = await sql<{ id: number; nombre: string }[]>`select id, nombre from talleristas where activo order by nombre`;
      return enviar(chat, `<b>Ítem ${i}</b> · ¿<b>Tallerista</b>? Tocá uno o escribí el nombre de uno nuevo.`,
        enFilas(ts.map((t) => ({ text: t.nombre, callback_data: `tal:${t.id}` })), 3));
    }
    case "item_menu":
      return enviar(chat, `✔️ <b>Ítem ${i}</b>: ${resumenItem(it, d.tipo)}\n\n¿Qué hacemos?`, [
        [{ text: "➕ Agregar otro ítem", callback_data: "item:otro" }],
        [{ text: it.foto ? "📷 Cambiar la foto del ítem" : "📷 Foto de este ítem (opcional)", callback_data: "item:foto" }],
        [{ text: "✅ Terminar y revisar", callback_data: "item:fin" }],
      ]);
    case "foto_item":
      return enviar(chat, `📷 Mandame la foto del <b>ítem ${i}</b>.`, [[{ text: "Seguir sin foto", callback_data: "fotono" }]]);
    case "confirmar":
      return enviar(chat, resumenSobre(d), [
        [{ text: "✅ Ingresar sobre", callback_data: "ok" }],
        [{ text: "✏️ Número", callback_data: "edit:nro" }, { text: "✏️ Cliente", callback_data: "edit:cliente" }, { text: "✏️ Tipo", callback_data: "edit:tipo" }],
        [{ text: "🗑 Rehacer los ítems", callback_data: "edit:items" }],
        [{ text: "❌ Cancelar", callback_data: "cancelar" }],
      ]);
  }
}

function resumenItem(it: Item, tipo?: string) {
  let s = `<b>${esc(it.nombre)}</b> — ${esc(it.descripcion)}`;
  if (tipo === "presupuesto") {
    s += `\n   Presupuesto: ${hechuraTxt(it.hechura, it.moneda)}`;
    if (it.metal) {
      s += ` · ${METALES[it.metal]} ${nf3.format(it.peso ?? 0)} g`;
      if (it.metal === "oro") s += ` (fino ${nf1.format(fino("oro", it.peso) ?? 0)} g)`;
    }
  }
  if (tipo !== "devolucion") s += `\n   Tallerista: ${esc(it.tallerista_nombre)}${it.tallerista_id ? "" : " (nuevo)"}`;
  if (it.foto) s += " · 📷";
  return s;
}

function resumenSobre(d: Datos) {
  const fotos = d.fotos.length + d.items.filter((x) => x.foto).length;
  let s = `📋 <b>Revisá el sobre</b>\n\nSobre: <b>${esc(d.nro)}</b>\nCliente: <b>${esc(d.cliente_nombre)}</b>${d.cliente_id ? "" : " (cliente nuevo)"}\n` +
    `Tipo: <b>${TIPOS[d.tipo!]}</b>\nFotos: ${fotos}\n`;
  d.items.forEach((it, i) => (s += `\n${i + 1}. ${resumenItem(it, d.tipo)}`));
  if (d.tipo === "presupuesto") s += "\n\nCada ítem queda Pendiente hasta que el cliente acepte o rechace su presupuesto.";
  if (d.tipo === "devolucion") s += "\n\nQueda Listo para facturar y va en la factura como “Devolución”, sin cargo.";
  if (d.tipo === "presupuesto" && fotos === 1) s += "\n\n⚠️ El presupuesto tiene <b>una sola foto</b>. Si querés agregar otra, mandala ahora; si no, ingresalo así.";
  else s += "\n\n(Si querés sumar otra foto del sobre, mandala ahora.)";
  return s;
}

// ---------- Avance entre pasos ----------
function siguienteDeItem(b: Borrador) {
  // después de la descripción: presupuesto pide hechura/metal/peso; si no, tallerista
  // devolución: no lleva tallerista
  b.paso = b.datos.tipo === "presupuesto" ? "item_hechura" : b.datos.tipo === "devolucion" ? "item_menu" : "item_tallerista";
}
function despuesDe(b: Borrador, normal: string) {
  // si se estaba corrigiendo algo desde la revisión, vuelve a la revisión
  if (b.datos.volver === "confirmar" && b.datos.items.length) { b.datos.volver = undefined; b.paso = "confirmar"; }
  else b.paso = normal;
}
function nuevoItem(b: Borrador) {
  b.datos.items.push({ moneda: "ARS", metal: "" });
  b.paso = "item_nombre";
}

async function elegirCliente(b: Borrador, id: number | null, nombre: string) {
  b.datos.cliente_id = id;
  b.datos.cliente_nombre = nombre;
  b.datos.cliente_tmp = undefined;
  despuesDe(b, "tipo");
}

// ---------- Mensajes de texto ----------
async function texto(chat: number, t: string) {
  const b = await leer(chat);
  if (!b) return enviar(chat, "Para ingresar un sobre, mandame la <b>foto del sobre</b> 📷");
  const d = b.datos, it = itemActual(b);
  switch (b.paso) {
    case "nro": {
      const nro = t.trim();
      if (!nro) return preguntar(b);
      const [ya] = await sql`select 1 from trabajos where lower(nro_sobre) = lower(${nro})`;
      if (ya) return enviar(chat, `Ya existe un sobre con el número <b>${esc(nro)}</b>. Escribí otro número.`);
      d.nro = nro;
      despuesDe(b, "cliente");
      break;
    }
    case "cliente": {
      const nombre = t.trim();
      const [exacto] = await sql<{ id: number; nombre: string }[]>`select id, nombre from clientes where lower(nombre) = lower(${nombre})`;
      if (exacto) { await elegirCliente(b, exacto.id, exacto.nombre); break; }
      const parecidos = await sql<{ id: number; nombre: string }[]>`
        select id, nombre from clientes where nombre ilike ${"%" + nombre + "%"} order by nombre limit 8`;
      d.cliente_tmp = nombre;
      await guardar(b);
      return enviar(chat, parecidos.length ? `¿Es alguno de estos, o es un cliente nuevo?` : `“${esc(nombre)}” no está registrado.`, [
        ...enFilas(parecidos.map((c) => ({ text: c.nombre, callback_data: `cli:${c.id}` }))),
        [{ text: `➕ Agregar “${nombre.slice(0, 40)}” como cliente nuevo`, callback_data: "clinuevo" }],
      ]);
    }
    case "item_nombre":
      it.nombre = t.trim();
      b.paso = "item_desc";
      break;
    case "item_desc":
      it.descripcion = t.trim();
      siguienteDeItem(b);
      break;
    case "item_hechura": {
      const n = num(t);
      if (Number.isNaN(n)) return enviar(chat, "No entendí el monto. Escribilo solo con números (ej.: 25000 o 25.000,50).");
      it.hechura = n;
      if (/u\$s|us\$|usd|d[oó]lar/i.test(t)) { it.moneda = "USD"; b.paso = "item_metal"; }
      else b.paso = "item_moneda";
      break;
    }
    case "item_peso": {
      const n = num(t);
      if (Number.isNaN(n)) return enviar(chat, "No entendí el peso. Escribilo en gramos (ej.: 3,25).");
      it.peso = n;
      b.paso = "item_tallerista";
      break;
    }
    case "item_tallerista": {
      const nombre = t.trim();
      const [ex] = await sql<{ id: number; nombre: string }[]>`select id, nombre from talleristas where lower(nombre) = lower(${nombre})`;
      it.tallerista_id = ex?.id ?? null;
      it.tallerista_nombre = ex?.nombre ?? nombre;
      b.paso = "item_menu";
      break;
    }
    default:
      return preguntar(b); // en los pasos con botones, se vuelve a mostrar la pregunta
  }
  await guardar(b);
  return preguntar(b);
}

// ---------- Botones ----------
async function boton(cb: { id: string; data?: string; message?: { message_id: number; text?: string; chat: { id: number } } }) {
  const chat = cb.message!.chat.id, data = cb.data ?? "";
  const b = await leer(chat);
  // Deja constancia de lo elegido en el mensaje y saca los botones
  const marcar = (elegido: string) =>
    tg("editMessageText", { chat_id: chat, message_id: cb.message!.message_id, parse_mode: "HTML",
      text: `${esc(cb.message!.text ?? "")}\n→ <b>${esc(elegido)}</b>` });
  const listo = (txt?: string) => tg("answerCallbackQuery", { callback_query_id: cb.id, text: txt });

  if (!b) { await listo("Ese sobre ya no está en curso"); return marcar("(sin sobre en curso)"); }
  const d = b.datos, it = itemActual(b);
  const espera = (...pasos: string[]) => pasos.includes(b.paso);
  const [accion, valor] = data.split(":");
  const viejo = async () => { await listo("Ese botón ya no corresponde"); return preguntar(b); };

  switch (accion) {
    case "cancelar":
      await sql`delete from bot_borradores where chat_id = ${chat}`;
      await listo(); await marcar("Cancelado");
      return enviar(chat, "Listo, no se ingresó nada. Cuando quieras, mandame la foto de otro sobre 📷");
    case "cli": {
      if (!espera("cliente")) return viejo();
      const [c] = await sql<{ id: number; nombre: string }[]>`select id, nombre from clientes where id = ${Number(valor)}`;
      if (!c) return viejo();
      await elegirCliente(b, c.id, c.nombre);
      await marcar(c.nombre);
      break;
    }
    case "clinuevo":
      if (!espera("cliente") || !d.cliente_tmp) return viejo();
      await marcar(`Cliente nuevo: ${d.cliente_tmp}`);
      await elegirCliente(b, null, d.cliente_tmp);
      break;
    case "tipo":
      if (!espera("tipo") || !(valor in TIPOS)) return viejo();
      d.tipo = valor as Datos["tipo"];
      await marcar(TIPOS[d.tipo!]);
      if (d.volver === "confirmar" && d.items.length) despuesDe(b, "confirmar");
      else nuevoItem(b);
      break;
    case "hsin":
      if (!espera("item_hechura")) return viejo();
      it.hechura = null; await marcar("Sin hechura");
      b.paso = "item_metal";
      break;
    case "mon":
      if (!espera("item_moneda")) return viejo();
      it.moneda = valor === "USD" ? "USD" : "ARS"; await marcar(valor === "USD" ? "Dólares" : "Pesos");
      b.paso = "item_metal";
      break;
    case "met":
      if (!espera("item_metal")) return viejo();
      it.metal = valor in METALES ? (valor as Item["metal"]) : "";
      it.peso = null;
      await marcar(it.metal ? METALES[it.metal as keyof typeof METALES] : "Sin metal");
      b.paso = it.metal ? "item_peso" : "item_tallerista";
      break;
    case "tal": {
      if (!espera("item_tallerista")) return viejo();
      const [t] = await sql<{ id: number; nombre: string }[]>`select id, nombre from talleristas where id = ${Number(valor)}`;
      if (!t) return viejo();
      it.tallerista_id = t.id; it.tallerista_nombre = t.nombre;
      await marcar(t.nombre);
      b.paso = "item_menu";
      break;
    }
    case "item":
      if (!espera("item_menu")) return viejo();
      if (valor === "otro") { await marcar("Otro ítem"); nuevoItem(b); }
      else if (valor === "foto") { await marcar("Foto del ítem"); b.paso = "foto_item"; }
      else { await marcar("Terminar"); b.paso = "confirmar"; }
      break;
    case "fotono":
      if (!espera("foto_item")) return viejo();
      await marcar("Sin foto"); b.paso = "item_menu";
      break;
    case "edit":
      if (!espera("confirmar")) return viejo();
      await marcar("Corregir");
      if (valor === "items") { d.items = []; nuevoItem(b); }
      else { d.volver = "confirmar"; b.paso = valor === "nro" ? "nro" : valor === "cliente" ? "cliente" : "tipo"; }
      break;
    case "ok":
      if (!espera("confirmar")) return viejo();
      await listo("Guardando…");
      await marcar("Ingresar sobre");
      return ingresar(b);
    default:
      return viejo();
  }
  await listo();
  await guardar(b);
  return preguntar(b);
}

// ---------- Fotos ----------
async function foto(chat: number, f: Foto, grupo: string | null) {
  const [{ r }] = await sql<{ r: { nuevo: boolean; mismo_grupo?: boolean; item?: boolean; paso: string; fotos?: number } }[]>`
    select bot_agregar_foto(${chat}, ${sql.json(f)}, ${grupo}) as r`;
  const b = (await leer(chat))!;
  if (r.item) return enviar(chat, `📷 Foto agregada al ítem ${nroItem(b)}.`).then(() => preguntar(b));
  if (r.mismo_grupo) return; // resto de un álbum: ya avisamos con la primera
  if (r.nuevo) return preguntar(b);
  if (b.paso === "guardando") return;
  await enviar(chat, `📷 Foto agregada al sobre (${b.datos.fotos.length} en total).`);
  if (b.paso === "confirmar") return preguntar(b);
}

// ---------- Guardar el sobre ----------
async function descargar(f: Foto): Promise<{ bytes: Uint8Array; tipo: string }> {
  const j = await tg("getFile", { file_id: f.id });
  if (!j.ok) throw new Error("No pude bajar la foto de Telegram");
  const r = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${j.result.file_path}`);
  if (!r.ok) throw new Error("No pude bajar la foto de Telegram");
  return { bytes: new Uint8Array(await r.arrayBuffer()), tipo: f.mime || "image/jpeg" };
}
async function subir(trabajoId: number, f: Foto, n: number) {
  const { bytes, tipo } = await descargar(f);
  const ext = tipo.includes("png") ? "png" : tipo.includes("webp") ? "webp" : "jpg";
  const path = `${trabajoId}/${Date.now()}-${n}.${ext}`;
  const { error } = await admin.storage.from("fotos").upload(path, bytes, { contentType: tipo });
  if (error) throw error;
  return path;
}

async function ingresar(b: Borrador) {
  const chat = b.chat_id;
  // Evita guardar dos veces si se toca dos veces el botón
  const [tomado] = await sql<{ datos: Datos }[]>`
    update bot_borradores set paso = 'guardando', actualizado = now() where chat_id = ${chat} and paso = 'confirmar' returning datos`;
  if (!tomado) return;
  const d = tomado.datos;
  const fotos = d.fotos.length + d.items.filter((x) => x.foto).length;
  if (!fotos) {
    await sql`update bot_borradores set paso = 'confirmar' where chat_id = ${chat}`;
    return enviar(chat, "Falta la foto del sobre: mandámela y después tocá ✅ Ingresar sobre.");
  }

  let r: { trabajo_id: number; items: number[] };
  try {
    r = await sql.begin(async (tx) => {
      let clienteId = d.cliente_id;
      if (!clienteId) {
        const [c] = await tx<{ id: number }[]>`select id from clientes where lower(nombre) = lower(${d.cliente_nombre!})`;
        clienteId = c?.id ?? (await tx<{ id: number }[]>`insert into clientes (nombre) values (${d.cliente_nombre!.trim()}) returning id`)[0].id;
      }
      const items = [];
      for (const it of d.items) {
        let tallId = d.tipo === "devolucion" ? null : it.tallerista_id ?? null;
        if (d.tipo !== "devolucion" && !tallId && it.tallerista_nombre?.trim()) {
          const [t] = await tx<{ id: number }[]>`select id from talleristas where lower(nombre) = lower(${it.tallerista_nombre.trim()})`;
          tallId = t?.id ?? (await tx<{ id: number }[]>`insert into talleristas (nombre) values (${it.tallerista_nombre.trim()}) returning id`)[0].id;
        }
        const x: Record<string, unknown> = { nombre: it.nombre, descripcion: it.descripcion, tallerista_id: tallId };
        if (d.tipo === "presupuesto") Object.assign(x, {
          presupuesto_hechura: it.hechura ?? null, presupuesto_moneda: it.hechura == null ? null : it.moneda,
          presupuesto_metal: it.metal || null, presupuesto_peso: it.metal ? it.peso ?? null : null,
        });
        items.push(x);
      }
      const [{ res }] = await tx<{ res: { trabajo_id: number; items: number[] } }[]>`
        select crear_sobre(${tx.json({ nro_sobre: d.nro, cliente_id: clienteId, tipo: d.tipo, items } as never)}) as res`;
      return res;
    });
  } catch (e) {
    const m = String((e as Error).message ?? e);
    await sql`update bot_borradores set paso = 'confirmar' where chat_id = ${chat}`;
    const msg = /duplicate key.*nro_sobre/.test(m) ? "Ya existe un sobre con ese número. Tocá ✏️ Número para cambiarlo." : `No se pudo guardar: ${esc(m)}`;
    await enviar(chat, `⚠️ ${msg}`);
    return preguntar({ ...b, paso: "confirmar", datos: d });
  }

  // Fotos: la primera del sobre es la principal; las demás, adicionales; las de cada ítem, al ítem
  let fallas = 0, n = 0;
  for (const [i, f] of d.fotos.entries()) {
    try {
      const path = await subir(r.trabajo_id, f, n++);
      if (i === 0) await sql`update trabajos set foto_path = ${path} where id = ${r.trabajo_id}`;
      else await sql`insert into trabajo_fotos (trabajo_id, path) values (${r.trabajo_id}, ${path})`;
    } catch (e) { fallas++; console.error("foto", e); }
  }
  for (const [i, it] of d.items.entries()) {
    if (!it.foto) continue;
    try {
      const path = await subir(r.trabajo_id, it.foto, n++);
      await sql`update items set foto_path = ${path} where id = ${r.items[i]}`;
    } catch (e) { fallas++; console.error("foto ítem", e); }
  }
  await sql`delete from bot_borradores where chat_id = ${chat}`;

  const aviso = fallas ? `\n⚠️ ${fallas === 1 ? "Una foto no se pudo subir" : `${fallas} fotos no se pudieron subir`}: podés agregarlas desde el sitio.` : "";
  return enviar(chat,
    `✅ <b>Sobre ${esc(d.nro)} ingresado</b>\n${esc(d.cliente_nombre)} · ${TIPOS[d.tipo!]} · ${d.items.length} ítem${d.items.length === 1 ? "" : "s"}${aviso}\n\nPara el próximo, mandame otra foto 📷`,
    [[{ text: "Ver en el sistema", url: `${SITIO}#/sobres?tab=todos&sobre=${r.trabajo_id}` }]]);
}

// ---------- Entrada ----------
Deno.serve(async (req) => {
  const [cfg] = await sql<{ secreto: string; codigo: string; usuario_bot: string | null; token: string | null }[]>`
    select secreto, codigo, usuario_bot, token from bot_config where id = 1`;
  if (!TOKEN && cfg.token) TOKEN = cfg.token;
  const u = new URL(req.url);

  // Configuración: registra el webhook en Telegram
  if (req.method === "GET" && u.searchParams.has("configurar")) {
    if (u.searchParams.get("configurar") !== cfg.secreto) return new Response("no", { status: 401 });
    if (!TOKEN) return Response.json({ ok: false, error: "Falta el secreto TELEGRAM_SOBRES_TOKEN" });
    const yo = await tg("getMe", {});
    const wh = await tg("setWebhook", { url: URL_FUNCION, secret_token: cfg.secreto, allowed_updates: ["message", "callback_query"], drop_pending_updates: true, max_connections: 1 }); // de a un mensaje por vez, en orden
    await tg("setMyCommands", { commands: [
      { command: "nuevo", description: "Cómo ingresar un sobre" },
      { command: "cancelar", description: "Cancelar el sobre en curso" },
    ] });
    if (yo.ok) await sql`update bot_config set usuario_bot = ${yo.result.username} where id = 1`;
    return Response.json({ ok: !!(yo.ok && wh.ok), usuario: yo.result?.username, enlace: yo.ok ? `https://t.me/${yo.result.username}?start=${cfg.codigo}` : null, webhook: wh });
  }

  if (req.method !== "POST" || req.headers.get("x-telegram-bot-api-secret-token") !== cfg.secreto) {
    return new Response("no", { status: 401 });
  }
  const upd = await req.json().catch(() => ({}));
  try {
    const msg = upd.message, cb = upd.callback_query;
    const chat: number | undefined = msg?.chat?.id ?? cb?.message?.chat?.id;
    if (!chat) return new Response("ok");
    const [autorizado] = await sql`select 1 from bot_chats where chat_id = ${chat}`;
    const t: string = msg?.text ?? "";

    if (!autorizado) {
      if (msg && t.startsWith("/start") && t.split(/\s+/)[1] === cfg.codigo) {
        const nombre = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ");
        await sql`insert into bot_chats (chat_id, nombre) values (${chat}, ${nombre}) on conflict do nothing`;
        await enviar(chat, `¡Hola ${esc(msg.from?.first_name ?? "")}! Este chat quedó conectado con <b>Sobres</b>.\n\nPara ingresar un sobre, mandame la <b>foto del sobre</b> 📷 y te voy preguntando el resto, igual que en el sitio.`);
      } else if (cb) {
        await tg("answerCallbackQuery", { callback_query_id: cb.id, text: "Este bot es privado" });
      } else {
        await enviar(chat, "Este bot es privado.");
      }
      return new Response("ok");
    }

    if (cb) await boton(cb);
    else if (msg?.photo?.length) {
      const p = msg.photo[msg.photo.length - 1]; // la más grande
      await foto(chat, { id: p.file_id }, msg.media_group_id ?? null);
    } else if (msg?.document && String(msg.document.mime_type ?? "").startsWith("image/")) {
      await foto(chat, { id: msg.document.file_id, mime: msg.document.mime_type }, msg.media_group_id ?? null);
    } else if (/^\/cancelar/.test(t)) {
      await sql`delete from bot_borradores where chat_id = ${chat}`;
      await enviar(chat, "Listo, cancelado. Cuando quieras, mandame la foto de otro sobre 📷");
    } else if (/^\/(start|nuevo|ayuda|help)/.test(t)) {
      const b = await leer(chat);
      if (b) { await enviar(chat, "Tenés un sobre a medio cargar. Sigo donde quedamos (o mandá /cancelar):"); await preguntar(b); }
      else await enviar(chat, "Para ingresar un sobre, mandame la <b>foto del sobre</b> 📷 (podés mandar varias juntas). Después te pregunto número, cliente, tipo e ítems, igual que en el sitio.\n\n/cancelar descarta el sobre en curso.");
    } else if (t) await texto(chat, t);
  } catch (e) {
    console.error(e);
    const chat = upd.message?.chat?.id ?? upd.callback_query?.message?.chat?.id;
    if (chat) await enviar(chat, `⚠️ Hubo un error: ${esc((e as Error).message ?? e)}`).catch(() => {});
  }
  return new Response("ok");
});
