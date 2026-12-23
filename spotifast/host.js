/* 404Lyrics - the parts of Spicetify the shared modules use, on Spotifast.
 *
 * Copyright (C) 2026 Christian Reitbauer-Rieger. Licensed under GPL-3.0 (see LICENSE).
 *
 * src/*.js were written against Spicetify and the browser. Rather than fork
 * them, this file gives them the few globals they touch, backed by the
 * `spotifast` object, so both hosts run the same providers, translation, sync
 * and drawing code. It runs first; see spotifast-plugin.json for the order.
 */
var window = globalThis;
var navigator = { language: spotifast.locale };

/* The settings live in Spotifast's own Settings page (spotifast-plugin.json
 * lists them), and everything else in the plugin's storage. */
globalThis.localStorage = ((store) => {
	const PREFIX = "404lyrics:setting:";
	const named = (key) => (key.startsWith(PREFIX) ? key.slice(PREFIX.length) : null);
	return {
		getItem(key) {
			const name = named(key);
			if (name === null) return store.getItem(key);
			const value = spotifast.settings.get(name);
			return value === null ? null : String(value);
		},
		setItem(key, value) {
			const name = named(key);
			if (name === null) return store.setItem(key, value);
			const held = spotifast.settings.get(name);
			if (typeof held === "boolean") value = value === "true";
			else if (typeof held === "number") value = Number(value);
			spotifast.settings.set(name, value);
		},
		removeItem: (key) => store.removeItem(key),
	};
})(globalThis.localStorage);

/* Frames and resizes come from the view: main.js runs the waiting frame when
 * Spotifast asks for one, and says when the size changed. */
const LXFrames = (() => {
	let waiting = new Map();
	let next = 1;
	const observers = new Set();
	globalThis.requestAnimationFrame = (fn) => {
		waiting.set(next, fn);
		return next++;
	};
	globalThis.cancelAnimationFrame = (id) => void waiting.delete(id);
	globalThis.ResizeObserver = class {
		constructor(fn) {
			this.fn = fn;
		}
		observe() {
			observers.add(this.fn);
		}
		disconnect() {
			observers.delete(this.fn);
		}
	};
	return {
		pending: () => waiting.size > 0,
		run(now) {
			const due = waiting;
			waiting = new Map();
			for (const fn of due.values()) fn(now);
		},
		resized: () => observers.forEach((fn) => fn()),
	};
})();

/* The playing cover, loaded once for its colours, the background, the record
 * and the share card. */
const LXArt = (() => {
	let url = "";
	let ready = Promise.resolve(null);
	return {
		load(address) {
			if (address === url) return ready;
			url = address;
			ready = new Promise((resolve) => {
				if (!address) return resolve(null);
				const image = new Image();
				image.onload = () => resolve(image);
				image.onerror = () => resolve(null);
				image.src = address;
			});
			return ready;
		},
	};
})();

var Spicetify = (() => {
	const EVENTS = { songchange: "track", onprogress: "seek", onplaypause: "playback" };
	const bound = new Map();

	// Spotifast's own lyrics in the shape of Spotify's color-lyrics answer.
	async function colorLyrics() {
		const found = await spotifast.lyrics.get();
		if (!found || !found.lines.length) return null;
		return {
			lyrics: {
				syncType: found.synced ? "LINE_SYNCED" : "UNSYNCED",
				providerDisplayName: "Spotifast",
				lines: found.lines.map((line) => ({ startTimeMs: line.startMs || 0, words: line.text })),
			},
		};
	}

	return {
		Locale: { getLocale: () => spotifast.locale },
		CosmosAsync: {
			get(url) {
				if (url.startsWith("https://spclient.wg.spotify.com/color-lyrics/")) return colorLyrics();
				// Anything else goes through fetch, which LXNet falls back to.
				return Promise.reject(new Error("not on this host"));
			},
		},
		async colorExtractor() {
			const track = spotifast.player.track;
			const image = await LXArt.load(track && track.artUrl);
			if (!image || !image.colors) return null;
			return { VIBRANT: image.colors.vibrant, DESATURATED: image.colors.average };
		},
		Player: {
			get data() {
				const track = spotifast.player.track;
				if (!track) return null;
				return {
					item: {
						uri: track.uri,
						name: track.title,
						artists: track.artists.map((name) => ({ name })),
						album: { name: track.album },
						duration: { milliseconds: track.durationMs },
						metadata: { image_url: track.artUrl || "" },
					},
				};
			},
			getProgress: () => spotifast.player.positionMs,
			isPlaying: () => spotifast.player.playing,
			seek: (ms) => spotifast.player.seek(ms),
			addEventListener(name, fn) {
				if (EVENTS[name]) bound.set(fn, spotifast.on(EVENTS[name], fn));
			},
			removeEventListener(name, fn) {
				const off = bound.get(fn);
				if (off) off();
				bound.delete(fn);
			},
		},
	};
})();
