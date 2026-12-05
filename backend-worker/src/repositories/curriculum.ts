import { BaseRepository, normalizeValue, parseJson } from "./base";
import type { CourseRow } from "../types";

const courseFields = [
  "semester_id", "faculty_user_id", "code", "title", "course_type", "status",
  "lecture_hours", "tutorial_hours", "practical_hours", "self_learning_hours", "lecture_credits",
  "tutorial_credits", "practical_credits", "credits", "internal_marks",
  "external_marks", "duration_hours", "passing_marks", "pre_requisites",
  "objectives", "syllabus_intro", "online_resources", "section_order",
  "approved_by_user_id", "approved_at", "bloom_level",
  "vertical", "sub_vertical", "code_is_custom", "total_credits",
];

export class CoursesRepository extends BaseRepository<CourseRow> {
  constructor(db: D1Database) {
    super(db, "courses", courseFields, ["semester_id", "faculty_user_id", "course_type", "status"]);
  }

  prepareDraftUpdate(id: string, input: Record<string, unknown>, previous: {
    status: string;
    faculty_user_id: string | null;
    updated_at: string;
  }) {
    const timestamp = Math.max(Date.now(), (Date.parse(previous.updated_at) || 0) + 1);
    const columns = courseFields.filter((column) => input[column] !== undefined);
    const assignments = columns.map((column) => `"${column}" = ?`);
    const values = columns.map((column) => normalizeValue(input[column]));
    return this.db.prepare(`
      UPDATE courses SET ${[...assignments, "updated_at = ?"].join(", ")}
      WHERE id = ? AND status = ? AND updated_at = ? AND faculty_user_id IS ?
    `).bind(...values, new Date(timestamp).toISOString(), id, previous.status, previous.updated_at, previous.faculty_user_id);
  }

  async list(query: Record<string, string | undefined> = {}) {
    const clauses: string[] = [];
    const values: unknown[] = [];
    
    const filterColumns = ["semester_id", "faculty_user_id", "course_type", "status"];
    for (const column of filterColumns) {
      // Accept `semester` as an alias for `semester_id`; the admin console has
      // always sent that name and it used to be silently ignored.
      const value = column === "semester_id" ? (query.semester_id ?? query.semester) : query[column];
      if (value !== undefined && value !== "") {
        clauses.push(`c.${column} = ?`);
        values.push(value);
      }
    }
    
    if (query.department_id || query.department) {
      clauses.push("s.department_id = ?");
      values.push(query.department_id || query.department);
    }
    if (query.academic_year_id || query.academic_year) {
      clauses.push("s.academic_year_id = ?");
      values.push(query.academic_year_id || query.academic_year);
    }

    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    
    const sql = `
      SELECT 
        c.*,
        trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) AS faculty_name
      FROM courses c
      JOIN semesters s ON c.semester_id = s.id
      LEFT JOIN profiles p ON c.faculty_user_id = p.id
      ${where}
    `;

    const result = await this.db.prepare(sql).bind(...values).all();
    const courseRows = (result.results ?? []) as any[];
    if (courseRows.length === 0) {
      return [] as unknown as CourseRow[];
    }

    const courseIds = courseRows.map((c) => c.id);
    const outcomesCount = new Map<string, number>();
    const modulesCount = new Map<string, number>();
    const expCount = new Map<string, number>();
    const assCount = new Map<string, number>();
    const refCount = new Map<string, number>();

    // Batch child aggregations in single round-trip chunks of up to 80 courses to avoid parameter limits
    const CHUNK_SIZE = 80;
    for (let i = 0; i < courseIds.length; i += CHUNK_SIZE) {
      const chunk = courseIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(",");

      const [outcomesRes, modulesRes, expRes, assRes, refRes] = await this.db.batch<any>([
        this.db.prepare(`SELECT course_id, count(*) as cnt FROM course_outcomes WHERE course_id IN (${placeholders}) GROUP BY course_id`).bind(...chunk),
        this.db.prepare(`SELECT course_id, count(*) as cnt FROM modules WHERE course_id IN (${placeholders}) GROUP BY course_id`).bind(...chunk),
        this.db.prepare(`SELECT course_id, count(*) as cnt FROM experiments WHERE course_id IN (${placeholders}) GROUP BY course_id`).bind(...chunk),
        this.db.prepare(`SELECT course_id, count(*) as cnt FROM assessment_schemes WHERE course_id IN (${placeholders}) GROUP BY course_id`).bind(...chunk),
        this.db.prepare(`SELECT course_id, count(*) as cnt FROM reference_books WHERE course_id IN (${placeholders}) GROUP BY course_id`).bind(...chunk),
      ]);

      for (const r of (outcomesRes.results ?? [])) outcomesCount.set(r.course_id, Number(r.cnt) || 0);
      for (const r of (modulesRes.results ?? [])) modulesCount.set(r.course_id, Number(r.cnt) || 0);
      for (const r of (expRes.results ?? [])) expCount.set(r.course_id, Number(r.cnt) || 0);
      for (const r of (assRes.results ?? [])) assCount.set(r.course_id, Number(r.cnt) || 0);
      for (const r of (refRes.results ?? [])) refCount.set(r.course_id, Number(r.cnt) || 0);
    }

    return courseRows.map(row => ({
      ...row,
      faculty_name: (row.faculty_name as string) || "",
      outcomes: Array.from({ length: outcomesCount.get(row.id) || 0 }, (_, i) => ({ code: `CO${i+1}` })),
      modules: Array.from({ length: modulesCount.get(row.id) || 0 }, (_, i) => ({ number: i + 1 })),
      experiments: Array.from({ length: expCount.get(row.id) || 0 }, (_, i) => ({ number: i + 1 })),
      assessments: Array.from({ length: assCount.get(row.id) || 0 }, (_, i) => ({ component: `C${i+1}` })),
      reference_books: Array.from({ length: refCount.get(row.id) || 0 }, (_, i) => ({ title: `B${i+1}` })),
    })) as unknown as CourseRow[];
  }

