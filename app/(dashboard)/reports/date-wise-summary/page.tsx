"use client";

import React, { useCallback, useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { Download, RefreshCw } from "lucide-react";

// Static review only — not runtime-tested.

type DailyRow = {
  date: string;
  totalOrders: number;
  totalValue: number;
  cancelledOrders: number;
  cancelledValue: number;
  returnedOrders: number;
  returnedValue: number;
  deliveredOrders: number;
  deliveredValue: number;
  dispatchedOrders: number;
  dispatchedValue: number;
  pendingOrders: number;
  pendingValue: number;
};

type ReportSummary = Omit<DailyRow, "date">;

type ReportStats = {
  recordsFetched: number;
  skippedWithoutDate: number;
  skippedOutsideMonth: number;
};

const EMPTY_SUMMARY: ReportSummary = {
  totalOrders: 0,
  totalValue: 0,
  cancelledOrders: 0,
  cancelledValue: 0,
  returnedOrders: 0,
  returnedValue: 0,
  deliveredOrders: 0,
  deliveredValue: 0,
  dispatchedOrders: 0,
  dispatchedValue: 0,
  pendingOrders: 0,
  pendingValue: 0,
};

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function formatAmount(value: number) {
  return Number(value || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatCount(value: number) {
  return Number(value || 0).toLocaleString("en-US");
}

export default function DateWiseOrderSummaryPage() {
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth());
  const [tzOffset, setTzOffset] = useState<string>("4");
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<DailyRow[]>([]);
  const [summary, setSummary] = useState<ReportSummary>(EMPTY_SUMMARY);
  const [stats, setStats] = useState<ReportStats | null>(null);
  const [meta, setMeta] = useState<{
    baseName: string;
    invoiceTable: string;
    timezone: string;
    fields: { date: string; status: string; amount: string | null };
    warning: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchReport = useCallback(async (month: string, offset: string) => {
    setLoading(true);
    setError(null);

    try {
      const response = await fetch(
        `/api/reports/date-wise-summary?month=${encodeURIComponent(
          month,
        )}&tzOffset=${encodeURIComponent(offset)}`,
        { cache: "no-store" },
      );
      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.message || "Failed to load report data");
      }

      setData(result.data || []);
      setSummary(result.summary || EMPTY_SUMMARY);
      setStats(result.stats || null);
      setMeta({
        baseName: result.baseName || "",
        invoiceTable: result.invoiceTable || "",
        timezone: result.timezone || "",
        fields: result.fields || { date: "", status: "", amount: null },
        warning: result.warning || null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setData([]);
      setSummary(EMPTY_SUMMARY);
      setStats(null);
      setMeta(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchReport(selectedMonth, tzOffset);
  }, [selectedMonth, tzOffset, fetchReport]);

  function exportExcel() {
    if (data.length === 0) return;

    const rows = data.map((row) => ({
      Date: row.date,
      "Total Orders": row.totalOrders,
      "Total orders value": Number(row.totalValue.toFixed(2)),
      "Cancelled orders": row.cancelledOrders,
      "Cancelled orders value": Number(row.cancelledValue.toFixed(2)),
      "Returned orders": row.returnedOrders,
      "Returned orders value": Number(row.returnedValue.toFixed(2)),
      "Delivered orders": row.deliveredOrders,
      "Delivered orders value": Number(row.deliveredValue.toFixed(2)),
      "Dispatched orders": row.dispatchedOrders,
      "Dispatched orders value": Number(row.dispatchedValue.toFixed(2)),
      "Pending orders": row.pendingOrders,
      "Pending orders value": Number(row.pendingValue.toFixed(2)),
    }));

    rows.push({
      Date: "GRAND TOTAL",
      "Total Orders": summary.totalOrders,
      "Total orders value": Number(summary.totalValue.toFixed(2)),
      "Cancelled orders": summary.cancelledOrders,
      "Cancelled orders value": Number(summary.cancelledValue.toFixed(2)),
      "Returned orders": summary.returnedOrders,
      "Returned orders value": Number(summary.returnedValue.toFixed(2)),
      "Delivered orders": summary.deliveredOrders,
      "Delivered orders value": Number(summary.deliveredValue.toFixed(2)),
      "Dispatched orders": summary.dispatchedOrders,
      "Dispatched orders value": Number(summary.dispatchedValue.toFixed(2)),
      "Pending orders": summary.pendingOrders,
      "Pending orders value": Number(summary.pendingValue.toFixed(2)),
    });

    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet["!cols"] = [
      { wch: 13 },
      { wch: 13 },
      { wch: 18 },
      { wch: 17 },
      { wch: 22 },
      { wch: 17 },
      { wch: 22 },
      { wch: 17 },
      { wch: 22 },
      { wch: 18 },
      { wch: 23 },
      { wch: 16 },
      { wch: 21 },
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Date-wise Summary");
    XLSX.writeFile(workbook, `Date_Wise_Order_Summary_${selectedMonth}.xlsx`);
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-800">
            Date-wise Order Summary
          </h1>
          {meta && (
            <p className="mt-1 text-xs font-medium text-slate-500">
              {meta.baseName} · {meta.invoiceTable} · Date: {meta.fields.date} ·
              Status: {meta.fields.status} · Value:{" "}
              {meta.fields.amount || "not found"}
              {meta.timezone ? ` · Timezone: ${meta.timezone}` : ""}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label
              htmlFor="date-wise-month"
              className="text-sm font-semibold text-slate-700"
            >
              Month:
            </label>
            <input
              id="date-wise-month"
              type="month"
              value={selectedMonth}
              onChange={(event) => setSelectedMonth(event.target.value)}
              className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="date-wise-timezone"
              className="text-sm font-semibold text-slate-700"
            >
              Timezone:
            </label>
            <select
              id="date-wise-timezone"
              value={tzOffset}
              onChange={(event) => setTzOffset(event.target.value)}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="4">UAE — UTC+4</option>
              <option value="3">Qatar — UTC+3</option>
              <option value="5">Pakistan — UTC+5</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => fetchReport(selectedMonth, tzOffset)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-100 px-3.5 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-200 disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            <span>{loading ? "Loading..." : "Refresh"}</span>
          </button>

          <button
            type="button"
            onClick={exportExcel}
            disabled={loading || data.length === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
          >
            <Download size={16} />
            <span>Export Excel</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Total orders
          </p>
          <p className="mt-1 text-2xl font-black text-slate-800">
            {formatCount(summary.totalOrders)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Total orders value
          </p>
          <p className="mt-1 text-2xl font-black text-emerald-600">
            {formatAmount(summary.totalValue)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Delivered orders
          </p>
          <p className="mt-1 text-2xl font-black text-blue-600">
            {formatCount(summary.deliveredOrders)} /{" "}
            {formatAmount(summary.deliveredValue)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Pending orders
          </p>
          <p className="mt-1 text-2xl font-black text-amber-600">
            {formatCount(summary.pendingOrders)} /{" "}
            {formatAmount(summary.pendingValue)}
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          Error: {error}
        </div>
      )}

      {meta?.warning && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
          {meta.warning}
        </div>
      )}

      {stats && !loading && !error && (
        <div className="text-xs text-slate-500">
          Invoice records scanned: {formatCount(stats.recordsFetched)} · without
          date: {formatCount(stats.skippedWithoutDate)} · outside month:{" "}
          {formatCount(stats.skippedOutsideMonth)}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1500px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase tracking-wider text-slate-600">
                <th className="px-4 py-3.5">Date</th>
                <th className="px-4 py-3.5 text-right">Total Orders</th>
                <th className="px-4 py-3.5 text-right">Total orders value</th>
                <th className="px-4 py-3.5 text-right">Cancelled orders</th>
                <th className="px-4 py-3.5 text-right">
                  Cancelled orders value
                </th>
                <th className="px-4 py-3.5 text-right">Returned orders</th>
                <th className="px-4 py-3.5 text-right">
                  Returned orders value
                </th>
                <th className="px-4 py-3.5 text-right">Delivered orders</th>
                <th className="px-4 py-3.5 text-right">
                  Delivered orders value
                </th>
                <th className="px-4 py-3.5 text-right">Dispatched orders</th>
                <th className="px-4 py-3.5 text-right">
                  Dispatched orders value
                </th>
                <th className="px-4 py-3.5 text-right">Pending orders</th>
                <th className="px-4 py-3.5 text-right">
                  Pending orders value
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td
                    colSpan={13}
                    className="py-10 text-center font-medium text-slate-400"
                  >
                    Loading date-wise report...
                  </td>
                </tr>
              ) : data.length === 0 ? (
                <tr>
                  <td
                    colSpan={13}
                    className="py-10 text-center text-slate-400"
                  >
                    No records found for this month.
                  </td>
                </tr>
              ) : (
                data.map((row) => {
                  const hasActivity = row.totalOrders > 0;

                  return (
                    <tr
                      key={row.date}
                      className={
                        hasActivity
                          ? "bg-white transition-colors hover:bg-emerald-50/40"
                          : "bg-slate-50/40 text-slate-400"
                      }
                    >
                      <td className="px-4 py-3 font-semibold text-slate-800">
                        {row.date}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCount(row.totalOrders)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatAmount(row.totalValue)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCount(row.cancelledOrders)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatAmount(row.cancelledValue)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCount(row.returnedOrders)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatAmount(row.returnedValue)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCount(row.deliveredOrders)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatAmount(row.deliveredValue)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCount(row.dispatchedOrders)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatAmount(row.dispatchedValue)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCount(row.pendingOrders)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatAmount(row.pendingValue)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {data.length > 0 && !loading && (
              <tfoot>
                <tr className="border-t-2 border-slate-300 bg-slate-100 font-black text-slate-900">
                  <td className="px-4 py-3.5">GRAND TOTAL</td>
                  <td className="px-4 py-3.5 text-right">
                    {formatCount(summary.totalOrders)}
                  </td>
                  <td className="px-4 py-3.5 text-right text-emerald-700">
                    {formatAmount(summary.totalValue)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {formatCount(summary.cancelledOrders)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {formatAmount(summary.cancelledValue)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {formatCount(summary.returnedOrders)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {formatAmount(summary.returnedValue)}
                  </td>
                  <td className="px-4 py-3.5 text-right text-blue-700">
                    {formatCount(summary.deliveredOrders)}
                  </td>
                  <td className="px-4 py-3.5 text-right text-blue-700">
                    {formatAmount(summary.deliveredValue)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {formatCount(summary.dispatchedOrders)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {formatAmount(summary.dispatchedValue)}
                  </td>
                  <td className="px-4 py-3.5 text-right text-amber-700">
                    {formatCount(summary.pendingOrders)}
                  </td>
                  <td className="px-4 py-3.5 text-right text-amber-700">
                    {formatAmount(summary.pendingValue)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
