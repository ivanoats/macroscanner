import { defineConfig } from "@pandacss/dev";
import { verdantPreset } from "@sustainablewebsites/verdant-design";

export default defineConfig({
  preflight: true,
  presets: ["@pandacss/preset-base", verdantPreset],
  include: ["./src/ui/**/*.{ts,tsx}"],
  outdir: "styled-system",
});
