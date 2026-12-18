import { NextRequest } from "next/server";
import {
  airtableFetch,
  airtablePaginatedFetch,
  apiError,
  apiSuccess,
  handleApiError,
} from "@/lib/airtable";
import {
  MANIFEST_BASE_ID,
  MANIFEST_FIELDS,
  MANIFEST_TABLE_ID,
  buildManifestFilter,
  fetchManifestRecords,
  getManifestToken,
  normalizeIsoDate,
  normalizeManifestRecord,
  requireManifestAccess,
} from "@/lib/manifest";

export const runtime = "nodejs";

function clampPageSize(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 50;
  return Math.min(Math.max(Math.trunc(parsed), 1), 100);
}

/**
 * GET /api/manifest
 * Server-side filters, sorting and pagination for the Manifest report.
 */
export async function GET(req: NextRequest) {
  const { error } = await requireManifestAccess();
  if (error) return error;

  try {
    const token = getManifestToken();
    if (!token) {
      return apiError("Airtable token missing for Manifest module", 500);
    }

    const searchParams = new URL(req.url).searchParams;
    const from = searchParams.get("from") || "";
    const to = searchParams.get("to") || "";
    const pageSize = clampPageSize(searchParams.get("pageSize"));
    const offset = String(searchParams.get("offset") || "");

    const filterByFormula = buildManifestFilter(from, to);

    const pageParams = new URLSearchParams();
    pageParams.set("pageSize", String(pageSize));
    pageParams.set("sort[0][field]", MANIFEST_FIELDS.date);
    pageParams.set("sort[0][direction]", "desc");
    if (filterByFormula) {
      pageParams.set("filterByFormula", filterByFormula);
    }
    if (offset) {
      pageParams.set("offset", offset);
    }

    const page = await fetchManifestRecords(pageParams);

    // Lightweight second pass for the report total: only one numeric field is
    // requested, so this stays cheap even for large filtered datasets.
    const totalParams = new URLSearchParams();
    totalParams.set("pageSize", "100");
    totalParams.append("fields[]", MANIFEST_FIELDS.totalOrders);
    if (filterByFormula) {
      totalParams.set("filterByFormula", filterByFormula);
    }

    const totalRecords = await airtablePaginatedFetch({
      baseId: MANIFEST_BASE_ID,
      token,
      table: MANIFEST_TABLE_ID,
      params: totalParams,
    });

    const totalOrdersSum = totalRecords.reduce((sum, record) => {
      const value = Number(record?.fields?.[MANIFEST_FIELDS.totalOrders] || 0);
      return sum + (Number.isFinite(value) ? value : 0);
    }, 0);

    return apiSuccess({
      baseId: MANIFEST_BASE_ID,
      tableId: MANIFEST_TABLE_ID,
      records: (page.records || []).map(normalizeManifestRecord),
      offset: String(page.offset || ""),
      totalOrdersSum,
      matchedRecords: totalRecords.length,
      appliedFilters: {
        from: normalizeIsoDate(from),
        to: normalizeIsoDate(to),
      },
    });
  } catch (error) {
    return handleApiError(error, "Unable to load Manifest report");
  }
}

/**
 * POST /api/manifest
 * Creates one Manifest entry (Date + Menifist attachments + Total Orders).
 */
export async function POST(req: NextRequest) {
  const { error } = await requireManifestAccess();
  if (error) return error;

  try {
    const body = await req.json();

    const date = normalizeIsoDate(body?.date);
    if (!date) {
      return apiError("A valid Date is required (YYYY-MM-DD)", 400);
    }

    const totalOrders = Number(body?.totalOrders);
    if (!Number.isFinite(totalOrders) || totalOrders < 0) {
      return apiError("Total Orders must be a non-negative number", 400);
    }

    const rawUrls = Array.isArray(body?.attachmentUrls)
      ? body.attachmentUrls
      : [];

    const attachmentUrls = rawUrls
      .map((value: unknown) => String(value || "").trim())
      .filter((value: string) => /^https?:\/\//i.test(value))
      .slice(0, 20);

    const fields: Record<string, unknown> = {
      [MANIFEST_FIELDS.date]: date,
      [MANIFEST_FIELDS.totalOrders]: totalOrders,
    };

    if (attachmentUrls.length > 0) {
      // Exact field name "Menifist" is intentional and comes from live schema.
      fields[MANIFEST_FIELDS.attachments] = attachmentUrls.map(
        (url: string) => ({ url }),
      );
    }

    const token = getManifestToken();
    if (!token) {
      return apiError("Airtable token missing for Manifest module", 500);
    }

    // Use airtableFetch for the mutation so the audited wrapper in
    // lib/airtable records the create event.
    const result = await airtableFetch({
      baseId: MANIFEST_BASE_ID,
      token,
      table: MANIFEST_TABLE_ID,
      method: "POST",
      fields: { fields },
    });

    return apiSuccess({
      message: "Manifest entry created",
      record: normalizeManifestRecord(result?.records?.[0] || {}),
    });
  } catch (error) {
    return handleApiError(error, "Unable to create Manifest entry");
  }
}
