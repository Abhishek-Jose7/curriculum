import { Hono } from "hono";
import type { Context, Next } from "hono";
import { cors } from "hono/cors";
import { BaseRepository, normalizeValue } from "./repositories/base";
import { CoursesRepository, ReviewerRepository } from "./repositories/curriculum";
import { schemesRoutes } from "./routes/schemes";
import { cohortsRoutes, getCatalogSchemeAccess, isCourseInLatestCatalog } from "./routes/cohorts";
import { generateCourseCode, findPreviousMatches, copyDetailedContent } from "./services/courseCode";
import { PreamblesRepository, TeachingComponentsRepository, CompileOrderRepository, SchemesRepository } from "./repositories/schemes";
import { VERTICAL_SUBVERTICALS, type Vertical, type SubVertical, type TeachingComponentInput, PAIR_SEMESTERS, type YearOfStudy } from "./types/scheme";
import { requireAuth, signJwt, isAcademicAdmin, verifyJwt, requireRole, loadCourseScope, requireCourseView, requireCourseEdit, timingSafeEqual, invalidateUserCache, type CourseScope } from "./middleware/auth";
import { verifyPassword, hashPassword } from "./services/auth";
import { createCourseVersion, diffSnapshots } from "./services/courseVersions";
import { canEditSyllabus, missingSyllabusFields, reviewTarget } from "./services/courseWorkflow";
import { BookletNotReady, collectBooklet } from "./services/booklets";
import { generatePin, generateReviewLinkIfMissing, isLocked, lockoutSecondsRemaining, signReviewSession, verifyReviewSession, REVIEW_PIN_CONSTANTS } from "./services/reviewSession";
import { crudRoute } from "./routes/generic";
import { cacheMiddleware, memGet, memSet, memClear, purgeEdgeCache } from "./middleware/cache";
import type { AuthUser, Env, Variables, WorkflowDecision } from "./types";

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
const api = new Hono<{ Bindings: Env; Variables: Variables }>();

// Origins are only echoed back when explicitly trusted. Anything else gets no
// CORS grant, so a token/cookie from this app cannot be used by a foreign site.
function isAllowedOrigin(origin: string, env: Env): boolean {
  const allowed = env.CORS_ALLOWED_ORIGINS ?? "http://localhost:3000";
  const origins = allowed.split(",").map((o: string) => o.trim()).filter(Boolean);
  if (origins.includes(origin)) return true;

  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }

  // Local development origins are trusted only outside production.
  if (env.ENVIRONMENT !== "production" && (host === "localhost" || host === "127.0.0.1")) {
    return true;
  }

  // Vercel preview deployments for this project only. The deployment host is
  // "<project>-<hash>-<team>.vercel.app", so the project prefix must match a
  // configured origin. Unrelated *.vercel.app sites are rejected.
  if (host.endsWith(".vercel.app")) {
    const prefix = host.split(".")[0];
    const trustedPrefixes = origins
      .filter((o) => o.endsWith(".vercel.app"))
      .map((o) => {
        try {
          return new URL(o).hostname.split(".")[0];
        } catch {
          return "";
        }
      })
      .filter(Boolean);
    return trustedPrefixes.some((trusted) => prefix === trusted || prefix.startsWith(`${trusted}-`));
  }

  return false;
}

function requestOrigin(request: Request): string {
  return new URL(request.url).origin;
}

app.use(
  "*",
  cors({
    origin: (origin, c) => {
      if (!origin) return undefined;
      return origin === requestOrigin(c.req.raw) || isAllowedOrigin(origin, c.env) ? origin : undefined;
    },
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
    allowHeaders: ["Content-Type", "Authorization"],
    exposeHeaders: ["Content-Length"],
    maxAge: 600,
    credentials: true,
  })
);

// Baseline hardening headers for every API response.
app.use("*", async (c, next) => {
  await next();
  if (!c.res.headers.has("X-Content-Type-Options")) {
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("X-Frame-Options", "DENY");
    c.res.headers.set("Referrer-Policy", "no-referrer");
    c.res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.res.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
});

app.get("/api/fonts/:name", async (c) => serveFont(c));
app.get("/fonts/:name", async (c) => serveFont(c));

async function serveFont(c: any) {
  const name = c.req.param("name");
  // Only plain font file names: no path segments, queries or traversal.
  if (!/^[A-Za-z0-9_-]+\.ttf$/.test(name)) {
    return c.text("Invalid font format", 400);
  }

  // 1. Try Cache API first (Unlimited & Free)
  const cache = (caches as any).default;
  const cacheKey = new Request(c.req.url, { method: "GET" });
  try {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      return cachedResponse;
    }
  } catch (e) {}

  // 2. Try Workers KV.
  const storageKey = `fonts/${name}`;
  let fontBuffer: ArrayBuffer | null = null;

  try {
    if (c.env.FILES_KV) {
      fontBuffer = await c.env.FILES_KV.get(storageKey, "arrayBuffer");
    }
  } catch (e) {
    console.error("Failed to read font from storage:", e);
  }

  if (!fontBuffer) {
    let fontName = name;
    if (name === "times.ttf") {
      fontName = "LiberationSerif-Regular.ttf";
    } else if (name === "timesbd.ttf") {
      fontName = "LiberationSerif-Bold.ttf";
    }

    const urls = [
      `https://raw.githubusercontent.com/shantigilbert/liberation-fonts-ttf/master/${fontName}`,
      `https://raw.githubusercontent.com/shantigilbert/liberation-fonts-ttf/main/${fontName}`,
      `https://raw.githubusercontent.com/liberationfonts/liberation-fonts/main/src/${fontName}`
    ];

    for (const url of urls) {
      try {
        const response = await fetch(url);
        if (response.ok) {
          fontBuffer = await response.arrayBuffer();
          // Write to durable store asynchronously so user doesn't wait
          if (c.env.FILES_KV && fontBuffer) {
            c.executionCtx.waitUntil(
              c.env.FILES_KV.put(storageKey, fontBuffer.slice(0))
            );
          }
          break;
        }
      } catch (err) {
        console.error(`Failed to fetch from ${url}:`, err);
      }
    }
  }

  if (!fontBuffer) {
    return c.text("Font not found", 404);
  }

  // Build response with 1-year cache headers and store into Edge Cache API
  const fontResponse = new Response(fontBuffer, {
    headers: {
      "Content-Type": "font/ttf",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*"
    }
  });

  try {
    c.executionCtx.waitUntil(cache.put(cacheKey, fontResponse.clone()));
  } catch (e) {}

  return fontResponse;
}

let refreshTokensTableReady = false;

async function ensureRefreshTokensTable(db: D1Database) {
  // Table creation only needs to happen once per Worker isolate.
  if (refreshTokensTableReady) return;
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      token_id TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      is_revoked INTEGER NOT NULL DEFAULT 0 CHECK (is_revoked IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  refreshTokensTableReady = true;
}

let rateLimitTableReady = false;

async function ensureRateLimitTable(db: D1Database) {
  if (rateLimitTableReady) return;
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      window_started_at INTEGER NOT NULL,
      locked_until INTEGER
    )
  `).run();
  rateLimitTableReady = true;
}

const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

/** Seconds remaining on an active lock, or 0 when the key is free. */
async function rateLimitRemaining(db: D1Database, key: string): Promise<number> {
  await ensureRateLimitTable(db);
  const row = await db.prepare("SELECT attempts, window_started_at, locked_until FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ attempts: number; window_started_at: number; locked_until: number | null }>();
  if (!row) return 0;
  const now = Date.now();
  if (row.locked_until && row.locked_until > now) return Math.ceil((row.locked_until - now) / 1000);
  if (now - row.window_started_at > LOGIN_WINDOW_MS) return 0;
  return 0;
}

async function recordRateLimitFailure(db: D1Database, key: string, max: number, windowMs: number, lockMs: number): Promise<void> {
  await ensureRateLimitTable(db);
  const now = Date.now();
  const row = await db.prepare("SELECT attempts, window_started_at FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ attempts: number; window_started_at: number }>();
  const windowExpired = !row || now - row.window_started_at > windowMs;
  const attempts = windowExpired ? 1 : row.attempts + 1;
  const windowStart = windowExpired ? now : row.window_started_at;
  const lockedUntil = attempts >= max ? now + lockMs : null;
  await db.prepare(`
    INSERT INTO rate_limits (key, attempts, window_started_at, locked_until)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET attempts = excluded.attempts,
      window_started_at = excluded.window_started_at, locked_until = excluded.locked_until
  `).bind(key, attempts, windowStart, lockedUntil).run();
}

async function clearRateLimit(db: D1Database, key: string): Promise<void> {
  await ensureRateLimitTable(db);
  await db.prepare("DELETE FROM rate_limits WHERE key = ?").bind(key).run();
}

function clientIp(c: Context<{ Bindings: Env; Variables: Variables }>): string {
  const forwarded = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? "";
  return forwarded.split(",")[0].trim() || "unknown";
}

async function readJsonBody<T>(c: Context<{ Bindings: Env; Variables: Variables }>): Promise<T | null> {
  try {
    return await c.req.json<T>();
  } catch {
    return null;
  }
}

api.post("/auth/token/", async (c) => {
  const body = await readJsonBody<{ username?: string; email?: string; password?: string }>(c);
  if (!body) return c.json({ detail: "Invalid request body." }, 400);
  const login = (body.username ?? body.email ?? "").trim();
  if (!login || !body.password) {
    return c.json({ detail: "No active account found with the given credentials." }, 401);
  }

  // Throttle by account identifier so distributed guessing cannot brute-force a
  // password. Only failures count, so normal sign-ins are unaffected.
  const throttleKey = `login:${login.toLowerCase()}`;
  const lockedFor = await rateLimitRemaining(c.env.DB, throttleKey);
  if (lockedFor > 0) {
    return c.json({ detail: "Too many failed sign-in attempts. Try again later.", retryAfterSeconds: lockedFor }, 429);
  }

  const user = await c.env.DB.prepare("SELECT * FROM profiles WHERE (email = ? OR username = ?) AND is_active = 1").bind(login, login).first<any>();
  if (!user) {
    await recordRateLimitFailure(c.env.DB, throttleKey, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, LOGIN_LOCK_MS);
    return c.json({ detail: "No active account found with the given credentials." }, 401);
  }
  
  const verified = await verifyPassword(body.password ?? "", user.password_hash ?? "");
  if (!verified) {
    await recordRateLimitFailure(c.env.DB, throttleKey, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, LOGIN_LOCK_MS);
    return c.json({ detail: "No active account found with the given credentials." }, 401);
  }

  await clearRateLimit(c.env.DB, throttleKey);
  
  // Migration bridge: JIT hash migration
  if (user.password_hash && !user.password_hash.startsWith("pbkdf2_sha256$")) {
    const newHash = await hashPassword(body.password ?? "");
    await c.env.DB.prepare("UPDATE profiles SET password_hash = ? WHERE id = ?").bind(newHash, user.id).run();
  }
  
  await ensureRefreshTokensTable(c.env.DB);
  
  const tokenJti = crypto.randomUUID();
  const refreshExpires = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7); // 7 days
  const refreshExpiresStr = refreshExpires.toISOString();
  
  await c.env.DB.prepare(`
    INSERT INTO refresh_tokens (id, token_id, user_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).bind(crypto.randomUUID(), tokenJti, user.id, refreshExpiresStr).run();
  
  const accessToken = await signJwt(
    { sub: user.id, role: user.role, email: user.email },
    c.env.AUTH_JWT_SECRET,
    60 * 15
  );
  const refreshToken = await signJwt(
    { sub: user.id, typ: "refresh", jti: tokenJti },
    c.env.AUTH_JWT_SECRET,
    60 * 60 * 24 * 7
  );

  const cookieBase = `HttpOnly; Path=/; SameSite=Lax${new URL(c.req.url).protocol === "https:" ? "; Secure" : ""}`;

  return new Response(
    JSON.stringify({ access: accessToken, refresh: refreshToken }),
    {
      status: 200,
      headers: new Headers([
        ["Content-Type", "application/json"],
        ["Set-Cookie", `curriculum_access=${accessToken}; Max-Age=900; ${cookieBase}`],
        ["Set-Cookie", `curriculum_refresh=${refreshToken}; Max-Age=604800; ${cookieBase}`],
      ]),
    }
  );
});

