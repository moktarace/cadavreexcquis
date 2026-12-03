import { indexedToRgba } from './render';
import { HEIGHT, WIDTH } from './palette';
import type { Project } from './project';

/** PNG 320×240 envoyé au serveur quand le joueur envoie sa proposition. */
export async function previewPng(project: Project): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const rgba = indexedToRgba(project.pixels);
  canvas.getContext('2d')!.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, WIDTH, HEIGHT), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Export PNG impossible sur ce navigateur');
  return new Uint8Array(await blob.arrayBuffer());
}
