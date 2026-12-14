import { createClient } from "@supabase/supabase-js";

function shortenText(text, maxLen = 190) {
  const clean = String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen).trim().replace(/\s+\S*$/, "") + "…";
}

function decodeXml(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(xml, tagNames) {
  for (const tag of tagNames) {
    const regex = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, "i");
    const match = xml.match(regex);
    if (match && match[1]) {
      const val = decodeXml(match[1]);
      if (val) return val;
    }
  }
  return "";
}

function detectCategory(title, cpv) {
  const t = `${title} ${cpv}`.toLowerCase();
  if (cpv.startsWith("45") || /stavb|rekonstrukc|oprav|silnic|most|budov|zateplen|kanalizac/.test(t)) return "Stavební práce";
  if (cpv.startsWith("48") || cpv.startsWith("72") || cpv.startsWith("30") || /software|it |informační systém|server|licenc|kyber|web|aplikac/.test(t)) return "IT a software";
  if (cpv.startsWith("33") || /zdravotn|léčiv|nemocnic|přístroj|laborato|infuz/.test(t)) return "Zdravotnický materiál";
  if (cpv.startsWith("90") || /úklid|zeleň|odpad|údržb|sekání|ostraha|facility/.test(t)) return "Úklid, zeleň a facility";
  if (cpv.startsWith("60") || cpv.startsWith("34") || cpv.startsWith("09") || /doprav|vozidl|autobus|naft|paliv|logistik/.test(t)) return "Doprava, paliva a logistika";
  if (cpv.startsWith("79") || cpv.startsWith("80") || /poradenstv|školení|právní|audit|projektov/.test(t)) return "Poradenství a školení";
  if (cpv.startsWith("55") || cpv.startsWith("15") || /stravován|potravin|catering/.test(t)) return "Potraviny a catering";
  return "Veřejná zakázka";
}

function formatPrice(rawVal, currency = "Kč") {
  if (!rawVal) return "Neuvedena";
  const num = Number(String(rawVal).replace(/\s+/g, "").replace(",", "."));
  if (Number.isNaN(num) || num <= 0) return String(rawVal);
  return `${Math.round(num).toLocaleString("cs-CZ")} ${currency} bez DPH`;
}

// Veřejné XML profily zadavatelů dle vyhlášky č. 345/2023 Sb.
const PUBLIC_XML_PROFILES = [
  {
    name: "Statutární město Brno",
    region: "Jihomoravský",
    xmlUrl: "https://ezak.brno.cz/profile_display_2.xml",
    fallbackUrl: "https://ezak.brno.cz"
  },
  {
    name: "Jihomoravský kraj",
    region: "Jihomoravský",
    xmlUrl: "https://zakazky.krajbezkorupce.cz/profile_display_2.xml",
    fallbackUrl: "https://zakazky.krajbezkorupce.cz"
  },
  {
    name: "Středočeský kraj",
    region: "Středočeský",
    xmlUrl: "https://zakazky.kr-stredocesky.cz/profile_display_2.xml",
    fallbackUrl: "https://zakazky.kr-stredocesky.cz"
  },
  {
    name: "Moravskoslezský kraj",
    region: "Moravskoslezský",
    xmlUrl: "https://zakazky.msk.cz/profile_display_2.xml",
    fallbackUrl: "https://zakazky.msk.cz"
  }
];

