export type AssetType = "image" | "video" | "audio" | "stream" | "document";

export type AssetStatus = "permitted" | "blocked" | "warning";

export type MediaAsset = {
  id: string;
  url: string;
  sourcePage: string;
  type: AssetType;
  label: string;
  mimeType?: string;
  size?: number;
  width?: number;
  height?: number;
  extension?: string;
  status: AssetStatus;
  reason?: string;
  discoveredBy: string[];
  previewable: boolean;
};

export type BlockedItem = {
  url: string;
  reason: string;
  discoveredBy: string;
};

export type DesignTokenItem = {
  name: string;
  value: string;
  count?: number;
  source?: string;
  description?: string;
};

export type PageDesignProfile = {
  sourceUrl: string;
  colors: DesignTokenItem[];
  typography: DesignTokenItem[];
  spacing: DesignTokenItem[];
  grid: DesignTokenItem[];
  breakpoints: DesignTokenItem[];
  shadows: DesignTokenItem[];
};

export type ScanResult = {
  assets: MediaAsset[];
  blocked: BlockedItem[];
  warnings: string[];
  scannedUrl: string;
  design: PageDesignProfile;
};

export const PROTECTED_CONTENT_MESSAGE =
  "This media appears to be protected or restricted. For legal and security reasons, this app cannot download it. Please use the official download option or upload the media you own directly.";
