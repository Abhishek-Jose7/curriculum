"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CurriculumPrint, type PublishedBooklet } from "@/components/print/curriculum-print";
import { API_URL } from "@/lib/api-base";

function FinalCurriculumPrintContent() {
  const searchParams = useSearchParams();
  const releaseId = searchParams.get("release_id");
  const [data, setData] = useState<PublishedBooklet>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!releaseId) {
      setError("Choose a released booklet from the curriculum archive.");
      return;
    }
    let cancelled = false;
    void fetch(`${API_URL}/published-curricula/${encodeURIComponent(releaseId)}/booklet/`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`The published booklet request returned ${response.status}.`);
        return (await response.json()) as PublishedBooklet;
      })
      .then((booklet) => { if (!cancelled) setData(booklet); })
      .catch(() => { if (!cancelled) setError("The booklet could not be loaded. Return to the archive and open the release again."); });
    return () => { cancelled = true; };
  }, [releaseId]);

  if (data) return <CurriculumPrint data={data} />;
  return <CurriculumPrint error={error ?? "Loading the published booklet..."} />;
}

export default function FinalCurriculumPrintPage() {
  return (
    <Suspense fallback={<CurriculumPrint error="Loading the published booklet..." />}>
      <FinalCurriculumPrintContent />
    </Suspense>
  );
}

