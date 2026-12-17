import type { Cta } from "./header";

export interface FooterNavChild {
  title: string;
  url: string;
}

export interface FooterNavGroupLink {
  title: string;
  url: string;
  children: FooterNavChild[];
}

export interface FooterNavGroup {
  name: string;
  links: FooterNavGroupLink[];
}

export interface Footer {
  id: string;
  site_id: string;
  nav_groups: FooterNavGroup[];
  /** Plain text; may contain line breaks. */
  tagline?: string | null;
  ctas?: Cta[];
  /** The name only, without the "©" or the year. */
  copyright_text?: string | null;
  /** Plain text, e.g. a registration number; may contain line breaks. */
  legal_text?: string | null;
  extra: Record<string, unknown>;
}
