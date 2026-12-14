const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const CRON_SECRET = process.env.CRON_SECRET;

function mapCategory(cpv) {
  const code = String(cpv || '');
  if (code.startsWith('09') || code.startsWith('34') || code.startsWith('60')) return 'Doprava, paliva a logistika';
  if (code.startsWith('45')) return 'Stavebnictví a rekonstrukce';
  if (code.startsWith('72') || code.startsWith('48') || code.startsWith('30')) return 'IT, software a hardware';
  if (code.startsWith('77') || code.startsWith('90')) return 'Úklid, zeleň a facility';
  if (code.startsWith('33') || code.startsWith('85')) return 'Zdravotnictví a sociální péče';
  return 'Dodávky a technika';
}

function mapRegion(nuts) {
  const n = String(nuts || '').toUpperCase();
  if (n.startsWith('CZ01')) return 'Praha';
  if (n.startsWith('CZ02')) return 'Středočeský';
  if (n.startsWith('CZ031')) return 'Jihočeský';
  if (n.startsWith('CZ032')) return 'Plzeňský';
  if (n.startsWith('CZ041')) return 'Karlovarský';
  if (n.startsWith('CZ042')) return 'Ústecký';
  if (n.startsWith('CZ051')) return 'Liberecký';
  if (n.startsWith('CZ052')) return 'Královéhradecký';
  if (n.startsWith('CZ053')) return 'Pardubický';
  if (n.startsWith('CZ063')) return 'Vysočina';
  if (n.startsWith('CZ064')) return 'Jihomoravský';
  if (n.startsWith('CZ071')) return 'Olomoucký';
  if (n.startsWith('CZ072')) return 'Zlínský';
  if (n.startsWith('CZ08')) return 'Moravskoslezský';
  return 'ČR';
}

function pickCzechText(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return pickCzechText(val[0]);
  if (typeof val === 'object') {
    if (val.ces) return pickCzechText(val.ces);
    if (val.cs) return pickCzechText(val.cs);
    if (val.eng) return pickCzechText(val.eng);
    const firstKey = Object.keys(val)[0];
    return firstKey ? pickCzechText(val[firstKey]) : '';
  }
  return String(val);
}

async function fetchCzechTendersFromTED() {
  const response = await fetch('https://api.ted.europa.eu/v3/notices/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify({
      query: 'place-of-performance = CZE AND notice-type = cn-standard',
      fields: [
        'publication-number',
        'notice-title',
        'buyer-name',
        'classification-cpv',
        'place-of-performance',
        'estimated-value-proc',
        'estimated-value-cur-proc',
        'deadline-receipt-request',
        'procedure-type',
        'description-proc'
      ],
      limit: 50,
      scope: 'ACTIVE'
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`TED API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const notices = data.notices || [];

  return notices.map((n) => {
    const pubNum = n['publication-number'] || `ted-${Math.random().toString(36).slice(2, 10)}`;
    const title = pickCzechText(n['notice-title']) || `Veřejná zakázka ${pubNum}`;
    const buyer = pickCzechText(n['buyer-name']) || 'Veřejný zadavatel ČR';
    const cpvRaw = Array.isArray(n['classification-cpv']) ? n['classification-cpv'][0] : n['classification-cpv'];
    const cpvCode = cpvRaw ? String(cpvRaw) : 'Neuvedeno';
    const nutsRaw = Array.isArray(n['place-of-performance']) ? n['place-of-performance'][0] : n['place-of-performance'];
    const desc = pickCzechText(n['description-proc']) || title;

    const valNum = Array.isArray(n['estimated-value-proc']) ? n['estimated-value-proc'][0] : n['estimated-value-proc'];
    const valCur = Array.isArray(n['estimated-value-cur-proc']) ? n['estimated-value-cur-proc'][0] : (n['estimated-value-cur-proc'] || 'CZK');
    const estimatedValue = valNum
      ? `${Number(valNum).toLocaleString('cs-CZ')} ${valCur} bez DPH`
      : 'Neuvedeno v oznámení';

    const rawDeadline = Array.isArray(n['deadline-receipt-request']) ? n['deadline-receipt-request'][0] : n['deadline-receipt-request'];
    let deadlineAt = null;
    if (rawDeadline) {
      const parsedDate = new Date(rawDeadline);
      if (!isNaN(parsedDate.getTime())) {
        deadlineAt = parsedDate.toISOString();
      }
    }

    const procRaw = Array.isArray(n['procedure-type']) ? n['procedure-type'][0] : n['procedure-type'];
    const procedureType = procRaw === 'open' ? 'Otevřené řízení' : (procRaw ? String(procRaw) : 'Nadlimitní řízení (TED)');

    return {
      external_id: `ted-${pubNum}`,
      title: title.slice(0, 250),
      authority: buyer.slice(0, 200) || 'Veřejný zadavatel ČR',
      category: mapCategory(cpvCode),
      region: mapRegion(nutsRaw),
      summary: desc.slice(0, 320),
      detailed_summary: desc,
      estimated_value: estimatedValue,
      deadline_at: deadlineAt,
      procedure_type: procedureType,
      cpv_code: cpvCode,
      requirements: '• Kvalifikace dle zadávací dokumentace a ZZVZ (§ 73 a násl.)\n• Elektronické podání nabídky přes profil zadavatele',
      risks: '• Zkontrolujte přesnou lhůtu pro podání nabídek a požadavky na jistotu či reference v dokumentaci',
      source_url: `https://ted.europa.eu/cs/notice/-/detail/${pubNum}`
    };
  });
}

module.exports = async function handler(req, res) {
  if (CRON_SECRET) {
    const authHeader = req.headers.authorization || '';
    const querySecret = req.query && req.query.secret;
    if (authHeader !== `Bearer ${CRON_SECRET}` && querySecret !== CRON_SECRET) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ ok: false, error: 'Missing Supabase credentials' });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  try {
    const tenders = await fetchCzechTendersFromTED();

    if (tenders.length > 0) {
      const { error } = await supabase
        .from('tenders')
        .upsert(tenders, { onConflict: 'external_id' });

      if (error) {
        return res.status(500).json({ ok: false, error: error.message });
      }
    }

    return res.status(200).json({
      ok: true,
      fetched_from_ted: tenders.length,
      total_upserted: tenders.length
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
