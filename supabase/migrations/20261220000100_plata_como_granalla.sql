-- La plata de las facturas se carga en la cuenta del cliente como "granalla" (ya no como "plata fina").
-- La columna plata_fina queda en la base (sin uso) para no romper nada; la app ya no la muestra.
do $$
declare f regprocedure; def text;
begin
  foreach f in array array['facturar_cliente(jsonb)'::regprocedure, 'facturar_lote(jsonb, text)'::regprocedure] loop
    def := pg_get_functiondef(f);
    def := replace(def, 'oro_fino, platino, plata_fina, nota)', 'oro_fino, platino, granalla, nota)');
    execute def;
  end loop;
end $$;
update movimientos_cuenta set granalla = granalla + plata_fina, plata_fina = 0 where plata_fina <> 0;
