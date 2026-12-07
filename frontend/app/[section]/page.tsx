import { notFound } from "next/navigation";
import { TaskPage } from "@/components/tasks";
import { NotificationsPage, ProfilePage } from "@/components/views";

const sections = { tasks: "Tasks", "my-tasks": "My tasks", notifications: "Notifications", profile: "Profile" };
export const dynamicParams = false;
export function generateStaticParams() { return Object.keys(sections).map((section) => ({ section })); }

export async function generateMetadata({ params }: { params: Promise<{ section: keyof typeof sections }> }) {
  return { title: sections[(await params).section] };
}

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (section === "tasks" || section === "my-tasks") return <TaskPage mine={section === "my-tasks"} />;
  if (section === "notifications") return <NotificationsPage />;
  if (section === "profile") return <ProfilePage />;
  notFound();
}
