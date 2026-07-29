import { ensureChatSchema, getRawDb } from "@/db";

const TEST_USER_ID = "single-employee-test";

export const runtime = "edge";

export async function GET() {
  try {
    await ensureChatSchema();
    const db = getRawDb();
    const conversations = await db
      .prepare("SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50")
      .bind(TEST_USER_ID)
      .all();
    return Response.json({ conversations: conversations.results });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to load conversations" }, { status: 500 });
  }
}
