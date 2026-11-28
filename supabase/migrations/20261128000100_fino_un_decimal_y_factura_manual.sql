-- Fino (oro, plata y platino) siempre con un decimal
alter table factura_lineas alter column peso_fino set expression as (round(case when metal = 'oro' then peso * 0.825 else peso end, 1));
-- facturar_cliente: acepta cualquier sobre no facturado (cargado a mano por número); cierra taller/pendiente al facturar;
-- un "sobre nuevo" no puede repetir un número existente. (Definición completa aplicada en la base, ver historial.)
