import { hasAdminPermission, type AdminPermissionMap } from "@/lib/admin/permissions";

export const MAX_PM_ATTACHMENTS = 10;
export const MAX_PM_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const PM_ATTACHMENT_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export const PM_ATTACHMENT_LABELS = { nda: "Accordo di riservatezza", other: "Altro" } as const;
export type PmAttachmentKind = keyof typeof PM_ATTACHMENT_LABELS;
export type PmAttachment = {
  id: string;
  kind: PmAttachmentKind;
  title: string;
  fileName: string;
  createdAt: string;
  uploadedBy: string | null;
};

export function canAccessPmAttachments(
  isSuperAdmin: boolean | undefined, permissions: AdminPermissionMap = {},
  level: "read" | "write" = "read",
) {
  return Boolean(isSuperAdmin) || (
    hasAdminPermission(permissions, "property_managers", level) &&
    hasAdminPermission(permissions, "leads", "read")
  );
}

export function detectPmAttachmentType(bytes: Uint8Array) {
  const startsWith = (signature: number[]) =>
    bytes.length > signature.length && signature.every((value, index) => bytes[index] === value);
  if (startsWith([37, 80, 68, 70, 45])) return "application/pdf";
  if (startsWith([255, 216, 255])) return "image/jpeg";
  if (startsWith([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  return null;
}

export function pmAttachmentFilename(value: string) {
  return value.split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 180).toWellFormed() || "allegato";
}
