import type { SiteTemplate } from "../constants/siteTemplates";

export interface Branding {
  logo_primary?: string;
  logo_dark?: string;
  logo_secondary?: string;
  favicon?: string;
}

export interface SocialLink {
  site_name: string;
  link: string;
}

export interface LocationConfig {
  location?: string[];
  google_maps_url?: string;
  embed_map_url?: string;
}

export interface WorkingHours {
  start_time: string;
  end_time: string;
  active_days: (
    | "monday"
    | "tuesday"
    | "wednesday"
    | "thursday"
    | "friday"
    | "saturday"
    | "sunday"
  )[];
}

export interface ContactConfig {
  phone_number: string[];
  email: string[];
  socials: SocialLink[];
  location?: LocationConfig;
  working_hours?: WorkingHours | null;
}

export interface SiteConfig {
  id: string;
  site_id: string;
  site_name: string;
  site_description: string | null;
  site_template: SiteTemplate;
  logo: Branding;
  contact: ContactConfig;
  /**
   * The site's domain, as its origin (e.g. "https://example.com"): use it for
   * canonical URLs, sitemaps and share links. Comes from the site record,
   * which only a superuser can change; it is not part of the editable config.
   */
  domain: string;
}
