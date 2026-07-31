const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

// There is no cloud storage in this demo — images are inlined as data: URLs.
// Stored image_url values must start with this prefix, which guards against
// arbitrary URLs.
export function publicImageBase(): string {
  return "data:";
}

// Returns the uploaded image inline as a data URL.
export async function uploadExperienceImage(bytes: ArrayBuffer, contentType: string): Promise<string> {
  if (!EXT[contentType]) throw new Error("Unsupported image type.");
  return `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`;
}