api.post("/auth/token/refresh/", async (c) => {
  const body = await readJsonBody<{ refresh?: string }>(c);
  if (!body) return c.json({ detail: "Invalid request body." }, 400);
  const token = body.refresh;
  if (!token) return c.json({ detail: "Refresh token is required." }, 400);
  
  const payload = await verifyJwt(token, c.env.AUTH_JWT_SECRET);
  if (!payload?.sub || payload.typ !== "refresh" || !payload.jti) {
    return c.json({ detail: "Invalid or expired refresh token." }, 401);
  }
  
  await ensureRefreshTokensTable(c.env.DB);
  
  const stored = await c.env.DB.prepare("SELECT token_id, user_id, expires_at, is_revoked FROM refresh_tokens WHERE token_id = ?").bind(payload.jti).first<any>();
  if (!stored) return c.json({ detail: "Invalid refresh token." }, 401);
  
  if (stored.is_revoked === 1) {
    // Reuse detected! Revoke all tokens for this user for security
    await c.env.DB.prepare("UPDATE refresh_tokens SET is_revoked = 1 WHERE user_id = ?").bind(stored.user_id).run();
    return c.json({ detail: "Refresh token has been revoked." }, 401);
  }
  
  // Check expiration
  if (new Date(stored.expires_at) < new Date()) {
    return c.json({ detail: "Refresh token has expired." }, 401);
  }
  
  const user = await c.env.DB.prepare("SELECT * FROM profiles WHERE id = ? AND is_active = 1").bind(stored.user_id).first<any>();
  if (!user) return c.json({ detail: "User not found or inactive." }, 401);
  
  // Mark old refresh token as revoked (used)
  await c.env.DB.prepare("UPDATE refresh_tokens SET is_revoked = 1 WHERE token_id = ?").bind(payload.jti).run();
  
  // Generate new tokens
  const tokenJti = crypto.randomUUID();
  const refreshExpires = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7); // 7 days
  const refreshExpiresStr = refreshExpires.toISOString();
  
  await c.env.DB.prepare(`
    INSERT INTO refresh_tokens (id, token_id, user_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).bind(crypto.randomUUID(), tokenJti, user.id, refreshExpiresStr).run();
  
  return c.json({
    access: await signJwt({ sub: user.id, role: user.role, email: user.email }, c.env.AUTH_JWT_SECRET, 60 * 15), // 15 mins
    refresh: await signJwt({ sub: user.id, typ: "refresh", jti: tokenJti }, c.env.AUTH_JWT_SECRET, 60 * 60 * 24 * 7), // 7 days
  });
});

api.post("/auth/token/revoke/", async (c) => {
  const body = await readJsonBody<{ refresh_token?: string }>(c);
  if (!body) return c.json({ detail: "Invalid request body." }, 400);
  const token = body.refresh_token;
  if (!token) return c.json({ detail: "Refresh token is required." }, 400);
  
  const payload = await verifyJwt(token, c.env.AUTH_JWT_SECRET);
  if (!payload?.jti || payload.typ !== "refresh") return c.json({ detail: "Invalid token." }, 401);
  
  await ensureRefreshTokensTable(c.env.DB);
  await c.env.DB.prepare("UPDATE refresh_tokens SET is_revoked = 1 WHERE token_id = ?").bind(payload.jti).run();
  return c.json({ status: "revoked" });
});

api.post("/auth/logout/", async (c) => {
  const clearBase = `HttpOnly; Path=/; Max-Age=0; SameSite=Lax${new URL(c.req.url).protocol === "https:" ? "; Secure" : ""}`;
  return new Response(JSON.stringify({ status: "logged_out" }), {
    status: 200,
    headers: new Headers([
      ["Content-Type", "application/json"],
      ["Set-Cookie", `curriculum_access=; ${clearBase}`],
      ["Set-Cookie", `curriculum_refresh=; ${clearBase}`],
    ]),
  });
});


api.use("*", requireAuth);

api.get("/auth/me/", (c) => c.json(c.get("user")));

const handleListFaculty = async (c: any) => {
  const currentUser = c.get("user") as AuthUser;
  const roleFilter = c.req.query("role");
  // An HOD only manages staff inside their own department.
  const deptFilter = currentUser.role === "HOD" ? currentUser.department_id : c.req.query("department_id");
  let query = "SELECT id, email, first_name, last_name, role, department_id FROM profiles WHERE role IN ('FACULTY', 'HOD', 'ADMIN') AND is_active = 1";
  const params: any[] = [];
  if (roleFilter) {
    query += " AND role = ?";
    params.push(roleFilter);
  }
  if (deptFilter) {
    query += " AND department_id = ?";
    params.push(deptFilter);
  }
  query += " ORDER BY first_name, last_name";
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  return c.json(rows.results ?? []);
};

api.get("/profiles/faculty", requireRole("ADMIN", "HOD"), cacheMiddleware(60), handleListFaculty);
api.get("/profiles/faculty/", requireRole("ADMIN", "HOD"), cacheMiddleware(60), handleListFaculty);

api.post("/teachers/", requireRole("ADMIN", "HOD"), async (c) => {
  const user = c.get("user");
  const { name, email, password, department_id } = await c.req.json<any>();
  if (!name || !email || !password) return c.json({ error: "TEACHER_FIELDS_REQUIRED" }, 400);
  if (password.length < 8) return c.json({ error: "PASSWORD_TOO_SHORT" }, 400);

  const targetDeptId = user.role === "HOD" ? user.department_id : department_id;
  if (!targetDeptId) return c.json({ error: "TEACHER_FIELDS_REQUIRED" }, 400);

  const existing = await c.env.DB.prepare("SELECT id FROM profiles WHERE email = ?").bind(email).first();
  if (existing) return c.json({ error: "EMAIL_EXISTS" }, 400);

  const passwordHash = await hashPassword(password);
  const id = crypto.randomUUID();
  // Split full name into first_name + last_name (last word → last_name, rest → first_name)
  const nameTrimmed = name.trim();
  const spaceIdx = nameTrimmed.lastIndexOf(" ");
  const firstName = spaceIdx >= 0 ? nameTrimmed.slice(0, spaceIdx) : nameTrimmed;
  const lastName = spaceIdx >= 0 ? nameTrimmed.slice(spaceIdx + 1) : "";
  await c.env.DB.prepare(
    `INSERT INTO profiles (id, email, username, password_hash, role, department_id, first_name, last_name, is_active, created_at)
     VALUES (?, ?, ?, ?, 'FACULTY', ?, ?, ?, 1, ?)`
  ).bind(id, email, email, passwordHash, targetDeptId, firstName, lastName, new Date().toISOString()).run();

  return c.json({ id, name, email, department_id: targetDeptId, is_active: true }, 201);
});

api.patch("/teachers/:id/status/", requireRole("ADMIN", "HOD"), async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const { is_active } = await c.req.json<any>();
  const teacher = await c.env.DB.prepare("SELECT department_id FROM profiles WHERE id = ? AND role = 'FACULTY'").bind(id).first<any>();
  if (!teacher) return c.json({ detail: "Not found" }, 404);
  if (user.role === "HOD" && teacher.department_id !== user.department_id) {
    return c.json({ detail: "Forbidden" }, 403);
  }
  await c.env.DB.prepare("UPDATE profiles SET is_active = ? WHERE id = ?").bind(is_active ? 1 : 0, id).run();
  invalidateUserCache(id);
  return c.json({ id, is_active });
});

const deptsRoute = crudRoute("departments", ["code", "name", "college_name", "university_name", "logo_url"], ["code"], true);
api.route("/departments", deptsRoute);
api.route("/departments/", deptsRoute);

api.get("/departments/:id/preamble", cacheMiddleware(120), async (c) => {
  const id = c.req.param("id");
  const content = await PreamblesRepository.get(c.env.DB, id);
  return c.json({ department_id: id, content });
});
api.get("/departments/:id/preamble/", cacheMiddleware(120), async (c) => {
  const id = c.req.param("id");
  const content = await PreamblesRepository.get(c.env.DB, id);
  return c.json({ department_id: id, content });
});
api.put("/departments/:id/preamble", async (c) => handleSetPreamble(c));
api.put("/departments/:id/preamble/", async (c) => handleSetPreamble(c));

async function handleSetPreamble(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const id = c.req.param("id") as string;
  const user = c.get("user");
  if (user.role !== "ADMIN" && (user.role !== "HOD" || user.department_id !== id)) {
    return c.json({ error: "DEPARTMENT_MISMATCH", detail: "Permission denied." }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { content?: string };
  const content = body.content ?? "";
  await PreamblesRepository.set(c.env.DB, id, content, user.id);
  purgeEdgeCache([c.req.url, c.req.url.replace(/\/$/, ""), `/api/departments/${id}/preamble`, `/api/departments/${id}/preamble/`], c);
  return c.json({ department_id: id, content });
}

type AcademicSessionInput = { name: string; starts_on: string; ends_on: string; is_active: boolean | number };

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

async function saveAcademicSession(c: Context<{ Bindings: Env; Variables: Variables }>, existingId?: string) {
  const db = c.env.DB;
  const body = await readJsonBody<Partial<AcademicSessionInput>>(c);
  if (!body) return c.json({ detail: "Enter the academic session and its dates." }, 400);
  const existing = existingId
    ? await db.prepare("SELECT * FROM academic_years WHERE id = ?").bind(existingId).first<AcademicSessionInput>()
    : null;
  if (existingId && !existing) return c.json({ detail: "Academic session not found." }, 404);
  const { name, starts_on: starts, ends_on: ends, is_active: active } = { ...existing, ...body };
  if (!isCalendarDate(starts) || !isCalendarDate(ends) || starts >= ends) {
    return c.json({ detail: "Enter valid dates with the start before the end of the academic session." }, 400);
  }
  const startYear = Number(starts.slice(0, 4));
  const fullLabel = `${startYear}-${startYear + 1}`;
  const label = `${startYear}-${String(startYear + 1).slice(-2)}`;
  const submittedLabel = typeof name === "string" ? name.trim().replace(/[–—]/g, "-") : "";
  if (submittedLabel !== label && submittedLabel !== fullLabel) {
    return c.json({ detail: `Use ${label} as the session name for these start dates.` }, 400);
  }
  if (existing && existing.starts_on.slice(0, 4) !== starts.slice(0, 4)) {
    return c.json({ detail: "Create a separate session to change the starting calendar year." }, 409);
  }
  const id = existingId ?? crypto.randomUUID();
  const overlap = await db.prepare("SELECT id FROM academic_years WHERE id <> ? AND starts_on <= ? AND ends_on >= ? LIMIT 1")
    .bind(id, ends, starts).first();
  if (overlap) return c.json({ detail: "These dates overlap an existing academic session." }, 409);
  const isActive = active === true || active === 1 ? 1 : 0;
  const save = existing
    ? db.prepare("UPDATE academic_years SET name = ?, starts_on = ?, ends_on = ?, is_active = ? WHERE id = ? RETURNING *")
    : db.prepare("INSERT INTO academic_years (name, starts_on, ends_on, is_active, id) VALUES (?, ?, ?, ?, ?) RETURNING *");
  const statements = isActive ? [db.prepare("UPDATE academic_years SET is_active = 0 WHERE is_active = 1 AND id <> ?").bind(id)] : [];
  statements.push(save.bind(label, starts, ends, isActive, id));
  try {
    const results = await db.batch(statements);
    return c.json(results.at(-1)?.results[0], existing ? 200 : 201);
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE")) {
      return c.json({ detail: "This academic session already exists." }, 409);
    }
    throw error;
  }
}

api.post("/academic-years", requireRole("ADMIN"), (c) => saveAcademicSession(c));
api.post("/academic-years/", requireRole("ADMIN"), (c) => saveAcademicSession(c));
api.patch("/academic-years/:id/", requireRole("ADMIN"), (c) => saveAcademicSession(c, c.req.param("id")));
api.put("/academic-years/:id/", requireRole("ADMIN"), (c) => saveAcademicSession(c, c.req.param("id")));
api.delete("/academic-years/:id/", requireRole("ADMIN"), async (c) => {
  const id = c.req.param("id");
  const result = await c.env.DB.prepare(`
    DELETE FROM academic_years WHERE id = ? AND is_active = 0
      AND NOT EXISTS (SELECT 1 FROM semesters WHERE academic_year_id = ?)
      AND NOT EXISTS (SELECT 1 FROM cohorts WHERE entering_academic_year_id = ?)
      AND NOT EXISTS (SELECT 1 FROM published_curricula WHERE academic_year_id = ?)
  `).bind(id, id, id, id).run();
  if (!result.meta.changes) return c.json({ detail: "Only unused, inactive sessions can be deleted." }, 409);
  return c.body(null, 204);
});

const ayRoute = crudRoute("academic_years", ["name", "starts_on", "ends_on", "is_active"], ["is_active"], true);
api.route("/academic-years", ayRoute);
api.route("/academic-years/", ayRoute);

api.post("/academic-years/:id/rollover/", requireRole("ADMIN"), async (c) => {
  const targetAyId = c.req.param("id");
  try {
    const targetAy = await c.env.DB.prepare("SELECT * FROM academic_years WHERE id = ?").bind(targetAyId).first<any>();
    if (!targetAy) return c.json({ detail: "Not found." }, 404);

    const priorYear = await c.env.DB.prepare("SELECT * FROM academic_years WHERE starts_on < ? ORDER BY starts_on DESC LIMIT 1").bind(targetAy.starts_on).first<any>();
    if (!priorYear) {
      return c.json({ message: "No prior academic year to clone from", semesters_cloned: 0, courses_cloned: 0 });
    }

    const priorSemesters = await c.env.DB.prepare("SELECT * FROM semesters WHERE academic_year_id = ?").bind(priorYear.id).all<any>();
    
    let semestersCloned = 0;
    let coursesCloned = 0;

    for (const priorSem of priorSemesters.results ?? []) {
      const newSemId = crypto.randomUUID();
      const semResult = await c.env.DB.prepare(`
        INSERT INTO semesters (id, department_id, academic_year_id, number, title, ordinance)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(department_id, academic_year_id, number) WHERE academic_year_id IS NOT NULL DO NOTHING
        RETURNING *
      `).bind(newSemId, priorSem.department_id, targetAy.id, priorSem.number, priorSem.title, priorSem.ordinance).first<any>();

      if (!semResult) continue; // Skip if conflict
      const insertedSemId = semResult.id;
      semestersCloned++;

      const priorCourses = await c.env.DB.prepare("SELECT * FROM courses WHERE semester_id = ?").bind(priorSem.id).all<any>();
      
      for (const origCourse of priorCourses.results ?? []) {
        const newCourseId = crypto.randomUUID();
        await c.env.DB.prepare(`
          INSERT INTO courses (
            id, semester_id, code, title, course_type,
            lecture_hours, tutorial_hours, practical_hours, self_learning_hours,
            lecture_credits, tutorial_credits, practical_credits, credits,
            internal_marks, external_marks, duration_hours, passing_marks,
            objectives, pre_requisites, syllabus_intro, online_resources, section_order,
            status, faculty_user_id, approved_by_user_id
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            'DRAFT', NULL, NULL
          )
        `).bind(
          newCourseId, insertedSemId, origCourse.code, origCourse.title, origCourse.course_type,
          origCourse.lecture_hours, origCourse.tutorial_hours, origCourse.practical_hours, origCourse.self_learning_hours,
          origCourse.lecture_credits, origCourse.tutorial_credits, origCourse.practical_credits, origCourse.credits,
          origCourse.internal_marks, origCourse.external_marks, origCourse.duration_hours, origCourse.passing_marks,
          origCourse.objectives, origCourse.pre_requisites, origCourse.syllabus_intro, origCourse.online_resources, origCourse.section_order
        ).run();
        
        coursesCloned++;

        const cloneChild = async (table: string, parentCol: string, origParentId: string, newParentId: string, fields: string[]) => {
          const rows = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE ${parentCol} = ?`).bind(origParentId).all<any>();
          if (!rows.results?.length) return;
          const stmts = rows.results.map(row => {
            const newId = crypto.randomUUID();
            const cols = ["id", parentCol, ...fields].map((column) => `"${column}"`);
            const vals = [newId, newParentId, ...fields.map(f => row[f])];
            const qs = cols.map(() => "?").join(", ");
            return c.env.DB.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${qs})`).bind(...vals);
          });
          await c.env.DB.batch(stmts);
        };

        await cloneChild("course_outcomes", "course_id", origCourse.id, newCourseId, ["code", "description", "bloom_level", "sort_order", "po_map"]);
        await cloneChild("experiments", "course_id", origCourse.id, newCourseId, ["number", "title", "description", "hours"]);
        await cloneChild("course_teaching_components", "course_id", origCourse.id, newCourseId, ["component_type", "hours", "ise_marks", "mse_marks", "ese_min_marks", "ese_max_marks", "total_marks", "credit_points", "sort_order"]);
        await cloneChild("assessment_schemes", "course_id", origCourse.id, newCourseId, ["component", "marks", "description", "sort_order"]);
        await cloneChild("reference_books", "course_id", origCourse.id, newCourseId, ["title", "authors", "publisher", "edition", "year", "is_textbook", "sort_order"]);
        
        const oldModules = await c.env.DB.prepare("SELECT * FROM modules WHERE course_id = ?").bind(origCourse.id).all<any>();
        if (oldModules.results?.length) {
          const modStmts: any[] = [];
          const modMap = new Map();
          for (const m of oldModules.results) {
            const nmId = crypto.randomUUID();
            modMap.set(m.id, nmId);
            modStmts.push(c.env.DB.prepare(`INSERT INTO modules (id, course_id, number, title, contact_hours, content, "references") VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(nmId, newCourseId, m.number, m.title, m.contact_hours, m.content, m.references));
          }
          await c.env.DB.batch(modStmts);

          const topicStmts: any[] = [];
          for (const m of oldModules.results) {
            const nModId = modMap.get(m.id);
            const oldTopics = await c.env.DB.prepare("SELECT * FROM topics WHERE module_id = ?").bind(m.id).all<any>();
            for (const t of oldTopics.results ?? []) {
              topicStmts.push(c.env.DB.prepare(`INSERT INTO topics (id, module_id, title, description, sort_order) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), nModId, t.title, t.description, t.sort_order));
            }
          }
          if (topicStmts.length > 0) {
            const batches = [];
            for (let i = 0; i < topicStmts.length; i += 100) batches.push(topicStmts.slice(i, i + 100));
            for (const b of batches) await c.env.DB.batch(b);
          }
        }
      }
    }

    return c.json({
      message: "Rollover complete",
      source_academic_year: priorYear.name,
      target_academic_year: targetAy.name,
      semesters_cloned: semestersCloned,
      courses_cloned: coursesCloned
    });
  } catch (e: any) {
    console.error("Rollover failed", e);
    return c.json({ detail: "Rollover failed: " + e.message }, 500);
  }
});

const semestersRoute = crudRoute("semesters", ["department_id", "academic_year_id", "number", "title", "ordinance"], ["department_id", "academic_year_id", "number"], true);
api.use("/semesters/*", async (c, next) => {
  if (c.req.method === "GET" || c.req.path.endsWith("/initialize-year/")) return next();
  if (c.get("user").role !== "ADMIN") return c.json({ detail: "Ask an administrator to manage legacy semester records." }, 403);
  const id = c.req.path.split("/").filter(Boolean)[2];
  if (id) {
    const semester = await c.env.DB.prepare("SELECT scheme_id FROM semesters WHERE id = ?").bind(id).first<{ scheme_id: string | null }>();
    if (semester?.scheme_id) return c.json({ detail: "Manage this semester from its scheme." }, 409);
  }
  return next();
});
api.route("/semesters", semestersRoute);
api.route("/semesters/", semestersRoute);

const templatesRoute = crudRoute("curriculum_templates", ["department_id", "name", "html_template", "css", "template_pdf_url", "is_active"], ["department_id", "is_active"], true);
api.route("/curriculum-templates", templatesRoute);
api.route("/curriculum-templates/", templatesRoute);

api.route("/curriculum-schemes", schemesRoutes);
api.route("/curriculum-schemes/", schemesRoutes);
api.route("/cohorts", cohortsRoutes);
api.route("/cohorts/", cohortsRoutes);

api.get("/notifications/", async (c) => {
  const user = c.get("user");
  const rows = await c.env.DB.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC").bind(user.id).all();
  return c.json(rows.results ?? []);
});

api.get("/notifications/:id/", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM notifications WHERE id = ?").bind(id).first<any>();
  if (!row) return c.json({ detail: "Not found." }, 404);
  if (row.user_id !== user.id) return c.json({ detail: "Permission denied." }, 403);
  return c.json(row);
});

api.post("/notifications/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<any>();
  const targetUserId = body.user_id ?? user.id;
  
  if (targetUserId !== user.id && !isAcademicAdmin(user)) {
    return c.json({ detail: "Permission denied." }, 403);
  }
  
  const id = crypto.randomUUID();
  const row = await c.env.DB.prepare(`
    INSERT INTO notifications (id, user_id, title, body, link, is_read)
    VALUES (?, ?, ?, ?, ?, 0) RETURNING *
  `).bind(id, targetUserId, body.title ?? "", body.body ?? "", body.link ?? "").first<any>();
  
  return c.json(row, 201);
});

api.patch("/notifications/:id/", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM notifications WHERE id = ?").bind(id).first<any>();
  if (!row) return c.json({ detail: "Not found." }, 404);
  if (row.user_id !== user.id) return c.json({ detail: "Permission denied." }, 403);
  
  const body = await c.req.json<any>();
  const isRead = body.is_read !== undefined ? (body.is_read ? 1 : 0) : row.is_read;
  
  const updated = await c.env.DB.prepare(`
    UPDATE notifications
    SET is_read = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? RETURNING *
  `).bind(isRead, id).first<any>();
  
  return c.json(updated);
});

api.put("/notifications/:id/", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM notifications WHERE id = ?").bind(id).first<any>();
  if (!row) return c.json({ detail: "Not found." }, 404);
  if (row.user_id !== user.id) return c.json({ detail: "Permission denied." }, 403);
  
  const body = await c.req.json<any>();
  const isRead = body.is_read !== undefined ? (body.is_read ? 1 : 0) : row.is_read;
  const title = body.title !== undefined ? body.title : row.title;
  const bodyText = body.body !== undefined ? body.body : row.body;
  const link = body.link !== undefined ? body.link : row.link;
  
  const updated = await c.env.DB.prepare(`
    UPDATE notifications
    SET is_read = ?, title = ?, body = ?, link = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? RETURNING *
  `).bind(isRead, title, bodyText, link, id).first<any>();
  
  return c.json(updated);
});

api.delete("/notifications/:id/", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM notifications WHERE id = ?").bind(id).first<any>();
  if (!row) return c.json({ detail: "Not found." }, 404);
  if (row.user_id !== user.id) return c.json({ detail: "Permission denied." }, 403);
  
  await c.env.DB.prepare("DELETE FROM notifications WHERE id = ?").bind(id).run();
  return c.body(null, 204);
});

api.get("/courses/", cacheMiddleware(60), async (c) => {
  const user = c.get("user") as AuthUser;
  const query = Object.fromEntries(new URL(c.req.url).searchParams);
  // Server-side scoping mirrors what each role is allowed to open.
  if (user.is_superuser !== 1 && user.role === "HOD") {
    query.department_id = user.department_id ?? "__no_department__";
  } else if (user.is_superuser !== 1 && user.role !== "ADMIN") {
    query.faculty_user_id = user.id;
  }
  return c.json(await new CoursesRepository(c.env.DB).list(query));
});
api.post("/courses/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<any>();

  // Scheme-based shell creation (Phase 2)
  if (body.scheme_id) {
    if (user.role !== "ADMIN" && user.role !== "HOD") {
      return c.json({ detail: "Permission denied." }, 403);
    }
    const scheme = await SchemesRepository.get(c.env.DB, body.scheme_id);
    if (!scheme) return c.json({ detail: "Scheme not found." }, 404);
    if (!await canAuthorScheme(c.env.DB, user, scheme.id, scheme.department_id)) {
      return c.json({ error: "DEPARTMENT_MISMATCH", detail: "Department mismatch." }, 403);
    }

    const vertical = body.vertical as Vertical;
    const subVertical = body.sub_vertical as SubVertical;
    if (!vertical || !VERTICAL_SUBVERTICALS[vertical] || !subVertical || !VERTICAL_SUBVERTICALS[vertical].includes(subVertical)) {
      return c.json({ error: "INVALID_SUBVERTICAL", detail: "Invalid vertical or sub_vertical selection." }, 400);
    }

    const semesterNumber = Number(body.semester_number);
    const semester = await c.env.DB
      .prepare("SELECT * FROM semesters WHERE scheme_id = ? AND number = ?")
      .bind(body.scheme_id, semesterNumber)
      .first<any>();
    if (!semester) return c.json({ detail: "Semester not found." }, 404);

    const components = body.components as TeachingComponentInput[];
    if (!components || !Array.isArray(components) || components.length === 0) {
      return c.json({ error: "NO_COMPONENTS", detail: "At least one teaching component is required." }, 400);
    }

    const dept = await c.env.DB
      .prepare("SELECT code FROM departments WHERE id = ?")
      .bind(scheme.department_id)
      .first<{ code: string }>();
    const programCode = dept?.code || "EC";

    let code = body.code ? String(body.code).trim() : "";
    let codeIsCustom = 0;
    if (code) {
      codeIsCustom = 1;
    } else {
      code = await generateCourseCode(c.env.DB, {
        scheme_id: body.scheme_id,
        scheme_year_code: scheme.scheme_year_code,
        sub_vertical: subVertical,
        semester_number: semesterNumber,
        program_code: programCode,
      });
    }

    const collision = await c.env.DB
      .prepare("SELECT 1 FROM courses c JOIN semesters s ON c.semester_id = s.id WHERE s.scheme_id = ? AND c.code = ? COLLATE NOCASE")
      .bind(body.scheme_id, code)
      .first();
    if (collision) {
      return c.json({ error: "CODE_TAKEN", detail: "Course code already exists in this scheme." }, 409);
    }

    const totalCredits = components.reduce((acc, comp) => acc + (Number(comp.credit_points) || 0), 0);
    const newCourseId = crypto.randomUUID();
    const now = new Date().toISOString();

    await c.env.DB
      .prepare(
        `INSERT INTO courses (
          id, semester_id, code, code_is_custom, title, course_type, status,
          faculty_user_id, vertical, sub_vertical, total_credits, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', NULL, ?, ?, ?, ?, ?)`
      )
      .bind(
        newCourseId,
        semester.id,
        code,
        codeIsCustom,
        body.title || "Untitled Course",
        body.course_type || "THEORY",
        vertical,
        subVertical,
        totalCredits,
        now,
        now
      )
      .run();

    await TeachingComponentsRepository.replaceForCourse(c.env.DB, newCourseId, components);
    await generateReviewLinkIfMissing(c.env.DB, newCourseId);
    await createCourseVersion(c.env.DB, newCourseId, user, "Course shell created");

    const createdCourse = await new CoursesRepository(c.env.DB).detail(newCourseId);
    return c.json(createdCourse, 201);
  }

  // Legacy fallback creation
  if (!isAcademicAdmin(user)) return c.json({ detail: "Permission denied." }, 403);
  if (!body.faculty_user_id) return c.json({ error: "TEACHER_REQUIRED" }, 400);
  const semester = await c.env.DB.prepare("SELECT department_id, scheme_id FROM semesters WHERE id = ?").bind(body.semester_id ?? body.semester).first<any>();
  const teacher = await c.env.DB.prepare("SELECT department_id, role, is_active FROM profiles WHERE id = ?").bind(body.faculty_user_id).first<any>();
  if (!teacher || teacher.role !== "FACULTY" || !teacher.is_active) return c.json({ error: "TEACHER_INVALID" }, 400);
  if (!semester || teacher.department_id !== semester.department_id) return c.json({ error: "TEACHER_DEPARTMENT_MISMATCH" }, 400);
  if (semester.scheme_id) return c.json({ detail: "Add this subject from the scheme's catalog workspace." }, 409);
  if (!isDepartmentAdmin(user, semester.department_id)) {
    return c.json({ detail: "Permission denied." }, 403);
  }
  const course = await new CoursesRepository(c.env.DB).create(body);
  await generateReviewLinkIfMissing(c.env.DB, course.id);
  await createCourseVersion(c.env.DB, course.id, user, "Course created");
  return c.json(course, 201);
});

api.get("/courses/:id", cacheMiddleware(30), async (c) => handleGetCourse(c));
api.get("/courses/:id/", cacheMiddleware(30), async (c) => handleGetCourse(c));

async function handleGetCourse(c: any) {
  const id = c.req.param("id");
  const access = await requireCourseView(c, id);
  if (access.response) return access.response;
  const course = await new CoursesRepository(c.env.DB).detail(id);
  return course ? c.json(course) : c.json({ detail: "Not found." }, 404);
}

api.patch("/courses/:id/shell", requireRole("ADMIN", "HOD"), async (c) => {
  const user = c.get("user");
  const courseId = c.req.param("id") as string;
  const body = (await c.req.json()) as any;

  const course = await c.env.DB
    .prepare(
      `SELECT c.*, s.scheme_id, s.department_id
       FROM courses c
       JOIN semesters s ON c.semester_id = s.id
       WHERE c.id = ?`
    )
    .bind(courseId)
    .first<any>();

  if (!course) return c.json({ detail: "Course not found." }, 404);

  if (!course.scheme_id || !await canAuthorScheme(c.env.DB, user, course.scheme_id, course.department_id)) {
    return c.json({ error: "DEPARTMENT_MISMATCH", detail: "Department mismatch." }, 403);
  }
  if (!canEditSyllabus(course.status) || await isCourseInLatestCatalog(c.env.DB, course.scheme_id, courseId)) {
    return c.json({ detail: "This subject shell is locked because it is in use or already released." }, 409);
  }

  const updates: string[] = [];
  const params: any[] = [];

  if (body.title !== undefined) {
    updates.push("title = ?");
    params.push(body.title);
  }
  if (body.vertical !== undefined) {
    updates.push("vertical = ?");
    params.push(body.vertical);
  }
  if (body.sub_vertical !== undefined) {
    updates.push("sub_vertical = ?");
    params.push(body.sub_vertical);
  }
  if (body.code !== undefined && (course.code_is_custom === 1 || body.code_is_custom === 1)) {
    updates.push("code = ?");
    params.push(body.code);
    updates.push("code_is_custom = 1");
  }

  if (body.components && Array.isArray(body.components)) {
    await TeachingComponentsRepository.replaceForCourse(c.env.DB, courseId, body.components);
    const totalCredits = (body.components as TeachingComponentInput[]).reduce((sum, comp) => sum + (Number(comp.credit_points) || 0), 0);
    updates.push("total_credits = ?");
    params.push(totalCredits);
  }

  if (course.status !== "DRAFT") {
    try {
      await c.env.DB
        .prepare(
          `INSERT INTO audit_logs (user_id, method, path, status_code, user_agent, created_at)
           VALUES (?, 'PATCH', ?, 200, ?, ?)`
        )
        .bind(
          user.id,
          `/courses/${courseId}/shell`,
          `Shell edited on ${course.status} course`,
          new Date().toISOString()
        )
        .run();
    } catch (e) {
      console.warn("Audit log insert failed:", e);
    }
  }

  const now = new Date().toISOString();
  updates.push("updated_at = ?");
  params.push(now);

  if (updates.length > 0) {
    await c.env.DB
      .prepare(`UPDATE courses SET ${updates.join(", ")} WHERE id = ?`)
      .bind(...params, courseId)
      .run();
  }

  await createCourseVersion(c.env.DB, courseId, user, "Course shell updated");
  const detail = await new CoursesRepository(c.env.DB).detail(courseId);
  return c.json(detail);
});

api.put("/courses/:id/", async (c) => updateCourse(c));
api.patch("/courses/:id/", async (c) => updateCourse(c));

const handleAssignFaculty = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  const body = ((await c.req.json().catch(() => ({}))) || {}) as any;
  const facultyUserId = body.faculty_user_id !== undefined ? body.faculty_user_id : null;
  const courseId = c.req.param("id") as string;

  const courseRow = await c.env.DB
    .prepare("SELECT c.semester_id, s.department_id, s.scheme_id, s.number AS semester_number, s.is_unlocked FROM courses c JOIN semesters s ON c.semester_id = s.id WHERE c.id = ?")
    .bind(courseId)
    .first<any>();

  if (!courseRow) {
    return c.json({ detail: "Course not found." }, 404);
  }

  if (!isDepartmentAdmin(c.get("user"), courseRow.department_id)) {
    return c.json({ detail: "Permission denied." }, 403);
  }

  if (courseRow.scheme_id && courseRow.is_unlocked === 0) {
    return c.json({ error: "SEMESTER_LOCKED", detail: "This semester isn't unlocked yet." }, 400);
  }

  if (facultyUserId) {
    const blocking = await catalogWorkBlocker(c.env.DB, courseRow.scheme_id, courseRow.semester_number, courseId);
    if (blocking) return c.json({ detail: blocking }, 409);
    const teacher = await c.env.DB.prepare("SELECT department_id, role, is_active FROM profiles WHERE id = ?").bind(facultyUserId).first<any>();
    if (!teacher || teacher.role !== "FACULTY" || !teacher.is_active) return c.json({ error: "TEACHER_INVALID" }, 400);
    if (teacher.department_id !== courseRow.department_id) return c.json({ error: "TEACHER_DEPARTMENT_MISMATCH" }, 400);
  }

  const course = (await c.env.DB
    .prepare("UPDATE courses SET faculty_user_id = ? WHERE id = ? RETURNING *")
    .bind(facultyUserId, courseId)
    .first()) as any;

  await generateReviewLinkIfMissing(c.env.DB, course.id);
  return c.json(course);
};

