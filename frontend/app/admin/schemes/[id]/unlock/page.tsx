import ClientPage from "./client-page";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default function DynamicPage({ params }: { params: Promise<{ id: string }> }) {
  return <ClientPage params={params} />;
}

