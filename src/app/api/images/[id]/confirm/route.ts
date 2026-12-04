import { logInput } from "@/lib/activity";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { deleteObject, headObject, readObjectBytes } from "@/lib/file-storage";
import { jsonError, jsonResponse } from "@/lib/http";
import { imageDimensions } from "@/lib/image-dimensions";
import { isImageType, matchesImageSignature, MAX_IMAGE_BYTES } from "@/lib/image-rules";
import { can } from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admins only: checks the uploaded file really is the declared image, then sends it to review. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return jsonError(401, "Please sign in.");
  if (!can(user.role, "images.manage")) return jsonError(403, "Only admins can upload images.");

  const { id } = await params;
  const image = await db.libraryImage.findUnique({ where: { id } });
  if (!image) return jsonError(404, "Image not found.");
  if (image.status !== "UPLOADING") return jsonResponse({ status: image.status });

  const object = await headObject(image.storageKey);
  if (!object) return jsonError(409, "The file has not finished uploading.");

  // The bytes are read once: the same read checks the file's signature and records its pixel size.
  const bytes = await readObjectBytes(image.storageKey, MAX_IMAGE_BYTES);
  if (!bytes) return jsonError(502, "Could not check the uploaded file. Please try again.");
  const genuine =
    object.sizeBytes === image.sizeBytes &&
    bytes.length === image.sizeBytes &&
    object.contentType === image.contentType &&
    isImageType(image.contentType) &&
    matchesImageSignature(image.contentType, bytes);
  if (!genuine) {
    await deleteObject(image.storageKey).catch(() => undefined);
    await db.libraryImage.delete({ where: { id } });
    return jsonError(422, "That file is not a real JPG, PNG or WebP image, so it was discarded.");
  }

  // Some headers cannot be read (an unusual variant): keep those pictures usable and let the hero fall back to 4:3.
  const dimensions = isImageType(image.contentType) ? imageDimensions(bytes, image.contentType) : null;
  const { count } = await db.libraryImage.updateMany({
    where: { id, status: "UPLOADING" },
    data: { status: "PENDING", width: dimensions?.width ?? null, height: dimensions?.height ?? null },
  });
  if (count === 1) await logInput(user, "images", "image.uploaded", `Uploaded image "${image.title}" (waiting for review)`, { type: "image", id });
  revalidatePath("/admin/images");
  return jsonResponse({ status: "PENDING" });
}
