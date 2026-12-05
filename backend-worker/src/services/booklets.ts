import { CompileOrderRepository, ElectivesRepository, PreamblesRepository, TeachingComponentsRepository } from "../repositories/schemes";
import { PAIR_SEMESTERS, type YearOfStudy } from "../types/scheme";

type Semester = { id: string; number: number; title: string; ordinance: string };
type Course = Record<string, any> & {
  id: string;
  semester_id: string;
  code: string;
  title: string;
  status: string;
  updated_at: string;
};

const BOOKLET_FIELDS = [
  "id", "semester_id", "code", "title", "course_type", "vertical", "sub_vertical",
  "lecture_hours", "tutorial_hours", "practical_hours", "self_learning_hours",
  "lecture_credits", "tutorial_credits", "practical_credits", "credits", "total_credits",
  "internal_marks", "external_marks", "passing_marks", "duration_hours", "objectives",
  "syllabus_intro", "pre_requisites", "online_resources",
] as const;

function indexRows(rows: Record<string, any>[], key: string) {
  const grouped = new Map<string, Record<string, any>[]>();
  for (const row of rows) {
    const id = String(row[key]);
    const group = grouped.get(id) ?? [];
    group.push(row);
    grouped.set(id, group);
  }
  return grouped;
}

function jsonField(value: any, fallback: object) {
  return typeof value === "string" ? JSON.parse(value) ?? fallback : value ?? fallback;
}

export class BookletNotReady extends Error {
  constructor(message: string, readonly blockingCourses: string[] = []) {
    super(message);
  }
}

export async function collectBooklet(
  db: D1Database,
  input: { schemeId?: string; academicYearId?: string; departmentId: string; yearOfStudy: YearOfStudy },
) {
  const pair = PAIR_SEMESTERS[input.yearOfStudy];
  const scope = input.schemeId ? "s.scheme_id = ?" : "s.scheme_id IS NULL AND s.academic_year_id = ?";
  const bindings = [input.departmentId, input.schemeId ?? input.academicYearId, ...pair];
  const matchingSemesters = `s.department_id = ? AND ${scope} AND s.number IN (?, ?)`;
  const [semestersResult, courseResult] = await db.batch([
    db.prepare(`SELECT s.id, s.number, s.title, s.ordinance FROM semesters s
      WHERE ${matchingSemesters} ORDER BY s.number`).bind(...bindings),
    db.prepare(`SELECT c.* FROM courses c JOIN semesters s ON s.id = c.semester_id
      WHERE ${matchingSemesters} ORDER BY s.number, c.code`).bind(...bindings),
  ]);
  const semesters = semestersResult.results as Semester[];
  const courses = courseResult.results as Course[];
  if (semesters.length !== 2 || semesters.some((semester) => !courses.some((course) => course.semester_id === semester.id))) {
    throw new BookletNotReady(`Add subjects to both Semesters ${pair[0]} and ${pair[1]} before finishing the year.`);
  }
  const blocking = courses.filter((course) => !["APPROVED", "PUBLISHED"].includes(course.status));
  if (blocking.length) {
    throw new BookletNotReady("Approve every syllabus in this year before publishing.", blocking.map((course) => course.code));
  }

  const department = await db.prepare("SELECT id, code, name, college_name, university_name, logo_url FROM departments WHERE id = ?")
    .bind(input.departmentId).first();
  const preamble = await PreamblesRepository.get(db, input.departmentId);
  const courseIds = courses.map((course) => course.id);
  const components = await TeachingComponentsRepository.forCourses(db, courseIds);
  const outcomes: Record<string, any>[] = [];
  const modules: Record<string, any>[] = [];
  const experiments: Record<string, any>[] = [];
  const assessments: Record<string, any>[] = [];
  const references: Record<string, any>[] = [];
  const topics: Record<string, any>[] = [];
  const relations = [
    ["course_outcomes", "sort_order, code", outcomes],
    ["modules", "number", modules],
    ["experiments", "number", experiments],
    ["assessment_schemes", "sort_order", assessments],
    ["reference_books", "is_textbook DESC, sort_order", references],
  ] as const;
  for (let start = 0; start < courseIds.length; start += 80) {
    const ids = courseIds.slice(start, start + 80);
    const placeholders = ids.map(() => "?").join(", ");
    const result = await db.batch<Record<string, any>>(relations.map(([table, order]) => db
      .prepare(`SELECT * FROM ${table} WHERE course_id IN (${placeholders}) ORDER BY ${order}`)
      .bind(...ids)));
    result.forEach((row, index) => relations[index][2].push(...row.results));
  }
  for (let start = 0; start < modules.length; start += 80) {
    const ids = modules.slice(start, start + 80).map((module) => module.id);
    const result = await db.prepare(`SELECT * FROM topics WHERE module_id IN (${ids.map(() => "?").join(", ")}) ORDER BY sort_order`)
      .bind(...ids).all<Record<string, any>>();
    topics.push(...result.results);
  }
  const outcomesByCourse = indexRows(outcomes, "course_id");
  const modulesByCourse = indexRows(modules, "course_id");
  const experimentsByCourse = indexRows(experiments, "course_id");
  const assessmentsByCourse = indexRows(assessments, "course_id");
  const referencesByCourse = indexRows(references, "course_id");
  const topicsByModule = indexRows(topics, "module_id");
  const summary = (course: Course) => ({
    ...Object.fromEntries(BOOKLET_FIELDS.map((field) => [field, course[field]])),
    online_resources: jsonField(course.online_resources, []),
    components: components.get(course.id) ?? [],
  });
  const order = input.schemeId ? await CompileOrderRepository.get(db, input.schemeId, input.yearOfStudy) : null;
  const position = new Map((order ?? []).map((id, index) => [id, index]));
  const electives = input.schemeId ? await ElectivesRepository.listForScheme(db, input.schemeId) : [];
  const details = [...courses].sort((a, b) => (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity))
    .map((course) => ({
      ...summary(course),
      outcomes: (outcomesByCourse.get(course.id) ?? []).map((row) => ({ ...row, po_map: jsonField(row.po_map, {}) })),
      modules: (modulesByCourse.get(course.id) ?? []).map((row) => ({ ...row, topics: topicsByModule.get(row.id) ?? [] })),
      experiments: experimentsByCourse.get(course.id) ?? [],
      assessments: assessmentsByCourse.get(course.id) ?? [],
      reference_books: referencesByCourse.get(course.id) ?? [],
    }));
  return {
    draftFingerprint: JSON.stringify(courses.map(({ id, updated_at }) => ({ id, updated_at }))),
    courseIds,
    data: {
      department,
      preamble,
      year_of_study: input.yearOfStudy,
      semesters: semesters.map((semester) => ({
        ...semester,
        courses: courses.filter((course) => course.semester_id === semester.id).map(summary),
      })),
      electives: {
        tracks: electives.filter((row) => row.category === "TRACK"),
        labs: electives.filter((row) => row.category === "LAB"),
        aec: electives.filter((row) => row.category === "AEC"),
      },
      detailed_courses: details,
    },
  };
}
