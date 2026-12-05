/** Dessin validé d'une partie Solo: uniquement en mémoire vive. `release()` rend les octets et l'adresse temporaire. */
export class SoloDrawing {
  private bytes: Uint8Array | null;
  private objectUrl: string | null = null;

  constructor(png: Uint8Array) {
    this.bytes = png;
  }

  get released(): boolean {
    return this.bytes === null;
  }

  get png(): Uint8Array {
    if (!this.bytes) throw new Error('Dessin déjà libéré');
    return this.bytes;
  }

  /** Adresse `blob:` locale pour l'afficher (créée à la demande, révoquée par `release`). */
  get url(): string {
    this.objectUrl ??= URL.createObjectURL(new Blob([this.png as BlobPart], { type: 'image/png' }));
    return this.objectUrl;
  }

  release(): void {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.bytes = null;
  }
}