api.patch("/courses/:id/assign-faculty", requireRole("ADMIN", "HOD"), handleAssignFaculty);
api.patch("/courses/:id/assign-faculty/", requireRole("ADMIN", "HOD"), handleAssignFaculty);

const handlePreviousMatches = async (c: any) => {
  const id = c.req.param("id") as string;
  const access = await requireCourseView(c, id);
  if (access.response) return access.response;
  const matches = await findPreviousMatches(c.env.DB, id);
  return c.json({ matches });
};

api.get("/courses/:id/previous-matches", handlePreviousMatches);
api.get("/courses/:id/previous-matches/", handlePreviousMatches);

api.post("/courses/:id/copy-from/:previousCourseId", async (c) => handleCopyFrom(c));
api.post("/courses/:id/copy-from/:previousCourseId/", async (c) => handleCopyFrom(c));

async function handleCopyFrom(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const user = c.get("user");
  const targetCourseId = c.req.param("id") as string;
  const previousCourseId = c.req.param("previousCourseId") as string;

  const targetCourse = await c.env.DB
    .prepare("SELECT c.*, s.department_id FROM courses c JOIN semesters s ON c.semester_id = s.id WHERE c.id = ?")
    .bind(targetCourseId)
    .first<any>();

  if (!targetCourse) return c.json({ detail: "Course not found." }, 404);

  const canCopy =
    user.role === "ADMIN" ||
    (user.role === "HOD" && user.department_id === targetCourse.department_id) ||
    (targetCourse.faculty_user_id && targetCourse.faculty_user_id === user.id);

  if (!canCopy) {
    return c.json({ error: "NOT_ASSIGNED", detail: "You are not assigned to author this course." }, 403);
  }
  const targetScope = await loadCourseScope(c.env.DB, targetCourseId);
  const catalogBlock = targetScope && await catalogWorkBlocker(c.env.DB, targetScope.scheme_id, targetScope.semester_number, targetCourseId);
  if (catalogBlock) return c.json({ detail: catalogBlock }, 409);

  const matches = await findPreviousMatches(c.env.DB, targetCourseId);
  const isValidMatch = matches.some((m) => m.course_id === previousCourseId);
  if (!isValidMatch) {
    return c.json({ error: "NOT_A_VALID_MATCH", detail: "Target course cannot be copied from this source course." }, 400);
  }

  if (targetCourse.status !== "DRAFT") {
    return c.json({ error: "ALREADY_STARTED", detail: "Cannot copy into a course that has progressed beyond DRAFT." }, 409);
  }

  await copyDetailedContent(c.env.DB, targetCourseId, previousCourseId, user.id);
  const updated = await new CoursesRepository(c.env.DB).detail(targetCourseId);
  return c.json(updated);
}

