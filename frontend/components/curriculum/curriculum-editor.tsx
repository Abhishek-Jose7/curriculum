"use client";

import { BookOpen, Check, ClipboardList, Copy, Eye, FlaskConical, Library, MessageSquare, Plus, RefreshCw, Save, ScrollText, Trash2, Calendar, AlertTriangle, FileCode, CheckCircle2, Loader2, FileSearch } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { A4Preview } from "@/components/curriculum/a4-preview";
import { useAutosave } from "@/hooks/use-autosave";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/context";
import { cn } from "@/lib/utils";
import type { Assessment, CourseDraft, CourseModule, CourseOutcome, Experiment, ReferenceBook } from "@/types/curriculum";

export type TabKey =
  | "basic"
  | "teaching"
  | "exam"
  | "blooms"
  | "outcomes"
  | "modules"
  | "experiments"
  | "assessments"
  | "references"
  | "comments"
  | "reviewer-link"
  | "versions"
  | "compare_previous"
  | "preview";

type TabItem = {
  key: TabKey;
  label: string;
  icon: React.ElementType;
};

type MacroCategory = {
  id: string;
  label: string;
  icon: React.ElementType;
  tabs: TabItem[];
};

const MACRO_CATEGORIES: MacroCategory[] = [
  {
    id: "overview",
    label: "Overview & Schemes",
    icon: BookOpen,
    tabs: [
      { key: "basic", label: "Basic Details", icon: BookOpen },
      { key: "teaching", label: "Teaching Scheme", icon: ClipboardList },
      { key: "exam", label: "Examination Scheme", icon: ClipboardList },
      { key: "blooms", label: "Bloom's Level", icon: Check },
    ]
  },
  {
    id: "content",
    label: "Outcomes & Content",
    icon: ScrollText,
    tabs: [
      { key: "outcomes", label: "Course Outcomes", icon: Check },
      { key: "modules", label: "Modules", icon: ScrollText },
      { key: "experiments", label: "Experiments/Tutorials", icon: FlaskConical },
    ]
  },
  {
    id: "assessment",
    label: "Assessment & References",
    icon: Library,
    tabs: [
      { key: "assessments", label: "Assessments", icon: ClipboardList },
      { key: "references", label: "References", icon: Library },
    ]
  },
  {
    id: "review",
    label: "Review & History",
    icon: Eye,
    tabs: [
      { key: "comments", label: "Comments", icon: MessageSquare },
      { key: "reviewer-link", label: "Reviewer Link", icon: Copy },
      { key: "versions", label: "History", icon: ClipboardList },
      { key: "compare_previous", label: "Compare Previous Year", icon: FileSearch }
    ]
  }
];

