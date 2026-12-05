import { Hono } from "hono";
import type { Env, Variables, AuthUser } from "../types";

type CohortRoute = Hono<{ Bindings: Env; Variables: Variables }>;
type DbRow = Record<string, any>;

export type CatalogSchemeAccess = {
  lead_user_id: string;
  release_version: number | null;
  acknowledged_version: number | null;
};

const app: CohortRoute = new Hono({ strict: false });
export const cohortsRoutes = app;

const bad = (c: any, error: string, detail: string, status = 400) => c.json({ error, detail }, status);
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function startYear(value: unknown): number | null {
  const match = typeof value === "string" && value.trim().match(/^(\d{4})-(?:\d{2}|\d{4})$/);
  return match ? Number(match[1]) : null;
}

function user(c: any): AuthUser | null {
  return c.get("user") ?? null;
}

function isAdmin(actor: AuthUser) {
  return actor.role === "ADMIN" || actor.is_superuser === 1;
}

async function getCohort(db: D1Database, cohortId: string) {
  return db.prepare(`SELECT c.*, ay.name AS entering_year, ay.starts_on FROM cohorts c JOIN academic_years ay ON ay.id = c.entering_academic_year_id WHERE c.id = ?`).bind(cohortId).first<DbRow>();
}

async function canSeeCohort(db: D1Database, cohortId: string, actor: AuthUser) {
  if (isAdmin(actor)) return true;
  const row = await db.prepare(`
    SELECT c.fe_hod_user_id, EXISTS(
      SELECT 1 FROM cohort_schemes cs JOIN curriculum_schemes s ON s.id = cs.scheme_id
      WHERE cs.cohort_id = c.id AND s.department_id = ?
    ) AS owns_department
    FROM cohorts c WHERE c.id = ?
  `).bind(actor.department_id ?? "", cohortId).first<{ fe_hod_user_id: string; owns_department: number }>();
  return !!row && (row.fe_hod_user_id === actor.id || (actor.role === "HOD" && row.owns_department === 1));
}

async function authorizedScheme(db: D1Database, cohortId: string, schemeId: string, actor: AuthUser) {
  if (isAdmin(actor)) return true;
  const row = await db.prepare(`
    SELECT c.fe_hod_user_id, s.department_id
    FROM cohort_schemes cs JOIN cohorts c ON c.id = cs.cohort_id
    JOIN curriculum_schemes s ON s.id = cs.scheme_id
    WHERE cs.cohort_id = ? AND cs.scheme_id = ?
  `).bind(cohortId, schemeId).first<{ fe_hod_user_id: string; department_id: string }>();
  return !!row && (row.fe_hod_user_id === actor.id || (actor.role === "HOD" && actor.department_id === row.department_id));
}

async function schemesFor(db: D1Database, cohortId: string) {
  const result = await db.prepare(`
    SELECT s.id, s.department_id, d.name AS department_name,
      (SELECT MAX(r.version) FROM catalog_releases r WHERE r.cohort_id = cs.cohort_id) AS release_version,
      a.release_version AS acknowledged_version
    FROM cohort_schemes cs JOIN curriculum_schemes s ON s.id = cs.scheme_id
    JOIN departments d ON d.id = s.department_id
    LEFT JOIN catalog_acknowledgments a ON a.cohort_id = cs.cohort_id AND a.scheme_id = cs.scheme_id
    WHERE cs.cohort_id = ? ORDER BY d.name ASC, s.id ASC
  `).bind(cohortId).all<DbRow>();
  return (result.results ?? []).map((row) => ({
    id: row.id,
    department_id: row.department_id,
    department_name: row.department_name,
    acknowledged_version: row.acknowledged_version == null ? null : Number(row.acknowledged_version),
  }));
}

async function wireCohort(db: D1Database, row: DbRow, actor: AuthUser) {
  const schemes = await schemesFor(db, row.id);
  const release = await db.prepare("SELECT MAX(version) AS version FROM catalog_releases WHERE cohort_id = ?").bind(row.id).first<{ version: number | null }>();
  return {
    id: row.id,
    entering_academic_year_id: row.entering_academic_year_id,
    entering_year: row.entering_year,
    fe_hod_user_id: row.fe_hod_user_id,
    release_version: release?.version == null ? null : Number(release.version),
    schemes: schemes.filter((scheme) => isAdmin(actor) || actor.id === row.fe_hod_user_id || actor.department_id === scheme.department_id),
  };
}

