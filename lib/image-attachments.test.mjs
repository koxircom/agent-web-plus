import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./image-attachments.ts");
}

const image = { type: "image", mimeType: "image/png", data: "YWJj" };

test("calculates padded base64 byte lengths and rejects invalid data", async () => {
  const { getBase64DecodedByteLength } = await loadSubject();

  assert.equal(getBase64DecodedByteLength("YQ=="), 1);
  assert.equal(getBase64DecodedByteLength("YWI="), 2);
  assert.equal(getBase64DecodedByteLength("YWJj"), 3);
  assert.equal(getBase64DecodedByteLength("not base64!"), null);
});

test("rejects invalid, oversized, and too many image attachments", async () => {
  const { MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES, validateAgentImages } = await loadSubject();
  const oversizedData = "AAAA".repeat(Math.ceil((MAX_ATTACHED_IMAGE_BYTES + 1) / 3));

  assert.equal(validateAgentImages([image]), null);
  assert.match(validateAgentImages([{ ...image, mimeType: "text/plain" }]), /valid base64 image/);
  assert.match(validateAgentImages([{ ...image, data: oversizedData }]), /10MB/);
  assert.match(validateAgentImages(Array.from({ length: MAX_ATTACHED_IMAGES + 1 }, () => image)), /at most/);

  // SVG inline rejection with clear Chinese guidance to re-add as file attachment
  const svgImage = { type: "image", mimeType: "image/svg+xml", data: "PHN2Zz48L3N2Zz4=" };
  const svgUpper = { type: "image", mimeType: "IMAGE/SVG+XML", data: "PHN2Zz48L3N2Zz4=" };
  assert.match(validateAgentImages([svgImage]), /不支持.*SVG.*文件附件/);
  assert.match(validateAgentImages([svgUpper]), /不支持.*SVG.*文件附件/);
});

test("isBase64ImageWithinLimits preserves existing SVG draft attachments without dropping", async () => {
  const { isBase64ImageWithinLimits } = await loadSubject();
  const svgDraft = { mimeType: "image/svg+xml", data: "PHN2Zz48L3N2Zz4=" };
  assert.equal(isBase64ImageWithinLimits(svgDraft), true);
  const pngDraft = { mimeType: "image/png", data: "YWJj" };
  assert.equal(isBase64ImageWithinLimits(pngDraft), true);
});
