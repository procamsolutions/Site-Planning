// iPhone photos (HEIC) are decoded by libheif, off the interface thread. A damaged file can
// only take this worker down with it.
import libheif from 'libheif-js/wasm-bundle'

export type HEICReply = { image: ImageData } | { error: true }

self.onmessage = async (event: MessageEvent<Uint8Array>) => {
  try {
    await (libheif as { ready?: Promise<unknown> }).ready
    const [first] = new libheif.HeifDecoder().decode(event.data)
    const width = first.get_width(), height = first.get_height()
    if (!(width > 0 && height > 0 && width * height <= 100_000_000)) throw new Error()
    const image = new ImageData(width, height)
    await new Promise<void>((resolve, reject) => first.display(image, (shown: unknown) => (shown ? resolve() : reject(new Error()))))
    self.postMessage({ image } satisfies HEICReply, { transfer: [image.data.buffer] })
  } catch {
    self.postMessage({ error: true } satisfies HEICReply)
  }
}
