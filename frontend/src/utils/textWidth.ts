let context: CanvasRenderingContext2D | null = null;

/** Rendered width in px of text in the app font. */
export function textWidth(text: string, weight: number, size: number) {
  context ??= document.createElement("canvas").getContext("2d");
  if (!context) return text.length * size * .6;
  context.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return context.measureText(text).width;
}