  async detail(id: string) {
    // One batched round trip for the course and its flat child collections.
    // Only module topics need a follow-up lookup because they key off module ids.
    const [courseResult, outcomes, modulesResult, experiments, assessments, referenceBooks, comments, components] = await this.db.batch<any>([
      this.db.prepare("SELECT * FROM courses WHERE id = ?").bind(id),
      this.db.prepare("SELECT *, sort_order AS `order` FROM course_outcomes WHERE course_id = ? ORDER BY sort_order, code").bind(id),
      this.db.prepare("SELECT * FROM modules WHERE course_id = ? ORDER BY number").bind(id),
      this.db.prepare("SELECT *, number AS `order` FROM experiments WHERE course_id = ? ORDER BY number").bind(id),
      this.db.prepare("SELECT *, sort_order AS `order` FROM assessment_schemes WHERE course_id = ? ORDER BY sort_order").bind(id),
      this.db.prepare("SELECT *, sort_order AS `order` FROM reference_books WHERE course_id = ? ORDER BY is_textbook, sort_order").bind(id),
      this.db.prepare("SELECT rc.*, trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) AS reviewer_name FROM reviewer_comments rc LEFT JOIN profiles p ON p.id = rc.reviewer_user_id WHERE rc.course_id = ? AND rc.status = 'SUBMITTED' ORDER BY rc.section_key, rc.created_at DESC").bind(id),
      this.db.prepare("SELECT * FROM course_teaching_components WHERE course_id = ? ORDER BY sort_order ASC").bind(id),
    ]);

    const course = (courseResult.results ?? [])[0] as CourseRow | undefined;
    if (!course) return null;

    const moduleRows = (modulesResult.results ?? []) as any[];
    const topicsByModule = new Map<string, any[]>();
    if (moduleRows.length > 0) {
      const moduleIds = moduleRows.map((m) => m.id);
      const placeholders = moduleIds.map(() => "?").join(",");
      const topicsResult = await this.db
        .prepare(`SELECT *, sort_order AS \`order\` FROM topics WHERE module_id IN (${placeholders}) ORDER BY sort_order`)
        .bind(...moduleIds)
        .all<any>();
      for (const topic of topicsResult.results ?? []) {
        const key = String(topic.module_id);
        const list = topicsByModule.get(key);
        if (list) list.push(topic);
        else topicsByModule.set(key, [topic]);
      }
    }

    return serializeCourse({
      ...course,
      outcomes: (outcomes.results ?? []).map((o: any) => ({
        ...o,
        po_map: typeof o.po_map === "string" ? parseJson(o.po_map, {}) : (o.po_map || {})
      })),
      modules: moduleRows.map((m) => ({ ...m, topics: topicsByModule.get(String(m.id)) ?? [] })),
      experiments: experiments.results ?? [],
      assessments: assessments.results ?? [],
      reference_books: referenceBooks.results ?? [],
      comments: comments.results ?? [],
      components: components.results ?? [],
    });
  }
}

