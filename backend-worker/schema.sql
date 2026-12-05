-- Canonical fresh schema generated from migrations 0001-0013.
PRAGMA foreign_keys = ON;

CREATE TABLE departments (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  college_name TEXT NOT NULL DEFAULT '',
  university_name TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  username TEXT UNIQUE,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'FACULTY' CHECK (role IN ('ADMIN', 'HOD', 'FACULTY', 'REVIEWER', 'PUBLIC')),
  department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  designation TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_superuser INTEGER NOT NULL DEFAULT 0 CHECK (is_superuser IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE academic_years (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  name TEXT NOT NULL UNIQUE,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE courses (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  semester_id TEXT NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
  faculty_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  course_type TEXT NOT NULL DEFAULT 'THEORY' CHECK (course_type IN ('THEORY', 'LAB', 'THEORY_LAB', 'PROJECT', 'ELECTIVE', 'INTERDISCIPLINARY')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'PUBLISHED', 'LOCKED')),
  lecture_hours INTEGER NOT NULL DEFAULT 0 CHECK (lecture_hours >= 0),
  tutorial_hours INTEGER NOT NULL DEFAULT 0 CHECK (tutorial_hours >= 0),
  practical_hours INTEGER NOT NULL DEFAULT 0 CHECK (practical_hours >= 0),
  self_learning_hours INTEGER NOT NULL DEFAULT 0 CHECK (self_learning_hours >= 0),
  lecture_credits REAL NOT NULL DEFAULT 0,
  tutorial_credits REAL NOT NULL DEFAULT 0,
  practical_credits REAL NOT NULL DEFAULT 0,
  credits REAL NOT NULL DEFAULT 0,
  internal_marks INTEGER NOT NULL DEFAULT 0 CHECK (internal_marks >= 0),
  external_marks INTEGER NOT NULL DEFAULT 0 CHECK (external_marks >= 0),
  duration_hours REAL NOT NULL DEFAULT 3,
  passing_marks INTEGER NOT NULL DEFAULT 0 CHECK (passing_marks >= 0),
  pre_requisites TEXT NOT NULL DEFAULT '',
  objectives TEXT NOT NULL DEFAULT '',
  syllabus_intro TEXT NOT NULL DEFAULT '',
  online_resources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(online_resources)),
  section_order TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(section_order)),
  approved_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  approved_at TEXT,
  share_token TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, review_pin TEXT, review_pin_failed_attempts INTEGER NOT NULL DEFAULT 0, review_pin_locked_until TEXT, review_link_generated_at TEXT, vertical TEXT, sub_vertical TEXT, code_is_custom INTEGER NOT NULL DEFAULT 0, total_credits INTEGER,
  UNIQUE (semester_id, code)
);
CREATE INDEX courses_status_idx ON courses(status);
CREATE INDEX courses_faculty_user_idx ON courses(faculty_user_id);
CREATE INDEX courses_type_idx ON courses(course_type);
CREATE INDEX courses_semester_idx ON courses(semester_id);
CREATE TABLE course_outcomes (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  description TEXT NOT NULL,
  bloom_level TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, po_map TEXT NOT NULL DEFAULT '{}',
  UNIQUE (course_id, code)
);
CREATE TABLE modules (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  title TEXT NOT NULL,
  contact_hours INTEGER NOT NULL DEFAULT 0 CHECK (contact_hours >= 0),
  content TEXT NOT NULL,
  "references" TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (course_id, number)
);
CREATE TABLE topics (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE experiments (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  hours INTEGER NOT NULL DEFAULT 2 CHECK (hours >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (course_id, number)
);
CREATE TABLE assessment_schemes (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  component TEXT NOT NULL,
  marks INTEGER NOT NULL CHECK (marks >= 0),
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE reference_books (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  edition TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  is_textbook INTEGER NOT NULL DEFAULT 0 CHECK (is_textbook IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE course_versions (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  edited_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  previous_version_id TEXT REFERENCES course_versions(id) ON DELETE SET NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  change_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (course_id, version_number)
);
CREATE TABLE course_invitations (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  invited_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  accepted_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL DEFAULT (datetime('now', '+14 days')),
  accepted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX course_invitations_email_idx ON course_invitations(email);
CREATE INDEX course_invitations_token_idx ON course_invitations(token);
CREATE INDEX course_invitations_course_idx ON course_invitations(course_id);
CREATE TABLE reviewer_comments (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  reviewer_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  section_key TEXT NOT NULL,
  section_label TEXT NOT NULL,
  body TEXT NOT NULL,
  is_resolved INTEGER NOT NULL DEFAULT 0 CHECK (is_resolved IN (0, 1)),
  resolved_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  resolved_at TEXT,
  is_external INTEGER NOT NULL DEFAULT 0,
  reviewer_name TEXT,
  reviewer_email TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, status TEXT NOT NULL DEFAULT 'SUBMITTED'
  CHECK(status IN ('DRAFT','SUBMITTED')), submitted_at TEXT);
CREATE INDEX reviewer_comments_section_idx ON reviewer_comments(course_id, section_key, is_resolved);
CREATE TABLE approval_workflows (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  from_status TEXT NOT NULL CHECK (from_status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'PUBLISHED', 'LOCKED')),
  to_status TEXT NOT NULL CHECK (to_status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'PUBLISHED', 'LOCKED')),
  decision TEXT NOT NULL CHECK (decision IN ('REQUEST_CHANGES', 'APPROVE', 'REJECT', 'PUBLISH')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE curriculum_templates (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  html_template TEXT NOT NULL,
  css TEXT NOT NULL,
  template_pdf_url TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_locked INTEGER NOT NULL DEFAULT 0 CHECK (is_locked IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE notifications (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER,
  ip_address TEXT,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX audit_logs_user_created_idx ON audit_logs(user_id, created_at);
CREATE INDEX audit_logs_path_idx ON audit_logs(path);
CREATE TRIGGER touch_departments AFTER UPDATE ON departments WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE departments SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_profiles AFTER UPDATE ON profiles WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE profiles SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_academic_years AFTER UPDATE ON academic_years WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE academic_years SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_courses AFTER UPDATE ON courses WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE courses SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_course_outcomes AFTER UPDATE ON course_outcomes WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE course_outcomes SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_modules AFTER UPDATE ON modules WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE modules SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_topics AFTER UPDATE ON topics WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE topics SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_experiments AFTER UPDATE ON experiments WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE experiments SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_assessment_schemes AFTER UPDATE ON assessment_schemes WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE assessment_schemes SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_reference_books AFTER UPDATE ON reference_books WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE reference_books SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_course_invitations AFTER UPDATE ON course_invitations WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE course_invitations SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_reviewer_comments AFTER UPDATE ON reviewer_comments WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE reviewer_comments SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_curriculum_templates AFTER UPDATE ON curriculum_templates WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE curriculum_templates SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TRIGGER touch_notifications AFTER UPDATE ON notifications WHEN NEW.updated_at = OLD.updated_at BEGIN UPDATE notifications SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
CREATE TABLE curriculum_schemes (
  id                  TEXT PRIMARY KEY,
  department_id       TEXT NOT NULL REFERENCES departments(id),
  entering_year       TEXT NOT NULL,                 -- e.g. "2026-27"
  scheme_year_code    TEXT NOT NULL,                  -- e.g. "26"
  status              TEXT NOT NULL DEFAULT 'draft_setup'
                         CHECK (status IN ('draft_setup','active','completed')),
  created_by_user_id  TEXT NOT NULL REFERENCES profiles(id),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (department_id, entering_year)
);
CREATE TABLE course_teaching_components (
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  component_type  TEXT NOT NULL CHECK (component_type IN ('TH','TU','PR','SL')),
  hours           INTEGER NOT NULL,
  ise_marks       INTEGER,
  mse_marks       INTEGER,
  ese_min_marks   INTEGER,
  ese_max_marks   INTEGER,
  total_marks     INTEGER,
  credit_points   INTEGER,
  sort_order      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_teaching_components_course
  ON course_teaching_components(course_id);
CREATE TABLE department_preambles (
  department_id       TEXT PRIMARY KEY REFERENCES departments(id),
  content              TEXT NOT NULL DEFAULT '',
  updated_by_user_id   TEXT REFERENCES profiles(id),
  updated_at           TEXT NOT NULL
);
CREATE TABLE curriculum_compile_order (
  id                   TEXT PRIMARY KEY,
  scheme_id            TEXT NOT NULL REFERENCES curriculum_schemes(id),
  year_of_study        TEXT NOT NULL CHECK (year_of_study IN ('FE','SE','TE','BE')),
  course_order         TEXT NOT NULL,                 -- JSON array of course ids
  updated_by_user_id   TEXT REFERENCES profiles(id),
  updated_at           TEXT NOT NULL,
  UNIQUE (scheme_id, year_of_study)
);
CREATE TABLE IF NOT EXISTS "semesters" (
  id TEXT PRIMARY KEY,
  department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  academic_year_id TEXT REFERENCES academic_years(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  title TEXT NOT NULL,
  ordinance TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  scheme_id TEXT REFERENCES curriculum_schemes(id),
  is_unlocked INTEGER NOT NULL DEFAULT 0,
  unlocked_at TEXT,
  shell_completed_at TEXT
);
CREATE UNIQUE INDEX idx_semesters_dept_ay_number ON semesters(department_id, academic_year_id, number) WHERE academic_year_id IS NOT NULL;
CREATE UNIQUE INDEX idx_semesters_scheme_number ON semesters(scheme_id, number) WHERE scheme_id IS NOT NULL;
CREATE INDEX idx_topics_module ON topics(module_id);
CREATE INDEX idx_assessment_schemes_course ON assessment_schemes(course_id);
CREATE INDEX idx_reference_books_course ON reference_books(course_id);
CREATE INDEX idx_courses_code ON courses(code);
CREATE INDEX idx_approval_workflows_course ON approval_workflows(course_id);
CREATE INDEX idx_notifications_user_created ON notifications(user_id, created_at);
CREATE INDEX idx_profiles_department_role ON profiles(department_id, role);
CREATE INDEX idx_semesters_scheme ON semesters(scheme_id);
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER
);
CREATE TABLE scheme_electives (
  id              TEXT PRIMARY KEY,
  scheme_id       TEXT NOT NULL REFERENCES curriculum_schemes(id) ON DELETE CASCADE,
  category        TEXT NOT NULL CHECK (category IN ('TRACK', 'LAB', 'AEC')),
  track_name      TEXT NOT NULL DEFAULT '',
  sem5_code       TEXT NOT NULL DEFAULT '',
  sem5_title      TEXT NOT NULL DEFAULT '',
  sem6_code       TEXT NOT NULL DEFAULT '',
  sem6_title      TEXT NOT NULL DEFAULT '',
  credits         REAL NOT NULL DEFAULT 3,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_scheme_electives_scheme ON scheme_electives(scheme_id, category, sort_order);
CREATE INDEX idx_course_outcomes_course_order
  ON course_outcomes(course_id, sort_order ASC, code ASC);
CREATE INDEX idx_assessment_schemes_course_sort
  ON assessment_schemes(course_id, sort_order ASC);
CREATE INDEX idx_reference_books_course_textbook_sort
  ON reference_books(course_id, is_textbook DESC, sort_order ASC);
CREATE INDEX idx_topics_module_sort
  ON topics(module_id, sort_order ASC);
CREATE INDEX idx_reviewer_comments_course_submitted
  ON reviewer_comments(course_id, status, section_key, created_at DESC);
CREATE INDEX idx_courses_semester_status
  ON courses(semester_id, status);
CREATE INDEX idx_courses_code_suffix
  ON courses(substr(code, 3));
CREATE TABLE IF NOT EXISTS "published_curricula" (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  academic_year_id TEXT REFERENCES academic_years(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES curriculum_templates(id) ON DELETE RESTRICT,
  published_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  pdf_url TEXT NOT NULL DEFAULT '',
  docx_url TEXT NOT NULL DEFAULT '',
  print_url TEXT NOT NULL DEFAULT '',
  version_label TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0, 1)),
  template_snapshot TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(template_snapshot)),
  render_metrics TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(render_metrics)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  year_of_study TEXT CHECK(year_of_study IN ('FE','SE','TE','BE')),
  hod_approved_at DATETIME,
  hod_approved_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  scheme_id TEXT REFERENCES curriculum_schemes(id)
);
CREATE INDEX published_curricula_dept_year_idx
  ON published_curricula(department_id, academic_year_id);
CREATE INDEX idx_published_curricula_dept_year
  ON published_curricula(department_id, academic_year_id);
CREATE INDEX idx_published_curricula_scheme
  ON published_curricula(scheme_id);
CREATE UNIQUE INDEX published_curricula_scheme_year_version_uq
  ON published_curricula(scheme_id, COALESCE(academic_year_id, ''), COALESCE(year_of_study, ''), version_label)
  WHERE scheme_id IS NOT NULL;
CREATE UNIQUE INDEX published_curricula_legacy_year_version_uq
  ON published_curricula(department_id, academic_year_id, COALESCE(year_of_study, ''), version_label)
  WHERE scheme_id IS NULL AND academic_year_id IS NOT NULL;
CREATE TRIGGER touch_published_curricula
AFTER UPDATE ON published_curricula
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE published_curricula SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- Cohort-owned, immutable catalog releases and receiving-department handoffs.

CREATE TABLE IF NOT EXISTS cohorts (
  id TEXT PRIMARY KEY,
  entering_academic_year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  fe_hod_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE (entering_academic_year_id)
);

CREATE TABLE IF NOT EXISTS cohort_schemes (
  cohort_id TEXT NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  scheme_id TEXT NOT NULL REFERENCES curriculum_schemes(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (cohort_id, scheme_id),
  UNIQUE (scheme_id)
);

CREATE INDEX IF NOT EXISTS idx_cohort_schemes_cohort ON cohort_schemes(cohort_id);

CREATE TABLE IF NOT EXISTS catalog_releases (
  id TEXT PRIMARY KEY,
  cohort_id TEXT NOT NULL REFERENCES cohorts(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version > 0),
  published_by_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  published_at TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  UNIQUE (cohort_id, version)
);

CREATE TABLE IF NOT EXISTS catalog_release_items (
  release_id TEXT NOT NULL REFERENCES catalog_releases(id) ON DELETE RESTRICT,
  scheme_id TEXT NOT NULL REFERENCES curriculum_schemes(id) ON DELETE RESTRICT,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE RESTRICT,
  semester_number INTEGER NOT NULL CHECK (semester_number > 0),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  course_type TEXT NOT NULL,
  total_credits REAL,
  teaching_components TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(teaching_components)),
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  PRIMARY KEY (release_id, scheme_id, course_id)
);

CREATE INDEX IF NOT EXISTS idx_catalog_release_items_scheme
  ON catalog_release_items(release_id, scheme_id, semester_number, sort_order);

CREATE TABLE IF NOT EXISTS catalog_acknowledgments (
  cohort_id TEXT NOT NULL REFERENCES cohorts(id) ON DELETE RESTRICT,
  scheme_id TEXT NOT NULL REFERENCES curriculum_schemes(id) ON DELETE RESTRICT,
  release_version INTEGER NOT NULL CHECK (release_version > 0),
  acknowledged_by_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  acknowledged_at TEXT NOT NULL,
  PRIMARY KEY (cohort_id, scheme_id)
);

CREATE TRIGGER IF NOT EXISTS catalog_releases_immutable_update
BEFORE UPDATE ON catalog_releases BEGIN SELECT RAISE(ABORT, 'catalog releases are immutable'); END;
CREATE TRIGGER IF NOT EXISTS catalog_releases_immutable_delete
BEFORE DELETE ON catalog_releases BEGIN SELECT RAISE(ABORT, 'catalog releases are immutable'); END;
CREATE TRIGGER IF NOT EXISTS catalog_release_items_immutable_update
BEFORE UPDATE ON catalog_release_items BEGIN SELECT RAISE(ABORT, 'catalog release items are immutable'); END;
CREATE TRIGGER IF NOT EXISTS catalog_release_items_immutable_delete
BEFORE DELETE ON catalog_release_items BEGIN SELECT RAISE(ABORT, 'catalog release items are immutable'); END;
ALTER TABLE published_curricula
  ADD COLUMN booklet_snapshot TEXT CHECK (booklet_snapshot IS NULL OR json_valid(booklet_snapshot));
