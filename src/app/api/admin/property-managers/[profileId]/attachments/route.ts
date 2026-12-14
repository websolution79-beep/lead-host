import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AdminApiError, adminApiErrorResponse, requireAdminPermission } from "@/lib/admin/auth";
import { writeAdminAuditLog } from "@/lib/admin/audit";
import {
  canAccessPmAttachments, detectPmAttachmentType, MAX_PM_ATTACHMENTS, MAX_PM_ATTACHMENT_BYTES,
  PM_ATTACHMENT_LABELS, pmAttachmentFilename, type PmAttachmentKind,
} from "@/lib/admin/pm-attachments";

type RouteContext = { params: Promise<{ profileId: string }> };
type Row = { id: string; kind: PmAttachmentKind; title: string; file_name: string; mime_type: string; created_at: string; uploaded_by: string | null };
const bucket = "pm-private-attachments";
const noCache = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const uuid = z.string().uuid();
const fields = "id,kind,title,file_name,mime_type,created_at,uploaded_by";

function assertArchiveError(error: { code?: string; message?: string } | null) {
  if (!error) return;
  if (["42P01", "PGRST205", "PGRST202", "42883"].includes(error.code ?? "")) {
    throw new AdminApiError(503, "Archivio allegati non ancora disponibile.");
  }
  if (error.message?.includes("pm_document_limit")) throw new AdminApiError(409, `Puoi allegare al massimo ${MAX_PM_ATTACHMENTS} documenti per PM.`);
  if (error.message?.includes("pm_document_not_found")) throw new AdminApiError(404, "Property Manager non trovato.");
  throw error;
}

function parseId(value: unknown) {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw new AdminApiError(400, "Identificativo non valido.");
  return parsed.data;
}

