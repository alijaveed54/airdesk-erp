import { NextResponse } from 'next/server';

const SKYCOME_BASE_ID = 'appIJzkEQLOw87bqf';
const SKYCOME_ITEMS_URL = `https://api.airtable.com/v0/${SKYCOME_BASE_ID}/Skycome%20Items`;

const ORDER_BASES = [
  {
    name: 'BS Order Entry',
    baseId: 'app2hjpuQoeEL1Rn2',
    tableName: 'BS Order Entry',
  },
  {
    name: 'FAB Order Entry (Non Stock Doha)',
    baseId: 'appiz6tozkQO2TQXt',
    tableName: 'FAB Order Entry',
  },
];

type EditableItem = {
  itemRecordId?: string;
  supplierName: string;
  supplierBillNo: string;
  totalQuantity: number;
};

function cleanString(value: unknown): string {
  return String(value ?? '').trim();
}

function matchesSupplierAndBill(
  fields: Record<string, any>,
  supplierName: string,
  billNo: string
): boolean {
  const normSup = supplierName.trim().toLowerCase();
  const normBill = billNo.trim().toLowerCase();
  if (!normSup || !normBill) return false;
  const normBillNoZero = normBill.replace(/^0+/, '');

  let supplierMatched = false;
  let billMatched = false;

  const rawBill = fields['bill_no'] ?? fields['Bill_No'] ?? fields['BILL_NO'];
  if (rawBill !== undefined && rawBill !== null) {
    for (const v of Array.isArray(rawBill) ? rawBill : [rawBill]) {
      const strVal = String(v ?? '')
        .trim()
        .toLowerCase();
      const strNoZero = strVal.replace(/^0+/, '');
      if (
        strVal === normBill ||
        (normBillNoZero && strNoZero === normBillNoZero)
      ) {
        billMatched = true;
      }
    }
  }

  for (const [key, rawVal] of Object.entries(fields)) {
    const keyLower = key.toLowerCase();
    for (const v of Array.isArray(rawVal) ? rawVal : [rawVal]) {
      if (v === null || v === undefined) continue;
      const strVal = String(v)
        .trim()
        .toLowerCase();
      if (!strVal) continue;

      if (keyLower.includes('supplier') && !keyLower.includes('bill')) {
        if (strVal === normSup || strVal.includes(normSup)) supplierMatched = true;
      }
      if (!billMatched && keyLower.includes('bill')) {
        const strNoZero = strVal.replace(/^0+/, '');
        if (
          strVal === normBill ||
          (normBillNoZero && strNoZero === normBillNoZero)
        ) {
          billMatched = true;
        }
      }
    }
  }

  return supplierMatched && billMatched;
}

