import { CourseEditorRuntime } from "@/components/runtime-route-pages";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default function CourseEditorPage() {
  return <CourseEditorRuntime />;
}

