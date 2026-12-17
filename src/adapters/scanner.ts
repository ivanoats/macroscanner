import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasm from "zxing-wasm/reader/zxing_reader.wasm?url";
import { barcode } from "../domain/barcode.ts";

prepareZXingModule({ overrides: { locateFile: () => wasm } });
const formats = {
  EAN13: "EAN_13",
  EAN8: "EAN_8",
  UPCA: "UPC_A",
  UPCE: "UPC_E",
} as const;

export async function scan(video: HTMLVideoElement, signal: AbortSignal) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" } },
    audio: false,
  });
  const stop = () => {
    stream.getTracks().forEach((t) => t.stop());
    if (video.srcObject === stream) video.srcObject = null;
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    video.srcObject = stream;
    await video.play();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    while (true) {
      signal.throwIfAborted();
      if (stream.getVideoTracks()[0].readyState === "ended")
        throw Error("Camera stopped");
      if (video.videoWidth && video.videoHeight) {
        canvas.width = Math.min(video.videoWidth, 1280);
        canvas.height = Math.round(
          (video.videoHeight * canvas.width) / video.videoWidth,
        );
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const results = await readBarcodes(
          ctx.getImageData(0, 0, canvas.width, canvas.height),
          { formats: ["EAN13", "EAN8", "UPCA", "UPCE"] },
        );
        signal.throwIfAborted();
        for (const result of results) {
          const raw =
            result.format === "UPCE"
              ? (JSON.parse(result.extra || "{}").UPCE ?? result.text)
              : result.text;
          const code = barcode(
            raw,
            formats[result.format as keyof typeof formats],
          );
          if (code) return code;
        }
      }
      await new Promise((r) => setTimeout(r, 140));
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
