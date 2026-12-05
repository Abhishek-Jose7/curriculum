"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CohortYearWork } from "@/components/admin/cohort-year-work";
import { AppShell } from "@/components/layout/app-shell";
import { RoleGuard } from "@/components/layout/role-guard";
import { useAuth } from "@/context";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Layers3,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";

type AcademicYear = { id: string; name: string; starts_on?: string };
type Hod = { id: string; first_name?: string; last_name?: string; email: string; department_id?: string | null };
type Scheme = { id: string; department_id: string; entering_year: string; status?: string };
type CatalogScheme = { id: string; department_id: string; department_name: string; acknowledged_version: number | null };
type Cohort = {
  id: string;
  entering_academic_year_id: string;
  entering_year: string;
  fe_hod_user_id: string;
  release_version: number | null;
  schemes: CatalogScheme[];
};
type Subject = {
  id: string;
  scheme_id: string;
  semester_number: number;
  code: string;
  title: string;
  course_type: string;
  total_credits: number | null;
};
type CohortDetail = Cohort & { subjects: Subject[] };

const SESSION_BY_SEMESTER: Record<number, "FE" | "SE" | "TE" | "BE"> = {
  1: "FE", 2: "FE", 3: "SE", 4: "SE", 5: "TE", 6: "TE", 7: "BE", 8: "BE",
};
const SESSION_ORDER: Array<"FE" | "SE" | "TE" | "BE"> = ["FE", "SE", "TE", "BE"];

function asList<T>(value: T[] | { results?: T[] } | undefined): T[] {
  return Array.isArray(value) ? value : value?.results ?? [];
}

