import type { MetadataRoute } from "next";

/**
 * The web app manifest: lets a phone add Alembic to its home screen as an app. On an
 * iPhone or iPad, notifications (web push for Needs you) work only from there.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Alembic",
    short_name: "Alembic",
    start_url: "/workspace",
    scope: "/",
    display: "standalone",
    background_color: "#0c0e16",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
