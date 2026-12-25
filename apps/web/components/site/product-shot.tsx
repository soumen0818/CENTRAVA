// Pictures of the real dashboard with example data, in both themes. The website follows the system's theme,
// so the media queries always agree with the page. Phones get a phone's view: a shrunk desktop is unreadable.

/** Pixels of the phone pictures, so that the page does not jump when they load. */
const PHONE = { width: 780, height: 1240 };

interface ProductShotProps {
  /** File name in public/site: `<name>-light.webp`, `-dark.webp`, and `-phone-` variants of both. */
  readonly name: string;
  readonly alt: string;
  readonly caption: string;
  readonly width: number;
  readonly height: number;
  /** The first picture on the page is loaded at once; the others when they come near. */
  readonly first?: boolean;
}

export function ProductShot({ name, alt, caption, width, height, first = false }: ProductShotProps) {
  const file = (variant: string) => `/site/${name}-${variant}.webp`;
  return (
    <figure className="flex flex-col gap-3">
      <picture>
        <source media="(max-width: 639px) and (prefers-color-scheme: dark)" srcSet={file("phone-dark")} {...PHONE} />
        <source media="(max-width: 639px)" srcSet={file("phone-light")} {...PHONE} />
        <source media="(prefers-color-scheme: dark)" srcSet={file("dark")} />
        <img
          src={file("light")}
          alt={alt}
          width={width}
          height={height}
          loading={first ? "eager" : "lazy"}
          fetchPriority={first ? "high" : "auto"}
          decoding="async"
          className="h-auto w-full rounded-modal border border-medium shadow-[0_28px_64px_-28px_rgb(4_17_19/0.45)] max-sm:mx-auto max-sm:max-w-sm"
        />
      </picture>
      <figcaption className="text-label font-normal text-secondary">{caption}</figcaption>
    </figure>
  );
}