async function visibleCohorts(db: D1Database, actor: AuthUser) {
  if (isAdmin(actor)) {
    const result = await db.prepare("SELECT c.*, ay.name AS entering_year FROM cohorts c JOIN academic_years ay ON ay.id = c.entering_academic_year_id ORDER BY ay.starts_on DESC, c.created_at DESC").all<DbRow>();
    return result.results ?? [];
  }
  const result = await db.prepare(`
    SELECT DISTINCT c.*, ay.name AS entering_year
    FROM cohorts c JOIN academic_years ay ON ay.id = c.entering_academic_year_id
    LEFT JOIN cohort_schemes cs ON cs.cohort_id = c.id
    LEFT JOIN curriculum_schemes s ON s.id = cs.scheme_id
    WHERE c.fe_hod_user_id = ? OR (s.department_id = ? AND ? = 'HOD')
    ORDER BY ay.starts_on DESC, c.created_at DESC
  `).bind(actor.id, actor.department_id ?? "", actor.role).all<DbRow>();
  return result.results ?? [];
}

app.get("/", async (c) => {
  const actor = user(c);
  if (!actor) return c.json({ detail: "Authentication credentials were not provided." }, 401);
  const rows = await visibleCohorts(c.env.DB, actor);
  return c.json(await Promise.all(rows.map((row) => wireCohort(c.env.DB, row, actor))));
});

app.post("/", async (c) => {
  const actor = user(c);
  if (!actor) return c.json({ detail: "Authentication credentials were not provided." }, 401);
  if (!isAdmin(actor)) return bad(c, "PERMISSION_DENIED", "Only an administrator can create a cohort.", 403);
  const body = await c.req.json<any>().catch(() => null);
  const academicYearId = typeof body?.entering_academic_year_id === "string" ? body.entering_academic_year_id.trim() : "";
  const hodId = typeof body?.fe_hod_user_id === "string" ? body.fe_hod_user_id.trim() : "";
  const schemeIds = Array.isArray(body?.scheme_ids) ? body.scheme_ids.filter((v: unknown): v is string => typeof v === "string" && Boolean(v.trim())).map((v: string) => v.trim()) : [];
  if (!academicYearId || !hodId || !schemeIds.length) return bad(c, "MISSING_REQUIRED_FIELDS", "entering_academic_year_id, fe_hod_user_id, and a non-empty scheme_ids array are required.");
  if (new Set(schemeIds).size !== schemeIds.length) return bad(c, "DUPLICATE_SCHEMES", "scheme_ids must not contain duplicates.");

  const year = await c.env.DB.prepare("SELECT id, name, starts_on FROM academic_years WHERE id = ?").bind(academicYearId).first<DbRow>();
  if (!year) return bad(c, "ACADEMIC_YEAR_NOT_FOUND", "The entering academic year does not exist.", 404);
  const yearStart = Number(String(year.starts_on).slice(0, 4));
  if (!Number.isInteger(yearStart)) return bad(c, "INVALID_ACADEMIC_YEAR", "The academic year has no valid start year.");
  const hod = await c.env.DB.prepare("SELECT id, department_id FROM profiles WHERE id = ? AND role = 'HOD' AND is_active = 1").bind(hodId).first<DbRow>();
  if (!hod || !hod.department_id) return bad(c, "INVALID_FE_HOD", "fe_hod_user_id must identify an active HOD with a department.");
  const placeholders = schemeIds.map(() => "?").join(",");
  const schemes = await c.env.DB.prepare(`SELECT id, department_id, entering_year FROM curriculum_schemes WHERE id IN (${placeholders})`).bind(...schemeIds).all<DbRow>();
  if ((schemes.results ?? []).length !== schemeIds.length) return bad(c, "SCHEME_NOT_FOUND", "Every scheme_id must identify an existing scheme.", 404);
  const departments = new Set<string>();
  for (const scheme of schemes.results ?? []) {
    if (departments.has(scheme.department_id)) return bad(c, "DUPLICATE_DEPARTMENT", "A cohort can link only one scheme per department.");
    departments.add(scheme.department_id);
    if (startYear(scheme.entering_year) !== yearStart) return bad(c, "YEAR_MISMATCH", "Every scheme must have the same start year as the academic year.");
  }
  const cohortId = id();
  const timestamp = now();
  const statements: D1PreparedStatement[] = [c.env.DB.prepare("INSERT INTO cohorts (id, entering_academic_year_id, fe_hod_user_id, created_at) VALUES (?, ?, ?, ?)").bind(cohortId, academicYearId, hodId, timestamp)];
  for (const schemeId of schemeIds) statements.push(c.env.DB.prepare("INSERT INTO cohort_schemes (cohort_id, scheme_id, created_at) VALUES (?, ?, ?)").bind(cohortId, schemeId, timestamp));
  try {
    await c.env.DB.batch(statements);
  } catch (error: any) {
    const message = String(error?.message ?? "");
    if (message.includes("UNIQUE")) return bad(c, "COHORT_CONFLICT", "The academic year or one of the schemes is already linked to a cohort.", 409);
    throw error;
  }
  const created = await getCohort(c.env.DB, cohortId);
  if (!created) throw new Error("Cohort was created but could not be reloaded.");
  return c.json(await wireCohort(c.env.DB, created, actor), 201);
});

