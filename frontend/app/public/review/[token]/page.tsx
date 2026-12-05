import ClientPage from "./client-page";

export function generateStaticParams() {
  return [{ token: "_" }];
}

export default function PublicReviewPage() {
  return <ClientPage />;
}

