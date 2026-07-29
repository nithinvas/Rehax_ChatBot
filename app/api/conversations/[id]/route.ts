import { ensureChatSchema, getRawDb } from "@/db";

export const runtime = "edge";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    await ensureChatSchema();
    const db = getRawDb();
    const messages = await db
      .prepare("SELECT id, role, content, sources_json AS sourcesJson, created_at AS createdAt FROM messages WHERE conversation_id = ? ORDER BY created_at ASC")
      .bind(id)
      .all();
    return Response.json({ messages: messages.results });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to load messages" }, { status: 500 });
  }
}