async function getContext(request: NextRequest, context: RouteContext, level: "read" | "write") {
  const admin = await requireAdminPermission(request, "property_managers", level);
  if (!canAccessPmAttachments(admin.isSuperAdmin, admin.permissions, level)) {
    throw new AdminApiError(403, "Non hai accesso agli allegati del Property Manager.");
  }
  const profileId = parseId((await context.params).profileId);
  const role = await admin.supabase.from("user_roles").select("profile_id")
    .eq("profile_id", profileId).eq("role", "property_manager").limit(1).maybeSingle();
  if (role.error) throw role.error;
  if (!role.data) throw new AdminApiError(404, "Property Manager non trovato.");
  return { ...admin, profileId, db: admin.supabase as unknown as SupabaseClient };
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { supabase, profileId, db } = await getContext(request, context, "read");
    const rawId = request.nextUrl.searchParams.get("attachment");
    if (rawId !== null) {
      const id = parseId(rawId);
      const { data, error } = await db.from("pm_attachments").select("file_name,mime_type")
        .eq("profile_id", profileId).eq("id", id).maybeSingle<Pick<Row, "file_name" | "mime_type">>();
      assertArchiveError(error);
      if (!data) throw new AdminApiError(404, "Allegato non trovato.");
      const file = await supabase.storage.from(bucket).download(`${profileId}/${id}`);
      if (file.error || !file.data) throw new AdminApiError(404, "File non disponibile.");
      const name = encodeURIComponent(data.file_name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
      const disposition = request.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
      return new Response(file.data, {
        headers: {
          ...noCache, "Content-Type": data.mime_type, "Content-Security-Policy": "sandbox",
          "Content-Disposition": `${disposition}; filename="allegato"; filename*=UTF-8''${name}`,
        },
      });
    }

    const { data, error } = await db.from("pm_attachments").select(fields)
      .eq("profile_id", profileId).order("created_at", { ascending: false }).returns<Row[]>();
    assertArchiveError(error);
    const rows = data ?? [];
    const actorIds = [...new Set(rows.flatMap(row => row.uploaded_by ? [row.uploaded_by] : []))];
    const actors = actorIds.length ? await supabase.from("profiles").select("id,first_name,last_name").in("id", actorIds) : null;
    const names = new Map(actors?.data?.map(actor => [actor.id, [actor.first_name, actor.last_name].filter(Boolean).join(" ")]));
    const attachments = rows.map(row => ({
      id: row.id, kind: row.kind, title: row.title, fileName: row.file_name, createdAt: row.created_at,
      uploadedBy: (row.uploaded_by && names.get(row.uploaded_by)) || null,
    }));
    return NextResponse.json({ attachments }, { headers: noCache });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { supabase, profileId, db, profile, isSuperAdmin } = await getContext(request, context, "write");
    if (Number(request.headers.get("content-length")) > MAX_PM_ATTACHMENT_BYTES + 32768) {
      throw new AdminApiError(413, "Il file non può superare 4 MB.");
    }
    if (!request.headers.get("content-type")?.startsWith("multipart/form-data;")) {
      throw new AdminApiError(415, "Formato di caricamento non valido.");
    }
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const kind = z.enum(["nda", "other"]).safeParse(form?.get("kind"));
    const title = z.string().trim().max(100).safeParse(form?.get("title") ?? "");
    if (!kind.success || !title.success || !(file instanceof File) || !file.size) {
      throw new AdminApiError(400, "Seleziona il tipo di allegato e un file valido.");
    }
    if (file.size > MAX_PM_ATTACHMENT_BYTES) throw new AdminApiError(413, "Il file non può superare 4 MB.");
    const bytes = Buffer.from(await file.arrayBuffer());
    const mimeType = detectPmAttachmentType(bytes);
    if (!mimeType) throw new AdminApiError(415, "Sono ammessi solo file PDF, JPEG e PNG.");
    const fileName = pmAttachmentFilename(file.name);
    const id = randomUUID();
    const path = `${profileId}/${id}`;
    const existing = await db.from("pm_attachments").select("id", { count: "exact", head: true }).eq("profile_id", profileId);
    assertArchiveError(existing.error);
    if ((existing.count ?? 0) >= MAX_PM_ATTACHMENTS) assertArchiveError({ message: "pm_document_limit" });
    const storage = supabase.storage.from(bucket);
    const uploaded = await storage.upload(path, bytes, { contentType: mimeType, cacheControl: "0" });
    if (uploaded.error) throw uploaded.error;
    const { error } = await db.rpc("attach_pm_document", {
      p_profile_id: profileId, p_id: id, p_actor: profile.id, p_kind: kind.data,
      p_title: title.data || PM_ATTACHMENT_LABELS[kind.data], p_file_name: fileName,
      p_mime_type: mimeType, p_byte_size: file.size,
    });
    if (error) {
      if (["23503", "23505", "23514", "PGRST202", "42883"].includes(error.code ?? "") ||
        error.message?.includes("pm_document_")) await storage.remove([path]);
      assertArchiveError(error);
    }
    await writeAdminAuditLog({ supabase, request, actorProfileId: profile.id, isSuperAdmin,
      entityType: "pm_attachment", entityId: id, action: "uploaded", after: { profileId, kind: kind.data } });
    return NextResponse.json({ ok: true }, { status: 201, headers: noCache });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const { supabase, profileId, db, profile, isSuperAdmin } = await getContext(request, context, "write");
    if (!isSuperAdmin) throw new AdminApiError(403, "Solo il Super Admin può rimuovere gli allegati.");
    const id = parseId(request.nextUrl.searchParams.get("attachment"));
    const { data, error } = await db.from("pm_attachments").delete()
      .eq("profile_id", profileId).eq("id", id).select("id,kind").maybeSingle<Pick<Row, "id" | "kind">>();
    assertArchiveError(error);
    if (!data) throw new AdminApiError(404, "Allegato non trovato.");
    const result = await supabase.storage.from(bucket).remove([`${profileId}/${id}`]);
    if (result.error) console.error("PM attachment storage cleanup failed", id);
    await writeAdminAuditLog({ supabase, request, actorProfileId: profile.id, isSuperAdmin,
      entityType: "pm_attachment", entityId: id, action: "removed", before: { profileId, kind: data.kind } });
    return NextResponse.json({ ok: true }, { headers: noCache });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}
