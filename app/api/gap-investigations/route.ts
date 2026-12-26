import { ResumeSourceError, analysisSource, verifyStoredSource, sourceError } from "@/lib/resumes/source.server";
import { withAIUsage, usageCheckpoint, persistAIRecords, usageErrorResponse, readAIInput } from "@/lib/ai-usage/guard";
import { downloadOwnedResume } from "@/lib/resumes/download.server";
import { ResumeAccessError } from "@/lib/resumes/authorization";
import { finishKickoff } from "@/lib/gap-investigation/generate.server";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { existingActiveProfile, readSavedInvestigations, investigationsForGap, hasInitialAssistantTurn, INITIALIZATION_ERROR } from "@/lib/gap-investigation/saved";
import {
  AGENT_MODEL_NAME,
  assertAgentInputSize,
  uploadResumeFileForInvestigation,
} from "@/lib/gap-investigation/agent";
import type { InvestigationContextSnapshot } from "@/lib/db/gap-investigations";

// POST /api/gap-investigations
// Body: { gap_id: string }
// Creates an investigation for the seed gap: freezes context snapshot,
// uploads the analysis's resume to OpenAI once, runs the kickoff agent
// turn, persists first assistant turn + any resume-source evidence, and
// returns the new investigation id + initial state so the client can
// redirect to the investigation page.
export async function POST(req: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return NextResponse.json(
        { success: false, error: "Please sign in to start an investigation." },
        { status: 401 }
      );
    }

    const profileId = await existingActiveProfile(supabase, user.id);
    if (!profileId) return NextResponse.json({ success: false, error: "Select an existing job search first." }, { status: 409 });

    const body = await readAIInput(req);
    const gapId =
      typeof body?.gap_id === "string" ? body.gap_id.trim() : "";
    if (!gapId) {
      return NextResponse.json(
        { success: false, error: "gap_id is required" },
        { status: 400 }
      );
    }

    // Load the seed gap (RLS-scoped to the caller).
    const { data: seedGap, error: gapErr } = await supabase
      .from("gaps")
      .select(
        "id, analysis_id, user_id, gap_code, gap_title, gap_description, recommended_fix, priority"
      )
      .eq("id", gapId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (gapErr) {
      return NextResponse.json(
        { success: false, error: "Could not load this gap." },
        { status: 500 }
      );
    }
    if (!seedGap) {
      return NextResponse.json(
        { success: false, error: "Gap not found" },
        { status: 404 }
      );
    }

    // Load the analysis this gap belongs to. It must belong to the
    // active career profile — otherwise refuse (context would be stale).
    const { data: analysis, error: analysisErr } = await supabase
      .from("analyses")
      .select(
        "id, raw_json, summary, career_profile_id, career_goal_id, job_description_id, resume_id"
      )
      .eq("id", seedGap.analysis_id)
      .eq("user_id", user.id)
      .eq("career_profile_id", profileId)
      .maybeSingle();

    if (analysisErr) {
      return NextResponse.json(
        { success: false, error: "Could not load the analysis." },
        { status: 500 }
      );
    }
    if (!analysis) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Analysis for this gap is not available under the active job search.",
        },
        { status: 404 }
      );
    }

    const preexisting = investigationsForGap(await readSavedInvestigations(supabase,user.id,profileId,analysis.id),seedGap.id).primary;
    if(preexisting && await hasInitialAssistantTurn(supabase,user.id,preexisting.id)) return NextResponse.json({success:true,data:{investigation_id:preexisting.id}});
    // Resolve provenance before quota admission or provider work. Never select
    // another profile resume. Keep the verified bytes for upload (no second fetch).
    const resumeSource = analysisSource(analysis.raw_json, analysis.resume_id ?? null);
    const ownedFile = await (async () => {
      if (resumeSource.kind !== "stored") return null;
      try { return await downloadOwnedResume(supabase, user.id, profileId, resumeSource.resume_id); }
      catch (error) { if (error instanceof ResumeAccessError) throw error; throw sourceError(); }
    })();
    if (ownedFile) await verifyStoredSource(resumeSource, ownedFile.file);
    const resumeRow = ownedFile?.resume ?? null;
    return await withAIUsage({userId:user.id,route:"kickoff",request:req,telemetry:{analysis_id:analysis.id},input:{gapId,analysisId:analysis.id,profileId,sourceKind:resumeSource.kind,sourceHash:resumeSource.sha256}},async()=>{
    // Reuse before provider uploads, inserts or agent work; source preflight is above.
    // This read-before-insert check is NOT an atomic cross-instance claim.
    const alreadyCreated = await usageCheckpoint("originalSaved", async()=>readSavedInvestigations(supabase,user.id,profileId,analysis.id));
    const saved = alreadyCreated;
    const { primary } = investigationsForGap(saved, seedGap.id);
    if (primary) {
      if (!await hasInitialAssistantTurn(supabase, user.id, primary.id)) {
        return NextResponse.json({ success: false, error: INITIALIZATION_ERROR, data: { investigation_id: primary.id } }, { status: 409 });
      }
      return NextResponse.json({ success: true, data: { investigation_id: primary.id } });
    }

    // Resolve target role/level via career_goal + job_description.
    let targetRole = "PM";
    let targetLevel = "Senior";
    if (analysis.job_description_id) {
      const { data: job } = await supabase
        .from("job_descriptions")
        .select("id, role_title, career_goal_id")
        .eq("id", analysis.job_description_id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (job?.role_title) targetRole = job.role_title;
    }
    if (analysis.career_goal_id) {
      const { data: goal } = await supabase
        .from("career_goals")
        .select("id, target_level, target_function")
        .eq("id", analysis.career_goal_id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (goal?.target_level) targetLevel = goal.target_level;
      if (goal?.target_function && targetRole === "PM") {
        targetRole = goal.target_function;
      }
    }

    // Related signals: same-analysis signals whose code semantically
    // relates to this gap code. V1 keeps this loose — same code, or a
    // few well-known adjacencies.
    const analysisRaw = (analysis.raw_json ?? {}) as {
      positioning_summary?: string;
      signals?: Array<{
        signal_code?: string;
        signal_name?: string;
        name?: string;
        score?: number;
        rationale?: string;
        reasoning?: string;
      }>;
    };
    const relatedSignals = pickRelatedSignals(
      analysisRaw.signals ?? [],
      seedGap.gap_code
    );

    const contextSnapshot: InvestigationContextSnapshot = {
      gap: {
        gap_code: seedGap.gap_code ?? null,
        gap_title: seedGap.gap_title ?? "Gap",
        gap_description: seedGap.gap_description ?? "",
        recommended_fix: seedGap.recommended_fix ?? null,
        severity: null,
      },
      target: {
        role: targetRole,
        level: targetLevel,
      },
      analysis: {
        id: analysis.id as string,
        positioning_summary:
          analysisRaw.positioning_summary ??
          (analysis.summary as string | null) ??
          null,
        related_signals: relatedSignals,
      },
      resume: {
        id: resumeRow?.id ?? null,
        file_name: resumeRow?.file_name ?? null,
        source: resumeSource,
      },
    };

    // Upload the resume file to OpenAI ONCE at kickoff. Reused on every
    // subsequent turn via the file_id cached on the investigation row.
    let openaiResumeFileId: string | null = null;
    if (ownedFile) {
      const { resume, file } = ownedFile;
      openaiResumeFileId = await uploadResumeFileForInvestigation({
        blob: file,
        fileName: resume.file_name || "resume.pdf",
        mimeType: resume.mime_type || "application/octet-stream",
      });
    }

    // The size check builds the real agent input. A verified stored source
    // requires its checkpointed file ID, while pasted text requires no file.
    assertAgentInputSize({
      context: contextSnapshot, transcript: [], evidence: [], turn_count: 0,
      openai_resume_file_id: openaiResumeFileId, is_kickoff: true,
      prior_dimension_coverage: null, prior_decision_state: null,
    });

    // Create the investigation row with the frozen context snapshot.
    const created = await persistAIRecords<{id:string}>("investigation",{
        user_id: user.id,
        career_profile_id: profileId,
        seed_gap_id: seedGap.id,
        seed_analysis_id: analysis.id,
        gap_code: seedGap.gap_code ?? null,
        context_snapshot: contextSnapshot,
        status: "active",
        model_name: AGENT_MODEL_NAME,
        openai_resume_file_id: openaiResumeFileId,
        turn_count: 0,
      });

    return finishKickoff(created.id, user.id, contextSnapshot, openaiResumeFileId);
    });
  } catch (err: unknown) {
    const limited=usageErrorResponse(err); if(limited)return limited;
    if (err instanceof ResumeAccessError || err instanceof ResumeSourceError) return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    const msg = "Could not start the investigation. Reload to check your progress.";
    console.error("[gap-investigations] POST failed");
    return NextResponse.json(
      { success: false, error: msg },
      { status: 500 }
    );
  }
}

