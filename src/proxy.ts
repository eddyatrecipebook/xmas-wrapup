import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { EVENT } from "@/lib/config";

/**
 * Two jobs, both decided before a page is served.
 *
 * 1. Password-protects /admin with the browser's built-in sign-in box.
 *    Set ADMIN_PASSWORD (and optionally ADMIN_USER, default "admin") in Vercel.
 *
 * 2. With PICKUP_LINKS_ONLY=1, hides everything except donors' pickup links
 *    and the admin area. That is for a year when registration happens
 *    somewhere else and this site only runs the reminder email: the home page
 *    and the registration form send visitors on to the real site instead.
 */

/** What stays reachable when only the pickup links are switched on. */
const PICKUP_ONLY_PATHS = ["/pickup/", "/api/places/", "/email/"];

function requireAdmin(request: NextRequest) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    return new NextResponse("The admin area is not set up yet.", { status: 503 });
  }
  const expectedUser = process.env.ADMIN_USER ?? "admin";

  const header = request.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6));
      const split = decoded.indexOf(":");
      const user = decoded.slice(0, split);
      const pass = decoded.slice(split + 1);
      if (split > -1 && user === expectedUser && pass === password) {
        return NextResponse.next();
      }
    } catch {
      // Malformed header: fall through to the sign-in prompt.
    }
  }

  return new NextResponse("Sign in to continue.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Xmas Tree Wrap-Up admin"' },
  });
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    return requireAdmin(request);
  }

  if (
    process.env.PICKUP_LINKS_ONLY === "1" &&
    !PICKUP_ONLY_PATHS.some((prefix) => pathname.startsWith(prefix))
  ) {
    if (pathname.startsWith("/api/")) {
      return new NextResponse("Not found.", { status: 404 });
    }
    return NextResponse.redirect(EVENT.siteUrl, 307);
  }

  return NextResponse.next();
}

export const config = {
  // Everything except the files Next.js serves for its own pages.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
