import { reviewSummary } from "@/lib/gap-investigation/evidence-review";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const reviewSchema = z.array(z.object({
  id: z.uuid(),
  updated_at: z.iso.datetime({ offset: true }),
  user_status: z.enum(["confirmed", "edited", "pending", "rejected"]),
  approve: z.boolean(),
  wording: z.string().optional(),
}).strict()).min(1);

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  if (!user || authError) return Response.json({ success: false }, { status: 401 });
  const review = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!z.uuid().safeParse(id).success || !review.success ||
      !review.data.some(row => row.approve) ||
      review.data.some(row => row.approve && (row.user_status !== "pending" || !row.wording?.trim()))) {
    return Response.json({ success: false }, { status: 400 });
  }
  // Rebuild the visible choices from owned rows. The transaction rechecks
  // versions, profile, status and exact wording after this read.
  const { data: rows, error: readError } = await client.from("gap_investigation_evidence")
    .select("*").eq("investigation_id", id).eq("user_id", user.id)
    .order("created_at").order("id");
  if (readError || !rows) return Response.json({ success: false }, { status: 503 });
  const visible = new Set(reviewSummary(rows).filter(row => row.user_status === "pending").map(row => row.id));
  if (review.data.some(row => row.approve && !visible.has(row.id))) {
    return Response.json({ success: false }, { status: 409 });
  }
  const { data, error } = await client.rpc("review_investigation_evidence", {
    p_investigation: id, p_review: review.data,
  });
  if (error) {
    const status = error.code === "P0001" ? 409 : error.code === "42501" ? 403 : 503;
    return Response.json({ success: false }, { status });
  }
  return Response.json({ success: true, data }, { headers: { "Cache-Control": "private, no-store" } });
}
