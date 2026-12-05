-- Migration 0011: make published curricula safe for scheme-mode publishing.
--
-- published_curricula has no dependent foreign keys in migrations 0001-0010,
-- so it can be rebuilt with foreign-key enforcement left enabled. Keeping
-- enforcement on makes D1 reject this migration if that assumption changes.

PRAGMA foreign_keys = ON;

CREATE TABLE published_curricula_new (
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

INSERT INTO published_curricula_new (
  id, department_id, academic_year_id, template_id, published_by_user_id,
  pdf_url, docx_url, print_url, version_label, is_public, template_snapshot,
  render_metrics, created_at, updated_at, year_of_study, hod_approved_at,
  hod_approved_by, scheme_id
)
SELECT
  id, department_id, academic_year_id, template_id, published_by_user_id,
  pdf_url, docx_url, print_url, version_label, is_public, template_snapshot,
  render_metrics, created_at, updated_at, year_of_study, hod_approved_at,
  hod_approved_by, scheme_id
FROM published_curricula;

DROP TABLE published_curricula;
ALTER TABLE published_curricula_new RENAME TO published_curricula;

-- Preserve the existing read-path indexes and trigger after the rebuild.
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
