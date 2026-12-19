import { NextResponse } from 'next/server';

const SKYCOME_BASE_ID = 'appIJzkEQLOw87bqf';

const ORDER_BASES = [
  {
    name: 'BS Order Entry',
    baseId: 'app2hjpuQoeEL1Rn2',
    tableName: 'BS Order Entry',
  },
  {
    name: 'BS Order Entry (alternate)',
    baseId: 'app2hjpuQoeEL1Rn2',
    tableName: 'BS Order Entry',
  },
  {
    name: 'FAB Order Entry (Non Stock Doha)',
    baseId: 'appiz6tozkQO2TQXt',
    tableName: 'FAB Order Entry',
  },
];

function billKey(supplier: string, billNo: string): string {
  return `${String(supplier || '').trim().toLowerCase()}___${String(billNo || '')
    .trim()
    .toLowerCase()}`;
}

function text(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? '').trim();
  return String(value ?? '').trim();
}

async function fetchAllRecords(url: string, headers: Record<string, string>) {
  const records: any[] = [];
  let offset = '';
  do {
    const target = new URL(url);
    if (offset) target.searchParams.set('offset', offset);
    const res = await fetch(target.toString(), { headers, cache: 'no-store' });
    if (!res.ok) throw new Error(`Airtable request failed: ${res.status}`);
    const data = await res.json();
    records.push(...(data.records || []));
    offset = data.offset || '';
  } while (offset);
  return records;
}

/**
 * Returns a map of supplier+bill -> AWB number already attached to that bill.
 * Skycome Items is the source of truth; order bases are used as a fallback so
 * stale/partially-synced assignments are still visible in the dropdown.
 */
export async function GET() {
  try {
    const apiKey =
      process.env.AUTH_AIRTABLE_TOKEN || process.env.AIRTABLE_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: 'Airtable token missing' },
        { status: 500 }
      );
    }

    const headers = { Authorization: `Bearer ${apiKey}` };
    const awbByBill: Record<
      string,
      { awbNumber: string; source: 'Skycome' | 'Order' }
    > = {};

    // 1) Skycome Items + AWBs (authoritative dispatch list)
    const [awbs, items] = await Promise.all([
      fetchAllRecords(
        `https://api.airtable.com/v0/${SKYCOME_BASE_ID}/Skycome%20AWBs?pageSize=100`,
        headers
      ),
      fetchAllRecords(
        `https://api.airtable.com/v0/${SKYCOME_BASE_ID}/Skycome%20Items?pageSize=100`,
        headers
      ),
    ]);

    const awbNumberById: Record<string, string> = {};
    for (const rec of awbs) {
      awbNumberById[rec.id] = text(rec.fields?.['AWB Number']);
    }

    const collect = (records: any[], awbField: string) => {
      for (const rec of records || []) {
        const fields = rec.fields || {};
        const supplier =
          text(fields['Supplier Name']) || text(fields['Supplier']);
        const billNo =
          text(fields['Supplier Bill No.']) ||
          text(fields['Supplier Bill No']) ||
          text(fields['bill_no']);
        const awbNumber = awbField
          ? text(fields[awbField])
          : (() => {
              const links = fields['AWB Number'] || fields['AWB'] || [];
              const first = Array.isArray(links) ? links[0] : links;
              return awbNumberById[first] || '';
            })();
        if (!supplier || !billNo || !awbNumber) continue;
        const key = billKey(supplier, billNo);
        if (!awbByBill[key]) {
          awbByBill[key] = {
            awbNumber,
            source: awbField ? 'Order' : 'Skycome',
          };
        }
      }
    };

    collect(items, '');

    // 2) Order bases fallback (only rows that actually have an AWB assigned)
    for (const target of ORDER_BASES) {
      const params = new URLSearchParams();
      params.set('pageSize', '100');
      params.set('filterByFormula', `{Skycom AWB}!=''`);
      for (const field of ['Supplier', 'bill_no', 'Skycom AWB']) {
        params.append('fields[]', field);
      }

      let offset = '';
      try {
        do {
          if (offset) params.set('offset', offset);
          const res = await fetch(
            `https://api.airtable.com/v0/${target.baseId}/${encodeURIComponent(
              target.tableName
            )}?${params}`,
            { headers, cache: 'no-store' }
          );
          if (!res.ok) break;
          const data = await res.json();
          collect(data.records || [], 'Skycom AWB');
          offset = data.offset || '';
        } while (offset);
      } catch (err) {
        console.error(`Failed reading ${target.name} AWB assignments:`, err);
      }
    }

    return NextResponse.json({ success: true, awbByBill });
  } catch (error: any) {
    console.error('Skycome bill options error:', error);
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    );
  }
}