app.get("/:id", async (c) => {
  const actor = user(c);
  if (!actor) return c.json({ detail: "Authentication credentials were not provided." }, 401);
  const row = await getCohort(c.env.DB, c.req.param("id"));
  if (!row) return c.json({ detail: "Cohort not found." }, 404);
  if (!(await canSeeCohort(c.env.DB, row.id, actor))) return c.json({ detail: "Permission denied." }, 403);
  const output = await wireCohort(c.env.DB, row, actor);
  const ids = output.schemes.map((scheme) => scheme.id);
  const subjects: DbRow[] = [];
  if (ids.length) {
    const slots = ids.map(() => "?").join(",");
    if (isAdmin(actor) || actor.id === row.fe_hod_user_id) {
      const result = await c.env.DB.prepare(`
        SELECT c.id, s.scheme_id, s.number AS semester_number, c.code, c.title, c.course_type, c.total_credits
        FROM courses c JOIN semesters s ON s.id = c.semester_id WHERE s.scheme_id IN (${slots})
        ORDER BY s.scheme_id, s.number, c.created_at, c.id
      `).bind(...ids).all<DbRow>();
      subjects.push(...result.results);
    } else if (output.release_version) {
      const result = await c.env.DB.prepare(`
        SELECT i.course_id AS id, i.scheme_id, i.semester_number, i.code, i.title, i.course_type, i.total_credits
        FROM catalog_release_items i JOIN catalog_releases r ON r.id = i.release_id
        WHERE r.cohort_id = ? AND r.version = ? AND i.scheme_id IN (${slots})
        ORDER BY i.scheme_id, i.semester_number, i.sort_order
      `).bind(row.id, output.release_version, ...ids).all<DbRow>();
      subjects.push(...result.results);
    }
  }
  return c.json({ ...output, subjects });
});

