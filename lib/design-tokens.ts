export const designTokens = {
  color: {
    background: {
      primary: "#F6F8FB",
      secondary: "#EEF3F7",
      inverse: "#172033"
    },
    surface: {
      card: "#FFFFFF",
      panel: "#FBFCFE",
      muted: "#EDF2F7",
      modal: "#FFFFFF"
    },
    text: {
      primary: "#172033",
      secondary: "#5D687B",
      inverse: "#FFFFFF",
      subtle: "#7A8495"
    },
    border: {
      default: "#D8E0EA",
      strong: "#B8C4D3",
      focus: "#0F766E"
    },
    accent: {
      primary: "#0F766E",
      secondary: "#7C3AED",
      hover: "#0B5E58",
      soft: "#DFF7F4"
    },
    status: {
      success: "#15803D",
      warning: "#9A5B00",
      error: "#B42318",
      disabled: "#A6B0BF"
    },
    overlay: {
      backdrop: "rgba(23, 32, 51, 0.48)",
      scrim: "rgba(23, 32, 51, 0.12)"
    }
  },
  font: {
    family: {
      primary: "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif",
      mono: "\"SFMono-Regular\", Consolas, \"Liberation Mono\", monospace"
    },
    size: {
      heading: {
        xl: "32px",
        lg: "24px",
        md: "22px",
        sm: "18px"
      },
      body: {
        lg: "18px",
        md: "16px",
        sm: "14px"
      },
      caption: {
        md: "12px",
        sm: "11px"
      }
    },
    weight: {
      regular: 400,
      medium: 500,
      semibold: 700,
      bold: 800
    },
    lineHeight: {
      tight: "1.12",
      snug: "1.3",
      normal: "1.55",
      relaxed: "1.7"
    },
    letterSpacing: {
      default: "0",
      wide: "0"
    }
  },
  spacing: {
    "4": "4px",
    "8": "8px",
    "12": "12px",
    "16": "16px",
    "24": "24px",
    "32": "32px",
    "48": "48px",
    "64": "64px"
  },
  grid: {
    columns: {
      mobile: 4,
      tablet: 8,
      desktop: 12
    },
    gap: {
      sm: "12px",
      md: "24px",
      lg: "32px"
    },
    maxWidth: "1200px",
    containerPadding: {
      mobile: "16px",
      desktop: "24px"
    },
    sectionSpacing: {
      sm: "24px",
      md: "32px",
      lg: "48px"
    },
    cardSpacing: "12px"
  },
  breakpoint: {
    mobile: "520px",
    tablet: "900px",
    desktop: "1200px"
  },
  radius: {
    sm: "6px",
    md: "8px",
    lg: "12px",
    full: "999px"
  },
  shadow: {
    card: "0 18px 50px rgba(23, 32, 51, 0.08)",
    modal: "0 24px 80px rgba(23, 32, 51, 0.18)",
    hover: "0 18px 60px rgba(23, 32, 51, 0.14)",
    focus: "0 0 0 3px rgba(15, 118, 110, 0.18)"
  }
} as const;

export type DesignTokens = typeof designTokens;
export type TokenCategory = "Colors" | "Typography" | "Spacing" | "Grid" | "Radius" | "Shadows";

export type TokenRow = {
  path: string;
  value: string | number;
  category: TokenCategory;
};

export function flattenTokens(tokens: unknown = designTokens): TokenRow[] {
  const rows: TokenRow[] = [];

  function walk(value: unknown, path: string[]) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        walk(child, [...path, key]);
      }
      return;
    }

    rows.push({
      path: path.join("."),
      value: value as string | number,
      category: categoryForPath(path[0])
    });
  }

  walk(tokens, []);
  return rows;
}

function categoryForPath(root: string): TokenCategory {
  if (root === "color") return "Colors";
  if (root === "font") return "Typography";
  if (root === "spacing") return "Spacing";
  if (root === "grid" || root === "breakpoint") return "Grid";
  if (root === "radius") return "Radius";
  return "Shadows";
}
