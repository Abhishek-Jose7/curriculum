import { deepEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import { canEditSyllabus, missingSyllabusFields, reviewTarget } from "../src/services/courseWorkflow.ts";

const common = {
  objectives: "Understand and apply the underlying concepts.",
  outcomes: [{ description: "Explain the key concepts." }],
  assessments: [{ component: "Practical assessment" }],
};

test("submitting a lab requires practical content and does not require lecture modules", () => {
  deepEqual(missingSyllabusFields({ ...common, course_type: "LAB" }), ["Experiments or practical work"]);
  deepEqual(missingSyllabusFields({
    ...common, course_type: "LAB", experiments: [{ title: "Run the structured practical" }],
  }), []);
});

test("combined theory and lab need both real theory modules and practical work", () => {
  deepEqual(missingSyllabusFields({
    ...common, course_type: "THEORY_LAB", modules: [{ title: "Unit 1", content: "  " }],
    reference_books: [{ title: "Course reading" }],
  }), ["Modules", "Experiments or practical work"]);
});

test("a submitted or approved syllabus cannot be edited without a return for changes", () => {
  equal(canEditSyllabus("DRAFT"), true);
  equal(canEditSyllabus("CHANGES_REQUESTED"), true);
  for (const status of ["SUBMITTED", "UNDER_REVIEW", "APPROVED", "PUBLISHED", "LOCKED"]) {
    equal(canEditSyllabus(status), false);
  }
});

test("HOD decisions require a submitted syllabus and meaningful feedback for returns", () => {
  equal(reviewTarget("DRAFT", "APPROVE", ""), null);
  equal(reviewTarget("SUBMITTED", "APPROVE", ""), "APPROVED");
  equal(reviewTarget("UNDER_REVIEW", "REQUEST_CHANGES", "   "), null);
  equal(reviewTarget("UNDER_REVIEW", "REQUEST_CHANGES", "Add your lab rubric."), "CHANGES_REQUESTED");
  equal(reviewTarget("APPROVED", "PUBLISH", ""), null);
});
