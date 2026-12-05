/**
 * "your computer" for the person whose computer a text names, decided when shown (final spot-check 1). Hand-backs
 * are Alembic's own changes, so their History lines carry no person: the computer's owner is the person who handed
 * the course out, known here by the names a text may use for them. Pure.
 */
export type ComputerOwner = { name: string; userId: string };

export function yourComputer(text: string, owners: readonly ComputerOwner[], viewerId: string | null | undefined): string {
  if (!viewerId) return text;
  let out = text;
  for (const o of owners) {
    if (o.userId !== viewerId || !o.name.trim()) continue;
    const name = o.name.trim().replace(/\s+/g, " ");
    for (const apostrophe of ["’", "'"]) out = out.split(`${name}${apostrophe}s computer`).join("your computer");
  }
  return out;
}
