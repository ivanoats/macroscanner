import { afterEach, expect, it, vi } from "vitest";
import { scan } from "./scanner.ts";
import { readBarcodes } from "zxing-wasm/reader";

vi.mock("zxing-wasm/reader", () => ({
  prepareZXingModule: vi.fn(),
  readBarcodes: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function camera(readyState = "live") {
  const track = { readyState, stop: vi.fn() };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const drawImage = vi.fn();
  const context = { drawImage, getImageData: vi.fn() };
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => context }),
  });
  const video = {
    videoWidth: 1920,
    videoHeight: 1080,
    play: vi.fn().mockResolvedValue(undefined),
  } as unknown as HTMLVideoElement;
  return { track, video, drawImage, getUserMedia };
}
it("skips invalid results and uses the original UPC-E digits from the decoder", async () => {
  const { video, track, drawImage, getUserMedia } = camera();
  vi.mocked(readBarcodes).mockResolvedValueOnce([
    { format: "EAN13", text: "0000000000000" },
    {
      format: "UPCE",
      text: "042100005264",
      extra: JSON.stringify({ UPCE: "04252614" }),
    },
  ] as Awaited<ReturnType<typeof readBarcodes>>);
  const match = await scan(video, new AbortController().signal);
  expect(match).toMatchObject({ raw: "04252614", format: "UPC_E" });
  expect(getUserMedia).toHaveBeenCalledWith({
    audio: false,
    video: { facingMode: { ideal: "environment" } },
  });
  expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 1280, 720);
  expect(video.srcObject).toBeNull();
  expect(track.stop).toHaveBeenCalledOnce();
});
it("releases a camera granted after cancellation", async () => {
  const { video, track } = camera();
  const controller = new AbortController();
  const pending = scan(video, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.play).not.toHaveBeenCalled();
});
it("reports a disconnected camera and releases its stream", async () => {
  const { video, track } = camera("ended");
  await expect(scan(video, new AbortController().signal)).rejects.toThrow(
    "Camera stopped",
  );
  expect(track.stop).toHaveBeenCalledOnce();
  expect(readBarcodes).not.toHaveBeenCalled();
});
