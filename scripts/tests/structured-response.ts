// Mirror SDK aggregation so parsing output_text directly fails the route tests.
export function structuredResponse(value: unknown) {
  const text = JSON.stringify(value);
  const message = (phase: string, content: string) => ({
    type: "message", role: "assistant", phase, status: "completed",
    content: [{ type: "output_text", text: content }],
  });
  return {
    status: "completed", output_text: "Checking evidence." + text,
    output: [message("commentary", "Checking evidence."), message("final_answer", text)],
  };
}

export const syntheticRequirements = ["Ownership", "Delivery", "Scope"].map(requirement => ({
  requirement, importance: "high", evidence_level: "none", evidence: [], assessment: "not_met",
}));
