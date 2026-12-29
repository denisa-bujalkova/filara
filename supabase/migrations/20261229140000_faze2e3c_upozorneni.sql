-- =====================================================================
-- Filara – fáze 2, krok 2e-3c: kratší upozornění u výrobků
--
-- Pouští se po 20261229130000_faze2e3b_upozorneni.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci. Mění jen texty upozornění výrobků, nic nemaže, tabulky ani práva nemění.
-- Co udělal, vypíše v záložce Messages / Notices (řádky „2e-3c: …“).
-- Pořadí vůči webu nevadí.
--
-- Věta „Obsahuje pohyblivé části.“ se z vlastního upozornění výrobků (ohební hadi a drak) odstraní:
-- pohyblivé klouby popisuje blok „Materiál a péče“ (řádek „Pohyblivé klouby“) a drobné díly jsou
-- ve společném upozornění (OBCHOD.upozorneni v data/produkty.js). Had KOGI tak zůstane bez vlastního upozornění.
-- Mění se jen přesně tato věta; ručně upravený text kolem ní zůstane.
-- Upozornění misky („Není určeno ke styku s potravinami, neumývat v myčce.“) se nemění.
-- =====================================================================

begin;

do $$
declare
  r record;
begin
  for r in
    update public.produkty
       set upozorneni = trim(regexp_replace(replace(upozorneni, 'Obsahuje pohyblivé části.', ''), '\s{2,}', ' ', 'g')),
           upraveno = now()
     where position('Obsahuje pohyblivé části.' in upozorneni) > 0
    returning id, upozorneni
  loop
    raise notice '2e-3c: výrobek % → „%“', r.id, r.upozorneni;
  end loop;
end $$;

commit;
