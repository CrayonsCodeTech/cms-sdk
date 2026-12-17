export interface NavGrandChild {
  title: string;
  url: string;
  description?: string | null;
}

export interface NavChild {
  title: string;
  url: string;
  description?: string | null;
  children?: NavGrandChild[];
}

/** The promo card in a top-level link's dropdown. */
export interface NavFeature {
  image?: { image_url: string; image_alt?: string | null } | null;
  label?: string | null;
  title: string;
  /** Plain text; may contain line breaks. */
  description?: string | null;
  cta?: Cta | null;
}

export interface NavLink {
  title: string;
  url: string;
  children?: NavChild[];
  /** Buttons shown in the link's dropdown. */
  ctas?: Cta[];
  feature?: NavFeature | null;
}

export interface Cta {
  title: string;
  title_url: string;
}

export interface Header {
  id: string;
  site_id: string;
  nav_links: NavLink[];
  ctas: Cta[];
  extra: Record<string, unknown>;
}