// -----------------------------------------------------------------
// Coarse related-signal picker for the context snapshot. V1 heuristic:
// same code, or a small hand-picked adjacency map. Kept in this file
// because it's a local packaging concern for the snapshot, not domain
// logic worth its own module.
// -----------------------------------------------------------------
const GAP_TO_SIGNAL_ADJACENCY: Record<string, string[]> = {
  quantified_impact: ["execution", "product_strategy"],
  strategic_scope: ["product_strategy", "stakeholder_influence", "ownership"],
  organizational_influence: [
    "stakeholder_influence",
    "cross_functional_leadership",
  ],
  technical_depth: ["technical_depth", "platform_thinking"],
  customer_orientation: ["customer_orientation", "product_sense"],
  product_strategy: ["product_strategy", "product_sense"],
  cross_functional_leadership: [
    "cross_functional_leadership",
    "stakeholder_influence",
  ],
  execution_scale: ["execution", "ownership"],
  domain_depth: ["technical_depth", "product_sense"],
  ai_product_depth: ["ai_product_judgment", "technical_depth"],
};

function pickRelatedSignals(
  signals: Array<{
    signal_code?: string;
    signal_name?: string;
    name?: string;
    score?: number;
    rationale?: string;
    reasoning?: string;
  }>,
  gapCode: string | null
): InvestigationContextSnapshot["analysis"]["related_signals"] {
  const relatedCodes = new Set<string>(
    gapCode ? GAP_TO_SIGNAL_ADJACENCY[gapCode] ?? [] : []
  );

  const scored = signals
    .filter(
      (s) =>
        typeof s.score === "number" && (s.signal_name || s.name || s.signal_code)
    )
    .map((s) => ({
      name: (s.signal_name || s.name || s.signal_code || "").trim(),
      score: Number(s.score) || 0,
      rationale: (s.rationale || s.reasoning || "").trim(),
      related: s.signal_code ? relatedCodes.has(s.signal_code) : false,
    }));

  const related = scored.filter((s) => s.related);
  const chosen = related.length > 0 ? related : scored.slice(0, 3);

  return chosen.slice(0, 4).map((s) => ({
    signal_name: s.name,
    score: s.score,
    rationale: s.rationale,
  }));
}
