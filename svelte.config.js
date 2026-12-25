/** @type {import("@sveltejs/vite-plugin-svelte").SvelteConfig} */
export default {
    compilerOptions: {
        // Runes mode for the app's own components, so legacy syntax (`export let`, `$:`) is a
        // compile error instead of a silent per-component fallback; dependencies decide for themselves.
        runes: ({ filename }) =>
            filename.split(/[/\\]/).includes("node_modules") ? undefined : true,
    },
};
