// Both validation and display use the same 1-based positions in job ID order.
// Match the whole list so a later number cannot bypass the bounds check.
const reference = /\broles?\s*#?\d+\b(?:\s*(?:,\s*(?:(?:and|or)\s+)?|\band\b|\bor\b|&|\/)\s*#?\d+\b)*/gi;

export function referencedRoles(text: string, ids: string[]) {
  const mentioned = new Set<string>();
  for (const [list] of text.matchAll(reference)) {
    for (const [number] of list.matchAll(/\d+/g)) {
      const id = ids[Number(number) - 1];
      if (!id) throw new Error("Unknown comparison role");
      mentioned.add(id);
    }
  }
  return mentioned;
}

export function describeRoles(text: string, names: string[]) {
  return text.replace(reference, list =>
    list.replace(/^roles?\s*/i, "").replace(/#?(\d+)/g, (_, number) => {
      const name = names[Number(number) - 1];
      if (!name) throw new Error("Unknown comparison role");
      return name;
    })
  );
}
