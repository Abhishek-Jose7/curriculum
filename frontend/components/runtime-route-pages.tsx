"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { CurriculumEditor } from "@/components/curriculum/curriculum-editor";
import { CoursePrint } from "@/components/print/course-print";
import { apiFetch } from "@/lib/api";
import { printAcademicYear, printCourses, printDepartment } from "@/lib/print-fixture";

function pathParts(pathname: string) {
  return pathname.split("/").filter(Boolean);
}

export function CourseEditorRuntime() {
  const pathname = usePathname();
  const id = pathParts(pathname)[1] ?? "_";
  return (
    <AppShell>
      <CurriculumEditor courseId={id} />
    </AppShell>
  );
}

export function CoursePrintRuntime({ reviewerMode = false }: { reviewerMode?: boolean }) {
  const pathname = usePathname();
  const parts = pathParts(pathname);
  const id = reviewerMode ? parts[3] ?? "_" : parts[2] ?? "_";
  const fallback = printCourses.find((course) => String(course.id) === id || course.code === id) ?? printCourses[0];
  const [course, setCourse] = useState<any>(fallback);

  useEffect(() => {
    let cancelled = false;
    void apiFetch<any>(`/courses/${encodeURIComponent(id)}/`)
      .then((remoteCourse) => { if (!cancelled) setCourse(remoteCourse); })
      .catch(() => { /* Keep the local print fixture available for offline/invalid IDs. */ });
    return () => { cancelled = true; };
  }, [id]);

  return <CoursePrint course={course} department={printDepartment} academicYear={printAcademicYear} reviewerMode={reviewerMode} />;
}

