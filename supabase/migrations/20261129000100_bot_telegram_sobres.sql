-- Bot de Telegram para ingresar sobres desde el celular (Edge Function "bot-sobres").
-- Todo esto lo usa sólo el servidor: RLS activado y sin políticas (la app no lo ve).
create extension if not exists http with schema extensions;

create table if not exists bot_config (
  id        int primary key default 1 check (id = 1),
  secreto   text not null default encode(extensions.gen_random_bytes(24), 'hex'),  -- valida que el pedido venga de Telegram
  codigo    text not null default encode(extensions.gen_random_bytes(6), 'hex'),   -- para vincular un chat: /start <codigo>
  usuario_bot text
);
insert into bot_config (id) values (1) on conflict do nothing;

create table if not exists bot_chats (
  chat_id   bigint primary key,
  nombre    text,
  creado_en timestamptz not null default now()
);

create table if not exists bot_borradores (
  chat_id   bigint primary key,
  paso      text not null default 'nro',
  datos     jsonb not null default '{"fotos": [], "items": []}',
  actualizado timestamptz not null default now()
);

alter table bot_config enable row level security;
alter table bot_chats enable row level security;
alter table bot_borradores enable row level security;
revoke all on bot_config, bot_chats, bot_borradores from anon, authenticated;

-- Agrega una foto al borrador de forma atómica (los álbumes llegan como varios mensajes a la vez).
create or replace function bot_agregar_foto(p_chat bigint, p_foto jsonb, p_grupo text)
returns jsonb language plpgsql set search_path = public as $$
declare r bot_borradores; n int; mismo_grupo boolean := false;
begin
  delete from bot_borradores where chat_id = p_chat and actualizado < now() - interval '6 hours';
  insert into bot_borradores (chat_id, datos) values (p_chat, jsonb_build_object('fotos', '[]'::jsonb, 'items', '[]'::jsonb))
  on conflict (chat_id) do nothing;
  get diagnostics n = row_count;
  select * into r from bot_borradores where chat_id = p_chat for update;
  mismo_grupo := p_grupo is not null and r.datos->>'grupo' = p_grupo;
  if r.paso = 'foto_item' and not mismo_grupo then
    update bot_borradores set
      datos = jsonb_set(datos, array['items', (jsonb_array_length(datos->'items') - 1)::text, 'foto'], p_foto),
      paso = 'item_menu', actualizado = now()
    where chat_id = p_chat;
    return jsonb_build_object('nuevo', false, 'item', true, 'paso', 'item_menu');
  end if;
  update bot_borradores set
    datos = jsonb_set(datos, '{fotos}', coalesce(datos->'fotos', '[]') || jsonb_build_array(p_foto))
            || case when p_grupo is not null then jsonb_build_object('grupo', p_grupo) else '{}'::jsonb end,
    actualizado = now()
  where chat_id = p_chat
  returning * into r;
  return jsonb_build_object('nuevo', n > 0, 'mismo_grupo', mismo_grupo, 'paso', r.paso,
                            'fotos', jsonb_array_length(r.datos->'fotos'));
end $$;
revoke all on function bot_agregar_foto(bigint, jsonb, text) from public, anon, authenticated;
