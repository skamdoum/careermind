const imperatives = new Map([
  ["identifying", "Identify"],
  ["writing", "Write"],
  ["drafting", "Draft"],
  ["listing", "List"],
]);

// Display only. Keep durations in evidence and unfamiliar wording intact.
export function formatGuidance(value: string | null | undefined) {
  if (!value) return value;
  const direct = /^In 20 minutes, (identify|write|draft|list) (?=\S)/.exec(value);
  if (direct) {
    const verb = direct[1];
    return verb[0].toUpperCase() + verb.slice(1) + " " + value.slice(direct[0].length);
  }
  const opening = /^Spend 20 minutes ([a-z]+) (?=\S)/.exec(value);
  if (!opening) return value;
  const verb = imperatives.get(opening[1]);
  if (!verb) return value;
  let rest = value.slice(opening[0].length);
  if (verb === "Identify" && rest.startsWith("one truthful example of ")) {
    rest = rest.replace(/ and documenting scope, decisions, teams, adoption, and outcomes\.$/,
      " and document scope, decisions, teams, adoption, and outcomes.");
  }
  return `${verb} ${rest}`;
}