export function CurriculumEditor({ courseId }: { courseId: string }) {
  const [active, setActive] = useState<TabKey>("basic");
  const [course, setCourse] = useState<CourseDraft | null>(null);
  // The print preview is heavy; let it trail fast keystrokes instead of
  // re-rendering the full A4 document on every character.
  const deferredCourse = useDeferredValue(course);
  const [version, setVersion] = useState(1);
  const [isExpanded, setIsExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workflowNote, setWorkflowNote] = useState<string | null>(null);
  const [submitStatus, setSubmitStatus] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const { user } = useAuth();

  // Start syllabus interstitial state
  const [previousMatches, setPreviousMatches] = useState<any[]>([]);
  const [showInterstitial, setShowInterstitial] = useState(false);
  const [copyingFromId, setCopyingFromId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState("");

  const activeCategory = useMemo(() => {
    return MACRO_CATEGORIES.find(cat => cat.tabs.some(t => t.key === active)) || MACRO_CATEGORIES[0];
  }, [active]);

  useEffect(() => {
    setLoadError(null);
    apiFetch<CourseDraft>(`/courses/${courseId}/`)
      .then((c) => {
        setCourse(c);
        void apiFetch<Array<{ note?: string }>>(`/approval-workflows/?course_id=${courseId}`)
          .then((workflows) => setWorkflowNote(workflows.find((workflow) => workflow.note?.trim())?.note?.trim() ?? null))
          .catch(() => {});
        if (
          c &&
          c.status === "DRAFT" &&
          (!c.outcomes || c.outcomes.length === 0) &&
          (!c.modules || c.modules.length === 0)
        ) {
          apiFetch<{ matches: any[] }>(`/courses/${courseId}/previous-matches/`)
            .then((res) => {
              if (res.matches && res.matches.length > 0) {
                setPreviousMatches(res.matches);
                setShowInterstitial(true);
              }
            })
            .catch(() => {});
        }
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : "Failed to load course syllabus."));
  }, [courseId]);

  const handleCopyPrevious = async (matchCourseId: string) => {
    try {
      setCopyingFromId(matchCourseId);
      setCopyError("");
      const updated = await apiFetch<CourseDraft>(`/courses/${courseId}/copy-from/${matchCourseId}/`, {
        method: "POST",
      });
      setCourse(updated);
      setShowInterstitial(false);
    } catch (err: any) {
      setCopyError(err.message || "Failed to copy content.");
    } finally {
      setCopyingFromId(null);
    }
  };

  const save = useCallback(async (dataToSave: CourseDraft | null) => {
    if (!dataToSave || !dataToSave.id) return;
    try {
      await apiFetch<{ status: string; course: CourseDraft }>(`/courses/${dataToSave.id}/autosave/`, {
        method: "POST",
        body: JSON.stringify(dataToSave),
      });
      setVersion((current) => current + 1);
    } catch (err) {
      console.error("Autosave failed", err);
      throw err;
    }
  }, []);
  
  const isEditableStatus = course?.status === "DRAFT" || course?.status === "CHANGES_REQUESTED";
  const isTeacher = user?.role === "FACULTY";
  const isReadOnly = !isEditableStatus || !user;
  const catalogReadOnly = isReadOnly || isTeacher;
  const autosave = useAutosave(course, save, 1500, Boolean(isEditableStatus && user));
  const validation = useMemo(() => course ? validateCourse(course) : { missing: [] }, [course]);

  const handleSaveDraft = async () => {
    if (!course) return;
    setSubmitStatus(null);
    try {
      await autosave.saveNow(course);
    } catch (err) {
      setSubmitStatus({ type: "error", message: "Failed to save draft: " + (err instanceof Error ? err.message : "Unknown error") });
    }
  };

  const handleSubmitForReview = async () => {
    if (!course) return;
    setSubmitting(true);
    setSubmitStatus(null);
    try {
      try {
        await autosave.saveNow(course);
      } catch (err) {
        throw new Error("Could not save the latest draft before submission: " + (err instanceof Error ? err.message : "Unknown error"));
      }
      const updated = await apiFetch<CourseDraft>(`/courses/${course.id}/submit/`, {
        method: "POST"
      });
      setCourse(updated);
      setSubmitStatus({
        type: "success",
        message: "Subject syllabus successfully submitted for review!"
      });
    } catch (err: any) {
      setSubmitStatus({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to submit for review."
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loadError) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center p-8 bg-card rounded border border-destructive/20 shadow-sm space-y-3 text-center">
        <AlertTriangle className="h-6 w-6 text-destructive" />
        <span className="text-xs font-bold text-destructive">Unable to load course syllabus</span>
        <span className="max-w-md text-xs text-muted-foreground">{loadError}</span>
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Retry</Button>
      </div>
    );
  }

  if (!course) {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center p-8 bg-card rounded border border-border shadow-sm space-y-3">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <span className="text-xs font-bold text-muted-foreground/60">Loading course syllabus details...</span>
      </div>
    );
  }

  const updateCourse = <K extends keyof CourseDraft>(key: K, value: CourseDraft[K]) => setCourse((current) => current ? ({ ...current, [key]: value } as CourseDraft) : null);

  return (
    <>
      {showInterstitial && previousMatches.length > 0 && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-lg max-w-xl w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-base font-serif font-bold flex items-center gap-2">
                <Copy className="w-4 h-4 text-primary" /> Start Syllabus for {course.code}
              </h3>
              <button
                onClick={() => setShowInterstitial(false)}
                className="text-muted-foreground hover:text-foreground font-mono text-lg leading-none"
              >
                ×
              </button>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              Found {previousMatches.length} previous syllabus version(s) matching this course pattern. You can copy the outcomes, modules, experiments, and assessment scheme from an earlier cohort, or start blank.
            </p>

            {copyError && (
              <div className="p-2.5 text-xs rounded border border-rose-200 bg-rose-50 text-rose-700">
                {copyError}
              </div>
            )}

            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {previousMatches.map((m) => (
                <div
                  key={m.course_id}
                  className="flex items-center justify-between p-3 rounded border border-border bg-muted/20 hover:bg-muted/40 transition-colors gap-3"
                >
                  <div className="space-y-0.5">
                    <div className="font-mono font-bold text-xs text-primary">{m.code}</div>
                    <div className="text-xs font-medium text-foreground">{m.title}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {m.entering_year ? `Cohort ${m.entering_year}` : `Academic Year ${m.academic_year_name || ""}`}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => handleCopyPrevious(m.course_id)}
                    disabled={copyingFromId !== null}
                    className="text-xs shrink-0"
                  >
                    {copyingFromId === m.course_id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                    ) : null}
                    Use this version
                  </Button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-border">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowInterstitial(false)}
                className="text-xs"
              >
                Start blank instead
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className={cn(
        "grid h-[calc(100vh-110px)] gap-0 overflow-hidden rounded border border-border bg-card shadow-sm animate-fade-in text-left",
        isExpanded ? "grid-cols-1" : "xl:grid-cols-2"
      )}>
        {/* Left Column Form Editor */}
        <section className={cn("min-w-0 h-full overflow-hidden bg-card flex flex-col", isExpanded && "hidden")}>
        {/* Course identity header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border/80 p-5 bg-background/10 shrink-0">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-serif font-bold text-foreground flex items-center gap-1.5">
                <span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded border border-border/40 font-semibold">{course.code}</span>
                {course.title}
              </h2>
              <StatusBadge status={course.status} />
              <span className={cn(
                "inline-flex items-center rounded-sm px-2 py-0.5 font-mono text-[9px] font-bold border", 
                validation.missing.length 
                  ? "bg-amber-500/10 text-amber-600 border-amber-500/20" 
                  : "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
              )}>
                {validation.missing.length ? `${validation.missing.length} fields missing` : "Complete"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground/80 font-medium">
              Academic Version {version} · Department ID #{course.department_id || "ENG"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isEditableStatus && (
              <span className={cn("text-[10px] font-semibold", autosave.state === "error" ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
                {autosave.state === "pending" && "Changes pending save"}
                {autosave.state === "saving" && "Saving draft…"}
                {autosave.state === "saved" && "Draft saved"}
                {autosave.state === "error" && "Draft save failed"}
              </span>
            )}
            {isEditableStatus ? (
              <>
                <Button 
                  variant="outline" 
                  size="sm" 
                  onClick={() => void handleSaveDraft()}
                  disabled={autosave.state === "saving" || autosave.state === "pending"}
                  className="h-9 px-3 text-xs font-bold border-border"
                >
                  {autosave.state === "saving" ? "Saving…" : "Save Draft"}
                </Button>
                <Button 
                  size="sm" 
                  onClick={() => void handleSubmitForReview()}
                  disabled={submitting || validation.missing.length > 0}
                  className="h-9 px-3 text-xs font-bold"
                >
                  {submitting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  {submitting ? "Submitting…" : "Submit for Review"}
                </Button>
              </>
            ) : (
              <span className="inline-flex items-center rounded-sm bg-emerald-500/10 text-emerald-600 border border-emerald-500/25 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider">
                Read-only Syllabus
              </span>
            )}
          </div>
        </div>

        {isReadOnly && (
          <div className="bg-emerald-500/10 border-b border-emerald-500/20 p-4 text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-3 shrink-0">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <div>
              <div className="font-serif font-bold text-sm">Syllabus is read-only</div>
              <p className="mt-0.5 font-medium text-emerald-700/80 dark:text-emerald-300/80">
                This submitted or accepted syllabus cannot be edited from this screen.
              </p>
            </div>
          </div>
        )}

        {/* Inline Submission Status Banner */}
        {submitStatus && (
          <div className={cn(
            "p-3 text-xs font-semibold flex items-center justify-between border-b transition-all shrink-0",
            submitStatus.type === "success" 
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20" 
              : "bg-destructive/10 text-destructive border-destructive/20"
          )}>
          <div className="flex items-center gap-2">
              {submitStatus.type === "success" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
              <span>{submitStatus.message}</span>
            </div>
            <button 
              onClick={() => setSubmitStatus(null)} 
              className="text-muted-foreground hover:text-foreground text-[10px] font-bold uppercase tracking-wider underline ml-4"
            >
              Dismiss
            </button>
          </div>
        )}

        {workflowNote && course.status === "CHANGES_REQUESTED" && (
          <div className="border-b border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300 shrink-0">
            <span className="font-bold">Latest review note:</span> {workflowNote}
          </div>
        )}

        {/* Level 1: Macro Category Selector Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 bg-muted/40 border-b border-border/80 p-1.5 gap-1 shrink-0">
          {MACRO_CATEGORIES.map(cat => {
            const isCatActive = cat.id === activeCategory.id;
            return (
              <button
                key={cat.id}
                onClick={() => setActive(cat.tabs[0].key)}
                className={cn(
                  "flex items-center justify-center gap-1.5 px-3 py-2 text-[11px] font-bold rounded transition-all border text-center truncate",
                  isCatActive
                    ? "bg-card text-primary shadow-xs border-border font-extrabold"
                    : "text-muted-foreground hover:text-foreground hover:bg-card/40 border-transparent"
                )}
              >
                <cat.icon className={cn("h-3.5 w-3.5 shrink-0", isCatActive ? "text-primary" : "text-muted-foreground")} />
                <span className="truncate">{cat.label}</span>
              </button>
            );
          })}
        </div>

        {/* Level 2: Sub-Section Chapter Tabs */}
        <div className="flex flex-wrap gap-1.5 bg-secondary/10 p-2 border-b border-border/60 shrink-0">
          {activeCategory.tabs.map(tab => (
            <button 
              key={tab.key} 
              onClick={() => setActive(tab.key)} 
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold rounded transition-all uppercase tracking-wider whitespace-nowrap border border-transparent", 
                active === tab.key 
                  ? "bg-background text-primary shadow-sm border-border/60" 
                  : "text-foreground/60 hover:text-foreground hover:bg-muted/40"
              )}
            >
              <tab.icon className={cn("h-3 w-3 shrink-0", active === tab.key ? "text-primary" : "text-foreground/45")} />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Sub-Editor Panels Workspace */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-thin">
          {active === "basic" && (
            <Panel title="Basic Details" description="Official catalogue identification and course syllabus preamble.">
              <div className="grid gap-5 md:grid-cols-2">
                <Field label="Subject Code" value={course.code} onChange={(value) => updateCourse("code", value)} error={!course.code ? "Required" : undefined} disabled={catalogReadOnly} />
                <Field label="Subject Name" value={course.title} onChange={(value) => updateCourse("title", value)} error={!course.title ? "Required" : undefined} disabled={catalogReadOnly} />
                <Select label="Course Type" value={course.course_type} onChange={(value) => updateCourse("course_type", value as CourseDraft["course_type"])} options={["THEORY", "LAB", "THEORY_LAB", "PROJECT", "ELECTIVE", "INTERDISCIPLINARY"]} disabled={catalogReadOnly} />
                <Field label="Faculty Coordinator Assigned" value={course.faculty_name} onChange={(value) => updateCourse("faculty_name", value)} disabled={catalogReadOnly} />
                <TextArea label="Prerequisites Coursework" value={course.pre_requisites} onChange={(value) => updateCourse("pre_requisites", value)} disabled={isReadOnly} />
                <TextArea label="Syllabus Preamble / Introduction" value={course.syllabus_intro} onChange={(value) => updateCourse("syllabus_intro", value)} disabled={isReadOnly} />
                <TextArea className="md:col-span-2" label="Course Learning Objectives" value={course.objectives} onChange={(value) => updateCourse("objectives", value)} error={course.objectives.length < 20 ? "Objective definitions too brief" : undefined} disabled={isReadOnly} />
              </div>
            </Panel>
          )}

          {active === "teaching" && (
            <Panel title="Teaching Scheme" description="Lecture, tutorial, and practical contact loads, with cumulative credit definitions.">
              <div className="grid gap-5 md:grid-cols-4">
                <NumberField label="Lecture Hours/Week" value={course.lecture_hours} onChange={(value) => updateCourse("lecture_hours", value)} disabled={catalogReadOnly} />
                <NumberField label="Tutorial Hours/Week" value={course.tutorial_hours} onChange={(value) => updateCourse("tutorial_hours", value)} disabled={catalogReadOnly} />
                <NumberField label="Practical Hours/Week" value={course.practical_hours} onChange={(value) => updateCourse("practical_hours", value)} disabled={catalogReadOnly} />
                <NumberField label="Self Learning Hours/Week" value={course.self_learning_hours || 0} onChange={(value) => updateCourse("self_learning_hours", value)} disabled={catalogReadOnly} />
                <NumberField label="Lecture Credits" value={course.lecture_credits} step="0.5" onChange={(value) => updateCourse("lecture_credits", value)} disabled={catalogReadOnly} />
                <NumberField label="Tutorial Credits" value={course.tutorial_credits} step="0.5" onChange={(value) => updateCourse("tutorial_credits", value)} disabled={catalogReadOnly} />
                <NumberField label="Practical Credits" value={course.practical_credits} step="0.5" onChange={(value) => updateCourse("practical_credits", value)} disabled={catalogReadOnly} />
                <NumberField label="Total Assigned Credits" value={course.credits} step="0.5" onChange={(value) => updateCourse("credits", value)} disabled={catalogReadOnly} />
              </div>
            </Panel>
          )}

          {active === "exam" && (
            <Panel title="Examination Scheme" description="Assessment scheme marks, external test durations, and official passing rules.">
              <div className="grid gap-5 md:grid-cols-3">
                <NumberField label="Internal Marks" value={course.internal_marks} onChange={(value) => updateCourse("internal_marks", value)} disabled={catalogReadOnly} />
                <NumberField label="External Exam Marks" value={course.external_marks} onChange={(value) => updateCourse("external_marks", value)} disabled={catalogReadOnly} />
                <NumberField label="ESE Duration (Hours)" value={course.duration_hours} step="0.5" onChange={(value) => updateCourse("duration_hours", value)} disabled={catalogReadOnly} />
              </div>
            </Panel>
          )}

          {active === "blooms" && (
            <BloomsLevelEditor
              value={course.bloom_level || ""}
              onChange={(val) => updateCourse("bloom_level", val)}
              outcomes={course.outcomes}
              onOutcomesChange={(outcomes) => updateCourse("outcomes", outcomes)}
              disabled={isReadOnly}
            />
          )}
          {active === "outcomes" && (
            <OutcomeEditor 
              outcomes={course.outcomes} 
              onChange={(outcomes) => updateCourse("outcomes", outcomes)} 
              disabled={isReadOnly}
            />
          )}
          {active === "modules" && <ModuleEditor modules={course.modules} onChange={(modules) => updateCourse("modules", modules)} disabled={isReadOnly} />}
          {active === "experiments" && <ExperimentEditor experiments={course.experiments} onChange={(experiments) => updateCourse("experiments", experiments)} disabled={isReadOnly} />}
          {active === "assessments" && <AssessmentEditor assessments={course.assessments} onChange={(assessments) => updateCourse("assessments", assessments)} disabled={isReadOnly} />}
          {active === "references" && (
            <div className="space-y-6">
              <ReferenceEditor references={course.reference_books || []} onChange={(references) => updateCourse("reference_books", references)} disabled={isReadOnly} />
              <OnlineResourcesEditor resources={course.online_resources || []} onChange={(resources) => updateCourse("online_resources", resources)} disabled={isReadOnly} />
            </div>
          )}
          {active === "comments" && <CommentsPanel course={course} />}
          {active === "reviewer-link" && <ReviewerLinkPanel course={course} />}
          {active === "versions" && <VersionsPanel course={course} onRestore={(newCourse) => setCourse(newCourse)} />}
          {active === "compare_previous" && <ComparePreviousPanel course={course} />}
        </div>
      </section>
 
      {/* Right Column Realistic Print Desk Preview */}
      <aside className={cn(
        "min-w-0 h-full border-l border-border bg-zinc-200 dark:bg-zinc-950/60 overflow-hidden",
        isExpanded ? "flex flex-col w-full h-full" : "hidden xl:flex xl:flex-col"
      )}>
        <div className="flex h-20 items-center justify-between border-b border-border px-5 bg-card shrink-0">
          <div className="flex items-center gap-1.5">
            <FileCode className="h-4 w-4 text-primary shrink-0" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-foreground/80">Compliant Print Desk (A4)</span>
          </div>
          <span className="inline-flex items-center rounded-sm text-[9px] font-bold uppercase tracking-widest text-emerald-600 bg-emerald-500/5 px-2 py-0.5 border border-emerald-500/10">
            Pre-rendering
          </span>
        </div>
        <div className="flex-1 overflow-hidden relative">
          <A4Preview 
            course={deferredCourse ?? course} 
            isFullScreen={isExpanded}
            onToggleFullScreen={() => setIsExpanded(prev => !prev)}
          />
        </div>
      </aside>
    </div>
    </>
  );
}

const BLOOMS_LEVELS = ["Remember", "Understand", "Apply", "Analyze", "Evaluate", "Create"] as const;

function BloomLevelPicker({ value, onChange, disabled }: { value: string; onChange: (val: string) => void; disabled?: boolean }) {
  const currentLevels = (value || "").split(",").map((s) => s.trim()).filter(Boolean);

  const toggleLevel = (level: string) => {
    const exists = currentLevels.some((l) => l.toLowerCase() === level.toLowerCase());
    let updated: string[];
    if (exists) {
      updated = currentLevels.filter((l) => l.toLowerCase() !== level.toLowerCase());
    } else {
      updated = [...currentLevels, level].sort((a, b) => {
        const idxA = BLOOMS_LEVELS.findIndex((l) => l.toLowerCase() === a.toLowerCase());
        const idxB = BLOOMS_LEVELS.findIndex((l) => l.toLowerCase() === b.toLowerCase());
        return idxA - idxB;
      });
    }
    onChange(updated.join(", "));
  };

  return (
    <div className="space-y-1.5">
      <label className="text-[10px] font-bold uppercase tracking-wider text-foreground/80">
        Bloom&apos;s Taxonomy Level(s)
      </label>
      <div className="inline-flex flex-wrap border border-border rounded overflow-hidden divide-x divide-border bg-card">
        {BLOOMS_LEVELS.map((level) => {
          const isSelected = currentLevels.some((l) => l.toLowerCase() === level.toLowerCase());
          return (
            <button
              key={level}
              type="button"
              onClick={() => toggleLevel(level)}
              disabled={disabled}
              className={cn(
                "px-3 py-1.5 text-xs transition-colors select-none font-medium flex items-center gap-1",
                isSelected
                  ? "bg-primary/10 text-primary font-bold"
                  : "bg-background text-muted-foreground hover:bg-muted/50",
                disabled && "opacity-50 cursor-not-allowed pointer-events-none"
              )}
            >
              <span>{level}</span>
              {isSelected && <span className="text-emerald-600 font-bold">✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CoPoMatrixGrid({
  outcomes,
  onChange,
  disabled,
}: {
  outcomes: CourseOutcome[];
  onChange: (items: CourseOutcome[]) => void;
  disabled?: boolean;
}) {
  const updateOutcomeMap = (index: number, key: string, val: string) => {
    const cleanVal = val.replace(/[^1-3]/g, "");
    const outcome = outcomes[index];
    const newPoMap = { ...(outcome.po_map || {}) };
    if (cleanVal === "") {
      delete newPoMap[key];
    } else {
      newPoMap[key] = Number(cleanVal);
    }
    const updated = outcomes.map((o, idx) => (idx === index ? { ...o, po_map: newPoMap } : o));
    onChange(updated);
  };

  const pos = Array.from({ length: 12 }, (_, i) => `PO${i + 1}`);
  const psos = ["PSO1", "PSO2"];
  const cols = [...pos, ...psos];

  if (!outcomes || outcomes.length === 0) {
    return (
      <div className="p-4 rounded border border-dashed border-border text-center text-xs font-semibold text-muted-foreground/70">
        No course outcomes added yet. Add outcomes under the Course Outcomes tab to map POs/PSOs.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-xs font-serif font-bold text-foreground flex items-center gap-2">
            Suggested CO - PO Articulation Matrix
          </h4>
          <p className="text-[10px] text-muted-foreground font-semibold mt-0.5">
            Map each Course Outcome (CO1, CO2...) to Program Outcomes (PO1-12) &amp; PSOs with weight levels (1: Low, 2: Medium, 3: High).
          </p>
        </div>
        <div className="hidden sm:flex items-center gap-2 font-mono text-[9px] text-muted-foreground font-bold uppercase">
          <span className="px-1.5 py-0.5 bg-primary/10 text-primary rounded border border-primary/20">1 = Low</span>
          <span className="px-1.5 py-0.5 bg-primary/10 text-primary rounded border border-primary/20">2 = Med</span>
          <span className="px-1.5 py-0.5 bg-primary/10 text-primary rounded border border-primary/20">3 = High</span>
        </div>
      </div>
      <div className="overflow-x-auto border border-border rounded-sm bg-background">
        <table className="w-full border-collapse text-xs table-fixed min-w-[620px]">
          <thead>
            <tr className="bg-muted/80 divide-x divide-border border-b border-border">
              <th className="w-20 py-2 text-center font-bold font-mono">CO</th>
              {cols.map((col) => (
                <th key={col} className="py-2 text-center font-mono font-bold text-[10px]">{col}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {outcomes.map((outcome, oIdx) => (
              <tr key={outcome.code || oIdx} className="divide-x divide-border hover:bg-secondary/5 transition-colors">
                <td className="py-2 px-1 text-center bg-muted/20">
                  <span className="font-bold font-mono text-xs">{outcome.code || `CO${oIdx + 1}`}</span>
                  {outcome.bloom_level && (
                    <span className="block text-[8px] font-mono text-muted-foreground font-semibold uppercase">{outcome.bloom_level}</span>
                  )}
                </td>
                {cols.map((col) => {
                  const val = outcome.po_map?.[col] !== undefined ? String(outcome.po_map[col]) : "";
                  return (
                    <td key={col} className="p-1 text-center">
                      <input
                        type="text"
                        maxLength={1}
                        className="h-8 w-full border border-border/80 bg-background text-center font-bold rounded-sm text-xs transition-all focus:border-primary focus:ring-1 focus:ring-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
                        placeholder="-"
                        value={val}
                        onChange={(e) => updateOutcomeMap(oIdx, col, e.target.value)}
                        disabled={disabled}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BloomsLevelEditor({
  value,
  onChange,
  outcomes,
  onOutcomesChange,
  disabled,
}: {
  value: string;
  onChange: (val: string) => void;
  outcomes?: CourseOutcome[];
  onOutcomesChange?: (items: CourseOutcome[]) => void;
  disabled?: boolean;
}) {
  return (
    <Panel
      title="Bloom's Taxonomy & CO-PO Articulation Matrix"
      description="Select cognitive domain levels and map Course Outcomes to Program Outcomes (PO1-12) & PSOs."
    >
      <div className="p-6 rounded-sm border border-border bg-card shadow-xs space-y-6">
        <div className="space-y-3">
          <div className="text-xs font-bold uppercase tracking-wider text-foreground">
            Subject Cognitive Domains
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Select one or multiple Bloom&apos;s levels below. Checked levels will be formatted bold with a tick mark in the official curriculum document and live preview.
          </p>
          <BloomLevelPicker value={value || "Apply"} onChange={onChange} disabled={disabled} />
        </div>

        {outcomes && onOutcomesChange && (
          <div className="pt-6 border-t border-border space-y-3">
            <CoPoMatrixGrid outcomes={outcomes} onChange={onOutcomesChange} disabled={disabled} />
          </div>
        )}
      </div>
    </Panel>
  );
}

function OutcomeEditor({
  outcomes,
  onChange,
  disabled,
}: {
  outcomes: CourseOutcome[];
  onChange: (items: CourseOutcome[]) => void;
  disabled?: boolean;
}) {
  return (
    <Panel title="Course Outcomes" description="Outcomes must represent clear intellectual competencies, mapped directly to Bloom cognitive domains.">
      <Rows
        items={outcomes || []}
        addLabel="Add Course Outcome"
        newItem={{ code: `CO${(outcomes || []).length + 1}`, description: "", bloom_level: "", order: (outcomes || []).length + 1, po_map: {} }}
        onChange={onChange}
        disabled={disabled}
        render={(item, index, update) => (
          <div className="grid gap-4 md:grid-cols-[90px_1fr_auto] items-start p-4 rounded-sm border border-border/80 bg-card shadow-xs">
            <Field label="CO" value={item.code} onChange={(value) => update({ code: value })} disabled={disabled} />
            <TextArea label="Description of Competency" value={item.description} onChange={(value) => update({ description: value })} error={item.description.length < 12 ? "Outcome description is too short" : undefined} disabled={disabled} />
            <RemoveButton onClick={() => onChange((outcomes || []).filter((_, i) => i !== index))} disabled={disabled} />
          </div>
        )}
      />

      {(outcomes || []).length > 0 && (
        <div className="mt-8 border-t border-border/80 pt-6">
          <CoPoMatrixGrid outcomes={outcomes} onChange={onChange} disabled={disabled} />
        </div>
      )}
    </Panel>
  );
}

function ModuleEditor({ modules, onChange, disabled }: { modules: CourseModule[]; onChange: (items: CourseModule[]) => void; disabled?: boolean }) {
  const updateModule = (index: number, patch: Partial<CourseModule>) => onChange(modules.map((item, i) => i === index ? { ...item, ...patch } : item));
  return (
    <Panel title="Modules" description="Structured modules detailing lecture units, contact durations, and specific syllabus sub-topics.">
      <div className="space-y-4">
        {modules.map((module, index) => (
          <div key={index} className="rounded border border-border bg-card p-5 space-y-4 shadow-sm hover:border-primary/20 transition-all duration-150">
            <div className="grid gap-4 md:grid-cols-[90px_1fr_120px_120px_auto] items-end">
              <NumberField label="§ Module No." value={module.number} onChange={(value) => updateModule(index, { number: value })} disabled={disabled} />
              <Field label="Module Heading Title" value={module.title} onChange={(value) => updateModule(index, { title: value })} disabled={disabled} />
              <Field label="References (e.g. 1,2)" value={module.references || ""} onChange={(value) => updateModule(index, { references: value })} disabled={disabled} />
              <NumberField label="L-T Hours" value={module.contact_hours} onChange={(value) => updateModule(index, { contact_hours: value })} disabled={disabled} />
              <RemoveButton onClick={() => onChange(modules.filter((_, i) => i !== index))} disabled={disabled} />
            </div>

            <div className="pt-3.5 space-y-3 border-t border-border/60">
              <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Sub-Topic Sections</div>
              <div className="space-y-2">
                {(module.topics ?? []).map((topic, topicIndex) => (
                  <div key={topicIndex} className="grid gap-3 md:grid-cols-[200px_1fr_auto] items-end p-4 rounded-sm bg-background border border-border/60">
                    <Field label="Topic Title" value={topic.title} onChange={(value) => updateModule(index, { topics: (module.topics ?? []).map((t, i) => i === topicIndex ? { ...t, title: value } : t) })} disabled={disabled} />
                    <Field label="Detail Description" value={topic.description} onChange={(value) => updateModule(index, { topics: (module.topics ?? []).map((t, i) => i === topicIndex ? { ...t, description: value } : t) })} disabled={disabled} />
                    <RemoveButton onClick={() => updateModule(index, { topics: (module.topics ?? []).filter((_, i) => i !== topicIndex) })} disabled={disabled} />
                  </div>
                ))}
              </div>
              {!disabled && (
                <Button variant="outline" size="sm" onClick={() => updateModule(index, { topics: [...(module.topics ?? []), { title: "", description: "" }] })} className="h-8 text-[10px]">
                  <Plus className="h-3 w-3 mr-1" /> Add Sub-Topic
                </Button>
              )}
            </div>
          </div>
        ))}
        {!disabled && (
          <Button variant="secondary" onClick={() => onChange([...modules, { number: modules.length + 1, title: "", contact_hours: 0, content: "", topics: [] }])} className="w-full">
            <Plus className="h-3.5 w-3.5 mr-1" /> Add Syllabus Module Block
          </Button>
        )}
      </div>
    </Panel>
  );
}

function ExperimentEditor({ experiments, onChange, disabled }: { experiments: Experiment[]; onChange: (items: Experiment[]) => void; disabled?: boolean }) {
  return (
    <Panel title="Experiments/Tutorials" description="Practical laboratory exercises or numeric tutorial chapters.">
      <Rows items={experiments} addLabel="Add Experiment Block" newItem={{ number: experiments.length + 1, title: "", description: "", hours: 2 }} onChange={onChange} disabled={disabled} render={(item, index, update) => (
        <div className="grid gap-3 md:grid-cols-[90px_1fr_120px_auto] items-end">
          <NumberField label="No." value={item.number} onChange={(value) => update({ number: value })} disabled={disabled} />
          <TextArea label="Experiment Title &amp; Practical Objective (New line separates title/details)" value={`${item.title}\n${item.description}`} onChange={(value) => { const [title, ...rest] = value.split("\n"); update({ title, description: rest.join("\n") }); }} disabled={disabled} />
          <NumberField label="Contact Hours" value={item.hours} onChange={(value) => update({ hours: value })} disabled={disabled} />
          <RemoveButton onClick={() => onChange(experiments.filter((_, i) => i !== index))} disabled={disabled} />
        </div>
      )} />
    </Panel>
  );
}

function AssessmentEditor({ assessments, onChange, disabled }: { assessments: Assessment[]; onChange: (items: Assessment[]) => void; disabled?: boolean }) {
  return (
    <Panel title="Assessments" description="Detailed evaluation mechanisms and marks structures.">
      <Rows items={assessments} addLabel="Add Assessment Component" newItem={{ component: "", marks: 0, description: "" }} onChange={onChange} disabled={disabled} render={(item, index, update) => (
        <div className="grid gap-3 md:grid-cols-[220px_120px_1fr_auto] items-end">
          <Field label="Assessment Category" value={item.component} onChange={(value) => update({ component: value })} disabled={disabled} />
          <NumberField label="Maximum Marks" value={item.marks} onChange={(value) => update({ marks: value })} disabled={disabled} />
          <Field label="Component Description" value={item.description} onChange={(value) => update({ description: value })} disabled={disabled} />
          <RemoveButton onClick={() => onChange(assessments.filter((_, i) => i !== index))} disabled={disabled} />
        </div>
      )} />
    </Panel>
  );
}

function ReferenceEditor({ references, onChange, disabled }: { references: ReferenceBook[]; onChange: (items: ReferenceBook[]) => void; disabled?: boolean }) {
  return (
    <Panel title="References" description="Official textbooks, recommended reference books, and technical library resources.">
      <Rows items={references} addLabel="Add Reference Resource" newItem={{ title: "", authors: "", publisher: "", edition: "", year: "", is_textbook: false }} onChange={onChange} disabled={disabled} render={(item, index, update) => (
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Resource Book Title" value={item.title} onChange={(value) => update({ title: value })} disabled={disabled} />
          <Field label="Authors" value={item.authors} onChange={(value) => update({ authors: value })} disabled={disabled} />
          <Field label="Publisher House" value={item.publisher} onChange={(value) => update({ publisher: value })} disabled={disabled} />
          <Field label="Edition" value={item.edition} onChange={(value) => update({ edition: value })} disabled={disabled} />
          <Field label="Year" value={item.year} onChange={(value) => update({ year: value })} disabled={disabled} />
          <div className="flex items-center justify-between gap-3 h-10 border border-border bg-background px-3.5 rounded-sm">
            <label className="flex items-center gap-2 text-[10px] font-bold text-foreground/75 uppercase tracking-wider select-none cursor-pointer">
              <input type="checkbox" checked={item.is_textbook} onChange={(event) => update({ is_textbook: event.target.checked })} className="rounded text-primary border-border cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed" disabled={disabled} />
              Core Textbook
            </label>
            <RemoveButton onClick={() => onChange(references.filter((_, i) => i !== index))} disabled={disabled} />
          </div>
        </div>
      )} />
    </Panel>
  );
}

function CommentsPanel({ course }: { course: CourseDraft }) {
  const [comments, setComments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<any>(`/reviewer-comments/?course_id=${course.id}`)
      .then((data) => setComments(Array.isArray(data) ? data : data.results ?? []))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [course.id]);

  const handleResolve = async (commentId: number) => {
    try {
      const resolved = await apiFetch<any>(`/reviewer-comments/${commentId}/resolve/`, { method: "POST" });
      setComments((prev) => prev.map((c) => (c.id === commentId ? resolved : c)));
    } catch {
      alert("Failed to resolve comment.");
    }
  };

  const openCount = comments.filter((c) => !c.is_resolved).length;

  return (
    <Panel title="Reviewer Comments" description={`Syllabus comments submitted by peer reviewers. ${openCount} items require correction.`}>
      {loading ? (
        <div className="py-8 text-center text-xs font-bold text-muted-foreground/50">Querying comment database...</div>
      ) : comments.length === 0 ? (
        <div className="py-8 text-center text-xs font-semibold text-muted-foreground border border-dashed border-border rounded bg-muted/20">
          No reviewer comments registered on this curriculum draft.
        </div>
      ) : (
        <div className="space-y-3.5">
          {comments.map((comment) => (
            <div key={comment.id} className={cn("rounded border p-4 shadow-sm", comment.is_resolved ? "border-emerald-500/20 bg-emerald-500/5" : "border-border bg-card")}>
              <div className="flex items-center justify-between gap-3 border-b border-border/40 pb-2 mb-2">
                <div className="font-extrabold text-[11px] text-foreground uppercase tracking-wider">{comment.section_label}</div>
                <div className="flex items-center gap-2">
                  <span className={cn("rounded-sm px-2 py-0.5 text-[9px] font-bold border", comment.is_resolved ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20" : "bg-amber-500/10 text-amber-600 border-amber-500/20")}>
                    {comment.is_resolved ? "Resolved" : "Open"}
                  </span>
                  {!comment.is_resolved && (
                    <Button variant="secondary" size="sm" className="h-6 text-[9px] px-2.5 font-bold border-border" onClick={() => void handleResolve(comment.id)}>Resolve</Button>
                  )}
                </div>
              </div>
              <p className="text-xs font-medium text-foreground/75 leading-relaxed">{comment.body}</p>
              <div className="mt-2 text-[9px] font-bold text-muted-foreground/60 uppercase tracking-widest">Reviewer: {comment.reviewer_name}</div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function ReviewerLinkPanel({ course }: { course: CourseDraft }) {
  const { user } = useAuth();
  const [linkData, setLinkData] = useState<{ url: string; pin: string; generatedAt: string | null } | null>(null);
  const [noLink, setNoLink] = useState(false);
  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [copied, setCopied] = useState(false);

  // Only ADMIN, HOD (in same department), or the course's own assigned faculty may manage the reviewer link.
  const canAccess = !!user && (
    user.role === "ADMIN" ||
    (user.role === "HOD" && (!course.department_id || !user.department_id || String(user.department_id) === String(course.department_id))) ||
    (user.role === "FACULTY" && String(user.id) === String(course.faculty_user_id))
  );

  const loadLink = useCallback(async () => {
    if (!canAccess) return;
    setLoading(true);
    try {
      const data = await apiFetch<{ url: string; pin: string; generatedAt: string | null }>(`/courses/${course.id}/review-link/`);
      setLinkData(data);
      setNoLink(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("NO_REVIEW_LINK")) {
        setLinkData(null);
        setNoLink(true);
      }
    } finally {
      setLoading(false);
    }
  }, [course.id, canAccess]);

  useEffect(() => {
    void loadLink();
  }, [loadLink]);

  const handleCopy = async () => {
    if (!linkData) return;
    try {
      await navigator.clipboard.writeText(linkData.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      alert("Could not copy the link. Copy it manually: " + linkData.url);
    }
  };

  const handleResetPin = async () => {
    if (!linkData) return;
    const ok = window.confirm("Reset the reviewer PIN? Anyone who reloads the reviewer page will need the new PIN. Already-open reviewer tabs keep working until they reload.");
    if (!ok) return;
    setResetting(true);
    try {
      const data = await apiFetch<{ pin: string }>(`/courses/${course.id}/review-pin/reset/`, { method: "POST" });
      setLinkData((prev) => (prev ? { ...prev, pin: data.pin } : prev));
    } catch (err) {
      alert("Failed to reset PIN: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setResetting(false);
    }
  };

  return (
    <Panel title="Reviewer Link" description="Share this link with external reviewers. They must enter the PIN to view the syllabus and leave comments.">
      {!canAccess ? (
        <div className="py-8 text-center text-xs font-semibold text-muted-foreground border border-dashed border-border rounded bg-muted/20">
          You do not have permission to manage this course's reviewer link.
        </div>
      ) : loading ? (
        <div className="py-8 text-center text-xs font-bold text-muted-foreground/50">Loading reviewer link...</div>
      ) : noLink || !linkData ? (
        <div className="py-8 text-center text-xs font-semibold text-muted-foreground border border-dashed border-border rounded bg-muted/20">
          A reviewer link is generated automatically once a faculty coordinator is assigned to this course.
        </div>
      ) : (
        <div className="space-y-5">
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-foreground/70 uppercase tracking-wider">Review URL</label>
            <div className="flex gap-2">
              <input
                readOnly
                value={linkData.url}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 h-10 min-w-0 rounded border border-border bg-background px-3 text-xs font-mono text-foreground focus:outline-none focus:border-primary/50"
              />
              <Button variant="secondary" size="sm" className="h-10 px-3 text-[10px] font-bold uppercase tracking-wider shrink-0" onClick={() => void handleCopy()}>
                {copied ? <Check className="h-3 w-3 mr-1 text-emerald-500" /> : <Copy className="h-3 w-3 mr-1" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-4 rounded border border-border bg-muted/20 p-4">
            <div>
              <div className="text-[10px] font-bold text-foreground/70 uppercase tracking-wider mb-1">Current PIN</div>
              <div className="text-2xl font-mono font-bold tracking-[0.35em] text-primary">{linkData.pin}</div>
            </div>
            <Button variant="outline" size="sm" className="h-9 text-[10px] font-bold uppercase tracking-wider shrink-0" onClick={() => void handleResetPin()} disabled={resetting}>
              {resetting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <RefreshCw className="h-3 w-3 mr-1" />}
              Reset PIN
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground leading-relaxed">
            The link never changes. Reviewers must enter the PIN every time they open the link; resetting the PIN stops the old one from working for any new entry attempt.
          </p>
        </div>
      )}
    </Panel>
  );
}

function VersionsPanel({ course, onRestore }: { course: CourseDraft; onRestore: (course: CourseDraft) => void }) {
  const [versions, setVersions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [diffData, setDiffData] = useState<any>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [compareTarget, setCompareTarget] = useState<number | null>(null);

  useEffect(() => {
    apiFetch<any[]>(`/courses/${course.id}/versions/`)
      .then((data) => setVersions(Array.isArray(data) ? data : (data as any).results ?? []))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [course.id]);

  const handleRestore = async (versionId: number) => {
    if (!confirm("Are you sure you want to rollback to this version? This will overwrite your current draft.")) return;
    try {
      const res = await apiFetch<CourseDraft>(`/courses/${course.id}/rollback/`, {
        method: "POST",
        body: JSON.stringify({ version_id: versionId }),
      });
      onRestore(res);
      setDiffData(null);
    } catch (e) {
      alert("Failed to rollback.");
    }
  };

  const handleCompare = async (versionId: number) => {
    if (versions.length < 2) return;
    setDiffLoading(true);
    setCompareTarget(versionId);
    try {
      const targetIdx = versions.findIndex((v) => v.id === versionId);
      const compareWith = versions[targetIdx + 1] ?? versions[0];
      const data = await apiFetch(`/courses/${course.id}/compare_versions/`, {
        method: "POST",
        body: JSON.stringify({ version_a: compareWith.id, version_b: versionId }),
      });
      setDiffData(data);
    } catch (e) {
      alert("Failed to load diff.");
    } finally {
      setDiffLoading(false);
    }
  };

  return (
    <Panel title="Revision History" description="Historical snapshots, side-by-side comparison tables, and rolling rollbacks.">
      {loading ? (
        <div className="py-8 text-center text-xs font-bold text-muted-foreground/50">Loading revision archives...</div>
      ) : (
        <div className="space-y-3">
          {versions.map((v) => (
            <div key={v.id} className={cn("rounded border p-4 shadow-sm transition-all hover:border-primary/20", compareTarget === v.id ? "border-primary/30 bg-primary/5" : "border-border bg-card")}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="font-serif font-bold text-sm text-foreground flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-muted-foreground/50" />
                    Syllabus Version {v.version_number}
                  </div>
                  <div className="text-[10px] font-mono text-muted-foreground/60">{new Date(v.created_at).toLocaleString()}</div>
                  {v.change_summary && <div className="text-xs font-semibold text-foreground/75 mt-1">{v.change_summary}</div>}
                  {v.edited_by_name && <div className="text-[9px] font-bold text-primary uppercase tracking-widest">Coordinator: {v.edited_by_name}</div>}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={diffLoading || versions.length < 2}
                    onClick={() => void handleCompare(v.id)}
                    className="h-8 text-[10px] font-bold border-border"
                  >
                    {diffLoading && compareTarget === v.id ? "Loading..." : "Diff Compare"}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void handleRestore(v.id)} className="h-8 text-[10px] font-bold border-border">Restore</Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {diffData && (
        <div className="mt-6 border border-border rounded p-5 bg-secondary/15 animate-fade-in text-left">
          <div className="mb-4 flex items-center justify-between pb-2 border-b border-border">
            <h4 className="font-serif font-bold text-sm text-foreground">
              Syllabus Differences: Version {diffData.version_a?.number} → Version {diffData.version_b?.number}
            </h4>
            <Button variant="ghost" size="sm" onClick={() => setDiffData(null)} className="h-7 text-[10px] font-bold">Close</Button>
          </div>
          {diffData.changes?.length === 0 ? (
            <div className="rounded border border-border bg-card/60 p-6 text-center text-xs font-bold text-muted-foreground">No differences discovered between snapshots.</div>
          ) : (
            <div className="space-y-3">
              {diffData.changes?.map((change: any, i: number) => (
                <div key={i} className="rounded border border-border overflow-hidden bg-card shadow-sm">
                  <div className="bg-muted/80 px-4 py-2 text-[9px] font-bold uppercase tracking-wider text-muted-foreground border-b border-border/40 font-mono">
                    {change.section} &gt; {change.field}
                  </div>
                  <div className="grid grid-cols-2 divide-x divide-border/60 text-xs">
                    <div className="bg-rose-500/5 p-4">
                      <div className="mb-2 text-[9px] font-bold uppercase tracking-widest text-rose-500 font-mono">Before</div>
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-medium text-foreground/75 leading-relaxed font-mono">{typeof change.old === "string" ? change.old : JSON.stringify(change.old, null, 2)}</pre>
                    </div>
                    <div className="bg-emerald-500/5 p-4">
                      <div className="mb-2 text-[9px] font-bold uppercase tracking-widest text-emerald-500 font-mono">After</div>
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-medium text-foreground/75 leading-relaxed font-mono">{typeof change.new === "string" ? change.new : JSON.stringify(change.new, null, 2)}</pre>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function Rows<T>({ items, newItem, addLabel, onChange, render, disabled }: { items: T[]; newItem: T; addLabel: string; onChange: (items: T[]) => void; render: (item: T, index: number, update: (patch: Partial<T>) => void) => React.ReactNode; disabled?: boolean }) {
  return (
    <div className="space-y-3.5">
      {items.map((item, index) => (
        <div key={index} className="rounded border border-border bg-card p-5 shadow-sm hover:border-primary/20 transition-all duration-150">
          {render(item, index, (patch) => onChange(items.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row)))}
        </div>
      ))}
      {!disabled && (
        <Button variant="secondary" onClick={() => onChange([...items, newItem])} className="w-full h-10 border-border">
          <Plus className="h-3.5 w-3.5 mr-1.5" />{addLabel}
        </Button>
      )}
    </div>
  );
}

function Panel({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="pb-3.5 border-b border-border/80">
        <h3 className="text-base font-serif font-bold text-foreground">{title}</h3>
        <p className="text-xs font-semibold text-muted-foreground/60 leading-relaxed mt-0.5">{description}</p>
      </div>
      {children}
    </section>
  );
}

function Field({ label, value, onChange, error, disabled }: { label: string; value: string; onChange: (value: string) => void; error?: string; disabled?: boolean }) {
  return (
    <label className="block space-y-1.5 w-full">
      <span className="text-[10px] font-bold text-foreground/75 uppercase tracking-wider">{label}</span>
      <input 
        className={cn(
          "h-10 w-full rounded-sm border bg-background px-3 text-xs transition-all focus-visible:outline-none focus:ring-1 focus:ring-primary/20 focus:border-primary focus:bg-primary/5 disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-muted/50", 
          error ? "border-amber-500 focus:ring-amber-500/10 focus:border-amber-500" : "border-border"
        )} 
        value={value} 
        onChange={(event) => onChange(event.target.value)} 
        disabled={disabled}
      />
      {error && <span className="block text-[9px] font-bold text-amber-600">{error}</span>}
    </label>
  );
}

// Fixed Loader2 type dependency inside editor layout
function NumberField({ label, value, onChange, step = "1", disabled }: { label: string; value: number | string; onChange: (value: number) => void; step?: string; disabled?: boolean }) {
  const [localVal, setLocalVal] = useState<string>(value !== undefined && value !== null ? String(value) : "");

  useEffect(() => {
    if (value !== undefined && value !== null) {
      setLocalVal(String(value));
    } else {
      setLocalVal("");
    }
  }, [value]);

  const handleChange = (val: string) => {
    setLocalVal(val);
    const num = Number(val);
    if (val !== "" && !isNaN(num) && num !== Number(value)) {
      onChange(num);
    }
  };

  const handleBlur = () => {
    if (localVal === "") {
      onChange(0);
    } else {
      const num = Number(localVal);
      if (isNaN(num)) {
        setLocalVal(value !== undefined && value !== null ? String(value) : "");
      } else {
        onChange(num);
      }
    }
  };

  return (
    <label className="block space-y-1.5 w-full">
      <span className="text-[10px] font-bold text-foreground/75 uppercase tracking-wider">{label}</span>
      <input 
        className="h-10 w-full rounded-sm border border-border bg-background px-3 text-xs transition-all focus-visible:outline-none focus:ring-1 focus:ring-primary/20 focus:border-primary focus:bg-primary/5 disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-muted/50" 
        type="number" 
        step={step} 
        value={localVal} 
        onChange={(event) => handleChange(event.target.value)} 
        onBlur={handleBlur}
        disabled={disabled}
      />
    </label>
  );
}

function Select({ label, value, options, onChange, disabled }: { label: string; value: string; options: string[]; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <label className="block space-y-1.5 w-full">
      <span className="text-[10px] font-bold text-foreground/75 uppercase tracking-wider">{label}</span>
      <select 
        className="h-10 w-full rounded-sm border border-border bg-background px-3 text-xs transition-all focus-visible:outline-none focus:ring-1 focus:ring-primary/20 focus:border-primary focus:bg-primary/5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-muted/50" 
        value={value} 
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      >
        {options.map((option) => <option key={option} className="bg-card text-foreground">{option}</option>)}
      </select>
    </label>
  );
}

function TextArea({ label, value, onChange, error, className, disabled }: { label: string; value: string; onChange: (value: string) => void; error?: string; className?: string; disabled?: boolean }) {
  return (
    <label className={cn("block space-y-1.5 w-full", className)}>
      <span className="text-[10px] font-bold text-foreground/75 uppercase tracking-wider">{label}</span>
      <textarea 
        className={cn(
          "min-h-24 w-full rounded-sm border bg-background p-3 text-xs leading-relaxed transition-all focus-visible:outline-none focus:ring-1 focus:ring-primary/20 focus:border-primary focus:bg-primary/5 disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-muted/50", 
          error ? "border-amber-500 focus:ring-amber-500/10 focus:border-amber-500" : "border-border"
        )} 
        value={value} 
        onChange={(event) => onChange(event.target.value)} 
        disabled={disabled}
      />
      {error && <span className="block text-[9px] font-bold text-amber-600">{error}</span>}
    </label>
  );
}

function RemoveButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  if (disabled) return null;
  return (
    <Button 
      type="button" 
      variant="ghost" 
      className="h-9 w-9 p-0 text-foreground/35 hover:text-destructive hover:bg-destructive/10 rounded shrink-0 self-end border-border" 
      aria-label="Remove row" 
      onClick={onClick}
    >
      <Trash2 className="h-3.5 w-3.5" />
    </Button>
  );
}

function validateCourse(course: CourseDraft) {
  const hasText = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const hasOutcome = course.outcomes?.some((row) => hasText(row.description));
  const hasAssessment = course.assessments?.some((row) => hasText(row.component));
  const hasModule = course.modules?.some((row) => hasText(row.title) && hasText(row.content));
  const hasPracticalWork = course.experiments?.some((row) => hasText(row.title));
  const missing = [
    !hasText(course.objectives) && "Objectives",
    !hasOutcome && "Course outcomes",
    !hasAssessment && "Assessments",
    course.course_type === "PROJECT"
      ? (!hasModule && !hasPracticalWork ? "Project scope or practical work" : false)
      : course.course_type !== "LAB" && !hasModule ? "Modules" : false,
    course.course_type !== "LAB" && course.course_type !== "PROJECT" && !(course.reference_books || []).some((row) => hasText(row.title)) ? "References" : false,
    (course.course_type === "LAB" || course.course_type === "THEORY_LAB") && !hasPracticalWork ? "Experiments or practical work" : false,
  ].filter(Boolean) as string[];
  return { missing };
}

function ComparePreviousPanel({ course }: { course: CourseDraft }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    apiFetch<any>(`/courses/${course.id}/compare_previous_year/`)
      .then((res) => {
        setData(res);
      })
      .catch((err) => {
        let msg = "Failed to load comparison.";
        if (err instanceof Error) {
          try {
            const parsed = JSON.parse(err.message);
            msg = parsed.detail ?? msg;
          } catch {
            msg = err.message;
          }
        }
        setError(msg);
      })
      .finally(() => setLoading(false));
  }, [course.id]);

  if (loading) {
    return (
      <div className="py-8 text-center text-xs font-bold text-muted-foreground/50">
        Fetching previous year's syllabus and generating comparison ledger...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded border border-amber-500/20 bg-amber-500/5 p-5 text-xs font-semibold text-foreground flex items-center justify-between shadow-sm">
        <div className="flex items-center gap-3">
          <AlertTriangle className="h-4.5 w-4.5 text-amber-500 shrink-0" />
          <div>
            <div className="font-extrabold text-amber-600 dark:text-amber-400">No Historical Reference Found</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">{error}</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Panel title="Compare Previous Year's Syllabus" description={`Comparing current syllabus with the reference syllabus from academic year ${data.previous_academic_year_name || "previous year"}.`}>
      {data.changes?.length === 0 ? (
        <div className="rounded border border-emerald-500/20 bg-emerald-500/5 p-6 text-center text-xs font-bold text-emerald-600 dark:text-emerald-400">
          No differences discovered between the current syllabus and the previous year's syllabus.
        </div>
      ) : (
        <div className="space-y-3.5 mt-4">
          {data.changes?.map((change: any, i: number) => (
            <div key={i} className="rounded border border-border overflow-hidden bg-card shadow-sm">
              <div className="bg-muted/80 px-4 py-2 text-[9px] font-bold uppercase tracking-wider text-muted-foreground border-b border-border/40 font-mono">
                {change.section} &gt; {change.field}
              </div>
              <div className="grid grid-cols-2 divide-x divide-border/60 text-xs">
                <div className="bg-rose-500/5 p-4">
                  <div className="mb-2 text-[9px] font-bold uppercase tracking-widest text-rose-500 font-mono">Previous Year ({data.previous_academic_year_name})</div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-medium text-foreground/75 leading-relaxed font-mono">{typeof change.old === "string" ? change.old : JSON.stringify(change.old, null, 2)}</pre>
                </div>
                <div className="bg-emerald-500/5 p-4">
                  <div className="mb-2 text-[9px] font-bold uppercase tracking-widest text-emerald-500 font-mono">Current Year (Draft)</div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-medium text-foreground/75 leading-relaxed font-mono">{typeof change.new === "string" ? change.new : JSON.stringify(change.new, null, 2)}</pre>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function OnlineResourcesEditor({ resources, onChange, disabled }: { resources: string[]; onChange: (items: string[]) => void; disabled?: boolean }) {
  return (
    <Panel title="Video Lectures / Online Resources" description="Links to external video lectures (NPTEL, YouTube, etc.) or study materials.">
      <div className="space-y-3">
        {resources.map((resource, index) => (
          <div key={index} className="flex items-end gap-3">
            <Field label={`Resource Link #${index + 1}`} value={resource} onChange={(value) => onChange(resources.map((r, i) => i === index ? value : r))} disabled={disabled} />
            <RemoveButton onClick={() => onChange(resources.filter((_, i) => i !== index))} disabled={disabled} />
          </div>
        ))}
        {!disabled && (
          <Button variant="secondary" onClick={() => onChange([...resources, ""])} className="w-full h-10 border-border">
            <Plus className="h-3.5 w-3.5 mr-1.5" />Add Resource Link
          </Button>
        )}
      </div>
    </Panel>
  );
}
