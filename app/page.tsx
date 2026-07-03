"use client";

import { useEffect, useMemo, useState, type ComponentType, type CSSProperties } from "react";
import {
  Activity,
  AlertTriangle,
  Archive,
  Check,
  Clipboard,
  Download,
  Eraser,
  Eye,
  FileArchive,
  FileText,
  Filter,
  Grid3X3,
  ImageIcon,
  Layers,
  Link2,
  Loader2,
  LockKeyhole,
  Monitor,
  Music,
  Palette,
  Radio,
  Ruler,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Type,
  Video,
  Zap
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AssetType, MediaAsset, PROTECTED_CONTENT_MESSAGE, ScanResult } from "@/lib/types";
import { normalizeUrlInput } from "@/lib/url";

const FILTERS: Array<AssetType | "all"> = ["all", "image", "video", "audio", "stream", "document"];

type FoundationSection = "media" | "colors" | "typography" | "spacing" | "grid" | "breakpoints" | "shadows";

const TYPE_LABELS: Record<AssetType | "all", string> = {
  all: "All assets",
  image: "Images",
  video: "Videos",
  audio: "Audio",
  stream: "Streams",
  document: "Documents"
};

const TYPE_ICONS: Record<AssetType, ComponentType<{ size?: number; className?: string }>> = {
  image: ImageIcon,
  video: Video,
  audio: Music,
  stream: Radio,
  document: FileText
};

const FOUNDATION_NAV: Array<{
  id: FoundationSection;
  label: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: "media", label: "Media assets", icon: FileArchive },
  { id: "colors", label: "Colors", icon: Palette },
  { id: "typography", label: "Typography", icon: Type },
  { id: "spacing", label: "Spacing", icon: Ruler },
  { id: "grid", label: "Grid", icon: Grid3X3 },
  { id: "breakpoints", label: "Page breaks", icon: Monitor },
  { id: "shadows", label: "Shadows", icon: Layers }
];

