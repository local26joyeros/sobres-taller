-- Nuevo tipo de ingreso "Devolución": pieza que se le devuelve al cliente sin trabajo.
-- El sobre queda directamente "Listo para facturar" y sus ítems van a la factura como "Devolución" (sin cargo), sin tallerista.
alter type tipo_ingreso add value if not exists 'devolucion';

create or replace function public.crear_sobre(p jsonb)
 returns jsonb
 language plpgsql
 set search_path to 'public'
as $function$
declare v_trab bigint; v_item bigint; it jsonb; n int := 0; ids jsonb := '[]'::jsonb;
  v_tipo text := p->>'tipo';
begin
  if jsonb_array_length(coalesce(p->'items','[]'::jsonb)) = 0 then raise exception 'El sobre tiene que tener al menos un ítem'; end if;
  insert into trabajos (nro_sobre, cliente_id, tipo, estado)
  values (trim(p->>'nro_sobre'), (p->>'cliente_id')::bigint, v_tipo::tipo_ingreso,
          case v_tipo when 'presupuesto' then 'esperando_confirmacion' when 'devolucion' then 'listo_para_facturar' else 'taller' end::estado_trabajo)
  returning id into v_trab;
  for it in select * from jsonb_array_elements(p->'items') loop
    n := n + 1;
    insert into items (trabajo_id, numero, nombre, descripcion, tallerista_id, estado,
      presupuesto_hechura, presupuesto_moneda, presupuesto_metal, presupuesto_peso)
    values (v_trab, n, nullif(trim(it->>'nombre'),''), nullif(trim(it->>'descripcion'),''),
      case when v_tipo = 'devolucion' then null else nullif(it->>'tallerista_id','')::bigint end,
      case v_tipo when 'presupuesto' then 'pendiente' when 'devolucion' then 'rechazado' else 'taller' end,
      nullif(it->>'presupuesto_hechura','')::numeric, nullif(it->>'presupuesto_moneda','')::moneda,
      nullif(it->>'presupuesto_metal','')::metal, nullif(it->>'presupuesto_peso','')::numeric)
    returning id into v_item;
    if v_tipo not in ('presupuesto', 'devolucion') and nullif(it->>'tallerista_id','') is not null then
      insert into traspasos_taller (trabajo_id, item_id, tallerista_id) values (v_trab, v_item, (it->>'tallerista_id')::bigint);
    end if;
    ids := ids || to_jsonb(v_item);
  end loop;
  return jsonb_build_object('trabajo_id', v_trab, 'items', ids);
end $function$;
