import { z } from "zod";
import { SITE_VIDEO_KEY_PATTERN } from "./site-video";

// The look of the site: colors, fonts, hero text, which home-page sections show, and approved logo and
// header images. Pure and client-safe, so the admin preview and the server share one set of rules.
// Defaults reproduce the original design exactly, so an untouched site looks as it always did.

/** Brand colors an admin can change. Each maps to a Tailwind theme token in globals.css. */
export const COLOR_TOKENS = [
  { key: "navy", cssVar: "--color-navy", label: "Main blue (header, buttons)", fallback: "#12305a" },
  { key: "navyDark", cssVar: "--color-navy-dark", label: "Dark blue (hero background)", fallback: "#0b1f3d" },
  { key: "navyMid", cssVar: "--color-navy-mid", label: "Mid blue (accents)", fallback: "#234d86" },
  { key: "signal", cssVar: "--color-signal", label: "Accent orange (highlights)", fallback: "#d24a24" },
  { key: "signalDark", cssVar: "--color-signal-dark", label: "Accent orange, dark (button hover)", fallback: "#b13b19" },
  { key: "kraft", cssVar: "--color-kraft", label: "Kraft tan (decoration)", fallback: "#c9965a" },
  { key: "ink", cssVar: "--color-ink", label: "Body text", fallback: "#0f1b2d" },
  { key: "paper", cssVar: "--color-paper", label: "Page background", fallback: "#ffffff" },
] as const;
export type ColorKey = (typeof COLOR_TOKENS)[number]["key"];

/** Font choices. Each key is loaded in the root layout under the matching CSS variable. */
export const BODY_FONTS = { inter: "Inter", sourcesans: "Source Sans 3", lato: "Lato" } as const;
export const DISPLAY_FONTS = { archivo: "Archivo", montserrat: "Montserrat", merriweather: "Merriweather" } as const;
export type BodyFontKey = keyof typeof BODY_FONTS;
export type DisplayFontKey = keyof typeof DISPLAY_FONTS;

/** Home-page sections that can be hidden. Services, booking and uploads stay on: they follow the service switches. */
export const SECTION_LABELS = {
  promotions: "Promotion highlights",
  receipts: "Receipts and invoices",
  community: "Community section",
  faq: "FAQ preview",
  newsletter: "Newsletter sign-up",
} as const;
export type SectionKey = keyof typeof SECTION_LABELS;

/** The frame used when a header picture's pixel size is unknown; the admin picker's Default tile uses it too. */
export const HEADER_IMAGE_ASPECT = "4 / 3";

/** The tallest the home page's header picture may be. Taller pictures show narrower rather than stretching the hero. */
export const HEADER_IMAGE_MAX_HEIGHT_REM = 30;

/**
 * The home hero's picture frame: the picture's own ratio when the library recorded its pixel size, or 4:3 when it
 * did not. The height cap becomes a max width, so a tall picture keeps its whole shape in a narrower frame instead
 * of being cropped to fit the column. The 4:3 fallback keeps filling the column, as it did before sizes existed.
 */
export function headerImageFrame(width?: number | null, height?: number | null): { aspectRatio: string; maxWidth?: string } {
  if (typeof width !== "number" || typeof height !== "number" || width <= 0 || height <= 0) {
    return { aspectRatio: HEADER_IMAGE_ASPECT };
  }
  return {
    aspectRatio: `${width} / ${height}`,
    maxWidth: `${HEADER_IMAGE_MAX_HEIGHT_REM * (width / height)}rem`,
  };
}

export const HERO_HEADLINE_DEFAULT = "Tax Preparation & Shipping Center";
export const MAX_HEADLINE = 80;
export const MAX_TAGLINE = 160;

export type Appearance = {
  colors: Record<ColorKey, string>;
  bodyFont: BodyFontKey;
  displayFont: DisplayFontKey;
  /** Empty means the default headline or tagline. */
  heroHeadline: string;
  heroTagline: string;
  sections: Record<SectionKey, boolean>;
  /** Approved library image shown in the header in place of the logo mark, or null. */
  logoImageId: string | null;
  /** Approved library image shown in the hero in place of the illustration, or null. */
  headerImageId: string | null;
  /** Video shown on the home page under the hero, or null. Stored in the private file store and served by /api/appearance/video. */
  heroVideoKey: string | null;
};

export type AppearancePreset = Pick<Appearance, "colors" | "bodyFont" | "displayFont"> & {
  id: string;
  name: string;
  description: string;
};

export const DEFAULT_APPEARANCE: Appearance = {
  colors: Object.fromEntries(COLOR_TOKENS.map((t) => [t.key, t.fallback])) as Record<ColorKey, string>,
  bodyFont: "inter",
  displayFont: "archivo",
  heroHeadline: "",
  heroTagline: "",
  sections: { promotions: true, receipts: true, community: true, faq: true, newsletter: true },
  logoImageId: null,
  headerImageId: null,
  heroVideoKey: null,
};

