import { CoursePrintRuntime } from "@/components/runtime-route-pages";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default function ReviewerCoursePrintPage() {
  return <CoursePrintRuntime reviewerMode />;
}