const PREVIOUS_SUBJECTS: Record<string, Array<{ code: string; title: string; course_type: string; credits: number; semester: number }>> = {
  "CE": [
    { code: "25BSC12CE05", title: "Discrete Mathematics and Graph Theory", course_type: "THEORY", credits: 2, semester: 3 },
    { code: "25PCC12CE05", title: "Computer Organization and Architecture", course_type: "THEORY_LAB", credits: 3, semester: 3 },
    { code: "25PCC12CE06", title: "Data Structures", course_type: "THEORY_LAB", credits: 4, semester: 3 },
    { code: "25PCC12CE07", title: "Object Oriented Programming with JAVA", course_type: "LAB", credits: 1, semester: 3 },
    { code: "25OE13CE11", title: "Law for Engineers", course_type: "THEORY", credits: 2, semester: 3 },
    { code: "25OE13CE12", title: "Financial Planning, Taxation and Investment", course_type: "THEORY", credits: 2, semester: 3 },
    { code: "25VEC12CE01", title: "Human Values and Professional Ethics", course_type: "THEORY", credits: 2, semester: 3 },
    { code: "25CEP12CE01", title: "Community Engagement Project", course_type: "PROJECT", credits: 2, semester: 3 },
    { code: "25BSC12CE06", title: "Linear Algebra and Business Statistics", course_type: "THEORY", credits: 2, semester: 4 },
    { code: "25PCC12CE08", title: "Database Management Systems", course_type: "THEORY_LAB", credits: 3, semester: 4 },
    { code: "25PCC12CE09", title: "Analysis of Algorithm", course_type: "THEORY_LAB", credits: 4, semester: 4 },
    { code: "25PCC12CE010", title: "Operating Systems", course_type: "THEORY_LAB", credits: 3, semester: 4 },
    { code: "25OE13CE21", title: "Emerging Technology and Law", course_type: "THEORY", credits: 2, semester: 4 },
    { code: "25OE13CE22", title: "Principles of Management", course_type: "THEORY", credits: 2, semester: 4 },
    { code: "25VSE12CE03", title: "Full Stack Development", course_type: "LAB", credits: 2, semester: 4 },
    { code: "25EEM12CE02", title: "Technology Entrepreneurship", course_type: "THEORY", credits: 2, semester: 4 },
    { code: "25VEC12CE02", title: "Technology Innovation for Sustainable Development", course_type: "THEORY", credits: 2, semester: 4 },
    { code: "25PCC13CE11", title: "Cryptography and System Security", course_type: "THEORY_LAB", credits: 3, semester: 5 },
    { code: "25PCC13CE12", title: "Theory of Computer Science", course_type: "THEORY_LAB", credits: 3, semester: 5 },
    { code: "25PCC13CE13", title: "System Programming and Compiler construction", course_type: "THEORY_LAB", credits: 3, semester: 5 },
    { code: "25PCC13CE14", title: "Data Warehousing and Mining", course_type: "THEORY_LAB", credits: 3, semester: 5 },
    { code: "25VSE13CE04", title: "Cloud Computing Lab", course_type: "LAB", credits: 2, semester: 5 },
    { code: "25PCC13CE15", title: "Distributed Computing", course_type: "THEORY_LAB", credits: 3, semester: 6 },
    { code: "25PCC13CE16", title: "Software Engineering", course_type: "THEORY_LAB", credits: 3, semester: 6 },
    { code: "25PCC13CE17", title: "Artificial Intelligence Lab", course_type: "LAB", credits: 1, semester: 6 },
    { code: "25PCC13CE18", title: "Mini Project", course_type: "PROJECT", credits: 1, semester: 6 },
    { code: "25PCC13CE19", title: "Mobile App development", course_type: "LAB", credits: 1, semester: 6 },
    { code: "25PCC13CE20", title: "DevOps Lab", course_type: "LAB", credits: 1, semester: 6 },
    { code: "25PCC13CE21", title: "Advanced Microprocessors", course_type: "THEORY_LAB", credits: 3, semester: 6 }
  ],
  "CS": [
    { code: "25CS301", title: "Mathematical Foundations of Computer Science", course_type: "THEORY", credits: 4, semester: 3 },
    { code: "25CS302", title: "Design and Analysis of Algorithms", course_type: "THEORY_LAB", credits: 4, semester: 3 },
    { code: "25CS303", title: "Software Engineering Principles", course_type: "THEORY", credits: 3, semester: 3 },
    { code: "25CS401", title: "Database Systems and Applications", course_type: "THEORY_LAB", credits: 4, semester: 4 },
    { code: "25CS402", title: "Computer Networks", course_type: "THEORY_LAB", credits: 4, semester: 4 }
  ],
  "EC": [
    { code: "25EC301", title: "Electronic Devices and Circuits", course_type: "THEORY_LAB", credits: 4, semester: 3 },
    { code: "25EC302", title: "Digital System Design", course_type: "THEORY_LAB", credits: 3, semester: 3 },
    { code: "25EC401", title: "Microcontrollers and Embedded Systems", course_type: "THEORY_LAB", credits: 4, semester: 4 },
    { code: "25EC402", title: "Signals and Systems", course_type: "THEORY", credits: 3, semester: 4 }
  ],
  "ME": [
    { code: "25ME301", title: "Thermodynamics", course_type: "THEORY", credits: 3, semester: 3 },
    { code: "25ME302", title: "Strength of Materials", course_type: "THEORY_LAB", credits: 4, semester: 3 },
    { code: "25ME401", title: "Fluid Mechanics and Machinery", course_type: "THEORY_LAB", credits: 4, semester: 4 },
    { code: "25ME402", title: "Manufacturing Processes", course_type: "THEORY_LAB", credits: 3, semester: 4 }
  ]
};


api.get("/departments/:id/previous-subjects/", async (c) => {
  const deptId = c.req.param("id");
  const dept = await c.env.DB.prepare("SELECT code FROM departments WHERE id = ?").bind(deptId).first<any>();
  if (!dept) return c.json({ detail: "Department not found." }, 404);

  const subjects = PREVIOUS_SUBJECTS[dept.code] || [];
  return c.json(subjects);
});

api.post("/semesters/initialize-year/", requireRole("ADMIN", "HOD"), async (c) => {
  const user = c.get("user") as AuthUser;
  const body = await readJsonBody<{ department_id: string; academic_year_id: string; year_of_study: string }>(c);
  if (!body) return c.json({ detail: "Invalid request body." }, 400);
  const { department_id, academic_year_id, year_of_study } = body;
  if (!isDepartmentAdmin(user, department_id)) {
    return c.json({ detail: "Permission denied." }, 403);
  }
  
  const YEAR_SEM_MAP: Record<string, number[]> = {
    "FE": [1, 2],
    "SE": [3, 4],
    "TE": [5, 6],
    "BE": [7, 8]
  };
  const semNumbers = YEAR_SEM_MAP[year_of_study] || [];
  const createdSems = [];

  for (const num of semNumbers) {
    const semTitle = `Semester ${["I", "II", "III", "IV", "V", "VI", "VII", "VIII"][num - 1]}`;
    let existing = await c.env.DB.prepare("SELECT * FROM semesters WHERE department_id = ? AND academic_year_id = ? AND number = ?")
      .bind(department_id, academic_year_id, num)
      .first<any>();

    if (!existing) {
      const id = crypto.randomUUID();
      existing = await c.env.DB.prepare(`
        INSERT INTO semesters (id, department_id, academic_year_id, number, title, ordinance)
        VALUES (?, ?, ?, ?, ?, '') RETURNING *
      `).bind(id, department_id, academic_year_id, num, semTitle).first<any>();
    }
    createdSems.push(existing);
  }

  return c.json({ semesters: createdSems });
});

