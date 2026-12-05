# Curriculum follow-up fixes

This file collects the open concerns identified while reviewing the app and the 59 curriculum PDFs, plus the issues already addressed in the workflow branch. It is a follow-up checklist, not a claim that the app is production-ready. The workflow changes are on `codex/curriculum-workflow` in commit `0c62a6b`; they have not been merged or deployed.

## Open work

### Before importing or publishing official curricula

- [ ] **Import the source PDFs with provenance.** The PDFs have been reviewed, but their contents have not been bulk-imported as canonical records. Store each original document and record its program, academic session, entering batch, study year/semester, printed revision, effective date, approval/draft status, and source. Do not infer these fields from folder names or cover dates alone. OCR image-only scans and require a person to validate extracted text before publication. Detect duplicate files while retaining references to every source copy.
- [ ] **Resolve source conflicts and revisions.** Some documents contain draft markings, changed credit or teaching-load rules, reused codes, or disagreements between a subject's title and code. Build a review queue so an authorized HOD can resolve each conflict with evidence and retain the decision and source. A folder's academic-year label must not silently decide which revision is official.
- [ ] **Represent elective requirements as rules.** The current curriculum contains elective records, but not every requirement is a standalone subject. Add choice groups such as “choose one LLC,” with allowed options, required count, credits, and the selected option for a cohort. Treat placeholders and pathway/manual references as requirements or attachments, not publishable syllabi.
- [ ] **Add a controlled catalog amendment process.** A released first-year catalog is versioned and protected from silent edits. Add a way to propose, approve, and release corrections or policy changes; preserve prior versions and published booklets; show which later-year plans are affected; and require affected departments to acknowledge the amended version.
- [ ] **Complete archive recovery.** Some historical publication records do not have their original PDF attached. Provide a controlled source-file attachment flow with provenance and an explicit missing-file state. Do not generate a replacement and present it as the original historical booklet.
- [ ] **Validate calendar and cohort edge cases.** Keep entering batch, academic session, study year, semester, revision, and effective date distinct. Pilot transitions where a curriculum revision takes effect mid-session, where a program's PDF covers only some years, and where a plan projects all eight semesters. Confirm the expected session for each cohort-year and define an audited override for genuine exceptions.
- [ ] **Support program-specific and postgraduate structures.** Same-named subjects may have different official codes by program, and postgraduate or specialized curricula can use different year, semester, and credit rules. Confirm that catalog identity and validation remain program-scoped and define separate structures where UG cohort assumptions do not apply.

### Before a college-wide rollout

- [ ] **Finish account onboarding and access operations.** Admins can manage teacher accounts, but automated invitations and campus SSO are not implemented. Define account verification, password recovery, HOD appointment changes, deactivation/offboarding, and how role or department changes affect existing assignments.
- [ ] **Confirm the collaboration model.** The current workflow assigns one accountable teacher to a subject, while different teachers can work on different subjects in parallel. Decide whether multiple co-authors on one syllabus, substitute/backup teachers, or bulk assignment are needed; implement those rules if the pilot requires them.
- [ ] **Complete approval and notification audit details.** Verify that every submission, return, reassignment, approval, catalog release, and acknowledgment retains the actor, timestamp, version, and reason needed for an academic audit. Decide whether in-app notices are enough or whether deadline reminders/email are required.
- [ ] **Run a usability pilot with real staff.** Have teachers and HODs complete a year on desktop and mobile. Check that they can tell which session and cohort they are editing, find assigned subjects, see autosave/submission state, recover from validation errors, and understand what is blocking publication. Fix issues found before onboarding a whole college.
- [ ] **Verify authorization across roles and departments.** Exercise the full route matrix with real-like ADMIN, FE HOD, receiving HOD, assigned teacher, unassigned teacher, and public access. Confirm department isolation, reassignment revocation, private cache behavior, and that only approved frozen releases are public.

### Storage, rendering, and release operations

- [ ] **Prove the deployed configuration.** The code targets a Vercel frontend and a Cloudflare Worker with D1 and KV. No production deployment or live smoke test was performed. Check production secrets, CORS/origins, database migrations, KV namespace bindings, and rollback steps. Wrangler named environments need their own D1/KV bindings; verify the exact environment used by deployment.
- [ ] **Check KV capacity and recovery.** Generated PDFs now use Workers KV after removing R2. Confirm current account limits and usage, enforce the per-file size limit, monitor storage growth, and document backup/restore and retention. Keep transactional curriculum state in D1 rather than relying on KV consistency. Test that published archives remain recoverable if a KV object is missing or a write fails.
- [ ] **Verify real PDF rendering and print fallback.** The automated renderer was exercised with a simulated service, and the app has a browser print fallback. Test the actual Browserless configuration and real browser output with long curricula, page breaks, fonts, non-English text, and missing data. Make the interface distinguish “PDF stored and downloadable” from “ready for staff to print/save.”
- [ ] **Exercise production-like migrations and recovery.** Test migrations against a sanitized copy of existing D1 data, confirm historical rows remain readable, and rehearse backup/restore and rollback before applying changes to production.
- [ ] **Make the checks repeatable in CI.** Keep migration, permission, save/submit race, catalog handoff, publication, render-failure/retry, and archive tests in an automated pre-merge workflow. Add browser-level checks for the main teacher-to-HOD-to-published-booklet path.

## Addressed in the workflow branch

These findings were fixed in commit `0c62a6b` and should remain covered by regression checks:

- Added cohort/year tracking, a versioned first-year subject catalog, department acknowledgments, and program-scoped subject codes.
- Added course-level teacher assignments, save-before-submit behavior, draft/submitted state handling, HOD return notes, and department/course authorization checks.
- Made publication require complete approved semester content and use a frozen snapshot of actual curriculum data; removed the unauthenticated draft/sample booklet path.
- Fixed authenticated response caching and the frontend/server course identifier mismatch.
- Fixed identified schema, rollover, archive-field, and route compatibility defects; added numbered migrations and kept the canonical schema aligned.
- Removed R2 from the active Worker code and setup guide. PDF files use KV, with browser print/save available when server rendering is not configured.
