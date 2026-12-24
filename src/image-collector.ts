import { CapabilityFailed } from "./sandbox-failure.js";

/**
 * Execution-scoped image collector, ported from the retained
 * `@shiit/mycelium/execute` collector.
 *
 * Per-execution isolation for out-of-band image content: a connector
 * operation (for example `images.view`) pushes one downsampled image through
 * its `InvocationContext.images`, keyed by the execution's id. After the run,
 * the execute tool drains the collector and appends the entries as
 * `{ type: "image" }` content after the text: the same `MuleToolResult`
 * content any other tool result carries, never a value the guest returns.
 *
 * - Per-execution isolation (the runtime's own execution id).
 * - Bounded by size per execution ({@link maximumExecutionImageCharacters}),
 *   never by a number of images.
 * - In memory only: drained once, and cleared on dispose.
 */

/** A single image collected during an execute run. */
export type CollectedImage = Readonly<{
  /** Base64-encoded image bytes. */
  data: string;
  /** MIME type of the collected image. */
  mimeType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  /** Path the image was read from. */
  path: string;
  /** Byte length of the collected image payload. */
  bytes: number;
}>;

/** The collector as one execution's operations see it: push only. */
export type ExecutionImages = Readonly<{
  /**
   * Push one downsampled image and return its stable reference (`img_0`,
   * `img_1`, ...) to surface as a text handle. Throws {@link CapabilityFailed}
   * when the image would take the execution over its size.
   */
  push: (image: CollectedImage) => string;
}>;

/**
 * The most base64 text of images one execution returns. Its images and its text
 * are saved as one chat entry, and an entry over 2 MiB can be neither stored on
 * a hosted Agent nor shown in the chat.
 */
const maximumExecutionImageCharacters = 1_400_000;

export class ImageCollector {
  readonly #byExecution = new Map<string, CollectedImage[]>();
  readonly #full = new Set<string>();

  /** Push one image for `executionId` and return its reference id. */
  push(executionId: string, image: CollectedImage): string {
    const images = this.#byExecution.get(executionId) ?? [];
    const held = images.reduce((sum, { data }) => sum + data.length, 0);
    if (held + image.data.length > maximumExecutionImageCharacters) {
      this.#full.add(executionId);
      throw new CapabilityFailed({
        namespace: "execute",
        operation: "images",
        cause: {
          kind: "Unavailable",
          message: `${image.path} does not fit in this execute call beside the ${String(images.length)} images it already shows. Look at the rest in another execute call or with the read tool; there is no limit on how many images you can look at.`,
        },
      });
    }
    const ref = `img_${String(images.length)}`;
    images.push(Object.freeze({ ...image }));
    this.#byExecution.set(executionId, images);
    return ref;
  }

  /** Whether an image was turned away because the execution was full. */
  isFull(executionId: string): boolean {
    return this.#full.has(executionId);
  }

  /** Drain every image for `executionId` in push order and forget them. */
  drain(executionId: string): readonly CollectedImage[] {
    const images = this.#byExecution.get(executionId);
    if (images === undefined) return [];
    this.#byExecution.delete(executionId);
    return images;
  }

  /** Discard any pending images for `executionId`; safe to call twice. */
  dispose(executionId: string): void {
    this.#full.delete(executionId);
    this.#byExecution.delete(executionId);
  }
}
