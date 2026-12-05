# Curriculum Workflow Implementation Plan

> For agentic workers: use scoped implementation tasks with behavior tests and independent review.

**Goal:** Give the first-year HOD a way to release an official subject plan, then let department HODs and teachers author, approve, and finalize a study year against that plan.

**Architecture:** Keep program schemes and courses as the working records. Add a college cohort, versioned catalog snapshots and per-department handoff acknowledgments. Save completed booklets as immutable data and render them to PDFs in Workers KV.

**Tech stack:** Next.js, React, Hono, Cloudflare Workers, D1, Workers KV.

## Constraints

- An academic session, entering batch, study year, and printed revision are separate. Use Semesters 1–2, 3–4, 5–6, and 7–8 for the four UG study years.
- Preserve imported course codes exactly. FE covers show both shared library subjects and program-specific editions. Use the subject row ID for identity.
- The FE HOD controls the plan for linked schemes. The receiving department HOD acknowledges the released version for the same batch and completes Year 2 onward. Keep legacy records readable.
- Teacher access is course-scoped. Different teachers work in parallel, with one accountable teacher per subject. Only drafts and returned syllabi accept content changes.
- Approval and public rendering use real, versioned data. Use Workers KV for files. Leave remote deployment and existing storage objects intact during local implementation.

## Tasks

1. Lock down authenticated caching; check private and public responses through Hono. Verify KV-only font fetch, PDF download, render storage and failure paths.
2. Repair migration, rollover and archive compatibility. Test a fresh schema, a populated upgrade, and repeat rollover behavior.
3. Make submission and HOD review stateful across frontend and backend. Validate course-type requirements, enforce read-only submitted states, capture return notes and notifications, and authorize assigned teachers and department HODs.
4. Add central cohort setup, linked schemes, a versioned FE catalog release, and per-department acknowledgment. Gate later-year authoring on the recorded handoff. Test a cohort with at least two linked programs, including a subject with separate program codes.
5. Gate year completion on both semesters and approved syllabi. Store real snapshot data per release, use a correctly labelled booklet for the selected study year, and report the actual render status to the publisher.

## Review focus

- A later session advances the existing batch without changing its codes or recreating its FE offerings.
- A disallowed department receives neither cached draft data nor permission to mutate catalog or syllabus rows.
- Save followed immediately by submit produces a version containing the latest edit.
- Reassignment preserves draft data and revokes the old teacher's edit scope.
- A failed PDF render remains downloadable only as the available print snapshot, and never claims a stored PDF exists.
