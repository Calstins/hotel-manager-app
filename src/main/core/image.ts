import { z } from 'zod';

/** Pictures are stored as small data URLs (the UI resizes them first) so they sync like any other column. */
export const MAX_IMAGE_BYTES = 350_000;
export const ImageSchema = z.string().max(MAX_IMAGE_BYTES * 1.4).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Use a PNG, JPEG or WebP picture.');
