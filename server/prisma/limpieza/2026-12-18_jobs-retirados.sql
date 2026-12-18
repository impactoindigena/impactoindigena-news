-- Jobs retirados · 18-dic-2026 · borra las filas de `job_runs` que ya no tienen código.
--
-- Lo corre el director con psql, en la misma sentada SSH que el A8
-- (`2026-11-07_a8-aplicar.sql`), y ANTES o DESPUÉS de desplegar el commit que
-- retira los handlers: el orden da lo mismo. `initScheduler` salta todo job con
-- `enabled = false` antes de mirar si tiene handler (`jobs/scheduler.ts`), así que
-- un job apagado cuyo código ya no existe no produce ni error ni aviso.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/limpieza/2026-12-18_jobs-retirados.sql
--
-- Una sola transacción. Si una guarda falla, no cambia nada.
--
-- Por qué se borran y no se dejan apagadas: `scrape_docip` quedó dos meses en el
-- panel como un rojo fantasma porque su código se retiró el 12-oct (`8df4f6c`) y su
-- fila no. Retirar el código sin la fila deja exactamente ese resto.
--
--   · send_private_newsletter  Sin destinatario (`PRIVATE_NEWSLETTER_EMAIL`) desde el
--                              18-oct; ningún boletín `[PRIVADO]` entre el 7-nov y
--                              el 17-dic en la lista del panel.
--   · generate_editorial       No puede tener éxito: crea una editorial sin notas y
--                              el servicio exige 200 caracteres de notas del director
--                              (`services/editorial.ts`, regla del 25-oct).
--   · scrape_docip             docip.org responde 403 desde agosto; código borrado.
--                              También lo borra el A8 (idempotente, da lo mismo
--                              cuál corra primero). El A8 además desactiva el feed
--                              de DOCIP: este archivo no lo toca.
--
-- No se tocan `job_run_events`: guarda historia de costo por job_name, sin llave
-- foránea, y no estorba.

BEGIN;

-- ---------------------------------------------------------------------------
-- Guardas: solo filas que existen, que están apagadas y que son las tres.
-- ---------------------------------------------------------------------------

DO $$
DECLARE n integer; encendidas integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE enabled)
    INTO n, encendidas
    FROM job_runs
   WHERE job_name IN ('send_private_newsletter', 'generate_editorial', 'scrape_docip');
  IF encendidas > 0 THEN
    RAISE EXCEPTION 'Hay % de estos jobs ENCENDIDOS; se apagaron el 18-dic. Alguien los reactivó: revisar antes de borrar. No sigo.', encendidas;
  END IF;
  IF n > 3 THEN
    RAISE EXCEPTION 'Hay % filas con esos nombres; se esperaban 3 como máximo. No sigo.', n;
  END IF;
  RAISE NOTICE 'filas de job_runs que se borran: % (todas apagadas)', n;
END $$;

DELETE FROM job_runs
 WHERE job_name IN ('send_private_newsletter', 'generate_editorial', 'scrape_docip');

-- ---------------------------------------------------------------------------
-- Después: lo que debería dar 0.
-- ---------------------------------------------------------------------------

SELECT 'filas de jobs retirados (debe dar 0)' AS que, count(*) FROM job_runs
 WHERE job_name IN ('send_private_newsletter', 'generate_editorial', 'scrape_docip');

COMMIT;

-- REVERSIÓN, si hiciera falta: no hay nada que volver a poner en la base, porque
-- sin el código los tres jobs no corren. Para recuperarlos hay que revertir el
-- commit que retira los handlers y volver a crear la fila (la migración
-- `20260510000000_seed_missing_jobs` trae el INSERT con ON CONFLICT DO NOTHING).
