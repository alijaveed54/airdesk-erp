import { NextRequest } from "next/server";
import {
  apiError,
  apiSuccess,
  getCurrentAirtableBase,
  handleApiError,
} from "@/lib/airtable";
import { getSession } from "@/lib/auth";

// Static review only — not runtime-tested.

type SchemaField = {
  id: string;
  name: string;
  type?: string;
};

type SchemaTable = {
  id: string;
  name: string;
  fields: SchemaField[];
};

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

const DATE_CANDIDATES = [
  "Date",
  "date",
  "Order Date",
  "Invoice Date",
  "Created Date",
  "created Date",
  "Created time",
];

const STATUS_CANDIDATES = [
  "Order_status",
  "Order Status",
  "order_status",
  "Status",
];

const AMOUNT_CANDIDATES = [
  "Total Order Value",
  "total_order_value",
  "Order_Total",
  "Order Total",
  "Grand Total",
  "Net Total",
  "Total Amount",
  "COD Amount",
  "cod_amount",
  "CODAmt",
  "item + shipping",
  "Total (item Cost + Shipping)",
  "Amount",
  "Total",
];

const CANCELLED_STATUSES = new Set([
  "cancelled",
  "canceled",
  "cancellationrequest",
]);

const RETURNED_STATUSES = new Set(["returned", "websitereturned"]);

const DELIVERED_STATUSES = new Set(["delivered", "websitedelivered"]);

const DISPATCHED_STATUSES = new Set(["dispatched"]);

function normalize(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

function normalizeStatus(value: unknown) {
  return normalize(value).replace(/[\s._-]+/g, "");
}

function escapeAirtableString(value: string) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function rawText(value: unknown): string {
  if (value === null || value === undefined) return "";

  if (Array.isArray(value)) {
    return value.map(rawText).filter(Boolean).join(" ");
  }

  if (typeof value === "object") {
    const objectValue = value as Record<string, unknown>;
    return String(
      objectValue.name ??
        objectValue.value ??
        objectValue.text ??
        objectValue.label ??
        "",
    ).trim();
  }

  return String(value).trim();
}

function numberValue(value: unknown) {
  const raw = rawText(value);
  if (!raw) return 0;

  const parsed = Number(raw.replace(/,/g, "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

// Reporting timezone. Airtable createdTime values are UTC timestamps; the
// report can bucket them in a chosen zone (UAE by default).
const DEFAULT_TZ_OFFSET = 4;

function timezoneLabel(offsetHours: number) {
  if (offsetHours === 3) return "Asia/Qatar (UTC+03:00)";
  if (offsetHours === 4) return "Asia/Dubai (UTC+04:00)";
  if (offsetHours === 5) return "Asia/Karachi (UTC+05:00)";

  const sign = offsetHours >= 0 ? "+" : "-";
  return `UTC${sign}${String(Math.abs(offsetHours)).padStart(2, "0")}:00`;
}

function zoneDateKey(date: Date, offsetHours: number) {
  const local = new Date(date.getTime() + offsetHours * 60 * 60 * 1000);

  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(
    2,
    "0",
  )}-${String(local.getUTCDate()).padStart(2, "0")}`;
}

function shiftMonth(month: string, delta: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));

  return `${shifted.getUTCFullYear()}-${String(
    shifted.getUTCMonth() + 1,
  ).padStart(2, "0")}`;
}

function dateKey(value: unknown, offsetHours: number) {
  const text = rawText(value);
  if (!text) return "";

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);

  if (iso) {
    // Date-only values have no time component, so no timezone shift is needed.
    if (!iso[4]) return `${iso[1]}-${iso[2]}-${iso[3]}`;

    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return zoneDateKey(parsed, offsetHours);

    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }

  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slash) {
    return `${slash[3]}-${slash[1].padStart(2, "0")}-${slash[2].padStart(
      2,
      "0",
    )}`;
  }

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return "";

  return zoneDateKey(parsed, offsetHours);
}

function findField(fields: SchemaField[], candidates: string[]) {
  const lookup = new Map(
    fields.map((field) => [normalize(field.name), field]),
  );

  for (const candidate of candidates) {
    const found = lookup.get(normalize(candidate));
    if (found) return found;
  }

  return undefined;
}

function uniqueFields(fields: Array<SchemaField | undefined>) {
  const map = new Map<string, SchemaField>();

  for (const field of fields) {
    if (field) map.set(field.name, field);
  }

  return Array.from(map.values());
}

async function getInvoiceSchema(baseId: string, token: string) {
  const response = await fetch(
    `https://api.airtable.com/v0/meta/bases/${encodeURIComponent(
      baseId,
    )}/tables`,
    {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    },
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data?.error?.message || "Unable to inspect Airtable invoice schema.",
    );
  }

  return (data.tables || []) as SchemaTable[];
}

async function fetchRecords({
  baseId,
  token,
  table,
  params,
}: {
  baseId: string;
  token: string;
  table: string;
  params: URLSearchParams;
}) {
  const records: Array<Record<string, unknown>> = [];
  let offset = "";

  do {
    const pageParams = new URLSearchParams(params);
    pageParams.set("pageSize", "100");
    if (offset) pageParams.set("offset", offset);

    const response = await fetch(
      `https://api.airtable.com/v0/${encodeURIComponent(
        baseId,
      )}/${encodeURIComponent(table)}?${pageParams.toString()}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      },
    );

    const data = await response.json();

    if (!response.ok) {
      const error = new Error(
        data?.error?.message || `Invoice fetch failed (HTTP ${response.status})`,
      ) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }

    records.push(...(data.records || []));
    offset = data.offset || "";
  } while (offset);

  return records;
}

