import "server-only";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { usageRPC } from "./store.server";
import { providerContext as context, AIUsageError } from "./provider";
import type { Route, Operation } from "./provider";
import { linkAnalysisMeasurement, type TelemetryScope } from "./telemetry";
export { aiResponse, aiFile, AIUsageError } from "./provider";
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const usageMessages: Record<string, string> = {
    AI_DAILY_LIMIT: "You have reached today's AI limit. Try again after midnight UTC.",
    AI_BURST_LIMIT: "Too many AI requests. Try again in a minute.",
    AI_IN_PROGRESS: "An AI request is already running. Wait a moment and try again.",
    AI_BUDGET_LIMIT: "CareerMind's daily AI allowance is temporarily unavailable. Please try again later.",
    AI_RECOVERY_REQUIRED: "Retry your previous AI request to finish saving its result before starting another.",
    AI_OUTCOME_UNCERTAIN: "The previous AI request's outcome could not be confirmed. Contact support before starting another AI request.",
    AI_DISABLED: "AI generation is temporarily paused. Saved results are still available.",
    AI_USAGE_UNAVAILABLE: "AI generation is temporarily unavailable. Your saved data has been kept. Please try again later.",
    AI_PROVIDER_REJECTED: "The AI provider could not process this input. Please check the resume and try again.",
    AI_PROVIDER_LIMIT: "The AI provider is temporarily unavailable. Please try again later.",
    AI_RECOVERY_SUPPORT: "We couldn't safely continue. Contact support before trying again.",
    AI_INVESTIGATION_INTERRUPTED: "We couldn't confirm the assessment. Reload to check your progress. If it remains unavailable, contact support.",
    AI_CONVERSATION_CHANGED: "This conversation has changed. Reload to see the latest answer.",
    AI_PROVIDER_INVALID_OUTPUT: "The AI response could not be validated. Please try again later.",
    AI_PROVIDER_INCOMPLETE: "The AI provider did not finish this response. Please try again later.",
    AI_PROVIDER_INCONSISTENT_CONCLUSION: "The AI returned an inconsistent conclusion. No conclusion was saved.",
    AI_MODEL_UNAVAILABLE: "AI generation is temporarily unavailable. Please try again later.",
};
export function usageErrorResponse(error: unknown) {
    if (!(error instanceof AIUsageError))
        return null;
    return NextResponse.json({ success: false, error: usageMessages[error.code] ?? (error.status === 413 ? "This request is too large to process safely. Reduce the input and try again." : "AI request unavailable"), data: { code: error.code, retry_after_seconds: error.retryAfter } }, {
        status: error.status, headers: { "Cache-Control": "private, no-store", ...(error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {}) },
    });
}
async function rpc(name: string, args: Record<string, unknown>) {
    try {
        return await usageRPC(name, args);
    }
    catch {
        throw new AIUsageError(503, "AI_USAGE_UNAVAILABLE", 30);
    }
}
export const usageFingerprint = (route: Route, input: unknown) => hash(["beta-ai-usage-v1", route, input]);

