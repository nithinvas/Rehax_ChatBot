"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";

type Source = { id: string; source_label: string; source_path: string; source_location: string; source_type: string; score: number };
type Message = { id: string; role: "user" | "assistant"; content: string; sources?: Source[] };
type Conversation = { id: string; title: string; updatedAt: number };

function parseSse(block: string) {
  const event = block.split("\n").find((line) => line.startsWith("event:"))?.slice(6).trim() || "message";
  const data = block.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim();
  return { event, data };
}

export function ChatWorkspace() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [notice, setNotice] = useState("Ready. Answers are grounded in approved Rehax context and product-document passages.");
  const activeTitle = useMemo(() => conversations.find((item) => item.id === conversationId)?.title || "New conversation", [conversations, conversationId]);

  async function refreshConversations() {
    const response = await fetch("/api/conversations");
    if (!response.ok) return;
    const payload = (await response.json()) as { conversations: Conversation[] };
    setConversations(payload.conversations || []);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void refreshConversations(); }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function openConversation(id: string) {
    const response = await fetch(`/api/conversations/${id}`);
    if (!response.ok) return;
    const payload = (await response.json()) as { messages: Array<{ id: string; role: "user" | "assistant"; content: string; sourcesJson?: string | null }> };
    setConversationId(id);
    setMessages(payload.messages.map((message) => ({ id: message.id, role: message.role, content: message.content, sources: message.sourcesJson ? JSON.parse(message.sourcesJson) as Source[] : [] })));
    setNotice("Conversation restored from saved memory.");
  }

  function startNewConversation() {
    setConversationId(null);
    setMessages([]);
    setQuestion("");
    setNotice("New conversation. Ask about products, positioning, sales, or source documents.");
  }

  async function sendQuestion(event: FormEvent) {
    event.preventDefault();
    const cleanQuestion = question.trim();
    if (!cleanQuestion || isStreaming) return;
    const temporaryUser: Message = { id: crypto.randomUUID(), role: "user", content: cleanQuestion };
    const temporaryAssistantId = crypto.randomUUID();
    setMessages((current) => [...current, temporaryUser, { id: temporaryAssistantId, role: "assistant", content: "", sources: [] }]);
    setQuestion("");
    setIsStreaming(true);
    setNotice("Finding related source passages and drafting an answer…");
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: cleanQuestion, conversationId }) });
      if (!response.ok || !response.body) throw new Error((await response.json() as { error?: string }).error || "Unable to start the answer.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let assistantText = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";
        for (const block of blocks) {
          const { event: eventName, data } = parseSse(block);
          if (!data) continue;
          if (eventName === "sources") {
            const sourcePayload = JSON.parse(data) as { conversationId: string; sources: Source[] };
            setConversationId(sourcePayload.conversationId);
            setMessages((current) => current.map((message) => message.id === temporaryAssistantId ? { ...message, sources: sourcePayload.sources } : message));
            continue;
          }
          if (eventName === "app-error") throw new Error((JSON.parse(data) as { error: string }).error);
          try {
            const streamPayload = JSON.parse(data) as { type?: string; delta?: string };
            if (streamPayload.type === "response.output_text.delta" && streamPayload.delta) {
              assistantText += streamPayload.delta;
              setMessages((current) => current.map((message) => message.id === temporaryAssistantId ? { ...message, content: assistantText } : message));
            }
          } catch { /* Ignore lifecycle events. */ }
        }
      }
      setNotice("Answer complete. Review the cited passages before relying on it externally.");
      await refreshConversations();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to answer this question.";
      setMessages((current) => current.map((item) => item.id === temporaryAssistantId ? { ...item, content: `I could not complete that answer: ${message}` } : item));
      setNotice("The answer was not completed. Check the server configuration and try again.");
    } finally { setIsStreaming(false); }
  }

  async function flagForReview(message: Message) {
    const note = window.prompt("What should a human reviewer check?", "Please verify this answer and its sources.");
    if (note === null || !conversationId) return;
    const response = await fetch("/api/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId, messageContent: message.content, note }) });
    setNotice(response.ok ? "Sent to the human-review queue." : "Unable to send the review request.");
  }

  return <main className="shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">R</span><span>Rehax<br /><strong>Knowledge</strong></span></div>
      <button className="new-chat" onClick={startNewConversation}>+ New conversation</button>
      <p className="eyebrow">SAVED MEMORY</p>
      <nav aria-label="Saved conversations">{conversations.length === 0 ? <p className="empty-history">Your saved conversations will appear here.</p> : conversations.map((item) => <button className={`history-item ${item.id === conversationId ? "active" : ""}`} onClick={() => void openConversation(item.id)} key={item.id}>{item.title}</button>)}</nav>
      <div className="side-note"><span className="pulse" />Single-employee test workspace<br /><small>Answers use source retrieval and OpenAI.</small></div>
    </aside>
    <section className="chat-panel">
      <header className="topbar"><div><p className="eyebrow">INTERNAL ASSISTANT</p><h1>{activeTitle}</h1></div><div className="status"><span className="status-dot" />Source-grounded</div></header>
      <div className="notice">{notice}</div>
      <div className="messages" aria-live="polite">
        {messages.length === 0 && <div className="welcome"><p className="eyebrow">REHAX INTERNAL KNOWLEDGE</p><h2>Ask the source base.</h2><p>Search the confirmed Rehax context and readable product-document passages. Every answer shows the source material used.</p><div className="suggestions"><button onClick={() => setQuestion("What does the product material say about the rehabilitation ecosystem?")}>Rehab ecosystem</button><button onClick={() => setQuestion("What does the Zero Gravity Treadmill document describe?")}>Zero Gravity Treadmill</button><button onClick={() => setQuestion("Which details still need commercial confirmation?")}>Open questions</button></div></div>}
        {messages.map((message) => <article className={`message ${message.role}`} key={message.id}><div className="message-label">{message.role === "user" ? "YOU" : "REHAX ASSISTANT"}</div><div className="message-body">{message.content || (isStreaming ? <span className="typing">Thinking…</span> : "")}</div>{message.role === "assistant" && message.sources && message.sources.length > 0 && <><details className="sources"><summary>Supporting documents ({message.sources.length})</summary>{message.sources.map((source) => <div className="source" key={source.id}><b>DOC</b><div>{source.source_label}<small>{source.source_location} · relevance {source.score}</small></div></div>)}</details>{message.content && <button className="review-button" onClick={() => void flagForReview(message)}>Flag for human review</button>}</>}</article>)}
      </div>
      <form className="composer" onSubmit={sendQuestion}><textarea aria-label="Ask Rehax Knowledge" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about products, rehab solutions, commercial context, or source documents…" rows={2} /><button disabled={isStreaming || !question.trim()}>{isStreaming ? "Answering…" : "Send"}</button></form>
    </section>
  </main>;
}
