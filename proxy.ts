import { NextRequest, NextResponse } from "next/server";
import {
  getCookieName,
  getPermissionsCookieName,
} from "@/lib/auth";

function decodeSession(token?: string) {
  if (!token) return null;

  try {
    const [payload, signature] = token.split(".");

    if (!payload || !signature) return null;

    return JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );
  } catch {
    return null;
  }
}

function hasPermission(session: any, key: string) {
  return Array.isArray(session?.permissions)
    ? session.permissions.some((p: any) => p[key] === true)
    : false;
}

// API clients call .json() on every response. A redirect would hand them the
// HTML login page instead, which produces "Unexpected token '<'". Return JSON
// for API paths and keep the existing page redirects for browser navigation.
function deny(
  request: NextRequest,
  status: number,
  message: string,
  redirectTo: string
) {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json(
      { success: false, error: message },
      { status }
    );
  }
  return NextResponse.redirect(new URL(redirectTo, request.url));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  /*
   * Public routes
   */
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/base/select") ||
    pathname.startsWith("/privacy-policy") ||
    pathname.startsWith("/stock/doha") ||
    pathname.startsWith("/api/public/stock/doha") ||
    pathname.startsWith("/stock/uae") ||
    pathname.startsWith("/api/public/stock/uae") ||
    pathname.startsWith("/api/stock/uae") ||
    pathname === "/gallery" ||
    pathname.startsWith("/api/public/r2/gallery") ||
    pathname.startsWith("/api/green-api/webhook")
  ) {
    return NextResponse.next();
  }

  /*
   * Read basic session
   */
  const basicSession = decodeSession(
    request.cookies.get(getCookieName())?.value
  );

  if (!basicSession) {
    return deny(request, 401, "Session expired. Please log in again.", "/login");
  }

  /*
   * Read permissions cookie
   */
  const permissionSession = decodeSession(
    request.cookies.get(getPermissionsCookieName())?.value
  );

  const session = {
    ...basicSession,
    permissions: permissionSession?.permissions || [],
  };

  /*
   * Supplier
   */
  if (session.role === "Supplier") {
    const allowed =
      pathname.startsWith("/suppliers") ||
      pathname.startsWith("/api/suppliers") ||
      pathname.startsWith("/reports/supplier-activity") ||
      pathname.startsWith("/api/reports/supplier-activity");

    return allowed
      ? NextResponse.next()
      : deny(request, 403, "Access restricted to suppliers.", "/suppliers");
  }

  /*
   * Admin / Super Admin
   */
  if (
    session.role === "Admin" ||
    session.superAdmin
  ) {
    return NextResponse.next();
  }

  /*
   * Reports
   */
  if (
    pathname.startsWith("/reports") &&
    !hasPermission(session, "canReports")
  ) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  /*
   * Users
   */
  if (
    pathname.startsWith("/users") &&
    !hasPermission(session, "canUsers")
  ) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  /*
   * Orders
   */
  if (
    pathname.startsWith("/orders") &&
    !hasPermission(session, "canView")
  ) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  /*
   * Grouped Orders
   */
  if (
    pathname.startsWith("/grouped-orders") &&
    !hasPermission(session, "canView")
  ) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  /*
   * Inventory
   */
  if (
    pathname.startsWith("/inventory") &&
    !hasPermission(session, "canInventory")
  ) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  /*
   * API Usage
   */
  if (pathname.startsWith("/admin/api-usage")) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  /*
   * Settings
   */
  if (
    pathname.startsWith("/settings") &&
    !(
      session.role === "Admin" ||
      session.superAdmin
    )
  ) {
    return deny(request, 403, "Permission denied.", "/dashboard");
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/facebook/post/direct|api/facebook/batch/process|api/green-api/webhook).*)",
  ],
};