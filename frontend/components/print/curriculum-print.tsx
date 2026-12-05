"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { InstitutionalHeader } from "@/components/print/course-print";

type Department = { id: string | number; code: string; name: string; college_name: string; university_name: string };
type TeachingComponent = {
  component_type: string;
  hours?: number | null;
  credit_points?: number | null;
  total_marks?: number | null;
  ise_marks?: number | null;
  mse_marks?: number | null;
  ese_min_marks?: number | null;
  ese_max_marks?: number | null;
};
type PublishedCourse = {
  id: string;
  code: string;
  title: string;
  course_type: string;
  components?: TeachingComponent[];
  lecture_hours?: number;
  tutorial_hours?: number;
  practical_hours?: number;
  self_learning_hours?: number;
  credits?: number;
  total_credits?: number | null;
  internal_marks?: number;
  external_marks?: number;
  objectives?: string;
  pre_requisites?: string;
  syllabus_intro?: string;
  outcomes?: { code: string; description: string; bloom_level?: string; po_map?: Record<string, number> }[];
  modules?: { number: number; title: string; content?: string; contact_hours?: number; references?: string; topics?: { title: string; description?: string }[] }[];
  experiments?: { number: number; title: string; description?: string; hours?: number }[];
  assessments?: { component: string; marks?: number; description?: string }[];
  reference_books?: { title: string; authors?: string; publisher?: string; edition?: string; year?: string; is_textbook?: number }[];
  online_resources?: string[];
};
type Semester = { id: string; number: number; title: string; courses: PublishedCourse[] };
type Elective = { id: string; track_name?: string; sem5_code?: string; sem5_title?: string; sem6_code?: string; sem6_title?: string };

export type PublishedBooklet = {
  department: Department;
  scheme: { id: string; entering_year: string; scheme_year_code: string } | null;
  preamble: { content: string } | null;
  year_of_study: "FE" | "SE" | "TE" | "BE";
  academic_year_name: string;
  revision_label: string;
  approved_at: string;
  approved_by: string;
  semesters: Semester[];
  detailed_courses: PublishedCourse[];
  electives: { tracks: Elective[]; labs: Elective[]; aec: Elective[] };
};

const STUDY_YEAR = {
  FE: { title: "First Year", semesters: [1, 2] },
  SE: { title: "Second Year", semesters: [3, 4] },
  TE: { title: "Third Year", semesters: [5, 6] },
  BE: { title: "Final Year", semesters: [7, 8] },
};
const DISPLAY_FONT = "Times New Roman Custom";
const fontStyles = `
  @font-face { font-family: '${DISPLAY_FONT}'; src: url('/fonts/times.ttf') format('truetype'); font-weight: 400; }
  @font-face { font-family: '${DISPLAY_FONT}'; src: url('/fonts/timesbd.ttf') format('truetype'); font-weight: 700; }
`;

export function CurriculumPrint({ data, error }: { data?: PublishedBooklet; error?: string }) {
  const [fontsLoaded, setFontsLoaded] = useState(false);
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    Promise.all([
      document.fonts.load(`400 12pt "${DISPLAY_FONT}"`),
      document.fonts.load(`700 12pt "${DISPLAY_FONT}"`),
    ]).then(() => {
      if (!cancelled) setFontsLoaded(true);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [data]);

  if (error || !data || !STUDY_YEAR[data.year_of_study]) {
    return <main className="p-8"><h1>Published booklet unavailable</h1><p>{error ?? "Choose a booklet from the curriculum archive."}</p></main>;
  }

  const year = STUDY_YEAR[data.year_of_study];
  const semesters = data.semesters.filter((semester) => year.semesters.includes(semester.number));
  return (
    <div className="booklet-wrapper" style={{ fontFamily: `"${DISPLAY_FONT}", serif` }}>
      <style>{fontStyles}</style>
      <aside className="screen-toolbar no-print fixed inset-x-0 top-0 z-50 flex items-center justify-between bg-[#1B2430] px-6 py-3 text-white">
        <a href="/publishing" className="flex items-center gap-2 text-sm"><ArrowLeft className="h-4 w-4" /> Publishing</a>
        <button onClick={() => window.print()} disabled={!fontsLoaded} className="flex items-center gap-2 rounded border px-4 py-2 text-sm">
          <Printer className="h-4 w-4" /> Print / Save as PDF
        </button>
      </aside>
      <main className="print-document pt-12 print:pt-0" data-fonts-loaded={fontsLoaded ? "true" : "false"}>
        <section className="cover-page page">
          <InstitutionalHeader department={data.department} />
          <div className="cover-content">
            <h1 className="doc-title">Curriculum Structure</h1>
            <h2 className="cover-program">{year.title} Undergraduate · {data.department.name}</h2>
            <p>Academic session {data.academic_year_name}</p>
            {data.scheme && <p>Entering batch {data.scheme.entering_year}</p>}
            <p>Revision {data.revision_label}</p>
            <p>Signed off by {data.approved_by} on {new Date(data.approved_at).toLocaleDateString("en-GB", { timeZone: "UTC" })}</p>
          </div>
        </section>
        {data.preamble?.content && (
          <section className="preamble-page page">
            <InstitutionalHeader department={data.department} />
            <h2 className="section-label">Preamble</h2>
            <p className="whitespace-pre-wrap">{data.preamble.content}</p>
          </section>
        )}
        <section className="page">
          <InstitutionalHeader department={data.department} />
          <h1 className="doc-title">Semesterwise Curriculum Structure</h1>
          {semesters.map((semester) => <SemesterTable key={semester.id} semester={semester} />)}
          {data.year_of_study === "TE" && <Electives electives={data.electives} />}
        </section>
        {data.detailed_courses.map((course) => <CourseContent key={course.id} course={course} department={data.department} />)}
      </main>
    </div>
  );
}

function teachingTotals(course: PublishedCourse) {
  const components = course.components ?? [];
  const hours = (type: string) => components.filter((row) => row.component_type === type).reduce((total, row) => total + (row.hours ?? 0), 0);
  const marks = components.reduce((total, row) => total + (row.total_marks ?? ((row.ise_marks ?? 0) + (row.mse_marks ?? 0) + (row.ese_max_marks ?? 0))), 0);
  return {
    lecture: components.length ? hours("TH") : course.lecture_hours ?? 0,
    tutorial: components.length ? hours("TU") : course.tutorial_hours ?? 0,
    practical: components.length ? hours("PR") : course.practical_hours ?? 0,
    credits: course.total_credits ?? course.credits ?? 0,
    marks: components.length ? marks : (course.internal_marks ?? 0) + (course.external_marks ?? 0),
  };
}

function SemesterTable({ semester }: { semester: Semester }) {
  const rows = semester.courses.map((course) => ({ ...course, teaching: teachingTotals(course) }));
  return (
    <div className="semester-block">
      <h2 className="semester-subtitle">{semester.title || `Semester ${semester.number}`}</h2>
      <table className="official-table">
        <thead><tr><th>Code</th><th>Subject</th><th>L</th><th>T</th><th>P</th><th>Credits</th><th>Marks</th></tr></thead>
        <tbody>{rows.map(({ id, code, title, teaching }) => (
          <tr key={id}><td>{code}</td><td>{title}</td><td>{teaching.lecture}</td><td>{teaching.tutorial}</td><td>{teaching.practical}</td><td>{teaching.credits}</td><td>{teaching.marks}</td></tr>
        ))}</tbody>
        <tfoot><tr><th colSpan={5}>Total</th><th>{rows.reduce((total, row) => total + row.teaching.credits, 0)}</th><th>{rows.reduce((total, row) => total + row.teaching.marks, 0)}</th></tr></tfoot>
      </table>
    </div>
  );
}

function Electives({ electives }: { electives: PublishedBooklet["electives"] }) {
  const rows = [...electives.tracks, ...electives.labs];
  if (!rows.length) return null;
  return (
    <section className="electives-block">
      <h2 className="section-label">Electives</h2>
      <table className="official-table">
        <thead><tr><th>Track</th><th>Semester V</th><th>Semester VI</th></tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.id}><td>{row.track_name}</td><td>{row.sem5_code} {row.sem5_title}</td><td>{row.sem6_code} {row.sem6_title}</td></tr>
        ))}</tbody>
      </table>
    </section>
  );
}