api.post("/courses/:id/submit/", async (c) => {
  const id = c.req.param("id");
  const access = await requireCourseEdit(c, id);
  if (access.response) return access.response;
  const blocking = await catalogWorkBlocker(c.env.DB, access.scope!.scheme_id, access.scope!.semester_number, id);
  if (blocking) return c.json({ detail: blocking }, 409);
  const draft = await new CoursesRepository(c.env.DB).detail(id);
  if (!draft) return c.json({ detail: "Course not found." }, 404);
  const missing = missingSyllabusFields(draft);
  if (missing.length) return c.json({ detail: `Complete ${missing.join(", ")} before submitting.`, missing }, 422);
  const [updated] = await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE courses SET status = 'SUBMITTED', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = ? AND updated_at = ? AND faculty_user_id IS ?
    `).bind(id, access.scope!.status, draft.updated_at, access.scope!.faculty_user_id),
    c.env.DB.prepare(`
      INSERT INTO notifications (user_id, title, body, link)
      SELECT id, 'Syllabus to review', ?, ? FROM profiles
      WHERE changes() = 1 AND role = 'HOD' AND is_active = 1 AND department_id = ?
    `).bind(`${draft.code} · ${draft.title}`, `/review?course=${encodeURIComponent(id)}`, access.scope!.department_id),
  ]);
  if (!updated.meta.changes) return c.json({ detail: "This syllabus changed. Reload before submitting." }, 409);
  await createCourseVersion(c.env.DB, id, c.get("user"), "Submitted for review", { ...draft, status: "SUBMITTED" });
  return c.json(await new CoursesRepository(c.env.DB).detail(id));
});

api.post("/courses/:id/reopen/", async (c) => {
  const id = c.req.param("id");
  const admin = c.get("user") as AuthUser;
  if (!isAcademicAdmin(admin)) return c.json({ detail: "Permission denied." }, 403);
  const scope = await loadCourseScope(c.env.DB, id);
  if (!scope) return c.json({ detail: "Not found." }, 404);
  if (!isDepartmentAdmin(admin, scope.department_id)) return c.json({ detail: "Permission denied." }, 403);
  const course = await c.env.DB.prepare("UPDATE courses SET status = 'CHANGES_REQUESTED', approved_by_user_id = NULL, approved_at = NULL WHERE id = ? AND status = 'APPROVED' RETURNING *").bind(id).first<any>();
  if (!course) return c.json({ detail: "Only an approved syllabus can be reopened here." }, 409);
  await createCourseVersion(c.env.DB, course.id, c.get("user"), "Reopened by administrator");
  return c.json(await new CoursesRepository(c.env.DB).detail(course.id));
});

api.get("/courses/:id/review-link/", async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  const course = await c.env.DB.prepare(
    "SELECT share_token, review_pin, review_link_generated_at, faculty_user_id, semester_id FROM courses WHERE id = ?"
  ).bind(id).first<any>();
  if (!course) return c.json({ detail: "Not found" }, 404);
  // Only ADMIN, HOD (same department), or the course's assigned faculty may see the review link + PIN
  if (user.role === "FACULTY" && course.faculty_user_id !== user.id) {
    return c.json({ detail: "Permission denied." }, 403);
  }
  if (user.role === "HOD") {
    const sem = await c.env.DB.prepare("SELECT department_id FROM semesters WHERE id = ?").bind(course.semester_id).first<any>();
    if (!user.department_id || !sem || String(sem.department_id) !== String(user.department_id)) {
      return c.json({ detail: "Permission denied." }, 403);
    }
  }
  if (!course.share_token) return c.json({ detail: "NO_REVIEW_LINK" }, 400);
  const frontendUrl = c.env.FRONTEND_URL ?? "http://localhost:3000";
  const url = `${frontendUrl}/public/review/${course.share_token}`;
  return c.json({ url, pin: course.review_pin, generatedAt: course.review_link_generated_at });
});

api.post("/courses/:id/review-pin/reset/", async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  const course = await c.env.DB.prepare("SELECT share_token, faculty_user_id, semester_id FROM courses WHERE id = ?").bind(id).first<any>();
  if (!course) return c.json({ detail: "Not found" }, 404);
  // Only ADMIN, HOD (same department), or the course's assigned faculty may reset the PIN
  if (user.role === "FACULTY" && course.faculty_user_id !== user.id) {
    return c.json({ detail: "Permission denied." }, 403);
  }
  if (user.role === "HOD") {
    const sem = await c.env.DB.prepare("SELECT department_id FROM semesters WHERE id = ?").bind(course.semester_id).first<any>();
    if (!user.department_id || !sem || String(sem.department_id) !== String(user.department_id)) {
      return c.json({ detail: "Permission denied." }, 403);
    }
  }
  if (!course.share_token) return c.json({ detail: "NO_REVIEW_LINK" }, 400);
  const pin = generatePin();
  await c.env.DB.prepare(
    `UPDATE courses SET review_pin = ?, review_pin_failed_attempts = 0,
     review_pin_locked_until = NULL WHERE id = ?`
  ).bind(pin, id).run();
  return c.json({ pin });
});

api.get("/courses/:id/versions/", async (c) => {
  const id = c.req.param("id");
  const access = await requireCourseView(c, id);
  if (access.response) return access.response;
  const rows = await c.env.DB.prepare(
    `SELECT cv.id, cv.course_id, cv.version_number, cv.change_summary, cv.edited_by_user_id, cv.created_at,
            trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) AS edited_by_name
     FROM course_versions cv
     LEFT JOIN profiles p ON p.id = cv.edited_by_user_id
     WHERE cv.course_id = ?
     ORDER BY cv.version_number DESC`
  ).bind(id).all();
  return c.json(rows.results ?? []);
});

api.post("/courses/:id/compare_versions/", async (c) => {
  const access = await requireCourseView(c, c.req.param("id"));
  if (access.response) return access.response;
  const body = await readJsonBody<{ version_a: string; version_b: string }>(c);
  if (!body) return c.json({ detail: "Invalid request body." }, 400);
  const a = await c.env.DB.prepare("SELECT * FROM course_versions WHERE course_id = ? AND id = ?").bind(c.req.param("id"), body.version_a).first<any>();
  const b = await c.env.DB.prepare("SELECT * FROM course_versions WHERE course_id = ? AND id = ?").bind(c.req.param("id"), body.version_b).first<any>();
  if (!a || !b) return c.json({ detail: "Version not found." }, 404);
  const left = JSON.parse(a.snapshot);
  const right = JSON.parse(b.snapshot);
  return c.json({ version_a: { id: a.id, number: a.version_number, summary: a.change_summary }, version_b: { id: b.id, number: b.version_number, summary: b.change_summary }, changes: diffSnapshots(left, right), left, right });
});

api.get("/courses/:id/compare_previous_year/", async (c) => {
  const courseId = c.req.param("id");
  const access = await requireCourseView(c, courseId);
  if (access.response) return access.response;
  const db = c.env.DB;
  
  // 1. Get the current course details
  const courseRepo = new CoursesRepository(db);
  const currentCourse = await courseRepo.detail(courseId) as any;
  if (!currentCourse) {
    return c.json({ detail: "Course not found." }, 404);
  }
  
  // 2. Fetch the semester details for the current course
  const currentSemester = await db.prepare("SELECT * FROM semesters WHERE id = ?").bind(currentCourse.semester_id).first<any>();
  if (!currentSemester) {
    return c.json({ detail: "Current semester not found." }, 404);
  }
  
  // 3. Fetch current academic year
  const currentAy = await db.prepare("SELECT * FROM academic_years WHERE id = ?").bind(currentSemester.academic_year_id).first<any>();
  if (!currentAy) {
    return c.json({ detail: "Current academic year not found." }, 404);
  }
  
  // 4. Find the most recent prior academic year that has a course with the same code and same department
  const priorCourses = await db.prepare(`
    SELECT c.id, ay.name as academic_year_name, ay.starts_on
    FROM courses c
    JOIN semesters s ON s.id = c.semester_id
    JOIN academic_years ay ON ay.id = s.academic_year_id
    WHERE c.code = ?
      AND s.department_id = ?
      AND ay.starts_on < ?
    ORDER BY ay.starts_on DESC
  `).bind(currentCourse.code, currentSemester.department_id, currentAy.starts_on).all<any>();
  
  const results = priorCourses.results ?? [];
  if (results.length === 0) {
    return c.json({ detail: "No previous year's syllabus found for this course code." }, 404);
  }
  
  // Pick the most recent one
  const prevCourseRow = results[0];
  const prevCourse = await courseRepo.detail(prevCourseRow.id) as any;
  if (!prevCourse) {
    return c.json({ detail: "Failed to load previous year's course details." }, 500);
  }
  
  // 5. Compare current course details with the previous year's course details
  const changes = diffSnapshots(prevCourse, currentCourse);
  
  return c.json({
    current: currentCourse,
    previous: prevCourse,
    previous_academic_year_name: prevCourseRow.academic_year_name,
    changes
  });
});


api.post("/courses/:id/rollback/", async (c) => {
  const id = c.req.param("id");
  const admin = c.get("user") as AuthUser;
  if (!isAcademicAdmin(admin)) return c.json({ detail: "Permission denied." }, 403);
  const scope = await loadCourseScope(c.env.DB, id);
  if (!scope) return c.json({ detail: "Not found." }, 404);
  if (!isDepartmentAdmin(admin, scope.department_id)) return c.json({ detail: "Permission denied." }, 403);
  const body = await readJsonBody<{ version_id: string }>(c);
  if (!body) return c.json({ detail: "Invalid request body." }, 400);
  const version = await c.env.DB.prepare("SELECT * FROM course_versions WHERE course_id = ? AND id = ?").bind(id, body.version_id).first<any>();
  if (!version) return c.json({ detail: "Version not found." }, 404);
  const snapshot = JSON.parse(version.snapshot);
  if (!canEditSyllabus(scope.status)) return c.json({ detail: "Reopen this syllabus before restoring an older draft." }, 409);
  const blocking = await catalogWorkBlocker(c.env.DB, scope.scheme_id, scope.semester_number, scope.id);
  if (blocking) return c.json({ detail: blocking }, 409);
  const bodyToRestore = { ...snapshot, ...snapshot.course };
  if (!await syncCourse(c.env.DB, scope, sanitizeCoursePayload(bodyToRestore, admin, scope))) {
    return c.json({ detail: "The syllabus changed. Reload before restoring a version." }, 409);
  }
  await createCourseVersion(c.env.DB, c.req.param("id"), c.get("user"), `Rolled back to version ${version.version_number}`);
  return c.json(await new CoursesRepository(c.env.DB).detail(c.req.param("id")));
});

api.post("/courses/:id/autosave/", async (c) => {
  const id = c.req.param("id");
  const access = await requireCourseEdit(c, id);
  if (access.response) return access.response;
  const blocking = await catalogWorkBlocker(c.env.DB, access.scope!.scheme_id, access.scope!.semester_number, id);
  if (blocking) return c.json({ detail: blocking }, 409);
  const raw = await readJsonBody<any>(c);
  if (!raw) return c.json({ detail: "Invalid request body." }, 400);
  const data = sanitizeCoursePayload(raw, c.get("user"), access.scope!);
  if (!await syncCourse(c.env.DB, access.scope!, data)) {
    return c.json({ detail: "This syllabus changed. Reload before continuing." }, 409);
  }
  // Read the course once and reuse it as the version snapshot.
  const detail = await new CoursesRepository(c.env.DB).detail(id);
  await createCourseVersion(c.env.DB, id, c.get("user"), data.change_summary ?? "Autosaved draft", detail);
  return c.json({ status: "saved", course: detail });
});

api.get("/reviewer-comments/", async (c) => {
  const user = c.get("user") as AuthUser;
  const query = Object.fromEntries(new URL(c.req.url).searchParams);
  const clauses: string[] = [];
  const params: unknown[] = [];
  for (const column of ["course_id", "section_key", "is_resolved"]) {
    const value = query[column];
    if (value !== undefined && value !== "") {
      clauses.push(`rc.${column} = ?`);
      params.push(value);
    }
  }
  // Unsubmitted external-review drafts are only visible through the PIN-gated public link.
  if (query.status) {
    clauses.push("rc.status = ?");
    params.push(query.status);
  } else {
    clauses.push("rc.status != 'DRAFT'");
  }
  // Same ownership model as course reads: department HOD, assigned faculty, or admin.
  if (user.role === "HOD") {
    clauses.push("s.department_id = ?");
    params.push(user.department_id ?? "");
  } else if (user.is_superuser !== 1 && user.role !== "ADMIN") {
    clauses.push("c.faculty_user_id = ?");
    params.push(user.id);
  }
  const rows = await c.env.DB.prepare(`
    SELECT rc.*
    FROM reviewer_comments rc
    JOIN courses c ON c.id = rc.course_id
    JOIN semesters s ON s.id = c.semester_id
    WHERE ${clauses.join(" AND ")}
    ORDER BY rc.created_at DESC
  `).bind(...params).all();
  return c.json(rows.results ?? []);
});
api.post("/reviewer-comments/", async (c) => {
  const user = c.get("user") as AuthUser;
  if (!isAcademicAdmin(user)) return c.json({ detail: "Permission denied." }, 403);
  const body = await readJsonBody<any>(c);
  if (!body || !body.course_id) return c.json({ detail: "course_id is required." }, 400);
  const scope = await loadCourseScope(c.env.DB, body.course_id);
  if (!scope) return c.json({ detail: "Course not found." }, 404);
  if (!isDepartmentAdmin(user, scope.department_id)) return c.json({ detail: "Permission denied." }, 403);
  const row = await new ReviewerRepository(c.env.DB).create({ ...body, reviewer_user_id: user.id });
  return c.json(row, 201);
});
api.post("/reviewer-comments/:id/resolve/", async (c) => {
  const user = c.get("user") as AuthUser;
  if (!isAcademicAdmin(user)) return c.json({ detail: "Permission denied." }, 403);
  const comment = await c.env.DB.prepare("SELECT id, course_id FROM reviewer_comments WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ id: string; course_id: string }>();
  if (!comment) return c.json({ detail: "Not found." }, 404);
  const scope = await loadCourseScope(c.env.DB, comment.course_id);
  if (!scope) return c.json({ detail: "Course not found." }, 404);
  if (!isDepartmentAdmin(user, scope.department_id)) return c.json({ detail: "Permission denied." }, 403);
  return c.json(await new ReviewerRepository(c.env.DB).update(comment.id, { is_resolved: 1, resolved_by_user_id: user.id, resolved_at: new Date().toISOString() }));
});

api.get("/approval-workflows/", async (c) => {
  const user = c.get("user") as AuthUser;
  const query = Object.fromEntries(new URL(c.req.url).searchParams);
  const clauses: string[] = [];
  const params: unknown[] = [];
  for (const column of ["course_id", "decision", "actor_user_id"]) {
    const value = query[column];
    if (value !== undefined && value !== "") {
      clauses.push(`aw.${column} = ?`);
      params.push(value);
    }
  }
  if (user.role === "HOD") {
    clauses.push("s.department_id = ?");
    params.push(user.department_id ?? "");
  } else if (user.is_superuser !== 1 && user.role !== "ADMIN") {
    clauses.push("c.faculty_user_id = ?");
    params.push(user.id);
  }
  const rows = await c.env.DB.prepare(`
    SELECT aw.*
    FROM approval_workflows aw
    JOIN courses c ON c.id = aw.course_id
    JOIN semesters s ON s.id = c.semester_id
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY aw.created_at DESC
  `).bind(...params).all();
  return c.json(rows.results ?? []);
});
api.post("/approval-workflows/", async (c) => {
  const user = c.get("user") as AuthUser;
  if (!isAcademicAdmin(user)) return c.json({ detail: "Permission denied." }, 403);
  const body = await readJsonBody<{ course: string; decision: WorkflowDecision; note?: string }>(c);
  if (!body || !body.course) return c.json({ detail: "course is required." }, 400);
  const scope = await loadCourseScope(c.env.DB, body.course);
  if (!scope) return c.json({ detail: "Course not found." }, 404);
  if (!isDepartmentAdmin(user, scope.department_id)) {
    return c.json({ detail: "Permission denied." }, 403);
  }
  const blocking = await catalogWorkBlocker(c.env.DB, scope.scheme_id, scope.semester_number, scope.id);
  if (blocking) return c.json({ detail: blocking }, 409);
  const note = typeof body.note === "string" ? body.note.trim() : "";
  const to = reviewTarget(scope.status, body.decision, note);
  if (!to) return c.json({ detail: "Choose a submitted syllabus and include a note when returning it." }, 409);
  const approvedBy = to === "APPROVED" ? user.id : null;
  const approvedAt = approvedBy ? new Date().toISOString() : null;
  const [updated, log] = await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE courses SET status = ?, approved_by_user_id = ?, approved_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = ? AND faculty_user_id IS ?
    `).bind(to, approvedBy, approvedAt, body.course, scope.status, scope.faculty_user_id),
    c.env.DB.prepare(`
      INSERT INTO approval_workflows (course_id, actor_user_id, from_status, to_status, decision, note)
      SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1 RETURNING *
    `).bind(body.course, user.id, scope.status, to, body.decision, note),
    c.env.DB.prepare(`
      INSERT INTO notifications (user_id, title, body, link)
      SELECT faculty_user_id, ?, ?, ? FROM courses
      WHERE changes() = 1 AND id = ? AND faculty_user_id IS NOT NULL
    `).bind(approvedBy ? "Syllabus approved" : "Syllabus returned for changes", note, `/courses/${encodeURIComponent(body.course)}`, body.course),
  ]);
  if (!updated.meta.changes) return c.json({ detail: "The syllabus changed. Reload before reviewing." }, 409);
  const workflow = log.results?.[0];
  await createCourseVersion(c.env.DB, body.course, c.get("user"), `Workflow decision: ${body.decision}`);
  return c.json(workflow, 201);
});

