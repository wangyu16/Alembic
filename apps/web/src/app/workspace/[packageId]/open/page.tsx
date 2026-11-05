import { ResumeCourse } from "./resume";

export const dynamic = "force-dynamic";

/** Opening a course (workspace UI v3 §2): the page left last time on this device, else the overview. */
export default async function OpenCourse({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  return <ResumeCourse packageId={packageId} />;
}
