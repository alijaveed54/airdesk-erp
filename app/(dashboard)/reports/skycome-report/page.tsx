'use client';

import { useEffect, useState, Fragment } from 'react';

type ItemDetail = {
  itemRecordId?: string;
  supplierName: string;
  supplierBillNo: string;
  totalQuantity: number;
};

type DraftItem = {
  key: string;
  itemRecordId?: string;
  supplierName: string;
  supplierBillNo: string;
  totalQuantity: string;
};

type GroupedAwbRow = {
  id: string;
  awbRecordId: string;
  dispatchDate: string;
  awbNumber: string;
  awbImageUrl: string;
  receivedInUae: string;
  awbStatus: string;
  items: ItemDetail[];
};

async function readJson(res: Response): Promise<any> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (res.status === 401) {
      throw new Error('Session expired. Please log in again.');
    }
    throw new Error(`Request failed (${res.status || 'unknown'}): expected JSON response`);
  }
  return res.json();
}

function groupFlatRecords(records: any[]): GroupedAwbRow[] {
  const map: Record<string, GroupedAwbRow> = {};

  for (const rec of records || []) {
    if (!map[rec.awbNumber]) {
      map[rec.awbNumber] = {
        id: rec.id,
        awbRecordId: rec.awbRecordId || rec.id.split('-')[0],
        dispatchDate: rec.dispatchDate,
        awbNumber: rec.awbNumber,
        awbImageUrl: rec.awbImageUrl,
        receivedInUae: rec.receivedInUae,
        awbStatus: rec.awbStatus,
        items: [],
      };
    }
    if (rec.supplierName && rec.supplierName !== '-') {
      map[rec.awbNumber].items.push({
        itemRecordId: rec.itemRecordId,
        supplierName: rec.supplierName,
        supplierBillNo: rec.supplierBillNo,
        totalQuantity: rec.totalQuantity,
      });
    }
  }

  return Object.values(map);
}