function emptyRow(date: string): DailyRow {
  return {
    date,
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
}

export async function GET(request: NextRequest) {
  try {
    const session = await getSession();

    if (!session) {
      return apiError("Not authenticated", 401);
    }

    if (session.role === "Supplier") {
      return apiError("Supplier accounts cannot view this report", 403);
    }

    const airtable = await getCurrentAirtableBase();

    if (
      !airtable.canReports &&
      session.role !== "Admin" &&
      !session.superAdmin
    ) {
      return apiError("You do not have permission to view reports.", 403);
    }

    const { searchParams } = new URL(request.url);
    const month = String(searchParams.get("month") || "").trim();

    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return apiError("Invalid month. Expected format YYYY-MM.", 400);
    }

    const tzOffsetRaw = String(searchParams.get("tzOffset") ?? "").trim();
    const tzOffset =
      tzOffsetRaw === "" ? DEFAULT_TZ_OFFSET : Number(tzOffsetRaw);

    if (!Number.isFinite(tzOffset) || tzOffset < -12 || tzOffset > 14) {
      return apiError("Invalid timezone offset. Expected hours from -12 to 14.", 400);
    }

    const [yearStr, monthStr] = month.split("-");
    const daysInMonth = new Date(
      Number(yearStr),
      Number(monthStr),
      0,
    ).getDate();

    const rowsByDate: Record<string, DailyRow> = {};

    for (let day = 1; day <= daysInMonth; day++) {
      const date = `${yearStr}-${monthStr}-${String(day).padStart(2, "0")}`;
      rowsByDate[date] = emptyRow(date);
    }

    const tables = await getInvoiceSchema(airtable.baseId, airtable.token);
    const invoiceTable =
      tables.find((table) => table.name === airtable.tables.invoice) ||
      tables.find(
        (table) =>
          normalize(table.name) === normalize(airtable.tables.invoice),
      );

    if (!invoiceTable) {
      return apiError(`Invoice table not found: ${airtable.tables.invoice}`, 500);
    }

    const dateField = findField(invoiceTable.fields, DATE_CANDIDATES);
    const statusField = findField(invoiceTable.fields, STATUS_CANDIDATES);
    const amountField = findField(invoiceTable.fields, AMOUNT_CANDIDATES);

    if (!dateField || !statusField) {
      return apiError(
        `Required field(s) missing in ${invoiceTable.name}: ${[
          !dateField ? "Date" : "",
          !statusField ? "Order Status" : "",
        ]
          .filter(Boolean)
          .join(", ")}`,
        500,
      );
    }

    const requestedFields = uniqueFields([
      dateField,
      statusField,
      amountField,
    ]).map((field) => field.name);

    const baseParams = new URLSearchParams();
    for (const field of requestedFields) {
      baseParams.append("fields[]", field);
    }
    baseParams.set("sort[0][field]", dateField.name);
    baseParams.set("sort[0][direction]", "asc");

    // Fetch boundary months too: DATETIME_FORMAT uses the Airtable base
    // timezone, while rows are bucketed in PKT. A few records around midnight
    // on the 1st can otherwise fall outside the selected month.
    const monthsToFetch = [shiftMonth(month, -1), month, shiftMonth(month, 1)];
    const monthFormula = `OR(${monthsToFetch
      .map(
        (item) =>
          `DATETIME_FORMAT({${dateField.name}},'YYYY-MM')='${escapeAirtableString(
            item,
          )}'`,
      )
      .join(",")})`;

    const warnings: string[] = [];

    if (!amountField) {
      warnings.push(
        "Order value field was not found; counts are available but all values are 0.",
      );
    }

    let records: Array<Record<string, unknown>>;

    try {
      const params = new URLSearchParams(baseParams);
      params.set("filterByFormula", monthFormula);
      records = await fetchRecords({
        baseId: airtable.baseId,
        token: airtable.token,
        table: invoiceTable.name,
        params,
      });
    } catch (error: unknown) {
      const status =
        typeof error === "object" &&
        error !== null &&
        "status" in error
          ? (error as { status?: number }).status
          : undefined;

      if (status !== 422) throw error;

      warnings.push(
        "Airtable rejected the month date filter; records were filtered in code instead.",
      );

      records = await fetchRecords({
        baseId: airtable.baseId,
        token: airtable.token,
        table: invoiceTable.name,
        params: baseParams,
      });
    }

    let skippedWithoutDate = 0;
    let skippedOutsideMonth = 0;

    for (const record of records) {
      const fields = (record.fields || {}) as Record<string, unknown>;
      const key = dateKey(fields[dateField.name], tzOffset);

      if (!key) {
        skippedWithoutDate++;
        continue;
      }

      const row = rowsByDate[key];

      if (!row) {
        skippedOutsideMonth++;
        continue;
      }

      const amount = amountField ? numberValue(fields[amountField.name]) : 0;
      const status = normalizeStatus(fields[statusField.name]);

      row.totalOrders += 1;
      row.totalValue += amount;

      if (CANCELLED_STATUSES.has(status)) {
        row.cancelledOrders += 1;
        row.cancelledValue += amount;
      } else if (RETURNED_STATUSES.has(status)) {
        row.returnedOrders += 1;
        row.returnedValue += amount;
      } else if (DELIVERED_STATUSES.has(status)) {
        row.deliveredOrders += 1;
        row.deliveredValue += amount;
      } else if (DISPATCHED_STATUSES.has(status)) {
        row.dispatchedOrders += 1;
        row.dispatchedValue += amount;
      } else {
        row.pendingOrders += 1;
        row.pendingValue += amount;
      }
    }

    const data = Object.values(rowsByDate).sort((a, b) =>
      a.date.localeCompare(b.date),
    );

    const summary = data.reduce(
      (acc, row) => {
        acc.totalOrders += row.totalOrders;
        acc.totalValue += row.totalValue;
        acc.cancelledOrders += row.cancelledOrders;
        acc.cancelledValue += row.cancelledValue;
        acc.returnedOrders += row.returnedOrders;
        acc.returnedValue += row.returnedValue;
        acc.deliveredOrders += row.deliveredOrders;
        acc.deliveredValue += row.deliveredValue;
        acc.dispatchedOrders += row.dispatchedOrders;
        acc.dispatchedValue += row.dispatchedValue;
        acc.pendingOrders += row.pendingOrders;
        acc.pendingValue += row.pendingValue;
        return acc;
      },
      emptyRow("summary"),
    );

    return apiSuccess({
      month,
      timezone: timezoneLabel(tzOffset),
      tzOffset,
      baseName: airtable.baseName,
      invoiceTable: invoiceTable.name,
      fields: {
        date: dateField.name,
        status: statusField.name,
        amount: amountField?.name || null,
      },
      warning: warnings.join(" ") || null,
      stats: {
        recordsFetched: records.length,
        skippedWithoutDate,
        skippedOutsideMonth,
      },
      data,
      summary,
    });
  } catch (error) {
    return handleApiError(error, "Date-wise order summary report failed");
  }
}
