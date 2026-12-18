// Server-side defaults. Override independently for rollback or evaluation comparisons.
export const GENERATION_MODEL = process.env.OPENAI_GENERATION_MODEL?.trim() || "gpt-6-luna";
export const EVALUATION_JUDGE_MODEL = process.env.OPENAI_JUDGE_MODEL?.trim() || "gpt-6-luna";

export type ReasoningEffort = "none" | "low" | "medium" | "high";

// Match the model IDs accepted by the metered database receipt RPC.
export function isMeteredModel(model: string | undefined): boolean {
  return model === "gpt-4.1" || model === "gpt-4.1-2025-04-14"
    || model === "gpt-6-luna" || model === "gpt-6-sol";
}

// Keep legacy GPT-4 requests free of reasoning parameters. Luna/Sol otherwise
// default to medium at the provider, so explicitly disable reasoning here.
export function responseModelSettings(model = GENERATION_MODEL, effort?: ReasoningEffort): {
  model: string;
  reasoning?: { effort: ReasoningEffort };
} {
  // GPT-6.2 Sol is an offline/evaluation candidate. The metered receipt
  // allowlist remains unchanged until a production migration is approved.
  if (model === "gpt-6.2-sol") {
    if (effort === "none") throw new Error("GPT-6.2 Sol requires reasoning effort");
    return { model, reasoning: { effort: effort ?? "medium" } };
  }
  if (/^gpt-6-(luna|sol)(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) {
    return { model, reasoning: { effort: effort ?? "none" } };
  }
  if (/^gpt-6/.test(model)) {
    throw new Error(`Unsupported GPT-6 model configuration: ${model}. Use gpt-6-luna, gpt-6-sol or gpt-6.2-sol.`);
  }
  if (/^o\d/.test(model) && effort && effort !== "none") {
    return { model, reasoning: { effort } };
  }
  return { model };
}
