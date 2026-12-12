import { notFound } from "next/navigation";
import { SharedSessionView } from "@/components/SharedSessionView";
import { readSessionShare } from "@/lib/session-share-store";

export const dynamic = "force-dynamic";

export default async function ShareSessionPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const snapshot = readSessionShare(token);
  if (!snapshot) {
    notFound();
  }
  return <SharedSessionView snapshot={snapshot} />;
}
