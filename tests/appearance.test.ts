import { test } from "node:test";
import assert from "node:assert/strict";
import {
  APPEARANCE_PRESETS,
  applyAppearancePreset,
  appearanceSchema,
  DEFAULT_APPEARANCE,
  HEADER_IMAGE_ASPECT,
  HEADER_IMAGE_MAX_HEIGHT_REM,
  headerImageFrame,
} from "../src/lib/appearance";

test("every website appearance preset has a valid color and font configuration", () => {
  for (const preset of APPEARANCE_PRESETS) {
    const parsed = appearanceSchema.safeParse({
      ...DEFAULT_APPEARANCE,
      colors: preset.colors,
      bodyFont: preset.bodyFont,
      displayFont: preset.displayFont,
    });
    assert.equal(parsed.success, true, `${preset.name} should satisfy the appearance schema`);
  }
});

test("the home hero follows the header picture's ratio up to the height cap, then falls back to 4:3", () => {
  const landscape = headerImageFrame(1600, 900);
  assert.equal(landscape.aspectRatio, "1600 / 900");
  assert.equal(landscape.maxWidth, `${HEADER_IMAGE_MAX_HEIGHT_REM * (1600 / 900)}rem`);

  const portrait = headerImageFrame(900, 1600);
  assert.equal(portrait.aspectRatio, "900 / 1600");
  // A taller picture gets a narrower frame, so its height lands exactly on the cap.
  assert.equal(portrait.maxWidth, `${HEADER_IMAGE_MAX_HEIGHT_REM * (900 / 1600)}rem`);

  for (const frame of [headerImageFrame(null, null), headerImageFrame(1200, null), headerImageFrame(0, 900), headerImageFrame(-1, 900)]) {
    assert.equal(frame.aspectRatio, HEADER_IMAGE_ASPECT);
    // No cap: the fallback keeps filling the column exactly as it did before sizes were recorded.
    assert.equal(frame.maxWidth, undefined);
  }
});

test("applying a preset changes only colors and fonts", () => {
  const custom = {
    ...DEFAULT_APPEARANCE,
    heroHeadline: "A custom headline",
    logoImageId: "logo_1234",
    headerImageId: "hero_1234",
    heroVideoKey: "appearance/video/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e.mp4",
    sections: { ...DEFAULT_APPEARANCE.sections, newsletter: false },
  };
  const updated = applyAppearancePreset(custom, APPEARANCE_PRESETS[1]);

  assert.deepEqual(updated.colors, APPEARANCE_PRESETS[1].colors);
  assert.equal(updated.bodyFont, APPEARANCE_PRESETS[1].bodyFont);
  assert.equal(updated.displayFont, APPEARANCE_PRESETS[1].displayFont);
  assert.equal(updated.heroHeadline, custom.heroHeadline);
  assert.equal(updated.logoImageId, custom.logoImageId);
  assert.equal(updated.headerImageId, custom.headerImageId);
  assert.equal(updated.heroVideoKey, custom.heroVideoKey);
  assert.deepEqual(updated.sections, custom.sections);
});
