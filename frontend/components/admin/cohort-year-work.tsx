"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { apiFetch } from "@/lib/api";
import { PAIR_SEMESTERS, type CurriculumScheme, type SchemeCourseRow, type YearOfStudy } from "@/types/scheme";
import type { CourseStatus } from "@/types/curriculum";

const YEAR_LABELS: Record<YearOfStudy, string> = { FE: "First year", SE: "Second year", TE: "Third year", BE: "Final year" };
type Teacher = { id: string; first_name: string; last_name: string; email: string };

function message(error: unknown): string {
  const fallback = error instanceof Error ? error.message : "The request failed.";
  try {
    const body = JSON.parse(fallback);
    return body.detail || (body.incomplete_semesters?.length && `Finish the subject list for Semester ${body.incomplete_semesters.join(" and ")} first.`) || fallback;
  } catch {
    return fallback;
  }
}

export function CohortYearWork({ schemeId, departmentId, canAcknowledge, released, initialYear }: {
  schemeId: string; departmentId: string; released: boolean; canAcknowledge: boolean; initialYear: YearOfStudy;
}) {
  const [expanded, setExpanded] = useState(false);
  const [year, setYear] = useState<YearOfStudy>(initialYear);
  const [scheme, setScheme] = useState<CurriculumScheme | null>(null);
  const [rows, setRows] = useState<SchemeCourseRow[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pair = PAIR_SEMESTERS[year];
  const isOpen = pair.every((number) => scheme?.semesters?.find((semester) => semester.number === number)?.is_unlocked);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    Promise.all([
      apiFetch<CurriculumScheme>(`/curriculum-schemes/${schemeId}`),
      apiFetch<Teacher[]>(`/profiles/faculty/?role=FACULTY&department_id=${encodeURIComponent(departmentId)}`),
      ...PAIR_SEMESTERS[year].map((semester) => apiFetch<SchemeCourseRow[]>(`/curriculum-schemes/${schemeId}/semesters/${semester}/courses`)),
    ]).then(([current, staff, ...courses]) => {
      if (cancelled) return;
      setScheme(current);
      setTeachers(staff);
      setRows(courses.flat());
    }).catch((err) => {
      if (!cancelled) setError(message(err));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [expanded, year, schemeId, departmentId]);

  async function openYear() {
    setBusy("open");
    setError("");
    try {
      await apiFetch(`/curriculum-schemes/${schemeId}/unlock-pair`, {
        method: "POST", body: JSON.stringify({ year_of_study: year }),
      });
      setScheme(await apiFetch<CurriculumScheme>(`/curriculum-schemes/${schemeId}`));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function assign(courseId: string, teacherId: string) {
    setBusy(courseId);
    setError("");
    try {
      await apiFetch(`/courses/${courseId}/assign-faculty/`, {
        method: "PATCH", body: JSON.stringify({ faculty_user_id: teacherId || null }),
      });
      setRows((current) => current.map((row) => row.id === courseId ? { ...row, faculty_user_id: teacherId || null } : row));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="border-t p-4">
      <Button size="sm" variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Hide teacher assignments" : "Manage year and assign teachers"}
      </Button>
      {expanded && <div className="mt-3 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">Study year
            <select className="ml-2 rounded border bg-background px-2 py-1.5" value={year} onChange={(event) => setYear(event.target.value as YearOfStudy)} disabled={busy !== null}>
              {Object.entries(YEAR_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {!loading && scheme && !isOpen && <Button size="sm" onClick={() => void openYear()} disabled={busy !== null || !released || (year !== "FE" && !canAcknowledge)}>
            {busy === "open" ? "Opening…" : "Open for drafting"}
          </Button>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {loading ? <p role="status" className="text-sm text-muted-foreground">Loading year…</p> : !released ? (
          <p className="text-sm text-muted-foreground">The FE HOD must release the catalog before drafting can begin.</p>
        ) : year !== "FE" && !canAcknowledge ? (
          <p className="text-sm text-muted-foreground">Acknowledge the catalog release before opening this year.</p>
        ) : isOpen ? (
          <div className="space-y-2">
            {!teachers.length && <p className="text-sm text-muted-foreground">Add teachers in <Link className="underline" href="/admin">Admin Controls</Link> before assigning subjects.</p>}
            {rows.map((row) => (
              <div key={row.id} className="grid gap-2 rounded border p-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(150px,0.45fr)_auto] sm:items-center">
                <span className="text-sm"><strong>{row.code}</strong> {row.title}</span>
                <StatusBadge status={row.status as CourseStatus} />
                <select aria-label={`Teacher for ${row.code}`} className="w-full rounded border bg-background px-2 py-1.5 text-sm" value={row.faculty_user_id ?? ""} disabled={busy !== null} onChange={(event) => void assign(row.id, event.target.value)}>
                  <option value="">Unassigned</option>
                  {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{[teacher.first_name, teacher.last_name].filter(Boolean).join(" ") || teacher.email}</option>)}
                </select>
                <Link className="text-sm text-primary underline" href={row.status === "SUBMITTED" || row.status === "UNDER_REVIEW" ? `/review?course=${encodeURIComponent(row.id)}` : `/courses/${encodeURIComponent(row.id)}`}>
                  {row.status === "SUBMITTED" || row.status === "UNDER_REVIEW" ? "Review" : "View syllabus"}
                </Link>
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-muted-foreground">Open both semesters before assigning teachers.</p>}
      </div>}
    </section>
  );
}
