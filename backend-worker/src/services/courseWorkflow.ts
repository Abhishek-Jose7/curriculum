import type { CourseStatus, WorkflowDecision } from "../types";

type Syllabus = {
  course_type?: string;
  objectives?: unknown;
  outcomes?: { description?: unknown }[];
  assessments?: { component?: unknown }[];
  modules?: { title?: unknown; content?: unknown }[];
  experiments?: { title?: unknown }[];
  reference_books?: { title?: unknown }[];
};

const hasText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;

export function canEditSyllabus(status: string): boolean {
  return status === "DRAFT" || status === "CHANGES_REQUESTED";
}

export function missingSyllabusFields(course: Syllabus): string[] {
  const missing: string[] = [];
  if (!hasText(course.objectives)) missing.push("Objectives");
  if (!course.outcomes?.some((row) => hasText(row.description))) missing.push("Course outcomes");
  if (!course.assessments?.some((row) => hasText(row.component))) missing.push("Assessments");

  const hasModules = course.modules?.some((row) => hasText(row.title) && hasText(row.content));
  const hasPracticalWork = course.experiments?.some((row) => hasText(row.title));
  if (course.course_type === "PROJECT") {
    if (!hasModules && !hasPracticalWork) missing.push("Project scope or practical work");
    return missing;
  }
  if (course.course_type !== "LAB") {
    if (!hasModules) missing.push("Modules");
    if (!course.reference_books?.some((row) => hasText(row.title))) missing.push("References");
  }
  if ((course.course_type === "LAB" || course.course_type === "THEORY_LAB") && !hasPracticalWork) {
    missing.push("Experiments or practical work");
  }
  return missing;
}

export function reviewTarget(
  current: string,
  decision: WorkflowDecision,
  note: string,
): CourseStatus | null {
  if (current !== "SUBMITTED" && current !== "UNDER_REVIEW") return null;
  if (decision === "APPROVE") return "APPROVED";
  if ((decision === "REQUEST_CHANGES" || decision === "REJECT") && hasText(note)) {
    return "CHANGES_REQUESTED";
  }
  return null;
}
