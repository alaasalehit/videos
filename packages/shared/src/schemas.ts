import { z } from 'zod';

export const VISIBILITIES = ['private', 'unlisted', 'public'] as const;
export const STATUSES = ['uploading', 'processing', 'ready', 'failed'] as const;

export const visibilitySchema = z.enum(VISIBILITIES);
export const statusSchema = z.enum(STATUSES);
export type Visibility = z.infer<typeof visibilitySchema>;
export type VideoStatus = z.infer<typeof statusSchema>;

export const loginInputSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(512),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const ALLOWED_UPLOAD_MIME = ['video/webm', 'video/mp4', 'video/quicktime'] as const;

export const createUploadInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  size: z.number().int().positive(),
  mime: z
    .string()
    .max(100)
    .refine((m) => ALLOWED_UPLOAD_MIME.some((a) => m.split(';')[0]?.trim() === a), {
      message: 'Unsupported video type',
    }),
  // Optional cut points (seconds) applied by the worker.
  trimStart: z.number().min(0).max(36000).optional(),
  trimEnd: z.number().min(0).max(36000).optional(),
});
export type CreateUploadInput = z.infer<typeof createUploadInputSchema>;

export const updateVideoInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000),
    visibility: visibilitySchema,
    expiresAt: z.string().datetime({ offset: true }).nullable(),
    // empty string or null clears the password
    password: z.string().max(200).nullable(),
    watermark: z.string().trim().max(120).nullable(),
  })
  .partial();
export type UpdateVideoInput = z.infer<typeof updateVideoInputSchema>;

export const unlockInputSchema = z.object({ password: z.string().min(1).max(200) });

export const renditionSchema = z.object({
  name: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  bandwidth: z.number().int(),
});
export type Rendition = z.infer<typeof renditionSchema>;

/** Video as seen by the owner. */
export interface VideoDTO {
  id: string;
  slug: string;
  title: string;
  description: string;
  status: VideoStatus;
  visibility: Visibility;
  error: string | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  renditions: Rendition[];
  expiresAt: string | null;
  hasPassword: boolean;
  watermark: string | null;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
  thumbnailUrl: string | null;
}

/** Video as seen by a viewer on the watch page. */
export interface WatchDTO {
  slug: string;
  title: string;
  description: string;
  visibility: Visibility;
  durationMs: number | null;
  watermark: string | null;
  playlistUrl: string;
  posterUrl: string;
  noindex: boolean;
}

export type WatchErrorCode = 'not_found' | 'expired' | 'password_required' | 'not_ready';
