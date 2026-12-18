// Dedicated config/helpers for the Manifest module.
// Target is a standalone Airtable base that is NOT part of the ERP Bases table,
// so it deliberately does not use getCurrentAirtableBase()/selected-base mapping.
import {
  airtableFetch,
  apiError,
  escapeAirtableString,
} from "@/lib/airtable";
import { getSession } from "@/lib/auth";

export const MANIFEST_BASE_ID =
  process.env.MANIFEST_AIRTABLE_BASE_ID || "appkwClYZ2PVIzAwt";

export const MANIFEST_TABLE_ID =
  process.env.MANIFEST_AIRTABLE_TABLE_ID || "tblDDbWb15TXbr3L7";

// Exact live field names. Do not rename: "Menifist" spelling is intentional
// and must match the real Airtable base.
export const MANIFEST_FIELDS = {
  date: "Date",
  attachments: "Menifist",
  totalOrders: "Total Orders",
} as const;

export function getManifestToken() {
  return (
    process.env.MANIFEST_AIRTABLE_TOKEN ||
    process.env.AIRTABLE_TOKEN ||
    process.env.AIRTABLE_API_KEY ||
    process.env.AUTH_AIRTABLE_TOKEN ||
    ""
  );
}

/** Server-side authorization: any authenticated non-Supplier user. */
export async function requireManifestAccess() {
  const session = await getSession();

  if (!session) {
    return {
      session: null,
      error: apiError("Not authenticated", 401),
    };
  }

  const role = String(session.role || "").trim().toLowerCase();
  if (role === "supplier") {
    return {
      session: null,
      error: apiError("Supplier accounts cannot access Manifest", 403),
    };
  }

  return { session, error: null };
}

export function normalizeIsoDate(value: unknown) {
  const text = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

export function buildManifestFilter(from: unknown, to: unknown) {
  const parts: string[] = [];
  const field = MANIFEST_FIELDS.date;

  const fromDate = normalizeIsoDate(from);
  const toDate = normalizeIsoDate(to);

  if (fromDate) {
    parts.push(
      `DATETIME_FORMAT({${field}}, 'YYYY-MM-DD') >= '${escapeAirtableString(
        fromDate,
      )}'`,
    );
  }

  if (toDate) {
    parts.push(
      `DATETIME_FORMAT({${field}}, 'YYYY-MM-DD') <= '${escapeAirtableString(
        toDate,
      )}'`,
    );
  }

  return parts.length ? `AND(${parts.join(",")})` : "";
}

export function normalizeManifestRecord(record: any) {
  const fields = record?.fields || {};
  const rawAttachments = Array.isArray(fields[MANIFEST_FIELDS.attachments])
    ? fields[MANIFEST_FIELDS.attachments]
    : [];

  return {
    id: String(record?.id || ""),
    date: String(fields[MANIFEST_FIELDS.date] || ""),
    totalOrders: Number(fields[MANIFEST_FIELDS.totalOrders] || 0),
    attachments: rawAttachments
      .map((item: any) => ({
        url: String(item?.url || ""),
        name: String(item?.filename || "attachment"),
        thumb: String(
          item?.thumbnails?.small?.url ||
            item?.thumbnails?.large?.url ||
            item?.url ||
            "",
        ),
      }))
      .filter((item: any) => item.url),
  };
}

export async function fetchManifestRecords(params: URLSearchParams) {
  const token = getManifestToken();

  if (!token) {
    throw new Error("Airtable token missing for Manifest module");
  }

  return airtableFetch({
    baseId: MANIFEST_BASE_ID,
    token,
    table: MANIFEST_TABLE_ID,
    params,
  });
}
