import corpus from "@/data/corpus-embeddings.json";
import { ensureChatSchema, getRawDb } from "@/db";
import { env } from "cloudflare:workers";

export const runtime = "edge";

type SourceChunk = {
  id: string;
  text: string;
  source_label: string;
  source_path: string;
  source_location: string;
  source_type: string;
  embedding: number[];
};

type SourceReference = Pick<SourceChunk, "id" | "source_label" | "source_path" | "source_location" | "source_type"> & { score: number };

const EMBEDDING_MODEL = "text-embedding-3-small";
const CHAT_MODEL = "gpt-5.4-mini";
const TEST_USER_ID = "single-employee-test";

function cosineSimilarity(left: number[], right: number[]) {
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] * left[index];
    rightMagnitude += right[index] * right[index];
  }
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude) || 1);
}

async function queryEmbedding(question: string) {
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: question, dimensions: 256, encoding_format: "float" }),
  });
  if (!response.ok) throw new Error(`Embedding request failed: ${await response.text()}`);
  const payload = (await response.json()) as { data: Array<{ embedding: number[] }> };
  return payload.data[0].embedding;
}

function retrieve(questionEmbedding: number[]) {
  return (corpus as SourceChunk[])
    .map((chunk) => ({ chunk, score: cosineSimilarity(questionEmbedding, chunk.embedding) }))
    .sort((left, right) => right.score - left.score)
    .slice(0, 6);
}

function isProductCatalogueQuestion(question: string) {
  const asksForProducts = /\b(?:product|products|catalog|catalogue|portfolio|offerings)\b/i.test(question);
  const asksForAList = /\b(?:all|list|what|which|show|give|we have|our)\b/i.test(question);
  return asksForProducts && asksForAList;
}

function asSources(results: Array<{ chunk: SourceChunk; score: number }>): SourceReference[] {
  return results.map(({ chunk, score }) => ({
    id: chunk.id,
    source_label: chunk.source_label,
    source_path: chunk.source_path,
    source_location: chunk.source_location,
    source_type: chunk.source_type,
    score: Number(score.toFixed(3)),
  }));
}

function readOutputTextDeltas(sseChunk: string) {
  const deltas: string[] = [];
  for (const event of sseChunk.split("\n\n")) {
    const dataLine = event.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) continue;
    try {
      const payload = JSON.parse(dataLine.slice(5).trim()) as { type?: string; delta?: string };
      if (payload.type === "response.output_text.delta" && typeof payload.delta === "string") deltas.push(payload.delta);
    } catch {
      // Preserve malformed/partial events for the client, but do not treat them as answer text.
    }
  }
  return deltas.join("");
}

export async function POST(request: Request) {
  try {
    if (!env.OPENAI_API_KEY) return Response.json({ error: "OPENAI_API_KEY is not configured on the server." }, { status: 500 });
    const payload = (await request.json()) as { question?: string; conversationId?: string };
    const question = payload.question?.trim();
    const conversationId = payload.conversationId?.trim() || crypto.randomUUID();
    if (!question) return Response.json({ error: "A question is required." }, { status: 400 });

    await ensureChatSchema();
    const db = getRawDb();
    const historyResult = await db
      .prepare("SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 10")
      .bind(conversationId)
      .all<{ role: string; content: string }>();
    const now = Date.now();
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .bind(conversationId, TEST_USER_ID, question.slice(0, 72), now, now),
      db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").bind(now, conversationId),
      db.prepare("INSERT INTO messages (id, conversation_id, role, content, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), conversationId, "user", question, null, now),
    ]);

    const rankedResults = retrieve(await queryEmbedding(question));
    const catalogueChunk = (corpus as SourceChunk[]).find((chunk) => chunk.source_type === "product_catalog");
    const results = isProductCatalogueQuestion(question) && catalogueChunk
      ? [{ chunk: catalogueChunk, score: 1 }, ...rankedResults.filter(({ chunk }) => chunk.id !== catalogueChunk.id)].slice(0, 6)
      : rankedResults;
    const sources = asSources(results);
    const sourceContext = results
      .map(({ chunk }) => `${chunk.source_label} — ${chunk.source_location}\n${chunk.text}`)
      .join("\n\n");
    const history = (historyResult.results ?? []).reverse().map((item) => ({ role: item.role, content: item.content }));
    const openAiResponse = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: CHAT_MODEL,
        store: false,
        stream: true,
        max_output_tokens: 900,
        input: [
          {
            role: "system",
            content: "You are Rehax's internal knowledge assistant. Answer employee questions in a direct, natural, business-facing voice, using the internal reference notes silently. Never mention documents, passages, sources, retrieval, search, PDFs, OCR, indexing, the catalogue, text visibility, or background tasks. Never preface an answer with phrases such as 'Based on the retrieved passages' or explain how you found the information. Never include bracketed citations, source IDs, or labels such as [S1] and [S2]. Do not provide medical advice or assert regulatory approval, pricing, availability, partnerships, or clinical outcomes unless directly supported. If a verified answer is not available, say only 'I don't have a verified answer for that yet.' and, where helpful, state what specific information would resolve it. Do not add a status disclaimer for a named product unless the user asks about availability, current status, sales, or partnerships. When the Product catalogue is present and the user asks to list products, provide its complete grouped list directly, without caveats about the underlying material.",
          },
          ...history,
          { role: "user", content: `Question: ${question}\n\nInternal reference notes - use silently, never mention them:\n${sourceContext}` },
        ],
      }),
    });
    if (!openAiResponse.ok || !openAiResponse.body) {
      return Response.json({ error: `OpenAI request failed: ${await openAiResponse.text()}` }, { status: 502 });
    }

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const reader = openAiResponse.body.getReader();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let answer = "";
        let pending = "";
        controller.enqueue(encoder.encode(`event: sources\ndata: ${JSON.stringify({ conversationId, sources })}\n\n`));
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(value);
            pending += decoder.decode(value, { stream: true });
            const boundary = pending.lastIndexOf("\n\n");
            if (boundary >= 0) {
              answer += readOutputTextDeltas(pending.slice(0, boundary));
              pending = pending.slice(boundary + 2);
            }
          }
          answer += readOutputTextDeltas(pending);
          if (answer.trim()) {
            await db
              .prepare("INSERT INTO messages (id, conversation_id, role, content, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
              .bind(crypto.randomUUID(), conversationId, "assistant", answer.trim(), JSON.stringify(sources), Date.now())
              .run();
          }
        } catch (error) {
          controller.enqueue(encoder.encode(`event: app-error\ndata: ${JSON.stringify({ error: error instanceof Error ? error.message : "Streaming failed" })}\n\n`));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to process chat request" }, { status: 500 });
  }
}
