import assert from "node:assert/strict";
import test from "node:test";
import { canAccessPmAttachments, detectPmAttachmentType, pmAttachmentFilename } from "./pm-attachments";

test("attachment access requires both team permissions, with PM write for mutations", () => {
  assert.equal(canAccessPmAttachments(true, {}, "write"), true);
  assert.equal(canAccessPmAttachments(false, { property_managers: "read", leads: "read" }), true);
  assert.equal(canAccessPmAttachments(false, { property_managers: "read", leads: "write" }, "write"), false);
  assert.equal(canAccessPmAttachments(false, { property_managers: "write", leads: "read" }, "write"), true);
  assert.equal(canAccessPmAttachments(false, { property_managers: "write" }, "write"), false);
  assert.equal(canAccessPmAttachments(false, { leads: "write" }), false);
});

test("file type is determined by the bytes, not the extension", () => {
  assert.equal(detectPmAttachmentType(Buffer.from("%PDF-1.7")), "application/pdf");
  assert.equal(detectPmAttachmentType(Uint8Array.from([255, 216, 255, 192])), "image/jpeg");
  assert.equal(detectPmAttachmentType(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0])), "image/png");
  assert.equal(detectPmAttachmentType(Buffer.from("<svg>fake.pdf</svg>")), null);
});

test("file names drop path and control characters", () => {
  assert.equal(pmAttachmentFilename("C:\\folder\\accordo\r\n.pdf"), "accordo.pdf");
  assert.equal(pmAttachmentFilename("../"), "allegato");
});
