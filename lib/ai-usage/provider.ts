import { AsyncLocalStorage } from "node:async_hooks";
import type OpenAI from "openai";
import { isMeteredModel } from "../openai/models";
import { investigationOutputText as finalStructuredText, validStructuredText } from "../openai/investigation-output";
import { recordProviderMeasurement, type TelemetryScope } from "./telemetry";
export type Route = "analysis" | "compare" | "kickoff" | "turn" | "recommendation" | "insights" | "strategy";
export type Operation = {
    id: string;
    owner: string;
    steps: Record<string, unknown>;
};
export type Context = {
    op: Operation;
    call: number;
    upload: number;
    providerError: boolean;
    userId?: string;
    telemetry?: TelemetryScope;
    step: (action: string, key: string, value?: unknown) => Promise<unknown>;
};
export const providerContext = new AsyncLocalStorage<Context>();
const outputCaps: Record<Route, number> = { analysis: 8192, compare: 1536, kickoff: 4096, turn: 4096, recommendation: 2400, insights: 800, strategy: 1600 };
export class AIUsageError extends Error {
    constructor(public status: number, public code: string, public retryAfter = 0) { super(code); }
}
function requireCompletedResponse(response: OpenAI.Responses.Response & { output_invalid?: true }) {
    // Older saved receipts predate the status field.
    if (response.status !== undefined && response.status !== "completed")
        throw new AIUsageError(502, "AI_PROVIDER_INCOMPLETE");
    if (response.output_invalid)
        throw new AIUsageError(502, "AI_PROVIDER_INVALID_OUTPUT");
    return response;
}
export async function aiResponse(client: OpenAI, params: OpenAI.Responses.ResponseCreateParamsNonStreaming, route: Route, unmeteredEvaluation = false) {
    if (Buffer.byteLength(JSON.stringify(params.input), "utf8") > 512 * 1024)
        throw new AIUsageError(413, "AI_CONTEXT_TOO_LARGE");
    const c = providerContext.getStore();
    // Standalone evaluation scripts remain outside application accounting.
    if (!c && !unmeteredEvaluation)
        throw new AIUsageError(503, "AI_OPERATION_REQUIRED");
    const format = params.text?.format;
    const investigation = route === "kickoff" || route === "turn";
    const selectFinal = format?.type === "json_schema" && format.strict ? format : undefined;
    const request = { ...params, max_output_tokens: outputCaps[route] };
    if (selectFinal && !investigation && params.model === "gpt-6-luna" && !params.instructions) {
        request.instructions = "Return the final structured JSON immediately. Keep field values concise. Do not emit commentary or extra whitespace.";
    }
    const normalize = (response: OpenAI.Responses.Response): { output_text: string; output_invalid?: true } => {
        if (!selectFinal)
            return { output_text: response.output_text };
        const text = finalStructuredText(response, selectFinal.schema);
        return text === undefined ? { output_text: "", output_invalid: true } : { output_text: text };
    };
    if (!c) {
        const response = await client.responses.create(request, { maxRetries: 0, timeout: 60000 });
        return selectFinal ? requireCompletedResponse({ ...response, ...normalize(response) }) : response;
    }
    const callIndex = c.call;
    const key = `response:${c.call++}`;
    if (Object.hasOwn(c.op.steps, key)) {
        const saved = requireCompletedResponse(c.op.steps[key] as OpenAI.Responses.Response);
        // A pre-migration receipt may contain concatenated commentary. Never redispatch it.
        if (selectFinal && !validStructuredText(saved.output_text, selectFinal.schema))
            throw new AIUsageError(502, "AI_PROVIDER_INVALID_OUTPUT");
        return saved;
    }
    if (!isMeteredModel(params.model))
        throw new AIUsageError(503, "AI_MODEL_UNAVAILABLE");
    await c.step("begin", key);
    const started = performance.now();
    let response: OpenAI.Responses.Response;
    try {
        response = await client.responses.create(request, { maxRetries: 0, timeout: 60000, headers: { "X-Client-Request-Id": `${c.op.id}-${key}` } });
    }
    catch (error) {
        c.providerError = true;
        const status = Number((error as {
            status?: number;
        })?.status);
        if (c.userId) await recordProviderMeasurement({
            operationId: c.op.id, callIndex, userId: c.userId, route, scope: c.telemetry,
            latencyMs: performance.now() - started, model: params.model ?? "unknown",
            outcome: [400, 401, 403, 404, 413, 422, 429].includes(status) ? "rejected" : "unknown",
        });
        if ([400, 401, 403, 404, 413, 422, 429].includes(status)) {
            await c.step("rejected", key, { rejected: true, status });
            throw new AIUsageError(status === 429 ? 503 : status, status === 429 ? "AI_PROVIDER_LIMIT" : "AI_PROVIDER_REJECTED", status === 429 ? 30 : 0);
        }
        throw error;
    } // Network errors, timeouts and server errors remain ambiguous, not refunds.
    const normalized = normalize(response);
    const saved = { request_id: (response as OpenAI.Responses.Response & {
            _request_id?: string;
        })._request_id, id: response.id, model: response.model, status: response.status, ...normalized, usage: response.usage,
        // Keep the original investigation output in the private usage receipt.
        // The selected text remains the only input to application parsing.
        ...(investigation && selectFinal && Array.isArray(response.output) ? { raw_output: response.output } : {}),
    };
    const latencyMs = performance.now() - started;
    try {
        await c.step("response", key, saved);
    } finally {
        // Preserve the provider measurement even if accounting persistence fails.
        // Telemetry is never a reason to repeat the provider call.
        if (c.userId) await recordProviderMeasurement({
            operationId: c.op.id, callIndex, userId: c.userId, route, scope: c.telemetry,
            latencyMs, model: response.model, responseId: response.id, usage: response.usage,
            outcome: normalized.output_invalid || (response.status && response.status !== "completed") ? "incomplete" : "success",
        });
    }
    return requireCompletedResponse(selectFinal ? { ...response, ...normalized } : response);
}
export async function aiFile(client: OpenAI, file: File) {
    if (file.size > 5 * 1024 * 1024)
        throw new AIUsageError(413, "AI_FILE_TOO_LARGE");
    const c = providerContext.getStore();
    if (!c)
        throw new AIUsageError(503, "AI_OPERATION_REQUIRED");
    const key = `file:${c.upload++}`;
    if (c && Object.hasOwn(c.op.steps, key))
        return c.op.steps[key] as OpenAI.Files.FileObject;
    const result = await client.files.create({ file, purpose: "user_data" }, { maxRetries: 0, timeout: 60000 });
    if (c)
        await c.step("save", key, result);
    return result;
}
