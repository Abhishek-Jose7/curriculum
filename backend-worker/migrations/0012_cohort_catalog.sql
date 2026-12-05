-- Cohort-owned, immutable catalog releases and receiving-department handoffs.
PRAGMA foreign_keys = ON;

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