function CourseContent({ course, department }: { course: PublishedCourse; department: Department }) {
  const { lecture, tutorial, practical, credits, marks } = teachingTotals(course);
  return (
    <article className="course-section page">
      <InstitutionalHeader department={department} />
      <h1 className="doc-title">{course.code} · {course.title}</h1>
      <p>{credits} credits · L/T/P {lecture}/{tutorial}/{practical} · {marks} marks</p>
      {course.pre_requisites && <p><strong>Prerequisites</strong> {course.pre_requisites}</p>}
      {course.syllabus_intro && <p>{course.syllabus_intro}</p>}
      {course.objectives && <><h2 className="section-label">Objectives</h2><p>{course.objectives}</p></>}
      {!!course.outcomes?.length && <>
        <h2 className="section-label">Course outcomes</h2>
        <table className="official-table">
          <thead><tr><th>Outcome</th><th>Description</th><th>Bloom level</th><th>Program mapping</th></tr></thead>
          <tbody>{course.outcomes.map((row) => (
            <tr key={row.code}><td>{row.code}</td><td>{row.description}</td><td>{row.bloom_level}</td><td>{Object.entries(row.po_map ?? {}).map(([code, value]) => `${code}: ${value}`).join(", ")}</td></tr>
          ))}</tbody>
        </table>
      </>}
      {!!course.modules?.length && <>
        <h2 className="section-label">Modules</h2>
        {course.modules.map((module) => (
          <section key={module.number}>
            <h3>{module.number}. {module.title} {module.contact_hours ? `(${module.contact_hours} hours)` : ""}</h3>
            {module.content && <p className="whitespace-pre-wrap">{module.content}</p>}
            {module.topics?.map((topic, index) => <p key={index}>{topic.title}{topic.description && ` · ${topic.description}`}</p>)}
            {module.references && <p>References {module.references}</p>}
          </section>
        ))}
      </>}
      {!!course.experiments?.length && <>
        <h2 className="section-label">Practical work</h2>
        <ol>{course.experiments.map((row) => <li key={row.number}>{row.title}{row.description && ` · ${row.description}`}</li>)}</ol>
      </>}
      {!!course.assessments?.length && <>
        <h2 className="section-label">Assessment</h2>
        <ul>{course.assessments.map((row, index) => (
          <li key={index}>{row.component}{row.marks != null && ` (${row.marks} marks)`}{row.description && ` · ${row.description}`}</li>
        ))}</ul>
      </>}
      {!!course.reference_books?.length && <>
        <h2 className="section-label">References</h2>
        <ul>{course.reference_books.map((book, index) => (
          <li key={index}>{[book.title, book.authors, book.publisher, book.edition, book.year].filter(Boolean).join(", ")}</li>
        ))}</ul>
      </>}
      {!!course.online_resources?.length && <>
        <h2 className="section-label">Online resources</h2>
        <ul>{course.online_resources.map((resource, index) => <li key={index}>{resource}</li>)}</ul>
      </>}
    </article>
  );
}
