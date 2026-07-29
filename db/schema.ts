import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  title: text("title").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  role: text("role").notNull(),
  content: text("content").notNull(),
  sourcesJson: text("sources_json"),
  createdAt: integer("created_at").notNull(),
});

export const reviewFeedback = sqliteTable("review_feedback", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  messageContent: text("message_content").notNull(),
  note: text("note").notNull(),
  status: text("status").notNull(),
  createdAt: integer("created_at").notNull(),
});