api.get("/published-curricula/", requireRole("HOD", "ADMIN"), async (c) => {
  const user = c.get("user");
  if (user.role === "HOD" && !user.department_id) return c.json([]);
  const department = user.role === "HOD" ? user.department_id : c.req.query("department_id");
  const rows = await c.env.DB.prepare(`
    SELECT id, department_id, academic_year_id, scheme_id, template_id, pdf_url, print_url,
           version_label, render_metrics, year_of_study, hod_approved_at, hod_approved_by, created_at
    FROM published_curricula
    WHERE (? IS NULL OR department_id = ?) ORDER BY created_at DESC
  `).bind(department ?? null, department ?? null).all();
  return c.json(rows.results);
});

api.get("/published-curricula/archive/", requireRole('HOD', 'ADMIN'), async (c) => {
  const user = c.get('user');
  const url = new URL(c.req.url);
  const schemeId = url.searchParams.get("scheme_id");
  const academicYearId = url.searchParams.get("academic_year_id");
  
  let query = `
    SELECT 
      pc.id,
      pc.department_id,
      pc.academic_year_id,
      pc.scheme_id,
      pc.template_id,
      pc.published_by_user_id,
      pc.print_url,
      pc.pdf_url,
      pc.version_label,
      pc.render_metrics,
      pc.year_of_study,
      pc.is_public,
      pc.hod_approved_at,
      pc.hod_approved_by,
      pc.created_at,
      pc.updated_at,
      ay.name as academic_year_name,
      cs.entering_year as scheme_entering_year,
      d.name as department_name,
      d.code as department_code
    FROM published_curricula pc
    LEFT JOIN academic_years ay ON pc.academic_year_id = ay.id
    LEFT JOIN curriculum_schemes cs ON pc.scheme_id = cs.id
    JOIN departments d ON pc.department_id = d.id
  `;
  
  const clauses: string[] = [];
  const params: any[] = [];
  
  if (user.role === 'HOD') {
    clauses.push('pc.department_id = ?');
    params.push(user.department_id ?? "");
  }
  if (schemeId) {
    clauses.push('pc.scheme_id = ?');
    params.push(schemeId);
  } else if (academicYearId) {
    clauses.push('pc.academic_year_id = ?');
    params.push(academicYearId);
  }
  
  if (clauses.length > 0) {
    query += ` WHERE ${clauses.join(' AND ')}`;
  }
  
  query += ' ORDER BY pc.created_at DESC';
  
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  return c.json(rows.results ?? []);
});

api.get("/published-curricula/:id/booklet/", async (c) => {
  const record = await c.env.DB.prepare(`
    SELECT booklet_snapshot FROM published_curricula
    WHERE id = ? AND is_public = 1 AND hod_approved_at IS NOT NULL
  `).bind(c.req.param("id")).first<{ booklet_snapshot: string | null }>();
  if (!record?.booklet_snapshot) return c.json({ detail: "Published booklet not found." }, 404);
  return c.json(JSON.parse(record.booklet_snapshot));
});

api.get("/published-curricula/:id/status/", requireRole("HOD", "ADMIN"), async (c) => {
  const record = await c.env.DB.prepare(`
    SELECT id, department_id, pdf_url, print_url, render_metrics
    FROM published_curricula WHERE id = ?
  `).bind(c.req.param("id")).first<{ department_id: string }>();
  if (!record || !isDepartmentAdmin(c.get("user"), record.department_id)) {
    return c.json({ detail: "Release not found." }, 404);
  }
  return c.json(record);
});

api.post("/published-curricula/:id/retry-render/", requireRole("HOD", "ADMIN"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ detail: "Release not found." }, 404);
  const record = await c.env.DB.prepare(`
    SELECT department_id, academic_year_id, scheme_id, version_label, year_of_study
    FROM published_curricula WHERE id = ? AND booklet_snapshot IS NOT NULL
  `).bind(id).first<{
    department_id: string;
    academic_year_id: string;
    scheme_id: string | null;
    version_label: string;
    year_of_study: string;
  }>();
  if (!record || !isDepartmentAdmin(c.get("user"), record.department_id)) return c.json({ detail: "Release not found." }, 404);
  const updated = await c.env.DB.prepare(`
    UPDATE published_curricula SET render_metrics = json_patch(render_metrics, '{"status":"queued","error":null}')
    WHERE id = ? AND json_extract(render_metrics, '$.status') = 'failed'
  `).bind(id).run();
  if (!updated.meta.changes) return c.json({ detail: "Only a failed render can be retried." }, 409);
  c.executionCtx.waitUntil(generatePdfTask(c.env, id, record.department_id, record.academic_year_id, record.version_label, record.year_of_study, record.scheme_id ?? undefined));
  return c.json({ id, status: "queued" }, 202);
});

api.get("/published-curricula/:id/download/", async (c) => {
  const id = c.req.param("id");
  const record = await c.env.DB.prepare(`
    SELECT print_url, booklet_snapshot IS NOT NULL AS has_snapshot FROM published_curricula
    WHERE id = ? AND is_public = 1 AND hod_approved_at IS NOT NULL
  `).bind(id).first<{ print_url: string; has_snapshot: number }>();
  if (!record) return c.text("PDF not found", 404);
  const cache = (caches as any).default;
  const cacheKey = new Request(c.req.url, { method: "GET" });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  } catch (e) {}

  const key = `published/${id}.pdf`;
  let pdfResponse: Response | null = null;
  
  if (c.env.FILES_KV) {
    const data = await c.env.FILES_KV.get(key, "arrayBuffer");
    if (data) {
      pdfResponse = new Response(data, {
        headers: {
          "Content-Type": "application/pdf",
          "Cache-Control": "public, max-age=3600",
          "Content-Disposition": `attachment; filename="curriculum-${id.replace(/[^A-Za-z0-9_-]/g, "")}.pdf"`,
        },
      });
    }
  }

  if (pdfResponse) {
    try {
      c.executionCtx.waitUntil(cache.put(cacheKey, pdfResponse.clone()));
    } catch (e) {}
    return pdfResponse;
  }

  // Fall back to the print view if no PDF is stored in KV.
  if (record.has_snapshot && record.print_url) {
    return c.redirect(new URL(record.print_url, c.env.FRONTEND_URL ?? "http://localhost:3000").toString());
  }
  
  return c.text("PDF not found", 404);
});

api.post("/published-curricula/publish/", async (c) => {
  const publisher = c.get("user");
  const body = await readJsonBody<{
    department: string;
    academic_year: string;
    scheme_id?: string;
    template?: string;
    year_of_study: YearOfStudy;
    version_label: string;
  }>(c);
  if (!body || typeof body.department !== "string" || typeof body.academic_year !== "string" ||
      (body.template !== undefined && typeof body.template !== "string") || typeof body.version_label !== "string" ||
      !Object.hasOwn(PAIR_SEMESTERS, body.year_of_study) ||
      (body.scheme_id !== undefined && typeof body.scheme_id !== "string")) {
    return c.json({ detail: "Select a program, academic session, study year, and revision." }, 400);
  }
  if (!isDepartmentAdmin(publisher, body.department)) return c.json({ detail: "Permission denied." }, 403);

  const db = c.env.DB;
  const label = body.version_label.trim();
  if (!label || label.length > 80) return c.json({ detail: "Enter a revision label of 1 to 80 characters." }, 400);
  const academicYear = await db.prepare("SELECT id, name, starts_on FROM academic_years WHERE id = ?")
    .bind(body.academic_year).first<{ id: string; name: string; starts_on: string }>();
  if (!academicYear) return c.json({ detail: "Academic session not found." }, 404);
  const scheme = body.scheme_id ? await SchemesRepository.get(db, body.scheme_id) : null;
  if (body.scheme_id && !scheme) return c.json({ detail: "Scheme not found." }, 404);
  if (scheme && String(scheme.department_id) !== String(body.department)) {
    return c.json({ detail: "The scheme does not belong to the selected program." }, 400);
  }
  if (scheme) {
    const [semester] = PAIR_SEMESTERS[body.year_of_study];
    const blocking = await catalogWorkBlocker(db, scheme.id, semester);
    if (blocking) return c.json({ detail: blocking }, 409);
    const entry = await db.prepare(`
      SELECT ay.starts_on FROM cohort_schemes cs JOIN cohorts b ON b.id = cs.cohort_id
      JOIN academic_years ay ON ay.id = b.entering_academic_year_id WHERE cs.scheme_id = ?
    `).bind(scheme.id).first<{ starts_on: string }>();
    if (entry) {
      const expectedStart = Number(entry.starts_on.slice(0, 4)) + (semester - 1) / 2;
      if (Number(academicYear.starts_on.slice(0, 4)) !== expectedStart) {
        return c.json({ detail: `Choose academic session ${expectedStart}-${String(expectedStart + 1).slice(-2)} for this batch and study year.` }, 409);
      }
    }
  }
  const templateId = body.template || `standard-booklet-${body.department}`;
  if (!body.template) {
    await db.prepare(`
      INSERT INTO curriculum_templates (id, department_id, name, html_template, css)
      VALUES (?, ?, 'Standard curriculum booklet', '', '') ON CONFLICT(id) DO NOTHING
    `).bind(templateId, body.department).run();
  }
  const template = await db.prepare("SELECT department_id, name, html_template, css FROM curriculum_templates WHERE id = ?")
    .bind(templateId).first<{ department_id: string | null; name: string; html_template: string; css: string }>();
  if (!template) return c.json({ detail: "Template not found." }, 404);
  if (template.department_id != null && String(template.department_id) !== body.department) {
    return c.json({ detail: "Select a template for this program." }, 400);
  }

  let booklet;
  try {
    booklet = await collectBooklet(db, {
      departmentId: body.department,
      schemeId: scheme?.id,
      academicYearId: academicYear.id,
      yearOfStudy: body.year_of_study,
    });
  } catch (error) {
    if (error instanceof BookletNotReady) {
      return c.json({ detail: error.message, blocking_courses: error.blockingCourses }, 409);
    }
    throw error;
  }
  if (scheme && await getCatalogSchemeAccess(db, scheme.id)) {
    const missing = await db.prepare(`
      SELECT value AS id FROM json_each(?) WHERE NOT EXISTS (
        SELECT 1 FROM catalog_release_items i JOIN catalog_releases r ON r.id = i.release_id
        WHERE i.course_id = value AND i.scheme_id = ?
          AND r.version = (SELECT MAX(v.version) FROM catalog_releases v WHERE v.cohort_id = r.cohort_id)
      ) LIMIT 1
    `).bind(JSON.stringify(booklet.courseIds), scheme.id).first();
    if (missing) return c.json({ detail: "Release every subject in the current catalog before finishing the year." }, 409);
  }

  const id = crypto.randomUUID();
  const approvedAt = new Date().toISOString();
  const printUrl = `/print/final?release_id=${encodeURIComponent(id)}`;
  const renderMetrics = JSON.stringify({ status: "queued", course_count: booklet.courseIds.length });
  const snapshot = JSON.stringify({
    ...booklet.data,
    scheme: scheme ? { id: scheme.id, entering_year: scheme.entering_year, scheme_year_code: scheme.scheme_year_code } : null,
    academic_year_name: academicYear.name,
    revision_label: label,
    approved_at: approvedAt,
    approved_by: [publisher.first_name, publisher.last_name].filter(Boolean).join(" ") || publisher.role,
  });
  const [firstSemester, secondSemester] = PAIR_SEMESTERS[body.year_of_study];
  const matchingSemesters = scheme ? "s.scheme_id = ?" : "s.scheme_id IS NULL AND s.academic_year_id = ?";

  try {
    const [inserted] = await db.batch([
      db.prepare(`
        INSERT INTO published_curricula (
          id, department_id, academic_year_id, scheme_id, template_id, published_by_user_id,
          print_url, version_label, template_snapshot, render_metrics, year_of_study,
          hod_approved_at, hod_approved_by, booklet_snapshot
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE (
          SELECT count(*) FROM json_each(?) j JOIN courses c ON c.id = json_extract(j.value, '$.id')
          WHERE c.updated_at = json_extract(j.value, '$.updated_at') AND c.status IN ('APPROVED', 'PUBLISHED')
        ) = ? AND (
          SELECT count(*) FROM courses c JOIN semesters s ON s.id = c.semester_id
          WHERE s.department_id = ? AND ${matchingSemesters} AND s.number IN (?, ?)
        ) = ?
      `).bind(
        id, body.department, academicYear.id, scheme?.id ?? null, templateId, publisher.id,
        printUrl, label, JSON.stringify(template), renderMetrics, body.year_of_study, approvedAt,
        publisher.id, snapshot, booklet.draftFingerprint, booklet.courseIds.length,
        body.department, scheme?.id ?? academicYear.id, firstSemester, secondSemester, booklet.courseIds.length,
      ),
      db.prepare(`
        UPDATE courses SET status = 'PUBLISHED'
        WHERE id IN (SELECT value FROM json_each(?))
          AND EXISTS (SELECT 1 FROM published_curricula WHERE id = ?)
      `).bind(JSON.stringify(booklet.courseIds), id),
      db.prepare(`
        UPDATE curriculum_templates SET is_locked = 1
        WHERE id = ? AND EXISTS (SELECT 1 FROM published_curricula WHERE id = ?)
      `).bind(templateId, id),
    ]);
    if (!inserted.meta.changes) return c.json({ detail: "The curriculum changed during compilation. Try again." }, 409);
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint")) {
      return c.json({ detail: "A booklet already uses this revision label for the selected year." }, 409);
    }
    throw error;
  }

  c.executionCtx.waitUntil(generatePdfTask(c.env, id, body.department, academicYear.id, label, body.year_of_study, scheme?.id));
  return c.json({
    id, department_id: body.department, academic_year_id: academicYear.id, scheme_id: scheme?.id ?? null,
    template_id: templateId, print_url: printUrl, pdf_url: "", render_metrics: renderMetrics,
    version_label: label, year_of_study: body.year_of_study, hod_approved_at: approvedAt, created_at: approvedAt,
  }, 202);
});

