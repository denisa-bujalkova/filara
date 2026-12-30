/*
  PŘIPOJENÍ K DATABÁZI (Supabase)

  Teď jsou tu údaje VÝVOJOVÉHO projektu (filara-vyvoj).
  Filip je při nasazení nahradí hodnotami OSTRÉHO projektu.

  Najdete je v Supabase: Project Settings → API (nebo API Keys):
    supabaseUrl  = Project URL, např. https://abcdefghijklmnop.supabase.co
    supabaseKey  = veřejný klíč: „publishable“ (sb_publishable_…) nebo „anon“ (eyJ…)

  Sem patří JEN veřejný klíč. Je vidět v prohlížeči a chrání ho pravidla v databázi (RLS).
  Tajný klíč (service_role / sb_secret_…) sem NIKDY nepatří – repozitář je veřejný.

  turnstileSiteKey = veřejný „Site Key“ widgetu Cloudflare Turnstile (ověření „nejste robot“
  u objednávky a poptávky). Teď je tu TESTOVACÍ klíč Cloudflare, který vždy projde.
  Filip při nasazení na filara3dtisk.cz dá ostrý klíč: 0x4AAAAAAGGubu4fq9vsyBAt
  (Secret Key k němu patří jen do Supabase → Edge Functions → Secrets, sem NIKDY).

  zasilkovnaApiKey = veřejný „API klíč“ Zásilkovny pro mapu výdejních míst (widget).
  Je vidět v prohlížeči, takže sem smí. API HESLO Zásilkovny sem (ani nikam do repa) NIKDY nepatří.
*/
window.FILARA_CONFIG = {
  supabaseUrl: "https://tnzuatmewzipepdbxkgf.supabase.co",
  supabaseKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRuenVhdG1ld3ppcGVwZGJ4a2dmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM5Njc4MjksImV4cCI6MjEwOTU0MzgyOX0.srCIshwHqtRZmCWVsQ4NBfQnr0EEj_ulfBHvcxXCHME",
  turnstileSiteKey: "1x00000000000000000000AA",
  zasilkovnaApiKey: "23b24ecd463f1a0b",
};
