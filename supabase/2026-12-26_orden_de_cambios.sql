-- Numera los cambios en el mismo orden en que quedan guardados.
-- Sin esto, si dos equipos envían a la vez, un número menor puede guardarse después que uno mayor
-- y un tercer equipo que ya pasó por ese número no lo recibe nunca. No modifica ningún registro.
create or replace function public.records_touch()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  perform pg_advisory_xact_lock(7203301);
  new.seq := nextval('public.records_seq');
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $function$;
