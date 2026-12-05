import type { MetadataRoute } from "next";
import { APP_BACKGROUND } from "@/lib/app-install/install";

/**
 * The web app manifest (Door F, offline-v3.md "The installed app"): lets a teacher install Alembic as an app on a
 * computer (Chrome, Edge) or a phone (Android; iPhone and iPad through Add to Home Screen). It opens on the courses
 * home; with no connection, Alembic's helper hands that to the offline page (the courses kept on this device). On an
 * iPhone or iPad, notifications (web push for Needs you) work only from the installed app.
 *
 * Icons: public/icons/ (the favicon's mark at the sizes installs need; "maskable" ones fill the whole square, for
 * Android's shaped icons). manifest.test.ts checks what installing needs.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/workspace",
    name: "Alembic",
    short_name: "Alembic",
    description: "Write, keep and publish your courses. Works offline on the courses kept on this device.",
    start_url: "/workspace",
    scope: "/",
    display: "standalone",
    background_color: APP_BACKGROUND,
    theme_color: APP_BACKGROUND,
    categories: ["education", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    // A long press on the app's icon. "On this device" opens without a connection too.
    shortcuts: [
      { name: "Your courses", short_name: "Courses", url: "/workspace", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
      { name: "Courses on this device", short_name: "On this device", url: "/offline", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
    ],
  };
}