export default function SkycomeDispatchReportPage() {
  const [groupedRows, setGroupedRows] = useState<GroupedAwbRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingUnreceived, setSyncingUnreceived] = useState(false);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [expandedAwb, setExpandedAwb] = useState<string | null>(null);

  const [editingRow, setEditingRow] = useState<GroupedAwbRow | null>(null);
  const [editReceivedInUae, setEditReceivedInUae] = useState<'Yes' | 'No'>('No');
  const [editAwbStatus, setEditAwbStatus] = useState<string>('Dispatched');
  const [savingEdit, setSavingEdit] = useState(false);

  // Second editor: add/remove items and change dispatched quantities.
  const [editingItemsRow, setEditingItemsRow] = useState<GroupedAwbRow | null>(
    null
  );
  const [itemsDraft, setItemsDraft] = useState<DraftItem[]>([]);
  const [savingItems, setSavingItems] = useState(false);

  // Dropdown data for the item editor (same source as the Skycome entry page).
  const [billSuppliers, setBillSuppliers] = useState<string[]>([]);
  const [billsBySupplier, setBillsBySupplier] = useState<Record<string, string[]>>({});
  const [awbByBill, setAwbByBill] = useState<Record<string, { awbNumber: string; source: string }>>({});
  const [loadingOptions, setLoadingOptions] = useState(false);

  async function loadBillOptions() {
    setLoadingOptions(true);
    try {
      const [billsRes, awbRes] = await Promise.all([
        fetch('/api/reports/supplier-bill-dispatch', { cache: 'no-store' }).then((r) => readJson(r)),
        fetch('/api/reports/skycome-report/bill-options', { cache: 'no-store' }).then((r) => readJson(r)),
      ]);
      const supSet = new Set<string>();
      const map: Record<string, Set<string>> = {};

      if (Array.isArray(billsRes?.suppliers)) {
        billsRes.suppliers.forEach((s: any) => {
          const v = typeof s === 'string' ? s : s?.name || s?.supplier || s?.value || '';
          if (v) supSet.add(String(v).trim());
        });
      }
      if (billsRes?.supplierBills && typeof billsRes.supplierBills === 'object') {
        Object.entries(billsRes.supplierBills).forEach(([sup, bills]: [string, any]) => {
          supSet.add(sup);
          if (!map[sup]) map[sup] = new Set();
          (Array.isArray(bills) ? bills : []).forEach((b: any) => {
            const v = typeof b === 'string' ? b : b?.billNo || b?.billNumber || b?.value || '';
            if (v) map[sup].add(String(v).trim());
          });
        });
      }
      const finalMap: Record<string, string[]> = {};
      Object.keys(map).forEach((k) => {
        finalMap[k] = Array.from(map[k]).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      });

      setBillSuppliers(Array.from(supSet).sort());
      setBillsBySupplier(finalMap);
      if (awbRes?.success && awbRes?.awbByBill) setAwbByBill(awbRes.awbByBill);
    } catch (err) {
      console.error('Failed to load bill options:', err);
    } finally {
      setLoadingOptions(false);
    }
  }

  async function fetchBillsForSupplier(supplierName: string) {
    if (!supplierName || billsBySupplier[supplierName]?.length) return;
    try {
      const res = await fetch(
        `/api/reports/supplier-bill-dispatch?supplier=${encodeURIComponent(supplierName)}`,
        { cache: 'no-store' }
      );
      const data = await readJson(res);
      const bills = Array.isArray(data?.bills) ? data.bills : [];
      const values = bills
        .map((b: any) => (typeof b === 'string' ? b : b?.billNo || b?.billNumber || b?.value || ''))
        .map((v: any) => String(v).trim())
        .filter(Boolean)
        .sort((a: string, b: string) => b.localeCompare(a, undefined, { numeric: true }));
      if (values.length) {
        setBillsBySupplier((prev) => ({ ...prev, [supplierName]: values }));
      }
    } catch (err) {
      console.error('Failed to load bills for supplier:', err);
    }
  }

  function attachedAwbFor(supplierName: string, billNo: string): string {
    const key = `${String(supplierName || '').trim().toLowerCase()}___${String(billNo || '').trim().toLowerCase()}`;
    return awbByBill[key]?.awbNumber || '';
  }

  async function loadReport() {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/reports/skycome-report', {
        cache: 'no-store',
      });
      const data = await readJson(res);
      if (data.success) {
        setGroupedRows(groupFlatRecords(data.records || []));
      } else {
        setError(data.error || 'Failed to load report');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadReport();
    loadBillOptions();
  }, []);

  async function handleSyncUnreceivedStatus() {
    setSyncingUnreceived(true);
    setError('');
    setSuccessMsg('');
    try {
      const res = await fetch('/api/reports/skycome-report', {
        method: 'POST',
      });
      const data = await readJson(res);
      if (data.success) {
        if (Array.isArray(data.records)) {
          setGroupedRows(groupFlatRecords(data.records));
        } else {
          await loadReport();
        }
        setSuccessMsg(
          data.message || 'Unreceived AWB statuses synced from Skycome!'
        );
      } else {
        setError(data.error || 'Failed to sync unreceived AWB statuses');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to sync unreceived AWB statuses');
    } finally {
      setSyncingUnreceived(false);
    }
  }

  const toggleExpand = (awbNumber: string) => {
    setExpandedAwb(expandedAwb === awbNumber ? null : awbNumber);
  };

  const openEditModal = (row: GroupedAwbRow, e: React.MouseEvent) => {
    e.stopPropagation();
    const currentRec = row.receivedInUae === 'Yes' ? 'Yes' : 'No';
    setEditingRow(row);
    setEditReceivedInUae(currentRec);
    setEditAwbStatus(
      currentRec === 'Yes' ? 'Delivered in UAE' : row.awbStatus || 'Dispatched'
    );
  };

  const handleReceivedChange = (val: 'Yes' | 'No') => {
    setEditReceivedInUae(val);
    if (val === 'Yes') {
      setEditAwbStatus('Delivered in UAE');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRow) return;

    setSavingEdit(true);
    setError('');
    setSuccessMsg('');

    try {
      const finalStatus =
        editReceivedInUae === 'Yes'
          ? 'Delivered in UAE'
          : editAwbStatus.trim() || 'Dispatched';

      const res = await fetch('/api/reports/skycome-report', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          awbRecordId: editingRow.awbRecordId,
          awbNumber: editingRow.awbNumber,
          receivedInUae: editReceivedInUae,
          awbStatus: finalStatus,
          items: editingRow.items,
        }),
      });

      const data = await readJson(res);
      if (data.success) {
        setSuccessMsg(data.message || 'AWB updated and synced across all bases!');
        setGroupedRows((prev) =>
          prev.map((r) =>
            r.awbNumber === editingRow.awbNumber
              ? {
                  ...r,
                  receivedInUae: data.receivedInUae,
                  awbStatus: data.awbStatus,
                }
              : r
          )
        );
        setEditingRow(null);
      } else {
        setError(data.error || 'Failed to update AWB');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to update AWB');
    } finally {
      setSavingEdit(false);
    }
  };

  const openItemsModal = (row: GroupedAwbRow, e: React.MouseEvent) => {
    e.stopPropagation();
    setError('');
    setSuccessMsg('');
    setEditingItemsRow(row);
    setItemsDraft(
      row.items.map((item, idx) => ({
        key: item.itemRecordId || `existing-${idx}`,
        itemRecordId: item.itemRecordId,
        supplierName: item.supplierName,
        supplierBillNo: item.supplierBillNo,
        totalQuantity: String(item.totalQuantity ?? 0),
      }))
    );
  };

  const updateDraftItem = (key: string, field: keyof DraftItem, value: string) => {
    setItemsDraft((prev) =>
      prev.map((item) => (item.key === key ? { ...item, [field]: value } : item))
    );
  };

  const addDraftItem = () => {
    setItemsDraft((prev) => [
      ...prev,
      {
        key: `new-${Date.now()}-${prev.length}`,
        supplierName: '',
        supplierBillNo: '',
        totalQuantity: '0',
      },
    ]);
  };

  const removeDraftItem = (key: string) => {
    setItemsDraft((prev) => prev.filter((item) => item.key !== key));
  };

  const handleSaveItems = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItemsRow) return;

    const original = editingItemsRow.items;
    const originalById = new Map(
      original
        .filter((i) => i.itemRecordId)
        .map((i) => [i.itemRecordId as string, i])
    );
    const draftIds = new Set(
      itemsDraft.map((i) => i.itemRecordId).filter(Boolean) as string[]
    );

    const updatedItems = itemsDraft
      .filter((i) => i.itemRecordId && originalById.has(i.itemRecordId))
      .filter((i) => {
        const before = originalById.get(i.itemRecordId as string)!;
        return (
          before.supplierName !== i.supplierName.trim() ||
          before.supplierBillNo !== i.supplierBillNo.trim() ||
          Number(before.totalQuantity) !== Number(i.totalQuantity)
        );
      })
      .map((i) => ({
        itemRecordId: i.itemRecordId,
        supplierName: i.supplierName.trim(),
        supplierBillNo: i.supplierBillNo.trim(),
        totalQuantity: Number(i.totalQuantity) || 0,
      }));

    const removedItems = original
      .filter((i) => i.itemRecordId && !draftIds.has(i.itemRecordId as string))
      .map((i) => ({
        itemRecordId: i.itemRecordId,
        supplierName: i.supplierName,
        supplierBillNo: i.supplierBillNo,
        totalQuantity: i.totalQuantity,
      }));

    const addedItems = itemsDraft
      .filter((i) => !i.itemRecordId)
      .map((i) => ({
        supplierName: i.supplierName.trim(),
        supplierBillNo: i.supplierBillNo.trim(),
        totalQuantity: Number(i.totalQuantity) || 0,
      }))
      .filter((i) => i.supplierName && i.supplierBillNo);

    if (addedItems.length === 0 && itemsDraft.some((i) => !i.itemRecordId)) {
      setError('Every new item needs a Supplier Name and Supplier Bill No.');
      return;
    }

    setSavingItems(true);
    setError('');
    setSuccessMsg('');
    try {
      const res = await fetch('/api/reports/skycome-report/items', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          awbRecordId: editingItemsRow.awbRecordId,
          awbNumber: editingItemsRow.awbNumber,
          awbStatus: editingItemsRow.awbStatus,
          updatedItems,
          removedItems,
          addedItems,
        }),
      });
      const data = await readJson(res);
      if (!data.success) {
        setError(data.error || 'Failed to save items');
        return;
      }
      await loadReport();
      setSuccessMsg(data.message || 'AWB items saved!');
      setEditingItemsRow(null);
    } catch (err: any) {
      setError(err.message || 'Failed to save items');
    } finally {
      setSavingItems(false);
    }
  };

  const filteredRows = groupedRows.filter((r) => {
    const q = search.toLowerCase();
    const matchAwb = r.awbNumber.toLowerCase().includes(q);
    const matchDate = r.dispatchDate.toLowerCase().includes(q);
    const matchSupplier = r.items.some(
      (item) =>
        item.supplierName.toLowerCase().includes(q) ||
        item.supplierBillNo.toLowerCase().includes(q)
    );
    return matchAwb || matchDate || matchSupplier;
  });

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900">
            Skycome Dispatch Report
          </h1>
          <p className="text-sm text-slate-500">
            Date-wise sorted (Newest on top) - Click AWB to expand. Use Edit Status for delivery info, Edit Items to add/remove items or change quantities.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto">
          <button
            type="button"
            onClick={handleSyncUnreceivedStatus}
            disabled={syncingUnreceived || loading}
            className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50 transition shadow-sm whitespace-nowrap"
          >
            {syncingUnreceived ? 'Syncing Status...' : 'Sync Unreceived Status'}
          </button>

          <input
            type="text"
            placeholder="Search AWB, Supplier, Bill No..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="border border-slate-300 rounded-xl px-4 py-2 text-sm w-full sm:w-72 focus:ring-2 focus:ring-blue-500 outline-none bg-white shadow-sm"
          />
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 text-red-700 font-semibold text-sm">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="p-4 rounded-2xl bg-emerald-50 text-emerald-700 font-semibold text-sm border border-emerald-200">
          {successMsg}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-3xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-600 uppercase tracking-wider">
                <th className="p-4">Dispatch Date</th>
                <th className="p-4">AWB Number</th>
                <th className="p-4">AWB Image</th>
                <th className="p-4">Suppliers Summary</th>
                <th className="p-4 text-center">Total Qty</th>
                <th className="p-4 text-center">Received in UAE</th>
                <th className="p-4">AWB Status</th>
                <th className="p-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm text-slate-700">
              {loading ? (
                <tr>
                  <td
                    colSpan={8}
                    className="p-8 text-center text-slate-400 font-medium"
                  >
                    Loading report data...
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="p-8 text-center text-slate-400 font-medium"
                  >
                    No records found.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isExpanded = expandedAwb === row.awbNumber;
                  const totalAwbQty = row.items.reduce(
                    (sum, item) => sum + (Number(item.totalQuantity) || 0),
                    0
                  );

                  return (
                    <Fragment key={row.id}>
                      <tr
                        onClick={() => toggleExpand(row.awbNumber)}
                        className="hover:bg-slate-50/80 transition-colors cursor-pointer select-none"
                      >
                        <td className="p-4 font-medium text-slate-900">
                          {row.dispatchDate}
                        </td>
                        <td className="p-4 font-bold text-blue-600 flex items-center gap-2">
                          <span>{row.awbNumber}</span>
                          <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-semibold">
                            {row.items.length} Suppliers
                          </span>
                        </td>
                        <td className="p-4" onClick={(e) => e.stopPropagation()}>
                          {row.awbImageUrl ? (
                            <a
                              href={row.awbImageUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <img
                                src={row.awbImageUrl}
                                alt="AWB Slip"
                                className="w-10 h-10 object-cover rounded-lg border border-slate-200 hover:scale-105 transition-transform"
                              />
                            </a>
                          ) : (
                            <span className="text-xs text-slate-400">
                              No Image
                            </span>
                          )}
                        </td>
                        <td className="p-4 font-medium text-slate-800">
                          {row.items.map((i) => i.supplierName).join(', ')}
                        </td>
                        <td className="p-4 text-center font-bold text-slate-900">
                          {totalAwbQty}
                        </td>
                        <td className="p-4 text-center">
                          <span
                            className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                              row.receivedInUae === 'Yes'
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-amber-100 text-amber-700'
                            }`}
                          >
                            {row.receivedInUae}
                          </span>
                        </td>
                        <td className="p-4">
                          <span
                            className={`px-2.5 py-1 rounded-full text-xs font-bold border ${
                              row.awbStatus === 'Delivered in UAE'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-blue-50 text-blue-700 border-blue-200'
                            }`}
                          >
                            {row.awbStatus}
                          </span>
                        </td>
                        <td
                          className="p-4 text-center"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex flex-col items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => openEditModal(row, e)}
                              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-bold hover:bg-slate-900 shadow-sm transition-colors whitespace-nowrap"
                            >
                              <svg className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor">
                                <path d="M13.586 3.586a2 2 0 0 1 2.828 2.828l-7.5 7.5-3.5.672.672-3.5 7.5-7.5z" />
                              </svg>
                              Edit Status
                            </button>
                            <button
                              type="button"
                              onClick={(e) => openItemsModal(row, e)}
                              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-white text-[11px] font-bold hover:bg-amber-600 shadow-sm transition-colors whitespace-nowrap"
                            >
                              <svg className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor">
                                <path d="M3 4h6v6H3V4zm8 0h6v6h-6V4zM3 12h6v4H3v-4zm8 0h6v4h-6v-4z" />
                              </svg>
                              Edit Items
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleExpand(row.awbNumber)}
                              className="p-1 text-slate-400 hover:text-slate-700 font-bold leading-none"
                            >
                              {isExpanded ? '▲' : '▼'}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/60">
                          <td colSpan={8} className="p-4 px-8">
                            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
                              <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">
                                Items included in AWB: {row.awbNumber}
                              </h4>
                              <table className="w-full text-xs text-left border-collapse">
                                <thead>
                                  <tr className="border-b border-slate-100 text-slate-500 font-bold">
                                    <th className="pb-2">Supplier Name</th>
                                    <th className="pb-2">Supplier Bill No.</th>
                                    <th className="pb-2 text-right">
                                      Total Quantity
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-50">
                                  {row.items.map((item, idx) => (
                                    <tr key={idx} className="hover:bg-slate-50">
                                      <td className="py-2.5 font-bold text-slate-800">
                                        {item.supplierName}
                                      </td>
                                      <td className="py-2.5 font-medium text-slate-600">
                                        {item.supplierBillNo}
                                      </td>
                                      <td className="py-2.5 text-right font-black text-slate-900">
                                        {item.totalQuantity}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editingRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-200 max-w-md w-full p-6 space-y-5">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-black text-slate-900">
                  Edit AWB: {editingRow.awbNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Suppliers:{' '}
                  {editingRow.items
                    .map((i) => `${i.supplierName} (${i.supplierBillNo})`)
                    .join(', ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="text-slate-400 hover:text-slate-700 font-bold text-lg"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1.5">
                  Received in UAE
                </label>
                <select
                  value={editReceivedInUae}
                  onChange={(e) =>
                    handleReceivedChange(e.target.value as 'Yes' | 'No')
                  }
                  className="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-semibold bg-white focus:ring-2 focus:ring-blue-500 outline-none"
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes (Receive All Items in UAE)</option>
                </select>
                {editReceivedInUae === 'Yes' && (
                  <p className="text-xs text-emerald-600 font-medium mt-1">
                    ✓ Status will automatically be set to &quot;Delivered in UAE&quot;
                    and all linked supplier bill items will be marked Received in
                    UAE.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1.5">
                  AWB Status (Syncs to Skycom AWB Status)
                </label>
                <input
                  type="text"
                  value={
                    editReceivedInUae === 'Yes'
                      ? 'Delivered in UAE'
                      : editAwbStatus
                  }
                  disabled={editReceivedInUae === 'Yes'}
                  onChange={(e) => setEditAwbStatus(e.target.value)}
                  placeholder="Enter AWB status..."
                  className="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-semibold bg-white focus:ring-2 focus:ring-blue-500 outline-none disabled:bg-slate-100 disabled:text-slate-500"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingRow(null)}
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingEdit ? 'Updating All Bases...' : 'Save & Sync'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingItemsRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-start gap-4 border-b border-slate-100 px-6 py-5">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600">
                  <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path d="M3 4h6v6H3V4zm8 0h6v6h-6V4zM3 12h6v4H3v-4zm8 0h6v4h-6v-4z" />
                  </svg>
                </span>
                <div>
                  <h3 className="text-lg font-black text-slate-900">
                    Edit Items: {editingItemsRow.awbNumber}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select supplier &amp; bill from the list, change quantities, or remove items. Attached AWBs are shown below each bill.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingItemsRow(null)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22z" />
                </svg>
              </button>
            </div>

            <form onSubmit={handleSaveItems} className="px-6 py-5 space-y-3">
              {itemsDraft.length === 0 && (
                <p className="rounded-xl bg-slate-50 py-8 text-center text-sm text-slate-400 font-medium">
                  No items in this AWB yet. Click &quot;Add Item&quot; below.
                </p>
              )}

              {itemsDraft.map((item, idx) => {
                const selectedBills = item.supplierName && billsBySupplier[item.supplierName]?.length
                  ? billsBySupplier[item.supplierName]
                  : [];
                const attachedAwb = attachedAwbFor(item.supplierName, item.supplierBillNo);
                return (
                  <div
                    key={item.key}
                    className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                  >
                    <div className="md:col-span-4">
                      <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        Supplier Name
                      </label>
                      <select
                        value={item.supplierName}
                        onChange={(e) => {
                          const value = e.target.value;
                          updateDraftItem(item.key, 'supplierName', value);
                          updateDraftItem(item.key, 'supplierBillNo', '');
                          if (value) fetchBillsForSupplier(value);
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-amber-400 outline-none"
                      >
                        <option value="">
                          {loadingOptions ? 'Loading suppliers...' : 'Select Supplier'}
                        </option>
                        {item.supplierName && !billSuppliers.includes(item.supplierName) && (
                          <option value={item.supplierName}>{item.supplierName}</option>
                        )}
                        {billSuppliers.map((sup) => (
                          <option key={sup} value={sup}>{sup}</option>
                        ))}
                      </select>
                    </div>

                    <div className="md:col-span-4">
                      <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        Supplier Bill No.
                      </label>
                      <select
                        value={item.supplierBillNo}
                        onChange={(e) => updateDraftItem(item.key, 'supplierBillNo', e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-amber-400 outline-none"
                      >
                        <option value="">{loadingOptions ? 'Loading bills...' : 'Select Bill No.'}</option>
                        {item.supplierBillNo && !selectedBills.includes(item.supplierBillNo) && (
                          <option value={item.supplierBillNo}>{item.supplierBillNo}</option>
                        )}
                        {selectedBills.map((bill) => (
                          <option key={bill} value={bill}>{bill}</option>
                        ))}
                      </select>
                      {attachedAwb && (
                        <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                          AWB attached: {attachedAwb}
                        </span>
                      )}
                    </div>

                    <div className="md:col-span-2">
                      <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        Qty
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={item.totalQuantity}
                        onChange={(e) => updateDraftItem(item.key, 'totalQuantity', e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-black text-right text-slate-900 focus:ring-2 focus:ring-amber-400 outline-none"
                      />
                    </div>

                    <div className="md:col-span-2 md:pt-6 flex justify-end">
                      <button
                        type="button"
                        onClick={() => removeDraftItem(item.key)}
                        title="Remove item from this AWB"
                        aria-label={`Remove item ${idx + 1}`}
                        className="rounded-lg border border-red-200 bg-white p-2 text-red-500 hover:bg-red-50 hover:text-red-700"
                      >
                        <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                          <path d="M8.5 2.5h3a1 1 0 0 1 1 1V4h3a1 1 0 1 1 0 2h-.7l-.8 10.1A2 2 0 0 1 12 18H8a2 2 0 0 1-2-1.9L5.2 6H4.5a1 1 0 1 1 0-2h3v-.5a1 1 0 0 1 1-1zm.5 5v7m2.5-7v7" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
                        </svg>
                      </button>
                    </div>
                  </div>
                );
              })}

              <button
                type="button"
                onClick={addDraftItem}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-amber-300 bg-amber-50/40 py-2.5 text-xs font-bold text-amber-700 hover:bg-amber-50"
              >
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M10 4a1 1 0 0 1 1 1v4h4a1 1 0 1 1 0 2h-4v4a1 1 0 1 1-2 0v-4H5a1 1 0 1 1 0-2h4V5a1 1 0 0 1 1-1z" />
                </svg>
                Add Item
              </button>

              <div className="flex flex-wrap justify-between items-center gap-3 border-t border-slate-100 pt-4">
                <span className="inline-flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">
                  Total Qty
                  <strong className="text-base font-black text-slate-900">
                    {itemsDraft.reduce((sum, i) => sum + (Number(i.totalQuantity) || 0), 0)}
                  </strong>
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingItemsRow(null)}
                    disabled={savingItems}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingItems}
                    className="rounded-xl bg-amber-500 px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-amber-600 disabled:opacity-50"
                  >
                    {savingItems ? 'Saving...' : 'Save Items'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}