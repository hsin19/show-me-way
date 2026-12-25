import { mount } from "svelte";
import "./styles";
import { initTheme } from "$lib/stores/theme.svelte";
import App from "./App.svelte";

// Before mount, so no component ever renders against an unresolved theme.
initTheme();

const target = document.getElementById("app");
if (!target) throw new Error("index.html has no #app to mount the app into");

const app = mount(App, { target });

export default app;
