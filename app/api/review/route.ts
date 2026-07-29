import { ensureChatSchema, getRawDb } from "@/db";

export const runtime = "edge";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as { conversationId?: string; messageContent?: string; note?: string };
    const conversationId = payload.conversationId?.trim();
    const messageContent = payload.messageContent?.trim();
    const note = payload.note?.trim() || "Employee requested human review.";
    if (!conversationId || !messageContent) {
      return Response.json({ error: "conversationId and messageContent are required" }, { status: 400 });
    }
    await ensureChatSchema();
    const db = getRawDb();
    await db
      .prepare("INSERT INTO review_feedback (id, conversation_id, message_content, note, status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), conversationId, messageContent, note, "open", Date.now())
      .run();
    return Response.json({ status: "queued" }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to queue review" }, { status: 500 });
  }
}
