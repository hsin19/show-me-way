import { createLocalStorageStub } from "$lib/testing/stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { appStorage } from "./app-storage";
import {
    decodeTripOriginProperties,
    encodeTripOriginProperties,
    loadTripOriginMap,
    ORIGIN_LINK_PROPERTY,
    ORIGIN_STATE_PROPERTY,
    saveTripOriginMap,
    TRIP_ORIGINS_KEY,
    type TripOrigin,
} from "./trip-origins";

const SHORT_ORIGIN: TripOrigin = {
    receivedAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
    id: "abcd1234",
    key: "A".repeat(22),
    takenHash: "3f2-1a2b3c4d5e6f7a8b",
};

describe("trip-origins storage", () => {
    beforeEach(() => {
        vi.stubGlobal("localStorage", createLocalStorageStub());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("round-trips a map under the app-prefixed key and removes it when empty", () => {
        saveTripOriginMap({ "p-1": SHORT_ORIGIN });
        expect(localStorage.getItem("showmeway_trip_origins")).not.toBeNull();
        expect(loadTripOriginMap()).toEqual({ "p-1": SHORT_ORIGIN });

        saveTripOriginMap({});
        expect(appStorage.get(TRIP_ORIGINS_KEY)).toBeNull();
    });

    it("drops malformed entries while keeping valid ones", () => {
        appStorage.set(
            TRIP_ORIGINS_KEY,
            JSON.stringify({ "p-1": SHORT_ORIGIN, "p-2": 42, "p-3": { id: "x" } }),
        );
        expect(loadTripOriginMap()).toEqual({ "p-1": SHORT_ORIGIN });
    });
});

describe("trip-origin Drive properties", () => {
    it("round-trips a short-link origin inside Drive's 124-byte cap", () => {
        const encoded = encodeTripOriginProperties(SHORT_ORIGIN)!;
        expect(encoded.originLink).toBe(`${SHORT_ORIGIN.id}.${SHORT_ORIGIN.key}`);
        expect(
            new TextEncoder().encode(ORIGIN_LINK_PROPERTY + encoded.originLink).length,
        ).toBeLessThanOrEqual(124);
        expect(
            new TextEncoder().encode(ORIGIN_STATE_PROPERTY + encoded.originState).length,
        ).toBeLessThanOrEqual(124);
        expect(decodeTripOriginProperties(encoded.originLink, encoded.originState)).toEqual(
            SHORT_ORIGIN,
        );
    });

    it("round-trips an inline origin without id/key", () => {
        const inline: TripOrigin = {
            receivedAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-04T00:00:00.000Z",
            takenHash: "3f2-1a2b3c4d5e6f7a8b",
        };
        const encoded = encodeTripOriginProperties(inline)!;
        expect(encoded.originLink).toBe("inline");
        expect(decodeTripOriginProperties(encoded.originLink, encoded.originState)).toEqual(inline);
    });

    it("round-trips an untracked tombstone inside Drive's 124-byte cap", () => {
        const tombstone: TripOrigin = {
            receivedAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-06T00:00:00.000Z",
            untracked: true,
        };
        const encoded = encodeTripOriginProperties(tombstone)!;
        expect(encoded.originLink).toBe("untracked");
        expect(decodeTripOriginProperties(encoded.originLink, encoded.originState)).toEqual(
            tombstone,
        );
    });

    it("rejects malformed originLink values including 3-part tokens", () => {
        expect(decodeTripOriginProperties(undefined, undefined)).toBeNull();
        expect(decodeTripOriginProperties("onlyone", "")).toBeNull();
        expect(decodeTripOriginProperties("id.key.editToken", "")).toBeNull();
        expect(encodeTripOriginProperties({ ...SHORT_ORIGIN, id: "bad.id" })).toBeNull();
    });
});
