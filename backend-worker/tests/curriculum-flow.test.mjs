import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../src/index.ts";
import { signJwt } from "../src/middleware/auth.ts";

const migrations = new URL("../migrations/", new URL(`file://${process.cwd()}/backend-worker/tests/`));

function localDatabase(upTo = "9999") {
  const raw = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).filter((file) => file.endsWith(".sql") && file.slice(0, 4) <= upTo).sort()) {
    raw.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const prepare = (sql) => {
    const bound = (...values) => {
      const execute = () => {
        const statement = raw.prepare(sql);
        const results = statement.columns().length ? statement.all(...values) : (statement.run(...values), []);
        return { results, meta: { changes: raw.prepare("SELECT changes() AS n").get().n } };
      };
      return { execute, first: async () => execute().results[0] ?? null, all: async () => execute(), run: async () => execute() };
    };
    return { ...bound(), bind: bound };
  };
  return {
    raw,
    prepare,
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

test("the publication migration preserves the same historical revision in two sessions", () => {
  const { raw } = localDatabase("0010");
  raw.exec(`
    INSERT INTO departments (id, code, name) VALUES ('ce', 'CE', 'Computer Engineering');
    INSERT INTO academic_years (id, name, starts_on, ends_on) VALUES
      ('ay26', '2026-27', '2026-07-01', '2027-06-30'),
      ('ay27', '2027-28', '2027-07-01', '2028-06-30');
    INSERT INTO profiles (id, email, role) VALUES ('admin','admin@example.test','ADMIN');
    INSERT INTO curriculum_templates (id, department_id, name, html_template, css)
      VALUES ('template', 'ce', 'Archive', '', '');
    INSERT INTO curriculum_schemes (
      id, department_id, entering_year, scheme_year_code, created_by_user_id, created_at, updated_at
    ) VALUES ('scheme', 'ce', '2026-27', '26', 'admin', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    INSERT INTO published_curricula (id, department_id, academic_year_id, template_id, version_label, year_of_study, scheme_id)
    VALUES ('one', 'ce', 'ay26', 'template', 'v1', 'SE', 'scheme'),
           ('two', 'ce', 'ay27', 'template', 'v1', 'SE', 'scheme');
  `);
  raw.exec(readFileSync(new URL("0011_publishing_schema.sql", migrations), "utf8"));
  assert.deepEqual(raw.prepare("SELECT id FROM published_curricula ORDER BY id").all().map((row) => row.id), ["one", "two"]);
  assert.deepEqual(raw.prepare("PRAGMA foreign_key_check").all(), []);
  assert.throws(() => raw.exec(`
    INSERT INTO published_curricula (department_id, academic_year_id, template_id, version_label, year_of_study, scheme_id)
    VALUES ('ce', 'ay27', 'template', 'v1', 'SE', 'scheme')
  `), /UNIQUE constraint failed/);
});

test("the FE HOD releases codes once and two teachers complete and publish the receiving year", async () => {
  const DB = localDatabase();
  DB.raw.exec(`
    INSERT INTO departments (id, code, name) VALUES ('ce', 'CE', 'Computer Engineering'), ('cs', 'CS', 'Computer Science');
    INSERT INTO academic_years (id, name, starts_on, ends_on) VALUES
      ('ay26', '2026-27', '2026-07-01', '2027-06-30'),
      ('ay27', '2027-28', '2027-07-01', '2028-06-30');
    INSERT INTO profiles (id, email, role, department_id, first_name) VALUES
      ('admin','admin@example.test','ADMIN',NULL,'Admin'),
      ('fe','fe@example.test','HOD','cs','FE Head'),
      ('hod','hod@example.test','HOD','ce','CE Head'),
      ('one','one@example.test','FACULTY','ce','Teacher One'),
      ('two','two@example.test','FACULTY','ce','Teacher Two');
    INSERT INTO curriculum_templates (id, department_id, name, html_template, css)
    VALUES ('template','ce','Booklet','','');
  `);
  const env = { DB, AUTH_JWT_SECRET: "local-only-secret", FRONTEND_URL: "https://frontend.example.test" };
  const background = [];
  const tokens = {};
  for (const id of ["admin", "fe", "hod", "one", "two"]) tokens[id] = await signJwt({ sub: id }, env.AUTH_JWT_SECRET);
  const request = async (actor, path, expected, method = "GET", body) => {
    const response = await worker.fetch(new Request(`https://worker.example.test/api${path}`, {
      method,
      headers: { ...(actor ? { Authorization: `Bearer ${tokens[actor]}` } : {}), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, { waitUntil(promise) { background.push(promise); } });
    const text = await response.text();
    assert.equal(response.status, expected, `${method} ${path}: ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const ce = await request("admin", "/curriculum-schemes/", 201, "POST", { entering_year: "2026-27", department_id: "ce" });
  const cs = await request("admin", "/curriculum-schemes/", 201, "POST", { entering_year: "2026-27", department_id: "cs" });
  const cohort = await request("admin", "/cohorts/", 201, "POST", {
    entering_academic_year_id: "ay26", fe_hod_user_id: "fe", scheme_ids: [ce.id, cs.id],
  });
  const createSubject = (scheme_id, semester_number, code) => request("fe", "/courses/", 201, "POST", {
    scheme_id, semester_number, code, title: "Matrices and Calculus", course_type: "THEORY",
    vertical: "BSESC", sub_vertical: "BSC", components: [{ component_type: "TH", hours: 3, credit_points: 3 }],
  });
  await createSubject(ce.id, 1, "26BSC11CE01");
  await createSubject(ce.id, 2, "26BSC11CE02");
  await createSubject(cs.id, 1, "26BSC11CS01");
  await createSubject(cs.id, 2, "26BSC11CS02");
  const subjectOne = await createSubject(ce.id, 3, "26BSC12CE01");
  const subjectTwo = await createSubject(ce.id, 4, "26BSC12CE02");
  for (const semester of [1, 2, 3, 4]) {
    await request("fe", `/curriculum-schemes/${ce.id}/semesters/${semester}/finish-shell`, 200, "PATCH");
  }
  await request("fe", `/cohorts/${cohort.id}/release`, 201, "POST");
  const futureDraft = await createSubject(ce.id, 5, "26BSC13CE01");
  const receiving = await request("hod", `/cohorts/${cohort.id}`, 200);
  assert.equal(receiving.release_version, 1);
  assert.ok(receiving.subjects.every((subject) => subject.scheme_id === ce.id));
  assert.ok(!receiving.subjects.some((subject) => subject.id === futureDraft.id));
  await request("hod", `/curriculum-schemes/${ce.id}/unlock-pair`, 200, "POST", { year_of_study: "FE" });
  await request("hod", `/curriculum-schemes/${ce.id}/unlock-pair`, 409, "POST", { year_of_study: "SE" });
  await request("hod", `/cohorts/${cohort.id}/acknowledge`, 200, "POST", { scheme_id: ce.id, release_version: 1 });
  await request("hod", `/curriculum-schemes/${ce.id}/unlock-pair`, 200, "POST", { year_of_study: "SE" });
  for (const [teacher, subject] of [["one", subjectOne], ["two", subjectTwo]]) {
    await request("hod", `/courses/${subject.id}/assign-faculty/`, 200, "PATCH", { faculty_user_id: teacher });
  }
  await request("one", `/courses/${subjectTwo.id}/`, 403);
  await request("one", `/courses/${subjectOne.id}/submit/`, 422, "POST");
  const draft = {
    objectives: "Teach the handoff fixture.",
    code: "TEACHERS-CANNOT-CHANGE-THE-CODE",
    outcomes: [{ code: "CO1", description: "Explain the basic ideas." }],
    modules: [{ number: 1, title: "Unit one", content: "Practice and apply the core concepts." }],
    assessments: [{ component: "Final exercise", marks: 50 }],
    reference_books: [{ title: "Engineering Maths", authors: "Course Team" }],
  };
  const publish = () => ({
    department: "ce", academic_year: "ay27", scheme_id: ce.id,
    year_of_study: "SE", version_label: "r1",
  });
  for (const [teacher, subject] of [["one", subjectOne], ["two", subjectTwo]]) {
    const saved = await request(teacher, `/courses/${subject.id}/autosave/`, 200, "POST", draft);
    assert.equal(saved.course.code, subject.code);
    const resaved = await request(teacher, `/courses/${subject.id}/autosave/`, 200, "POST", draft);
    assert.equal(resaved.course.outcomes[0].id, saved.course.outcomes[0].id);
    assert.equal(resaved.course.modules[0].id, saved.course.modules[0].id);
    await request(teacher, `/courses/${subject.id}/submit/`, 200, "POST");
    await request(teacher, `/courses/${subject.id}/autosave/`, 409, "POST", draft);
  }
  await request("hod", "/approval-workflows/", 201, "POST", {
    course: subjectOne.id, decision: "REQUEST_CHANGES", note: "Add a chapter example.",
  });
  await request("fe", `/cohorts/${cohort.id}/release`, 201, "POST");
  await request("one", `/courses/${subjectOne.id}/autosave/`, 409, "POST", draft);
  await request("hod", "/approval-workflows/", 409, "POST", { course: subjectTwo.id, decision: "APPROVE" });
  await request("hod", `/cohorts/${cohort.id}/acknowledge`, 200, "POST", { scheme_id: ce.id, release_version: 2 });
  assert.ok((await request("one", "/notifications/", 200)).some((row) => row.body === "Add a chapter example."));
  const revised = "Teach the cohort with a worked example.";
  await request("one", `/courses/${subjectOne.id}/autosave/`, 200, "POST", { objectives: revised });
  await request("one", `/courses/${subjectOne.id}/submit/`, 200, "POST");
  await request("hod", "/approval-workflows/", 201, "POST", { course: subjectOne.id, decision: "APPROVE" });
  const incomplete = await request("hod", "/published-curricula/publish/", 409, "POST", publish());
  assert.deepEqual(incomplete.blocking_courses, [subjectTwo.code]);
  await request("hod", "/approval-workflows/", 201, "POST", { course: subjectTwo.id, decision: "APPROVE" });
  await request("hod", "/published-curricula/publish/", 409, "POST", { ...publish(), academic_year: "ay26" });
  const release = await request("hod", "/published-curricula/publish/", 202, "POST", publish());
  await Promise.all(background);
  const booklet = await request(null, `/published-curricula/${release.id}/booklet/`, 200);
  assert.equal(booklet.academic_year_name, "2027-28");
  assert.equal(booklet.scheme.entering_year, "2026-27");
  assert.deepEqual(booklet.semesters.map((semester) => semester.number), [3, 4]);
  assert.equal(booklet.detailed_courses[0].objectives, revised);
  assert.ok(!JSON.stringify(booklet).includes("review_pin"));
  assert.equal(booklet.detailed_courses[0].code, subjectOne.code);
  assert.equal(booklet.approved_by, "CE Head");
  const status = await request("hod", `/published-curricula/${release.id}/status/`, 200);
  assert.equal(JSON.parse(status.render_metrics).status, "ready_for_print");
  assert.equal(status.pdf_url, "");

  const files = new Map();
  const originalCaches = globalThis.caches;
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  env.FILES_KV = {
    async put(key, value) { files.set(key, value); },
    async get(key) { return files.get(key) ?? null; },
  };
  env.BROWSERLESS_API_TOKEN = "fixture-renderer-token";
  const originalFetch = globalThis.fetch;
  const pdf = "%PDF-local-test";
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).hostname, "chrome.browserless.io");
    assert.match(JSON.parse(options.body).url, /\/print\/final\?release_id=/);
    return new Response(pdf);
  };
  try {
    const rendered = await request("hod", "/published-curricula/publish/", 202, "POST", { ...publish(), version_label: "r2" });
    await Promise.all(background);
    const metrics = await request("hod", `/published-curricula/${rendered.id}/status/`, 200);
    assert.equal(JSON.parse(metrics.render_metrics).status, "completed");
    const artifact = await worker.fetch(new Request(`https://worker.example.test${metrics.pdf_url}`), env, { waitUntil() {} });
    assert.equal(artifact.status, 200);
    assert.equal(artifact.headers.get("Content-Type"), "application/pdf");
    assert.equal(await artifact.text(), pdf);
    globalThis.fetch = async () => new Response("html from an unavailable renderer");
    const invalid = await request("hod", "/published-curricula/publish/", 202, "POST", { ...publish(), version_label: "r3" });
    await Promise.all(background);
    const failed = await request("hod", `/published-curricula/${invalid.id}/status/`, 200);
    assert.equal(JSON.parse(failed.render_metrics).status, "failed");
    assert.equal(failed.pdf_url, "");
    globalThis.fetch = async () => new Response(pdf);
    await request("hod", `/published-curricula/${invalid.id}/retry-render/`, 202, "POST");
    await Promise.all(background);
    const retried = await request("hod", `/published-curricula/${invalid.id}/status/`, 200);
    assert.equal(JSON.parse(retried.render_metrics).status, "completed");
    assert.ok(retried.pdf_url);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }

  const nextSession = { name: "2028-2029", starts_on: "2028-07-01", ends_on: "2029-06-30", is_active: true };
  await request("hod", "/academic-years/", 403, "POST", nextSession);
  const newYear = await request("admin", "/academic-years/", 201, "POST", nextSession);
  assert.equal(newYear.name, "2028-29");
  await request("admin", "/academic-years/ay27/", 200, "PATCH", { is_active: true });
  assert.deepEqual((await request("admin", "/academic-years/", 200)).filter((year) => year.is_active).map((year) => year.id), ["ay27"]);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM semesters WHERE academic_year_id = ?").get(newYear.id).n, 0);
});
