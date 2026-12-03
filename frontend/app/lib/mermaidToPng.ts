"use client";

/**
 * Render Mermaid diagram code directly into a crisp 2x Retina PNG base64 string
 * in the browser so it can be uploaded as a real Jira image attachment and embedded
 * with `!filename.png|width=880!` instead of sending raw Mermaid text.
 */
export async function renderMermaidToPngBase64(code: string): Promise<string> {
  const source = code.trim();
  if (!source) throw new Error("다이어그램 코드가 비어 있습니다.");

  const mermaid = (await import("mermaid")).default;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: {
      fontFamily: '"Noto Sans KR", "Malgun Gothic", -apple-system, sans-serif',
      fontSize: "14px",
      primaryColor: "#eef6ff",
      primaryBorderColor: "#0052cc",
      primaryTextColor: "#0f172a",
      lineColor: "#475569",
      secondaryColor: "#f8fafc",
      tertiaryColor: "#ffffff",
    },
  });

  const renderId = `jira-mmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { svg } = await mermaid.render(renderId, source);

  // Parse SVG to ensure explicit width/height and xmlns
  const parser = new DOMParser();
  const doc = parser.parseFromString(svg, "image/svg+xml");
  const svgEl = doc.querySelector("svg");
  if (!svgEl) throw new Error("Mermaid SVG 렌더링 결과를 읽지 못했습니다.");

  const viewBoxAttr = svgEl.getAttribute("viewBox");
  let width = 900;
  let height = 480;
  if (viewBoxAttr) {
    const parts = viewBoxAttr.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = Math.ceil(parts[2]);
      height = Math.ceil(parts[3]);
    }
  } else {
    const w = parseFloat(svgEl.getAttribute("width") || "0");
    const h = parseFloat(svgEl.getAttribute("height") || "0");
    if (w > 0) width = Math.ceil(w);
    if (h > 0) height = Math.ceil(h);
  }

  svgEl.setAttribute("width", String(width));
  svgEl.setAttribute("height", String(height));
  svgEl.setAttribute("xmlns", "http://www.w3.org/2000/svg");

  const serialized = new XMLSerializer().serializeToString(svgEl);
  // Use data URL (safe even when CSP restricts blob: images in canvas)
  const svgBase64 = btoa(unescape(encodeURIComponent(serialized)));
  const dataUrl = `data:image/svg+xml;base64,${svgBase64}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("다이어그램 SVG → 이미지 변환에 실패했습니다."));
    el.src = dataUrl;
  });

  const pad = 20;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = (width + pad * 2) * scale;
  canvas.height = (height + pad * 2) * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 컨텍스트를 생성하지 못했습니다.");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, pad, pad, width, height);

  const pngDataUrl = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  if (!pngDataUrl.startsWith(prefix)) {
    throw new Error("PNG 인코딩에 실패했습니다.");
  }
  return pngDataUrl.slice(prefix.length);
}
