import { openPdf } from "./pdf.ts";

/** Longest side in pixels. Most models do not see more, it would only slow them down. */
const MAX_SIZE = 1540;

const ready = new Map<string, Promise<string[]>>();

/**
 * The images of a file for the model, one per place. They are never stored, only remembered until the page reloads.
 * After that, the next question creates them again from the original.
 */
export function imagesOf(id: string, places: string[], load: () => Promise<Blob | undefined>) {
  let images = ready.get(id);
  if (!images) {
    images = createImages(places, load);
    ready.set(id, images);
    images.catch(() => ready.delete(id));
  }
  return images;
}

async function createImages(places: string[], load: () => Promise<Blob | undefined>) {
  const file = await load();
  if (!file) throw new Error("Original is missing");
  if (places[0] === "") return [await shrink(file)];

  const task = await openPdf(file);
  try {
    const pdf = await task.promise;
    const images = [];
    for (const place of places) {
      const page = await pdf.getPage(Number(place.replace("Page ", "")));
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: MAX_SIZE / Math.max(width, height) });
      const canvas = createCanvas(viewport.width, viewport.height);
      // Without "print", PDF.js pauses as soon as the tab is in the background, and the question would hang.
      await page.render({ canvas, viewport, intent: "print" }).promise;
      images.push(canvas.toDataURL("image/jpeg", 0.85));
    }
    return images;
  } finally {
    task.destroy();
  }
}

async function shrink(file: Blob) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIZE / Math.max(image.width, image.height));
  const canvas = createCanvas(image.width * scale, image.height * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  // Transparent areas would otherwise be black in a JPEG.
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}
