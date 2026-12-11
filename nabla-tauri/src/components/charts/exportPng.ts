import { toBlob } from "html-to-image";
import { saveFile } from "@/lib/backend";

/** Find the first ancestor (or self) with a non-transparent background. */
function backgroundOf(node: HTMLElement): string {
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const bg = getComputedStyle(el).backgroundColor;
    if (bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
  }
  return "#ffffff";
}

/**
 * Render a DOM node to PNG and save it (native dialog in Tauri, download on web).
 * Elements with the `no-screenshot` class are left out of the image.
 */
export async function exportNodePng(node: HTMLElement, fileStem: string): Promise<void> {
  try {
    const blob = await toBlob(node, {
      pixelRatio: Math.max(window.devicePixelRatio || 1, 3),
      backgroundColor: backgroundOf(node),
      filter: (n) => !(n instanceof Element && n.classList.contains("no-screenshot")),
    });
    if (!blob) throw new Error("Failed to render image.");
    const ts = new Date().toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
    await saveFile(blob, `nabla_${fileStem}_${ts}.png`, { name: "PNG Image", extensions: ["png"] });
  } catch (err) {
    console.error("PNG export failed", err);
    alert(`PNG export failed:\n${err instanceof Error ? err.message : String(err)}`);
  }
}
