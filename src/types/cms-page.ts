import type { PageType } from "../constants/pageTypes";

export interface CTA {
  type: string;
  text: string;
  path: string;
}

export interface Image {
  image_url: string;
  image_alt: string;
}

export interface HeroContent {
  section_heading: string;
  title: string;
  subtitle: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  description: string;
  cta: CTA[];
  video_url: string;
  image: {
    image_url?: string;
    image_alt?: string;
  };
  /** Extra images beside `image`, e.g. a cut-out person over a background. */
  images?: { image_url: string; image_alt?: string }[];
}

export interface CustomContent {
  tag: string | null;
  logo: string | null;
  section_title: string | null;
  card_title: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  card_content: string;
  card_content_bold?: boolean | null;
  cta?: CTA;
  image_src: string;
  image_src_two?: string | null;
  signature: string | null;
  reverse: boolean | null;
  image_style: string | null;
  small_image: boolean | null;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  subtitle?: string | null;
  external_link: boolean;
  stats?: Array<{
    value: string;
    label: string;
    prefix?: string | null;
    suffix?: string | null;
    icon?: string | null;
  }>;
}

export interface CTAContent {
  section_heading: string;
  title: string;
  subtitle?: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  description: string;
  cta: CTA[];
  image: Image[];
  footer_text?: string;
}

export interface TestimonialsSection {
  section_heading: string;
  title: string;
  subtitle: string;
  type: string;
}

export interface ServicesSection {
  section_heading: string;
  title: string;
  subtitle: string;
}

export interface GenericSection {
  section_heading: string | null;
  title: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  subtitle: string | null;
}

export interface BlogSection extends GenericSection {
  link?: string | null;
  is_external?: boolean | null;
}

export interface ClientsSection extends GenericSection {
  brand_group_id: string;
}

export interface FaqSection extends GenericSection {
  group_id: string;
}

export interface TeamSection extends GenericSection {
  team_category_id: string;
}

export interface GallerySection extends GenericSection {
  album_id: string;
}

export interface RichContentSection {
  section_heading: string;
  title: string;
  subtitle: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  content: string;
}

export interface AboutSection {
  section_heading: string;
  title: string;
  cta: CTA[];
}

export interface MultiValueItem {
  title: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  description: string;
  image: Image;
  cta?: Partial<CTA>;
  badge?: string | null;
  icon?: string | null;
}

export interface MultiValueSection {
  section_heading: string;
  title: string;
  subtitle?: string;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  description: string;
  image?: Image | null;
  values: MultiValueItem[];
}

export interface MarqueeItem {
  text?: string | null;
  image?: string | null;
  link?: string | null;
  is_external?: boolean | null;
}

export interface MarqueeSection {
  section_heading: string;
  title: string;
  subtitle?: string;
  items: MarqueeItem[];
}

export interface HistoryItem {
  year: string;
  title: string;
  badge?: string | null;
  /** HTML (rich text): sanitize before rendering (README "Rich Text / HTML Fields"); never inject raw. */
  description?: string | null;
  image?: string | null;
  link?: string | null;
  is_external?: boolean | null;
}

export interface HistorySection {
  section_heading: string;
  title: string;
  subtitle?: string;
  items: HistoryItem[];
}

export type ProductSectionFilter = "collection" | "tag" | "category";

export interface ProductsSection {
  section_heading?: string | null;
  title: string;
  subtitle?: string | null;
  filter?: ProductSectionFilter;
  collection_id?: string | null;
  category_id?: string | null;
  tag_id?: string | null;
  limit: number;
}

export interface CollectionGroupSection {
  section_heading?: string | null;
  title: string;
  subtitle?: string | null;
  collection_groups: string[];
}

export interface AlbumGroupSection {
  section_heading?: string | null;
  title: string;
  subtitle?: string | null;
  album_ids: string[];
}

export type Section =
  | { id: string; variant?: string | null; type: "hero"; content: HeroContent[] }
  | { id: string; variant?: string | null; type: "custom"; content: CustomContent }
  | { id: string; variant?: string | null; type: "cta"; content: CTAContent }
  | { id: string; variant?: string | null; type: "testimonial"; content: TestimonialsSection }
  | { id: string; variant?: string | null; type: "service"; content: ServicesSection }
  | { id: string; variant?: string | null; type: "multi-value"; content: MultiValueSection }
  | { id: string; variant?: string | null; type: "team"; content: TeamSection }
  | { id: string; variant?: string | null; type: "clients"; content: ClientsSection }
  | { id: string; variant?: string | null; type: "gallery"; content: GallerySection }
  | { id: string; variant?: string | null; type: "event"; content: GenericSection }
  | { id: string; variant?: string | null; type: "blog"; content: BlogSection }
  | { id: string; variant?: string | null; type: "rich-content"; content: RichContentSection }
  | { id: string; variant?: string | null; type: "about"; content: AboutSection }
  | { id: string; variant?: string | null; type: "faq"; content: FaqSection }
  | { id: string; variant?: string | null; type: "marquee"; content: MarqueeSection }
  | { id: string; variant?: string | null; type: "history"; content: HistorySection }
  | { id: string; variant?: string | null; type: "products"; content: ProductsSection }
  | {
      id: string;
      variant?: string | null;
      type: "collection-group";
      content: CollectionGroupSection;
    }
  | {
      id: string;
      variant?: string | null;
      type: "album-group";
      content: AlbumGroupSection;
    };

export interface SEO {
  title: string;
  description: string;
  tags: string[];
  image?: string | null;
}

export interface Page {
  id: string;
  site_id: string;
  url: string;
  title: string;
  subtitle: string | null;
  sections: Section[];
  page_type: PageType;
  status: "draft" | "published" | "archived";
  seo: SEO | null;
  settings: Record<string, unknown> | null;
  extra?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

// Used by GET /page/ list endpoint (lightweight payload, no sections)
export type PageListItem = Omit<Page, "sections">;