export async function withAIUsage(options: {
    userId: string;
    route: Route;
    input: unknown;
    request?: Request;
    // Only from a server-side, owner-scoped checkpoint lookup. Never accept these from a client.
    resume?: { id: string; fingerprint: string; request_key: string };
    units?: number;
    telemetry?: TelemetryScope;
}, work: () => Promise<Response>): Promise<Response> {
    const supplied = options.request?.headers.get("Idempotency-Key");
    if (supplied && (supplied.length > 128 || !/^[A-Za-z0-9_-]+$/.test(supplied)))
        throw new AIUsageError(400, "AI_INVALID_REQUEST_KEY");
    const fingerprint = options.resume?.fingerprint ?? usageFingerprint(options.route, options.input);
    const key = options.resume?.request_key ?? hash([options.route, supplied ?? fingerprint]);
    const claimed = await rpc("ai_usage_claim", { p_user: options.userId, p_key: key, p_hash: fingerprint, p_route: options.route, p_units: options.units ?? 1 }) as {
        operation?: Operation;
        replay?: {
            status: number;
            body: unknown;
        };
        status?: number;
        code?: string;
        retry_after?: number;
    };
    const investigation = options.route === "kickoff" || options.route === "turn";
    if (claimed.replay) {
        // Older stored-resume kickoffs could fail preflight before the file upload.
        // Keep the original claim and its replay window. Never dispatch on replay.
        if (options.route === "kickoff" && claimed.replay.status === 409 &&
            (claimed.replay.body as { error?: unknown } | null)?.error === "We couldn't finish the investigation. Reload to check your progress.") {
            return NextResponse.json({
                success: false,
                error: "An earlier start failed. Reload to check for saved progress. If none appears, try again 24 hours after the original attempt.",
            }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
        }
        // Older agent failures could store raw SDK messages. Never echo these to a customer.
        const replay = claimed.replay.body as { data?: { code?: string } };
        const safeBody = investigation && claimed.replay.status >= 500 && !replay?.data?.code
            ? { success: false, error: "We couldn't finish the investigation. Reload to check your progress." }
            : claimed.replay.body;
        return NextResponse.json(safeBody, { status: claimed.replay.status, headers: { "Cache-Control": "private, no-store" } });
    }
    if (!claimed.operation)
        throw new AIUsageError(claimed.status ?? 503, claimed.code ?? "AI_USAGE_UNAVAILABLE", claimed.retry_after ?? 0);
    const op = claimed.operation;
    return context.run({ op, call: 0, upload: 0, providerError: false, step, userId: options.userId, telemetry: { ...options.telemetry } }, async () => {
        try {
            if (options.resume && options.resume.id !== op.id)
                throw new AIUsageError(409, "AI_CONVERSATION_CHANGED");
            const response = await work();
            response.headers.set("Cache-Control", "private, no-store");
            const body = await response.clone().json();
            await rpc("ai_usage_end", { p_id: op.id, p_owner: op.owner, p_result: { status: response.status, body }, p_retry: false });
            return response;
        }
        catch (error) {
            let limited = usageErrorResponse(error);
            const status = limited?.status ?? (typeof (error as {
                status?: unknown;
            })?.status === "number" && Number((error as {
                status: number;
            }).status) >= 400 && Number((error as {
                status: number;
            }).status) <= 599 ? Number((error as {
                status: number;
            }).status) : options.route === "recommendation" ? 503 : 500);
            const message = investigation
                ? "We couldn't finish the investigation. Reload to check your progress."
                : error instanceof Error ? error.message : "AI operation failed";
            const assessmentCode = (error as {
                code?: unknown;
            })?.code;
            const body = limited ? await limited.clone().json() : options.route === "recommendation"
                ? (typeof assessmentCode === "string" ? { success: false, error: assessmentCode, message } : { success: false, error: "assessment_unavailable", message: "The assessment is unavailable. Please try again later." })
                : { success: false, error: options.route === "compare" && status === 500 ? "Compare failed" : message };
            if (investigation && limited && error instanceof AIUsageError &&
                ["AI_PROVIDER_INCOMPLETE", "AI_PROVIDER_INVALID_OUTPUT", "AI_PROVIDER_INCONSISTENT_CONCLUSION"].includes(error.code)) {
                if (options.route === "turn" && op.steps["persist:user_turn"]) {
                    body.data.answer_saved = true;
                    body.error = "Your answer is saved. We couldn't finish the assessment. Reload the investigation to check recovery options.";
                }
                if (options.route === "kickoff" && op.steps["persist:investigation"])
                    body.error = "We couldn't finish the first question. Reload the analysis and open the saved investigation to continue.";
                limited = NextResponse.json(body, { status, headers: limited.headers });
            }
            try {
                await rpc("ai_usage_end", { p_id: op.id, p_owner: op.owner, p_result: { status, body }, p_retry: !context.getStore()!.providerError && (error instanceof AIUsageError ? error.code === "AI_USAGE_UNAVAILABLE" : !(error instanceof SyntaxError) && (!(error as {
                        status?: unknown;
                    })?.status || Number((error as {
                        status: number;
                    }).status) >= 500)) });
            }
            catch { /* Lost accounting writes fail closed: pending holds are not refunded. */ }
            return limited ?? NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
        }
    });
}
async function step(action: string, key: string, value: unknown = null) {
    const c = context.getStore();
    if (!c)
        throw new AIUsageError(503, "AI_OPERATION_REQUIRED");
    const result = await rpc("ai_usage_step", { p_id: c.op.id, p_owner: c.op.owner, p_action: action, p_key: key, p_value: value });
    if (action !== "read" && action !== "begin")
        c.op.steps[key] = result;
    return result;
}
export async function usageCheckpoint<T>(key: string, read: () => Promise<T>): Promise<T> {
    const c = context.getStore();
    if (!c)
        return read();
    if (Object.hasOwn(c.op.steps, key))
        return c.op.steps[key] as T;
    return await step("save", key, await read()) as T;
}
export async function persistAIRecords<T>(kind: string, data: unknown): Promise<T> {
    const c = context.getStore();
    if (!c)
        throw new AIUsageError(503, "AI_OPERATION_REQUIRED");
    const result = await rpc("ai_usage_persist", { p_id: c.op.id, p_owner: c.op.owner, p_kind: kind, p_data: data }) as T;
    if (kind === "user_turn" || kind === "investigation") c.op.steps["persist:" + kind] = result;
    const ids = result as { id?: string; analysisId?: string } | null;
    if (kind === "investigation" && ids?.id) c.telemetry = { ...c.telemetry, investigation_id: ids.id };
    if (kind === "analysis" && ids?.analysisId && c.userId) await linkAnalysisMeasurement(c.op.id, c.userId, ids.analysisId);
    return result;
}
export function hasUsageContext() { return !!context.getStore(); }
export async function readAIInput(req: Request): Promise<Record<string, unknown>> {
    if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
        throw new AIUsageError(415, "AI_JSON_REQUIRED");
    const reader = req.body?.getReader();
    if (!reader)
        throw new AIUsageError(400, "AI_INVALID_INPUT");
    const parts: Uint8Array[] = [];
    let bytes = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            bytes += value.byteLength;
            if (bytes > 512 * 1024) {
                void reader.cancel().catch(() => { });
                throw new AIUsageError(413, "AI_INPUT_TOO_LARGE");
            }
            parts.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    let body: unknown;
    try {
        body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    }
    catch {
        throw new AIUsageError(400, "AI_INVALID_INPUT");
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
        throw new AIUsageError(400, "AI_INVALID_INPUT");
    return body as Record<string, unknown>;
}
