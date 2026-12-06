/** `to` as a path relative to the folder of `fromDoc` (both course paths). */
export function relativePath(fromDoc: string, to: string): string {
  const from = fromDoc.split("/").slice(0, -1);
  const target = to.split("/");
  let i = 0;
  while (i < from.length && i < target.length - 1 && from[i] === target[i]) i++;
  return [...Array(from.length - i).fill(".."), ...target.slice(i)].join("/") || to;
}