api.post('/published-curricula/:id/hod-approve/', requireRole('HOD', 'ADMIN'), async (c) => {
  const { id } = c.req.param();
  const user = c.get('user');
  
  // Find the published curriculum
  const curriculum = await c.env.DB.prepare(
    'SELECT * FROM published_curricula WHERE id = ?'
  ).bind(id).first<any>();
  
  if (!curriculum) return c.json({ detail: 'Not found.' }, 404);
  
  // HOD can only approve their own department
  if (user.role === 'HOD' && curriculum.department_id !== user.department_id) {
    return c.json({ detail: 'Permission denied.' }, 403);
  }
  
  if (curriculum.hod_approved_at) return c.json({ status: 'approved' });
  await c.env.DB.prepare(
    'UPDATE published_curricula SET hod_approved_at = ?, hod_approved_by = ? WHERE id = ? AND hod_approved_at IS NULL'
  ).bind(new Date().toISOString(), user.id, id).run();
  
  return c.json({ status: 'approved' });
});

async function requireReviewSession(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  next: Next
) {
  const token = c.req.param("token") as string;
  const auth = c.req.header("Authorization") || "";
  const sessionToken = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const course = await c.env.DB.prepare("SELECT id, share_token FROM courses WHERE share_token = ?")
    .bind(token).first<any>();
  if (!course) return c.json({ error: "TOKEN_INVALID" }, 404);
  if (!sessionToken || !(await verifyReviewSession(c.env.AUTH_JWT_SECRET, sessionToken, course.id, course.share_token))) {
    return c.json({ error: "SESSION_INVALID" }, 401);
  }
  c.set("reviewCourseId", course.id);
  await next();
}

app.post("/public/review/:token/verify/", async (c) => {
  const token = c.req.param("token");
  const body = await readJsonBody<{ pin?: string }>(c);
  if (!body) return c.json({ error: "FEEDBACK_INVALID" }, 400);
  const pin = body.pin;
  const course = await c.env.DB.prepare(
    `SELECT id, code, title, review_pin, review_pin_failed_attempts, review_pin_locked_until
     FROM courses WHERE share_token = ?`
  ).bind(token).first<any>();
  if (!course) return c.json({ error: "TOKEN_INVALID" }, 404);

  // Per-IP throttle so one client cannot exhaust the shared course lockout and
  // deny access to legitimate reviewers.
  const throttleKey = `review-pin:${clientIp(c)}:${token}`;
  const throttledFor = await rateLimitRemaining(c.env.DB, throttleKey);
  if (throttledFor > 0) {
    return c.json({ error: "RATE_LIMITED", retryAfterSeconds: throttledFor }, 429);
  }

  if (isLocked(course)) {
    return c.json({ error: "LOCKED", retryAfterSeconds: lockoutSecondsRemaining(course) }, 429);
  }

  if (!course.review_pin || !timingSafeEqual(String(pin ?? ""), String(course.review_pin))) {
    await recordRateLimitFailure(c.env.DB, throttleKey, 30, LOGIN_WINDOW_MS, LOGIN_LOCK_MS);
    const attempts = (course.review_pin_failed_attempts ?? 0) + 1;
    const lockedUntil =
      attempts >= REVIEW_PIN_CONSTANTS.MAX_ATTEMPTS
        ? new Date(Date.now() + REVIEW_PIN_CONSTANTS.LOCKOUT_MINUTES * 60000).toISOString()
        : null;
    await c.env.DB.prepare(
      "UPDATE courses SET review_pin_failed_attempts = ?, review_pin_locked_until = ? WHERE id = ?"
    ).bind(attempts, lockedUntil, course.id).run();
    if (lockedUntil) return c.json({ error: "LOCKED", retryAfterSeconds: REVIEW_PIN_CONSTANTS.LOCKOUT_MINUTES * 60 }, 429);
    return c.json({ error: "PIN_INVALID", attemptsRemaining: REVIEW_PIN_CONSTANTS.MAX_ATTEMPTS - attempts }, 401);
  }

  await c.env.DB.prepare(
    "UPDATE courses SET review_pin_failed_attempts = 0, review_pin_locked_until = NULL WHERE id = ?"
  ).bind(course.id).run();
  await clearRateLimit(c.env.DB, throttleKey);

  const sessionToken = await signReviewSession(c.env.AUTH_JWT_SECRET, course.id, token);
  return c.json({
    sessionToken,
    expiresAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
    course: { code: course.code, title: course.title },
  });
});

app.get("/public/review/:token/", requireReviewSession, async (c) => {
  const course = await new CoursesRepository(c.env.DB).detail(c.get("reviewCourseId") as string);
  if (!course) return c.json({ detail: "Not found" }, 404);
  return c.json(course);
});

app.get("/public/review/:token/comments/", requireReviewSession, async (c) => {
  const comments = await c.env.DB.prepare(
    "SELECT * FROM reviewer_comments WHERE course_id = ? ORDER BY created_at DESC"
  ).bind(c.get("reviewCourseId") as string).all();
  return c.json(comments.results ?? []);
});

const VALID_SECTION_KEYS = new Set(["overview", "outcomes", "modules", "experiments", "assessment_references"]);

app.post("/public/review/:token/comments/", requireReviewSession, async (c) => {
  const courseId = c.get("reviewCourseId") as string;
  const body = await c.req.json<any>();
  if (!body.reviewer_name || !body.body) {
    return c.json({ detail: "Name and comments are required.", code: "FEEDBACK_INVALID" }, 400);
  }
  const sectionKey = body.section_key && VALID_SECTION_KEYS.has(body.section_key) ? body.section_key : null;
  if (!sectionKey) {
    return c.json({ detail: "Invalid or missing section_key.", code: "FEEDBACK_INVALID" }, 400);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare(`
    INSERT INTO reviewer_comments (id, course_id, section_key, section_label, body, is_external, status, reviewer_name, reviewer_email, created_at)
    VALUES (?, ?, ?, ?, ?, 1, 'DRAFT', ?, ?, ?)
  `).bind(
    id, courseId, sectionKey, body.section_label || sectionKey, body.body, body.reviewer_name, body.reviewer_email ?? null, new Date().toISOString()
  ).run();
  const created = await c.env.DB.prepare("SELECT * FROM reviewer_comments WHERE id = ?").bind(id).first();
  return c.json(created, 201);
});

app.patch("/public/review/:token/comments/:commentId/", requireReviewSession, async (c) => {
  const courseId = c.get("reviewCourseId") as string;
  const commentId = c.req.param("commentId");
  const { body } = await c.req.json<any>();
  const existing = await c.env.DB.prepare(
    "SELECT * FROM reviewer_comments WHERE id = ? AND course_id = ?"
  ).bind(commentId, courseId).first<any>();
  if (!existing) return c.json({ detail: "Not found" }, 404);
  if (existing.status !== "DRAFT") return c.json({ error: "COMMENT_LOCKED" }, 400);
  await c.env.DB.prepare("UPDATE reviewer_comments SET body = ? WHERE id = ?").bind(body, commentId).run();
  return c.json({ ...existing, body });
});

app.delete("/public/review/:token/comments/:commentId/", requireReviewSession, async (c) => {
  const courseId = c.get("reviewCourseId") as string;
  const commentId = c.req.param("commentId");
  const existing = await c.env.DB.prepare(
    "SELECT * FROM reviewer_comments WHERE id = ? AND course_id = ?"
  ).bind(commentId, courseId).first<any>();
  if (!existing) return c.json({ detail: "Not found" }, 404);
  if (existing.status !== "DRAFT") return c.json({ error: "COMMENT_LOCKED" }, 400);
  await c.env.DB.prepare("DELETE FROM reviewer_comments WHERE id = ?").bind(commentId).run();
  return c.json({ deleted: true });
});

app.post("/public/review/:token/submit/", requireReviewSession, async (c) => {
  const courseId = c.get("reviewCourseId") as string;
  const drafts = await c.env.DB.prepare(
    "SELECT id FROM reviewer_comments WHERE course_id = ? AND status = 'DRAFT'"
  ).bind(courseId).all();
  if (!drafts.results.length) return c.json({ error: "NOTHING_TO_SUBMIT" }, 400);

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    "UPDATE reviewer_comments SET status = 'SUBMITTED', submitted_at = ? WHERE course_id = ? AND status = 'DRAFT'"
  ).bind(now, courseId).run();

  const course = await c.env.DB.prepare(
    `SELECT c.code, c.title, c.faculty_user_id, s.department_id
     FROM courses c JOIN semesters s ON s.id = c.semester_id WHERE c.id = ?`
  ).bind(courseId).first<any>();

  const notifyUserIds: string[] = [];
  if (course?.faculty_user_id) notifyUserIds.push(course.faculty_user_id);
  const hods = await c.env.DB.prepare(
    "SELECT id FROM profiles WHERE role = 'HOD' AND department_id = ? AND is_active = 1"
  ).bind(course?.department_id).all<any>();
  for (const h of hods.results ?? []) notifyUserIds.push(h.id);

  const title = `New reviewer comments on ${course?.code ?? ""} — ${course?.title ?? ""}`;
  const bodyText = `${drafts.results.length} review comment(s) submitted.`;
  // One batched round trip instead of one insert per recipient.
  const recipients = Array.from(new Set(notifyUserIds));
  if (recipients.length > 0) {
    await c.env.DB.batch(recipients.map((userId) =>
      c.env.DB.prepare(`
        INSERT INTO notifications (id, user_id, title, body, link, is_read, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?)
      `).bind(crypto.randomUUID(), userId, title, bodyText, `/courses/${courseId}`, now)
    ));
  }

  return c.json({ submittedCount: drafts.results.length });
});

app.onError((err, c) => {
  console.error("Backend error:", err);
  const message = err?.message || "";
  if (message.includes("UNIQUE constraint failed") || message.includes("SQLITE_CONSTRAINT")) {
    return c.json({ detail: "A record with this number/code already exists for this selection." }, 400);
  }
  // Never leak internal SQL/runtime details to the client.
  return c.json({ detail: "An unexpected server error occurred." }, 500);
});

app.route("/api", api);

async function updateCourse(c: any) {
  const id = c.req.param("id");
  const access = await requireCourseEdit(c, id);
  if (access.response) return access.response;
  const blocking = await catalogWorkBlocker(c.env.DB, access.scope.scheme_id, access.scope.semester_number, id);
  if (blocking) return c.json({ detail: blocking }, 409);
  const raw = await readJsonBody<any>(c);
  if (!raw) return c.json({ detail: "Invalid request body." }, 400);
  const body = sanitizeCoursePayload(raw, c.get("user"), access.scope);
  if (!await syncCourse(c.env.DB, access.scope, body)) {
    return c.json({ detail: "This syllabus changed. Reload before continuing." }, 409);
  }
  // Build the version snapshot from the detail we return, avoiding a second
  // full course re-read per update.
  const detail = await new CoursesRepository(c.env.DB).detail(id);
  await createCourseVersion(c.env.DB, id, c.get("user"), body.change_summary ?? "Course updated", detail);
  return c.json(detail);
}

// Status and ownership change through the dedicated workflow endpoints.
const WORKFLOW_FIELDS = [
  "semester_id", "semester",
  "status",
  "faculty_user_id",
  "approved_by_user_id",
  "approved_at",
  "share_token",
  "review_pin",
  "review_pin_failed_attempts",
  "review_pin_locked_until",
  "review_link_generated_at",
];

const CATALOG_FIELDS = [
  "code", "title", "course_type", "code_is_custom", "vertical", "sub_vertical", "total_credits",
  "lecture_hours", "tutorial_hours", "practical_hours", "self_learning_hours",
  "lecture_credits", "tutorial_credits", "practical_credits", "credits",
  "internal_marks", "external_marks", "duration_hours", "passing_marks",
];

function sanitizeCoursePayload(body: Record<string, any>, user: AuthUser, scope: CourseScope): Record<string, any> {
  const clean = { ...body };
  for (const field of WORKFLOW_FIELDS) delete clean[field];
  if (scope.scheme_id || !isAcademicAdmin(user)) {
    for (const field of CATALOG_FIELDS) delete clean[field];
  }
  return clean;
}

function isDepartmentAdmin(user: AuthUser, departmentId: string | number | null | undefined): boolean {
  if (user.is_superuser === 1 || user.role === "ADMIN") return true;
  // D1 returns department ids as numbers while request bodies carry strings.
  return user.role === "HOD" && user.department_id != null && departmentId != null
    && String(user.department_id) === String(departmentId);
}

async function canAuthorScheme(db: D1Database, user: AuthUser, schemeId: string, departmentId: string) {
  if (user.role === "ADMIN" || user.is_superuser === 1) return true;
  if (user.role !== "HOD") return false;
  const catalog = await getCatalogSchemeAccess(db, schemeId);
  return catalog ? catalog.lead_user_id === user.id : isDepartmentAdmin(user, departmentId);
}