export default function Home() {
  const [url, setUrl] = useState("");
  const [permissionConfirmed, setPermissionConfirmed] = useState(true);
  const [useBrowser, setUseBrowser] = useState(true);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [clientReady, setClientReady] = useState(false);
  const [activeSection, setActiveSection] = useState<FoundationSection>("media");
  const [filter, setFilter] = useState<AssetType | "all">("all");
  const [selectedImage, setSelectedImage] = useState<MediaAsset | null>(null);
  const [copiedAsset, setCopiedAsset] = useState("");
  const [exportingAsset, setExportingAsset] = useState("");
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");

  const filteredAssets = useMemo(() => {
    const assets = scan?.assets ?? [];
    return filter === "all" ? assets : assets.filter((asset) => asset.type === filter);
  }, [scan, filter]);

  const assetCounts = useMemo(() => {
    const counts: Record<AssetType | "all", number> = {
      all: scan?.assets.length ?? 0,
      image: 0,
      video: 0,
      audio: 0,
      stream: 0,
      document: 0
    };
    for (const asset of scan?.assets ?? []) counts[asset.type] += 1;
    return counts;
  }, [scan]);

  const permittedAssets = useMemo(
    () => (scan?.assets ?? []).filter((asset) => asset.status === "permitted" && asset.type !== "stream"),
    [scan]
  );

  const selectedAssets = useMemo(
    () => permittedAssets.filter((asset) => selected.has(asset.id)),
    [permittedAssets, selected]
  );

  const blockedCount = scan?.blocked.length ?? 0;
  const warningCount = scan?.warnings.length ?? 0;

  const statusMessage = useMemo(() => {
    if (!clientReady) return "Loading interface";
    if (loading) return useBrowser ? "Scanning page, stylesheets, metadata, and public browser-loaded assets" : "Scanning HTML, CSS, and embedded metadata";
    if (downloading) return "Packaging permitted assets into a ZIP";
    if (exportingAsset) return "Exporting image";
    if (error) return error;
    if (scan) return `${scan.assets.length} discovered from ${scan.scannedUrl}`;
    return "Ready to scan public, permitted media";
  }, [clientReady, downloading, error, exportingAsset, loading, scan, useBrowser]);

  useEffect(() => {
    setClientReady(true);
  }, []);

  async function scanUrl() {
    setError("");
    setScan(null);
    setSelected(new Set());
    setLoading(true);
    const normalizedUrl = normalizeUrlInput(url);
    setUrl(normalizedUrl);

    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: normalizedUrl, permissionConfirmed, useBrowser })
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Scan failed.");
      setScan(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed.");
    } finally {
      setLoading(false);
    }
  }

  async function downloadAssets(assets: MediaAsset[]) {
    setError("");
    setDownloading(true);

    try {
      const response = await fetch("/api/download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assets, permissionConfirmed })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error ?? "Download failed.");
      }

      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "permitted-media-assets.zip";
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setDownloading(false);
    }
  }

  function toggleAsset(asset: MediaAsset) {
    if (asset.status !== "permitted" || asset.type === "stream") return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(asset.id)) next.delete(asset.id);
      else next.add(asset.id);
      return next;
    });
  }

  async function copyAssetUrl(asset: MediaAsset) {
    try {
      await navigator.clipboard.writeText(asset.url);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = asset.url;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    setCopiedAsset(asset.id);
    window.setTimeout(() => setCopiedAsset(""), 1400);
  }

  async function copySelectedUrls() {
    const urls = selectedAssets.map((asset) => asset.url);
    if (!urls.length) return;
    try {
      await navigator.clipboard.writeText(urls.join("\n"));
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = urls.join("\n");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
  }

  function selectAllPermitted() {
    setSelected(new Set(permittedAssets.map((asset) => asset.id)));
  }

  async function exportImage(asset: MediaAsset) {
    setError("");
    setExportingAsset(asset.id);

    try {
      const response = await fetch("/api/export-image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asset, permissionConfirmed })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error ?? "Image export failed.");
      }

      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = downloadNameFromResponse(response) ?? asset.label;
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Image export failed.");
    } finally {
      setExportingAsset("");
    }
  }

  function clearScan() {
    setScan(null);
    setSelected(new Set());
    setError("");
    setCopiedAsset("");
    setExportingAsset("");
  }

  return (
    <main className="product-shell">
      <aside className="command-panel" aria-labelledby="page-title">
        <form
          className="scan-form scan-card"
          onSubmit={(event) => {
            event.preventDefault();
            if (url && permissionConfirmed && !loading) void scanUrl();
          }}
        >
          <label className="url-field">
            <span>Source URL</span>
            <div className="input-wrap">
              <Link2 size={18} aria-hidden />
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/media-page"
                inputMode="url"
                autoComplete="url"
                disabled={!clientReady || loading}
              />
            </div>
          </label>

          <label className="check-row permission-row">
            <input
              type="checkbox"
              checked={permissionConfirmed}
              onChange={(event) => setPermissionConfirmed(event.target.checked)}
              disabled={!clientReady || loading}
            />
            <span>I own this media, have permission to download it, or it is publicly licensed for download.</span>
          </label>

          <label className="check-row">
            <input type="checkbox" checked={useBrowser} onChange={(event) => setUseBrowser(event.target.checked)} disabled={!clientReady || loading} />
            <span>Use safe browser discovery for JavaScript-loaded assets.</span>
          </label>

          <div className="action-stack">
            <Button className="primary-action" type="submit" disabled={!clientReady || loading || !url || !permissionConfirmed}>
              {loading ? <Loader2 className="spin" size={18} /> : <Search size={18} />}
              {!clientReady ? "Loading" : loading ? "Scanning" : "Scan source"}
            </Button>
            <Button className="quiet-action" type="button" variant="secondary" onClick={clearScan} disabled={loading && !scan}>
              <Eraser size={18} />
              Clear workspace
            </Button>
          </div>
        </form>

        <div className="brand-mark" aria-hidden>
          <Sparkles size={18} />
        </div>

        <div className="hero-copy">
          <div className="eyebrow-row">
            <ShieldCheck size={16} />
            Permission-first collector
          </div>
          <h1 id="page-title">Asset Graber</h1>
          <p>Find public images, audio, video files, documents, and unencrypted manifests that you are allowed to download.</p>
        </div>

        <nav className="section-menu" aria-label="Asset Graber sections">
          {FOUNDATION_NAV.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={activeSection === item.id ? "active" : ""}
                type="button"
                onClick={() => setActiveSection(item.id)}
                aria-current={activeSection === item.id ? "page" : undefined}
              >
                <Icon size={17} />
                {item.label}
              </button>
            );
          })}
        </nav>

        {error ? (
          <Alert variant="destructive" className="inline-alert">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Scan issue</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="safety-panel" aria-label="Protection policy">
          <div>
            <LockKeyhole size={18} />
            <h2>Protection rules</h2>
          </div>
          <p>Restricted, private, paid, encrypted, signed, or login-only media stays blocked. Official source downloads are the right path for protected content.</p>
        </div>
      </aside>

      {activeSection === "media" ? (
      <section className="workspace" aria-label="Media asset workspace">
        <header className="workspace-header">
          <div>
            <div className="eyebrow-row muted">
              <Activity size={16} />
              Live review workspace
            </div>
            <h2>Discovered media</h2>
          </div>
          <div className="workspace-actions">
            <Button variant="secondary" onClick={selectAllPermitted} disabled={!permittedAssets.length}>
              <Check size={18} />
              Select all
            </Button>
            <Button variant="secondary" onClick={() => setSelected(new Set())} disabled={!selected.size}>
              <Eraser size={18} />
              Select none
            </Button>
            <Button variant="secondary" onClick={copySelectedUrls} disabled={!selectedAssets.length}>
              <Clipboard size={18} />
              Copy URLs
            </Button>
            <Button variant="secondary" onClick={() => downloadAssets(selectedAssets)} disabled={!selectedAssets.length || downloading}>
              {downloading ? <Loader2 className="spin" size={18} /> : <Download size={18} />}
              Download selected
            </Button>
            <Button className="primary-action" onClick={() => downloadAssets(permittedAssets)} disabled={!permittedAssets.length || downloading}>
              <Archive size={18} />
              Download all
            </Button>
          </div>
        </header>

        <section className="metric-strip" aria-label="Scan summary">
          <MetricTile icon={FileArchive} label="Total assets" value={assetCounts.all} />
          <MetricTile icon={Check} label="Permitted" value={permittedAssets.length} tone="success" />
          <MetricTile icon={Archive} label="Selected" value={selectedAssets.length} />
          <MetricTile icon={ShieldAlert} label="Blocked" value={blockedCount + warningCount} tone={blockedCount || warningCount ? "warning" : undefined} />
        </section>

        <section className="review-surface">
          <div className="review-toolbar">
            <div className="filter-label">
              <Filter size={16} />
              Asset type
            </div>
            <ToggleGroup
              className="filter-group"
              type="single"
              value={filter}
              onValueChange={(value) => {
                if (value) setFilter(value as AssetType | "all");
              }}
              aria-label="Filter by asset type"
            >
              {FILTERS.map((type) => (
                <ToggleGroupItem className="filter-chip" key={type} value={type} aria-label={TYPE_LABELS[type]}>
                  {TYPE_LABELS[type]}
                  <span>{assetCounts[type]}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {scan?.warnings.length ? (
            <Alert variant="destructive" className="inline-alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Warnings</AlertTitle>
              <AlertDescription>{scan.warnings.join(" ")}</AlertDescription>
            </Alert>
          ) : null}

          {scan?.blocked.length ? (
            <Alert className="inline-alert protection-alert">
              <ShieldAlert className="h-4 w-4" />
              <AlertTitle>Blocked or protected content detected</AlertTitle>
              <AlertDescription>{PROTECTED_CONTENT_MESSAGE}</AlertDescription>
            </Alert>
          ) : null}

          {loading ? <SkeletonGrid /> : null}

          {!loading && !scan ? (
            <div className="empty-state">
              <Zap size={36} />
              <h3>No scan yet</h3>
              <p>Paste a permitted public URL, confirm rights, and start a scan to build an asset tray.</p>
            </div>
          ) : null}

          {!loading && scan && !filteredAssets.length ? (
            <div className="empty-state">
              <FileText size={36} />
              <h3>No matching assets</h3>
              <p>Try another asset type or scan a source page with public media larger than the active image threshold.</p>
            </div>
          ) : null}

          <div className="asset-grid">
            {filteredAssets.map((asset) => (
              <AssetCard
                key={asset.id}
                asset={asset}
                selected={selected.has(asset.id)}
                onToggle={() => toggleAsset(asset)}
                onPreview={() => setSelectedImage(asset.type === "image" ? asset : null)}
                onCopy={() => copyAssetUrl(asset)}
                onExport={() => exportImage(asset)}
                copied={copiedAsset === asset.id}
                exporting={exportingAsset === asset.id}
              />
            ))}
          </div>
        </section>
      </section>
      ) : (
        <DesignSystemWorkspace activeSection={activeSection} profile={scan?.design} />
      )}

      <ImagePreviewDialog
        asset={selectedImage}
        copied={selectedImage ? copiedAsset === selectedImage.id : false}
        exporting={selectedImage ? exportingAsset === selectedImage.id : false}
        onClose={() => setSelectedImage(null)}
        onCopy={() => selectedImage && copyAssetUrl(selectedImage)}
        onExport={() => selectedImage && exportImage(selectedImage)}
      />

      <StatusBar
        message={statusMessage}
        loading={loading || downloading || Boolean(exportingAsset)}
        hasError={Boolean(error)}
        assetCount={assetCounts.all}
        selectedCount={selectedAssets.length}
        permittedCount={permittedAssets.length}
        blockedCount={blockedCount}
        filterLabel={TYPE_LABELS[filter]}
      />
    </main>
  );
}

function DesignSystemWorkspace({ activeSection, profile }: { activeSection: Exclude<FoundationSection, "media">; profile?: ScanResult["design"] }) {
  const title = FOUNDATION_NAV.find((item) => item.id === activeSection)?.label ?? "Design system";

  return (
    <section className="workspace foundation-workspace" aria-label={`${title} design system section`}>
      <header className="workspace-header">
        <div>
          <div className="eyebrow-row muted">
            <Sparkles size={16} />
            Design foundations
          </div>
          <h2>{title}</h2>
        </div>
        {profile ? <FigmaExportActions profile={profile} /> : null}
      </header>

      {!profile ? <EmptyDesignState section={title} /> : null}
      {profile && activeSection === "colors" ? <ColorFoundation tokens={profile.colors} sourceUrl={profile.sourceUrl} /> : null}
      {profile && activeSection === "typography" ? <TypographyFoundation tokens={profile.typography} sourceUrl={profile.sourceUrl} /> : null}
      {profile && activeSection === "spacing" ? <SpacingFoundation tokens={profile.spacing} sourceUrl={profile.sourceUrl} /> : null}
      {profile && activeSection === "grid" ? <GridFoundation tokens={profile.grid} sourceUrl={profile.sourceUrl} /> : null}
      {profile && activeSection === "breakpoints" ? <BreakpointFoundation tokens={profile.breakpoints} sourceUrl={profile.sourceUrl} /> : null}
      {profile && activeSection === "shadows" ? <ShadowFoundation tokens={profile.shadows} sourceUrl={profile.sourceUrl} /> : null}
    </section>
  );
}

function FigmaExportActions({ profile }: { profile: ScanResult["design"] }) {
  const [copied, setCopied] = useState(false);

  async function copyFigmaJson() {
    await copyText(JSON.stringify(buildFigmaTokens(profile), null, 2));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  function exportFigmaJson() {
    downloadJson(buildFigmaTokens(profile), "figma-design-tokens.json");
  }

  return (
    <div className="workspace-actions">
      <Button variant="secondary" onClick={copyFigmaJson}>
        {copied ? <Check size={18} /> : <Clipboard size={18} />}
        Copy Figma JSON
      </Button>
      <Button className="primary-action" onClick={exportFigmaJson}>
        <Download size={18} />
        Export Figma JSON
      </Button>
    </div>
  );
}

function EmptyDesignState({ section }: { section: string }) {
  return (
    <div className="empty-state">
      <Search size={36} />
      <h3>No scanned page yet</h3>
      <p>Scan a permitted public URL first, then {section.toLowerCase()} will show values found in that page&apos;s HTML and CSS.</p>
    </div>
  );
}

function SourceNote({ sourceUrl }: { sourceUrl: string }) {
  return (
    <div className="source-note">
      <Link2 size={16} />
      <span>{sourceUrl}</span>
    </div>
  );
}

function NoFoundations({ label }: { label: string }) {
  return (
    <div className="empty-state compact-empty">
      <FileText size={32} />
      <h3>No {label} found</h3>
      <p>The scanned page did not expose clear {label} values in public HTML or CSS.</p>
    </div>
  );
}

function ColorFoundation({ tokens, sourceUrl }: { tokens: ScanResult["design"]["colors"]; sourceUrl: string }) {
  if (!tokens.length) return <NoFoundations label="colors" />;

  return (
    <>
      <SourceNote sourceUrl={sourceUrl} />
      <section className="foundation-grid color-grid" aria-label="Scanned page color preview">
        {tokens.map((token) => (
          <article className="foundation-card color-token" key={`${token.name}-${token.value}`}>
            <div className="color-swatch" style={{ backgroundColor: token.value }} />
            <div>
              <h3>{token.name}</h3>
              <p>{token.value}{token.count ? ` · ${token.count} uses` : ""}</p>
            </div>
          </article>
        ))}
      </section>
    </>
  );
}

function TypographyFoundation({ tokens, sourceUrl }: { tokens: ScanResult["design"]["typography"]; sourceUrl: string }) {
  if (!tokens.length) return <NoFoundations label="typography" />;

  return (
    <>
      <SourceNote sourceUrl={sourceUrl} />
      <section className="foundation-stack" aria-label="Scanned page typography preview">
        {tokens.map((token) => (
          <article className="foundation-card type-token" key={`${token.name}-${token.value}`}>
            <div>
              <h3>{token.name}</h3>
              <p>{token.value}{token.count ? ` · ${token.count} uses` : ""}</p>
            </div>
            <strong style={typographyPreviewStyle(token.name, token.value)}>Asset Graber typography sample</strong>
          </article>
        ))}
      </section>
    </>
  );
}

function SpacingFoundation({ tokens, sourceUrl }: { tokens: ScanResult["design"]["spacing"]; sourceUrl: string }) {
  if (!tokens.length) return <NoFoundations label="spacing" />;

  return (
    <>
      <SourceNote sourceUrl={sourceUrl} />
      <section className="foundation-grid" aria-label="Scanned page spacing preview">
        {tokens.map((token) => (
          <article className="foundation-card spacing-token" key={`${token.name}-${token.value}`}>
            <div className="spacing-preview" style={{ width: token.value }} />
            <h3>{token.name}</h3>
            <p>{token.value}{token.count ? ` · ${token.count} uses` : ""}</p>
          </article>
        ))}
      </section>
    </>
  );
}

function GridFoundation({ tokens, sourceUrl }: { tokens: ScanResult["design"]["grid"]; sourceUrl: string }) {
  if (!tokens.length) return <NoFoundations label="grid or layout" />;

  return (
    <>
      <SourceNote sourceUrl={sourceUrl} />
      <section className="foundation-stack" aria-label="Scanned page grid preview">
        <div className="grid-preview" aria-hidden>
          {Array.from({ length: 12 }).map((_, index) => (
            <span key={index} />
          ))}
        </div>
        <div className="foundation-grid">
          {tokens.map((token) => (
            <article className="foundation-card compact-foundation" key={`${token.name}-${token.value}`}>
              <h3>{token.name}</h3>
              <p>{token.value}{token.count ? ` · ${token.count} uses` : ""}</p>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}

function BreakpointFoundation({ tokens, sourceUrl }: { tokens: ScanResult["design"]["breakpoints"]; sourceUrl: string }) {
  if (!tokens.length) return <NoFoundations label="page breaks" />;

  return (
    <>
      <SourceNote sourceUrl={sourceUrl} />
      <section className="foundation-stack" aria-label="Scanned page break and breakpoint preview">
        {tokens.map((token) => (
          <article className="foundation-card breakpoint-token" key={`${token.name}-${token.value}`}>
            <div>
              <h3>{token.name}</h3>
              <p>{token.description ?? "Media query found in the scanned page CSS."}</p>
            </div>
            <strong>{token.value}</strong>
          </article>
        ))}
      </section>
    </>
  );
}

function ShadowFoundation({ tokens, sourceUrl }: { tokens: ScanResult["design"]["shadows"]; sourceUrl: string }) {
  if (!tokens.length) return <NoFoundations label="shadows" />;

  return (
    <>
      <SourceNote sourceUrl={sourceUrl} />
      <section className="foundation-grid" aria-label="Scanned page shadow preview">
        {tokens.map((token) => (
          <article className="foundation-card shadow-token" key={`${token.name}-${token.value}`} style={{ boxShadow: token.value }}>
            <h3>{token.name}</h3>
            <p>{token.value}{token.count ? ` · ${token.count} uses` : ""}</p>
          </article>
        ))}
      </section>
    </>
  );
}

function typographyPreviewStyle(name: string, value: string): CSSProperties {
  if (name.includes("fontFamily")) return { fontFamily: value };
  if (name.includes("fontSize") && /^[\d.]+(px|rem|em|vw|vh|%)$/i.test(value)) return { fontSize: value };
  if (name.includes("fontWeight")) return { fontWeight: value };
  if (name.includes("lineHeight")) return { lineHeight: value };
  return {};
}

function buildFigmaTokens(profile: ScanResult["design"]) {
  const colorTokens = Object.fromEntries(
    profile.colors.map((token, index) => [
      tokenKey(token.value, `color-${index + 1}`),
      {
        value: token.value,
        type: "color",
        description: tokenDescription(token)
      }
    ])
  );

  const typographyGroups = profile.typography.reduce(
    (groups, token, index) => {
      const key = tokenKey(token.value, `typography-${index + 1}`);
      const payload = {
        value: token.value,
        description: tokenDescription(token)
      };
      if (token.name.includes("fontFamily")) groups.fontFamilies[key] = { ...payload, type: "fontFamilies" };
      else if (token.name.includes("fontSize")) groups.fontSizes[key] = { ...payload, type: "fontSizes" };
      else if (token.name.includes("fontWeight")) groups.fontWeights[key] = { ...payload, type: "fontWeights" };
      else if (token.name.includes("lineHeight")) groups.lineHeights[key] = { ...payload, type: "lineHeights" };
      else groups.other[key] = { ...payload, type: "other" };
      return groups;
    },
    {
      fontFamilies: {} as Record<string, unknown>,
      fontSizes: {} as Record<string, unknown>,
      fontWeights: {} as Record<string, unknown>,
      lineHeights: {} as Record<string, unknown>,
      other: {} as Record<string, unknown>
    }
  );

  const spacingTokens = Object.fromEntries(
    profile.spacing.map((token, index) => [
      tokenKey(token.value, `spacing-${index + 1}`),
      {
        value: token.value,
        type: "spacing",
        description: tokenDescription(token)
      }
    ])
  );

  const gridTokens = Object.fromEntries(
    profile.grid.map((token, index) => [
      tokenKey(token.value, `grid-${index + 1}`),
      {
        value: token.value,
        type: "other",
        description: tokenDescription(token)
      }
    ])
  );

  return {
    "$schema": "https://tokens.studio/schemas/tokens.json",
    scannedSource: profile.sourceUrl,
    global: {
      color: colorTokens,
      fontFamilies: typographyGroups.fontFamilies,
      fontSizes: typographyGroups.fontSizes,
      fontWeights: typographyGroups.fontWeights,
      lineHeights: typographyGroups.lineHeights,
      spacing: spacingTokens,
      grid: gridTokens,
      typographyOther: typographyGroups.other
    }
  };
}

function tokenDescription(token: { name: string; count?: number; description?: string }) {
  const usage = token.count ? ` Found ${token.count} time${token.count === 1 ? "" : "s"} in scanned CSS.` : "";
  return `${token.name}.${usage}${token.description ? ` ${token.description}` : ""}`.trim();
}

function tokenKey(value: string, fallback: string) {
  const cleaned = value
    .toLowerCase()
    .replace(/#[0-9a-f]+/g, (match) => match.replace("#", "hex-"))
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
}

function downloadJson(value: unknown, fileName: string) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(href);
}

function MetricTile({
  icon: Icon,
  label,
  value,
  tone
}: {
  icon: ComponentType<{ size?: number; className?: string }>;
  label: string;
  value: number;
  tone?: "success" | "warning";
}) {
  return (
    <div className={`metric-tile ${tone ?? ""}`}>
      <div className="metric-icon">
        <Icon size={18} />
      </div>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
    </div>
  );
}

function StatusBar({
  message,
  loading,
  hasError,
  assetCount,
  selectedCount,
  permittedCount,
  blockedCount,
  filterLabel
}: {
  message: string;
  loading: boolean;
  hasError: boolean;
  assetCount: number;
  selectedCount: number;
  permittedCount: number;
  blockedCount: number;
  filterLabel: string;
}) {
  return (
    <footer className={`status-bar ${hasError ? "error" : ""}`} role="status" aria-live="polite">
      <div className="status-message">
        {loading ? <Loader2 className="spin" size={16} /> : hasError ? <AlertTriangle size={16} /> : <Check size={16} />}
        <span>{message}</span>
      </div>
      <div className="status-metrics" aria-label="Asset status summary">
        <span>{assetCount} assets</span>
        <span>{selectedCount} selected</span>
        <span>{permittedCount} permitted</span>
        <span>{blockedCount} blocked</span>
        <span>{filterLabel}</span>
      </div>
    </footer>
  );
}

function AssetCard({
  asset,
  selected,
  copied,
  exporting,
  onToggle,
  onPreview,
  onCopy,
  onExport
}: {
  asset: MediaAsset;
  selected: boolean;
  copied: boolean;
  exporting: boolean;
  onToggle: () => void;
  onPreview: () => void;
  onCopy: () => void;
  onExport: () => void;
}) {
  const Icon = TYPE_ICONS[asset.type];
  const selectable = asset.status === "permitted" && asset.type !== "stream";
  const isImage = asset.type === "image";

  return (
    <article className={`asset-card ${selected ? "selected" : ""} ${isImage ? "clickable" : ""}`}>
      <button
        className="select-button"
        onClick={onToggle}
        disabled={!selectable}
        aria-pressed={selected}
        aria-label={selected ? "Remove from bulk export" : "Select for bulk export"}
      >
        {selected ? <Check size={18} /> : <Icon size={18} />}
      </button>

      <button className="preview-button" type="button" onClick={isImage ? onPreview : undefined} disabled={!isImage} aria-label={isImage ? `Preview ${asset.label}` : undefined}>
        <AssetPreview asset={asset} Icon={Icon} />
      </button>

      <div className="asset-body">
        <div className="asset-topline">
          <span className={`type-pill ${asset.status}`}>{TYPE_LABELS[asset.type]}</span>
          {asset.type === "stream" ? <span className="stream-warning">Manifest only</span> : null}
        </div>
        <h3 title={asset.label}>{asset.label}</h3>
        <p className="source" title={asset.url}>
          {asset.url}
        </p>
        <dl className="metadata-list">
          <div>
            <dt>Format</dt>
            <dd>{asset.mimeType ?? asset.extension ?? asset.type}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd>{formatBytes(asset.size)}</dd>
          </div>
          {asset.type === "image" ? (
            <div>
              <dt>Dimensions</dt>
              <dd>{formatDimensions(asset)}</dd>
            </div>
          ) : null}
          <div>
            <dt>Found by</dt>
            <dd>{asset.discoveredBy.join(", ")}</dd>
          </div>
        </dl>

        <div className="asset-actions">
          {isImage ? (
            <Button variant="secondary" className="compact-action" onClick={onPreview}>
              <Eye size={16} />
              Preview
            </Button>
          ) : null}
          <Button variant="secondary" className="icon-action" onClick={onCopy} aria-label="Copy asset URL">
            {copied ? <Check size={16} /> : <Clipboard size={16} />}
          </Button>
          {isImage ? (
            <Button className="compact-action primary-action" onClick={onExport} disabled={exporting || asset.status !== "permitted"}>
              {exporting ? <Loader2 className="spin" size={16} /> : <Download size={16} />}
              Export
            </Button>
          ) : null}
        </div>
        {asset.reason ? <p className="reason">{asset.reason}</p> : null}
      </div>
    </article>
  );
}

function AssetPreview({ asset, Icon }: { asset: MediaAsset; Icon: ComponentType<{ size?: number; className?: string }> }) {
  if (asset.type === "image") return <img src={asset.url} alt="" loading="lazy" />;
  if (asset.type === "video") return <video src={asset.url} muted controls preload="metadata" />;
  if (asset.type === "audio") return <audio src={asset.url} controls preload="metadata" />;
  return (
    <div className="preview-fallback">
      <Icon size={42} />
      <span>{TYPE_LABELS[asset.type]}</span>
    </div>
  );
}

function ImagePreviewDialog({
  asset,
  copied,
  exporting,
  onClose,
  onCopy,
  onExport
}: {
  asset: MediaAsset | null;
  copied: boolean;
  exporting: boolean;
  onClose: () => void;
  onCopy: () => void;
  onExport: () => void;
}) {
  return (
    <Dialog
      open={Boolean(asset)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {asset ? (
        <DialogContent className="asset-dialog">
          <DialogHeader>
            <DialogTitle>{asset.label}</DialogTitle>
          </DialogHeader>
          <div className="modal-image-wrap">
            <img src={asset.url} alt={asset.label} />
          </div>
          <dl className="modal-metadata">
            <div>
              <dt>File name</dt>
              <dd>{asset.label}</dd>
            </div>
            <div>
              <dt>Format</dt>
              <dd>{asset.mimeType ?? asset.extension ?? "Unknown"}</dd>
            </div>
            <div>
              <dt>Size</dt>
              <dd>{formatBytes(asset.size)}</dd>
            </div>
            <div>
              <dt>Dimensions</dt>
              <dd>{formatDimensions(asset)}</dd>
            </div>
            <div className="metadata-source">
              <dt>Source</dt>
              <dd>{asset.url}</dd>
            </div>
          </dl>
          <div className="modal-actions">
            <Button variant="secondary" onClick={onCopy}>
              {copied ? <Check size={18} /> : <Clipboard size={18} />}
              Copy URL
            </Button>
            <Button className="primary-action" onClick={onExport} disabled={exporting || asset.status !== "permitted"}>
              {exporting ? <Loader2 className="spin" size={18} /> : <Download size={18} />}
              Export Image
            </Button>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function SkeletonGrid() {
  return (
    <div className="asset-grid" aria-hidden>
      {Array.from({ length: 6 }).map((_, index) => (
        <div className="asset-card skeleton" key={index}>
          <div className="preview-button" />
          <div className="line wide" />
          <div className="line" />
          <div className="line short" />
        </div>
      ))}
    </div>
  );
}

function formatBytes(bytes?: number) {
  if (!bytes) return "Unknown";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatDimensions(asset: MediaAsset) {
  if (!asset.width || !asset.height) return ">600 x >600 px";
  return `${asset.width} x ${asset.height}px`;
}

function downloadNameFromResponse(response: Response) {
  const disposition = response.headers.get("content-disposition");
  return disposition?.match(/filename="([^"]+)"/)?.[1];
}
