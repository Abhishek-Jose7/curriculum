import { CurriculumPrint, type PublishedBooklet } from "@/components/print/curriculum-print";

import { API_URL } from "@/lib/api-base";

export default async function FinalCurriculumPrintPage({ searchParams }: { searchParams: Promise<{ release_id?: string }> }) {
  const { release_id: releaseId } = await searchParams;
  if (!releaseId) return <CurriculumPrint error="Choose a released booklet from the curriculum archive." />;
  try {
    const response = await fetch(`${API_URL}/published-curricula/${encodeURIComponent(releaseId)}/booklet/`, { cache: "no-store" });
    if (!response.ok) throw new Error(`The published booklet request returned ${response.status}.`);
    return <CurriculumPrint data={(await response.json()) as PublishedBooklet} />;
  } catch (error) {
    console.error("Unable to load published curriculum booklet", error);
    return <CurriculumPrint error="The booklet could not be loaded. Return to the archive and open the release again." />;
  }
}
