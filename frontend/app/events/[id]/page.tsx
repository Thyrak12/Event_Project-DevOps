import { EventDetail } from "@/components/events";
import { notFound } from "next/navigation";
export const metadata = { title: "Event" };

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const [{ id }, { tab }] = await Promise.all([params, searchParams]);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) notFound();
  return <EventDetail id={id.toLowerCase()} tab={typeof tab === "string" && ["overview", "tasks", "members", "timeline"].includes(tab) ? tab : "overview"} />;
}