async function catalogWorkBlocker(db: D1Database, schemeId: string | null, semester: number, courseId?: string) {
  if (!schemeId) return null;
  const catalog = await getCatalogSchemeAccess(db, schemeId);
  if (!catalog) return null;
  if (!catalog.release_version) return "Release the batch's subject catalog first.";
  if (semester > 2 && catalog.acknowledged_version !== catalog.release_version) {
    return "The department HOD must acknowledge the latest subject catalog before work can continue.";
  }
  if (courseId && !await isCourseInLatestCatalog(db, schemeId, courseId)) {
    return "This subject is not in the latest released catalog.";
  }
  return null;
}

async function syncCourse(db: D1Database, scope: CourseScope, data: any): Promise<boolean> {
  const courseId = scope.id;
  // D1 batches are transactional. Roll back the child writes if another request
  // has saved, reassigned, or submitted the syllabus since its scope was loaded.
  const statements: D1PreparedStatement[] = [
    new CoursesRepository(db).prepareDraftUpdate(courseId, data, scope),
    db.prepare("SELECT CASE WHEN changes() = 1 THEN 1 ELSE json('stale syllabus') END"),
  ];

  const collectSyncStatements = async (
    table: string,
    parentColumn: string,
    parentId: string,
    items: any[] | undefined,
    fields: string[],
    mapItem = (item: any, _i: number) => item
  ) => {
    if (!items) return;
    const naturalKey = table === "course_outcomes" ? "code" : table === "experiments" ? "number" : null;
    const existing = await db.prepare(`
      SELECT id, ${naturalKey ?? "NULL"} AS natural_key FROM ${table} WHERE ${parentColumn} = ?
    `).bind(parentId).all<{ id: string; natural_key: string | number | null }>();
    const existingIds = new Set((existing.results ?? []).map((r) => String(r.id)));
    const idsByKey = new Map(existing.results.filter((row) => row.natural_key != null).map((row) => [String(row.natural_key), row.id]));
    const seen = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = mapItem({ ...items[i] }, i);
      item.id = item.id || (naturalKey && idsByKey.get(String(item[naturalKey]))) || crypto.randomUUID();
      seen.add(String(item.id));

      const columns = [parentColumn, ...fields].filter((field) => field === parentColumn || item[field] !== undefined);
      const values = columns.map((field) => field === parentColumn ? parentId : normalizeValue(item[field]));

      if (existingIds.has(String(item.id))) {
        const assignments = columns.filter((field) => field !== parentColumn).map((field) => `"${field}" = ?`).join(", ");
        statements.push(db.prepare(`UPDATE ${table} SET ${assignments} WHERE id = ?`).bind(...values.slice(1), item.id));
      } else {
        const quotedCols = columns.map((c) => `"${c}"`).join(", ");
        const placeholders = columns.map(() => "?").join(", ");
        statements.push(db.prepare(`INSERT INTO ${table} (id, ${quotedCols}) VALUES (?, ${placeholders})`).bind(item.id, ...values));
      }
    }

    for (const id of existingIds) {
      if (!seen.has(id)) {
        statements.push(db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id));
      }
    }
  };

  // Independent child collections: load their existing id sets concurrently.
  await Promise.all([
    collectSyncStatements("course_outcomes", "course_id", courseId, data.outcomes, ["code", "description", "bloom_level", "sort_order", "po_map"], (item, i) => ({ ...item, sort_order: item.sort_order ?? item.order ?? i + 1 })),
    collectSyncStatements("experiments", "course_id", courseId, data.experiments, ["number", "title", "description", "hours"]),
    collectSyncStatements("assessment_schemes", "course_id", courseId, data.assessments, ["component", "marks", "description", "sort_order"], (item, i) => ({ ...item, sort_order: item.sort_order ?? item.order ?? i + 1 })),
    collectSyncStatements("reference_books", "course_id", courseId, data.reference_books ?? data.references, ["title", "authors", "publisher", "edition", "year", "is_textbook", "sort_order"], (item, i) => ({ ...item, sort_order: item.sort_order ?? item.order ?? i + 1 })),
  ]);

  if (data.modules) {
    const table = "modules";
    const parentColumn = "course_id";
    const parentId = courseId;
    const items = data.modules;
    const fields = ["number", "title", "contact_hours", "content", "references"];

    const existing = await db.prepare(`SELECT id, number FROM ${table} WHERE ${parentColumn} = ?`).bind(parentId).all<{ id: string; number: number }>();
    const existingIds = new Set((existing.results ?? []).map((r) => String(r.id)));
    const idsByNumber = new Map(existing.results.map((row) => [Number(row.number), row.id]));
    const seen = new Set<string>();
    // Module rows must be queued before their topic rows, so topic work is
    // collected concurrently but appended after the module loop.
    const topicJobs: Promise<void>[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = { ...items[i] };
      item.id = item.id || idsByNumber.get(Number(item.number)) || crypto.randomUUID();
      seen.add(String(item.id));

      const columns = [parentColumn, ...fields].filter((field) => field === parentColumn || item[field] !== undefined);
      const values = columns.map((field) => field === parentColumn ? parentId : normalizeValue(item[field]));

      if (existingIds.has(String(item.id))) {
        const assignments = columns.filter((field) => field !== parentColumn).map((field) => `"${field}" = ?`).join(", ");
        statements.push(db.prepare(`UPDATE ${table} SET ${assignments} WHERE id = ?`).bind(...values.slice(1), item.id));
      } else {
        const quotedCols = columns.map((c) => `"${c}"`).join(", ");
        const placeholders = columns.map(() => "?").join(", ");
        statements.push(db.prepare(`INSERT INTO ${table} (id, ${quotedCols}) VALUES (?, ${placeholders})`).bind(item.id, ...values));
      }

      if (item.topics) {
        topicJobs.push(collectSyncStatements("topics", "module_id", item.id, item.topics, ["title", "description", "sort_order"], (topic, tIdx) => ({ ...topic, sort_order: topic.sort_order ?? topic.order ?? tIdx + 1 })));
      }
    }

    await Promise.all(topicJobs);

    for (const id of existingIds) {
      if (!seen.has(id)) {
        statements.push(db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id));
      }
    }
  }

  try {
    await db.batch(statements);
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("malformed JSON")) return false;
    throw error;
  }
}

async function generatePdfTask(env: Env, publishedId: string, departmentId: string, academicYearId: string, versionLabel: string, yearOfStudy?: string, schemeId?: string) {
  console.log(`Processing background PDF generation for publishedId: ${publishedId}`);
  
  try {
    await env.DB.prepare(`
      UPDATE published_curricula
      SET render_metrics = json_patch(render_metrics, ?)
      WHERE id = ?
    `).bind(JSON.stringify({ status: "processing", started_at: new Date().toISOString() }), publishedId).run();

    const frontendUrl = env.FRONTEND_URL ?? "http://localhost:3000";
    const release = await env.DB.prepare("SELECT print_url, booklet_snapshot IS NOT NULL AS has_snapshot FROM published_curricula WHERE id = ?")
      .bind(publishedId).first<{ print_url: string; has_snapshot: number }>();
    const targetUrl = release?.has_snapshot
      ? new URL(release.print_url, frontendUrl).toString()
      : schemeId
      ? `${frontendUrl}/print/final?department=${encodeURIComponent(departmentId)}&scheme_id=${encodeURIComponent(schemeId)}&year_of_study=${encodeURIComponent(yearOfStudy || "FE")}&version=${encodeURIComponent(versionLabel)}`
      : yearOfStudy 
        ? `${frontendUrl}/print/final?department=${encodeURIComponent(departmentId)}&academic_year=${encodeURIComponent(academicYearId)}&year_of_study=${encodeURIComponent(yearOfStudy)}&version=${encodeURIComponent(versionLabel)}`
        : `${frontendUrl}/print/final?department=${encodeURIComponent(departmentId)}&academic_year=${encodeURIComponent(academicYearId)}&version=${encodeURIComponent(versionLabel)}`;

    if (!env.BROWSERLESS_API_TOKEN) {
      console.log("BROWSERLESS_API_TOKEN is not configured. The booklet is available in the print view.");
      await env.DB.prepare(`
        UPDATE published_curricula
        SET pdf_url = ?, render_metrics = json_patch(render_metrics, ?)
        WHERE id = ?
      `).bind("", JSON.stringify({ status: "ready_for_print", mode: "browser-print", completed_at: new Date().toISOString() }), publishedId).run();
      return;
    }

    if (!env.FILES_KV) {
      throw new Error("FILES_KV is required to store rendered PDFs.");
    }

    console.log(`Requesting PDF from Browserless for URL: ${targetUrl}`);

    const headerTemplate = `
      <div style="font-size: 8pt; width: 100%; border-bottom: 0.5pt solid #000; padding-bottom: 4px; margin: 0 12mm; display: flex; align-items: center; justify-content: space-between; font-family: 'Times New Roman', serif;">
        <div style="display: flex; align-items: center;">
          <span style="font-weight: bold; font-size: 9pt;">FR. CONCEICAO RODRIGUES COLLEGE OF ENGINEERING</span>
        </div>
        <div style="text-align: right; font-style: italic; font-size: 7.5pt;">
          Autonomous College affiliated to University of Mumbai
        </div>
      </div>
    `;
    
    const footerTemplate = `
      <div style="font-size: 8pt; width: 100%; margin: 0 12mm; text-align: center; display: flex; justify-content: space-between; font-family: 'Times New Roman', serif; border-top: 0.5pt solid #ccc; padding-top: 4px;">
        <span>Curriculum Handbook - ${versionLabel}</span>
        <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
      </div>
    `;

    const browserlessReq = {
      url: targetUrl,
      options: {
        format: "A4",
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate,
        footerTemplate,
        margin: {
          top: "28mm",
          bottom: "18mm",
          left: "12mm",
          right: "12mm"
        }
      },
      gotoOptions: {
        waitUntil: "networkidle0"
      },
      waitFor: "main[data-fonts-loaded=\"true\"]"
    };

    const response = await fetch(`https://chrome.browserless.io/pdf?token=${env.BROWSERLESS_API_TOKEN}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(browserlessReq)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Browserless API failed with status ${response.status}: ${errorText}`);
    }

    const pdfBuffer = await response.arrayBuffer();
    if (new TextDecoder().decode(pdfBuffer.slice(0, 5)) !== "%PDF-") {
      throw new Error("The renderer returned an invalid PDF.");
    }
    if (pdfBuffer.byteLength > 25 * 1024 * 1024) {
      throw new Error("The rendered PDF exceeds the 25 MiB KV value limit.");
    }

    const pdfKey = `published/${publishedId}.pdf`;
    await env.FILES_KV.put(pdfKey, pdfBuffer);

    const pdfUrl = `/api/published-curricula/${publishedId}/download/`;
    await env.DB.prepare(`
      UPDATE published_curricula
      SET pdf_url = ?, render_metrics = json_patch(render_metrics, ?)
      WHERE id = ?
    `).bind(pdfUrl, JSON.stringify({ status: "completed", completed_at: new Date().toISOString() }), publishedId).run();

    console.log(`Publishing completed successfully for publishedId: ${publishedId}`);
  } catch (err: any) {
    console.error(`Error rendering PDF in background task: ${err.message}`);
    
    await env.DB.prepare(`
      UPDATE published_curricula
      SET render_metrics = json_patch(render_metrics, ?)
      WHERE id = ?
    `).bind(JSON.stringify({ status: "failed", error: err.message, failed_at: new Date().toISOString() }), publishedId).run();
  }
}

const FRONTEND_DYNAMIC_SHELLS: Array<{ pattern: RegExp; shell: string }> = [
  { pattern: /^\/admin\/departments\/[^/]+\/preamble\/?$/, shell: "/admin/departments/_/preamble/index.html" },
  { pattern: /^\/admin\/schemes\/[^/]+\/author\/?$/, shell: "/admin/schemes/_/author/index.html" },
  { pattern: /^\/admin\/schemes\/[^/]+\/unlock\/?$/, shell: "/admin/schemes/_/unlock/index.html" },
  { pattern: /^\/courses\/[^/]+\/?$/, shell: "/courses/_/index.html" },
  { pattern: /^\/print\/course\/[^/]+\/?$/, shell: "/print/course/_/index.html" },
  { pattern: /^\/print\/reviewer\/course\/[^/]+\/?$/, shell: "/print/reviewer/course/_/index.html" },
  { pattern: /^\/public\/review\/[^/]+\/?$/, shell: "/public/review/_/index.html" },
];

function withFrontendHeaders(response: Response, pathname: string, status = response.status): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (pathname.startsWith("/_next/static/")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  } else if (headers.get("Content-Type")?.includes("text/html") || !pathname.startsWith("/_next/")) {
    headers.set("Cache-Control", "public, max-age=0, must-revalidate");
  }
  return new Response(response.body, { status, statusText: response.statusText, headers });
}

async function serveFrontend(c: Context<{ Bindings: Env; Variables: Variables }>): Promise<Response> {
  if (!c.env.ASSETS) return c.notFound();
  const url = new URL(c.req.url);
  const direct = await c.env.ASSETS.fetch(c.req.raw);
  if (direct.status !== 404) return withFrontendHeaders(direct, url.pathname);

  const navigationPayload = url.pathname.endsWith("/index.txt");
  const pagePath = navigationPayload ? url.pathname.slice(0, -"index.txt".length) : url.pathname;
  const dynamic = FRONTEND_DYNAMIC_SHELLS.find((entry) => entry.pattern.test(pagePath));
  if (dynamic) {
    const shellPath = navigationPayload ? dynamic.shell.replace(/index\.html$/, "index.txt") : dynamic.shell;
    const shellUrl = new URL(shellPath, url);
    shellUrl.search = url.search;
    const shell = await c.env.ASSETS.fetch(new Request(shellUrl.toString(), {
      method: c.req.method,
      headers: c.req.raw.headers,
    }));
    if (shell.ok) return withFrontendHeaders(shell, url.pathname, 200);
  }

  const notFoundUrl = new URL("/404.html", url);
  const notFound = await c.env.ASSETS.fetch(new Request(notFoundUrl.toString(), {
    method: c.req.method,
    headers: c.req.raw.headers,
  }));
  return withFrontendHeaders(notFound, url.pathname, 404);
}

app.all("*", async (c) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.notFound();
  return serveFrontend(c);
});

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<any>, env: Env, ctx: ExecutionContext): Promise<void> {
    for (const message of batch.messages) {
      try {
        const { publishedId, departmentId, academicYearId, versionLabel, yearOfStudy, schemeId } = message.body || {};
        if (publishedId) {
          await generatePdfTask(env, publishedId, departmentId, academicYearId, versionLabel, yearOfStudy, schemeId);
        }
        message.ack();
      } catch (e) {
        console.error("Queue message processing error:", e);
        message.retry();
      }
    }
  }
};