export const APPEARANCE_PRESETS: AppearancePreset[] = [
  {
    id: "bronx-classic",
    name: "Bronx classic",
    description: "The original navy, coral and warm-paper look.",
    colors: { ...DEFAULT_APPEARANCE.colors },
    bodyFont: "inter",
    displayFont: "archivo",
  },
  {
    id: "harbor-modern",
    name: "Harbor modern",
    description: "Cool coastal blues with crisp coral accents.",
    colors: {
      ...DEFAULT_APPEARANCE.colors,
      navy: "#0D4661",
      navyDark: "#082D3F",
      navyMid: "#1B6B83",
      signal: "#D05A3B",
      signalDark: "#AD4028",
      kraft: "#D1A66D",
      ink: "#102638",
      paper: "#FFFEFA",
    },
    bodyFont: "sourcesans",
    displayFont: "montserrat",
  },
  {
    id: "midnight-brass",
    name: "Midnight & brass",
    description: "Deep blue, burnished gold and editorial headings.",
    colors: {
      ...DEFAULT_APPEARANCE.colors,
      navy: "#1D385E",
      navyDark: "#0C2039",
      navyMid: "#335987",
      signal: "#C57B2C",
      signalDark: "#8B4E17",
      kraft: "#D3AA67",
      ink: "#172334",
      paper: "#FFFDF8",
    },
    bodyFont: "lato",
    displayFont: "merriweather",
  },
  {
    id: "slate-coral",
    name: "Slate & coral",
    description: "A softer city palette with clear, modern type.",
    colors: {
      ...DEFAULT_APPEARANCE.colors,
      navy: "#33445F",
      navyDark: "#1A2537",
      navyMid: "#506783",
      signal: "#D1533B",
      signalDark: "#AD3C29",
      kraft: "#C69B65",
      ink: "#1D2938",
      paper: "#F9FBFE",
    },
    bodyFont: "inter",
    displayFont: "montserrat",
  },
];

export function applyAppearancePreset(appearance: Appearance, preset: AppearancePreset): Appearance {
  return {
    ...appearance,
    colors: { ...preset.colors },
    bodyFont: preset.bodyFont,
    displayFont: preset.displayFont,
  };
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a 6-digit color such as #12305a.");
const imageId = z.string().regex(/^[A-Za-z0-9_-]{4,40}$/, "Pick an image from the list.");

export const appearanceSchema = z.object({
  colors: z.object(Object.fromEntries(COLOR_TOKENS.map((t) => [t.key, hexColor])) as Record<ColorKey, z.ZodString>),
  bodyFont: z.enum(Object.keys(BODY_FONTS) as [BodyFontKey, ...BodyFontKey[]], { error: "Choose a body font from the list." }),
  displayFont: z.enum(Object.keys(DISPLAY_FONTS) as [DisplayFontKey, ...DisplayFontKey[]], { error: "Choose a heading font from the list." }),
  heroHeadline: z.string().trim().max(MAX_HEADLINE, `Use ${MAX_HEADLINE} characters or fewer.`),
  heroTagline: z.string().trim().max(MAX_TAGLINE, `Use ${MAX_TAGLINE} characters or fewer.`),
  sections: z.object(Object.fromEntries(Object.keys(SECTION_LABELS).map((k) => [k, z.boolean()])) as Record<SectionKey, z.ZodBoolean>),
  logoImageId: imageId.nullable(),
  headerImageId: imageId.nullable(),
  // Defaulted, so a look saved before videos existed still parses instead of falling back to the defaults.
  heroVideoKey: z.string().regex(SITE_VIDEO_KEY_PATTERN, "Upload an MP4 or WebM video.").nullable().default(null),
});

/** The saved look, or the defaults when nothing valid is saved. */
export function parseStoredAppearance(raw: unknown): Appearance {
  const parsed = appearanceSchema.safeParse(raw);
  return parsed.success ? (parsed.data as Appearance) : DEFAULT_APPEARANCE;
}

/**
 * The CSS that applies a look to every page: color tokens and font variables on :root. Values come only from
 * the validated schema above (hex colors and fixed font keys), so nothing stored can inject markup.
 */
export function themeCss(look: Appearance): string {
  const colors = COLOR_TOKENS.map((t) => `${t.cssVar}:${look.colors[t.key]};`).join("");
  return `:root{${colors}--font-body:var(--font-body-${look.bodyFont});--font-heading:var(--font-display-${look.displayFont});}`;
}

/** Inline custom properties for a preview box, so it shows a draft without changing the live site. */
export function previewStyle(look: Appearance): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const t of COLOR_TOKENS) vars[t.cssVar] = look.colors[t.key];
  vars["--font-body"] = `var(--font-body-${look.bodyFont})`;
  vars["--font-heading"] = `var(--font-display-${look.displayFont})`;
  return vars;
}
