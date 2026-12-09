import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { adminApiErrorResponse, AdminApiError, requireAdminPermission } from "@/lib/admin/auth";
import { writeAdminAuditLog } from "@/lib/admin/audit";
import { LEAD_PHOTO_LONG_EDGE, MAX_LEAD_PHOTO_BYTES, MAX_LEAD_PHOTOS } from "@/lib/admin/lead-photos";
import { boundedMap } from "@/lib/async/bounded-map";

type RouteContext = { params: Promise<{ ownerRequestId: string }> };
type PhotoRow = { id: string; slot: number };
const bucket = "lead-property-photos";
const noCache = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const uuid = z.string().uuid();

function assertPhotoError(error: { code?: string; message?: string } | null) {
  if (!error) return;
  if (["42P01", "PGRST205", "PGRST202", "42883"].includes(error.code ?? "")) {
    throw new AdminApiError(503, "Archivio foto non ancora disponibile.");
  }
  if (error.message?.includes("lead_photo_limit")) {
    throw new AdminApiError(409, `Puoi allegare al massimo ${MAX_LEAD_PHOTOS} foto per lead.`);
  }
  throw error;
}

async function getOwnerRequestId(context: RouteContext) {
  const parsed = uuid.safeParse((await context.params).ownerRequestId);
  if (!parsed.success) throw new AdminApiError(400, "Identificativo lead non valido.");
  return parsed.data;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { supabase } = await requireAdminPermission(request, "leads");
    const ownerRequestId = await getOwnerRequestId(context);
    const db = supabase as unknown as SupabaseClient;
    const files = supabase.storage.from(bucket);
    const photoId = request.nextUrl.searchParams.get("photo");

    if (photoId !== null) {
      if (!uuid.safeParse(photoId).success) throw new AdminApiError(400, "Identificativo foto non valido.");
      const { data, error } = await db.from("owner_request_photos").select("id,slot")
        .eq("owner_request_id", ownerRequestId).eq("id", photoId).maybeSingle<PhotoRow>();
      assertPhotoError(error);
      if (!data) throw new AdminApiError(404, "Foto non trovata.");
      const file = await files.download(`${ownerRequestId}/${photoId}.webp`);
      if (file.error || !file.data) throw new AdminApiError(404, "Foto non disponibile.");
      const disposition = request.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
      return new Response(file.data, {
        headers: {
          ...noCache, "Content-Type": "image/webp",
          "Content-Disposition": `${disposition}; filename="immobile-${data.slot}.webp"`,
        },
      });
    }

    const { data, error } = await db.from("owner_request_photos").select("id,slot")
      .eq("owner_request_id", ownerRequestId).order("slot").returns<PhotoRow[]>();
    assertPhotoError(error);
    const photos = await boundedMap(data ?? [], 4, async ({ id }) => {
      const thumbnail = await files.download(`${ownerRequestId}/${id}-thumb.webp`);
      return { id, thumbnail: thumbnail.data
        ? `data:image/webp;base64,${Buffer.from(await thumbnail.data.arrayBuffer()).toString("base64")}` : null };
    });
    return NextResponse.json({ photos }, { headers: noCache });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { supabase, profile, isSuperAdmin } = await requireAdminPermission(request, "leads", "write");
    const ownerRequestId = await getOwnerRequestId(context);
    if (request.headers.get("content-type") !== "image/webp") {
      throw new AdminApiError(415, "Formato foto non supportato.");
    }
    if (Number(request.headers.get("content-length")) > MAX_LEAD_PHOTO_BYTES) {
      throw new AdminApiError(413, "La foto non può superare 2 MB dopo l'ottimizzazione.");
    }

    const db = supabase as unknown as SupabaseClient;
    const [lead, existing] = await Promise.all([
      supabase.from("owner_requests").select("id").eq("id", ownerRequestId).maybeSingle(),
      db.from("owner_request_photos").select("id", { count: "exact", head: true }).eq("owner_request_id", ownerRequestId),
    ]);
    assertPhotoError(lead.error);
    assertPhotoError(existing.error);
    if (!lead.data) throw new AdminApiError(404, "Lead non trovato.");
    if ((existing.count ?? 0) >= MAX_LEAD_PHOTOS) assertPhotoError({ message: "lead_photo_limit" });

    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length > MAX_LEAD_PHOTO_BYTES) throw new AdminApiError(413, "La foto non può superare 2 MB.");

    let full: Buffer, thumbnail: Buffer;
    const { default: sharp } = await import("sharp");
    try {
      const image = sharp(bytes, { limitInputPixels: LEAD_PHOTO_LONG_EDGE ** 2, failOn: "error" });
      const meta = await image.metadata();
      if (meta.format !== "webp" || (meta.pages ?? 1) !== 1) throw new Error("Formato WebP non valido.");
      [full, thumbnail] = await Promise.all([
        image.clone().resize(LEAD_PHOTO_LONG_EDGE, LEAD_PHOTO_LONG_EDGE, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
        image.resize(280, 280, { fit: "inside", withoutEnlargement: true }).webp({ quality: 62 }).toBuffer(),
      ]);
    } catch {
      throw new AdminApiError(422, "La foto non è valida o non può essere aperta.");
    }
    if (full.length > MAX_LEAD_PHOTO_BYTES) throw new AdminApiError(413, "La foto ottimizzata è troppo grande.");

    const id = randomUUID();
    const paths = [`${ownerRequestId}/${id}.webp`, `${ownerRequestId}/${id}-thumb.webp`];
    const files = supabase.storage.from(bucket);
    const uploads = await Promise.all([full, thumbnail].map((image, index) =>
      files.upload(paths[index], image, { contentType: "image/webp", cacheControl: "0" })));
    if (uploads.some(upload => upload.error)) {
      await files.remove(paths);
      throw uploads.find(upload => upload.error)?.error;
    }

    const { error } = await db.rpc("attach_owner_request_photo", {
      p_owner_request_id: ownerRequestId, p_photo_id: id, p_actor: profile.id,
    });
    if (error) {
      // Only remove objects after an explicit rejection, not an ambiguous network error.
      if (error.code === "23503" || error.code === "PGRST202" || error.code === "42883" || error.message?.includes("lead_photo_limit")) {
        await files.remove(paths);
      }
      assertPhotoError(error);
    }
    await writeAdminAuditLog({ supabase, request, actorProfileId: profile.id, isSuperAdmin,
      entityType: "owner_request_photo", entityId: id, action: "uploaded", after: { ownerRequestId } });
    return NextResponse.json({ photo: { id, thumbnail: `data:image/webp;base64,${thumbnail.toString("base64")}` } }, {
      status: 201, headers: noCache,
    });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}
