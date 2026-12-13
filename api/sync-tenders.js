import { createClient } from "@supabase/supabase-js";

function shortenText(text, maxLen = 190) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen).trim().replace(/\s+\S*$/, "") + "…";
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.authorization || "";
    const querySecret = req.query?.secret || "";
    if (auth !== `Bearer ${secret}` && querySecret !== secret) {
      return res.status(401).json({ error: "Unauthorized" });
    }
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    return res.status(500).json({ error: "Chybí proměnné prostředí Supabase na Vercelu." });
  }

  const db = createClient(supabaseUrl, serviceKey);

  const rawItems = [
    {
      external_id: "nen-neratovice-2026",
      title: "Péče o veřejnou zeleň v Neratovicích 2026",
      authority: "Město Neratovice",
      category: "Úklid, zeleň a facility",
      region: "Středočeský",
      summary: "Pravidelná údržba městské zeleně, sečení trávníků a péče o porosty na území města Neratovice v průběhu roku 2026.",
      source_url: "https://nen.nipez.cz/profily-zadavatelu-platne/detail-profilu/Neratovice/zahajene-zakazky"
    },
    {
      external_id: "nen-mo-n006-26",
      title: "Ventily – veřejná zakázka uveřejněná ve Věstníku NEN",
      authority: "Ministerstvo obrany",
      category: "Dodávky a technika",
      region: "ČR",
      summary: "Veřejná zakázka zveřejněná ve Věstníku NEN dne 12. 12. 2026 pod evidenčním číslem N006/26.",
      source_url: "https://nen.nipez.cz/vestnik"
    },
    {
      external_id: "nen-hzs-hkk-n006-26-v00004182",
      title: "Dodávka motorové nafty z RD pro HZS HKK na kalendářní rok 2026",
      authority: "Hasičský záchranný sbor Královéhradeckého kraje",
      category: "Doprava, paliva a logistika",
      region: "Královéhradecký",
      summary: "Postupná dodávka motorové nafty v průběhu roku 2026 v předpokládaném objemu 216 300 litrů.",
      source_url: "https://nen.nipez.cz/profily-zadavatelu-platne/detail-profilu/VPSaSPSHolesov/uzavrene-zakazky/detail-zakazky/N006-26-V00004182"
    }
  ];

  const validRows = rawItems
    .filter((item) => item.external_id && item.title && item.authority && item.source_url)
    .map((item) => ({
      external_id: String(item.external_id).trim(),
      title: shortenText(item.title, 160),
      authority: shortenText(item.authority, 120),
      category: item.category || "Veřejná zakázka",
      region: item.region || "ČR",
      summary: shortenText(item.summary, 200),
      source_url: item.source_url
    }));

  const { error } = await db
    .from("tenders")
    .upsert(validRows, { onConflict: "external_id" });

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  return res.status(200).json({ ok: true, count: validRows.length });
}
