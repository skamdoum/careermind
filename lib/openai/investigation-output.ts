import type OpenAI from "openai";
import { z } from "zod";

function hasUnambiguousKeys(text: string): boolean {
  // Run only after JSON.parse. Tokenize whole strings so braces and colons
  // inside values cannot be mistaken for object syntax.
  const objects: Set<string>[] = [];
  for (const [token, delimiter] of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"(\s*:)?|[{}]/g)) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (delimiter) {
      const key: string = JSON.parse(token.slice(0, -delimiter.length));
      const keys = objects[objects.length - 1];
      // JSON.parse overwrites duplicates, and Zod skips __proto__ before
      // applying additionalProperties: false.
      if (!keys || key === "__proto__" || keys.has(key)) return false;
      keys.add(key);
    }
  }
  return true;
}

export function investigationOutputText(
  response: OpenAI.Responses.Response,
  schema: Parameters<typeof z.fromJSONSchema>[0],
): string | undefined {
  if (response.status !== "completed" || response.error != null
    || response.incomplete_details != null || !Array.isArray(response.output)) return;

  // The SDK's output_text includes intermediate commentary. Select by the
  // Responses API phase, while accepting one unphased message from GPT-4.1.
  let sawCommentary = false;
  let finalText: string | undefined;
  for (const item of response.output) {
    if (!item || finalText !== undefined) return;
    if (item.type === "reasoning") {
      if (item.status !== undefined && item.status !== "completed") return;
      continue;
    }
    if (item.type !== "message" || item.role !== "assistant" || item.status !== "completed"
      || !Array.isArray(item.content) || item.content.length === 0
      || !item.content.every((part): part is OpenAI.Responses.ResponseOutputText =>
        part?.type === "output_text" && typeof part.text === "string")) return;
    if (item.phase === "commentary") {
      sawCommentary = true;
      continue;
    }
    if (item.phase !== "final_answer" && (item.phase != null || sawCommentary)) return;
    finalText = item.content.map(part => part.text).join("");
  }

  return finalText && validStructuredText(finalText, schema) ? finalText : undefined;
}

export function validStructuredText(finalText: string, schema: Parameters<typeof z.fromJSONSchema>[0]): boolean {
  try {
    const parsed: unknown = JSON.parse(finalText);
    return hasUnambiguousKeys(finalText) && z.fromJSONSchema(schema).safeParse(parsed).success;
  } catch {
    // The caller settles the provider receipt before surfacing the error.
    return false;
  }
}
