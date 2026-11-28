/**
 * Whether the workspace's New course box starts open (owner 2026-11-28). It sits closed below the courses, opened when
 * wanted, except: when there is no course yet; when a notice of its own is shown (every workspace notice is about
 * making a course, or connecting or checking GitHub, whose words live inside the box); and when adapting a course
 * (an adapt link, its refusal, or "Find a different course").
 */
export function newCourseOpen(o: { courses: number; notice?: string; noticeKnown: boolean; adapt?: string; adaptm?: string; find?: string }): boolean {
  return o.courses === 0 || (Boolean(o.notice) && o.noticeKnown) || Boolean(o.adapt || o.adaptm || o.find);
}
