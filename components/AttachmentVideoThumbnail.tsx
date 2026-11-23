"use client";

/** 路径只通过已授权的文件接口提供；无法解码时保留视频图标。 */
export function AttachmentVideoThumbnail({ src }: { src: string }) {
  return (
    <span aria-hidden="true" style={{ display: "inline-flex", position: "relative", width: 22, height: 22, alignItems: "center", justifyContent: "center" }}>
      <span>🎬</span>
      <video src={src} muted playsInline preload="metadata"
        onError={(event) => { event.currentTarget.style.display = "none"; }}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", borderRadius: 3 }} />
    </span>
  );
}