async function releaseSnapshot(db: D1Database, cohortId: string) {
  const [linked, courseRows, componentRows] = await db.batch<DbRow>([
    db.prepare(`SELECT s.id, s.department_id, s.entering_year, d.name AS department_name
      FROM cohort_schemes cs JOIN curriculum_schemes s ON s.id = cs.scheme_id
      JOIN departments d ON d.id = s.department_id WHERE cs.cohort_id = ? ORDER BY s.id`).bind(cohortId),
    db.prepare(`SELECT c.id, c.code, c.title, c.course_type, COALESCE(c.total_credits, c.credits) AS total_credits,
        s.scheme_id, s.number AS semester_number
      FROM cohort_schemes cs JOIN semesters s ON s.scheme_id = cs.scheme_id
      JOIN courses c ON c.semester_id = s.id WHERE cs.cohort_id = ?
      ORDER BY s.scheme_id, s.number, c.created_at, c.id`).bind(cohortId),
    db.prepare(`SELECT tc.* FROM cohort_schemes cs JOIN semesters s ON s.scheme_id = cs.scheme_id
      JOIN courses c ON c.semester_id = s.id JOIN course_teaching_components tc ON tc.course_id = c.id
      WHERE cs.cohort_id = ? ORDER BY tc.sort_order, tc.id`).bind(cohortId),
  ]);
  const components = new Map<string, DbRow[]>();
  for (const component of componentRows.results) {
    const group = components.get(component.course_id) ?? [];
    group.push(component);
    components.set(component.course_id, group);
  }

  return linked.results.map((scheme) => {
    const rows = courseRows.results.filter((course) => course.scheme_id === scheme.id);
    const missing = [1, 2].filter((number) => !rows.some((course) => Number(course.semester_number) === number));
    if (missing.length) throw new Error(`${scheme.department_name} needs subjects in FE Semester ${missing.join(" and ")}.`);
    const seen = new Set<string>();
    const positions = new Map<number, number>();
    const subjects = rows.map((course) => {
      const code = String(course.code ?? "");
      const title = String(course.title ?? "");
      if (!code.trim() || !title.trim()) throw new Error(`Add the missing course code or title in ${scheme.department_name}.`);
      const key = code.trim().toUpperCase();
      if (seen.has(key)) throw new Error(`Duplicate code ${code} in ${scheme.department_name}.`);
      seen.add(key);
      const semesterNumber = Number(course.semester_number);
      const sortOrder = positions.get(semesterNumber) ?? 0;
      positions.set(semesterNumber, sortOrder + 1);
      return {
        course_id: course.id, scheme_id: scheme.id, semester_number: semesterNumber, sort_order: sortOrder,
        code, title, course_type: course.course_type, total_credits: course.total_credits,
        teaching_components: components.get(course.id) ?? [],
      };
    });
    return { scheme_id: scheme.id, department_id: scheme.department_id, department_name: scheme.department_name, entering_year: scheme.entering_year, subjects };
  });
}

app.post("/:id/release", async (c) => {
  const actor = user(c);
  if (!actor) return c.json({ detail: "Authentication credentials were not provided." }, 401);
  const cohort = await getCohort(c.env.DB, c.req.param("id"));
  if (!cohort) return c.json({ detail: "Cohort not found." }, 404);
  if (!isAdmin(actor) && actor.id !== cohort.fe_hod_user_id) return c.json({ detail: "Only the FE HOD or an administrator can release this catalog." }, 403);
  let snapshot: Awaited<ReturnType<typeof releaseSnapshot>>;
  try {
    snapshot = await releaseSnapshot(c.env.DB, cohort.id);
  } catch (error) {
    return bad(c, "CATALOG_NOT_READY", error instanceof Error ? error.message : "The catalog could not be released.");
  }
  const releaseId = id();
  const timestamp = now();
  const subjectSnapshot = JSON.stringify(snapshot.flatMap((program) => program.subjects));
  const [release] = await c.env.DB.batch<{ version: number }>([
    c.env.DB.prepare(`
      INSERT INTO catalog_releases (id, cohort_id, version, published_by_user_id, published_at, snapshot)
      SELECT ?, ?, COALESCE(MAX(version), 0) + 1, ?, ?, ? FROM catalog_releases WHERE cohort_id = ?
      RETURNING version
    `).bind(releaseId, cohort.id, actor.id, timestamp, JSON.stringify(snapshot), cohort.id),
    c.env.DB.prepare(`
      INSERT INTO catalog_release_items (
        release_id, scheme_id, course_id, semester_number, sort_order, code, title,
        course_type, total_credits, teaching_components, snapshot
      )
      SELECT ?, json_extract(j.value, '$.scheme_id'), json_extract(j.value, '$.course_id'),
        json_extract(j.value, '$.semester_number'), json_extract(j.value, '$.sort_order'),
        json_extract(j.value, '$.code'), json_extract(j.value, '$.title'), json_extract(j.value, '$.course_type'),
        json_extract(j.value, '$.total_credits'), json_extract(j.value, '$.teaching_components'), j.value
      FROM json_each(?) j
    `).bind(releaseId, subjectSnapshot),
    c.env.DB.prepare(`
      UPDATE semesters SET shell_completed_at = ?, updated_at = ?
      WHERE shell_completed_at IS NULL AND EXISTS (
        SELECT 1 FROM catalog_release_items i
        WHERE i.release_id = ? AND i.scheme_id = semesters.scheme_id AND i.semester_number = semesters.number
      )
    `).bind(timestamp, timestamp, releaseId),
  ]);
  return c.json({ release_version: release.results[0].version, published_at: timestamp }, 201);
});

