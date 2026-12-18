"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type ManifestRecord = {
  id: string;
  date: string;
  totalOrders: number;
  attachments: Array<{ url: string; name: string; thumb: string }>;
};

type ReportData = {
  records: ManifestRecord[];
  offset: string;
  totalOrdersSum: number;
  matchedRecords: number;
};

function todayIso() {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60_000)
    .toISOString()
    .slice(0, 10);
}

export default function ManifestPage() {
  // Entry form state
  const [entryDate, setEntryDate] = useState(todayIso);
  const [totalOrders, setTotalOrders] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [entryMessage, setEntryMessage] = useState("");
  const [entryError, setEntryError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Report state (kept in component state so filters/pagination survive)
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [records, setRecords] = useState<ManifestRecord[]>([]);
  const [offsets, setOffsets] = useState<string[]>([""]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextOffset, setNextOffset] = useState("");
  const [totalOrdersSum, setTotalOrdersSum] = useState(0);
  const [matchedRecords, setMatchedRecords] = useState(0);
  const [loading, setLoading] = useState(true);
  const [reportError, setReportError] = useState("");

  const loadReport = useCallback(
    async (targetOffset: string) => {
      setLoading(true);
      setReportError("");

      try {
        const params = new URLSearchParams();
        params.set("pageSize", "50");
        if (from) params.set("from", from);
        if (to) params.set("to", to);
        if (targetOffset) params.set("offset", targetOffset);

        const response = await fetch(`/api/manifest?${params.toString()}`, {
          cache: "no-store",
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(data.message || "Unable to load Manifest report");
        }

        setRecords(data.records || []);
        setNextOffset(String(data.offset || ""));
        setTotalOrdersSum(Number(data.totalOrdersSum || 0));
        setMatchedRecords(Number(data.matchedRecords || 0));
      } catch (error) {
        setReportError(
          error instanceof Error ? error.message : "Unable to load report",
        );
      } finally {
        setLoading(false);
      }
    },
    [from, to],
  );

  // Reset pagination whenever filters change, then reload first page.
  useEffect(() => {
    setOffsets([""]);
    setPageIndex(0);
    void loadReport("");
  }, [from, to, loadReport]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setEntryMessage("");
    setEntryError("");

    try {
      let attachmentUrls: string[] = [];

      if (files.length > 0) {
        const uploadData = new FormData();
        files.forEach((file) => uploadData.append("files", file));

        const uploadResponse = await fetch("/api/manifest/upload", {
          method: "POST",
          body: uploadData,
        });
        const uploadResult = await uploadResponse.json();

        if (!uploadResponse.ok || !uploadResult.success) {
          throw new Error(
            uploadResult.message || "Unable to upload manifest files",
          );
        }

        attachmentUrls = (uploadResult.urls || []).map(String);
      }

      const response = await fetch("/api/manifest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: entryDate,
          totalOrders: Number(totalOrders || 0),
          attachmentUrls,
        }),
      });

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.message || "Unable to save Manifest entry");
      }

      setEntryMessage("Entry saved successfully.");
      setTotalOrders("");
      setFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";

      // Refresh only the report data, no full page reload.
      setOffsets([""]);
      setPageIndex(0);
      await loadReport("");
    } catch (error) {
      setEntryError(
        error instanceof Error ? error.message : "Unable to save entry",
      );
    } finally {
      setSaving(false);
    }
  }

  function goToPage(index: number, targetOffset: string) {
    setPageIndex(index);
    setOffsets((current) => {
      const next = [...current];
      next[index] = targetOffset;
      return next;
    });
    void loadReport(targetOffset);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-black text-slate-900">Manifest</h1>
        <p className="mt-1 text-sm text-slate-500">
          Daily manifest entries and report (Airtable: Table 1)
        </p>
      </div>

      {/* Entry form */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <h2 className="mb-4 text-lg font-black text-slate-900">New Entry</h2>

        <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-slate-600">
              Date
            </span>
            <input
              type="date"
              required
              value={entryDate}
              onChange={(event) => setEntryDate(event.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-900 outline-none focus:border-emerald-500"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-bold text-slate-600">
              Total Orders
            </span>
            <input
              type="number"
              required
              min="0"
              step="1"
              value={totalOrders}
              onChange={(event) => setTotalOrders(event.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-900 outline-none focus:border-emerald-500"
            />
          </label>

          <div>
            <span className="mb-1 block text-xs font-bold text-slate-600">
              Menifist files (images / PDF)
            </span>
            <input
              ref={fileInputRef}
              id="manifest-files"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
              onChange={(event) =>
                setFiles(Array.from(event.target.files || []))
              }
              className="hidden"
            />
            <label
              htmlFor="manifest-files"
              className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-600 bg-emerald-50 px-4 py-2.5 text-sm font-black text-emerald-700 shadow-sm transition hover:bg-emerald-100"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path d="M12 16V4m0 0L8 8m4-4 4 4" />
                <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
              </svg>
              Choose Files
            </label>
            {files.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {files.map((file, index) => (
                  <span
                    key={`${file.name}-${index}`}
                    className="max-w-full truncate rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-600"
                    title={file.name}
                  >
                    {file.name}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="sm:col-span-3 flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Entry"}
            </button>
            {entryMessage && (
              <span className="text-sm font-bold text-emerald-700">
                {entryMessage}
              </span>
            )}
            {entryError && (
              <span className="text-sm font-bold text-rose-600">
                {entryError}
              </span>
            )}
          </div>
        </form>
      </section>

      {/* Report */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-slate-900">Report</h2>
            <p className="text-xs text-slate-500">
              Total Orders sum across all matching records:{" "}
              <span className="font-black text-emerald-700">
                {totalOrdersSum.toLocaleString()}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-600">
                From
              </span>
              <input
                type="date"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold outline-none focus:border-emerald-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-600">
                To
              </span>
              <input
                type="date"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold outline-none focus:border-emerald-500"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setFrom("");
                setTo("");
              }}
              className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </div>

        {reportError && (
          <p className="mt-4 rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-600">
            {reportError}
          </p>
        )}

        <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead className="bg-slate-100 text-slate-900">
                <tr>
                  <th className="px-4 py-3 text-left">Date</th>
                  <th className="px-4 py-3 text-left">Menifist</th>
                  <th className="px-4 py-3 text-right">Total Orders</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {records.map((record) => (
                  <tr key={record.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-bold text-slate-800">
                      {record.date || "-"}
                    </td>
                    <td className="px-4 py-3">
                      {record.attachments.length === 0 ? (
                        <span className="text-xs text-slate-400">No files</span>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {record.attachments.map((item, index) => (
                            <a
                              key={`${item.url}-${index}`}
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={item.name}
                              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-50"
                            >
                              {item.name.length > 24
                                ? `${item.name.slice(0, 24)}…`
                                : item.name}
                            </a>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-black text-slate-900">
                      {record.totalOrders.toLocaleString()}
                    </td>
                  </tr>
                ))}

                {!loading && records.length === 0 && (
                  <tr>
                    <td
                      colSpan={3}
                      className="py-10 text-center font-bold text-slate-400"
                    >
                      No manifest entries found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold text-slate-500">
            {matchedRecords} matching record(s) · page {pageIndex + 1}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pageIndex === 0 || loading}
              onClick={() => {
                const previousIndex = pageIndex - 1;
                goToPage(previousIndex, offsets[previousIndex] || "");
              }}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={!nextOffset || loading}
              onClick={() => {
                const nextIndex = pageIndex + 1;
                goToPage(nextIndex, nextOffset);
              }}
              className="rounded-lg border border-emerald-600 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