function personName(person: Hod) {
  return `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() || person.email;
}

function startYear(label: string) {
  const match = label.match(/^(\d{4})/);
  return match ? Number(match[1]) : null;
}

function sessionYear(enteringYear: string, offset: number) {
  const start = startYear(enteringYear);
  if (!start) return "—";
  const next = start + offset;
  return `${next}-${String((next + 1) % 100).padStart(2, "0")}`;
}

function errorText(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  try {
    const parsed = JSON.parse(error.message) as { detail?: string; error?: string };
    return parsed.detail || parsed.error || fallback;
  } catch {
    return error.message || fallback;
  }
}

export default function CohortCatalogPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [cohorts, setCohorts] = useState<Cohort[]>([]);
  const [years, setYears] = useState<AcademicYear[]>([]);
  const [hods, setHods] = useState<Hod[]>([]);
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<CohortDetail | null>(null);
  const [selectedYearId, setSelectedYearId] = useState("");
  const [selectedHodId, setSelectedHodId] = useState("");
  const [selectedSchemeIds, setSelectedSchemeIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [acting, setActing] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selectedYear = years.find((year) => year.id === selectedYearId);
  const compatibleSchemes = useMemo(() => {
    const targetYear = selectedYear ? startYear(selectedYear.name) : null;
    return schemes.filter((scheme) => !targetYear || startYear(scheme.entering_year) === targetYear);
  }, [schemes, selectedYear]);

  async function loadCatalog(preferredId?: string) {
    setLoading(true);
    setError("");
    try {
      const list = asList(await apiFetch<Cohort[] | { results?: Cohort[] }>("/cohorts/"));
      setCohorts(list);
      const nextId = preferredId ?? selectedId ?? list[0]?.id ?? "";
      setSelectedId(nextId);
      if (nextId) await loadDetail(nextId);
      else setDetail(null);
    } catch (err) {
      setError(errorText(err, "The cohort catalog could not be loaded."));
    } finally {
      setLoading(false);
    }
  }

  async function loadDetail(id: string) {
    setDetailLoading(true);
    try {
      setDetail(await apiFetch<CohortDetail>(`/cohorts/${id}`));
    } catch (err) {
      setError(errorText(err, "The selected cohort could not be loaded."));
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }

  useEffect(() => {
    Promise.all([
      apiFetch<AcademicYear[] | { results?: AcademicYear[] }>("/academic-years/"),
      apiFetch<Hod[] | { results?: Hod[] }>("/profiles/faculty/?role=HOD"),
      apiFetch<Scheme[] | { results?: Scheme[] }>("/curriculum-schemes/"),
    ]).then(([yearData, hodData, schemeData]) => {
      const yearList = asList(yearData);
      setYears(yearList);
      setHods(asList(hodData));
      setSchemes(asList(schemeData));
      setSelectedYearId(yearList[0]?.id ?? "");
    }).catch((err) => setError(errorText(err, "Catalog setup options could not be loaded.")));
    void loadCatalog();
    // The catalog is intentionally loaded once when the authenticated workspace opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setSelectedSchemeIds((current) => current.filter((id) => compatibleSchemes.some((scheme) => scheme.id === id)));
  }, [compatibleSchemes]);

  async function createCohort(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedYearId || !selectedHodId || !selectedSchemeIds.length) {
      setError("Choose an entering academic year, an FE HOD, and at least one program scheme.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const created = await apiFetch<Cohort>("/cohorts/", {
        method: "POST",
        body: JSON.stringify({ entering_academic_year_id: selectedYearId, fe_hod_user_id: selectedHodId, scheme_ids: selectedSchemeIds }),
      });
      setNotice(`Cohort ${created.entering_year} is ready for review.`);
      setSelectedSchemeIds([]);
      await loadCatalog(created.id);
    } catch (err) {
      setError(errorText(err, "The cohort could not be created."));
    } finally {
      setSaving(false);
    }
  }

  async function releaseCatalog() {
    if (!detail) return;
    setActing("release");
    setError("");
    setNotice("");
    try {
      const result = await apiFetch<{ release_version: number }>(`/cohorts/${detail.id}/release`, { method: "POST" });
      setNotice(`Release ${result.release_version} is now available to receiving HODs.`);
      await loadCatalog(detail.id);
    } catch (err) {
      setError(errorText(err, "The catalog could not be released."));
    } finally {
      setActing("");
    }
  }

  async function acknowledge(scheme: CatalogScheme) {
    if (!detail?.release_version) return;
    setActing(scheme.id);
    setError("");
    setNotice("");
    try {
      await apiFetch(`/cohorts/${detail.id}/acknowledge`, {
        method: "POST",
        body: JSON.stringify({ scheme_id: scheme.id, release_version: detail.release_version }),
      });
      setNotice(`${scheme.department_name} acknowledged release ${detail.release_version}.`);
      await loadCatalog(detail.id);
    } catch (err) {
      setError(errorText(err, "The release could not be acknowledged."));
    } finally {
      setActing("");
    }
  }

  const canRelease = Boolean(detail && (isAdmin || detail.fe_hod_user_id === user?.id));
  const visibleSchemes = detail?.schemes ?? [];
  const subjectsByScheme = useMemo(() => {
    const grouped = new Map<string, Subject[]>();
    for (const subject of detail?.subjects ?? []) grouped.set(subject.scheme_id, [...(grouped.get(subject.scheme_id) ?? []), subject]);
    return grouped;
  }, [detail]);

  return (
    <RoleGuard allowed={["ADMIN", "HOD"]}>
      <AppShell>
        <div className="mx-auto max-w-7xl space-y-5 p-2 sm:p-4">
          <section className="border-b border-border pb-5">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div>
                <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Cohort workspace</p>
                <h1 className="text-3xl font-bold tracking-tight">Catalog authority, in one place.</h1>
                <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Set the entering batch, connect each program scheme, then move the latest release through FE review and receiving-HOD acknowledgement.</p>
              </div>
              <div className="flex items-center gap-2 rounded border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                <ShieldCheck className="h-4 w-4 text-primary" />
                {isAdmin ? "Administrator setup" : detail?.fe_hod_user_id === user?.id ? "FE HOD release authority" : "Receiving HOD review"}
              </div>
            </div>
          </section>

          {error && <div className="flex items-start gap-2 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
          {notice && <div className="flex items-start gap-2 rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{notice}</div>}

          <div className="grid gap-5 lg:grid-cols-[minmax(250px,0.34fr)_minmax(0,1fr)]">
            <aside className="space-y-4">
              {isAdmin && (
                <form onSubmit={createCohort} className="space-y-4 rounded border border-border bg-card p-4 shadow-sm">
                  <div><h2 className="flex items-center gap-2 font-semibold"><Plus className="h-4 w-4 text-primary" />Start a cohort</h2><p className="mt-1 text-xs text-muted-foreground">Link one existing scheme per program for the entering batch.</p></div>
                  <label className="block text-xs font-semibold">Entering academic year<select className="mt-1.5 w-full rounded border border-input bg-background px-3 py-2 text-sm" value={selectedYearId} onChange={(event) => setSelectedYearId(event.target.value)}><option value="">Select a year</option>{years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</select></label>
                  <label className="block text-xs font-semibold">Active FE HOD<select className="mt-1.5 w-full rounded border border-input bg-background px-3 py-2 text-sm" value={selectedHodId} onChange={(event) => setSelectedHodId(event.target.value)}><option value="">Select an FE HOD</option>{hods.map((hod) => <option key={hod.id} value={hod.id}>{personName(hod)}</option>)}</select></label>
                  <div><div className="mb-2 flex items-center justify-between text-xs font-semibold"><span>Program schemes</span><span className="font-normal text-muted-foreground">{selectedSchemeIds.length} linked</span></div><div className="max-h-64 space-y-2 overflow-y-auto rounded border border-border p-2">{compatibleSchemes.length ? compatibleSchemes.map((scheme) => <label key={scheme.id} className="flex cursor-pointer gap-2 rounded p-2 text-xs hover:bg-muted/50"><input type="checkbox" checked={selectedSchemeIds.includes(scheme.id)} onChange={(event) => setSelectedSchemeIds((current) => event.target.checked ? [...current, scheme.id] : current.filter((id) => id !== scheme.id))} /><span><span className="block font-semibold">Program {scheme.department_id}</span><span className="text-muted-foreground">Scheme {scheme.entering_year} · {scheme.status ?? "existing"}</span></span></label>) : <p className="p-2 text-xs text-muted-foreground">No existing schemes match this entering year.</p>}</div></div>
                  <Button type="submit" className="w-full gap-2" disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}Create cohort</Button>
                </form>
              )}

              <section className="rounded border border-border bg-card p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between"><div><h2 className="font-semibold">Cohorts</h2><p className="text-xs text-muted-foreground">Your review queue</p></div><button className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => void loadCatalog(selectedId)} aria-label="Refresh cohorts"><RefreshCw className="h-4 w-4" /></button></div>
                {loading ? <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading catalog</div> : cohorts.length ? <div className="space-y-1">{cohorts.map((cohort) => <button key={cohort.id} onClick={() => { setSelectedId(cohort.id); void loadDetail(cohort.id); }} className={`w-full rounded border p-3 text-left transition-colors ${selectedId === cohort.id ? "border-primary bg-primary/5" : "border-transparent hover:border-border hover:bg-muted/40"}`}><div className="flex items-center justify-between gap-2"><span className="font-semibold">{cohort.entering_year}</span><ArrowRight className={`h-4 w-4 ${selectedId === cohort.id ? "text-primary" : "text-muted-foreground"}`} /></div><div className="mt-1 text-xs text-muted-foreground">{cohort.schemes.length} program{cohort.schemes.length === 1 ? "" : "s"} · {cohort.release_version ? `Release ${cohort.release_version}` : "Unreleased"}</div></button>)}</div> : <div className="rounded bg-muted/30 p-3 text-xs text-muted-foreground">No cohorts yet. {isAdmin ? "Create the first catalog above." : "Your assigned cohorts will appear here."}</div>}
              </section>
            </aside>

            <main className="min-w-0 space-y-5">
              {detailLoading ? <div className="flex min-h-[360px] items-center justify-center rounded border border-border bg-card text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading cohort detail</div> : detail ? <>
                <section className="rounded border border-border bg-card p-4 shadow-sm sm:p-5">
                  <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start"><div><p className="text-xs font-bold uppercase tracking-[0.16em] text-muted-foreground">Entering batch</p><h2 className="mt-1 text-2xl font-bold">{detail.entering_year}</h2><p className="mt-1 text-sm text-muted-foreground">Academic year selected for cohort entry. Expected academic sessions are shown separately below.</p></div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-muted px-3 py-1 text-xs font-semibold">{detail.release_version ? `Release ${detail.release_version}` : "Not released"}</span>{canRelease && <Button size="sm" onClick={() => void releaseCatalog()} disabled={acting === "release"} className="gap-2">{acting === "release" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{detail.release_version ? "Release next version" : "Release catalog"}</Button>}</div></div>
                  <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">{SESSION_ORDER.map((session, index) => <div key={session} className="rounded border border-border/70 bg-muted/20 p-3"><div className="text-xs font-bold text-primary">{session}</div><div className="mt-1 text-sm font-semibold">{sessionYear(detail.entering_year, index)}</div><div className="mt-1 text-[11px] text-muted-foreground">Semesters {index * 2 + 1}–{index * 2 + 2}</div></div>)}</div>
                </section>

                <section className="space-y-3">
                  <h2 className="text-lg font-bold">Programs</h2>
                  {visibleSchemes.map((scheme) => {
                    const subjects = subjectsByScheme.get(scheme.id) ?? [];
                    const canManage = isAdmin || user?.department_id === scheme.department_id;
                    const acknowledged = detail.release_version !== null && scheme.acknowledged_version === detail.release_version;
                    return (
                      <article key={scheme.id} className="rounded border border-border bg-card shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
                          <h3 className="flex items-center gap-2 font-semibold"><Layers3 className="h-4 w-4 text-primary" />{scheme.department_name}</h3>
                          <div className="flex flex-wrap gap-2">
                            {canRelease && <Button size="sm" variant="outline" asChild><Link href={`/admin/schemes/${scheme.id}/author`}>Manage subject plan</Link></Button>}
                            {Boolean(detail.release_version) && canManage && (
                              <Button size="sm" variant={acknowledged ? "outline" : "primary"} disabled={acknowledged || acting === scheme.id} onClick={() => void acknowledge(scheme)} className="gap-2">
                                {acting === scheme.id ? <Loader2 className="h-4 w-4 animate-spin" /> : acknowledged ? <CheckCircle2 className="h-4 w-4" /> : <ClipboardCheck className="h-4 w-4" />}
                                {acknowledged ? `Acknowledged release ${detail.release_version}` : `Acknowledge release ${detail.release_version}`}
                              </Button>
                            )}
                          </div>
                        </div>
                        <div className="space-y-4 p-4">
                          {SESSION_ORDER.map((session) => {
                            const group = subjects.filter((subject) => SESSION_BY_SEMESTER[subject.semester_number] === session);
                            if (!group.length) return null;
                            const semesters = [...new Set(group.map((subject) => subject.semester_number))].sort((a, b) => a - b);
                            return (
                              <div key={session} className="overflow-x-auto">
                                <h4 className="mb-2 text-xs font-semibold text-muted-foreground">{session} · Semesters {semesters.join(", ")}</h4>
                                <table className="w-full text-left text-xs">
                                  <thead className="bg-muted/40"><tr><th className="p-2">Code</th><th className="p-2">Subject</th><th className="p-2">Semester</th><th className="p-2 text-right">Credits</th></tr></thead>
                                  <tbody>{group.map((subject) => (
                                    <tr key={subject.id} className="border-t">
                                      <td className="whitespace-nowrap p-2 font-mono">{subject.code}</td><td className="p-2">{subject.title}</td>
                                      <td className="p-2">{subject.semester_number}</td><td className="p-2 text-right">{subject.total_credits ?? "—"}</td>
                                    </tr>
                                  ))}</tbody>
                                </table>
                              </div>
                            );
                          })}
                          {!subjects.length && <p className="flex items-center gap-2 text-sm text-muted-foreground"><BookOpen className="h-4 w-4" /> No released subjects for this program.</p>}
                        </div>
                        {canManage && <CohortYearWork schemeId={scheme.id} departmentId={scheme.department_id} released={detail.release_version !== null} canAcknowledge={acknowledged} initialYear={detail.fe_hod_user_id === user?.id ? "FE" : "SE"} />}
                      </article>
                    );
                  })}
                </section>
              </> : <div className="flex min-h-[360px] flex-col items-center justify-center rounded border border-dashed border-border bg-card p-8 text-center"><Layers3 className="h-8 w-8 text-muted-foreground/50" /><h2 className="mt-3 font-semibold">Choose a cohort to begin</h2><p className="mt-1 max-w-sm text-sm text-muted-foreground">The catalog workspace will show the entering batch, release authority, and the next review action.</p></div>}
            </main>
          </div>
        </div>
      </AppShell>
    </RoleGuard>
  );
}