app.post("/:id/acknowledge", async (c) => {
  const actor = user(c);
  if (!actor) return c.json({ detail: "Authentication credentials were not provided." }, 401);
  const cohort = await getCohort(c.env.DB, c.req.param("id"));
  if (!cohort) return c.json({ detail: "Cohort not found." }, 404);
  const body = await c.req.json<any>().catch(() => null);
  const schemeId = typeof body?.scheme_id === "string" ? body.scheme_id.trim() : "";
  const requestedVersion = Number(body?.release_version);
  if (!schemeId || !Number.isInteger(requestedVersion) || requestedVersion < 1) return bad(c, "INVALID_ACKNOWLEDGMENT", "scheme_id and a positive integer release_version are required.");
  const scheme = await c.env.DB.prepare(`SELECT s.department_id FROM cohort_schemes cs JOIN curriculum_schemes s ON s.id = cs.scheme_id WHERE cs.cohort_id = ? AND cs.scheme_id = ?`).bind(cohort.id, schemeId).first<{ department_id: string }>();
  if (!scheme) return bad(c, "SCHEME_NOT_LINKED", "The scheme is not linked to this cohort.", 404);
  if (!isAdmin(actor) && (actor.role !== "HOD" || actor.department_id !== scheme.department_id)) return c.json({ detail: "Only the receiving department HOD or an administrator can acknowledge this scheme." }, 403);
  const latest = await c.env.DB.prepare("SELECT MAX(version) AS version FROM catalog_releases WHERE cohort_id = ?").bind(cohort.id).first<{ version: number | null }>();
  if (latest?.version == null) return bad(c, "NO_RELEASE", "The cohort has no catalog release yet.", 409);
  if (requestedVersion !== Number(latest.version)) return bad(c, "STALE_RELEASE", "Acknowledgment must target the latest catalog release.", 409);
  const timestamp = now();
  await c.env.DB.prepare(`INSERT INTO catalog_acknowledgments (cohort_id, scheme_id, release_version, acknowledged_by_user_id, acknowledged_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(cohort_id, scheme_id) DO UPDATE SET release_version = excluded.release_version, acknowledged_by_user_id = excluded.acknowledged_by_user_id, acknowledged_at = excluded.acknowledged_at`).bind(cohort.id, schemeId, requestedVersion, actor.id, timestamp).run();
  return c.json({ scheme_id: schemeId, release_version: requestedVersion, acknowledged_at: timestamp });
});

export async function getCatalogSchemeAccess(db: D1Database, schemeId: string): Promise<CatalogSchemeAccess | null> {
  const row = await db.prepare(`SELECT c.fe_hod_user_id AS lead_user_id, (SELECT MAX(version) FROM catalog_releases WHERE cohort_id = c.id) AS release_version, a.release_version AS acknowledged_version FROM cohort_schemes cs JOIN cohorts c ON c.id = cs.cohort_id LEFT JOIN catalog_acknowledgments a ON a.cohort_id = c.id AND a.scheme_id = cs.scheme_id WHERE cs.scheme_id = ?`).bind(schemeId).first<CatalogSchemeAccess>();
  if (!row) return null;
  return { lead_user_id: row.lead_user_id, release_version: row.release_version == null ? null : Number(row.release_version), acknowledged_version: row.acknowledged_version == null ? null : Number(row.acknowledged_version) };
}

export async function isCourseInLatestCatalog(db: D1Database, schemeId: string, courseId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 FROM catalog_release_items i JOIN catalog_releases r ON r.id = i.release_id WHERE i.scheme_id = ? AND i.course_id = ? AND r.version = (SELECT MAX(version) FROM catalog_releases WHERE cohort_id = r.cohort_id) LIMIT 1`).bind(schemeId, courseId).first();
  return !!row;
}
