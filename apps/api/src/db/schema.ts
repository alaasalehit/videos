import { sql } from 'drizzle-orm';
import {
  bigint,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Rendition } from '@vr/shared';

export const videoStatus = pgEnum('video_status', ['uploading', 'processing', 'ready', 'failed']);
export const videoVisibility = pgEnum('video_visibility', ['private', 'unlisted', 'public']);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** sha256(token) in hex; the raw token only lives in the cookie */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const videos = pgTable(
  'videos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    status: videoStatus('status').notNull().default('uploading'),
    visibility: videoVisibility('visibility').notNull().default('private'),
    error: text('error'),
    durationMs: integer('duration_ms'),
    width: integer('width'),
    height: integer('height'),
    /** bytes on disk for the processed HLS output */
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    originalSizeBytes: bigint('original_size_bytes', { mode: 'number' }),
    renditions: jsonb('renditions')
      .$type<Rendition[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    trimStart: integer('trim_start_ms'),
    trimEnd: integer('trim_end_ms'),
    expiresAt: ts('expires_at'),
    passwordHash: text('password_hash'),
    watermark: text('watermark'),
    viewCount: integer('view_count').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('videos_owner_created_idx').on(t.ownerId, t.createdAt)],
);

export const uploads = pgTable('uploads', {
  id: uuid('id').primaryKey().defaultRandom(),
  videoId: uuid('video_id')
    .notNull()
    .references(() => videos.id, { onDelete: 'cascade' }),
  mime: text('mime').notNull(),
  totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
  receivedBytes: bigint('received_bytes', { mode: 'number' }).notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  completedAt: ts('completed_at'),
});

export const views = pgTable(
  'views',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    videoId: uuid('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    viewerId: text('viewer_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('views_video_viewer_idx').on(t.videoId, t.viewerId, t.createdAt)],
);

export type VideoRow = typeof videos.$inferSelect;
