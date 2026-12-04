"use client";

import { useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { publishAppearance, resetAppearance, saveAppearanceDraft } from "@/app/actions/appearance";
import { ActionNotice, fieldError } from "@/components/forms/action-runner";
import { Button, Card, Field, Input, Select } from "@/components/ui";
import { BrandMark } from "@/components/site/BrandMark";
import { CounterScene } from "@/components/site/CounterScene";
import { SITE_VIDEO_ACCEPT, uploadSiteVideo } from "@/lib/site-video-client";
import type { ActionResult } from "@/lib/action-result";
import {
  APPEARANCE_PRESETS,
  applyAppearancePreset,
  BODY_FONTS,
  COLOR_TOKENS,
  DEFAULT_APPEARANCE,
  DISPLAY_FONTS,
  HEADER_IMAGE_ASPECT,
  headerImageFrame,
  HERO_HEADLINE_DEFAULT,
  MAX_HEADLINE,
  MAX_TAGLINE,
  SECTION_LABELS,
  previewStyle,
  type Appearance,
  type BodyFontKey,
  type ColorKey,
  type DisplayFontKey,
  type SectionKey,
} from "@/lib/appearance";

export type ImageOption = { id: string; title: string; altText: string; width: number | null; height: number | null };

const DEFAULT_TAGLINE = "Fast Tax Filing, Shipping Between the U.S. and Niger, Professional Business Services";

export function AppearanceForm({
  initial,
  images,
  businessName,
  fontClasses,
}: {
  initial: Appearance;
  images: ImageOption[];
  businessName: string;
  /** The class that defines each font family, so the preview can show the draft pair before it is published. */
  fontClasses: Record<BodyFontKey | DisplayFontKey, string>;
}) {
  const [look, setLook] = useState<Appearance>(initial);
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [pending, startTransition] = useTransition();

  const setColor = (key: ColorKey, value: string) => setLook((prev) => ({ ...prev, colors: { ...prev.colors, [key]: value } }));
  const setSection = (key: SectionKey, value: boolean) => setLook((prev) => ({ ...prev, sections: { ...prev.sections, [key]: value } }));
  const update = <K extends keyof Appearance>(key: K, value: Appearance[K]) => setLook((prev) => ({ ...prev, [key]: value }));

  function saveDraft() {
    startTransition(async () => setResult(await saveAppearanceDraft(look)));
  }

  function publish() {
    if (!window.confirm("Publish this look to the website now? Visitors will see it right away.")) return;
    startTransition(async () => {
      // Publishing always uses the saved draft, so save the current form first.
      const saved = await saveAppearanceDraft(look);
      if (!saved.ok) {
        setResult(saved);
        return;
      }
      setResult(await publishAppearance());
    });
  }

  function reset() {
    if (!window.confirm("Put the original design back? This replaces the live look and the draft.")) return;
    startTransition(async () => {
      const outcome = await resetAppearance();
      setResult(outcome);
      if (outcome.ok) setLook(DEFAULT_APPEARANCE);
    });
  }

  const vars = previewStyle(look) as CSSProperties;
  const headline = look.heroHeadline || HERO_HEADLINE_DEFAULT;
  const tagline = look.heroTagline || DEFAULT_TAGLINE;
  const shownSections = (Object.keys(SECTION_LABELS) as SectionKey[]).filter((key) => look.sections[key]);
  const headerImage = look.headerImageId ? images.find((image) => image.id === look.headerImageId) : undefined;
  const headerFrame = headerImageFrame(headerImage?.width, headerImage?.height);
  const activePresetId = APPEARANCE_PRESETS.find((preset) =>
    preset.bodyFont === look.bodyFont &&
    preset.displayFont === look.displayFont &&
    COLOR_TOKENS.every(({ key }) => preset.colors[key] === look.colors[key]),
  )?.id;

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(360px,0.95fr)]">
      <div className="space-y-5">
        <ActionNotice result={result} />

        <Card className="space-y-4">
          <div>
            <h2 className="font-display text-lg font-bold text-navy">Start with a design</h2>
            <p className="mt-1 text-sm text-ink-muted">Choose a look, then make it yours. Your text, images and section choices stay as they are.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {APPEARANCE_PRESETS.map((preset) => {
              const selected = preset.id === activePresetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setLook((current) => applyAppearancePreset(current, preset))}
                  className={`group rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-signal ${
                    selected ? "border-navy bg-navy-50 shadow-sm ring-2 ring-navy/15" : "border-line bg-white hover:border-line-strong"
                  }`}
                >
                  <span className="flex items-center justify-between gap-3">
                    <span className="font-display font-bold text-navy">{preset.name}</span>
                    {selected && <span className="rounded-full bg-navy px-2.5 py-1 text-xs font-bold text-white">Selected</span>}
                  </span>
                  <span className="mt-2 flex gap-2" aria-hidden="true">
                    {(["navy", "signal", "kraft"] as const).map((key) => (
                      <span key={key} className="size-6 rounded-full border border-black/10" style={{ backgroundColor: preset.colors[key] }} />
                    ))}
                    <span className="ml-auto self-center text-xs font-semibold text-ink-muted">{preset.displayFont}</span>
                  </span>
                  <span className="mt-2 block text-sm leading-snug text-ink-muted">{preset.description}</span>
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="space-y-5">
          <h2 className="font-display text-lg font-bold text-navy">Colors</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            {COLOR_TOKENS.map((token) => (
              <Field key={token.key} id={`color-${token.key}`} label={token.label} error={fieldError(result, `colors.${token.key}`)}>
                <div className="flex items-center gap-3">
                  <input
                    id={`color-${token.key}`}
                    type="color"
                    value={look.colors[token.key]}
                    onChange={(e) => setColor(token.key, e.target.value)}
                    className="h-11 w-14 cursor-pointer rounded-lg border border-line-strong bg-white p-1"
                  />
                  <span className="font-mono text-sm text-ink-muted">{look.colors[token.key]}</span>
                </div>
              </Field>
            ))}
          </div>
        </Card>

        <Card className="space-y-5">
          <h2 className="font-display text-lg font-bold text-navy">Fonts</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field id="bodyFont" label="Body text font" error={fieldError(result, "bodyFont")}>
              <Select id="bodyFont" value={look.bodyFont} onChange={(e) => update("bodyFont", e.target.value as BodyFontKey)}>
                {(Object.entries(BODY_FONTS) as Array<[BodyFontKey, string]>).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="displayFont" label="Heading font" error={fieldError(result, "displayFont")}>
              <Select id="displayFont" value={look.displayFont} onChange={(e) => update("displayFont", e.target.value as DisplayFontKey)}>
                {(Object.entries(DISPLAY_FONTS) as Array<[DisplayFontKey, string]>).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </Card>

        <Card className="space-y-5">
          <h2 className="font-display text-lg font-bold text-navy">Home page text</h2>
          <Field id="heroHeadline" label="Headline" hint={`Leave empty to use “${HERO_HEADLINE_DEFAULT}”.`} error={fieldError(result, "heroHeadline")}>
            <Input id="heroHeadline" value={look.heroHeadline} maxLength={MAX_HEADLINE} onChange={(e) => update("heroHeadline", e.target.value)} />
            <CharCount value={look.heroHeadline} max={MAX_HEADLINE} />
          </Field>
          <Field id="heroTagline" label="Tagline" hint="Leave empty to use the services list." error={fieldError(result, "heroTagline")}>
            <Input id="heroTagline" value={look.heroTagline} maxLength={MAX_TAGLINE} onChange={(e) => update("heroTagline", e.target.value)} />
            <CharCount value={look.heroTagline} max={MAX_TAGLINE} />
          </Field>
        </Card>

        <Card className="space-y-4">
          <fieldset className="space-y-3">
            <legend className="font-display text-lg font-bold text-navy">Home page sections</legend>
            <p className="text-sm text-ink-muted">Turn off a section to hide it from the home page. Services, booking and uploads follow the services switches in Business settings.</p>
            {(Object.keys(SECTION_LABELS) as SectionKey[]).map((key) => (
              <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 focus-within:outline-3 focus-within:outline-signal">
                <input type="checkbox" checked={look.sections[key]} onChange={(e) => setSection(key, e.target.checked)} className="size-5 accent-navy" />
                <span>{SECTION_LABELS[key]}</span>
              </label>
            ))}
          </fieldset>
        </Card>

        <Card className="space-y-6">
          <ImagePicker
            name="logoImageId"
            legend="Logo"
            hint="Shown in the header and footer in place of the default mark. Use a square picture with a plain background."
            value={look.logoImageId}
            images={images}
            onChange={(id) => update("logoImageId", id)}
            error={fieldError(result, "logoImageId")}
          />
          <ImagePicker
            name="headerImageId"
            legend="Header picture"
            hint="Shown on the home page in place of the illustration, at the picture's own shape. Very tall pictures are capped in height."
            value={look.headerImageId}
            images={images}
            pictureAspect={HEADER_IMAGE_ASPECT}
            onChange={(id) => update("headerImageId", id)}
            error={fieldError(result, "headerImageId")}
          />
          <VideoPicker
            value={look.heroVideoKey}
            onChange={(key) => update("heroVideoKey", key)}
            error={fieldError(result, "heroVideoKey")}
          />
        </Card>

        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="secondary" onClick={saveDraft} disabled={pending}>
            Save draft
          </Button>
          <Button type="button" onClick={publish} disabled={pending}>
            Publish to website
          </Button>
          <Button type="button" variant="secondary" onClick={reset} disabled={pending}>
            Reset to original design
          </Button>
        </div>
      </div>

      <div className="space-y-3 lg:sticky lg:top-24 lg:self-start">
        <div>
          <h2 className="font-display text-lg font-bold text-navy">Live preview</h2>
          <p className="mt-1 text-sm text-ink-muted">A snapshot of the draft look. Publish when you’re happy with it.</p>
        </div>
        <div
          style={vars}
          className={`${fontClasses[look.bodyFont]} ${fontClasses[look.displayFont]} overflow-hidden rounded-3xl border border-line bg-paper font-sans text-ink shadow-xl shadow-navy/10`}
        >
          <div className="flex min-h-16 items-center gap-2 border-b border-line bg-white px-4 py-3 sm:gap-3 sm:px-5">
            {look.logoImageId ? (
              <img src={`/api/images/${look.logoImageId}`} alt="" className="size-10 rounded-xl object-contain" />
            ) : (
              <BrandMark className="size-10" />
            )}
            <span className="min-w-0 truncate font-display text-sm font-extrabold text-navy sm:text-base">{businessName}</span>
            <div className="ml-auto hidden items-center gap-3 text-xs font-semibold text-ink-muted sm:flex">
              <span>Services</span>
              <span>Shipping</span>
              <span>Contact</span>
            </div>
            <span aria-hidden="true" className="ml-auto rounded-lg bg-signal-dark px-3 py-2 text-xs font-bold text-white sm:ml-3">Book now</span>
          </div>
          <div className="grid items-center gap-5 bg-navy-dark px-5 py-6 text-white sm:grid-cols-[1.05fr_0.95fr] sm:gap-4 sm:px-6 sm:py-7">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-signal-light">Bronx, NY <span aria-hidden="true">·</span> Here for your next step</p>
              <h3 className="mt-3 font-display text-2xl font-extrabold leading-tight tracking-tight text-balance sm:text-[1.75rem]">{headline}</h3>
              <p className="mt-3 text-sm leading-relaxed text-on-navy">{tagline}</p>
              <div className="mt-5 flex flex-wrap gap-2">
                <span aria-hidden="true" className="rounded-lg bg-signal-dark px-3 py-2 text-xs font-bold text-white">File Taxes</span>
                <span aria-hidden="true" className="rounded-lg border border-white/35 px-3 py-2 text-xs font-bold text-white">Explore services</span>
              </div>
            </div>
            <div
              className={`overflow-hidden rounded-2xl border border-white/15 bg-navy-mid shadow-lg ${look.headerImageId ? "mx-auto" : ""}`}
              style={look.headerImageId ? { maxWidth: headerFrame.maxWidth } : undefined}
            >
              {look.headerImageId ? (
                <CroppedPicture id={look.headerImageId} alt="" width={headerImage?.width} height={headerImage?.height} className="rounded-none" />
              ) : (
                <CounterScene className="block h-auto w-full" />
              )}
            </div>
          </div>
          <div className="border-t border-line bg-white px-5 py-4 sm:px-6">
            <p className="font-display text-sm font-bold text-navy">Homepage sections</p>
            {shownSections.length === 0 ? (
              <p className="mt-2 text-sm text-ink-muted">Only the required sections will show.</p>
            ) : (
              <ul className="mt-3 flex flex-wrap gap-2">
                {shownSections.map((key) => (
                  <li key={key} className="rounded-full bg-mist px-3 py-1.5 text-xs font-semibold text-ink-muted">{SECTION_LABELS[key]}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A picture in the home page's frame: its own ratio up to the height cap, or the 4:3 fallback. */
function CroppedPicture({ id, alt, width, height, className = "" }: { id: string; alt: string; width?: number | null; height?: number | null; className?: string }) {
  return (
    <img
      src={`/api/images/${id}`}
      alt={alt}
      loading="lazy"
      style={{ aspectRatio: headerImageFrame(width, height).aspectRatio }}
      className={`w-full rounded-lg bg-mist object-cover ${className}`}
    />
  );
}

function CharCount({ value, max }: { value: string; max: number }) {
  return (
    <p className="text-xs text-ink-muted">
      {value.length} of {max} characters
    </p>
  );
}

/** One homepage video: uploads straight to private storage, is checked by the server, and is shown on the home page once published. */
function VideoPicker({ value, onChange, error }: { value: string | null; onChange: (key: string | null) => void; error?: string }): ReactNode {
  const [uploading, setUploading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [message, setMessage] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setPercent(0);
    setMessage(null);
    const outcome = await uploadSiteVideo(file, setPercent);
    setUploading(false);
    if ("error" in outcome) return setMessage(outcome.error);
    onChange(outcome.key);
    setMessage("Video uploaded. Save the draft, then publish to show it on the home page.");
  }

  return (
    <fieldset className="space-y-3">
      <legend className="font-display text-lg font-bold text-navy">Home page video</legend>
      <p className="text-sm text-ink-muted">Shown on the home page under the header. MP4 or WebM, up to 50 MB. A short, small file loads fastest.</p>
      {error && <p className="text-sm font-semibold text-signal-deep">{error}</p>}
      {value ? (
        <p className="text-sm font-semibold text-navy">A video is chosen. It appears on the home page after you publish.</p>
      ) : (
        <p className="text-sm text-ink-muted">No video is chosen.</p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="cursor-pointer">
          <span className="sr-only">Choose a video file</span>
          <input
            type="file"
            accept={SITE_VIDEO_ACCEPT}
            disabled={uploading}
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = "";
            }}
            className="block text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-navy file:px-4 file:py-2 file:font-bold file:text-white"
          />
        </label>
        {value && (
          <Button type="button" variant="secondary" onClick={() => onChange(null)} disabled={uploading}>
            Remove video
          </Button>
        )}
      </div>
      {uploading && <p className="text-sm text-ink-muted" role="status">Uploading… {percent}%</p>}
      {message && !uploading && <p className="text-sm text-ink-muted" role="status">{message}</p>}
    </fieldset>
  );
}

function ImagePicker({
  name,
  legend,
  hint,
  value,
  images,
  onChange,
  error,
  pictureAspect,
}: {
  name: string;
  legend: string;
  hint: string;
  value: string | null;
  images: ImageOption[];
  onChange: (id: string | null) => void;
  error?: string;
  /** The header picker's 4:3 thumbnail shape; the live preview uses the picture's recorded size instead. */
  pictureAspect?: string;
}): ReactNode {
  const option = "flex cursor-pointer flex-col gap-2 rounded-xl border p-2 focus-within:outline-3 focus-within:outline-signal";
  const crop = pictureAspect ? { aspectRatio: pictureAspect } : undefined;
  return (
    <fieldset className="space-y-3">
      <legend className="font-display text-lg font-bold text-navy">{legend}</legend>
      <p className="text-sm text-ink-muted">{hint}</p>
      {error && <p className="text-sm font-semibold text-signal-deep">{error}</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className={`${option} ${value === null ? "border-navy bg-navy-50" : "border-line"}`}>
          <input type="radio" name={name} checked={value === null} onChange={() => onChange(null)} className="sr-only" />
          <span className={`grid place-items-center rounded-lg bg-mist text-sm text-ink-muted ${pictureAspect ? "" : "h-20"}`} style={crop}>Default</span>
          <span className="text-xs font-semibold">No picture</span>
        </label>
        {images.map((image) => (
          <label key={image.id} className={`${option} ${value === image.id ? "border-navy bg-navy-50" : "border-line"}`}>
            <input type="radio" name={name} value={image.id} checked={value === image.id} onChange={() => onChange(image.id)} className="sr-only" />
            {pictureAspect ? (
              <CroppedPicture id={image.id} alt={image.altText} />
            ) : (
              <img src={`/api/images/${image.id}`} alt={image.altText} loading="lazy" className="h-20 w-full rounded-lg bg-mist object-contain" />
            )}
            <span className="truncate text-xs font-semibold">{image.title}</span>
          </label>
        ))}
      </div>
      {images.length === 0 && (
        <p className="text-sm text-ink-muted">
          No approved pictures yet. Upload and approve them in the{" "}
          <a href="/admin/images" className="font-semibold text-navy underline underline-offset-2">
            Image library
          </a>
          , then come back here.
        </p>
      )}
    </fieldset>
  );
}
