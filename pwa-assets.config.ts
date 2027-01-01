import {
    combinePresetAndAppleSplashScreens,
    defaultSplashScreenName,
    defineConfig,
    minimal2023Preset as preset,
} from "@vite-pwa/assets-generator/config";

// icon.svg is a full-bleed square with its background drawn in, and iOS and Android each apply
// their own rounded or circular mask. By default the generator adds 30% white padding for apple /
// maskable, which turns into a small picture in a white frame on the home screen. The drawing stays
// inside a circle of the middle 80%, so maskable is not cut off even with no padding.
const fullBleed = { padding: 0, resizeOptions: { background: "#0f172a" } };

export default defineConfig({
    headLinkOptions: {
        preset: "2023",
    },
    // In assets-generator 1.0.2 the file names are generated with dark: undefined, while the head
    // links normalize dark to a boolean. The default names therefore differ (a light- prefix) and
    // the links 404; this custom name normalizes it to a boolean everywhere, so file names and
    // hrefs match.
    preset: combinePresetAndAppleSplashScreens(
        {
            transparent: { ...preset.transparent, ...fullBleed },
            maskable: { ...preset.maskable, ...fullBleed },
            apple: { ...preset.apple, ...fullBleed },
        },
        {
            name: (landscape, size, dark) =>
                defaultSplashScreenName(landscape, size, dark === true),
            // The same color as the icon's background, so its square edge blends into the splash
            // screen and only the signpost in the middle shows.
            resizeOptions: { background: "#0f172a" },
        },
    ),
    images: ["public/icon.svg"],
});