export class ModulesRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "modules", ["course_id", "number", "title", "contact_hours", "content", "references"], ["course_id"]);
  }

  async forCourse(courseId: string) {
    const modules = (await this.db.prepare("SELECT * FROM modules WHERE course_id = ? ORDER BY number").bind(courseId).all()).results ?? [];
    if (modules.length === 0) return [];
    const moduleIds = modules.map((m) => m.id);
    const placeholders = moduleIds.map(() => "?").join(",");
    const topicsResult = await this.db.prepare(`SELECT *, sort_order AS \`order\` FROM topics WHERE module_id IN (${placeholders}) ORDER BY sort_order`).bind(...moduleIds).all();
    const topics = topicsResult.results ?? [];
    
    const topicsByModule: Record<string, any[]> = {};
    for (const topic of topics) {
      const mId = String(topic.module_id);
      if (!topicsByModule[mId]) topicsByModule[mId] = [];
      topicsByModule[mId].push(topic);
    }

    return modules.map((module) => ({
      ...module,
      topics: topicsByModule[String(module.id)] ?? [],
    }));
  }
}

export class TopicsRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "topics", ["module_id", "title", "description", "sort_order"], ["module_id"]);
  }
}

export class OutcomesRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "course_outcomes", ["course_id", "code", "description", "bloom_level", "sort_order", "po_map"], ["course_id"]);
  }
}

export class ExperimentsRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "experiments", ["course_id", "number", "title", "description", "hours"], ["course_id"]);
  }
}

export class AssessmentsRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "assessment_schemes", ["course_id", "component", "marks", "description", "sort_order"], ["course_id"]);
  }
}

export class ReferenceBooksRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "reference_books", ["course_id", "title", "authors", "publisher", "edition", "year", "is_textbook", "sort_order"], ["course_id", "is_textbook"]);
  }
}

export class ReviewerRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "reviewer_comments", ["course_id", "reviewer_user_id", "section_key", "section_label", "body", "is_resolved", "resolved_by_user_id", "resolved_at", "status", "submitted_at"], ["course_id", "section_key", "is_resolved", "status"]);
  }
}

export class WorkflowRepository extends BaseRepository<Record<string, unknown>> {
  constructor(db: D1Database) {
    super(db, "approval_workflows", ["course_id", "actor_user_id", "from_status", "to_status", "decision", "note"], ["course_id", "decision", "actor_user_id"]);
  }
}

export function serializeCourse<T extends Record<string, unknown>>(row: T) {
  return {
    ...row,
    faculty: row.faculty_user_id,
    approved_by: row.approved_by_user_id,
    faculty_name: row.faculty_name ?? "",
    last_modified: row.updated_at,
    total_marks: Number(row.internal_marks ?? 0) + Number(row.external_marks ?? 0),
    online_resources: parseJson(row.online_resources, []),
    section_order: parseJson(row.section_order, []),
    outcomes: Array.isArray(row.outcomes) ? row.outcomes : [],
    modules: Array.isArray(row.modules) ? row.modules : [],
    experiments: Array.isArray(row.experiments) ? row.experiments : [],
    assessments: Array.isArray(row.assessments) ? row.assessments : [],
    reference_books: Array.isArray(row.reference_books) ? row.reference_books : [],
  };
}