// Keep BS/FAB order rows in sync: new items get the AWB assigned, removed items
// get it cleared only when the row currently points at this same AWB.
async function syncOrderBasesForItemChanges({
  apiKey,
  awbNumber,
  awbStatus,
  addedItems,
  removedItems,
}: {
  apiKey: string;
  awbNumber: string;
  awbStatus: string;
  addedItems: EditableItem[];
  removedItems: EditableItem[];
}): Promise<{ totalUpdated: number; details: string[] }> {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };

  const operations = [
    ...addedItems.map((i) => ({
      supplierName: cleanString(i.supplierName),
      billNo: cleanString(i.supplierBillNo),
      action: 'set' as const,
    })),
    ...removedItems.map((i) => ({
      supplierName: cleanString(i.supplierName),
      billNo: cleanString(i.supplierBillNo),
      action: 'clear' as const,
    })),
  ].filter((op) => op.supplierName && op.billNo);

  if (operations.length === 0) return { totalUpdated: 0, details: [] };

  const billFormulaParts: string[] = [];
  for (const op of operations) {
    const bill = op.billNo.replace(/'/g, "\\'");
    const noZero = bill.replace(/^0+/, '');
    billFormulaParts.push(`TRIM({bill_no}&'')='${bill}'`);
    if (noZero && noZero !== bill) {
      billFormulaParts.push(`TRIM({bill_no}&'')='${noZero}'`);
    }
  }
  const filterFormula =
    billFormulaParts.length === 1
      ? billFormulaParts[0]
      : `OR(${billFormulaParts.join(',')})`;

  let totalUpdated = 0;
  const details: string[] = [];

  for (const target of ORDER_BASES) {
    const encodedTable = encodeURIComponent(target.tableName);
    const listUrl = new URL(
      `https://api.airtable.com/v0/${target.baseId}/${encodedTable}`
    );
    listUrl.searchParams.set('pageSize', '100');
    listUrl.searchParams.set('filterByFormula', filterFormula);

    const matches: { id: string; fields: Record<string, any> }[] = [];
    let offset = '';
    try {
      do {
        if (offset) listUrl.searchParams.set('offset', offset);
        const res = await fetch(listUrl.toString(), { headers, cache: 'no-store' });
        if (!res.ok) {
          console.error(`Error querying ${target.name}:`, await res.text());
          break;
        }
        const data = await res.json();
        for (const rec of data.records || []) {
          matches.push({ id: rec.id, fields: rec.fields || {} });
        }
        offset = data.offset || '';
      } while (offset);
    } catch (err) {
      console.error(`Failed querying ${target.name}:`, err);
    }

    if (matches.length === 0) {
      details.push(`${target.name}: 0 rows matched`);
      continue;
    }

    const recordsPayload: { id: string; fields: Record<string, any> }[] = [];
    for (const rec of matches) {
      for (const op of operations) {
        if (!matchesSupplierAndBill(rec.fields, op.supplierName, op.billNo)) {
          continue;
        }
        if (op.action === 'set') {
          recordsPayload.push({
            id: rec.id,
            fields: {
              'Skycom AWB': awbNumber,
              'Skycom AWB Status': awbStatus || 'Dispatched',
            },
          });
        } else if (cleanString(rec.fields['Skycom AWB']) === awbNumber) {
          recordsPayload.push({
            id: rec.id,
            fields: {
              'Skycom AWB': null,
              'Skycom AWB Status': null,
            },
          });
        }
        break;
      }
    }

    let baseUpdated = 0;
    for (let i = 0; i < recordsPayload.length; i += 10) {
      const chunk = recordsPayload.slice(i, i + 10);
      try {
        const res = await fetch(
          `https://api.airtable.com/v0/${target.baseId}/${encodedTable}`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ records: chunk }),
          }
        );
        if (res.ok) {
          baseUpdated += chunk.length;
        } else {
          console.error(`Patch error in ${target.name}:`, await res.text());
        }
      } catch (err) {
        console.error(`Patch error in ${target.name}:`, err);
      }
    }

    totalUpdated += baseUpdated;
    details.push(`${target.name}: ${baseUpdated} rows updated`);
  }

  return { totalUpdated, details };
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json();
    const {
      awbRecordId,
      awbNumber,
      awbStatus,
      updatedItems,
      removedItems,
      addedItems,
    } = body as {
      awbRecordId?: string;
      awbNumber?: string;
      awbStatus?: string;
      updatedItems?: EditableItem[];
      removedItems?: EditableItem[];
      addedItems?: EditableItem[];
    };

    if (!awbRecordId || !awbNumber) {
      return NextResponse.json(
        { success: false, error: 'awbRecordId and awbNumber are required' },
        { status: 400 }
      );
    }

    const apiKey =
      process.env.AUTH_AIRTABLE_TOKEN || process.env.AIRTABLE_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: 'Airtable token missing' },
        { status: 500 }
      );
    }

    const cleanAwbNumber = cleanString(awbNumber);
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    };

    const updates = Array.isArray(updatedItems) ? updatedItems : [];
    const removals = Array.isArray(removedItems) ? removedItems : [];
    const additions = Array.isArray(addedItems) ? addedItems : [];

    let updatedCount = 0;
    let deletedCount = 0;
    let createdCount = 0;

    // 1) Quantity / name / bill number changes on existing Skycome Items rows.
    const updateRecords = updates.filter((i) => cleanString(i.itemRecordId));
    for (let i = 0; i < updateRecords.length; i += 10) {
      const chunk = updateRecords.slice(i, i + 10);
      const res = await fetch(SKYCOME_ITEMS_URL, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          records: chunk.map((item) => ({
            id: item.itemRecordId,
            fields: {
              'Supplier Name': cleanString(item.supplierName),
              'Supplier Bill No.': cleanString(item.supplierBillNo),
              'Dispatch Quantity': Number(item.totalQuantity) || 0,
            },
          })),
        }),
      });
      if (!res.ok) {
        throw new Error(`Failed to update items: ${(await res.text()).slice(0, 300)}`);
      }
      updatedCount += chunk.length;
    }

    // 2) Remove items from the AWB (delete the child records).
    const deleteIds = removals
      .map((i) => cleanString(i.itemRecordId))
      .filter(Boolean);
    for (let i = 0; i < deleteIds.length; i += 10) {
      const chunk = deleteIds.slice(i, i + 10);
      const url = new URL(SKYCOME_ITEMS_URL);
      for (const id of chunk) url.searchParams.append('records[]', id);
      const res = await fetch(url.toString(), { method: 'DELETE', headers });
      if (!res.ok) {
        throw new Error(`Failed to remove items: ${(await res.text()).slice(0, 300)}`);
      }
      deletedCount += chunk.length;
    }

    // 3) Add new items, linked back to this AWB record.
    const createRecords = additions.filter(
      (i) => cleanString(i.supplierName) && cleanString(i.supplierBillNo)
    );
    for (let i = 0; i < createRecords.length; i += 10) {
      const chunk = createRecords.slice(i, i + 10);
      const res = await fetch(SKYCOME_ITEMS_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          records: chunk.map((item) => ({
            fields: {
              'Supplier Name': cleanString(item.supplierName),
              'AWB Number': [awbRecordId],
              'Supplier Bill No.': cleanString(item.supplierBillNo),
              'Dispatch Quantity': Number(item.totalQuantity) || 0,
            },
          })),
        }),
      });
      if (!res.ok) {
        throw new Error(`Failed to add items: ${(await res.text()).slice(0, 300)}`);
      }
      createdCount += chunk.length;
    }

    // 4) Keep the order bases' Skycom AWB assignment aligned with the item list.
    const sync = await syncOrderBasesForItemChanges({
      apiKey,
      awbNumber: cleanAwbNumber,
      awbStatus: String(awbStatus || 'Dispatched'),
      addedItems: createRecords,
      removedItems: removals,
    });

    return NextResponse.json({
      success: true,
      updatedItems: updatedCount,
      removedItems: deletedCount,
      addedItems: createdCount,
      syncedOrderRows: sync.totalUpdated,
      syncDetails: sync.details,
      message: `AWB ${cleanAwbNumber} items saved: ${updatedCount} updated, ${createdCount} added, ${deletedCount} removed. Synced ${sync.totalUpdated} order rows.`,
    });
  } catch (error: any) {
    console.error('Skycome Report Items PATCH Error:', error);
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    );
  }
}