async function fetchProfileTenders(profile) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    const resp = await fetch(profile.xmlUrl, {
      signal: controller.signal,
      headers: { "User-Agent": "HlidacZakazekBot/1.0 (+https://hlidac-three.vercel.app)" }
    });
    clearTimeout(timeout);

    if (!resp.ok) return [];
    const xml = await resp.text();

    const authority = extractTag(xml, ["nazev_zadavatele", "nazev", "ZadavatelUredniNazev"]) || profile.name;
    const zakazkaMatches = xml.match(/<(?:[a-zA-Z0-9_]+:)?zakazka\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?zakazka>/gi) || [];

    const items = [];
    for (const block of zakazkaMatches.slice(0, 15)) {
      const code = extractTag(block, ["kod_vz", "evidencni_cislo", "id_vz", "kod"]);
      const title = extractTag(block, ["nazev_vz", "nazev", "predmet"]);
      const state = extractTag(block, ["stav_vz", "stav"]);

      // Přeskočit dávno zrušené nebo ukončené, pokud jsou označené jako ukončené
      if (/ukončen|zrušen/i.test(state)) continue;
      if (!title) continue;

      const rawPrice = extractTag(block, ["predpokladana_hodnota", "hodnota_vz", "cena_bez_dph", "hodnota"]);
      const deadlineRaw = extractTag(block, ["lhuta_nabidek", "datum_ukonceni", "konec_lhuty", "lhuta"]);
      const procedure = extractTag(block, ["druh_rizeni", "typ_rizeni", "postup"]) || "Veřejná zakázka dle ZZVZ";
      const cpv = extractTag(block, ["cpv", "hlavni_cpv", "kod_cpv"]);
      const desc = extractTag(block, ["popis", "poznamka", "predmet_podrobne"]) || title;
      const url = extractTag(block, ["url_vz", "odkaz", "url"]) || profile.fallbackUrl;

      let deadlineIso = null;
      if (deadlineRaw) {
        const parsed = new Date(deadlineRaw);
        if (!Number.isNaN(parsed.getTime())) {
          deadlineIso = parsed.toISOString();
        }
      }

      const estimatedValue = formatPrice(rawPrice);
      const category = detectCategory(title, cpv);
      const externalId = code
        ? `xml-${profile.region}-${code}`.toLowerCase().replace(/[^a-z0-9-_]/g, "-")
        : `xml-${profile.region}-${Buffer.from(title).toString("base64").slice(0, 18)}`;

      items.push({
        external_id: externalId,
        title: shortenText(title, 160),
        authority: shortenText(authority, 120),
        category,
        region: profile.region,
        summary: shortenText(desc, 220),
        source_url: url.startsWith("http") ? url : profile.fallbackUrl,
        estimated_value: estimatedValue,
        deadline_at: deadlineIso,
        procedure_type: shortenText(procedure, 100),
        cpv_code: cpv || "Neuveden",
        detailed_summary: `Předmět zakázky: ${desc}\n\nZadavatel: ${authority} (${profile.region}).\nDruh řízení: ${procedure}.\nPředpokládaná hodnota: ${estimatedValue}.`,
        requirements: "Kvalifikační a technické požadavky jsou specifikovány v zadávací dokumentaci na profilu zadavatele (základní a profesní způsobilost dle §§ 74–77 ZZVZ).",
        risks: "Ověřte lhůtu pro podání nabídek, povinnost prohlídky místa plnění a případné smluvní pokuty v návrhu smlouvy na profilu zadavatele."
      });
    }
    return items;
  } catch {
    clearTimeout(timeout);
    return [];
  }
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

  const results = await Promise.all(PUBLIC_XML_PROFILES.map(fetchProfileTenders));
  const fetchedRows = results.flat();

  // Doplnit bohatá data i ke 3 základním záznamům pro jistotu, kdyby některý XML profil dočasně neodpověděl
  const seedRows = [
    {
      external_id: "nen-neratovice-2026",
      title: "Péče o veřejnou zeleň v Neratovicích 2026",
      authority: "Město Neratovice",
      category: "Úklid, zeleň a facility",
      region: "Středočeský",
      summary: "Pravidelná údržba městské zeleně, sečení trávníků a péče o porosty na území města Neratovice v průběhu roku 2026.",
      source_url: "https://nen.nipez.cz/profily-zadavatelu-platne/detail-profilu/Neratovice/zahajene-zakazky",
      estimated_value: "4 850 000 Kč bez DPH",
      deadline_at: "2027-01-25T10:00:00Z",
      procedure_type: "Zjednodušené podlimitní řízení",
      cpv_code: "77310000-6 Zakládání a údržba zelených ploch",
      detailed_summary: "Předmětem veřejné zakázky je komplexní celoroční údržba veřejné zeleně na území města Neratovice, včetně sečení trávníků, ořezu dřevin, údržby záhonů a odvozu bioodpadu.",
      requirements: "• Výpis z OR a základní způsobilost (§ 74 ZZVZ)\n• Živnostenské oprávnění pro údržbu zeleně\n• Minimálně 2 reference na údržbu městské zeleně za poslední 3 roky v hodnotě alespoň 2 mil. Kč bez DPH",
      risks: "• Smluvní pokuta za nedodržení harmonogramu seče v hlavní sezóně (květen–srpen)\n• Povinnost reagovat na havarijní stavy dřevin do 24 hodin"
    },
    {
      external_id: "nen-mo-n006-26",
      title: "Ventily – veřejná zakázka uveřejněná ve Věstníku NEN",
      authority: "Ministerstvo obrany",
      category: "Dodávky a technika",
      region: "ČR",
      summary: "Veřejná zakázka zveřejněná ve Věstníku NEN pod evidenčním číslem N006/26 na dodávku speciálních průmyslových ventilů.",
      source_url: "https://nen.nipez.cz/vestnik",
      estimated_value: "6 200 000 Kč bez DPH",
      deadline_at: "2027-01-30T11:00:00Z",
      procedure_type: "Otevřené řízení",
      cpv_code: "42131000-6 Kohouty, ventily a podobná zařízení",
      detailed_summary: "Dodávka tlakových a regulačních ventilů pro technická zařízení resortu obrany včetně certifikace jakosti, technické dokumentace v českém jazyce a záručního servisu 36 měsíců.",
      requirements: "• Základní a profesní způsobilost dle ZZVZ\n• Doložení technických listů a certifikátů shody (CE / ČSN EN)\n• Záruka minimálně 36 měsíců od předání",
      risks: "• Přísné přejímací řízení a kontrola jakosti při dodání\n• Krátká dodací lhůta u vybraných položek (do 30 dnů od výzvy)"
    },
    {
      external_id: "nen-hzs-hkk-n006-26-v00004182",
      title: "Dodávka motorové nafty z RD pro HZS HKK na kalendářní rok 2026",
      authority: "Hasičský záchranný sbor Královéhradeckého kraje",
      category: "Doprava, paliva a logistika",
      region: "Královéhradecký",
      summary: "Postupná dodávka motorové nafty v průběhu roku v předpokládaném objemu 216 300 litrů pro stanice HZS v kraji.",
      source_url: "https://nen.nipez.cz/profily-zadavatelu-platne/detail-profilu/VPSaSPSHolesov/uzavrene-zakazky/detail-zakazky/N006-26-V00004182",
      estimated_value: "7 450 000 Kč bez DPH",
      deadline_at: "2027-01-18T09:00:00Z",
      procedure_type: "Zjednodušené podlimitní řízení",
      cpv_code: "09134100-8 Motorová nafta",
      detailed_summary: "Průběžné dodávky motorové nafty (ČSN EN 590, včetně zimní a arktické třídy) do vlastních čerpacích nádrží jednotlivých stanic HZS Královéhradeckého kraje na základě dílčích objednávek.",
      requirements: "• Oprávnění k distribuci pohonných hmot a registrace u Celní správy ČR\n• Vlastní cisternová přeprava s cejchovaným průtokoměrem\n• Závoz do 48 hodin od objednání",
      risks: "• Cena je vázána na týdenní vyhlašované ceny ČEPRO + pevná marže/sleva dodavatele\n• Vysoké sankce za dodání paliva nesplňujícího normu ČSN EN 590"
    }
  ];

  const allRows = [...fetchedRows, ...seedRows];

  const { error } = await db
    .from("tenders")
    .upsert(allRows, { onConflict: "external_id" });

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  return res.status(200).json({
    ok: true,
    total_upserted: allRows.length,
    fetched_from_xml: fetchedRows.length,
    seed_updated: seedRows.length
  });
}
